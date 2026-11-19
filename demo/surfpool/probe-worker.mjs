import assert from 'node:assert/strict';
import iq, { setRpcUrl } from '@iqlabs-official/solana-sdk';
import { Keypair, PublicKey } from '@solana/web3.js';
import nacl from 'tweetnacl';
import { connection, currentDay, reportDigest, RPC, SCHEMA, sha256 } from './escrow-client.mjs';
import { probeTorrent } from './torrent.mjs';

assert(process.send, 'Start this probe worker with a Node IPC channel');
setRpcUrl(RPC);

const wallet = Keypair.generate();
const key = wallet.publicKey.toBase58();
const ATTEMPT_TIMEOUT_MS = 20_000;
let busy = false;

async function attest(request) {
  const { rpc, inscription, manifestSha256, program, campaign, day, full, torrentBase64 } = request;
  assert.equal(rpc, RPC, 'Probe requests must use the local Surfpool RPC');
  assert(typeof inscription === 'string' && inscription.length > 0, 'Missing Code-In inscription');
  assert(typeof manifestSha256 === 'string' && /^[0-9a-f]{64}$/.test(manifestSha256),
    'Invalid manifest SHA-256');
  assert(Number.isSafeInteger(day) && day >= 0, 'Invalid UTC day');
  assert.equal(await currentDay(), day, 'Requested day does not match the Surfpool clock');

  const { data } = await iq.reader.readCodeIn(inscription);
  assert(typeof data === 'string', 'Code-In manifest has no data');
  const manifestHash = sha256(Buffer.from(data));
  assert.equal(manifestHash.toString('hex'), manifestSha256, 'Code-In manifest digest mismatch');
  const manifest = JSON.parse(data);
  assert.equal(manifest.schema, SCHEMA, 'Unsupported manifest schema');
  assert.equal(manifest.program, program, 'Manifest program mismatch');
  assert.equal(manifest.campaign, campaign, 'Manifest campaign mismatch');
  assert.equal(manifest.genesis, await connection.getGenesisHash(), 'Manifest genesis mismatch');
  assert.equal(manifest.quorum, 2, 'Manifest requires a two-probe quorum');
  assert(Array.isArray(manifest.verifierKeys) && manifest.verifierKeys.length === 3
    && new Set(manifest.verifierKeys).size === 3, 'Manifest must list three distinct probes');
  assert(manifest.verifierKeys.includes(key), 'Probe is not authorized for this campaign');
  assert(manifest.seed.host === '127.0.0.1' || manifest.seed.host === '::1',
    'Use a loopback BitTorrent endpoint');
  assert(Number.isInteger(manifest.seed.port) && manifest.seed.port > 0 && manifest.seed.port <= 65535,
    'Invalid BitTorrent port');
  assert(typeof manifest.infoHashV1 === 'string' && /^[0-9a-f]{40}$/.test(manifest.infoHashV1),
    'Invalid BitTorrent infohash');

  const reward = manifest.lamportsPerUtcDay;
  assert(Number.isSafeInteger(reward) && reward > 0, 'Invalid reward');
  const rewardBytes = Buffer.alloc(8);
  rewardBytes.writeBigUInt64LE(BigInt(reward));
  const expectedConfig = Buffer.concat([
    Buffer.of(1), manifestHash, new PublicKey(manifest.genesis).toBuffer(),
    new PublicKey(manifest.seed.recipient).toBuffer(),
    ...manifest.verifierKeys.map((verifier) => new PublicKey(verifier).toBuffer()),
    rewardBytes,
  ]);
  const escrow = await connection.getAccountInfo(new PublicKey(campaign));
  assert(escrow?.owner.equals(new PublicKey(program)), 'Invalid escrow account owner');
  assert.equal(escrow.data.length, expectedConfig.length + 8, 'Invalid escrow account size');
  assert(escrow.data.subarray(0, expectedConfig.length).equals(expectedConfig),
    'Escrow account configuration differs from the published manifest');

  const encodedTorrent = manifest.torrentBase64 ?? torrentBase64;
  assert(typeof encodedTorrent === 'string' && encodedTorrent.length > 0, 'Missing torrent metadata');
  const torrent = Buffer.from(encodedTorrent, 'base64');
  if (manifest.torrentBase64 == null || manifest.torrentSha256 !== undefined) {
    assert.equal(sha256(torrent).toString('hex'), manifest.torrentSha256, 'Torrent digest mismatch');
  }
  const sample = await probeTorrent({
    torrent, host: manifest.seed.host, port: manifest.seed.port,
    expectedInfoHash: manifest.infoHashV1, full: full === true, timeoutMs: ATTEMPT_TIMEOUT_MS,
  });
  assert.equal(await currentDay(), day, 'Probe crossed a UTC day boundary');
  const report = reportDigest(manifest, manifestHash, day);
  const signature = Buffer.from(nacl.sign.detached(report, wallet.secretKey)).toString('base64');
  return { type: 'attestation', id: request.id, key, signature, ...sample };
}

function reply(response) {
  if (process.connected) process.send(response);
}

process.on('message', async (request) => {
  if (request?.type !== 'attest') return;
  if (busy) {
    reply({ type: 'probe-error', id: request.id, error: 'Probe is already running' });
    return;
  }
  busy = true;
  try {
    reply(await attest(request));
  } catch (error) {
    reply({ type: 'probe-error', id: request.id, error: error.message });
  } finally {
    busy = false;
  }
});
process.once('disconnect', () => process.exit());
reply({ type: 'ready', key });
