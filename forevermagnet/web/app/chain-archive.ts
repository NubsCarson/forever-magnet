import type { Connection, PublicKey, VersionedTransactionResponse } from "@solana/web3.js";
import { isRecord, isUnknownArray } from "./validation.ts";
import { browserCodec } from "./browser-codec.ts";
import { isBlockCodec } from "./archive-codec.ts";
import type { ArchiveCodec, ArchiveDecoder, BlockCodec } from "./archive-codec.ts";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { connectArchiveRead, connectHistoryRpc, connectionSettings, gatewayOrigin, readGateway, STREAMED_WEB_SEEDS_ENABLED, validSignature, webUrl } from "./gateway.ts";
import { readHttpChunks } from "./http-chunks.ts";
import { BLOCK_SIZE, directInfo, directInfoHash, MAX_METAINFO_BYTES, readMetainfo, safeName, torrentLayout, WEB_SEED_PAYLOAD } from "./metainfo.ts";
import { parseSiteChunkReference, readSiteChunks } from "./site-chunks.ts";
import type { SiteChunkedFile, SiteChunkReference } from "./site-chunks.ts";

interface DecodedInstruction {
  name: string;
  data: Record<string, unknown>;
  writer: string | undefined;
  account: PublicKey | undefined;
}

type CodeInReference = { error: string } | { kind: "inline"; data: unknown }
  | { kind: "history"; path: string; count: number; linked: boolean; writer: string };

interface TorrentReference { info_bytes: number; info_hash: string }
export interface SingleSessionRef {
  readonly sourceSig: string;
  readonly category?: string;
  readonly summary?: string;
  readonly url?: string;
  readonly soltube?: string;
  readonly encoding?: string;
}
export interface V7TorrentMetadata {
  readonly info_hash: string;
  readonly piece_length?: number;
  readonly pieces?: string;
}
export interface V7ManifestInput {
  readonly name: string;
  readonly bytes: number;
  readonly mime: string;
  readonly sha256: string;
  readonly sourceSig: string;
  readonly category?: string;
  readonly summary?: string;
  readonly url?: string;
  readonly soltube?: string;
  readonly encoding?: string;
  readonly torrent?: V7TorrentMetadata;
}
interface ParsedV7Torrent {
  readonly info_hash: string;
  readonly pieceLength?: number;
  readonly pieceHashes?: Buffer<ArrayBuffer>;
  readonly infoBytes?: Buffer<ArrayBuffer>;
}
interface ArchiveManifest { archiveBytes: number; blocks: readonly StorageBlock[] }
interface StorageBlock { signature: string; sha1: string; sha256: string; codec: BlockCodec }

export interface ArchiveFile { name: string; bytes: number; offset: number }
export interface DownloadProgress { done: number; total: number }
interface DownloadOptions {
  signal: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
  codec?: ArchiveCodec;
}

export type CodeInReader = Awaited<ReturnType<typeof openCodeInReader>>;
export type ChainArchive = Awaited<ReturnType<typeof readArchiveManifest>>;

export const OBJECT_LIMIT = 512 * 1024;
const ENCODED_LIMIT = Math.ceil(OBJECT_LIMIT / 3) * 4;
const GATEWAY_RESPONSE_LIMIT = ENCODED_LIMIT + 16 * 1024;
const TABLE_RESPONSE_LIMIT = 4 * 1024 * 1024;
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export const PIECES_PER_PAGE = 128;
export const PAGES_PER_GROUP = 32;
export const INDEX_REFERENCE_BYTES = 181;
export const MAX_BLOCKS = Math.floor((OBJECT_LIMIT - 1024) / INDEX_REFERENCE_BYTES)
  * PIECES_PER_PAGE * PAGES_PER_GROUP;
const MAX_CHUNKS = 1024;
export const ARCHIVE_CODE_IN_FINALIZERS = new Set(["user_inventory_code_in", "user_inventory_code_in_for_free"]);
const utf8 = new TextDecoder("utf-8", { fatal: true });
const rpcReaders = new WeakMap<Pick<CodeInReader, "isSignature" | "read">, CodeInReader["read"]>();

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export function isSolanaSignature(value: unknown): value is string {
  if (!validSignature(value)) return false;
  let zeros = 0;
  while (zeros < value.length && value[zeros] === "1") zeros++;
  let decoded = 0n;
  for (let index = zeros; index < value.length; index++) {
    decoded = decoded * 58n + BigInt(BASE58_ALPHABET.indexOf(value[index]!));
  }
  return zeros + (decoded === 0n ? 0 : Math.ceil(decoded.toString(16).length / 2)) === 64;
}

function decodeObject(encoded: unknown) {
  requireValid(typeof encoded === "string" && encoded.length <= ENCODED_LIMIT, "Invalid IQ object length.");
  const bytes = Buffer.from(encoded, "base64");
  requireValid(bytes.length <= OBJECT_LIMIT && bytes.toString("base64") === encoded, "Invalid IQ object encoding.");
  return bytes;
}

function parseBlockTime(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function decodeGatewayPayload(object: unknown, signature: string) {
  if (!isRecord(object) || object.signature !== signature || (object.id !== undefined && object.id !== signature)) {
    return null;
  }
  return {
    bytes: decodeObject(object.data),
    blockTime: parseBlockTime(object.blockTime ?? object.block_time),
  };
}

function parseGatewayRows(rows: unknown, limit: number, before?: string) {
  if (!isUnknownArray(rows) || rows.length > 10_000) return null;
  const seen = new Set<string>();
  const entries: { signature: string; err: null; blockTime: number | null; bytes?: Buffer<ArrayBuffer> }[] = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const signature = row.__txSignature ?? row.signature;
    if (!isSolanaSignature(signature) || signature === before || seen.has(signature)) continue;
    seen.add(signature);
    const encoded = row.body ?? row.data;
    let bytes: Buffer<ArrayBuffer> | undefined;
    if (typeof encoded === "string") {
      try { bytes = decodeObject(encoded); }
      catch { /* Fall back to /data/{sig} when row body is omitted or unencoded. */ }
    }
    entries.push({
      signature,
      err: null,
      blockTime: parseBlockTime(row.__blockTime ?? row.blockTime ?? row.block_time),
      ...(bytes ? { bytes } : {}),
    });
    if (entries.length >= limit) break;
  }
  return entries;
}

