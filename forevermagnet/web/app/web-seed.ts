import { siteBlob } from "./site-chunks.ts";
import { readHttpChunks } from "./http-chunks.ts";
import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { downloadChainFile, OBJECT_LIMIT, openCodeInReader } from "./chain-archive.ts";
import { connectArchiveRead, connectionSettings, gatewayOrigin, isStockMediaMime, notifyGatewayTable, readGateway, supportsBinaryMediaGateway, webSeedGateway } from "./gateway.ts";
import { indexReference, referenceSigner } from "./catalog.ts";
import { isRecord } from "./validation.ts";
import { BLOCK_SIZE, createPieceVerifier, directInfo, readMetainfo, torrentWithWebSeed, WEB_SEED_PAYLOAD } from "./metainfo.ts";
import { connectSdk } from "./publisher.ts";

export interface WebSeedReceipt { raw?: string; manifest?: string; torrent?: string; site?: string }
interface WebSeedRequest {
  archive: ChainArchive;
  wallet: ConnectedWallet | null;
  receipt: WebSeedReceipt | null;
  onReceipt(receipt: WebSeedReceipt): void;
  onVerify?(part: "file" | "range"): void;
  gateway?: string;
}

export const WEB_SEED_LIMIT = OBJECT_LIMIT;
export const FALLBACK_WEB_SEED_MAX_BYTES = 100 * 1024 * 1024;

export function webSeedFileUrl(gateway: string, manifest: string) {
  return gateway + "/site/" + manifest + "/" + WEB_SEED_PAYLOAD;
}

export function singleSessionMediaUrl(gateway: string, sourceSig: string) {
  return gateway + "/media/" + sourceSig;
}

export function torrentFileUrl(gateway: string, manifestSig: string) {
  return gateway + "/torrent/" + manifestSig + ".torrent";
}

export function trackerAnnounceUrl(gateway: string, manifest: string) {
  return gateway + "/announce/" + manifest;
}

export function singleSessionWebSeedUrls(
  primaryGateway: string,
  sourceSig: string,
  bytes?: number,
  mime?: string,
) {
  const urls = [singleSessionMediaUrl(primaryGateway, sourceSig)];
  if (bytes !== undefined && bytes > FALLBACK_WEB_SEED_MAX_BYTES) return urls;
  const requiresBinaryMedia = !isStockMediaMime(mime);
  for (const fallback of connectionSettings.fallbacks) {
    if (!fallback) continue;
    try {
      const origin = gatewayOrigin(fallback);
      if (requiresBinaryMedia && !supportsBinaryMediaGateway(origin)) continue;
      const candidate = singleSessionMediaUrl(origin, sourceSig);
      if (!urls.includes(candidate)) urls.push(candidate);
    } catch { /* Skip invalid fallback URLs. */ }
  }
  return urls;
}

export function webSeedMagnet(hash: string, name: string, gateway: string, manifest: string, torrentUrl?: string, sourceSig?: string, siteTracker = false) {
  const ws = sourceSig ? singleSessionMediaUrl(gateway, sourceSig) : webSeedFileUrl(gateway, manifest);
  const params = new URLSearchParams({ dn: name, ws });
  if (sourceSig || (siteTracker && torrentUrl === torrentFileUrl(gateway, manifest))) params.set("tr", trackerAnnounceUrl(gateway, manifest));
  const xs = torrentUrl || (sourceSig ? torrentFileUrl(gateway, manifest) : "");
  if (xs) params.set("xs", xs);
  return "magnet:?xt=urn:btih:" + hash + "&" + params.toString();
}

export async function fetchVerifiedSiteTorrent(archive: ChainArchive, gateway: string, signal: AbortSignal) {
  if (!archive.payload || !archive.infoBytes || bytesToHex(sha1(archive.infoBytes)) !== archive.info_hash) {
    throw new Error("This archive does not have a verified v6 torrent info dictionary.");
  }
  const url = torrentFileUrl(gateway, archive.signature);
  const body = Buffer.alloc(archive.infoBytes.length + 4096);
  let offset = 0;
  for await (const chunk of readHttpChunks(url, body.length, signal, false, false)) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  const bytes = Buffer.from(body.subarray(0, offset));
  const { infoBytes, metadata } = readMetainfo(bytes);
  if (bytesToHex(sha1(infoBytes)) !== archive.info_hash || !infoBytes.equals(archive.infoBytes)) {
    throw new Error("The gateway .torrent infohash does not match this archive.");
  }
  if (Object.keys(metadata).some(key => key !== "info" && key !== "announce" && key !== "url-list")) {
    throw new Error("The gateway .torrent contains unsupported metadata fields.");
  }
  const seeds = metadata["url-list"];
  const seed = Array.isArray(seeds) && seeds.length === 1 ? seeds[0] : seeds;
  if (!Buffer.isBuffer(seed) || seed.toString() !== webSeedFileUrl(gateway, archive.signature)) {
    throw new Error("The gateway .torrent does not point to this archive's web seed.");
  }
  const tracker = Buffer.isBuffer(metadata.announce) && metadata.announce.toString() === trackerAnnounceUrl(gateway, archive.signature);
  if (metadata.announce !== undefined && !tracker) {
    throw new Error("The gateway .torrent has an unexpected tracker announce URL.");
  }
  return { url, tracker, bytes };
}

