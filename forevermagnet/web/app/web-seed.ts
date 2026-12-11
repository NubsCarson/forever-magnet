import { readHttpChunks } from "./http-chunks.ts";
import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { downloadChainFile, OBJECT_LIMIT, openCodeInReader } from "./chain-archive.ts";
import { connectArchiveRead, connectionSettings, gatewayOrigin, notifyGatewayTable, readGateway, webSeedGateway } from "./gateway.ts";
import { indexReference, referenceSigner } from "./catalog.ts";
import { isRecord } from "./validation.ts";
import { directInfo, torrentWithWebSeed, WEB_SEED_PAYLOAD } from "./metainfo.ts";
import { connectSdk } from "./publisher.ts";

export interface WebSeedReceipt { raw?: string; manifest?: string; torrent?: string; site?: string }
interface WebSeedRequest {
  archive: ChainArchive;
  wallet: ConnectedWallet | null;
  receipt: WebSeedReceipt | null;
  onReceipt(receipt: WebSeedReceipt): void;
  onVerify?(part: "file" | "range"): void;
  gateway?: string;
  verify?: boolean;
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

export function singleSessionWebSeedUrls(primaryGateway: string, sourceSig: string, bytes?: number) {
  const urls = [singleSessionMediaUrl(primaryGateway, sourceSig)];
  if (bytes !== undefined && bytes > FALLBACK_WEB_SEED_MAX_BYTES) return urls;
  for (const fallback of connectionSettings.fallbacks) {
    if (!fallback) continue;
    try {
      const origin = gatewayOrigin(fallback);
      const candidate = singleSessionMediaUrl(origin, sourceSig);
      if (!urls.includes(candidate)) urls.push(candidate);
    } catch { /* Skip invalid fallback URLs. */ }
  }
  return urls;
}

export function webSeedMagnet(hash: string, name: string, gateway: string, manifest: string, torrentUrl?: string, sourceSig?: string) {
  const ws = sourceSig ? singleSessionMediaUrl(gateway, sourceSig) : webSeedFileUrl(gateway, manifest);
  const params = new URLSearchParams({ dn: name, ws });
  if (sourceSig) params.set("tr", trackerAnnounceUrl(gateway, manifest));
  const xs = torrentUrl || (sourceSig ? torrentFileUrl(gateway, manifest) : "");
  if (xs) params.set("xs", xs);
  return "magnet:?xt=urn:btih:" + hash + "&" + params.toString();
}

export function buildSingleSessionTorrent(archive: ChainArchive, endpoint?: string) {
  if (!archive.singleFile || archive.bytes < 1 || !archive.singleSession) {
    throw new Error("Instant .torrent export requires a v7 single-session archive.");
  }
  const info = archive.infoBytes;
  if (!info || bytesToHex(sha1(info)) !== archive.info_hash) {
    throw new Error("This v7 archive does not include BitTorrent v1 piece hashes.");
  }
  const gateway = webSeedGateway(endpoint);
  const urls = singleSessionWebSeedUrls(gateway, archive.singleSession.sourceSig, archive.bytes);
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
  async function store(key: keyof WebSeedReceipt, bytes: Buffer, filename: string, type: string, existing?: string) {
    signal.throwIfAborted();
    let signature = saved[key] ?? existing;
    if (!signature) {
      const writer = key === "manifest" ? await referenceSigner(signer, [await seedReference(archive.sha256)]) : signer;
      signature = await codeIn({ connection, signer: writer }, bytes.toString("base64"), filename, 0, type);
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

async function readSiteFile(url: string, bytes: number, signal: AbortSignal, range = false) {
  const output = Buffer.alloc(bytes);
  let offset = 0;
  for await (const chunk of readHttpChunks(url, bytes, signal, range)) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

export async function exportWebSeed({ archive, wallet, receipt, onReceipt, onVerify, gateway: endpoint, verify = true }: WebSeedRequest, signal: AbortSignal) {
  if (!archive.singleFile || archive.bytes < 1) throw new Error("Web seeds require a public single-file v1 archive.");
  if (archive.singleSession) {
    if (!verify) return buildSingleSessionTorrent(archive, endpoint);
    const info = archive.infoBytes;
    if (!info || bytesToHex(sha1(info)) !== archive.info_hash) {
      throw new Error("This v7 archive does not include BitTorrent v1 piece hashes.");
    }
    const gateway = webSeedGateway(endpoint);
    const urls = singleSessionWebSeedUrls(gateway, archive.singleSession.sourceSig, archive.bytes);
    const primaryUrl = urls[0]!;
    onVerify?.("file");
    const digest = sha256.create();
    const prefix = Buffer.alloc(Math.min(128, archive.bytes));
    let sampled = 0;
    for await (const chunk of readHttpChunks(primaryUrl, archive.bytes, signal, false)) {
      digest.update(chunk);
      const part = chunk.subarray(0, prefix.length - sampled);
      prefix.set(part, sampled);
      sampled += part.length;
    }
    if (bytesToHex(digest.digest()) !== archive.sha256) throw new Error("The web seed did not return the verified file.");
    onVerify?.("range");
    const range = await readSiteFile(primaryUrl, prefix.length, signal, true);
    if (!range.equals(prefix)) throw new Error("The web seed returned the wrong byte range.");
    return torrentWithWebSeed(info, urls);
  }
  const info = archive.infoBytes ?? directInfo(archive.name, archive.bytes, archive.blocks);
  if (bytesToHex(sha1(info)) !== archive.info_hash) throw new Error("The torrent’s infohash could not be reproduced.");
  const gateway = webSeedGateway(endpoint);
  let manifest = receipt?.manifest;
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
    const raw = await store("raw", file, `iqgit-blob:${WEB_SEED_PAYLOAD}`, "application/octet-stream", existing);
    manifest = await store("manifest", siteTree(WEB_SEED_PAYLOAD, raw, archive.sha256),
      "forever-magnet-web-seed.json", "application/json");
  }

  const url = webSeedFileUrl(gateway, manifest);
  onVerify?.("file");
  const digest = sha256.create();
  const prefix = Buffer.alloc(Math.min(128, archive.bytes));
  let sampled = 0;
  for await (const chunk of readHttpChunks(url, archive.bytes, signal, false)) {
    digest.update(chunk);
    const part = chunk.subarray(0, prefix.length - sampled);
    prefix.set(part, sampled);
    sampled += part.length;
  }
  if (bytesToHex(digest.digest()) !== archive.sha256) throw new Error("The web seed did not return the verified file.");
  onVerify?.("range");
  const range = await readSiteFile(url, prefix.length, signal, true);
  if (!range.equals(prefix)) throw new Error("The web seed returned the wrong byte range.");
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
    const torrent = await store("torrent", bytes, `iqgit-blob:${filename}`, "application/octet-stream");
    site = await store("site", siteTree(filename, torrent, bytesToHex(sha256(bytes))),
      "forever-magnet-torrent-site.json", "application/json");
  }
  const url = `${gateway}/site/${site}/${filename}`;
  if (!(await readSiteFile(url, bytes.length, signal)).equals(bytes)) {
    throw new Error("The published .torrent differs from the verified export.");
  }
  return url;
}
