import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { downloadChainFile, OBJECT_LIMIT, openCodeInReader } from "./chain-archive.ts";
import { webSeedGateway } from "./gateway.ts";
import { directInfo, torrentWithWebSeed } from "./metainfo.ts";
import { connectSdk } from "./publisher.ts";

export interface WebSeedReceipt { raw?: string; manifest?: string }
interface WebSeedRequest {
  archive: ChainArchive;
  wallet: ConnectedWallet | null;
  receipt: WebSeedReceipt | null;
  onReceipt(receipt: WebSeedReceipt): void;
  gateway?: string;
}

const RAW_FILENAME = "payload.bin";
export const WEB_SEED_LIMIT = OBJECT_LIMIT;

async function readWebSeed(url: string, bytes: number, signal: AbortSignal, range: boolean) {
  const response = await fetch(url, {
    credentials: "omit", redirect: "error",
    ...(range ? { headers: { Range: `bytes=0-${bytes - 1}` } } : {}),
    signal: AbortSignal.any([signal, AbortSignal.timeout(range ? 15_000 : 75_000)]),
  });
  if (!response.body || response.status !== (range ? 206 : 200)) {
    throw new Error(range ? "The gateway did not serve the requested byte range." : "The gateway could not serve the raw file.");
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
  const saved = { ...receipt };
  if (!saved.manifest) {
    if (!wallet) throw new Error("Connect a wallet to publish the web seed.");
    const entry = archive.files[0];
    if (!entry) throw new Error("The archive has no downloadable file.");
    const [{ connection, signer }, { codeIn }, original] = await Promise.all([
      connectSdk(wallet, signal), import("@iqlabs-official/solana-sdk/writer"),
      downloadChainFile(archive, entry, { signal }),
    ]);
    const file = Buffer.from(await original.arrayBuffer());
    const reader = await openCodeInReader(connection, signal);
    signal.throwIfAborted();
    if (!saved.raw) {
      saved.raw = await codeIn({ connection, signer }, file.toString("base64"),
        `iqgit-blob:${RAW_FILENAME}`, 0, "application/octet-stream");
      onReceipt({ ...saved });
    }
    if (!(await reader.read(saved.raw))?.equals(file)) throw new Error("The raw Code-In object failed readback.");
    const tree = Buffer.from(JSON.stringify({ [RAW_FILENAME]: { txId: saved.raw, hash: archive.sha256 } }));
    signal.throwIfAborted();
    saved.manifest = await codeIn({ connection, signer }, tree.toString("base64"),
      "forever-magnet-web-seed.json", 0, "application/json");
    onReceipt({ ...saved });
    if (!(await reader.read(saved.manifest))?.equals(tree)) throw new Error("The web seed manifest failed readback.");
  }

  const url = `${gateway}/site/${saved.manifest}/${RAW_FILENAME}`;
  const full = await readWebSeed(url, archive.bytes, signal, false);
  if (bytesToHex(sha256(full)) !== archive.sha256) throw new Error("The web seed did not return the verified file.");
  const range = await readWebSeed(url, Math.min(128, archive.bytes), signal, true);
  if (!range.equals(full.subarray(0, range.length))) throw new Error("The web seed returned the wrong byte range.");
  return torrentWithWebSeed(info, url);
}
