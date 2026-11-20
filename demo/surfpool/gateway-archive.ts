import { isRecord } from "../../forevermagnet/web/app/validation.ts";
import assert from 'node:assert/strict';
import { MAX_METAINFO_BYTES, readTorrent } from './torrent.ts';

const host = '127.0.0.1';

function localPort(name: string, fallback: number) {
  const raw = process.env[name] ?? String(fallback);
  const port = Number(raw);
  assert(/^\d+$/.test(raw) && Number.isInteger(port) && port > 0 && port <= 65_535,
    `${name} must be a TCP port`);
  return port;
}

export const gatewayHttp = `http://${host}:${localPort('FOREVER_SEED_GATEWAY_HTTP_PORT', 18686)}`;
const peerPort = localPort('FOREVER_SEED_GATEWAY_PEER_PORT', 16889);

async function gatewayGet(route: string, limit: number) {
  const response = await fetch(gatewayHttp + route, {
    signal: AbortSignal.timeout(20_000), redirect: 'error',
  });
  assert(response.ok && response.body, `Gateway request failed (HTTP ${response.status})`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    assert(size <= limit, 'Gateway response is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export async function warmGatewayArchive(inscription: string, expectedInfoHash?: string) {
  assert(typeof inscription === 'string' && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(inscription),
    'An archive inscription signature is required');
  const details: unknown = JSON.parse((await gatewayGet(`/api/seed/${inscription}`, 16 * 1024)).toString("utf8"));
  assert(isRecord(details), "Invalid gateway archive");
  assert.equal(details.signature, inscription, 'Gateway returned a different inscription');
  assert(typeof details.info_hash === 'string' && /^[0-9a-f]{40}$/.test(details.info_hash),
    'Gateway did not return a v1 infohash');
  if (expectedInfoHash !== undefined) {
    assert.equal(details.info_hash, expectedInfoHash, 'Gateway archive infohash changed');
  }
  assert(typeof details.bytes === "number" && Number.isSafeInteger(details.bytes), "Invalid gateway archive length");
  return { info_hash: details.info_hash, bytes: details.bytes };
}

export async function loadGatewayArchive(inscription: string) {
  const details = await warmGatewayArchive(inscription);
  const torrent = await gatewayGet(`/api/seed/${inscription}/torrent`, MAX_METAINFO_BYTES);
  const { name, length, infoHash } = readTorrent(torrent);
  assert.equal(infoHash, details.info_hash, 'Gateway metainfo does not match its archive');
  assert.equal(length, details.bytes, 'Gateway metainfo has a different payload size');
  return { torrent, archiveInscription: inscription, seeder: { name, infoHash, host, port: peerPort } };
}