export async function readGatewayData(signature: string, signal: AbortSignal) {
  requireValid(isSolanaSignature(signature), "Enter a valid IQ inscription signature.");
  return readGateway(`/data/${encodeURIComponent(signature)}`, GATEWAY_RESPONSE_LIMIT, signal,
    (object) => decodeGatewayPayload(object, signature));
}

export async function readGatewayTable(address: PublicKey, limit: number, signal: AbortSignal, before?: string) {
  const key = address.toBase58();
  const query = `?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`;
  let gatewayResponded = false;
  const fromRows = await readGateway(`/table/${key}/rows${query}`, TABLE_RESPONSE_LIMIT, signal, (payload) => {
    if (!isRecord(payload) || payload.tablePda !== key) return null;
    const entries = parseGatewayRows(payload.rows, limit, before);
    if (!entries) return null;
    gatewayResponded = true;
    if (!entries.length) return null;
    const nextCursor = isSolanaSignature(payload.nextCursor) && payload.nextCursor !== before ? payload.nextCursor : null;
    return { entries, nextCursor };
  });
  if (fromRows) return fromRows;
  const fromIndex = await readGateway(`/table/${key}/index`, TABLE_RESPONSE_LIMIT, signal, (payload) => {
    if (!isRecord(payload) || payload.tablePda !== key || !isUnknownArray(payload.signatures) || payload.signatures.length > 10_000
        || !payload.signatures.every(isSolanaSignature)) return null;
    gatewayResponded = true;
    const signatures = [...new Set(payload.signatures)];
    const start = before ? signatures.indexOf(before) + 1 : 0;
    if (before && !start) return null;
    const slice = signatures.slice(start, start + limit);
    if (!slice.length) return null;
    const rowMap = new Map((parseGatewayRows(payload.rows, signatures.length, before) ?? []).map((row) => [row.signature, row]));
    const nextCursor = start + limit < signatures.length ? slice.at(-1) ?? null : null;
    return {
      entries: slice.map((signature) => rowMap.get(signature) ?? { signature, err: null, blockTime: null }),
      nextCursor,
    };
  });
  if (fromIndex) return fromIndex;
  return gatewayResponded ? { entries: [], nextCursor: null } : null;
}

export async function readGatewayTableIndex(address: PublicKey, signal: AbortSignal) {
  const key = address.toBase58();
  const fromIndex = await readGateway(`/table/${key}/index`, TABLE_RESPONSE_LIMIT, signal, (payload) => {
    if (!isRecord(payload) || payload.tablePda !== key || !isUnknownArray(payload.signatures) || payload.signatures.length > 10_000
        || !payload.signatures.every(isSolanaSignature) || !payload.signatures.length) return null;
    const rowMap = new Map((parseGatewayRows(payload.rows, payload.signatures.length) ?? []).map((row) => [row.signature, row.bytes]));
    return new Map<string, Buffer<ArrayBuffer> | undefined>(
      payload.signatures.map((signature) => [signature, rowMap.get(signature)]),
    );
  });
  if (fromIndex) return fromIndex;
  const fromRows = await readGatewayTable(address, 100, signal);
  if (!fromRows?.entries.length) return null;
  return new Map<string, Buffer<ArrayBuffer> | undefined>(fromRows.entries.map((entry) => [entry.signature, entry.bytes]));
}

