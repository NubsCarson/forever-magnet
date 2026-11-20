import type { ChildProcess } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { errorMessage, isRecord } from "../../forevermagnet/web/app/validation.ts";
import type { PublishedCampaign, Seeder } from "./escrow-client.ts";
import { readKeypair } from "./keypair.ts";
import { CONTROL_URL, isProbeResponse } from "./protocol.ts";
import type { Attestation, Payout, ProbeAttempt, ProbeInput, ProbeRequest } from "./protocol.ts";
import type { SeedInput } from "./torrent.ts";
import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { PublicKey } from '@solana/web3.js';
import {
  configureEscrow, connection, currentDay, DAY, PAYOUT, publishCampaign, RPC,
  settleClaim, STATE_LEN, surfpoolRpc,
} from './escrow-client.ts';
import { gatewayHttp, loadGatewayArchive, warmGatewayArchive } from './gateway-archive.ts';
import { createFixture, MAX_METAINFO_BYTES, seedTorrent } from './torrent.ts';

interface Probe { worker: ChildProcess; key: string }
interface CampaignSource extends SeedInput { torrent: Buffer; seeder?: Seeder; archiveInscription?: string }
interface ActiveCampaign extends PublishedCampaign {
  torrent: Buffer;
  seeder: Seeder;
  payouts: Payout[];
  lastProbeAttempt?: ProbeAttempt;
}

const directory = new URL('./run/live/', import.meta.url);
const host = '127.0.0.1';
const port = 19111;
const endpoint = CONTROL_URL;
const workerPath = fileURLToPath(new URL('./probe-worker.ts', import.meta.url));
const runFile = promisify(execFile);
const FUNDED_DAYS = 30;

async function startProbe() {
  const worker = fork(workerPath);
  const ready = AbortSignal.timeout(60_000);
  try {
    const [message]: unknown[] = await once(worker, 'message', { signal: ready });
    assert(isProbeResponse(message) && message.type === 'ready', 'Probe did not send its registration key');
    return { worker, key: new PublicKey(message.key).toBase58() };
  } catch (error) {
    worker.kill();
    throw error;
  }
}

async function attest({ worker, key }: Probe, request: ProbeInput) {
  if (!worker.connected) throw new Error('Probe process is offline');
  const id = randomUUID();
  return new Promise<Attestation>((resolve, reject) => {
    const timer = setTimeout(() => fail(new Error('Probe timed out')), 45_000);
    function cleanup() {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('disconnect', onDisconnect);
    }
    function fail(error: Error) {
      cleanup();
      reject(error);
    }
    function onMessage(message: unknown) {
      if (!isProbeResponse(message) || message.type === "ready" || message.id !== id) return;
      if (message.type === "probe-error") { fail(new Error(message.error)); return; }
      if (message.key !== key) { fail(new Error("Probe returned an unexpected attestation")); return; }
      cleanup();
      resolve({ key, signature: message.signature, pieces: message.pieces, bytes: message.bytes });
    }
    function onDisconnect() {
      fail(new Error('Probe process disconnected'));
    }
    worker.on('message', onMessage);
    worker.once('disconnect', onDisconnect);
    const message: ProbeRequest = { type: 'attest', id, ...request };
    worker.send(message, (error) => {
      if (error) fail(error);
    });
  });
}

async function localPath(path: unknown, label: string) {
  assert(typeof path === 'string' && path.length > 0, `${label} is required`);
  if (/^[A-Za-z]:[\\/]/.test(path) && process.platform === 'linux') {
    const { stdout } = await runFile('wslpath', ['-a', '-u', path], { timeout: 5_000 });
    return stdout.trimEnd();
  }
  assert(isAbsolute(path), `${label} needs an absolute file path`);
  return path;
}

async function readTorrentInput({ torrentPath, dataPath }: Record<string, unknown>) {
  const file = await localPath(torrentPath, 'Torrent file');
  const info = await stat(file);
  assert(info.isFile() && info.size <= MAX_METAINFO_BYTES, 'Provide a .torrent file up to 4 MiB');
  const torrent = await readFile(file);
  assert(torrent.length <= MAX_METAINFO_BYTES, 'Torrent file exceeds 4 MiB');
  return { torrent, dataPath: await localPath(dataPath, 'Payload file or directory') };
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    assert(Buffer.isBuffer(chunk), "Expected byte stream");
    length += chunk.length;
    if (length > 16 * 1024) throw new Error('Request is too large');
    chunks.push(chunk);
  }
  const input: unknown = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  assert(isRecord(input), "Expected a JSON object");
  return input;
}

