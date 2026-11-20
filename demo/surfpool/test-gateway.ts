import { readMetainfo } from "../../forevermagnet/web/app/bencode.ts";
import { isRecord, isUnknownArray } from "../../forevermagnet/web/app/validation.ts";
import { decodeControl, decodeStatus } from "./protocol.ts";
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { brotliCompressSync, constants } from 'node:zlib';
import iq from '@iqlabs-official/solana-sdk';
import { Keypair, PublicKey } from '@solana/web3.js';
import bencode from 'bencode';
import { configureLocalRpc, connection, RPC, surfpoolRpc } from './escrow-client.ts';
import { probeTorrent, readTorrent } from './torrent.ts';

interface RequestOptions { token?: string; payload?: unknown; timeout?: number }

const ARCHIVE_BLOCK_SIZE = 256 * 1024;
const TORRENT_PIECE_SIZE = 32 * 1024;
const directory = new URL('./run/live/', import.meta.url);
const name = 'sdk-default-linked-archive.bin';
const digest = (algorithm: string, bytes: Uint8Array) => createHash(algorithm).update(bytes).digest('hex');

function fixture(profile: Pick<typeof iq.utils.LEGACY_TX_PROFILE, "version" | "chunkSize">) {
  // A v1 transaction can inline a bigger manifest. Use enough storage blocks
  // for the default SDK to link it on either local transaction profile.
  const blockCount = profile.version === 'v1' ? 12 : 2;
  const bytes = Buffer.alloc((blockCount - 1) * ARCHIVE_BLOCK_SIZE + 50_519);
  const pieceStarts = [];
  for (let start = 0; start < bytes.length; start += TORRENT_PIECE_SIZE) {
    bytes.fill(`SDK gateway fixture piece ${pieceStarts.length}\n`, start,
      Math.min(start + TORRENT_PIECE_SIZE, bytes.length));
    pieceStarts.push(start);
  }
  // Deterministic high-entropy bytes make the first compressed block exercise
  // a linked-list upload too. The remaining blocks stay inexpensive to publish.
  createHash('shake256', { outputLength: profile.chunkSize + 128 })
    .update('Forever Seed SDK archive smoke fixture')
    .digest()
    .copy(bytes, 64);
  const info = Buffer.from(bencode.encode({
    name, length: bytes.length, 'piece length': TORRENT_PIECE_SIZE,
    pieces: Buffer.concat(pieceStarts.map((start) =>
      createHash('sha1').update(bytes.subarray(start, start + TORRENT_PIECE_SIZE)).digest())),
  }));
  return { bytes, info, infoHash: digest('sha1', info), pieceCount: pieceStarts.length };
}

