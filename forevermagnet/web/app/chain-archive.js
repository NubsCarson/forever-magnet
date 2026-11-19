import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { validSignature } from "./gateway.js";
import { readMetainfo } from "./metainfo.js";
import { BLOCK_SIZE, connectArchiveRpc, directInfoHash, safeName } from "./publisher.js";

const OBJECT_LIMIT = 512 * 1024;
const ENCODED_LIMIT = Math.ceil(OBJECT_LIMIT / 3) * 4;
const MAX_INFO = 4 * 1024 * 1024;
const MAX_BLOCKS = 4096;
const MAX_CHUNKS = 1024;
const FINALIZE = new Set(["user_inventory_code_in", "user_inventory_code_in_for_free"]);
const utf8 = new TextDecoder("utf-8", { fatal: true });

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

function decodeObject(encoded) {
  requireValid(typeof encoded === "string" && encoded.length <= ENCODED_LIMIT, "Invalid IQ object length.");
  const bytes = Buffer.from(encoded, "base64");
  requireValid(bytes.length <= OBJECT_LIMIT && bytes.toString("base64") === encoded, "Invalid IQ object encoding.");
  return bytes;
}

async function openReader(signal) {
  const [connection, { BorshAccountsCoder, BorshInstructionCoder, utils }, { IQ_IDL, PROGRAM_ID }, { PublicKey }] =
    await Promise.all([
      connectArchiveRpc(signal), import("@coral-xyz/anchor"),
      import("@iqlabs-official/solana-sdk/contract"), import("@solana/web3.js"),
    ]);
  const instructionCoder = new BorshInstructionCoder(IQ_IDL);

  function isSignature(value) {
    return validSignature(value) && utils.bytes.bs58.decode(value).length === 64;
  }

  async function transaction(signature) {
    signal.throwIfAborted();
    const tx = await connection.getTransaction(signature, { maxSupportedTransactionVersion: 1 });
    signal.throwIfAborted();
    requireValid(tx?.meta?.err === null && tx.transaction.signatures[0] === signature,
      "The IQ transaction is unavailable or failed on the configured Solana RPC.");
    return tx;
  }

  function instructions(tx, accepts) {
    const { message } = tx.transaction;
    const keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
    const results = [];
    for (const instruction of message.compiledInstructions) {
      if (!keys.get(instruction.programIdIndex)?.equals(PROGRAM_ID)) continue;
      const decoded = instructionCoder.decode(Buffer.from(instruction.data));
      if (!decoded || !accepts(decoded.name)) continue;
      const [writer, account] = instruction.accountKeyIndexes;
      results.push({
        data: decoded.data,
        writer: writer < message.header.numRequiredSignatures ? keys.get(writer)?.toBase58() : undefined,
        account: keys.get(account),
      });
    }
    return results;
  }

  async function readLinked(tail, count, writer) {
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
      requireValid(links.length === 1 && link.writer === writer, "The IQ linked history has an invalid writer or chunk.");
      const { code, before_tx: previous } = link.data;
      length += code.length;
      requireValid(length <= ENCODED_LIMIT, "The IQ object exceeds the size limit.");
      chunks.push(code);
      cursor = previous;
    }
    requireValid(chunks.length === count, "The IQ linked history is incomplete.");
    return chunks.reverse().join("");
  }

  async function readSession(path, count, writer, finalSignature) {
    const address = new PublicKey(path);
    const info = await connection.getAccountInfo(address);
    signal.throwIfAborted();
    requireValid(info?.owner.equals(PROGRAM_ID), "The IQ session account is unavailable.");
    const session = new BorshAccountsCoder(IQ_IDL).decode("SessionAccount", info.data);
    requireValid(session.status === 1 && session.total_chunks === count, "The IQ session is incomplete.");
    const chunks = Array(count).fill(null);
    let remaining = count;
    let length = 0;
    let before;
    let records = 0;
    do {
      const page = await connection.getSignaturesForAddress(address, { limit: 1000, before });
      signal.throwIfAborted();
      records += page.length;
      requireValid(records <= count + MAX_CHUNKS, "The IQ session history exceeds its declared size.");
      const signatures = page.filter((entry) => entry.err === null && entry.signature !== finalSignature);
      for (let start = 0; start < signatures.length && remaining > 0; start += 8) {
        const transactions = await Promise.all(signatures.slice(start, start + 8)
          .map(({ signature }) => transaction(signature)));
        for (const tx of transactions) {
          for (const entry of instructions(tx, (name) => name === "post_chunk")) {
            const { index, chunk } = entry.data;
            if (entry.writer !== writer || !entry.account?.equals(address) || chunks[index] !== null) continue;
            length += chunk.length;
            requireValid(length <= ENCODED_LIMIT, "The IQ object exceeds the size limit.");
            chunks[index] = chunk;
            remaining--;
          }
        }
      }
      if (page.length < 1000) break;
      const next = page.at(-1).signature;
      requireValid(next !== before, "The IQ session history cursor repeated.");
      before = next;
    } while (remaining > 0);
    requireValid(remaining === 0, "The IQ session history is missing a chunk.");
    return chunks.join("");
  }

  return {
    isSignature,
    async read(signature) {
      requireValid(isSignature(signature), "Enter a valid IQ inscription signature.");
      const finalize = instructions(await transaction(signature), (name) => FINALIZE.has(name))[0];
      requireValid(finalize?.writer, "The transaction is missing a signed IQ Code-In inscription.");
      const { on_chain_path: path, metadata } = finalize.data;
      const meta = JSON.parse(metadata);
      if (path === "") return decodeObject(meta?.data);
      const count = meta?.total_chunks;
      requireValid(Number.isInteger(count) && count >= 1 && count <= MAX_CHUNKS, "Invalid IQ chunk count.");
      if (isSignature(path)) return decodeObject(await readLinked(path, count, finalize.writer));
      requireValid(typeof path === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(path), "Invalid IQ history path.");
      return decodeObject(await readSession(path, count, finalize.writer, signature));
    },
  };
}

