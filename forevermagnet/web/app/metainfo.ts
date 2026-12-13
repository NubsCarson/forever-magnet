import { isBencodeDictionary, readMetainfo } from "./bencode.ts";
import type { Bencode, BencodeDictionary } from "./bencode.ts";
import { Buffer } from "buffer";
import { sha1 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";

export { readMetainfo } from "./bencode.ts";

interface PieceHash { sha1: string }

export const MAX_METAINFO_BYTES = 4 * 1024 * 1024;
export const BLOCK_SIZE = 256 * 1024;
export const WEB_SEED_PAYLOAD = "payload.bin";
const utf8 = new TextDecoder("utf-8", { fatal: true });

export function safeName(value: string) {
  return Array.from(value).slice(0, 120)
    .map((character) => /[\p{Alphabetic}\p{Number} ._-]/u.test(character) ? character : "_")
    .join("").replace(/^[ .]+|[ .]+$/g, "") || "file";
}

export function directInfo(name: string, bytes: number, blocks: readonly PieceHash[], pieceLength = BLOCK_SIZE) {
  const pieceHashes = Buffer.concat(blocks.map((block) => Buffer.from(block.sha1, "hex")));
  return Buffer.concat([
    Buffer.from(`d6:lengthi${bytes}e4:name${Buffer.byteLength(name)}:${name}12:piece lengthi${pieceLength}e6:pieces${pieceHashes.length}:`),
    pieceHashes,
    Buffer.from("e"),
  ]);
}

export function directInfoHash(name: string, bytes: number, blocks: readonly PieceHash[]) {
  return bytesToHex(sha1(directInfo(name, bytes, blocks)));
}

export function chooseCompactPieceLength(bytes: number, maxPieces = 16) {
  let pieceLength = BLOCK_SIZE;
  const maxPieceLength = 64 * 1024 * 1024;
  while (pieceLength < maxPieceLength && Math.ceil(bytes / pieceLength) > maxPieces) {
    pieceLength *= 2;
  }
  return pieceLength;
}

export function torrentWithWebSeed(infoBytes: Uint8Array, webSeedUrls: string | readonly string[]) {
  const list = (typeof webSeedUrls === "string" ? [webSeedUrls] : webSeedUrls).filter(Boolean);
  const encodedUrls = list.map((entry) => {
    const url = Buffer.from(entry);
    return Buffer.concat([Buffer.from(`${url.length}:`), url]);
  });
  return Buffer.concat([Buffer.from("d4:info"), infoBytes,
    Buffer.from("8:url-listl"), ...encodedUrls, Buffer.from("ee")]);
}

function pathComponent(value: Bencode | undefined) {
  if (!Buffer.isBuffer(value)) throw new Error("The torrent is missing a file name.");
  let name;
  try { name = utf8.decode(value); }
  catch { throw new Error("The torrent has a file name that is not valid UTF-8."); }
  if (!name || /[\\/:\x00-\x1f\x7f]/.test(name) || name === "." || name === "..") {
    throw new Error("The torrent has an invalid file name.");
  }
  return name;
}

export function torrentLayout(info: BencodeDictionary, payloadBytes: number) {
  if (Object.hasOwn(info, "meta version") || (info.private !== undefined && info.private !== 0)) {
    throw new Error("Only public BitTorrent v1 metadata is supported.");
  }
  const pieceLength = info["piece length"];
  if (typeof pieceLength !== "number" || !Number.isInteger(pieceLength) || pieceLength < 1 || pieceLength > 0xffffffff
    || !Buffer.isBuffer(info.pieces) || info.pieces.length !== Math.ceil(payloadBytes / pieceLength) * 20) {
    throw new Error("The torrent has invalid piece hashes.");
  }
  const rootName = pathComponent(info["name.utf-8"] ?? info.name);
  const singleFile = !Object.hasOwn(info, "files");
  const entries = singleFile ? [info] : info.files;
  if (!Array.isArray(entries) || !entries.length || (!singleFile && Object.hasOwn(info, "length"))) {
    throw new Error("The torrent has an invalid file list.");
  }
  let offset = 0;
  const seen = new Set();
  const files = entries.map((entry) => {
    if (!isBencodeDictionary(entry)) throw new Error("The torrent has an invalid file entry.");
    const path = entry["path.utf-8"] ?? entry?.path;
    const attr = entry?.attr;
    const length = entry.length;
    if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > payloadBytes - offset
      || (attr !== undefined && (!Buffer.isBuffer(attr) || attr.includes(0x6c)))) {
      throw new Error("The torrent has an invalid file entry or unsupported attributes.");
    }
    let name = rootName;
    if (!singleFile) {
      if (!Array.isArray(path) || !path.length) throw new Error("The torrent has an invalid file path.");
      name = path.map(pathComponent).join("/");
    }
    if (seen.has(name)) throw new Error("The torrent has a duplicate file path.");
    seen.add(name);
    const file = { name, bytes: length, offset };
    offset += file.bytes;
    return file;
  });
  if (offset !== payloadBytes) throw new Error("The torrent’s file sizes do not match the payload.");
  return { files, singleFile, pieceLength, pieceHashes: info.pieces, rootName };
}

