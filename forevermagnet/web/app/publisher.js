import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { openCodeInReader } from "./chain-archive.js";
import { CATALOG_REFERENCE_PREFIX, catalogSigner } from "./catalog.js";
import { connectArchiveRpc, GENESIS_HASH } from "./gateway.js";
import { BLOCK_SIZE, directInfoHash, matchTorrent, safeName } from "./metainfo.js";

export { BLOCK_SIZE } from "./metainfo.js";

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
const PACK_HEADER_SIZE = 12;
const FRAME_HEADER_SIZE = 5;

export function safeMime(value) {
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(value)
    ? value
    : "application/octet-stream";
}

function packFile(file, onProgress, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(new URL("./compression-worker.js", document.baseURI));
    function finish(error, packed) {
      worker.terminate();
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(packed);
    }
    function abort() { finish(signal.reason); }
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.error) finish(new Error(data.error));
      else if (data.packed) finish(null, data.packed);
      else onProgress?.(data.progress);
    };
    worker.onerror = () => finish(new Error("Could not start browser compression."));
    worker.onmessageerror = () => finish(new Error("Could not read the browser compressor response."));
    worker.postMessage(file);
  });
}

export async function prepareArchive(file, signal, onProgress, metainfo) {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Choose a nonempty file up to 100 MiB.");
  const originalTorrent = metainfo && await matchTorrent(metainfo, file, signal);
  const archive = originalTorrent ? new Blob([file, originalTorrent.infoBytes]) : file;
  const packed = await packFile(archive, onProgress, signal);
  const header = await packed.slice(0, PACK_HEADER_SIZE).arrayBuffer();
  if (header.byteLength !== PACK_HEADER_SIZE
    || new TextDecoder().decode(header.slice(0, 4)) !== "FMB1"
    || new DataView(header).getBigUint64(4, true) !== BigInt(archive.size)) {
    throw new Error("The browser compressor returned an invalid archive.");
  }

  const blocks = [];
  const complete = sha256.create();
  let cursor = PACK_HEADER_SIZE;
  let storedBytes = 0;
  for (let offset = 0; offset < archive.size; offset += BLOCK_SIZE) {
    signal.throwIfAborted();
    const original = new Uint8Array(await archive.slice(offset, offset + BLOCK_SIZE).arrayBuffer());
    const frame = await packed.slice(cursor, cursor + FRAME_HEADER_SIZE).arrayBuffer();
    if (frame.byteLength !== FRAME_HEADER_SIZE) throw new Error("A compressed block header is missing.");
    const view = new DataView(frame);
    const codec = view.getUint8(0);
    const length = view.getUint32(1, true);
    cursor += FRAME_HEADER_SIZE;
    if (codec > 3 || !length || length > original.length || (codec === 0 && length !== original.length)
      || cursor + length > packed.size) {
      throw new Error("A compressed block has an invalid codec or length.");
    }
    const object = packed.slice(cursor, cursor + length);
    if (codec === 0 && !Buffer.from(original).equals(Buffer.from(await object.arrayBuffer()))) {
      throw new Error("An uncompressed block differs from the original file.");
    }
    if (offset < file.size) complete.update(original.subarray(0, file.size - offset));
    blocks.push({
      object, codec,
      sha1: bytesToHex(sha1(original)),
      sha256: bytesToHex(sha256(original)),
    });
    storedBytes += object.size;
    cursor += length;
  }
  if (cursor !== packed.size) throw new Error("The archive has trailing data.");
  const name = safeName(originalTorrent?.name ?? file.name);
  return {
    blocks, storedBytes, bytes: file.size, name,
    mime: originalTorrent ? "application/octet-stream" : safeMime(file.type),
    sha256: bytesToHex(complete.digest()), torrent: originalTorrent?.torrent,
    infoHash: originalTorrent?.torrent.info_hash ?? directInfoHash(name, file.size, blocks),
  };
}

export async function connectWallet() {
  const provider = window.phantom?.solana ?? window.solana;
  if (!provider?.connect || !provider.signTransaction) {
    throw new Error("Open this page in a browser with a Solana wallet such as Phantom.");
  }
  const result = await provider.connect();
  const address = result?.publicKey?.toString() ?? provider.publicKey?.toString();
  if (!address) throw new Error("Your wallet did not return a Solana address.");
  return { provider, address };
}