function isHex(value, length) {
  return typeof value === "string" && value.length === length && !/[^a-f0-9]/.test(value);
}

function parseManifest(bytes, isSignature) {
  const manifest = JSON.parse(utf8.decode(bytes));
  requireValid(manifest && typeof manifest.name === "string" && manifest.name === safeName(manifest.name)
    && Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0
    && typeof manifest.mime === "string" && /^[\x20-\x7e]+\/[\x20-\x7e]+$/.test(manifest.mime)
    && isHex(manifest.sha256, 64) && Array.isArray(manifest.pieces), "Invalid Forever Seed archive manifest.");
  const torrent = manifest.torrent;
  if (torrent == null) {
    requireValid(manifest.version === 1 || manifest.version === 3, "Unsupported Forever Seed archive version.");
  } else {
    requireValid((manifest.version === 2 || manifest.version === 3)
      && Number.isInteger(torrent.info_bytes) && torrent.info_bytes >= 1 && torrent.info_bytes <= MAX_INFO
      && isHex(torrent.info_hash, 40), "Invalid archived torrent reference.");
  }
  const archiveBytes = manifest.bytes + (torrent?.info_bytes ?? 0);
  requireValid(Math.ceil(archiveBytes / BLOCK_SIZE) === manifest.pieces.length && manifest.pieces.length <= MAX_BLOCKS,
    "The archive manifest has an invalid storage block count.");
  const blocks = manifest.pieces.map((piece) => {
    const codec = piece && Object.hasOwn(piece, "codec") ? piece.codec : 0;
    const deflate = piece && Object.hasOwn(piece, "deflate") ? piece.deflate : false;
    requireValid(isSignature(piece?.signature) && isHex(piece.sha1, 40) && isHex(piece.sha256, 64)
      && Number.isInteger(codec) && codec >= 0 && codec <= 3 && typeof deflate === "boolean"
      && (!deflate || codec === 0), "The archive manifest has an invalid storage block.");
    return { signature: piece.signature, sha1: piece.sha1, sha256: piece.sha256, codec: deflate ? 1 : codec };
  });
  return { name: manifest.name, bytes: manifest.bytes, mime: manifest.mime, sha256: manifest.sha256,
    archiveBytes, blocks, torrent };
}

