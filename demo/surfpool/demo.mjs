import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import iq, { setRpcUrl } from '@iqlabs-official/solana-sdk';
import {
  Connection, Ed25519Program, Keypair, LAMPORTS_PER_SOL, PublicKey,
  sendAndConfirmTransaction, SystemProgram, SYSVAR_CLOCK_PUBKEY,
  SYSVAR_INSTRUCTIONS_PUBKEY, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import nacl from 'tweetnacl';
import { createFixture, probeTorrent, seedTorrent } from './torrent.mjs';

const RPC = 'http://127.0.0.1:19109';
const connection = new Connection(RPC, { commitment: 'confirmed', wsEndpoint: 'ws://127.0.0.1:19110' });
const STATE_LEN = 209;
const PAYOUT = 1_000_000;
const DAY = 86_400;
const sha256 = (...fields) => createHash('sha256').update(Buffer.concat(fields)).digest();
const meta = (key, isWritable = false, isSigner = false) => ({
  pubkey: key.publicKey ?? key, isSigner, isWritable,
});
const int64 = (value) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(BigInt(value));
  return bytes;
};

async function rpc(method, params = []) {
  const response = await fetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  const { error, result } = await response.json();
  if (error) throw new Error(`${method}: ${JSON.stringify(error)}`);
  return result;
}

async function currentDay() {
  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  return Math.floor(Number(clock.data.readBigInt64LE(32)) / DAY);
}