export async function openCodeInReader(connection: Connection, signal: AbortSignal, useHistory = false) {
  const [{ BorshAccountsCoder, BorshInstructionCoder }, { IQ_IDL, PROGRAM_ID }, { PublicKey }] =
    await Promise.all([
      import("@coral-xyz/anchor"),
      import("@iqlabs-official/solana-sdk/contract"), import("@solana/web3.js"),
    ]);
  const instructionCoder = new BorshInstructionCoder(IQ_IDL);
  const transactionOptions = { maxSupportedTransactionVersion: 1 };
  let history: Promise<Connection | null> | undefined;
  const gatewayTables = new Map<string, Promise<Map<string, Buffer<ArrayBuffer> | undefined> | null>>();
  const isSignature = isSolanaSignature;

  async function historyConnection() {
    return useHistory ? (history ??= connectHistoryRpc(connection, signal)) : null;
  }

  async function signaturePage(source: Connection, address: PublicKey, limit: number, before?: string) {
    signal.throwIfAborted();
    const page = await source.getSignaturesForAddress(address, before === undefined ? { limit } : { limit, before });
    signal.throwIfAborted();
    requireValid(Array.isArray(page) && page.length <= limit, "Solana RPC returned an invalid signature page.");
    const seen = new Set();
    let lastSlot = Infinity;
    for (const { signature, slot, err } of page) {
      requireValid(isSignature(signature) && signature !== before && !seen.has(signature) &&
        Number.isSafeInteger(slot) && slot >= 0 && slot <= lastSlot && err !== undefined,
      "Solana RPC returned an invalid signature page.");
      seen.add(signature);
      lastSlot = slot;
    }
    return page;
  }

  async function transaction(signature: string) {
    let tx: VersionedTransactionResponse | null | undefined;
    let failed;
    for (const delay of [0, 200, 450]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      signal.throwIfAborted();
      let primaryFailed = false;
      try {
        tx = await connection.getTransaction(signature, transactionOptions);
      } catch (failure) {
        signal.throwIfAborted();
        failed = failure;
        primaryFailed = true;
      }
      if (!tx && delay === 0 && useHistory) {
        const archive = await historyConnection();
        if (archive) {
          try {
            tx = await archive.getTransaction(signature, transactionOptions);
          } catch (failure) {
            signal.throwIfAborted();
            failed = failure;
          }
        }
      }
      if (tx || primaryFailed) break;
    }
    signal.throwIfAborted();
    if (!tx && failed) throw new Error("Could not read Solana transaction history. Try again.", { cause: failed });
    requireValid(tx, "The IQ transaction is unavailable on this Solana network.");
    const meta = tx.meta;
    requireValid(meta?.err === null && tx.transaction.signatures[0] === signature,
      "The IQ transaction failed on Solana or returned an unexpected signature.");
    return { ...tx, meta };
  }

  function instructions(tx: Awaited<ReturnType<typeof transaction>>, accepts: (name: string) => boolean) {
    const { message } = tx.transaction;
    const keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? null });
    const results: DecodedInstruction[] = [];
    for (const instruction of message.compiledInstructions) {
      if (!keys.get(instruction.programIdIndex)?.equals(PROGRAM_ID)) continue;
      const decoded = instructionCoder.decode(Buffer.from(instruction.data));
      if (!decoded || !accepts(decoded.name) || !isRecord(decoded.data)) continue;
      const [writer, account] = instruction.accountKeyIndexes;
      results.push({
        name: decoded.name,
        data: decoded.data,
        writer: writer !== undefined && writer < message.header.numRequiredSignatures ? keys.get(writer)?.toBase58() : undefined,
        account: account === undefined ? undefined : keys.get(account),
      });
    }
    return results;
  }

  async function readLinked(tail: string, count: number, writer: string) {
    const visited = new Set();
    const chunks = [];
    let cursor = tail;
    let length = 0;
    while (cursor !== "Genesis") {
      requireValid(chunks.length < count && !visited.has(cursor) && isSignature(cursor),
        "The IQ linked history has an invalid length or link.");
      visited.add(cursor);
      const links = instructions(await transaction(cursor), (name) => name === "send_code");
      const link = links[0];
      requireValid(links.length === 1 && link?.writer === writer, "The IQ linked history has an invalid writer or chunk.");
      const { code, before_tx: previous } = link.data;
      requireValid(typeof code === "string" && typeof previous === "string", "Invalid IQ linked history chunk.");
      length += code.length;
      requireValid(length <= ENCODED_LIMIT, "The IQ object exceeds the size limit.");
      chunks.push(code);
      cursor = previous;
    }
    requireValid(chunks.length === count, "The IQ linked history is incomplete.");
    return chunks.reverse().join("");
  }

  async function readSession(path: string, count: number, writer: string, finalSignature: string) {
    const address = new PublicKey(path);
    const info = await connection.getAccountInfo(address);
    signal.throwIfAborted();
    requireValid(info && info.owner.equals(PROGRAM_ID), "The IQ session account is unavailable.");
    const session: unknown = new BorshAccountsCoder(IQ_IDL).decode("SessionAccount", info.data);
    requireValid(isRecord(session) && session.status === 1 && session.total_chunks === count, "The IQ session is incomplete.");
    const chunks = Array<string | null>(count).fill(null);
    let remaining = count;
    let length = 0;
    const scanned = new Set();
    async function collect(source: Connection) {
      let before: string | undefined;
      let records = 0;
      do {
        let page;
        try { page = await signaturePage(source, address, 1000, before); }
        catch (failure) {
          signal.throwIfAborted();
          return failure;
        }
        records += page.length;
        const signatures = [];
        for (const { signature, err } of page) {
          if (!scanned.has(signature) && err === null && signature !== finalSignature) signatures.push(signature);
          scanned.add(signature);
        }
        requireValid(records <= count + MAX_CHUNKS && scanned.size <= count + MAX_CHUNKS,
          "The IQ session history exceeds its declared size.");
        for (let start = 0; start < signatures.length && remaining > 0; start += 8) {
          const transactions = await Promise.all(signatures.slice(start, start + 8).map(transaction));
          for (const tx of transactions) {
            for (const entry of instructions(tx, (name) => name === "post_chunk")) {
              const { index, chunk } = entry.data;
              if (entry.writer !== writer || !entry.account?.equals(address) || typeof index !== "number"
                || chunks[index] !== null || typeof chunk !== "string") continue;
              length += chunk.length;
              requireValid(length <= ENCODED_LIMIT, "The IQ object exceeds the size limit.");
              chunks[index] = chunk;
              remaining--;
            }
          }
        }
        if (page.length < 1000) break;
        before = page.at(-1)?.signature;
      } while (remaining > 0);
      return null;
    }
    const failure = await collect(connection);
    if (remaining > 0) {
      const archive = await historyConnection();
      const indexFailure = archive ? await collect(archive) : failure;
      if (indexFailure) throw new Error("Could not read the IQ session signature history.", { cause: indexFailure });
    }
    requireValid(remaining === 0, "The IQ session history is missing a chunk.");
    return chunks.join("");
  }

  function describe(finalize: Pick<DecodedInstruction, "data" | "writer">): CodeInReference {
    const { on_chain_path: path, metadata } = finalize.data;
    let meta: unknown;
    if (typeof metadata !== "string") return { error: "This Code-In inscription has invalid metadata." };
    try { meta = JSON.parse(metadata); }
    catch { return { error: "This Code-In inscription has invalid metadata." }; }
    const data = isRecord(meta) ? meta : {};
    if (path === "") return { kind: "inline", data: data.data };
    const count = data.total_chunks;
    if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) return { error: "Invalid IQ chunk count." };
    if (typeof path !== "string" || !finalize.writer ||
      (!isSignature(path) && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(path))) {
      return { error: "Invalid IQ history path." };
    }
    return { kind: "history", path, count, linked: isSignature(path), writer: finalize.writer };
  }

  async function contents(reference: Exclude<CodeInReference, { error: string }>, signature: string): Promise<unknown> {
    if (reference.kind === "inline") return reference.data;
    const { path, count, linked, writer } = reference;
    return linked ? readLinked(path, count, writer) : readSession(path, count, writer, signature);
  }

  async function readRpc(signature: string, indexedAddress?: PublicKey) {
    requireValid(isSignature(signature), "Enter a valid IQ inscription signature.");
    const tx = await transaction(signature);
    if (indexedAddress) {
      const keys = tx.transaction.message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? null });
      if (!Array.from({ length: keys.length }, (_, index) => keys.get(index)).some((key) => key?.equals(indexedAddress))) {
        return null;
      }
    }
    const finalize = instructions(tx, (name) => ARCHIVE_CODE_IN_FINALIZERS.has(name))[0];
    requireValid(finalize?.writer, "The transaction is missing a signed IQ Code-In inscription.");
    const reference = describe(finalize);
    if ("error" in reference) throw new Error(reference.error);
    return decodeObject(await contents(reference, signature));
  }

  const reader = {
    isSignature, historyConnection, signaturePage,
    async read(signature: string, indexedAddress?: PublicKey) {
      requireValid(isSignature(signature), "Enter a valid IQ inscription signature.");
      if (useHistory) {
        if (indexedAddress) {
          const key = indexedAddress.toBase58();
          let lookup = gatewayTables.get(key);
          if (!lookup) {
            lookup = readGatewayTableIndex(indexedAddress, signal);
            gatewayTables.set(key, lookup);
          }
          const table = await lookup;
          if (table?.has(signature)) {
            const inline = table.get(signature);
            if (inline) return inline;
            const cached = await readGatewayData(signature, signal);
            if (cached) return cached.bytes;
          }
        } else {
          const cached = await readGatewayData(signature, signal);
          if (cached) return cached.bytes;
        }
      }
      return readRpc(signature, indexedAddress);
    },
  };
  rpcReaders.set(reader, readRpc);
  return reader;
}