export async function connectIqRpc(signal) {
  const [connection, { setRpcUrl }] = await Promise.all([
    connectArchiveRpc(signal), import("@iqlabs-official/solana-sdk"),
  ]);
  setRpcUrl(connection.rpcEndpoint);
  if (GENESIS_HASH && await connection.getGenesisHash() !== GENESIS_HASH) {
    throw new Error("The configured Solana RPC returned the wrong genesis hash.");
  }
  signal.throwIfAborted();
  return connection;
}

export async function connectSdk(wallet, signal) {
  if (!GENESIS_HASH) throw new Error("Set the Solana network genesis hash before enabling wallet writes.");
  const [connection, { PublicKey }] = await Promise.all([
    connectIqRpc(signal), import("@solana/web3.js"),
  ]);
  function assertSelectedAccount() {
    signal.throwIfAborted();
    const selected = wallet.provider.publicKey;
    if (selected !== undefined && selected?.toString() !== wallet.address) {
      throw new Error("The wallet account changed. Reconnect before publishing.");
    }
  }
  const signer = {
    publicKey: new PublicKey(wallet.address),
    signTransaction(transaction) {
      assertSelectedAccount();
      return wallet.provider.signTransaction(transaction);
    },
  };
  if (wallet.provider.signAllTransactions) {
    signer.signAllTransactions = (transactions) => {
      assertSelectedAccount();
      return wallet.provider.signAllTransactions(transactions);
    };
  }
  return { connection, signer };
}

export async function publishArchive(plan, wallet, receipts, signal, onProgress) {
  const [{ connection, signer }, { codeIn }] = await Promise.all([
    connectSdk(wallet, signal),
    import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const reader = await openCodeInReader(connection, signal);
  const total = plan.blocks.length + 1;
  async function inscribe(bytes, index, filename) {
    signal.throwIfAborted();
    const original = Buffer.from(bytes);
    if (!receipts[index]) {
      const writer = index === plan.blocks.length ? await catalogSigner(signer, plan.infoHash) : signer;
      receipts[index] = await codeIn(
        { connection, signer: writer }, original.toString("base64"), filename, 0, "text/plain",
        (percent) => onProgress({ done: index, total, percent }),
      );
    }
    signal.throwIfAborted();
    if (!(await reader.read(receipts[index])).equals(original)) {
      throw new Error("A Code-In object could not be verified against the local bytes.");
    }
    onProgress({ done: index + 1, total, percent: 0 });
    return receipts[index];
  }

  const pieces = [];
  onProgress({ done: 0, total, percent: 0 });
  for (const [index, block] of plan.blocks.entries()) {
    const signature = await inscribe(await block.object.arrayBuffer(), index, `forever-magnet-block-${index}`);
    pieces.push({ signature, sha1: block.sha1, sha256: block.sha256, codec: block.codec });
  }
  const manifest = {
    version: 3, name: plan.name, mime: plan.mime, bytes: plan.bytes, sha256: plan.sha256, pieces,
    ...(plan.torrent ? { torrent: plan.torrent } : {}),
  };
  return inscribe(new TextEncoder().encode(JSON.stringify(manifest)), total - 1, "forever-magnet-manifest.json");
}

export async function publishCatalogPointer(archive, wallet, signal) {
  const [{ connection, signer }, { codeIn }] = await Promise.all([
    connectSdk(wallet, signal), import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const writer = await catalogSigner(signer, archive.info_hash);
  const pointer = Buffer.from(CATALOG_REFERENCE_PREFIX + archive.signature);
  signal.throwIfAborted();
  const receipt = await codeIn({ connection, signer: writer }, pointer.toString("base64"),
    "forever-magnet-catalog.txt", 0, "text/plain");
  const reader = await openCodeInReader(connection, signal);
  if (!(await reader.read(receipt)).equals(pointer)) {
    throw new Error("The catalog reference could not be verified. Search the catalog before retrying.");
  }
}