async function request(base: string, path: string, { token, payload, timeout = 30_000 }: RequestOptions = {}) {
  return fetch(base + path, {
    headers: {
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(payload !== undefined && { 'Content-Type': 'application/json' }),
    },
    ...(payload !== undefined && { method: 'POST', body: JSON.stringify(payload) }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
}

async function requireOk(response: Response, operation: string) {
  if (!response.ok) throw new Error(`${operation} returned HTTP ${response.status}: ${await response.text()}`);
  return response;
}

async function fund(signer: Keypair) {
  const signature = await connection.requestAirdrop(signer.publicKey, 500_000_000);
  for (let attempt = 0; attempt < 40; attempt++) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    assert(!status?.err, 'Synthetic signer funding failed');
    if (status?.confirmationStatus === 'confirmed' || status?.confirmationStatus === 'finalized') return;
    await setTimeout(250);
  }
  throw new Error('Synthetic signer funding timed out');
}

async function publish(signer: Keypair, bytes: Buffer, filename: string) {
  const data = bytes.toString('base64');
  const signature = await iq.writer.codeIn({ connection, signer }, data, filename, 0, 'text/plain');
  assert.equal((await iq.reader.readCodeIn(signature)).data, data, 'SDK inscription readback differs');
  return signature;
}

async function linkedListLayout(signature: string) {
  // The SDK decodes the finalized instruction and returns its actual path.
  // Resolve the path as a confirmed transaction to distinguish it from a session PDA.
  const { onChainPath, metadata } = await iq.reader.readInventoryMetadata(signature);
  const data: unknown = JSON.parse(metadata);
  const chunks = isRecord(data) ? data.total_chunks : undefined;
  assert(typeof chunks === "number" && Number.isSafeInteger(chunks) && chunks > 1, 'Fixture did not exercise a multi-chunk upload');
  assert.match(onChainPath, /^[1-9A-HJ-NP-Za-km-z]{80,88}$/, 'Expected a linked-list tail transaction');
  // Read through the local JSON RPC to cover v1 receipts alongside legacy uploads.
  const tail = await surfpoolRpc('getTransaction', [onChainPath, {
    encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1,
  }]);
  assert(isRecord(tail) && isRecord(tail.meta) && !tail.meta.err, 'Linked-list tail transaction was unavailable or failed');
  assert(isRecord(tail.transaction) && isUnknownArray(tail.transaction.signatures));
  assert.equal(tail.transaction.signatures[0], onChainPath, 'Unexpected linked-list tail signature');
  return { signature, tail: onChainPath, chunks };
}

async function publishArchive(signer: Keypair, input: ReturnType<typeof fixture>) {
  const archive = Buffer.concat([input.bytes, input.info]);
  const pieces = [];
  for (let start = 0; start < archive.length; start += ARCHIVE_BLOCK_SIZE) {
    const bytes = archive.subarray(start, start + ARCHIVE_BLOCK_SIZE);
    const compressed = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
    const signature = await publish(signer, compressed, `linked-fixture-block-${pieces.length}`);
    pieces.push({ signature, sha1: digest('sha1', bytes), sha256: digest('sha256', bytes), codec: 3 });
  }
  const manifest = {
    version: 3, name, mime: 'application/octet-stream', bytes: input.bytes.length,
    sha256: digest('sha256', input.bytes), pieces,
    torrent: { info_bytes: input.info.length, info_hash: input.infoHash },
  };
  const signature = await publish(signer, Buffer.from(JSON.stringify(manifest)), 'linked-fixture-manifest');
  const [first] = pieces;
  assert(first, "The fixture is missing its first block");
  const [manifestLayout, firstBlockLayout] = await Promise.all([
    linkedListLayout(signature), linkedListLayout(first.signature),
  ]);
  return { signature, manifest, manifestLayout, firstBlockLayout };
}

async function main() {
  const { values } = parseArgs({ options: {
    help: { type: 'boolean' },
    'gateway-port': { type: 'string', default: '18686' },
  } });
  if (values.help) {
    console.log('Usage: node --import tsx test-gateway.ts [--gateway-port 18686]');
    return;
  }
  assert(!process.env.IQ_TX_PROFILE, 'Unset IQ_TX_PROFILE to test the SDK’s default write path');
  const gatewayPort = Number(values['gateway-port']);
  assert(Number.isInteger(gatewayPort) && gatewayPort > 0 && gatewayPort <= 65_535, 'Invalid gateway port');
  const gateway = `http://127.0.0.1:${gatewayPort}`;
  const { endpoint, token } = decodeControl(JSON.parse(await readFile(new URL('control.json', directory), 'utf8')));
  const control = (path: string, payload?: unknown) => request(endpoint, path, { token, payload, timeout: 180_000 });
  const start = decodeStatus(await (await requireOk(await control('/status'), 'Live status')).json());
  assert.equal(start.rpc, RPC, 'Controller points at an unexpected RPC');
  assert.equal(start.busy, null, 'Live demo is busy');
  assert(Array.isArray(start.probes) && start.probes.length === 3
    && start.probes.every((probe) => probe.running)
    && new Set(start.probes.map((probe) => probe.pid)).size === 3, 'Expected three running probe processes');
  await requireOk(await request(gateway, '/api/config'), 'Gateway config');
  await configureLocalRpc();

  const signer = Keypair.generate();
  await fund(signer);
  const input = fixture(await iq.utils.resolveTxProfile(connection, signer));
  const archive = await publishArchive(signer, input);
  console.error(`Published SDK archive ${archive.signature} with ${archive.manifestLayout.chunks} linked manifest chunks`);

  const seedPath = '/api/seed/' + archive.signature;
  const details: unknown = await (await requireOk(await request(gateway, seedPath), 'Gateway archive')).json();
  assert(isRecord(details), "Invalid gateway archive details");
  assert.equal(details.signature, archive.signature);
  assert.equal(details.info_hash, input.infoHash);
  assert.equal(details.sha256, archive.manifest.sha256);
  assert.equal(details.bytes, input.bytes.length);
  assert.equal(details.pieces, input.pieceCount);
  const metadata = await requireOk(await request(gateway, seedPath + '/torrent'), 'Gateway metainfo');
  const torrent = Buffer.from(await metadata.arrayBuffer());
  assert.equal(readTorrent(torrent).infoHash, input.infoHash);
  assert.deepEqual(readMetainfo(torrent).infoBytes, input.info,
    'Gateway changed the original info dictionary');

  const loaded = decodeStatus(await (await requireOk(await control('/load-gateway', { inscription: archive.signature }),
    'Load gateway campaign')).json());
  assert(loaded.campaign, "Expected a live gateway campaign");
  assert.equal(loaded.campaign.archiveInscription, archive.signature);
  assert.equal(loaded.campaign.infoHashV1, input.infoHash);
  const peer = /^127\.0\.0\.1:(\d+)$/.exec(loaded.campaign.endpoint);
  assert(peer && Number(peer[1]) > 0 && Number(peer[1]) <= 65_535, 'Expected a loopback gateway peer');
  let exactBytes = 0;
  const recovered = await probeTorrent({
    torrent, host: '127.0.0.1', port: Number(peer[1]), expectedInfoHash: input.infoHash, full: true,
    timeoutMs: 60_000,
    onBlock({ index, offset, bytes }) {
      const start = index * TORRENT_PIECE_SIZE + offset;
      assert(input.bytes.subarray(start, start + bytes.length).equals(bytes),
        `Gateway returned different bytes for piece ${index} at offset ${offset}`);
      exactBytes += bytes.length;
    },
  });
  assert.equal(recovered.pieces.length, input.pieceCount);
  assert.equal(recovered.bytes, input.bytes.length);
  assert.equal(exactBytes, input.bytes.length, 'Full byte comparison did not run');

  const vault = new PublicKey(loaded.campaign.address);
  const recipient = new PublicKey(loaded.campaign.recipient);
  const [vaultBefore, recipientBefore] = await Promise.all([connection.getBalance(vault), connection.getBalance(recipient)]);
  const claimed = decodeStatus(await (await requireOk(await control('/claim', {}), 'Claim gateway payout')).json());
  assert(claimed.campaign?.lastProbeAttempt, "Expected a probe report and payout");
  assert.equal(claimed.campaign.address, loaded.campaign.address);
  assert.equal(claimed.campaign.payouts.length, 1);
  const [payout] = claimed.campaign.payouts;
  assert(payout, "Missing payout receipt");
  const probes = claimed.campaign.lastProbeAttempt.probes;
  assert.equal(probes.length, 3);
  for (const probe of probes) {
    assert(!("error" in probe) && probe.bytes > 0 && probe.pieces.length >= 2, `Probe ${probe.pid} did not verify its sample`);
    assert(start.probes.some(({ pid, key }) => probe.pid === pid && probe.key === key),
      'The payout did not use the original live probe processes');
  }
  assert.equal(new Set(probes.map(({ pid }) => pid)).size, 3);
  assert.equal(new Set(payout.signers).size, 2, 'Expected distinct payout signers');
  assert(payout.signers.every((key) => probes.some((probe) => probe.key === key)));
  assert.equal(payout.day, claimed.campaign.lastProbeAttempt.day);
  assert.equal(payout.lamports, claimed.campaign.lamportsPerUtcDay);
  const [receipt, vaultAfter, recipientAfter] = await Promise.all([
    surfpoolRpc('getTransaction', [payout.signature, {
      encoding: 'json', commitment: 'confirmed', maxSupportedTransactionVersion: 1,
    }]),
    connection.getBalance(vault), connection.getBalance(recipient),
  ]);
  assert(isRecord(receipt) && isRecord(receipt.meta) && !receipt.meta.err, 'On-chain payout transaction was unavailable or failed');
  assert.equal(vaultBefore - vaultAfter, payout.lamports, 'Vault debited the wrong reward');
  assert.equal(recipientAfter - recipientBefore, payout.lamports, 'Recipient received the wrong reward');

  const duplicate = await control('/claim', {});
  assert.equal(duplicate.status, 409, 'Expected a same-day duplicate claim to be rejected');
  const duplicateResult: unknown = await duplicate.json();
  assert(isRecord(duplicateResult) && typeof duplicateResult.error === "string");
  assert.match(duplicateResult.error, /already paid today/);
  assert.equal(await connection.getBalance(recipient), recipientAfter, 'Duplicate claim credited the recipient');
  const final = decodeStatus(await (await requireOk(await control('/status'), 'Final live status')).json());
  assert(final.campaign, "Expected a final campaign status");
  assert.equal(final.campaign.address, loaded.campaign.address);
  assert.equal(final.campaign.payouts.length, 1);
  assert(final.probes.every(({ running }) => running), 'The live probes stopped');

  const evidence = {
    codeIn: { manifest: archive.manifestLayout, firstBlock: archive.firstBlockLayout },
    torrent: { infoHash: input.infoHash, sha256: archive.manifest.sha256, bytes: exactBytes,
      pieces: recovered.pieces.length, storageBlocks: archive.manifest.pieces.length },
    gateway: { http: gateway, peer: loaded.campaign.endpoint },
    campaign: { address: vault.toBase58(), inscription: claimed.campaign.inscription, recipient: recipient.toBase58() },
    probes, payout, sameDayRejected: true,
  };
  await writeFile(new URL('gateway-proof.json', directory), JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify(evidence, null, 2));
}

await main();
