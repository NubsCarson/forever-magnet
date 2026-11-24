import type { WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import type { Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { ChainArchive } from "./chain-archive.ts";
import { browserCodec } from "./browser-codec.ts";
import type { ArchiveCodec, BlockCodec } from "./archive-codec.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { INDEX_REFERENCE_BYTES, MAX_BLOCKS, OBJECT_LIMIT, PAGES_PER_GROUP, PIECES_PER_PAGE, openCodeInReader } from "./chain-archive.ts";
import { CATALOG_REFERENCE_PREFIX, catalogSigner } from "./catalog.ts";
import { connectArchiveRpc, GENESIS_HASH, STREAMED_WEB_SEEDS_ENABLED, surfpoolWalletEnabled } from "./gateway.ts";
import { BLOCK_SIZE, directInfo, directInfoHash, matchTorrent, MAX_METAINFO_BYTES, safeName, WEB_SEED_PAYLOAD } from "./metainfo.ts";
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

export interface ConnectedWallet {
  provider: WalletProvider;
  address: string;
  /** Available only to the CLI, which opens an operator-provided keypair file. */
  localKeypair?: Keypair;
}
export interface PublishProgress { done: number; total: number; percent: number }
export type ArchivePlan = Awaited<ReturnType<typeof prepareArchive>>;

declare global {
  interface Window {
    phantom?: { solana?: WalletProvider };
    solana?: WalletProvider;
  }
}

export { BLOCK_SIZE } from "./metainfo.ts";

const PLACEHOLDER_SIGNATURE = "1".repeat(88);
const placeholderBlock = { sha1: "0".repeat(40), sha256: "0".repeat(64), codec: 0 as const };
const referenceBytes = JSON.stringify({ signature: PLACEHOLDER_SIGNATURE, ...placeholderBlock }).length + 1;
export const MAX_FILE_BYTES = MAX_BLOCKS * BLOCK_SIZE;

interface ManifestPlan {
  name: string;
  mime: string;
  bytes: number;
  sha256: string;
  blocks: readonly { sha1: string; sha256: string; codec: BlockCodec }[];
  torrent: { info_bytes: number; info_hash: string } | undefined;
}

export function safeMime(value: string) {
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i.test(value)
    ? value
    : "application/octet-stream";
}

async function generateLargeTorrent(file: File, signal: AbortSignal) {
  const name = safeName(file.name);
  let pieceLength = 4 * 1024 * 1024;
  while (Math.ceil(file.size / pieceLength) > Math.floor((MAX_METAINFO_BYTES - 1024) / 20)) pieceLength *= 2;
  const hashes = [];
  let digest = sha1.create();
  for (let offset = 0; offset < file.size; offset += BLOCK_SIZE) {
    signal.throwIfAborted();
    const end = Math.min(offset + BLOCK_SIZE, file.size);
    digest.update(new Uint8Array(await file.slice(offset, end).arrayBuffer()));
    if (end % pieceLength === 0 || end === file.size) {
      hashes.push({ sha1: bytesToHex(digest.digest()) });
      digest = sha1.create();
    }
  }
  signal.throwIfAborted();
  const infoBytes = directInfo(name, file.size, hashes, pieceLength);
  return { name, infoBytes, torrent: { info_bytes: infoBytes.length, info_hash: bytesToHex(sha1(infoBytes)) } };
}

export async function prepareArchive(file: File, { signal, onProgress, metainfo, codec = browserCodec }: PrepareOptions) {
  if (!file.size) throw new Error("Choose a nonempty file.");
  if (file.size > MAX_FILE_BYTES) throw new Error("This file exceeds the archive block limit.");
  const originalTorrent = metainfo ? await matchTorrent(metainfo, file, signal)
    : file.size > BLOCK_SIZE * PIECES_PER_PAGE * PAGES_PER_GROUP ? await generateLargeTorrent(file, signal) : undefined;
  const source = originalTorrent ? new Blob([file, originalTorrent.infoBytes]) : file;
  const name = safeName(originalTorrent?.name ?? file.name);
  const mime = metainfo ? "application/octet-stream" : safeMime(file.type);
  const total = Math.ceil(source.size / BLOCK_SIZE);
  const torrent = originalTorrent?.torrent;
  if (total > MAX_BLOCKS) throw new Error("This file and its torrent metadata exceed the archive block limit.");
  const singleObjectSeed = file.size <= OBJECT_LIMIT ? PLACEHOLDER_SIGNATURE : undefined;
  const streamSeed = STREAMED_WEB_SEEDS_ENABLED && file.size > OBJECT_LIMIT;
  const header = { name, mime, bytes: file.size, torrent, sha256: placeholderBlock.sha256, blocks: [] };
  const inlineBytes = archiveManifest(header, [], singleObjectSeed, streamSeed).byteLength
    + total * referenceBytes - 1;
  const paged = inlineBytes > OBJECT_LIMIT;
  const pageSizes = paged ? Array.from({ length: Math.ceil(total / PIECES_PER_PAGE) }, (_, index) =>
    1 + referenceBytes * Math.min(total - index * PIECES_PER_PAGE, PIECES_PER_PAGE)) : [];
  const groupSizes = pageSizes.length > PAGES_PER_GROUP
    ? Array.from({ length: Math.ceil(pageSizes.length / PAGES_PER_GROUP) }, (_, index) =>
      1 + INDEX_REFERENCE_BYTES * Math.min(pageSizes.length - index * PAGES_PER_GROUP, PAGES_PER_GROUP)) : [];
  const rootReferences = (groupSizes.length ? groupSizes : pageSizes).map(() => ({
    signature: PLACEHOLDER_SIGNATURE, sha256: placeholderBlock.sha256,
  }));
  const manifestBytes = paged ? archiveManifest(header, [], undefined, streamSeed, rootReferences, groupSizes.length > 0).byteLength
    : inlineBytes;
  if (manifestBytes > OBJECT_LIMIT) throw new Error("This archive exceeds the Code-In index size limit.");

  const blocks = [];
  const complete = sha256.create();
  const encoder = codec.openEncoder(signal);
  let storedBytes = 0;
  onProgress?.(0);
  try {
    for (let offset = 0; offset < source.size; offset += BLOCK_SIZE) {
      signal.throwIfAborted();
      const original = new Uint8Array(await source.slice(offset, offset + BLOCK_SIZE).arrayBuffer());
      if (offset < file.size) complete.update(original.subarray(0, file.size - offset));
      const pieceSha1 = bytesToHex(sha1(original));
      const pieceSha256 = bytesToHex(sha256(original));
      const packed = await encoder.encode(original);
      const storedSha256 = bytesToHex(sha256(packed.bytes));
      if (packed.codec === 0 && storedSha256 !== pieceSha256) throw new Error("An uncompressed block differs from the original file.");
      blocks.push({ bytes: packed.bytes.length, codec: packed.codec, sha1: pieceSha1, sha256: pieceSha256, storedSha256 });
      onProgress?.(Math.floor(100 * blocks.length / total));
    }
  } finally {
    encoder.close();
  }
  signal.throwIfAborted();
  const storedIndices = new Map<string, number>();
  const objectIndices = blocks.map((block, index) => {
    if (!paged) {
      storedBytes += block.bytes;
      return index;
    }
    const prior = storedIndices.get(block.storedSha256);
    if (prior !== undefined) return prior;
    const next = storedIndices.size;
    storedIndices.set(block.storedSha256, next);
    storedBytes += block.bytes;
    return next;
  });
  const storageObjects = paged ? storedIndices.size : blocks.length;
  const seedPayload = file.size <= OBJECT_LIMIT && (originalTorrent || blocks.length !== 1 || blocks[0]?.codec !== 0) ? file : null;
  return {
    source, codec, blocks, storedBytes, bytes: file.size, name, manifestBytes, objectIndices, pageSizes, groupSizes,
    seedPayload, streamSeed, objectCount: storageObjects + pageSizes.length + groupSizes.length + 1 + Number(Boolean(seedPayload)),
    mime, sha256: bytesToHex(complete.digest()), torrent,
    infoHash: torrent?.info_hash ?? directInfoHash(name, file.size, blocks),
  };
}

export async function connectWallet(): Promise<ConnectedWallet | null> {
  if (typeof __FM_SURFPOOL_WALLET__ !== "undefined" && __FM_SURFPOOL_WALLET__ && surfpoolWalletEnabled) {
    const { connectSurfpoolWallet } = await import("./surfpool-wallet.ts");
    return connectSurfpoolWallet();
  }
  const provider = window.phantom?.solana ?? window.solana;
  if (!provider?.connect || typeof provider.signTransaction !== "function") {
    return null;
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
  if (GENESIS_HASH && await connection.getGenesisHash() !== GENESIS_HASH) {
    throw new Error("The configured Solana RPC returned the wrong genesis hash.");
  }
  signal.throwIfAborted();
  setRpcUrl(connection.rpcEndpoint);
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
const INDEX_OBJECT = { filename: "forever-magnet-index.json", filetype: "text/plain" };

function blockMetadata(plan: ArchivePlan, index: number) {
  return !plan.torrent && plan.blocks.length === 1 && plan.blocks[index]?.codec === 0
    ? { filename: `iqgit-blob:${WEB_SEED_PAYLOAD}`, filetype: "application/octet-stream" }
    : { filename: `forever-magnet-block-${index}`, filetype: "text/plain" };
}

function blockReferences(blocks: ManifestPlan["blocks"], signatures: string[]) {
  return blocks.map((block, index) => ({ signature: signatures[index], sha1: block.sha1, sha256: block.sha256, codec: block.codec }));
}

function archiveManifest(plan: ManifestPlan, signatures: string[], seed?: string, streamSeed = false,
  index?: { signature: string; sha256: string }[], grouped = false) {
  return new TextEncoder().encode(JSON.stringify({
    version: grouped ? 5 : index ? 4 : 3, name: plan.name, mime: plan.mime, bytes: plan.bytes, sha256: plan.sha256,
    ...(index ? { [grouped ? "pieceGroups" : "piecePages"]: index } : { pieces: blockReferences(plan.blocks, signatures) }),
    ...(plan.torrent ? { torrent: plan.torrent } : {}),
    ...(seed ? { [WEB_SEED_PAYLOAD]: { txId: seed, hash: plan.sha256 } } : {}),
    ...(streamSeed ? { [WEB_SEED_PAYLOAD]: { stream: "forever-magnet-v1", hash: plan.sha256 } } : {}),
  }));
}

function archiveIdentity(plan: ArchivePlan) {
  // Preserve identities for the existing streamed upload journals. A stock upload has a different root and quote.
  const seedMode = plan.bytes > OBJECT_LIMIT && !plan.streamSeed ? ":browser-only" : "";
  if (plan.groupSizes.length) {
    const { name, mime, bytes, sha256: payloadHash, torrent } = plan;
    const header = archiveManifest({ name, mime, bytes, sha256: payloadHash, torrent, blocks: [] }, [], undefined, true, [], true);
    return `${plan.infoHash}:${bytesToHex(sha256(header))}:paged-v5${seedMode}`;
  }
  return `${plan.infoHash}:${bytesToHex(sha256(archiveManifest(plan, [])))}${plan.pageSizes.length ? ":paged-v4" : ""}${seedMode}`;
}

export async function quoteArchivePublish(plan: ArchivePlan, wallet: ConnectedWallet, signal: AbortSignal) {
  if (!ARCHIVE_UPLOAD_FEE_ENABLED) return null;
  const connection = await connectIqRpc(signal);
  const { quoteUpload } = await import("./upload-fee.ts");
  const objects = [];
  for (const [index, block] of plan.blocks.entries()) {
    if (plan.objectIndices[index] === objects.length) objects.push({ bytes: block.bytes, ...blockMetadata(plan, index) });
  }
  for (const bytes of [...plan.pageSizes, ...plan.groupSizes]) objects.push({ bytes, ...INDEX_OBJECT });
  if (plan.seedPayload) objects.push({ bytes: plan.bytes, filename: `iqgit-blob:${WEB_SEED_PAYLOAD}`, filetype: "application/octet-stream" });
  objects.push({ bytes: plan.manifestBytes, ...MANIFEST_OBJECT });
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
  const localKeypair = wallet.localKeypair;
  if (localKeypair && !localKeypair.publicKey.equals(signer.publicKey)) throw new Error("The local keypair does not match the publishing wallet.");
  if (ARCHIVE_UPLOAD_FEE_ENABLED) {
    if (!quote || !session) throw new Error("Review the upload fee before publishing.");
    const { fundAndPublish } = await import("./upload-fee.ts");
    return fundAndPublish(connection, wallet, signer, archiveIdentity(plan), quote, session, signal, writeArchive);
  }
  return writeArchive();

  async function writeArchive(upload?: FundedUpload) {
    const reader = await openCodeInReader(connection, signal);
    const fastInline = upload && surfpoolWalletEnabled && plan.pageSizes.length > 0
      ? (await import("./upload-fee.ts")).fitsInlineCodeIn : undefined;
    const total = upload?.legacyManifest ? plan.blocks.length + 1 : plan.objectCount;
    const completed = upload?.receipts ?? receipts;
    let verified = 0;
    async function inscribe(original: Buffer, index: number, { filename, filetype }: typeof MANIFEST_OBJECT) {
      signal.throwIfAborted();
      let receipt = completed[index];
      if (!receipt) {
        const data = original.toString("base64");
        const track = (percent: number) => onProgress({ done: verified, total, percent });
        const final = index === total - 1;
        const speed = surfpoolWalletEnabled && filename === INDEX_OBJECT.filename ? "medium" : undefined;
        if (upload) {
          receipt = final
            ? await upload.writeFinal(async (rpc, payer, signFinal) => codeIn(
              { connection: rpc, signer: await catalogSigner(payer, plan.infoHash, signFinal) },
              data, filename, 0, filetype, track, speed,
            ))
            : await upload.writeObject((rpc, payer) => codeIn(
              { connection: rpc, signer: payer }, data, filename, 0, filetype, track, speed,
            ));
          if (!final) upload.recordBlock(index, receipt);
        } else {
          const writer = final ? await catalogSigner(signer, plan.infoHash) : localKeypair ?? signer;
          receipt = await codeIn({ connection, signer: writer }, data, filename, 0, filetype, track, speed);
          completed[index] = receipt;
        }
      }
      signal.throwIfAborted();
      if (!(await reader.read(receipt))?.equals(original)) {
        throw new Error("A Code-In object could not be verified against the local bytes.");
      }
      onProgress({ done: ++verified, total, percent: 0 });
      return receipt;
    }

    const stored: string[] = [];
    let submitted = 0;
    const pending: Promise<void>[] = [];
    async function finishBatch() {
      const results = await Promise.allSettled(pending.splice(0));
      const failure = results.find(result => result.status === "rejected");
      if (failure) throw failure.reason;
    }
    onProgress({ done: 0, total, percent: 0 });
    const encoder = plan.codec.openEncoder(signal);
    try {
      for (const [index, block] of plan.blocks.entries()) {
        signal.throwIfAborted();
        const offset = index * BLOCK_SIZE;
        const original = new Uint8Array(await plan.source.slice(offset, offset + BLOCK_SIZE).arrayBuffer());
        if (bytesToHex(sha256(original)) !== block.sha256) throw new Error("The source file changed after preparation. Prepare it again.");
        const packed = await encoder.encode(original);
        if (packed.codec !== block.codec || packed.bytes.length !== block.bytes
          || bytesToHex(sha256(packed.bytes)) !== block.storedSha256) {
          throw new Error("The encoded block changed after preparation. Prepare the file again.");
        }
        const objectIndex = plan.objectIndices[index];
        if (objectIndex === undefined) throw new Error("Missing archive storage object index.");
        if (objectIndex === submitted) {
          submitted++;
          const metadata = blockMetadata(plan, index);
          const bytes = Buffer.from(packed.bytes);
          if (objectIndex > 0 && upload && fastInline?.(bytes.length, metadata.filename, metadata.filetype, upload.payloadProfile)) {
            const job = inscribe(bytes, objectIndex, metadata).then(signature => { stored[objectIndex] = signature; });
            void job.catch(() => {});
            pending.push(job);
            if (pending.length >= 16) await finishBatch();
          } else {
            await finishBatch();
            stored[objectIndex] = await inscribe(bytes, objectIndex, metadata);
          }
        }
      }
      await finishBatch();
    } finally {
      await Promise.allSettled(pending);
      encoder.close();
    }
    const signatures = plan.objectIndices.map(index => {
      const signature = stored[index];
      if (!signature) throw new Error("Missing archive storage object receipt.");
      return signature;
    });
    let seed: string | undefined;
    if (!upload?.legacyManifest && plan.bytes <= OBJECT_LIMIT) {
      seed = signatures[0];
      if (plan.seedPayload) {
        const bytes = Buffer.from(await plan.seedPayload.arrayBuffer());
        if (bytesToHex(sha256(bytes)) !== plan.sha256) throw new Error("The source file changed after preparation. Prepare it again.");
        seed = await inscribe(bytes, signatures.length,
          { filename: `iqgit-blob:${WEB_SEED_PAYLOAD}`, filetype: "application/octet-stream" });
      }
    }
    const piecePages = [];
    for (const index of plan.pageSizes.keys()) {
      const first = index * PIECES_PER_PAGE;
      const last = first + PIECES_PER_PAGE;
      const page = Buffer.from(JSON.stringify(blockReferences(plan.blocks.slice(first, last), signatures.slice(first, last))));
      const signature = await inscribe(page, stored.length + index, INDEX_OBJECT);
      piecePages.push({ signature, sha256: bytesToHex(sha256(page)) });
    }
    const pieceGroups = [];
    for (const index of plan.groupSizes.keys()) {
      const start = index * PAGES_PER_GROUP;
      const group = Buffer.from(JSON.stringify(piecePages.slice(start, start + PAGES_PER_GROUP)));
      const signature = await inscribe(group, stored.length + piecePages.length + index, INDEX_OBJECT);
      pieceGroups.push({ signature, sha256: bytesToHex(sha256(group)) });
    }
    const streamSeed = !upload?.legacyManifest && plan.streamSeed;
    const index = pieceGroups.length ? pieceGroups : piecePages.length ? piecePages : undefined;
    return inscribe(Buffer.from(archiveManifest(plan, signatures, seed, streamSeed, index, pieceGroups.length > 0)),
      total - 1, MANIFEST_OBJECT);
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