async function main() {
  const [programAddress, sponsorFile] = process.argv.slice(2);
  assert(programAddress && sponsorFile, 'Usage: npm run demo -- PROGRAM_ID SPONSOR_KEYPAIR');
  const programId = new PublicKey(programAddress);
  const sponsor = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(sponsorFile, 'utf8'))));
  const genesis = await connection.getGenesisHash();
  assert(!['5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY'].includes(genesis));
  // Query a local-only Surfpool RPC before any transaction.
  await rpc('surfnet_getSurfnetInfo');
  assert((await connection.getAccountInfo(programId))?.executable, 'Deploy the escrow program first');
  setRpcUrl(RPC);

  const campaign = Keypair.generate();
  const recipient = Keypair.generate().publicKey;
  const probes = Array.from({ length: 3 }, () => Keypair.generate());
  const chain = new PublicKey(genesis).toBuffer();
  const fixture = createFixture();
  const seeder = await seedTorrent(fixture);

  try {
    const manifest = {
      schema: 'torrent-seed-availability/v1',
      genesis,
      program: programAddress,
      campaign: campaign.publicKey.toBase58(),
      infoHashV1: seeder.infoHash,
      torrentBase64: fixture.torrent.toString('base64'),
      seed: { host: seeder.host, port: seeder.port, recipient: recipient.toBase58() },
      verifierKeys: probes.map(({ publicKey }) => publicKey.toBase58()),
      quorum: 2,
      lamportsPerUtcDay: PAYOUT,
    };
    const text = JSON.stringify(manifest);
    const manifestHash = sha256(Buffer.from(text));
    const inscription = await iq.writer.codeIn(
      { connection, signer: sponsor }, text, 'torrent-manifest.json', 0, 'text/plain',
    );
    const readback = (await iq.reader.readCodeIn(inscription)).data;
    assert.equal(readback, text, 'Code-In round trip');
    console.log('Code-In manifest:', inscription);
    const published = JSON.parse(readback);

    const rent = await connection.getMinimumBalanceForRentExemption(STATE_LEN);
    const initTx = await sendAndConfirmTransaction(connection, new Transaction().add(
      SystemProgram.createAccount({
        fromPubkey: sponsor.publicKey, newAccountPubkey: campaign.publicKey,
        space: STATE_LEN, lamports: rent + PAYOUT * 2, programId,
      }),
      new TransactionInstruction({
        programId,
        keys: [meta(campaign, true, true)],
        data: Buffer.concat([
          Buffer.of(0), manifestHash, chain, recipient.toBuffer(),
          ...probes.map(({ publicKey }) => publicKey.toBuffer()), int64(PAYOUT),
        ]),
      }),
    ), [sponsor, campaign], { commitment: 'confirmed' });
    const stored = await connection.getAccountInfo(campaign.publicKey);
    assert.deepEqual(stored.data.subarray(1, 33), manifestHash);

    const probeTarget = {
      torrent: Buffer.from(published.torrentBase64, 'base64'),
      host: published.seed.host,
      port: published.seed.port,
      expectedInfoHash: published.infoHashV1,
    };
    const message = (day) => sha256(
      Buffer.from(manifest.schema), programId.toBuffer(), campaign.publicKey.toBuffer(), chain,
      manifestHash, recipient.toBuffer(), int64(day),
    );
    const checks = [];
    async function attest(index, day, full = false) {
      const probe = probes[index];
      const sample = await probeTorrent({ ...probeTarget, full });
      assert.equal(await currentDay(), day, 'Probe crossed a UTC day boundary');
      const report = message(day);
      checks.push({ day, key: probe.publicKey.toBase58(), ...sample });
      return verification(probe, report);
    }

    function verification(probe, report) {
      return Ed25519Program.createInstructionWithPublicKey({
        publicKey: probe.publicKey.toBytes(),
        message: report,
        signature: nacl.sign.detached(report, probe.secretKey),
      });
    }

    function claim(day, signatures, payee = recipient) {
      return new Transaction().add(...signatures, new TransactionInstruction({
        programId,
        keys: [meta(campaign, true), meta(payee, true), meta(SYSVAR_INSTRUCTIONS_PUBKEY)],
        data: Buffer.concat([Buffer.of(1), int64(day)]),
      }));
    }

    const rejected = [];
    async function reject(label, transaction, code, index = transaction.instructions.length - 1) {
      transaction.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
      transaction.sign(sponsor);
      const { value } = await rpc('simulateTransaction', [
        transaction.serialize().toString('base64'),
        { encoding: 'base64', sigVerify: true, commitment: 'confirmed' },
      ]);
      assert.deepEqual(value.err?.InstructionError, [index, code], label);
      rejected.push(label);
    }

    const day = await currentDay();
    const [a, b] = await Promise.all([attest(0, day), attest(1, day)]);
    await reject('one probe', claim(day, [a]), { Custom: 3 });
    await reject('duplicate probe', claim(day, [a, a]), { Custom: 3 });
    await reject('unknown probe', claim(day, [a, verification(Keypair.generate(), message(day))]), { Custom: 3 });
    await reject('wrong signed report', claim(day, [a, verification(probes[1], randomBytes(32))]), { Custom: 3 });
    await reject('future day', claim(day + 1, [a, b]), { Custom: 1 });
    await reject('wrong payout wallet', claim(day, [a, b], sponsor.publicKey), { Custom: 4 });
    const invalid = verification(probes[1], message(day));
    invalid.data[48] ^= 1;
    await reject('invalid Ed25519 signature', claim(day, [a, invalid]), { Custom: 2 }, 1);

    const settle = (tx) => sendAndConfirmTransaction(connection, tx, [sponsor], { commitment: 'confirmed' });
    const first = await settle(claim(day, [a, b]));
    assert.equal(await connection.getBalance(recipient), PAYOUT);
    await reject('second claim on the same UTC day', claim(day, [a, b]), { Custom: 2 });

    await rpc('surfnet_timeTravel', [{ absoluteTimestamp: ((day + 1) * DAY + 60) * 1000 }]);
    assert.equal(await currentDay(), day + 1);
    await reject('previous-day report', claim(day, [a, b]), { Custom: 1 });
    const [nextA, nextC] = await Promise.all([attest(0, day + 1), attest(2, day + 1, true)]);
    const second = await settle(claim(day + 1, [nextA, nextC]));
    assert.equal(await connection.getBalance(recipient), 2 * PAYOUT);
    assert.equal(await connection.getBalance(campaign.publicKey), rent);
    await seeder.close();
    await assert.rejects(attest(1, day + 1), { code: 'ABORT_ERR' });
    rejected.push('offline seeder produced no attestation');

    await mkdir('run', { recursive: true });
    await writeFile('run/manifest.json', text);
    await writeFile('run/fixture.torrent', fixture.torrent);
    await writeFile(`run/${fixture.name}`, fixture.bytes);
    const evidence = {
      rpc: RPC, genesis, programAddress, campaign: manifest.campaign,
      recipient: recipient.toBase58(), manifestSha256: manifestHash.toString('hex'),
      inscription, initTx, payouts: [first, second], paidLamports: PAYOUT * 2,
      checks, rejected,
    };
    await writeFile('run/result.json', JSON.stringify(evidence, null, 2) + '\n');
    console.log(evidence);
  } finally {
    await seeder.close();
  }
}

await main();