export async function readMetainfoFile(metadata: Blob, signal: AbortSignal) {
  if (!metadata.size || metadata.size > MAX_METAINFO_BYTES) {
    throw new Error("Choose a nonempty .torrent up to 4 MiB.");
  }
  const { info, infoBytes } = readMetainfo(Buffer.from(await metadata.arrayBuffer()));
  signal.throwIfAborted();
  return { info, infoBytes, infoHash: bytesToHex(sha1(infoBytes)) };
}

export async function torrentFileInfoHash(metadata: Blob, signal: AbortSignal) {
  const { info, infoHash } = await readMetainfoFile(metadata, signal);
  if (!Buffer.isBuffer(info.pieces) || !info.pieces.length || info.pieces.length % 20 !== 0) {
    throw new Error("Choose a .torrent with BitTorrent v1 piece hashes.");
  }
  return infoHash;
}

export function createPieceVerifier(
  totalBytes: number,
  pieceLength: number,
  expectedHashes: Uint8Array | readonly PieceHash[],
  onMismatch = (piece: number) => `Torrent piece ${piece} failed verification.`,
) {
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 0 || !Number.isSafeInteger(pieceLength) || pieceLength < 1) {
    throw new Error("Invalid torrent piece parameters.");
  }
  let digest = sha1.create();
  let piece = 0;
  let received = 0;
  let remaining = Math.min(pieceLength, totalBytes);

  return {
    update(chunk: Uint8Array) {
      if (received + chunk.length > totalBytes) {
        throw new Error("The payload exceeded its expected byte length.");
      }
      for (let cursor = 0; cursor < chunk.length;) {
        const take = Math.min(chunk.length - cursor, remaining);
        digest.update(chunk.subarray(cursor, cursor + take));
        cursor += take;
        received += take;
        remaining -= take;
        if (remaining === 0) {
          const actual = digest.digest();
          const matches = expectedHashes instanceof Uint8Array
            ? expectedHashes.length >= (piece + 1) * 20
              && Buffer.from(actual).equals(expectedHashes.subarray(piece * 20, (piece + 1) * 20))
            : bytesToHex(actual) === expectedHashes[piece]?.sha1;
          if (!matches) throw new Error(onMismatch(piece + 1));
          piece++;
          digest = sha1.create();
          remaining = Math.min(pieceLength, totalBytes - received);
        }
      }
    },
    finish() {
      if (received !== totalBytes) {
        throw new Error("The payload ended before all torrent pieces were verified.");
      }
    },
  };
}

export async function matchTorrent(metadata: Blob, file: Blob, signal: AbortSignal) {
  const { info, infoBytes, infoHash } = await readMetainfoFile(metadata, signal);
  const { rootName, pieceLength, pieceHashes } = torrentLayout(info, file.size);
  const pieces = createPieceVerifier(file.size, pieceLength, pieceHashes,
    (piece) => `The selected file does not match torrent piece ${piece}.`);
  for (let offset = 0; offset < file.size; offset += BLOCK_SIZE) {
    signal.throwIfAborted();
    pieces.update(new Uint8Array(await file.slice(offset, Math.min(offset + BLOCK_SIZE, file.size)).arrayBuffer()));
  }
  signal.throwIfAborted();
  pieces.finish();
  return { infoBytes, name: rootName, torrent: { info_bytes: infoBytes.length, info_hash: infoHash } };
}
