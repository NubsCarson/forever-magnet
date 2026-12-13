import type { WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import type { Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import type { ChainArchive } from "./chain-archive.ts";
import { browserCodec } from "./browser-codec.ts";
import type { ArchiveCodec, BlockCodec } from "./archive-codec.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { INDEX_REFERENCE_BYTES, MAX_BLOCKS, OBJECT_LIMIT, PAGES_PER_GROUP, PIECES_PER_PAGE, encodeV7Manifest, openCodeInReader } from "./chain-archive.ts";
import type { V7ManifestInput, V7TorrentMetadata } from "./chain-archive.ts";
import { boardReference, CATALOG_REFERENCE_PREFIX, catalogReference, catalogSigner, notifyCatalogWrite } from "./catalog.ts";
import { connectArchiveRpc, connectionSettings, GENESIS_HASH, STREAMED_WEB_SEEDS_ENABLED, surfpoolWalletEnabled } from "./gateway.ts";
import { BLOCK_SIZE, chooseCompactPieceLength, directInfo, directInfoHash, matchTorrent, MAX_METAINFO_BYTES, safeName, WEB_SEED_PAYLOAD } from "./metainfo.ts";
import { siteBlob, siteChunkIndexSizes, writeSiteChunkIndex } from "./site-chunks.ts";
import type { SiteChunkReference } from "./site-chunks.ts";
import { ARCHIVE_UPLOAD_FEE_ENABLED } from "./upload-fee-config.ts";
import type { DirectUploadFee } from "./upload-fee-config.ts";
import type { ArchivePublishQuote, ArchivePublishSession, FundedUpload } from "./upload-fee.ts";
import { connectDiscoveredWallet, discoverWallets, subscribeWallets } from "./wallets.ts";
import type { LegacyWalletProvider, WalletOption } from "./wallets.ts";

export { ARCHIVE_UPLOAD_FEE_ENABLED, hasPendingUpload } from "./upload-fee-config.ts";
export type { DirectUploadFee } from "./upload-fee-config.ts";
export type { ArchivePublishQuote, ArchivePublishSession } from "./upload-fee.ts";
export { discoverWallets, subscribeWallets };
export type { WalletOption };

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
  readonly name?: string;
  /** Available only to the CLI, which opens an operator-provided keypair file. */
  localKeypair?: Keypair;
}
export interface PublishProgress { done: number; total: number; percent: number }
export type ArchivePlan = Awaited<ReturnType<typeof prepareArchive>>;

declare global {
  interface Window {
    phantom?: { solana?: LegacyWalletProvider };
    solflare?: LegacyWalletProvider;
    backpack?: { solana?: LegacyWalletProvider };
    solana?: LegacyWalletProvider;
  }
}

export { BLOCK_SIZE } from "./metainfo.ts";

const PLACEHOLDER_SIGNATURE = "1".repeat(88);
const placeholderBlock = { sha1: "0".repeat(40), sha256: "0".repeat(64), codec: 0 as const };
const referenceBytes = JSON.stringify({ signature: PLACEHOLDER_SIGNATURE, ...placeholderBlock }).length + 1;
export const MAX_FILE_BYTES = STREAMED_WEB_SEEDS_ENABLED ? Number.MAX_SAFE_INTEGER : MAX_BLOCKS * BLOCK_SIZE;
const INDEX_PLACEHOLDER = { id: PLACEHOLDER_SIGNATURE, sha256: placeholderBlock.sha256 };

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
  if (pieceLength > 0xffffffff) throw new Error("The torrent piece size exceeds the v1 archive format.");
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

export function prepareArchive(file: File, options: PrepareOptions) {
  return planArchive(file, options, STREAMED_WEB_SEEDS_ENABLED && file.size > OBJECT_LIMIT);
}

async function planArchive(file: File, { signal, onProgress, metainfo, codec = browserCodec }: PrepareOptions, stream: boolean) {
  if (!file.size) throw new Error("Choose a nonempty file.");
  if (file.size > MAX_FILE_BYTES) throw new Error("This file exceeds the archive block limit.");
  const originalTorrent = metainfo ? await matchTorrent(metainfo, file, signal)
    : file.size > BLOCK_SIZE * PIECES_PER_PAGE * PAGES_PER_GROUP ? await generateLargeTorrent(file, signal) : undefined;
  const source = originalTorrent && !stream ? new Blob([file, originalTorrent.infoBytes]) : file;
  const name = safeName(originalTorrent?.name ?? file.name);
  const mime = metainfo ? "application/octet-stream" : safeMime(file.type);
  const total = Math.ceil(source.size / BLOCK_SIZE);
  const torrent = originalTorrent?.torrent;
  if (!stream && total > MAX_BLOCKS) throw new Error("This file and its torrent metadata exceed the archive block limit.");
  const singleObjectSeed = file.size <= OBJECT_LIMIT ? PLACEHOLDER_SIGNATURE : undefined;
  const header = { name, mime, bytes: file.size, torrent, sha256: placeholderBlock.sha256, blocks: [] };
  const inlineBytes = archiveManifest(header, [], singleObjectSeed).byteLength
    + total * referenceBytes - 1;
  const paged = !stream && inlineBytes > OBJECT_LIMIT;
  const pageSizes = paged ? Array.from({ length: Math.ceil(total / PIECES_PER_PAGE) }, (_, index) =>
    1 + referenceBytes * Math.min(total - index * PIECES_PER_PAGE, PIECES_PER_PAGE)) : [];
  const groupSizes = pageSizes.length > PAGES_PER_GROUP
    ? Array.from({ length: Math.ceil(pageSizes.length / PAGES_PER_GROUP) }, (_, index) =>
      1 + INDEX_REFERENCE_BYTES * Math.min(pageSizes.length - index * PAGES_PER_GROUP, PAGES_PER_GROUP)) : [];
  const rootReferences = (groupSizes.length ? groupSizes : pageSizes).map(() => ({
    signature: PLACEHOLDER_SIGNATURE, sha256: placeholderBlock.sha256,
  }));
  const legacyManifestBytes = paged
    ? archiveManifest(header, [], undefined, false, rootReferences, groupSizes.length > 0).byteLength : inlineBytes;
  if (!stream && legacyManifestBytes > OBJECT_LIMIT) throw new Error("This archive exceeds the Code-In index size limit.");

  const blocks = [];
  const complete = sha256.create();
  const encoder = stream ? undefined : codec.openEncoder(signal);
  let storedBytes = 0;
  onProgress?.(0);
  try {
    for (let offset = 0; offset < source.size; offset += BLOCK_SIZE) {
      signal.throwIfAborted();
      const original = new Uint8Array(await source.slice(offset, offset + BLOCK_SIZE).arrayBuffer());
      if (offset < file.size) complete.update(original.subarray(0, file.size - offset));
      const pieceSha1 = bytesToHex(sha1(original));
      const pieceSha256 = bytesToHex(sha256(original));
      const packed = encoder ? await encoder.encode(original) : { bytes: original, codec: 0 as const };
      const storedSha256 = encoder ? bytesToHex(sha256(packed.bytes)) : pieceSha256;
      if (packed.codec === 0 && storedSha256 !== pieceSha256) throw new Error("An uncompressed block differs from the original file.");
      blocks.push({ bytes: packed.bytes.length, codec: packed.codec, sha1: pieceSha1, sha256: pieceSha256, storedSha256 });
      onProgress?.(Math.floor(100 * blocks.length / total));
    }
  } finally {
    encoder?.close();
  }
  signal.throwIfAborted();
  const storedIndices = new Map<string, number>();
  const objectIndices = blocks.map((block, index) => {
    if (!paged && !stream) {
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
  const storageObjects = paged || stream ? storedIndices.size : blocks.length;
  const seedPayload = file.size <= OBJECT_LIMIT && (originalTorrent || blocks.length !== 1 || blocks[0]?.codec !== 0) ? file : null;
  const infoBytes = stream ? originalTorrent?.infoBytes ?? directInfo(name, file.size, blocks) : undefined;
  const infoHash = torrent?.info_hash ?? (infoBytes ? bytesToHex(sha1(infoBytes)) : directInfoHash(name, file.size, blocks));
  const infoObjects = infoBytes ? Math.ceil(infoBytes.length / BLOCK_SIZE) : 0;
  const streamSeed = infoBytes && {
    infoBytes, payloadIndexSizes: siteChunkIndexSizes(blocks.length), infoIndexSizes: siteChunkIndexSizes(infoObjects),
  };
  const manifestBytes = streamSeed ? siteArchiveManifest(header, infoHash, streamSeed.infoBytes.length, INDEX_PLACEHOLDER, INDEX_PLACEHOLDER).length
    : legacyManifestBytes;
  const indexObjects = streamSeed ? infoObjects + streamSeed.payloadIndexSizes.length + streamSeed.infoIndexSizes.length
    : pageSizes.length + groupSizes.length;
  return {
    source, codec, blocks, storedBytes, bytes: file.size, name, manifestBytes, objectIndices, pageSizes, groupSizes,
    seedPayload, streamSeed, objectCount: storageObjects + indexObjects + 1 + Number(Boolean(seedPayload)),
    mime, sha256: bytesToHex(complete.digest()), torrent, infoHash,
  };
}

export async function connectWallet(walletId?: string): Promise<ConnectedWallet | null> {
  if (typeof __FM_SURFPOOL_WALLET__ !== "undefined" && __FM_SURFPOOL_WALLET__ && surfpoolWalletEnabled) {
    const { connectSurfpoolWallet } = await import("./surfpool-wallet.ts");
    return connectSurfpoolWallet();
  }
  return connectDiscoveredWallet(walletId);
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
const SITE_MANIFEST = siteBlob(MANIFEST_OBJECT.filename);
const INDEX_OBJECT = { filename: "forever-magnet-index.json", filetype: "text/plain" };
const TORRENT_INFO_OBJECT = { filename: "forever-magnet-torrent-info", filetype: "text/plain" };

function blockMetadata(plan: ArchivePlan, index: number) {
  return !plan.torrent && plan.blocks.length === 1 && plan.blocks[index]?.codec === 0
    ? siteBlob(WEB_SEED_PAYLOAD)
    : { filename: `forever-magnet-block-${index}`, filetype: "text/plain" };
}

function blockReferences(blocks: ManifestPlan["blocks"], signatures: string[]) {
  return blocks.map((block, index) => ({ signature: signatures[index], sha1: block.sha1, sha256: block.sha256, codec: block.codec }));
}

function archiveManifest(plan: ManifestPlan, signatures: string[], seed?: string, legacyJournalKey = false,
  index?: { signature: string; sha256: string }[], grouped = false) {
  return new TextEncoder().encode(JSON.stringify({
    version: grouped ? 5 : index ? 4 : 3, name: plan.name, mime: plan.mime, bytes: plan.bytes, sha256: plan.sha256,
    ...(index ? { [grouped ? "pieceGroups" : "piecePages"]: index } : { pieces: blockReferences(plan.blocks, signatures) }),
    ...(plan.torrent ? { torrent: plan.torrent } : {}),
    ...(seed ? { [WEB_SEED_PAYLOAD]: { txId: seed, hash: plan.sha256 } } : {}),
    ...(legacyJournalKey ? { [WEB_SEED_PAYLOAD]: { stream: "forever-magnet-v1", hash: plan.sha256 } } : {}),
  }));
}

function siteArchiveManifest(plan: Pick<ManifestPlan, "name" | "mime" | "bytes" | "sha256">, infoHash: string, infoBytes: number,
  payloadIndex: SiteChunkReference, infoIndex: SiteChunkReference) {
  const { name, mime, bytes, sha256: digest } = plan;
  return new TextEncoder().encode(JSON.stringify({
    version: 6, name, mime, bytes, sha256: digest,
    torrent: { info_bytes: infoBytes, info_hash: infoHash, index: infoIndex },
    paths: { [WEB_SEED_PAYLOAD]: { chunked: { version: 1, bytes, chunkBytes: BLOCK_SIZE, index: payloadIndex } } },
  }));
}

function archiveIdentity(plan: ArchivePlan) {
  if (plan.streamSeed) return `${plan.infoHash}:${plan.sha256}:site-chunks-v1`;
  // Older browser-only journals still use their original receipt order and identity.
  const seedMode = plan.bytes > OBJECT_LIMIT ? ":browser-only" : "";
  if (plan.groupSizes.length) {
    const { name, mime, bytes, sha256: payloadHash, torrent } = plan;
    const header = archiveManifest({ name, mime, bytes, sha256: payloadHash, torrent, blocks: [] }, [], undefined, true, [], true);
    return `${plan.infoHash}:${bytesToHex(sha256(header))}:paged-v5${seedMode}`;
  }
  return `${plan.infoHash}:${bytesToHex(sha256(archiveManifest(plan, [])))}${plan.pageSizes.length ? ":paged-v4" : ""}${seedMode}`;
}

export async function planForFeeReview(plan: ArchivePlan, file: File, metainfo: Blob | null, pending: string | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  const streamed = file.size > OBJECT_LIMIT && (pending ? pending.endsWith(":site-chunks-v1") : STREAMED_WEB_SEEDS_ENABLED);
  const reviewed = streamed === Boolean(plan.streamSeed) ? plan
    : await planArchive(file, { signal, codec: plan.codec, ...(metainfo ? { metainfo } : {}) }, streamed);
  signal.throwIfAborted();
  if (pending && pending !== archiveIdentity(reviewed)) {
    throw new Error("Resume with the original file and torrent, or return the pending upload balance first.");
  }
  return reviewed;
}

type ArchiveObject = typeof MANIFEST_OBJECT & { bytes: number };
interface ArchiveWriteOptions {
  legacyManifest?: boolean;
  siteManifest?: boolean;
  parallelInline?: (object: ArchiveObject) => boolean;
}

export function archiveObjects(plan: ArchivePlan, { legacyManifest = false, siteManifest = true }: ArchiveWriteOptions = {}) {
  const objects: ArchiveObject[] = [];
  for (const [index, block] of plan.blocks.entries()) {
    if (plan.objectIndices[index] === objects.length) objects.push({ bytes: block.bytes, ...blockMetadata(plan, index) });
  }
  if (plan.seedPayload && !legacyManifest) objects.push({ bytes: plan.bytes, ...siteBlob(WEB_SEED_PAYLOAD) });
  if (plan.streamSeed) {
    const { infoBytes, payloadIndexSizes, infoIndexSizes } = plan.streamSeed;
    for (let offset = 0; offset < infoBytes.length; offset += BLOCK_SIZE) {
      objects.push({ bytes: Math.min(infoBytes.length - offset, BLOCK_SIZE), ...TORRENT_INFO_OBJECT });
    }
    for (const bytes of [...payloadIndexSizes, ...infoIndexSizes]) objects.push({ bytes, ...INDEX_OBJECT });
  } else {
    for (const bytes of [...plan.pageSizes, ...plan.groupSizes]) objects.push({ bytes, ...INDEX_OBJECT });
  }
  const site = siteManifest && !legacyManifest && (plan.streamSeed || plan.bytes <= OBJECT_LIMIT);
  objects.push({ bytes: plan.manifestBytes, ...(site ? SITE_MANIFEST : MANIFEST_OBJECT) });
  if (objects.length !== plan.objectCount - Number(legacyManifest && !!plan.seedPayload)) {
    throw new Error("The archive object count changed after preparation.");
  }
  return objects;
}

export async function quoteArchivePublish(plan: ArchivePlan, file: File, metainfo: Blob | null,
  wallet: ConnectedWallet, signal: AbortSignal) {
  if (!ARCHIVE_UPLOAD_FEE_ENABLED) return null;
  const { pendingArchive, quoteUpload } = await import("./upload-fee.ts");
  const pending = pendingArchive(wallet);
  const reviewed = await planForFeeReview(plan, file, metainfo, pending?.archive, signal);
  const connection = await connectIqRpc(signal);
  const quote = await quoteUpload(connection, wallet, archiveIdentity(reviewed), reviewed.bytes, archiveObjects(reviewed), signal, pending);
  return { plan: reviewed, quote };
}

export async function returnUploadBalance(wallet: ConnectedWallet, session: ArchivePublishSession, signal: AbortSignal) {
  const { pendingArchive, recoverUpload } = await import("./upload-fee.ts");
  const pending = pendingArchive(wallet);
  const connection = await connectIqRpc(signal);
  return recoverUpload(connection, wallet, session, signal, pending);
}

export async function completeArchiveUpload(wallet: ConnectedWallet, session: ArchivePublishSession, signal: AbortSignal) {
  const { completeArchiveUpload: completeUpload } = await import("./upload-fee.ts");
  return completeUpload(wallet, session, signal);
}

export async function directFeeFinalizer(signer: WalletSigner, fee: DirectUploadFee) {
  if (!Number.isSafeInteger(fee.lamports) || fee.lamports <= 0) {
    throw new Error("The upload fee must be a positive whole number of lamports.");
  }
  const { PublicKey, SystemProgram } = await import("@solana/web3.js");
  let recipient: PublicKey;
  try {
    recipient = new PublicKey(fee.recipient);
    if (recipient.toBase58() !== fee.recipient) throw new Error("Noncanonical public key");
  } catch {
    throw new Error("The configured app fee wallet must be a valid Solana public key.");
  }
  if (recipient.equals(signer.publicKey) || recipient.equals(SystemProgram.programId)) {
    throw new Error("The configured app fee wallet must differ from the publishing wallet and system program.");
  }
  return async (transaction: Transaction) => {
    transaction.add(SystemProgram.transfer({
      fromPubkey: signer.publicKey,
      toPubkey: recipient,
      lamports: fee.lamports,
    }));
    await signer.signTransaction(transaction);
  };
}

export async function publishArchive(plan: ArchivePlan, wallet: ConnectedWallet, receipts: string[], signal: AbortSignal,
  onProgress: (progress: PublishProgress) => void, quote?: ArchivePublishQuote | null, session?: ArchivePublishSession,
  directFee?: DirectUploadFee | null) {
  const [{ connection, signer }, { codeInTxV1, POST_CHUNK_COMPUTE_UNIT_LIMIT }] = await Promise.all([
    connectSdk(wallet, signal),
    import("./txv1-blast.ts"),
  ]);
  const tpuRelayUrl = connectionSettings.tpuRelayUrl ?? "";
  const localKeypair = wallet.localKeypair;
  if (localKeypair && !localKeypair.publicKey.equals(signer.publicKey)) throw new Error("The local keypair does not match the publishing wallet.");
  if (ARCHIVE_UPLOAD_FEE_ENABLED) {
    if (!quote || !session) throw new Error("Review the upload fee before publishing.");
    const { fundAndPublish } = await import("./upload-fee.ts");
    const signature = await fundAndPublish(connection, wallet, signer, archiveIdentity(plan), quote, session, signal, writeArchive);
    await notifyCatalogWrite(plan.infoHash, signature, wallet.address, signal);
    return signature;
  }
  let directSignFinal: ((transaction: Transaction) => Promise<void>) | undefined;
  if (directFee) {
    directSignFinal = await directFeeFinalizer(signer, directFee);
    const { PublicKey, SystemProgram } = await import("@solana/web3.js");
    const recipient = new PublicKey(directFee.recipient);
    const [payee, systemRent] = await Promise.all([
      connection.getAccountInfo(recipient, "confirmed"),
      connection.getMinimumBalanceForRentExemption(0),
    ]);
    signal.throwIfAborted();
    if ((payee && (!payee.owner.equals(SystemProgram.programId) || payee.data.length))
        || (payee?.lamports ?? 0) + directFee.lamports < systemRent) {
      throw new Error("The configured app fee wallet must be a funded Solana wallet before it can receive this fee. Pass --no-fee (or FM_NO_FEE=1) for local dev.");
    }
  }
  const signature = await writeArchive();
  await notifyCatalogWrite(plan.infoHash, signature, wallet.address, signal);
  return signature;

  async function writeArchive(upload?: FundedUpload) {
    const reader = await openCodeInReader(connection, signal);
    const fastInline = upload && surfpoolWalletEnabled && plan.pageSizes.length > 0
      ? (await import("./upload-fee.ts")).fitsInlineCodeIn : undefined;
    const total = plan.objectCount - Number(upload?.legacyManifest && !!plan.seedPayload);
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
            ? await upload.writeFinal(async (rpc, payer, signFinal) => codeInTxV1(
              { connection: rpc, signer: await catalogSigner(payer, plan.infoHash, signFinal) },
              data, filename, 0, filetype, { onProgress: track, speed, tpuRelayUrl, signal },
            ))
            : await upload.writeObject((rpc, payer) => codeInTxV1(
              { connection: rpc, signer: payer }, data, filename, 0, filetype,
              { onProgress: track, speed, tpuRelayUrl, signal, computeUnitLimit: POST_CHUNK_COMPUTE_UNIT_LIMIT },
            ));
          if (!final) upload.recordBlock(index, receipt);
        } else {
          const writer = final ? await catalogSigner(signer, plan.infoHash, directSignFinal) : localKeypair ?? signer;
          receipt = await codeInTxV1(
            { connection, signer: writer }, data, filename, 0, filetype,
            { onProgress: track, speed, tpuRelayUrl, signal, computeUnitLimit: POST_CHUNK_COMPUTE_UNIT_LIMIT },
          );
          completed[index] = receipt;
        }
      }
      signal.throwIfAborted();
      const verifiedBytes = await reader.read(receipt);
      signal.throwIfAborted();
      if (!verifiedBytes?.equals(original)) {
        throw new Error("A Code-In object could not be verified against the local bytes.");
      }
      onProgress({ done: ++verified, total, percent: 0 });
      return receipt;
    }

    onProgress({ done: 0, total, percent: 0 });
    return writeArchiveObjects(plan, inscribe, signal, {
      legacyManifest: upload?.legacyManifest ?? false,
      siteManifest: upload?.siteManifest ?? true,
      ...(upload && fastInline ? { parallelInline: ({ bytes, filename, filetype }: ArchiveObject) =>
        fastInline(bytes, filename, filetype, upload.payloadProfile) } : {}),
    });
  }
}

export async function writeArchiveObjects(plan: ArchivePlan,
  inscribe: (bytes: Buffer, index: number, metadata: typeof MANIFEST_OBJECT) => Promise<string>,
  signal: AbortSignal, options: ArchiveWriteOptions = {}) {
  signal.throwIfAborted();
  const objects = archiveObjects(plan, options);
  const total = objects.length;
  async function write(bytes: Buffer, index: number) {
    signal.throwIfAborted();
    const object = objects[index];
    if (!object || bytes.byteLength > object.bytes) throw new Error("The archive object exceeds its reviewed size.");
    const signature = await inscribe(bytes, index, { filename: object.filename, filetype: object.filetype });
    signal.throwIfAborted();
    return signature;
  }

  const stored: string[] = [];
  let submitted = 0;
  const pending: Promise<void>[] = [];
  async function finishBatch() {
    const results = await Promise.allSettled(pending.splice(0));
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
  }
  const encoder = plan.streamSeed ? undefined : plan.codec.openEncoder(signal);
  try {
    for (const [index, block] of plan.blocks.entries()) {
      signal.throwIfAborted();
      const offset = index * BLOCK_SIZE;
      const original = new Uint8Array(await plan.source.slice(offset, offset + BLOCK_SIZE).arrayBuffer());
      if (bytesToHex(sha256(original)) !== block.sha256) throw new Error("The source file changed after preparation. Prepare it again.");
      const packed = encoder ? await encoder.encode(original) : { bytes: original, codec: 0 as const };
      if (packed.codec !== block.codec || packed.bytes.length !== block.bytes
        || bytesToHex(sha256(packed.bytes)) !== block.storedSha256) {
        throw new Error("The encoded block changed after preparation. Prepare the file again.");
      }
      const objectIndex = plan.objectIndices[index];
      if (objectIndex === undefined) throw new Error("Missing archive storage object index.");
      if (objectIndex === submitted) {
        submitted++;
        const bytes = Buffer.from(packed.bytes);
        if (objectIndex > 0 && options.parallelInline?.(objects[objectIndex]!)) {
          const job = write(bytes, objectIndex).then(signature => { stored[objectIndex] = signature; });
          void job.catch(() => {});
          pending.push(job);
          if (pending.length >= 16) await finishBatch();
        } else {
          await finishBatch();
          stored[objectIndex] = await write(bytes, objectIndex);
        }
      }
    }
    await finishBatch();
  } finally {
    await Promise.allSettled(pending);
    encoder?.close();
  }
  const signatures = plan.objectIndices.map(index => {
    const signature = stored[index];
    if (!signature) throw new Error("Missing archive storage object receipt.");
    return signature;
  });
  if (plan.streamSeed) {
    let position = stored.length;
    const { infoBytes } = plan.streamSeed;
    const infoRefs: SiteChunkReference[] = [];
    for (let offset = 0; offset < infoBytes.length; offset += BLOCK_SIZE) {
      const bytes = Buffer.from(infoBytes.subarray(offset, offset + BLOCK_SIZE));
      const id = await write(bytes, position++);
      infoRefs.push({ id, sha256: bytesToHex(sha256(bytes)) });
    }
    const writeIndexNode = (bytes: Uint8Array<ArrayBuffer>) => write(Buffer.from(bytes), position++);
    const payloadRefs = plan.blocks.map((block, index) => ({ id: signatures[index]!, sha256: block.sha256 }));
    const payload = await writeSiteChunkIndex(payloadRefs, writeIndexNode);
    const info = await writeSiteChunkIndex(infoRefs, writeIndexNode);
    if (position !== total - 1) throw new Error("The streamed archive object count changed after preparation.");
    const root = siteArchiveManifest(plan, plan.infoHash, infoBytes.length, payload, info);
    return write(Buffer.from(root), position);
  }
  let seed: string | undefined;
  if (!options.legacyManifest && plan.bytes <= OBJECT_LIMIT) {
    seed = signatures[0];
    if (plan.seedPayload) {
      const bytes = Buffer.from(await plan.seedPayload.arrayBuffer());
      if (bytesToHex(sha256(bytes)) !== plan.sha256) throw new Error("The source file changed after preparation. Prepare it again.");
      seed = await write(bytes, stored.length);
    }
  }
  const piecePages = [];
  for (const index of plan.pageSizes.keys()) {
    const first = index * PIECES_PER_PAGE;
    const last = first + PIECES_PER_PAGE;
    const page = Buffer.from(JSON.stringify(blockReferences(plan.blocks.slice(first, last), signatures.slice(first, last))));
    const signature = await write(page, stored.length + index);
    piecePages.push({ signature, sha256: bytesToHex(sha256(page)) });
  }
  const pieceGroups = [];
  for (const index of plan.groupSizes.keys()) {
    const start = index * PAGES_PER_GROUP;
    const group = Buffer.from(JSON.stringify(piecePages.slice(start, start + PAGES_PER_GROUP)));
    const signature = await write(group, stored.length + piecePages.length + index);
    pieceGroups.push({ signature, sha256: bytesToHex(sha256(group)) });
  }
  const index = pieceGroups.length ? pieceGroups : piecePages.length ? piecePages : undefined;
  return write(Buffer.from(archiveManifest(plan, signatures, seed, false, index, pieceGroups.length > 0)), total - 1);
}

export async function publishCatalogPointer(archive: ChainArchive, wallet: ConnectedWallet, signal: AbortSignal) {
  const [{ connection, signer }, { codeInTxV1 }] = await Promise.all([
    connectSdk(wallet, signal),
    import("./txv1-blast.ts"),
  ]);
  const writer = await catalogSigner(signer, archive.info_hash);
  const pointer = Buffer.from(CATALOG_REFERENCE_PREFIX + archive.signature);
  signal.throwIfAborted();
  const receipt = await codeInTxV1(
    { connection, signer: writer }, pointer.toString("base64"),
    "forever-magnet-catalog.txt", 0, "text/plain",
    { tpuRelayUrl: connectionSettings.tpuRelayUrl ?? "", signal },
  );
  const reader = await openCodeInReader(connection, signal);
  if (!(await reader.read(receipt))?.equals(pointer)) {
    throw new Error("The catalog reference could not be verified. Search the catalog before retrying.");
  }
  await notifyCatalogWrite(archive.info_hash, receipt, wallet.address, signal);
}

export interface V7PreparedManifest {
  readonly input: V7ManifestInput;
  readonly manifestBytes: Uint8Array<ArrayBuffer>;
  readonly infoHash: string;
  readonly pieceLength: number;
  readonly pieceCount: number;
}

export async function prepareV7MetadataFromBlob(
  payload: Blob,
  options: {
    name: string;
    mime?: string;
    sourceSig: string;
    category?: string;
    summary?: string;
    url?: string;
    soltube?: string;
    encoding?: string;
    metainfo?: Blob;
    signal: AbortSignal;
  },
): Promise<V7PreparedManifest> {
  if (!payload.size) throw new Error("Choose a nonempty file.");
  const { signal } = options;
  const matched = options.metainfo ? await matchTorrent(options.metainfo, payload, signal) : undefined;
  const name = safeName(matched?.name ?? options.name);
  const mime = safeMime(options.mime ?? (payload.type || "application/octet-stream"));
  const pieceLength = chooseCompactPieceLength(payload.size);
  const fullSha256 = sha256.create();
  const pieceDigests: Buffer[] = [];
  let pieceDigest = sha1.create();
  let pieceBytes = 0;

  for (let offset = 0; offset < payload.size; offset += BLOCK_SIZE) {
    signal.throwIfAborted();
    const end = Math.min(offset + BLOCK_SIZE, payload.size);
    const chunk = new Uint8Array(await payload.slice(offset, end).arrayBuffer());
    fullSha256.update(chunk);
    for (let cursor = 0; cursor < chunk.length;) {
      const take = Math.min(chunk.length - cursor, pieceLength - pieceBytes);
      pieceDigest.update(chunk.subarray(cursor, cursor + take));
      cursor += take;
      pieceBytes += take;
      if (pieceBytes === pieceLength || offset + cursor === payload.size) {
        pieceDigests.push(Buffer.from(pieceDigest.digest()));
        pieceDigest = sha1.create();
        pieceBytes = 0;
      }
    }
  }
  signal.throwIfAborted();

  const digestHex = bytesToHex(fullSha256.digest());
  const piecesConcat = Buffer.concat(pieceDigests);
  const pieceSha1List = pieceDigests.map((buf) => ({ sha1: buf.toString("hex") }));
  const computedInfoBytes = directInfo(name, payload.size, pieceSha1List, pieceLength);
  const computedInfoHash = bytesToHex(sha1(computedInfoBytes));
  const torrent: V7TorrentMetadata = matched
    ? { info_hash: matched.torrent.info_hash }
    : { info_hash: computedInfoHash, piece_length: pieceLength, pieces: piecesConcat.toString("base64") };

  const input: V7ManifestInput = {
    name,
    bytes: payload.size,
    mime,
    sha256: digestHex,
    sourceSig: options.sourceSig,
    ...(options.category ? { category: options.category } : {}),
    ...(options.summary ? { summary: options.summary } : {}),
    ...(options.url ? { url: options.url } : {}),
    ...(options.soltube ? { soltube: options.soltube } : {}),
    ...(options.encoding ? { encoding: options.encoding } : {}),
    torrent,
  };
  const manifestBytes = encodeV7Manifest(input);
  return {
    input,
    manifestBytes,
    infoHash: torrent.info_hash,
    pieceLength,
    pieceCount: pieceDigests.length,
  };
}

export async function publishV7Manifest(
  prepared: V7PreparedManifest,
  wallet: ConnectedWallet,
  signal: AbortSignal,
  directFee?: DirectUploadFee | null,
): Promise<string> {
  const [{ connection, signer }, { codeInTxV1 }] = await Promise.all([
    connectSdk(wallet, signal),
    import("./txv1-blast.ts"),
  ]);
  const tpuRelayUrl = connectionSettings.tpuRelayUrl ?? "";
  const manifestBuffer = Buffer.from(prepared.manifestBytes);
  let signature: string;
  if (wallet.localKeypair) {
    if (!wallet.localKeypair.publicKey.equals(signer.publicKey)) {
      throw new Error("The local keypair does not match the publishing wallet.");
    }
    const [catalogRef, boardRef] = await Promise.all([catalogReference(prepared.infoHash), boardReference()]);
    const extraFinalizeInstructions = [];
    if (directFee) {
      // Reuse directFeeFinalizer validation rules before building the transfer instruction.
      await directFeeFinalizer(signer, directFee);
      const { PublicKey, SystemProgram } = await import("@solana/web3.js");
      extraFinalizeInstructions.push(SystemProgram.transfer({
        fromPubkey: wallet.localKeypair.publicKey,
        toPubkey: new PublicKey(directFee.recipient),
        lamports: directFee.lamports,
      }));
    }
    signature = await codeInTxV1(
      { connection, signer: wallet.localKeypair },
      manifestBuffer.toString("base64"),
      MANIFEST_OBJECT.filename,
      0,
      MANIFEST_OBJECT.filetype,
      {
        tpuRelayUrl,
        signal,
        extraFinalizeKeys: [catalogRef, boardRef],
        ...(extraFinalizeInstructions.length ? { extraFinalizeInstructions } : {}),
      },
    );
  } else {
    let directSignFinal: ((transaction: Transaction) => Promise<void>) | undefined;
    if (directFee) {
      directSignFinal = await directFeeFinalizer(signer, directFee);
    }
    const writer = await catalogSigner(signer, prepared.infoHash, directSignFinal);
    signature = await codeInTxV1(
      { connection, signer: writer },
      manifestBuffer.toString("base64"),
      MANIFEST_OBJECT.filename,
      0,
      MANIFEST_OBJECT.filetype,
      { tpuRelayUrl, signal },
    );
  }
  const reader = await openCodeInReader(connection, signal);
  if (!(await reader.read(signature))?.equals(manifestBuffer)) {
    throw new Error("The published v7 catalog manifest could not be verified.");
  }
  await notifyCatalogWrite(prepared.infoHash, signature, wallet.address, signal);
  return signature;
}

const PASSIVE_MEDIA_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/ogg",
  "audio/mp4",
  "audio/aac",
  "audio/flac",
  "video/mp4",
  "video/webm",
  "video/ogg",
  "application/vnd.apple.mpegurl",
  "video/mp2t",
  "application/octet-stream",
]);