function openDecoder(signal) {
  let worker;
  return {
    decode(bytes, codec, expected) {
      signal.throwIfAborted();
      if (codec === 0) return bytes;
      worker ??= new Worker(new URL("./compression-worker.js", document.baseURI));
      return new Promise((resolve, reject) => {
        function finish(error, decoded) {
          signal.removeEventListener("abort", abort);
          if (error) reject(error);
          else resolve(decoded);
        }
        function abort() { finish(signal.reason); }
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = ({ data }) => finish(data.error ? new Error(data.error) : null, data.decoded);
        worker.onerror = () => finish(new Error("Could not start browser decompression."));
        worker.onmessageerror = () => finish(new Error("Could not read browser decompression output."));
        const input = Uint8Array.from(bytes);
        worker.postMessage({ decode: { bytes: input, codec, expected } }, [input.buffer]);
      });
    },
    close() { worker?.terminate(); },
  };
}

async function readBlock(reader, decoder, archive, index) {
  const { signature, codec, sha1: expectedSha1, sha256: expectedSha256 } = archive.blocks[index];
  const expected = Math.min(BLOCK_SIZE, archive.archiveBytes - index * BLOCK_SIZE);
  const stored = await reader.read(signature);
  const bytes = await decoder.decode(stored, codec, expected);
  requireValid(bytes?.length === expected && bytesToHex(sha1(bytes)) === expectedSha1
    && bytesToHex(sha256(bytes)) === expectedSha256, `Storage block ${index + 1} failed verification.`);
  return bytes;
}

function fileName(value) {
  requireValid(Buffer.isBuffer(value), "The archive contains an invalid file path.");
  const name = utf8.decode(value);
  requireValid(name && !/[\\/:\x00-\x1f\x7f]/.test(name) && name !== "." && name !== "..",
    "The archive contains an invalid file path.");
  return name;
}

function supportedAttributes(attr) {
  return attr === undefined || (Buffer.isBuffer(attr) && !attr.includes(0x6c));
}

function parseTorrent(infoBytes, payloadBytes) {
  const { info } = readMetainfo(Buffer.concat([Buffer.from("d4:info"), infoBytes, Buffer.from("e")]));
  const pieceLength = info["piece length"];
  requireValid(!Object.hasOwn(info, "meta version") && (info.private === undefined || info.private === 0)
    && Number.isInteger(pieceLength) && pieceLength >= 1 && pieceLength <= 0xffffffff
    && Buffer.isBuffer(info.pieces) && info.pieces.length === Math.ceil(payloadBytes / pieceLength) * 20,
  "Invalid or unsupported archived torrent metadata.");
  const rootName = fileName(info["name.utf-8"] ?? info.name);
  const singleFile = !Object.hasOwn(info, "files");
  const entries = singleFile ? [info] : info.files;
  requireValid(Array.isArray(entries) && entries.length > 0 && (singleFile || !Object.hasOwn(info, "length")),
    "The archived torrent has an invalid file list.");
  let offset = 0;
  const seen = new Set();
  const files = entries.map((entry) => {
    const path = entry?.["path.utf-8"] ?? entry?.path;
    requireValid(Number.isSafeInteger(entry?.length) && entry.length >= 0 && supportedAttributes(entry.attr)
      && (singleFile || (Array.isArray(path) && path.length > 0)) && entry.length <= payloadBytes - offset,
    "The archived torrent contains an invalid file entry.");
    const name = singleFile ? rootName : path.map(fileName).join("/");
    requireValid(!seen.has(name), "The archived torrent contains a duplicate file path.");
    seen.add(name);
    const file = { name, bytes: entry.length, offset };
    offset += file.bytes;
    return file;
  });
  requireValid(offset === payloadBytes, "The archived torrent file sizes do not match the payload.");
  return { files, singleFile, pieceLength, pieceHashes: info.pieces };
}