function isHex(value: unknown, length: number): value is string {
  return typeof value === "string" && value.length === length && !/[^a-f0-9]/.test(value);
}

function parseIndexReferences(references: unknown, count: number, isSignature: CodeInReader["isSignature"]) {
  requireValid(isUnknownArray(references) && references.length === count, "Invalid archive block index.");
  return references.map((reference) => {
    requireValid(isRecord(reference) && isSignature(reference.signature) && isHex(reference.sha256, 64),
      "Invalid archive index reference.");
    return { signature: reference.signature, sha256: reference.sha256 };
  });
}

export function encodeV7Manifest(input: V7ManifestInput): Uint8Array<ArrayBuffer> {
  const name = safeName(input.name);
  requireValid(Number.isSafeInteger(input.bytes) && input.bytes > 0, "Invalid v7 manifest byte length.");
  requireValid(/^[\x20-\x7e]+\/[\x20-\x7e]+$/.test(input.mime), "Invalid v7 manifest MIME type.");
  requireValid(isHex(input.sha256, 64), "Invalid v7 manifest SHA-256 digest.");
  requireValid(validSignature(input.sourceSig), "Invalid v7 manifest source signature.");
  const record: Record<string, unknown> = {
    version: 7,
    name,
    bytes: input.bytes,
    mime: input.mime,
    sha256: input.sha256,
    sourceSig: input.sourceSig,
  };
  if (input.category) record.category = input.category.trim().slice(0, 64);
  if (input.summary) record.summary = input.summary.trim().slice(0, 512);
  if (input.url) {
    requireValid(webUrl(input.url), "Invalid v7 reference URL.");
    record.url = input.url.trim();
  }
  if (input.soltube) record.soltube = input.soltube.trim().slice(0, 128);
  if (input.encoding) record.encoding = input.encoding.trim().slice(0, 64);
  if (input.torrent) {
    requireValid(isHex(input.torrent.info_hash, 40), "Invalid v7 torrent infohash.");
    const torrent: Record<string, unknown> = { info_hash: input.torrent.info_hash };
    if (input.torrent.piece_length !== undefined && input.torrent.pieces !== undefined) {
      torrent.piece_length = input.torrent.piece_length;
      torrent.pieces = input.torrent.pieces;
    }
    record.torrent = torrent;
  }
  return new TextEncoder().encode(JSON.stringify(record));
}

function parseOptionalShortString(value: unknown, maxLen: number, label: string): string | undefined {
  if (value === undefined) return undefined;
  requireValid(typeof value === "string" && value.length > 0 && value.length <= maxLen, `Invalid archive ${label}.`);
  return value;
}