export async function siteTorrentSource(archive: ChainArchive, gateway: string, signal: AbortSignal) {
  if (!archive.payload) return;
  try {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(4_000)]);
    const { url, tracker } = await fetchVerifiedSiteTorrent(archive, gateway, deadline);
    return { url, tracker };
  } catch {
    signal.throwIfAborted();
    return;
  }
}

function resolveSingleSessionSeed(archive: ChainArchive, endpoint?: string) {
  if (!archive.singleFile || archive.bytes < 1 || !archive.singleSession) {
    throw new Error("Instant .torrent export requires a v7 single-session archive.");
  }
  const info = archive.infoBytes;
  if (!info || bytesToHex(sha1(info)) !== archive.info_hash) {
    throw new Error("This v7 archive does not include BitTorrent v1 piece hashes.");
  }
  const gateway = webSeedGateway(endpoint);
  const urls = singleSessionWebSeedUrls(gateway, archive.singleSession.sourceSig, archive.bytes, archive.mime);
  return { info, urls };
}

export function buildSingleSessionTorrent(archive: ChainArchive, endpoint?: string) {
  const { info, urls } = resolveSingleSessionSeed(archive, endpoint);
  return torrentWithWebSeed(info, urls);
}

export function seedReference(digest: string) { return indexReference("forever-magnet:web-seed:sha256:" + digest); }

