import type { WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import type { PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { ChainArchive } from "./chain-archive.ts";
import { browserCodec } from "./browser-codec.ts";
import { isBlockCodec } from "./archive-codec.ts";
import type { ArchiveCodec } from "./archive-codec.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { openCodeInReader } from "./chain-archive.ts";
import { CATALOG_REFERENCE_PREFIX, catalogSigner } from "./catalog.ts";
import { connectArchiveRpc, GENESIS_HASH } from "./gateway.ts";
import { BLOCK_SIZE, directInfoHash, matchTorrent, safeName, WEB_SEED_PAYLOAD } from "./metainfo.ts";
import { ARCHIVE_UPLOAD_FEE_ENABLED } from "./upload-fee-config.ts";
import type { ArchivePublishQuote, ArchivePublishSession, FundedUpload } from "./upload-fee.ts";

export { ARCHIVE_UPLOAD_FEE_ENABLED, hasPendingUpload } from "./upload-fee-config.ts";
export type { ArchivePublishQuote, ArchivePublishSession } from "./upload-fee.ts";

export type WalletTransaction = Transaction | VersionedTransaction;

interface PrepareOptions {
  signal: AbortSignal;
  onProgress?: (percent: number) => void;
  metainfo?: Blob;
  codec?: ArchiveCodec;
}

interface WalletEvents {
  disconnect(): void;
  accountChanged(key?: PublicKey | null): void;
}

export interface WalletProvider {
  publicKey?: PublicKey | null;
  on?<K extends keyof WalletEvents>(event: K, listener: WalletEvents[K]): void;
  removeListener?<K extends keyof WalletEvents>(event: K, listener: WalletEvents[K]): void;
  connect?(): Promise<{ publicKey?: PublicKey } | undefined>;
  disconnect?(): Promise<void> | void;
  signTransaction<T extends WalletTransaction>(transaction: T): Promise<T>;
  signAllTransactions?<T extends WalletTransaction>(transactions: T[]): Promise<T[]>;
  signMessage?(message: Uint8Array): Promise<{ signature: Uint8Array }>;
}

export interface ConnectedWallet { provider: WalletProvider; address: string }
export interface PublishProgress { done: number; total: number; percent: number }
export type ArchivePlan = Awaited<ReturnType<typeof prepareArchive>>;

declare global {
  interface Window {
    phantom?: { solana?: WalletProvider };
    solana?: WalletProvider;
  }
}

export { BLOCK_SIZE } from "./metainfo.ts";

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
const PACK_HEADER_SIZE = 12;
const FRAME_HEADER_SIZE = 5;

export function safeMime(value: string) {
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(value)
    ? value
    : "application/octet-stream";
}

export async function prepareArchive(file: File, { signal, onProgress, metainfo, codec = browserCodec }: PrepareOptions) {
  if (!file.size || file.size > MAX_FILE_BYTES) throw new Error("Choose a nonempty file up to 100 MiB.");
  const originalTorrent = metainfo && await matchTorrent(metainfo, file, signal);
  const archive = originalTorrent ? new Blob([file, originalTorrent.infoBytes]) : file;
  const packed = await codec.pack(archive, signal, onProgress);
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
    if (!isBlockCodec(codec) || !length || length > original.length || (codec === 0 && length !== original.length)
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

export async function connectWallet(): Promise<ConnectedWallet> {
  const provider = window.phantom?.solana ?? window.solana;
  if (!provider?.connect || typeof provider.signTransaction !== "function") {
    throw new Error("Open this page in a browser with a Solana wallet such as Phantom.");
  }
  const result = await provider.connect();
  const address = result?.publicKey?.toString() ?? provider.publicKey?.toString();
  if (!address) throw new Error("Your wallet did not return a Solana address.");
  return { provider, address };
}

export async function connectIqRpc(signal: AbortSignal) {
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

export async function connectSdk(wallet: ConnectedWallet, signal: AbortSignal) {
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
  const signer: WalletSigner = {
    publicKey: new PublicKey(wallet.address),
    signTransaction<T extends WalletTransaction>(transaction: T) {
      assertSelectedAccount();
      return wallet.provider.signTransaction(transaction);
    },
    async signAllTransactions<T extends WalletTransaction>(transactions: T[]) {
      assertSelectedAccount();
      if (wallet.provider.signAllTransactions) return wallet.provider.signAllTransactions(transactions);
      const signed: T[] = [];
      for (const transaction of transactions) signed.push(await signer.signTransaction(transaction));
      return signed;
    },
  };
  return { connection, signer };
}

const MANIFEST_OBJECT = { filename: "forever-magnet-manifest.json", filetype: "text/plain" };

function blockMetadata(plan: ArchivePlan, index: number) {
  return !plan.torrent && plan.blocks.length === 1 && plan.blocks[index]?.codec === 0
    ? { filename: `iqgit-blob:${WEB_SEED_PAYLOAD}`, filetype: "application/octet-stream" }
    : { filename: `forever-magnet-block-${index}`, filetype: "text/plain" };
}

function archiveManifest(plan: ArchivePlan, signatures: string[]) {
  return new TextEncoder().encode(JSON.stringify({
    version: 3, name: plan.name, mime: plan.mime, bytes: plan.bytes, sha256: plan.sha256,
    pieces: plan.blocks.map((block, index) => ({ signature: signatures[index], sha1: block.sha1, sha256: block.sha256, codec: block.codec })),
    ...(plan.torrent ? { torrent: plan.torrent } : {}),
  }));
}

function archiveIdentity(plan: ArchivePlan) {
  return `${plan.infoHash}:${bytesToHex(sha256(archiveManifest(plan, [])))}`;
}

export async function quoteArchivePublish(plan: ArchivePlan, wallet: ConnectedWallet, signal: AbortSignal) {
  if (!ARCHIVE_UPLOAD_FEE_ENABLED) return null;
  const connection = await connectIqRpc(signal);
  const { quoteUpload } = await import("./upload-fee.ts");
  const objects = plan.blocks.map((block, index) => ({ bytes: block.object.size, ...blockMetadata(plan, index) }));
  const placeholderSignatures = plan.blocks.map(() => "1".repeat(88));
  objects.push({ bytes: archiveManifest(plan, placeholderSignatures).byteLength, ...MANIFEST_OBJECT });
  return quoteUpload(connection, wallet, archiveIdentity(plan), plan.bytes, objects, signal);
}

export async function returnUploadBalance(wallet: ConnectedWallet, session: ArchivePublishSession, signal: AbortSignal) {
  const connection = await connectIqRpc(signal);
  const { recoverUpload } = await import("./upload-fee.ts");
  return recoverUpload(connection, wallet, session, signal);
}

export async function completeArchiveUpload(wallet: ConnectedWallet, session: ArchivePublishSession, signal: AbortSignal) {
  const { completeArchiveUpload: completeUpload } = await import("./upload-fee.ts");
  return completeUpload(wallet, session, signal);
}

export async function publishArchive(plan: ArchivePlan, wallet: ConnectedWallet, receipts: string[], signal: AbortSignal,
  onProgress: (progress: PublishProgress) => void, quote?: ArchivePublishQuote | null, session?: ArchivePublishSession) {
  const [{ connection, signer }, { codeIn }] = await Promise.all([
    connectSdk(wallet, signal),
    import("@iqlabs-official/solana-sdk/writer"),
  ]);
  if (ARCHIVE_UPLOAD_FEE_ENABLED) {
    if (!quote || !session) throw new Error("Review the upload fee before publishing.");
    const { fundAndPublish } = await import("./upload-fee.ts");
    return fundAndPublish(connection, wallet, signer, archiveIdentity(plan), quote, session, signal, writeArchive);
  }
  return writeArchive();

  async function writeArchive(upload?: FundedUpload) {
    const reader = await openCodeInReader(connection, signal);
    const total = plan.blocks.length + 1;
    const completed = upload?.receipts ?? receipts;
    async function inscribe(original: Buffer, index: number, { filename, filetype }: typeof MANIFEST_OBJECT) {
      signal.throwIfAborted();
      let receipt = completed[index];
      if (!receipt) {
        const data = original.toString("base64");
        const track = (percent: number) => onProgress({ done: index, total, percent });
        const final = index === plan.blocks.length;
        if (upload) {
          receipt = await upload.writeObject(async (rpc, payer, signFinal) => codeIn(
            { connection: rpc, signer: final ? await catalogSigner(payer, plan.infoHash, signFinal) : payer },
            data, filename, 0, filetype, track,
          ));
          if (!final) upload.recordBlock(index, receipt);
        } else {
          const writer = final ? await catalogSigner(signer, plan.infoHash) : signer;
          receipt = await codeIn({ connection, signer: writer }, data, filename, 0, filetype, track);
          completed[index] = receipt;
        }
      }
      signal.throwIfAborted();
      if (!(await reader.read(receipt))?.equals(original)) {
        throw new Error("A Code-In object could not be verified against the local bytes.");
      }
      onProgress({ done: index + 1, total, percent: 0 });
      return receipt;
    }

    const signatures: string[] = [];
    onProgress({ done: 0, total, percent: 0 });
    for (const [index, block] of plan.blocks.entries()) {
      signatures.push(await inscribe(Buffer.from(await block.object.arrayBuffer()), index, blockMetadata(plan, index)));
    }
    return inscribe(Buffer.from(archiveManifest(plan, signatures)), total - 1, MANIFEST_OBJECT);
  }
}

export async function publishCatalogPointer(archive: ChainArchive, wallet: ConnectedWallet, signal: AbortSignal) {
  const [{ connection, signer }, { codeIn }] = await Promise.all([
    connectSdk(wallet, signal), import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const writer = await catalogSigner(signer, archive.info_hash);
  const pointer = Buffer.from(CATALOG_REFERENCE_PREFIX + archive.signature);
  signal.throwIfAborted();
  const receipt = await codeIn({ connection, signer: writer }, pointer.toString("base64"),
    "forever-magnet-catalog.txt", 0, "text/plain");
  const reader = await openCodeInReader(connection, signal);
  if (!(await reader.read(receipt))?.equals(pointer)) {
    throw new Error("The catalog reference could not be verified. Search the catalog before retrying.");
  }
}
