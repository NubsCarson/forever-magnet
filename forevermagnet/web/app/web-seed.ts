import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { downloadChainFile, OBJECT_LIMIT, openCodeInReader } from "./chain-archive.ts";
import { readGateway, webSeedGateway } from "./gateway.ts";
import { isRecord } from "./validation.ts";
import { directInfo, torrentWithWebSeed } from "./metainfo.ts";
import { connectSdk } from "./publisher.ts";

export interface WebSeedReceipt { raw?: string; manifest?: string; torrent?: string; site?: string }
interface WebSeedRequest {
  archive: ChainArchive;
  wallet: ConnectedWallet | null;
  receipt: WebSeedReceipt | null;
  onReceipt(receipt: WebSeedReceipt): void;
  gateway?: string;
}

const RAW_FILENAME = "payload.bin";
export const WEB_SEED_LIMIT = OBJECT_LIMIT;

async function writeSeedObjects({ wallet, receipt, onReceipt }: Pick<WebSeedRequest, "wallet" | "receipt" | "onReceipt">, signal: AbortSignal) {
  if (!wallet) throw new Error("Connect a wallet to publish the web seed.");
  const [{ connection, signer }, { codeIn }] = await Promise.all([
    connectSdk(wallet, signal), import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const reader = await openCodeInReader(connection, signal);
  const saved = { ...receipt };
  async function store(key: keyof WebSeedReceipt, bytes: Buffer, filename: string, type: string, existing?: string) {
    signal.throwIfAborted();
    const signature = saved[key] ?? existing ?? await codeIn(
      { connection, signer }, bytes.toString("base64"), filename, 0, type,
    );
    saved[key] = signature;
    onReceipt({ ...saved });
    if (!(await reader.read(signature))?.equals(bytes)) throw new Error(`Could not verify the published ${key} object.`);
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
  const response = await fetch(url, {
    credentials: "omit", redirect: "error",
    ...(range ? { headers: { Range: `bytes=0-${bytes - 1}` } } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(range ? 15_000 : 75_000)]),
  });
  if (!response.body || response.status !== (range ? 206 : 200)) {
    throw new Error(range ? "The gateway did not serve the requested byte range." : "The gateway could not serve the site file.");
  }
  const reader = response.body.getReader();
  const result = Buffer.alloc(bytes);
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > bytes) throw new Error("The gateway sent more bytes than expected.");
      result.set(value, offset);
      offset += value.byteLength;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
  if (offset !== bytes) throw new Error("The gateway sent fewer bytes than expected.");
  return result;
}

export async function exportWebSeed({ archive, wallet, receipt, onReceipt, gateway: endpoint }: WebSeedRequest, signal: AbortSignal) {
  if (!archive.singleFile || archive.bytes < 1 || archive.bytes > WEB_SEED_LIMIT) {
    throw new Error("Web seeds require a public single-file v1 archive up to 512 KiB.");
  }
  const info = archive.infoBytes ?? directInfo(archive.name, archive.bytes, archive.blocks);
  if (bytesToHex(sha1(info)) !== archive.info_hash) throw new Error("The torrent’s infohash could not be reproduced.");
  const gateway = webSeedGateway(endpoint);
  let manifest = receipt?.manifest;
  if (!manifest) {
    const entry = archive.files[0];
    if (!entry) throw new Error("The archive has no downloadable file.");
    const [store, original, existing] = await Promise.all([
      writeSeedObjects({ wallet, receipt, onReceipt }, signal),
      downloadChainFile(archive, entry, { signal }),
      receipt?.raw ? undefined : reusableBlob(archive, signal),
    ]);
    const file = Buffer.from(await original.arrayBuffer());
    const raw = await store("raw", file, `iqgit-blob:${RAW_FILENAME}`, "application/octet-stream", existing);
    manifest = await store("manifest", siteTree(RAW_FILENAME, raw, archive.sha256),
      "forever-magnet-web-seed.json", "application/json");
  }

  const url = `${gateway}/site/${manifest}/${RAW_FILENAME}`;
  const full = await readSiteFile(url, archive.bytes, signal);
  if (bytesToHex(sha256(full)) !== archive.sha256) throw new Error("The web seed did not return the verified file.");
  const range = await readSiteFile(url, Math.min(128, archive.bytes), signal, true);
  if (!range.equals(full.subarray(0, range.length))) throw new Error("The web seed returned the wrong byte range.");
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