function parseV7ManifestRoot(manifest: Record<string, unknown>, name: string, size: number, mime: string, digest: string,
  isSignature: CodeInReader["isSignature"]) {
  requireValid(isSignature(manifest.sourceSig), "Invalid v7 archive source signature.");
  const category = parseOptionalShortString(manifest.category, 64, "category");
  const summary = parseOptionalShortString(manifest.summary, 512, "summary");
  const url = parseOptionalShortString(manifest.url, 512, "URL");
  if (url !== undefined) requireValid(webUrl(url), "Invalid archive URL.");
  const soltube = parseOptionalShortString(manifest.soltube, 128, "soltube reference");
  const encoding = parseOptionalShortString(manifest.encoding, 64, "encoding");
  let v7Torrent: ParsedV7Torrent | undefined;
  if (manifest.torrent != null) {
    requireValid(isRecord(manifest.torrent) && isHex(manifest.torrent.info_hash, 40), "Invalid v7 torrent metadata.");
    const infoHash = manifest.torrent.info_hash;
    if (manifest.torrent.piece_length !== undefined || manifest.torrent.pieces !== undefined) {
      const pieceLength = manifest.torrent.piece_length;
      const piecesRaw = manifest.torrent.pieces;
      requireValid(typeof pieceLength === "number" && Number.isInteger(pieceLength) && pieceLength >= 1 && pieceLength <= 0xffffffff,
        "Invalid v7 torrent piece length.");
      requireValid(typeof piecesRaw === "string" && piecesRaw.length > 0, "Invalid v7 torrent pieces.");
      const pieceHashes = Buffer.from(piecesRaw, "base64");
      const expectedPieces = Math.ceil(size / pieceLength);
      requireValid(pieceHashes.length === expectedPieces * 20 && pieceHashes.toString("base64") === piecesRaw,
        "Invalid v7 torrent piece hashes.");
      const sha1List = Array.from({ length: expectedPieces }, (_, index) => ({
        sha1: pieceHashes.subarray(index * 20, (index + 1) * 20).toString("hex"),
      }));
      const infoBytes = directInfo(name, size, sha1List, pieceLength);
      requireValid(bytesToHex(sha1(infoBytes)) === infoHash, "The v7 torrent infohash failed verification.");
      v7Torrent = { info_hash: infoHash, pieceLength, pieceHashes, infoBytes };
    } else {
      v7Torrent = { info_hash: infoHash };
    }
  }
  const singleSession: SingleSessionRef = {
    sourceSig: manifest.sourceSig,
    ...(category ? { category } : {}),
    ...(summary ? { summary } : {}),
    ...(url ? { url } : {}),
    ...(soltube ? { soltube } : {}),
    ...(encoding ? { encoding } : {}),
  };
  return {
    archive: {
      name, bytes: size, mime, sha256: digest, archiveBytes: size,
      hasSeed: Boolean(v7Torrent?.infoBytes),
      torrent: undefined,
      singleSession,
      v7Torrent,
    },
    count: 1,
    blocks: [] as readonly StorageBlock[],
  };
}

function parseManifestRoot(bytes: Uint8Array, isSignature: CodeInReader["isSignature"]) {
  let manifest: unknown;
  try { manifest = JSON.parse(utf8.decode(bytes)); }
  catch { throw new Error("This inscription does not contain a Forever Magnet archive manifest."); }
  requireValid(isRecord(manifest) && typeof manifest.name === "string" && manifest.name === safeName(manifest.name)
    && typeof manifest.bytes === "number" && Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0
    && typeof manifest.mime === "string" && /^[\x20-\x7e]+\/[\x20-\x7e]+$/.test(manifest.mime)
    && isHex(manifest.sha256, 64), "Invalid Forever Magnet archive manifest.");
  const { name, bytes: size, mime, sha256: digest } = manifest;
  if (manifest.version === 7) {
    return parseV7ManifestRoot(manifest, name, size, mime, digest, isSignature);
  }
  const storedTorrent = manifest.torrent;
  let torrent: TorrentReference | undefined;
  if (storedTorrent == null) {
    requireValid(manifest.version === 1 || manifest.version === 3 || manifest.version === 4 || manifest.version === 5, "Unsupported Forever Magnet archive version.");
  } else {
    requireValid((manifest.version === 2 || manifest.version === 3 || manifest.version === 4 || manifest.version === 5 || manifest.version === 6)
      && isRecord(storedTorrent) && typeof storedTorrent.info_bytes === "number"
      && Number.isInteger(storedTorrent.info_bytes) && storedTorrent.info_bytes >= 1 && storedTorrent.info_bytes <= MAX_METAINFO_BYTES
      && isHex(storedTorrent.info_hash, 40), "Invalid archived torrent reference.");
    torrent = { info_bytes: storedTorrent.info_bytes, info_hash: storedTorrent.info_hash };
  }
  const archiveBytes = size + (manifest.version === 6 ? 0 : torrent?.info_bytes ?? 0);
  const count = Math.ceil(archiveBytes / BLOCK_SIZE);
  requireValid(count <= MAX_BLOCKS, "The archive manifest has an invalid storage block count.");
  if (manifest.version === 6) {
    requireValid(torrent && isRecord(storedTorrent) && isRecord(manifest.paths), "Invalid chunked archive manifest.");
    const entry = manifest.paths[WEB_SEED_PAYLOAD];
    requireValid(isRecord(entry) && !Object.hasOwn(entry, "id") && isRecord(entry.chunked)
      && entry.chunked.version === 1 && entry.chunked.bytes === size && entry.chunked.chunkBytes === BLOCK_SIZE,
      "Invalid chunked archive payload.");
    const payload: SiteChunkedFile = { version: 1, bytes: size, chunkBytes: BLOCK_SIZE,
      index: parseSiteChunkReference(entry.chunked.index, isSignature) };
    return { archive: { name, bytes: size, mime, sha256: digest, archiveBytes, hasSeed: STREAMED_WEB_SEEDS_ENABLED,
      torrent: { ...torrent, index: parseSiteChunkReference(storedTorrent.index, isSignature) } }, count, payload };
  }
  const seed = manifest[WEB_SEED_PAYLOAD];
  const hasSeed = isRecord(seed) && seed.hash === digest && isSignature(seed.txId);
  const archive = { name, bytes: size, mime, sha256: digest, hasSeed, archiveBytes, torrent };
  if (manifest.version === 4 || manifest.version === 5) {
    requireValid(manifest.pieces === undefined, "Invalid archive block index.");
    const pages = Math.ceil(count / PIECES_PER_PAGE);
    const grouped = manifest.version === 5;
    const references = grouped ? parseIndexReferences(manifest.pieceGroups, Math.ceil(pages / PAGES_PER_GROUP), isSignature)
      : parseIndexReferences(manifest.piecePages, pages, isSignature);
    return { archive, count, index: { grouped, references } };
  }
  return { archive, count, blocks: parseBlocks(manifest.pieces, count, isSignature) };
}