export function encodeSingleSessionDataUrl(rawBytes: Uint8Array, name: string, mime?: string): string {
  const normalized = safeMime(mime ?? "application/octet-stream").toLowerCase();
  const mediaMime = PASSIVE_MEDIA_MIMES.has(normalized) ? normalized : "application/octet-stream";
  return `data:${mediaMime};name=${encodeURIComponent(safeName(name))};base64,${Buffer.from(rawBytes).toString("base64")}`;
}

export async function publishSingleSessionArchive(
  payload: Blob,
  options: {
    name: string;
    mime?: string;
    category?: string;
    summary?: string;
    url?: string;
    soltube?: string;
    encoding?: string;
    metainfo?: Blob;
    wallet: ConnectedWallet;
    signal: AbortSignal;
    onProgress?: (percent: number) => void;
    directFee?: DirectUploadFee | null;
  },
): Promise<{ manifestSig: string; sourceSig: string; prepared: V7PreparedManifest }> {
  const [{ connection, signer }, { codeInTxV1, POST_CHUNK_COMPUTE_UNIT_LIMIT }] = await Promise.all([
    connectSdk(options.wallet, options.signal),
    import("./txv1-blast.ts"),
  ]);
  const tpuRelayUrl = connectionSettings.tpuRelayUrl ?? "";
  const writer = options.wallet.localKeypair ?? signer;
  const rawBytes = Buffer.from(await payload.arrayBuffer());
  const name = safeName(options.name);
  const mime = safeMime(options.mime ?? (payload.type || "application/octet-stream"));
  const encodedPayload = encodeSingleSessionDataUrl(rawBytes, name, mime);
  const sourceSig = await codeInTxV1(
    { connection, signer: writer },
    encodedPayload,
    name,
    0,
    mime,
    {
      onProgress: options.onProgress,
      tpuRelayUrl,
      signal: options.signal,
      computeUnitLimit: POST_CHUNK_COMPUTE_UNIT_LIMIT,
    },
  );
  const prepared = await prepareV7MetadataFromBlob(payload, {
    name,
    mime,
    sourceSig,
    ...(options.category ? { category: options.category } : {}),
    ...(options.summary ? { summary: options.summary } : {}),
    ...(options.url ? { url: options.url } : {}),
    ...(options.soltube ? { soltube: options.soltube } : {}),
    ...(options.encoding ? { encoding: options.encoding } : {}),
    ...(options.metainfo ? { metainfo: options.metainfo } : {}),
    signal: options.signal,
  });
  const manifestSig = await publishV7Manifest(prepared, options.wallet, options.signal, options.directFee);
  return { manifestSig, sourceSig, prepared };
}