export async function findWebSeed(digest: string, signal: AbortSignal) {
  const [{ connection }, reference] = await Promise.all([connectArchiveRead(signal), seedReference(digest)]);
  const reader = await openCodeInReader(connection, signal, true);
  for (const entry of await reader.signaturePage(connection, reference, 24)) {
    if (entry.err) continue;
    try {
      const bytes = await reader.read(entry.signature, reference);
      if (!bytes) continue;
      const tree: unknown = JSON.parse(bytes.toString("utf8"));
      const file = isRecord(tree) ? tree[WEB_SEED_PAYLOAD] : undefined;
      if (isRecord(file) && file.hash === digest && reader.isSignature(file.txId)) return entry.signature;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  return undefined;
}

async function writeSeedObjects({ archive, wallet, receipt, onReceipt }: WebSeedRequest, signal: AbortSignal) {
  if (!wallet) throw new Error("Connect a wallet to publish the web seed.");
  const signerAddress = wallet.address;
  const [{ connection, signer }, { codeIn }] = await Promise.all([
    connectSdk(wallet, signal), import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const reader = await openCodeInReader(connection, signal);
  const saved = { ...receipt };
  async function store(key: keyof WebSeedReceipt, bytes: Buffer, path: string, existing?: string) {
    signal.throwIfAborted();
    let signature = saved[key] ?? existing;
    if (!signature) {
      const writer = key === "manifest" ? await referenceSigner(signer, [await seedReference(archive.sha256)]) : signer;
      const { filename, filetype } = siteBlob(path);
      signature = await codeIn({ connection, signer: writer }, bytes.toString("base64"), filename, 0, filetype);
    }
    saved[key] = signature;
    onReceipt({ ...saved });
    if (!(await reader.read(signature))?.equals(bytes)) throw new Error(`Could not verify the published ${key} object.`);
    if (key === "manifest") {
      await notifyGatewayTable((await seedReference(archive.sha256)).toBase58(), signature, signerAddress, signal);
    }
    return signature;
  }
  return store;
}

async function reusableBlob(archive: ChainArchive, signal: AbortSignal) {
  const [block] = archive.blocks;
  if (archive.blocks.length !== 1 || block?.codec !== 0 || block.sha256 !== archive.sha256) return undefined;
  const limit = Math.ceil(archive.bytes / 3) * 4 + 16 * 1024;
  const match = await readGateway(`/data/${block.signature}`, limit, signal, (candidate) => {
    if (!isRecord(candidate) || candidate.signature !== block.signature || typeof candidate.metadata !== "string") return null;
    const metadata: unknown = JSON.parse(candidate.metadata);
    return isRecord(metadata) && metadata.filetype === "application/octet-stream" &&
      typeof metadata.filename === "string" && metadata.filename.startsWith("iqgit-blob:") ? block.signature : null;
  });
  return match ?? undefined;
}

function siteTree(path: string, txId: string, hash: string) {
  return Buffer.from(JSON.stringify({ [path]: { txId, hash } }));
}

async function readSiteFile(url: string, bytes: number, signal: AbortSignal, range: false | { offset: number; total: number } = false) {
  const output = Buffer.alloc(bytes);
  let offset = 0;
  for await (const chunk of readHttpChunks(url, bytes, signal, range)) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

async function verifyWebSeed(url: string, archive: ChainArchive, signal: AbortSignal, onVerify?: WebSeedRequest["onVerify"]) {
  onVerify?.("file");
  const { bytes, payload } = archive;
  const digest = sha256.create();
  const windowSize = payload ? 4 * 1024 * 1024 : bytes;
  const sample = Buffer.alloc(Math.min(128, bytes));
  const sampleStart = payload ? bytes - sample.length : 0;
  const pieceLength = "pieceLength" in archive && archive.pieceLength || BLOCK_SIZE;
  const pieces = createPieceVerifier(
    bytes,
    pieceLength,
    "pieceHashes" in archive && archive.pieceHashes ? archive.pieceHashes : archive.blocks,
    (piece) => `The web seed did not match torrent piece ${piece}.`,
  );
  let received = 0;
  for (let offset = 0; offset < bytes; offset += windowSize) {
    const length = Math.min(windowSize, bytes - offset);
    const range = payload ? { offset, total: bytes } : false;
    for await (const chunk of readHttpChunks(url, length, signal, range)) {
      digest.update(chunk);
      const start = Math.max(received, sampleStart);
      const end = Math.min(received + chunk.length, sampleStart + sample.length);
      if (start < end) sample.set(chunk.subarray(start - received, end - received), start - sampleStart);
      pieces.update(chunk);
      received += chunk.length;
    }
  }
  if (received !== bytes || bytesToHex(digest.digest()) !== archive.sha256) throw new Error("The web seed did not return the verified file.");
  pieces.finish();
  onVerify?.("range");
  const check = await readSiteFile(url, sample.length, signal, { offset: sampleStart, total: bytes });
  if (!check.equals(sample)) throw new Error("The web seed returned the wrong byte range.");
}

export async function exportWebSeed({ archive, wallet, receipt, onReceipt, onVerify, gateway: endpoint }: WebSeedRequest, signal: AbortSignal) {
  if (!archive.singleFile || archive.bytes < 1) throw new Error("Web seeds require a public single-file v1 archive.");
  if (archive.singleSession) {
    const { info, urls } = resolveSingleSessionSeed(archive, endpoint);
    await verifyWebSeed(urls[0]!, archive, signal, onVerify);
    return torrentWithWebSeed(info, urls);
  }
  const info = archive.infoBytes ?? directInfo(archive.name, archive.bytes, archive.blocks);
  if (bytesToHex(sha1(info)) !== archive.info_hash) throw new Error("The torrent’s infohash could not be reproduced.");
  const gateway = webSeedGateway(endpoint);
  let manifest = archive.hasSeed ? archive.signature : receipt?.manifest;
  if (!manifest) {
    if (archive.bytes > OBJECT_LIMIT) throw new Error("This archive needs a published streamed payload.");
    const entry = archive.files[0];
    if (!entry) throw new Error("The archive has no downloadable file.");
    const [store, original, existing] = await Promise.all([
      writeSeedObjects({ archive, wallet, receipt, onReceipt }, signal),
      downloadChainFile(archive, entry, { signal }),
      receipt?.raw ? undefined : reusableBlob(archive, signal),
    ]);
    const file = Buffer.from(await original.arrayBuffer());
    const raw = await store("raw", file, WEB_SEED_PAYLOAD, existing);
    manifest = await store("manifest", siteTree(WEB_SEED_PAYLOAD, raw, archive.sha256),
      "forever-magnet-web-seed.json");
  }

  const url = webSeedFileUrl(gateway, manifest);
  await verifyWebSeed(url, archive, signal, onVerify);
  return torrentWithWebSeed(info, url);
}

export async function publishTorrentUrl(request: WebSeedRequest, metainfo: Uint8Array, signal: AbortSignal) {
  const gateway = webSeedGateway(request.gateway);
  const filename = `${request.archive.signature}.torrent`;
  const bytes = Buffer.from(metainfo);
  let site = request.receipt?.site;
  if (!site) {
    if (bytes.length > OBJECT_LIMIT) throw new Error("This .torrent is too large to publish as an IQ object.");
    const store = await writeSeedObjects(request, signal);
    const torrent = await store("torrent", bytes, filename);
    site = await store("site", siteTree(filename, torrent, bytesToHex(sha256(bytes))),
      "forever-magnet-torrent-site.json");
  }
  const url = `${gateway}/site/${site}/${filename}`;
  if (!(await readSiteFile(url, bytes.length, signal)).equals(bytes)) {
    throw new Error("The published .torrent differs from the verified export.");
  }
  return url;
}
