import type { WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import type { ConfirmedSignatureInfo, Connection, PublicKey, Transaction } from "@solana/web3.js";
import type { ChainArchive, CodeInReader } from "./chain-archive.ts";
import type { WalletTransaction } from "./publisher.ts";
import { isRecord, isUnknownArray } from "./validation.ts";
import type { ArchiveCodec } from "./archive-codec.ts";
import { sha256 } from "@noble/hashes/sha256";
import { Buffer } from "buffer";
import { ARCHIVE_CODE_IN_FINALIZERS, openCodeInReader, readArchiveListing, readArchiveManifest } from "./chain-archive.ts";
import { connectArchiveRead, notifyGatewayTable, readGateway, validSignature } from "./gateway.ts";

export interface BoardCursor { signature: string; archival: boolean }
export type BoardEntry = ReturnType<typeof readArchiveListing> & { at: number | null };

function boardContentKey(entry: Pick<BoardEntry, "sha256" | "infoHash">): string | null {
  if (entry.sha256) return `sha256:${entry.sha256}`;
  if (entry.infoHash) return `infoHash:${entry.infoHash}`;
  return null;
}

function isNewerBoardEntry(candidate: BoardEntry, existing: BoardEntry): boolean {
  return candidate.at !== null && existing.at !== null && candidate.at > existing.at;
}

export function mergeBoardEntry(current: readonly BoardEntry[], entry: BoardEntry): BoardEntry[] {
  const incomingKey = boardContentKey(entry);
  const matchIndex = current.findIndex((existing) => {
    if (existing.signature === entry.signature) return true;
    if (!incomingKey) return false;
    return boardContentKey(existing) === incomingKey;
  });
  if (matchIndex === -1) return [...current, entry];
  const existing = current[matchIndex];
  if (!existing || !isNewerBoardEntry(entry, existing)) {
    return current as BoardEntry[];
  }
  const next = current.slice();
  next[matchIndex] = entry;
  return next;
}
type SignatureEntry = Pick<ConfirmedSignatureInfo, "signature" | "err" | "blockTime">;
interface CatalogOptions {
  prepared?: Pick<ChainArchive, "bytes" | "sha256">;
  requireBoard?: boolean;
  codec?: ArchiveCodec;
}

export type CatalogResult = Awaited<ReturnType<typeof findCatalogArchive>>;

export const CATALOG_REFERENCE_PREFIX = "forever-magnet:archive:v1:";
const CANDIDATE_LIMIT = 24;
const BOARD_PAGE_SIZE = 12;

export async function catalogReference(infoHash: string) {
  if (!/^[a-f0-9]{40}$/.test(infoHash)) throw new Error("Enter a v1 torrent infohash.");
  return indexReference(CATALOG_REFERENCE_PREFIX + infoHash);
}

export async function indexReference(name: string) {
  const { PublicKey } = await import("@solana/web3.js");
  return new PublicKey(sha256(new TextEncoder().encode(name)));
}

export function boardReference() { return indexReference("forever-magnet:board:v1"); }

export async function notifyCatalogWrite(infoHash: string, txSignature: string, signer?: string, signal?: AbortSignal) {
  try {
    const [catalogRef, boardRef] = await Promise.all([catalogReference(infoHash), boardReference()]);
    await Promise.allSettled([
      notifyGatewayTable(boardRef.toBase58(), txSignature, signer, signal),
      notifyGatewayTable(catalogRef.toBase58(), txSignature, signer, signal),
    ]);
  } catch { /* Best-effort cache notification must never fail a confirmed write. */ }
}

export async function catalogSigner(signer: WalletSigner, infoHash: string,
  signFinal?: (transaction: Transaction) => Promise<void>): Promise<WalletSigner> {
  return referenceSigner(signer, await Promise.all([catalogReference(infoHash), boardReference()]), signFinal);
}

export async function referenceSigner(signer: WalletSigner, references: readonly PublicKey[],
  signFinal?: (transaction: Transaction) => Promise<void>): Promise<WalletSigner> {
  const { IQ_IDL, PROGRAM_ID } = await import("@iqlabs-official/solana-sdk/contract");
  const finalizers = IQ_IDL.instructions.filter(({ name }) => ARCHIVE_CODE_IN_FINALIZERS.has(name))
    .map(({ discriminator }) => Buffer.from(discriminator));
  if (finalizers.length !== ARCHIVE_CODE_IN_FINALIZERS.size) {
    throw new Error("The installed IQ SDK cannot tag an archive manifest.");
  }
  return {
    ...signer,
    async signTransaction<T extends WalletTransaction>(transaction: T) {
      if (!("instructions" in transaction)) throw new Error("Unexpected IQ catalog transaction format.");
      const finalize = transaction.instructions.find(({ programId, data }) =>
        programId.equals(PROGRAM_ID) && finalizers.some((tag) => data.subarray(0, tag.length).equals(tag)));
      if (finalize) {
        // The address index includes read-only keys even when no account exists at the reference.
        for (const tag of references) {
          if (!finalize.keys.some(({ pubkey }) => pubkey.equals(tag))) {
            finalize.keys.push({ pubkey: tag, isSigner: false, isWritable: false });
          }
        }
        if (signFinal) {
          await signFinal(transaction);
          return transaction;
        }
        transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
      }
      return signer.signTransaction(transaction);
    },
  };
}

async function readCatalogCandidate(reader: CodeInReader, signature: string, indexedAddress: PublicKey) {
  let id = signature;
  let bytes = await reader.read(signature, indexedAddress);
  if (!bytes) return null;
  if (bytes.subarray(0, CATALOG_REFERENCE_PREFIX.length).toString("utf8") === CATALOG_REFERENCE_PREFIX) {
    id = bytes.subarray(CATALOG_REFERENCE_PREFIX.length).toString("utf8");
    if (!reader.isSignature(id)) return null;
    bytes = await reader.read(id);
  }
  return bytes && { id, bytes };
}

async function gatewayCandidates(address: PublicKey, limit: number, signal: AbortSignal, before?: string) {
  const key = address.toBase58();
  return readGateway(`/table/${key}/index`, 1024 * 1024, signal, (index) => {
    if (!isRecord(index) || index.tablePda !== key || !isUnknownArray(index.signatures) || index.signatures.length > 10_000
        || !index.signatures.every(validSignature)) return null;
    const signatures: readonly string[] = index.signatures;
    const start = before ? signatures.indexOf(before) + 1 : 0;
    if (before && !start) return null;
    return [...new Set(signatures.slice(start, start + limit))]
      .map((signature) => ({ signature, err: null }));
  });
}

export async function loadBoardPage(cursor: BoardCursor | null, signal: AbortSignal, onEntry: (entry: BoardEntry) => void) {
  const [address, { connection, usingHistory }] = await Promise.all([boardReference(), connectArchiveRead(signal)]);
  const reader = await openCodeInReader(connection, signal, true);
  let archival = usingHistory || Boolean(cursor?.archival);
  const source = cursor?.archival && !usingHistory ? await reader.historyConnection() : connection;
  if (!source) throw new Error("Configure an archive RPC to load older listings.");
  let page: SignatureEntry[];
  let incomplete = false;
  try { page = await reader.signaturePage(source, address, BOARD_PAGE_SIZE, cursor?.signature); }
  catch (failure) {
    signal.throwIfAborted();
    if (archival) throw failure;
    const hints = await gatewayCandidates(address, BOARD_PAGE_SIZE, signal, cursor?.signature);
    if (hints?.length) page = hints;
    else {
      const history = await reader.historyConnection();
      if (!history) throw failure;
      archival = true;
      page = await reader.signaturePage(history, address, BOARD_PAGE_SIZE, cursor?.signature);
    }
  }
  if (!page.length && !archival) {
    if (!cursor) page = await gatewayCandidates(address, BOARD_PAGE_SIZE, signal) ?? page;
    if (!page.length) {
      try {
        const history = await reader.historyConnection();
        if (history) {
          page = await reader.signaturePage(history, address, BOARD_PAGE_SIZE, cursor?.signature);
          archival = true;
        }
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
  }
  const seen = new Set<string>();
  for (const entry of page) {
    signal.throwIfAborted();
    if (entry.err !== null) continue;
    try {
      const candidate = await readCatalogCandidate(reader, entry.signature, address);
      signal.throwIfAborted();
      if (!candidate || seen.has(candidate.id)) continue;
      const archive = readArchiveListing(reader, candidate.id, candidate.bytes);
      seen.add(archive.signature);
      onEntry({ ...archive, at: entry.blockTime ?? null });
    } catch {
      signal.throwIfAborted();
      incomplete = true;
    }
  }
  const last = page.at(-1);
  return { incomplete, next: last ? { signature: last.signature, archival } : null };
}

export async function findCatalogArchive(infoHash: string, signal: AbortSignal, { prepared, requireBoard = false, codec }: CatalogOptions = {}) {
  const [reference, { connection }, board] = await Promise.all([
    catalogReference(infoHash), connectArchiveRead(signal), requireBoard ? boardReference() : null,
  ]);
  const reader = await openCodeInReader(connection, signal, true);
  const seen = new Set();
  let incomplete = false;

  async function search(page: SignatureEntry[]) {
    if (page.length === CANDIDATE_LIMIT) incomplete = true;
    for (const { signature, err } of page) {
      if (err !== null || seen.has(signature)) continue;
      seen.add(signature);
      try {
        const candidate = await readCatalogCandidate(reader, signature, board ?? reference);
        if (!candidate) continue;
        const archive = await readArchiveManifest(reader, candidate.id, candidate.bytes, signal, codec);
        if (archive?.info_hash === infoHash &&
            (!prepared || (archive.bytes === prepared.bytes && archive.sha256 === prepared.sha256))) {
          return archive;
        }
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
    return null;
  }

  async function lookup(source: Connection) {
    try { return await search(await reader.signaturePage(source, reference, CANDIDATE_LIMIT)); }
    catch {
      signal.throwIfAborted();
      incomplete = true;
      return null;
    }
  }

  const live = await lookup(connection);
  if (live) return { archive: live, incomplete: false };
  const hints = await gatewayCandidates(reference, CANDIDATE_LIMIT, signal);
  const cached = hints && await search(hints);
  if (cached) return { archive: cached, incomplete: false };
  let historical;
  try { historical = await reader.historyConnection(); }
  catch {
    signal.throwIfAborted();
    incomplete = true;
  }
  const archive = historical ? await lookup(historical) : null;
  return { archive, incomplete: !archive && incomplete };
}