function parseBlocks(pieces: unknown, count: number, isSignature: CodeInReader["isSignature"]) {
  requireValid(isUnknownArray(pieces) && pieces.length === count, "The archive manifest has an invalid storage block count.");
  return pieces.map<StorageBlock>((piece) => {
    requireValid(isRecord(piece), "The archive manifest has an invalid storage block.");
    const codec = Object.hasOwn(piece, "codec") ? piece.codec : 0;
    const deflate = Object.hasOwn(piece, "deflate") ? piece.deflate : false;
    requireValid(isSignature(piece.signature) && isHex(piece.sha1, 40) && isHex(piece.sha256, 64)
      && isBlockCodec(codec) && typeof deflate === "boolean"
      && (!deflate || codec === 0), "The archive manifest has an invalid storage block.");
    return { signature: piece.signature, sha1: piece.sha1, sha256: piece.sha256, codec: deflate ? 1 : codec };
  });
}

export function readArchiveListing(reader: Pick<CodeInReader, "isSignature">, signature: string, bytes: Uint8Array) {
  const root = parseManifestRoot(bytes, reader.isSignature);
  const { archive, count } = root;
  const { name, mime, bytes: size, sha256: digest, torrent, hasSeed } = archive;
  if ("singleSession" in archive && archive.singleSession) {
    const infoHash = archive.v7Torrent?.info_hash ?? archive.sha256.slice(0, 40);
    return {
      signature, name, mime, bytes: size, sha256: digest, blocks: 1, files: 1, infoHash, hasSeed,
      sourceSig: archive.singleSession.sourceSig,
      category: archive.singleSession.category,
      summary: archive.singleSession.summary,
    };
  }
  const blocks = "blocks" in root ? root.blocks : undefined;
  const payload = "payload" in root ? root.payload : undefined;
  const infoHash = torrent?.info_hash ?? (blocks ? directInfoHash(name, size, blocks) : null);
  return { signature, name, mime, bytes: size, sha256: digest, blocks: count, files: !torrent || payload ? 1 : null, infoHash,
    hasSeed: (!torrent || Boolean(payload)) && hasSeed, sourceSig: undefined, category: undefined, summary: undefined };
}

async function parseManifest(bytes: Uint8Array, reader: Pick<CodeInReader, "isSignature" | "read">, signal: AbortSignal) {
  const root = parseManifestRoot(bytes, reader.isSignature);
  if ("singleSession" in root.archive && root.archive.singleSession) {
    return { ...root.archive, payload: undefined, blocks: [] as readonly StorageBlock[] };
  }
  if ("payload" in root && root.payload) {
    return { ...root.archive, payload: root.payload, blocks: [] as readonly StorageBlock[], singleSession: undefined, v7Torrent: undefined };
  }
  const { archive, count } = root;
  const index = "index" in root ? root.index : undefined;
  const blocks = "blocks" in root ? root.blocks : [];
  if (!index) return { ...archive, blocks, payload: undefined, singleSession: undefined, v7Torrent: undefined };
  const readObject = rpcReaders.get(reader) ?? reader.read;
  async function readIndex(references: ReturnType<typeof parseIndexReferences>, entryCount: number, entriesPerObject: number) {
    const entries: unknown[] = [];
    for (const [position, { signature, sha256: expectedHash }] of references.entries()) {
      const values = await readVerifiedObject(signature, signal, () => readObject(signature), (raw) => {
        requireValid(raw && bytesToHex(sha256(raw)) === expectedHash, "Archive index failed verification.");
        const decoded: unknown = JSON.parse(utf8.decode(raw));
        requireValid(isUnknownArray(decoded) && decoded.length === Math.min(entryCount - position * entriesPerObject, entriesPerObject),
          "Archive index has an invalid entry count.");
        return decoded;
      });
      entries.push(...values);
    }
    return entries;
  }
  const pageCount = Math.ceil(count / PIECES_PER_PAGE);
  const pages = index.grouped
    ? parseIndexReferences(await readIndex(index.references, pageCount, PAGES_PER_GROUP), pageCount, reader.isSignature)
    : index.references;
  const pieces = await readIndex(pages, count, PIECES_PER_PAGE);
  return { ...archive, blocks: parseBlocks(pieces, count, reader.isSignature), payload: undefined, singleSession: undefined, v7Torrent: undefined };
}

async function readVerifiedObject<T>(signature: string, signal: AbortSignal,
  read: () => Promise<Uint8Array<ArrayBuffer> | null>,
  verify: (stored: Uint8Array<ArrayBuffer> | null) => T | Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const cached = await readGateway(`/data/${encodeURIComponent(signature)}`, GATEWAY_RESPONSE_LIMIT, signal, (object) => {
    const payload = decodeGatewayPayload(object, signature);
    return payload ? verify(payload.bytes) : null;
  });
  return cached ?? verify(await read());
}

function siteObjectReader(readObject: CodeInReader["read"], signal: AbortSignal) {
  return ({ id, sha256: digest }: SiteChunkReference) => readVerifiedObject(id, signal, () => readObject(id), (bytes) => {
    requireValid(bytes && bytesToHex(sha256(bytes)) === digest, "Site chunk failed verification.");
    return bytes;
  });
}