export async function loadChainArchive(signature, signal) {
  requireValid(validSignature(signature), "Enter a valid IQ inscription signature.");
  const reader = await openReader(signal);
  const archive = parseManifest(await reader.read(signature), reader.isSignature);
  if (!archive.torrent) {
    return { ...archive, signature, pieces: archive.blocks.length,
      info_hash: directInfoHash(archive.name, archive.bytes, archive.blocks),
      files: [{ name: archive.name, bytes: archive.bytes, offset: 0 }], singleFile: true };
  }
  const decoder = openDecoder(signal);
  try {
    const info = new Uint8Array(archive.torrent.info_bytes);
    const first = Math.floor(archive.bytes / BLOCK_SIZE);
    let offset = 0;
    for (let index = first; index < archive.blocks.length; index++) {
      const block = await readBlock(reader, decoder, archive, index);
      const start = index === first ? archive.bytes % BLOCK_SIZE : 0;
      info.set(block.subarray(start), offset);
      offset += block.length - start;
    }
    const infoHash = bytesToHex(sha1(info));
    requireValid(offset === info.length && infoHash === archive.torrent.info_hash,
      "The original torrent infohash failed verification.");
    const layout = parseTorrent(info, archive.bytes);
    return { ...archive, ...layout, signature, pieces: archive.blocks.length, info_hash: infoHash };
  } finally {
    decoder.close();
  }
}

export async function downloadChainFile(archive, file, { signal, onProgress }) {
  requireValid(archive.files.includes(file), "Select a file from the open archive.");
  const reader = await openReader(signal);
  const decoder = openDecoder(signal);
  const digest = sha256.create();
  const parts = [];
  const total = Math.ceil(archive.bytes / BLOCK_SIZE);
  const end = file.offset + file.bytes;
  let torrentPiece = 0;
  let torrentDigest = sha1.create();
  let torrentRemaining = Math.min(archive.pieceLength, archive.bytes);
  try {
    onProgress?.({ done: 0, total });
    for (let index = 0; index < total; index++) {
      const offset = index * BLOCK_SIZE;
      const block = await readBlock(reader, decoder, archive, index);
      const payload = block.subarray(0, archive.bytes - offset);
      digest.update(payload);
      if (archive.pieceHashes) {
        for (let cursor = 0; cursor < payload.length;) {
          const count = Math.min(payload.length - cursor, torrentRemaining);
          torrentDigest.update(payload.subarray(cursor, cursor + count));
          cursor += count;
          torrentRemaining -= count;
          if (torrentRemaining === 0) {
            const expected = archive.pieceHashes.subarray(torrentPiece * 20, (torrentPiece + 1) * 20);
            requireValid(Buffer.from(torrentDigest.digest()).equals(expected),
              `Original torrent piece ${torrentPiece + 1} failed verification.`);
            torrentPiece++;
            torrentDigest = sha1.create();
            torrentRemaining = Math.min(archive.pieceLength, archive.bytes - offset - cursor);
          }
        }
      }
      const start = Math.max(file.offset - offset, 0);
      const stop = Math.min(end - offset, payload.length);
      if (start < stop) parts.push(payload.subarray(start, stop));
      onProgress?.({ done: index + 1, total });
    }
    signal.throwIfAborted();
    requireValid(bytesToHex(digest.digest()) === archive.sha256, "The full archive payload hash failed verification.");
    const blob = new Blob(parts, { type: archive.singleFile ? archive.mime : "application/octet-stream" });
    requireValid(blob.size === file.bytes, "The reconstructed file has an unexpected length.");
    return blob;
  } finally {
    decoder.close();
  }
}
