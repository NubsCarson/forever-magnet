import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Keypair, PublicKey } from '@solana/web3.js';
import {
  configureEscrow, connection, currentDay, DAY, PAYOUT, publishCampaign, RPC,
  settleClaim, STATE_LEN, surfpoolRpc,
} from './escrow-client.mjs';
import { gatewayHttp, loadGatewayArchive, warmGatewayArchive } from './gateway-archive.mjs';
import { createFixture, seedTorrent } from './torrent.mjs';

const directory = new URL('./run/live/', import.meta.url);
const host = '127.0.0.1';
const port = 19111;
const endpoint = `http://${host}:${port}`;
const workerPath = fileURLToPath(new URL('./probe-worker.mjs', import.meta.url));
const runFile = promisify(execFile);
const MAX_METAINFO = 4 * 1024 * 1024;
const FUNDED_DAYS = 30;

async function startProbe() {
  const worker = fork(workerPath);
  const ready = AbortSignal.timeout(60_000);
  try {
    const [message] = await once(worker, 'message', { signal: ready });
    assert.equal(message.type, 'ready', 'Probe did not send its registration key');
    return { worker, key: new PublicKey(message.key).toBase58() };
  } catch (error) {
    worker.kill();
    throw error;
  }
}

async function attest({ worker, key }, request) {
  if (!worker.connected) throw new Error('Probe process is offline');
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error('Probe timed out')), 45_000);
    function finish(error, result) {
      clearTimeout(timer);
      worker.off('message', onMessage);
      worker.off('disconnect', onDisconnect);
      if (error) reject(error);
      else resolve(result);
    }
    function onMessage(message) {
      if (message.id !== id) return;
      if (message.type !== 'attestation' || message.key !== key) {
        finish(new Error(message.error ?? 'Probe returned an unexpected attestation'));
        return;
      }
      finish(null, { key, pid: worker.pid, signature: message.signature, pieces: message.pieces, bytes: message.bytes });
    }
    function onDisconnect() {
      finish(new Error('Probe process disconnected'));
    }
    worker.on('message', onMessage);
    worker.once('disconnect', onDisconnect);
    worker.send({ type: 'attest', id, ...request }, (error) => {
      if (error) finish(error);
    });
  });
}

async function localPath(path, label) {
  assert(typeof path === 'string' && path.length > 0, `${label} is required`);
  if (/^[A-Za-z]:[\\/]/.test(path) && process.platform === 'linux') {
    const { stdout } = await runFile('wslpath', ['-a', '-u', path], { timeout: 5_000 });
    return stdout.trimEnd();
  }
  assert(isAbsolute(path), `${label} needs an absolute file path`);
  return path;
}

async function readTorrentInput({ torrentPath, dataPath }) {
  const file = await localPath(torrentPath, 'Torrent file');
  const info = await stat(file);
  assert(info.isFile() && info.size <= MAX_METAINFO, 'Provide a .torrent file up to 4 MiB');
  const torrent = await readFile(file);
  assert(torrent.length <= MAX_METAINFO, 'Torrent file exceeds 4 MiB');
  return { torrent, dataPath: await localPath(dataPath, 'Payload file or directory') };
}

async function body(req) {
  let length = 0;
  const chunks = [];
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 16 * 1024) throw new Error('Request is too large');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

function reply(response, status, payload) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(payload));
}

const [programAddress, sponsorFile, runtimeDir] = process.argv.slice(2);
assert(programAddress && sponsorFile && runtimeDir, 'Use bash start-live.sh to start the live demo');
const programId = new PublicKey(programAddress);
const sponsor = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(sponsorFile, 'utf8'))));
const genesis = await configureEscrow(programId);
const probes = [];
let active;
let busy = 'startup';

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

async function activate(input) {
  const seeder = input.seeder ?? await seedTorrent(input);
  let published;
  try {
    published = await publishCampaign(sponsor, {
      genesis, programId, name: seeder.name,
      torrent: input.torrent, archiveInscription: input.archiveInscription,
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
    program: programAddress, campaign: manifest.campaign, day,
    ...(manifest.torrentBase64 ? {} : { torrentBase64: torrent.toString('base64') }),
  };
  const results = await Promise.allSettled(probes.map((probe) => attest(probe, request)));
  const passed = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  active.lastProbeAttempt = {
    day,
    probes: results.map((result, index) => ({
      pid: probes[index].worker.pid, key: probes[index].key,
      ...(result.status === 'fulfilled'
        ? { pieces: result.value.pieces, bytes: result.value.bytes }
        : { error: result.reason.message }),
    })),
  };
  if (passed.length < manifest.quorum) throw new Error(`Only ${passed.length} of 3 probes passed. Inspect status for details.`);
  assert.equal(await currentDay(), day, 'The UTC day changed before settlement. Retry the claim.');
  const signature = await settleClaim(sponsor, active, day, passed);
  payouts.push({ day, signature, lamports: PAYOUT, signers: passed.slice(0, 2).map(({ key }) => key) });
}

const token = randomBytes(32).toString('hex');
const operations = new Map([
  ['/load', async (input) => activate(await readTorrentInput(input))],
  ['/load-gateway', async ({ inscription }) => activate(await loadGatewayArchive(inscription))],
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
      reply(response, 503, { error: error.message });
    }
    return;
  }
  const operation = request.method === 'POST' && operations.get(request.url);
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
  busy = request.url.slice(1);
  let errorMessage;
  try {
    await operation(await body(request));
  } catch (error) {
    errorMessage = error.message;
  } finally {
    busy = null;
  }
  try {
    await saveStatus();
  } catch (error) {
    console.error('Saving live status:', error);
  }
  if (errorMessage) reply(response, 409, { error: errorMessage });
  else reply(response, 200, await status().catch((error) => ({ error: error.message })));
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
  assert.equal(probes.length, 3, results.find((result) => result.status === 'rejected')?.reason.message);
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

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => void stop().finally(() => process.exit()));
}
try {
  await main();
} catch (error) {
  await stop();
  throw error;
}