async function readBlock(readObject: CodeInReader["read"], decoder: ArchiveDecoder, archive: ArchiveManifest, index: number, signal: AbortSignal) {
  const block = archive.blocks[index];
  requireValid(block, "Missing archive storage block.");
  const { signature, codec, sha1: expectedSha1, sha256: expectedSha256 } = block;
  const expected = Math.min(BLOCK_SIZE, archive.archiveBytes - index * BLOCK_SIZE);

  async function verify(stored: Uint8Array<ArrayBuffer> | null) {
    requireValid(stored, "Missing archive storage object.");
    const bytes = await decoder.decode({ bytes: stored, codec, expected });
    requireValid(bytes?.length === expected && bytesToHex(sha1(bytes)) === expectedSha1
      && bytesToHex(sha256(bytes)) === expectedSha256, `Storage block ${index + 1} failed verification.`);
    return bytes;
  }

  return readVerifiedObject(signature, signal, () => readObject(signature), verify);
}

export async function loadChainArchive(signature: unknown, signal: AbortSignal, codec: ArchiveCodec = browserCodec) {
  requireValid(isSolanaSignature(signature), "Enter a valid IQ inscription signature.");
  let rpcReader: Promise<CodeInReader> | undefined;
  const openRpcReader = () => (rpcReader ??= connectArchiveRead(signal).then(({ connection }) => openCodeInReader(connection, signal, true)));
  const readRpcObject: CodeInReader["read"] = async (id, indexedAddress) => {
    const reader = await openRpcReader();
    return (rpcReaders.get(reader) ?? reader.read)(id, indexedAddress);
  };
  const lazyReader = { isSignature: isSolanaSignature, read: readRpcObject };
  let gatewayError: unknown;
  const cached = await readGateway(`/data/${encodeURIComponent(signature)}`, GATEWAY_RESPONSE_LIMIT, signal, async (object) => {
    const payload = decodeGatewayPayload(object, signature);
    if (!payload) return null;
    try {
      return await readArchiveManifest(lazyReader, signature, payload.bytes, signal, codec);
    } catch (error) {
      signal.throwIfAborted();
      gatewayError ??= error;
      return null;
    }
  });
  if (cached) return cached;
  try {
    const reader = await openRpcReader();
    const readRpc = rpcReaders.get(reader) ?? reader.read;
    return await readArchiveManifest(reader, signature, await readRpc(signature), signal, codec);
  } catch (error) {
    signal.throwIfAborted();
    throw gatewayError ?? error;
  }
}

function archiveTorrent(info: Buffer, expected: string, bytes: number) {
  const infoHash = bytesToHex(sha1(info));
  requireValid(infoHash === expected, "The original torrent infohash failed verification.");
  const { info: torrentInfo } = readMetainfo(Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]));
  return { ...torrentLayout(torrentInfo, bytes), info_hash: infoHash, infoBytes: info };
}

export async function readArchiveManifest(reader: Pick<CodeInReader, "isSignature" | "read">, signature: string, bytes: Uint8Array | null,
  signal: AbortSignal, codec: ArchiveCodec = browserCodec) {
  requireValid(bytes, "Missing archive manifest.");
  const archive = await parseManifest(bytes, reader, signal);
  const readObject = rpcReaders.get(reader) ?? reader.read;
  if (archive.singleSession) {
    const v7 = archive.v7Torrent;
    return {
      ...archive,
      signature,
      pieces: v7?.pieceLength ? Math.ceil(archive.bytes / v7.pieceLength) : 1,
      info_hash: v7?.info_hash ?? archive.sha256.slice(0, 40),
      files: [{ name: archive.name, bytes: archive.bytes, offset: 0 }],
      singleFile: true,
      infoBytes: v7?.infoBytes,
      ...(v7?.pieceLength && v7.pieceHashes ? { pieceLength: v7.pieceLength, pieceHashes: v7.pieceHashes } : {}),
    };
  }
  if (archive.payload) {
    const { info_bytes, info_hash, index } = archive.torrent;
    const info = Buffer.alloc(info_bytes);
    let offset = 0;
    for await (const chunk of readSiteChunks({ version: 1, bytes: info_bytes, chunkBytes: BLOCK_SIZE, index },
      siteObjectReader(readObject, signal), reader.isSignature)) {
      info.set(chunk, offset);
      offset += chunk.length;
    }
    const layout = archiveTorrent(info, info_hash, archive.bytes);
    requireValid(layout.singleFile, "A chunked archive requires a public single-file torrent.");
    return { ...archive, ...layout, signature, pieces: Math.ceil(archive.bytes / BLOCK_SIZE) };
  }
  if (!archive.torrent) {
    return { ...archive, signature, pieces: archive.blocks.length,
      info_hash: directInfoHash(archive.name, archive.bytes, archive.blocks),
      files: [{ name: archive.name, bytes: archive.bytes, offset: 0 }], singleFile: true, infoBytes: undefined };
  }
  const decoder = codec.openDecoder(signal);
  try {
    const info = Buffer.alloc(archive.torrent.info_bytes);
    const first = Math.floor(archive.bytes / BLOCK_SIZE);
    let offset = 0;
    for (let index = first; index < archive.blocks.length; index++) {
      const block = await readBlock(readObject, decoder, archive, index, signal);
      const start = index === first ? archive.bytes % BLOCK_SIZE : 0;
      info.set(block.subarray(start), offset);
      offset += block.length - start;
    }
    requireValid(offset === info.length, "The archived torrent metadata has an unexpected length.");
    return { ...archive, ...archiveTorrent(info, archive.torrent.info_hash, archive.bytes),
      signature, pieces: archive.blocks.length };
  } finally {
    decoder.close();
  }
}

async function* readLegacyPayload(archive: ArchiveManifest & { bytes: number }, readObject: CodeInReader["read"],
  codec: ArchiveCodec, signal: AbortSignal) {
  const decoder = codec.openDecoder(signal);
  try {
    const count = Math.ceil(archive.bytes / BLOCK_SIZE);
    for (let index = 0; index < count; index++) {
      yield await readBlock(readObject, decoder, archive, index, signal);
    }
  } finally {
    decoder.close();
  }
}

