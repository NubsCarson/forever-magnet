import type { TransactionInstruction } from "@solana/web3.js";
import { isRecord } from "../../forevermagnet/web/app/validation.ts";
import { readKeypair } from "./keypair.ts";
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { Ed25519Program, Keypair, PublicKey, Transaction } from '@solana/web3.js';
import nacl from 'tweetnacl';
import {
  claimInstruction, configureEscrow, connection, currentDay, DAY, PAYOUT,
  publishCampaign, reportDigest, RPC, submit, surfpoolRpc,
} from './escrow-client.ts';
import { createFixture, probeTorrent, seedTorrent } from './torrent.ts';

async function main() {
  const [programAddress, sponsorFile] = process.argv.slice(2);
  assert(programAddress && sponsorFile, 'Usage: npm run demo -- PROGRAM_ID SPONSOR_KEYPAIR');
  const programId = new PublicKey(programAddress);
  const sponsor = await readKeypair(sponsorFile);
  const genesis = await configureEscrow(programId);
  const probes = [Keypair.generate(), Keypair.generate(), Keypair.generate()] as const;
  const fixture = createFixture();
  const seeder = await seedTorrent(fixture);

  try {
    const { manifest, manifestHash, inscription, initTx, rent } = await publishCampaign(sponsor, {
      genesis, programId, torrent: fixture.torrent, seeder, fundedDays: 2,
      verifierKeys: probes.map(({ publicKey }) => publicKey.toBase58()),
    });
    console.log('Code-In manifest:', inscription);
    const campaign = new PublicKey(manifest.campaign);
    const recipient = new PublicKey(manifest.seed.recipient);

    assert(manifest.torrentBase64, "Fixture metainfo was not embedded");
    const probeTarget = {
      torrent: Buffer.from(manifest.torrentBase64, 'base64'),
      host: manifest.seed.host,
      port: manifest.seed.port,
      expectedInfoHash: manifest.infoHashV1,
    };
    const checks: ({ day: number; key: string } & Awaited<ReturnType<typeof probeTorrent>>)[] = [];
    async function attest(index: 0 | 1 | 2, day: number, full = false) {
      const probe = probes[index];
      const sample = await probeTorrent({ ...probeTarget, full });
      assert.equal(await currentDay(), day, 'Probe crossed a UTC day boundary');
      const report = reportDigest(manifest, manifestHash, day);
      checks.push({ day, key: probe.publicKey.toBase58(), ...sample });
      return verification(probe, report);
    }

    function verification(probe: Keypair, report: Uint8Array) {
      return Ed25519Program.createInstructionWithPublicKey({
        publicKey: probe.publicKey.toBytes(),
        message: report,
        signature: nacl.sign.detached(report, probe.secretKey),
      });
    }

    const rejected = [];
    async function reject(label: string, transaction: Transaction, code: string | { Custom: number }, index = transaction.instructions.length - 1) {
      transaction.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
      transaction.sign(sponsor);
      const result = await surfpoolRpc('simulateTransaction', [
        transaction.serialize().toString('base64'),
        { encoding: 'base64', sigVerify: true, commitment: 'confirmed' },
      ]);
      assert(isRecord(result) && isRecord(result.value) && isRecord(result.value.err), label);
      assert.deepEqual(result.value.err.InstructionError, [index, code], label);
      rejected.push(label);
    }

    const day = await currentDay();
    const report = reportDigest(manifest, manifestHash, day);
    const [a, b] = await Promise.all([attest(0, day), attest(1, day)]);
    const claim = (utcDay: number, signatures: TransactionInstruction[]) => new Transaction().add(...signatures, claimInstruction(manifest, utcDay));
    await reject('one probe', claim(day, [a]), { Custom: 3 });
    await reject('duplicate probe', claim(day, [a, a]), { Custom: 3 });
    await reject('unknown probe', claim(day, [a, verification(Keypair.generate(), report)]), { Custom: 3 });
    await reject('wrong signed report', claim(day, [a, verification(probes[1], randomBytes(32))]), { Custom: 3 });
    await reject('future day', claim(day + 1, [a, b]), { Custom: 1 });
    const wrongRecipient = { ...manifest, seed: { ...manifest.seed, recipient: sponsor.publicKey.toBase58() } };
    await reject('wrong payout wallet', new Transaction().add(a, b, claimInstruction(wrongRecipient, day)), { Custom: 4 });
    const invalid = verification(probes[1], report);
    const byte = invalid.data[48];
    assert(byte !== undefined);
    invalid.data[48] = byte ^ 1;
    await reject('invalid Ed25519 signature', claim(day, [a, invalid]), { Custom: 2 }, 1);

    const first = await submit(claim(day, [a, b]), sponsor);
    assert.equal(await connection.getBalance(recipient), PAYOUT);
    await reject('second claim on the same UTC day', claim(day, [a, b]), { Custom: 2 });

    await surfpoolRpc('surfnet_timeTravel', [{ absoluteTimestamp: ((day + 1) * DAY + 60) * 1000 }]);
    assert.equal(await currentDay(), day + 1);
    await reject('previous-day report', claim(day, [a, b]), { Custom: 1 });
    const [nextA, nextC] = await Promise.all([attest(0, day + 1), attest(2, day + 1, true)]);
    const second = await submit(claim(day + 1, [nextA, nextC]), sponsor);
    assert.equal(await connection.getBalance(recipient), 2 * PAYOUT);
    assert.equal(await connection.getBalance(campaign), rent);
    await surfpoolRpc('surfnet_timeTravel', [{ absoluteTimestamp: ((day + 2) * DAY + 60) * 1000 }]);
    const [lastA, lastB] = await Promise.all([attest(0, day + 2), attest(1, day + 2)]);
    await reject('escrow rent is not spendable', claim(day + 2, [lastA, lastB]), 'InsufficientFunds');
    await seeder.close();
    await assert.rejects(attest(1, day + 2), { code: 'ABORT_ERR' });
    rejected.push('offline seeder produced no attestation');

    await mkdir('run', { recursive: true });
    await writeFile('run/manifest.json', JSON.stringify(manifest));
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