function reply(response: ServerResponse, status: number, payload: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

const [programAddress, sponsorFile, runtimeDir] = process.argv.slice(2);
assert(programAddress && sponsorFile && runtimeDir, 'Use bash start-live.sh to start the live demo');
const programId = new PublicKey(programAddress);
const sponsor = await readKeypair(sponsorFile);
const genesis = await configureEscrow(programId);
const probes: Probe[] = [];
let active: ActiveCampaign | undefined;
let busy: string | null = 'startup';

function campaignStatus() {
  if (!active) return null;
  const { manifest, manifestHash, inscription, initTx, payouts, lastProbeAttempt } = active;
  return {
    name: manifest.name, infoHashV1: manifest.infoHashV1, address: manifest.campaign,
    endpoint: `${manifest.seed.host}:${manifest.seed.port}`, recipient: manifest.seed.recipient,
    archiveInscription: manifest.archiveInscription ?? null,
    inscription, initTx, manifestSha256: manifestHash.toString('hex'),
    torrentEmbeddedInCodeIn: Boolean(manifest.torrentBase64),
    lamportsPerUtcDay: PAYOUT, fundedDays: FUNDED_DAYS, payouts, lastProbeAttempt,
  };
}

async function status() {
  return {
    rpc: RPC, webSocket: 'ws://127.0.0.1:19110', gatewayHttp,
    controllerPid: process.pid, runtimeDir, program: programAddress,
    utcDay: await currentDay(), busy,
    probes: probes.map(({ worker, key }) => ({ pid: worker.pid, key, running: worker.connected })),
    campaign: campaignStatus(),
  };
}

async function saveStatus() {
  await writeFile(new URL('status.json', directory), JSON.stringify(await status(), null, 2) + '\n');
}

async function activate(input: CampaignSource) {
  const seeder = input.seeder ?? await seedTorrent(input);
  let published;
  try {
    published = await publishCampaign(sponsor, {
      genesis, programId,
      torrent: input.torrent,
      ...(input.archiveInscription === undefined ? {} : { archiveInscription: input.archiveInscription }),
      seeder, verifierKeys: probes.map(({ key }) => key), fundedDays: FUNDED_DAYS,
    });
  } catch (error) {
    await seeder.close?.();
    throw error;
  }
  const previous = active;
  active = { ...published, torrent: input.torrent, seeder, payouts: [] };
  await previous?.seeder.close?.().catch((error) => console.error('Closing previous seeder:', error));
  await writeFile(new URL('manifest.json', directory), JSON.stringify(active.manifest));
}

async function claim() {
  assert(active, 'Load a torrent first');
  const { manifest, manifestHash, inscription, torrent, rent, payouts } = active;
  const day = await currentDay();
  const vault = await connection.getAccountInfo(new PublicKey(manifest.campaign));
  assert(vault?.data.length === STATE_LEN, 'Escrow account is unavailable');
  if (vault.data.readBigInt64LE(STATE_LEN - 8) >= BigInt(day)) throw new Error('This campaign already paid today');
  if (vault.lamports < rent + PAYOUT) throw new Error('This campaign has no rewards left');
  if (manifest.archiveInscription) {
    await warmGatewayArchive(manifest.archiveInscription, manifest.infoHashV1);
  }
  const request = {
    rpc: RPC, inscription, manifestSha256: manifestHash.toString('hex'),
    program: programId.toBase58(), campaign: manifest.campaign, day,
    ...(manifest.torrentBase64 ? {} : { torrentBase64: torrent.toString('base64') }),
  };
  const attempts = probes.map(async (probe) => {
    const [result] = await Promise.allSettled([attest(probe, request)] as const);
    return { probe, result };
  });
  const results = await Promise.all(attempts);
  const passed = results.flatMap(({ result }) => result.status === 'fulfilled' ? [result.value] : []);
  active.lastProbeAttempt = {
    day,
    probes: results.map(({ probe, result }) => ({
      pid: probe.worker.pid, key: probe.key,
      ...(result.status === 'fulfilled'
        ? { pieces: result.value.pieces, bytes: result.value.bytes }
        : { error: errorMessage(result.reason) }),
    })),
  };
  if (passed.length < manifest.quorum) throw new Error(`Only ${passed.length} of 3 probes passed. Inspect status for details.`);
  assert.equal(await currentDay(), day, 'The UTC day changed before settlement. Retry the claim.');
  const signature = await settleClaim(sponsor, active, day, passed);
  payouts.push({ day, signature, lamports: PAYOUT, signers: passed.slice(0, 2).map(({ key }) => key) });
}

const token = randomBytes(32).toString('hex');
const operations = new Map<string, (input: Record<string, unknown>) => Promise<void>>([
  ['/load', async (input) => activate(await readTorrentInput(input))],
  ['/load-gateway', async ({ inscription }) => {
    assert(typeof inscription === "string", "An archive inscription signature is required");
    return activate(await loadGatewayArchive(inscription));
  }],
  ['/fixture', async () => activate(createFixture())],
  ['/claim', claim],
  ['/next-day', async () => {
    const day = await currentDay();
    await surfpoolRpc('surfnet_timeTravel', [{ absoluteTimestamp: ((day + 1) * DAY + 60) * 1000 }]);
    assert.equal(await currentDay(), day + 1, 'Surfpool did not advance to the next UTC day');
  }],
]);

const server = createServer(async (request, response) => {
  if (request.headers.host !== `${host}:${port}` || request.headers.origin) {
    reply(response, 403, { error: 'Use the local CLI to control this demo' });
    return;
  }
  if (request.headers.authorization !== `Bearer ${token}`) {
    reply(response, 401, { error: 'Missing live demo credentials' });
    return;
  }
  if (request.method === 'GET' && request.url === '/status') {
    try {
      reply(response, 200, await status());
    } catch (error) {
      reply(response, 503, { error: errorMessage(error) });
    }
    return;
  }
  const operation = request.method === 'POST' && request.url && operations.get(request.url);
  if (!operation) {
    reply(response, 404, { error: 'Unknown live demo command' });
    return;
  }
  if (request.headers['content-type'] !== 'application/json') {
    reply(response, 415, { error: 'Expected a JSON request' });
    return;
  }
  if (busy) {
    reply(response, 409, { error: `Live demo is busy with ${busy}` });
    return;
  }
  busy = request.url?.slice(1) ?? null;
  let failure: string | undefined;
  try {
    await operation(await body(request));
  } catch (error) {
    failure = errorMessage(error);
  } finally {
    busy = null;
  }
  try {
    await saveStatus();
  } catch (error) {
    console.error('Saving live status:', error);
  }
  if (failure) reply(response, 409, { error: failure });
  else reply(response, 200, await status().catch((error) => ({ error: errorMessage(error) })));
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  server.close();
  server.closeAllConnections();
  for (const { worker } of probes) {
    if (worker.connected) worker.disconnect();
  }
  await active?.seeder.close?.();
}

async function main() {
  const results = await Promise.allSettled(Array.from({ length: 3 }, startProbe));
  for (const result of results) {
    if (result.status === 'fulfilled') probes.push(result.value);
  }
  const failure = results.find((result) => result.status === "rejected");
  assert.equal(probes.length, 3, failure ? errorMessage(failure.reason) : "Expected three probes");
  server.listen(port, host);
  await once(server, 'listening');
  await mkdir(directory, { recursive: true });
  await writeFile(new URL('control.json', directory), JSON.stringify({ endpoint, token }), { mode: 0o600 });
  await activate(createFixture());
  await claim();
  busy = null;
  await saveStatus();
  console.log(`Live demo ready at ${endpoint} with probe PIDs ${probes.map(({ worker }) => worker.pid).join(', ')}`);
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => void stop().finally(() => process.exit()));
}
try {
  await main();
} catch (error) {
  await stop();
  throw error;
}