async function* readSingleSessionPayload(
  archive: ChainArchive,
  signal: AbortSignal,
  onProgress?: (progress: DownloadProgress) => void,
) {
  const sourceSig = archive.singleSession?.sourceSig;
  requireValid(sourceSig, "Missing single-session source signature.");
  const gateways = [...new Set([connectionSettings.gateway, ...connectionSettings.fallbacks].filter(Boolean))];
  requireValid(gateways.length > 0, "Configure an IQ Gateway in Settings to download a v7 single-session archive.");
  const total = archive.bytes;
  let lastError: unknown;
  for (const gateway of gateways) {
    signal.throwIfAborted();
    let origin: string;
    try { origin = gatewayOrigin(gateway); }
    catch { continue; }
    const url = `${origin}/media/${sourceSig}`;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    const digest = sha256.create();
    const torrent = "pieceHashes" in archive && archive.pieceHashes && archive.pieceLength
      ? { pieceHashes: archive.pieceHashes, pieceLength: archive.pieceLength }
      : undefined;
    let torrentPiece = 0;
    let torrentDigest = sha1.create();
    let torrentRemaining = torrent ? Math.min(torrent.pieceLength, archive.bytes) : 0;
    let received = 0;
    onProgress?.({ done: 0, total });
    try {
      for await (const chunk of readHttpChunks(url, archive.bytes, signal, false, true)) {
        const copy = new Uint8Array(chunk.byteLength);
        copy.set(chunk);
        digest.update(copy);
        if (torrent) {
          for (let cursor = 0; cursor < copy.length;) {
            const take = Math.min(copy.length - cursor, torrentRemaining);
            torrentDigest.update(copy.subarray(cursor, cursor + take));
            cursor += take;
            torrentRemaining -= take;
            if (torrentRemaining === 0) {
              const expected = torrent.pieceHashes.subarray(torrentPiece * 20, (torrentPiece + 1) * 20);
              requireValid(Buffer.from(torrentDigest.digest()).equals(expected),
                `Torrent piece ${torrentPiece + 1} failed verification.`);
              torrentPiece++;
              torrentDigest = sha1.create();
              torrentRemaining = Math.min(torrent.pieceLength, archive.bytes - received - cursor);
            }
          }
        }
        received += copy.byteLength;
        chunks.push(copy);
        onProgress?.({ done: received, total });
      }
      signal.throwIfAborted();
      requireValid(received === archive.bytes, "The gateway sent fewer bytes than expected.");
      requireValid(bytesToHex(digest.digest()) === archive.sha256,
        "The downloaded single-session payload failed SHA-256 verification.");
      for (const verifiedChunk of chunks) yield verifiedChunk;
      return;
    } catch (error) {
      signal.throwIfAborted();
      lastError = error;
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error("Could not download and verify the single-session archive from any configured gateway.");
}

export async function* readChainFile(archive: ChainArchive, file: ArchiveFile,
  { signal, onProgress, codec = browserCodec }: DownloadOptions) {
  requireValid(archive.files.includes(file), "Select a file from the open archive.");
  if (archive.singleSession) {
    yield* readSingleSessionPayload(archive, signal, onProgress);
    return;
  }
  let rpcReader: Promise<CodeInReader> | undefined;
  const readObject: CodeInReader["read"] = async (signature) => {
    rpcReader ??= connectArchiveRead(signal).then(({ connection }) => openCodeInReader(connection, signal, true));
    const reader = await rpcReader;
    return (rpcReaders.get(reader) ?? reader.read)(signature);
  };
  const blocks = archive.payload
    ? readSiteChunks(archive.payload, siteObjectReader(readObject, signal), validSignature)
    : readLegacyPayload(archive, readObject, codec, signal);
  const digest = sha256.create();
  let written = 0;
  const total = Math.ceil(archive.bytes / BLOCK_SIZE);
  const end = file.offset + file.bytes;
  let torrentPiece = 0;
  let torrentDigest = sha1.create();
  const torrent = "pieceHashes" in archive ? archive : undefined;
  let torrentRemaining = torrent ? Math.min(torrent.pieceLength, archive.bytes) : 0;
  let index = 0;
  onProgress?.({ done: 0, total });
  for await (const block of blocks) {
    const offset = index * BLOCK_SIZE;
    const payload = block.subarray(0, archive.bytes - offset);
    digest.update(payload);
    if (torrent) {
      for (let cursor = 0; cursor < payload.length;) {
        const count = Math.min(payload.length - cursor, torrentRemaining);
        torrentDigest.update(payload.subarray(cursor, cursor + count));
        cursor += count;
        torrentRemaining -= count;
        if (torrentRemaining === 0) {
          const expected = torrent.pieceHashes.subarray(torrentPiece * 20, (torrentPiece + 1) * 20);
          requireValid(Buffer.from(torrentDigest.digest()).equals(expected),
            `Original torrent piece ${torrentPiece + 1} failed verification.`);
          torrentPiece++;
          torrentDigest = sha1.create();
          torrentRemaining = Math.min(torrent.pieceLength, archive.bytes - offset - cursor);
        }
      }
    }
    const start = Math.max(file.offset - offset, 0);
    const stop = Math.min(end - offset, payload.length);
    if (start < stop) {
      written += stop - start;
      yield payload.subarray(start, stop);
    }
    onProgress?.({ done: ++index, total });
  }
  signal.throwIfAborted();
  requireValid(bytesToHex(digest.digest()) === archive.sha256, "The full archive payload hash failed verification.");
  requireValid(written === file.bytes, "The reconstructed file has an unexpected length.");
}

export async function downloadChainFile(archive: ChainArchive, file: ArchiveFile, options: DownloadOptions) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for await (const chunk of readChainFile(archive, file, options)) parts.push(chunk);
  return new Blob(parts, { type: archive.singleFile ? archive.mime : "application/octet-stream" });
}
