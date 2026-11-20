import { Buffer } from "buffer";
import { sha1 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";

const MAX_METAINFO_BYTES = 4 * 1024 * 1024;
export const BLOCK_SIZE = 256 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export function safeName(value) {
  return Array.from(value).slice(0, 120)
    .map((character) => /[\p{Alphabetic}\p{Number} ._-]/u.test(character) ? character : "_")
    .join("").replace(/^[ .]+|[ .]+$/g, "") || "file";
}

export function directInfo(name, bytes, blocks) {
  const pieceHashes = Buffer.concat(blocks.map((block) => Buffer.from(block.sha1, "hex")));
  return Buffer.concat([
    Buffer.from(`d6:lengthi${bytes}e4:name${Buffer.byteLength(name)}:${name}12:piece lengthi${BLOCK_SIZE}e6:pieces${pieceHashes.length}:`),
    pieceHashes,
    Buffer.from("e"),
  ]);
}

export function directInfoHash(name, bytes, blocks) {
  return bytesToHex(sha1(directInfo(name, bytes, blocks)));
}

export function torrentWithWebSeed(infoBytes, webSeedUrl) {
  const url = Buffer.from(webSeedUrl);
  return Buffer.concat([Buffer.from("d4:info"), infoBytes,
    Buffer.from(`8:url-listl${url.length}:`), url, Buffer.from("ee")]);
}

// Keep the actual bencoded info dictionary. Re-encoding it would change some infohashes.
export function readMetainfo(bytes) {
  let cursor = 0;
  let infoBytes;

  function require(condition) {
    if (!condition) throw new Error("The .torrent contains invalid bencoded metadata.");
  }

  function string() {
    const colon = bytes.indexOf(0x3a, cursor);
    require(colon >= cursor && colon - cursor <= 16);
    const digits = bytes.toString("latin1", cursor, colon);
    require(/^(?:0|[1-9][0-9]*)$/.test(digits));
    const start = colon + 1;
    const end = start + Number(digits);
    require(end <= bytes.length);
    cursor = end;
    return bytes.subarray(start, end);
  }

  function value(depth) {
    require(depth <= 64 && cursor < bytes.length);
    switch (bytes[cursor]) {
      case 0x69: {
        const end = bytes.indexOf(0x65, ++cursor);
        require(end >= cursor && end - cursor <= 17);
        const digits = bytes.toString("latin1", cursor, end);
        const parsed = Number(digits);
        require(/^(?:0|-?[1-9][0-9]*)$/.test(digits) && Number.isSafeInteger(parsed));
        cursor = end + 1;
        return parsed;
      }
      case 0x6c: {
        cursor++;
        const list = [];
        while (bytes[cursor] !== 0x65) list.push(value(depth + 1));
        cursor++;
        return list;
      }
      case 0x64: {
        cursor++;
        const dictionary = Object.create(null);
        let previous;
        while (bytes[cursor] !== 0x65) {
          const key = string();
          require(!previous || previous.compare(key) < 0);
          previous = key;
          const name = key.toString("latin1");
          const start = cursor;
          dictionary[name] = value(depth + 1);
          if (depth === 0 && name === "info") infoBytes = bytes.subarray(start, cursor);
        }
        cursor++;
        return dictionary;
      }
      default: return string();
    }
  }

  const root = value(0);
  require(cursor === bytes.length && infoBytes?.[0] === 0x64);
  return { info: root.info, infoBytes };
}

function pathComponent(value) {
  if (!Buffer.isBuffer(value)) throw new Error("The torrent is missing a file name.");
  let name;
  try { name = utf8.decode(value); }
  catch { throw new Error("The torrent has a file name that is not valid UTF-8."); }
  if (!name || /[\\/:\x00-\x1f\x7f]/.test(name) || name === "." || name === "..") {
    throw new Error("The torrent has an invalid file name.");
  }
  return name;
}

export function torrentLayout(info, payloadBytes) {
  if (Object.hasOwn(info, "meta version") || (info.private !== undefined && info.private !== 0)) {
    throw new Error("Only public BitTorrent v1 metadata is supported.");
  }
  const pieceLength = info["piece length"];
  if (!Number.isInteger(pieceLength) || pieceLength < 1 || pieceLength > 0xffffffff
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
    const path = entry?.["path.utf-8"] ?? entry?.path;
    const attr = entry?.attr;
    if (!Number.isSafeInteger(entry?.length) || entry.length < 0 || entry.length > payloadBytes - offset
      || (attr !== undefined && (!Buffer.isBuffer(attr) || attr.includes(0x6c)))
      || (!singleFile && (!Array.isArray(path) || !path.length))) {
      throw new Error("The torrent has an invalid file entry or unsupported attributes.");
    }
    const name = singleFile ? rootName : path.map(pathComponent).join("/");
    if (seen.has(name)) throw new Error("The torrent has a duplicate file path.");
    seen.add(name);
    const file = { name, bytes: entry.length, offset };
    offset += file.bytes;
    return file;
  });
  if (offset !== payloadBytes) throw new Error("The torrent’s file sizes do not match the payload.");
  return { files, singleFile, pieceLength, pieceHashes: info.pieces, rootName };
}

async function readMetainfoFile(metadata, signal) {
  if (!metadata.size || metadata.size > MAX_METAINFO_BYTES) {
    throw new Error("Choose a nonempty .torrent up to 4 MiB.");
  }
  const { info, infoBytes } = readMetainfo(Buffer.from(await metadata.arrayBuffer()));
  signal.throwIfAborted();
  return { info, infoBytes, infoHash: bytesToHex(sha1(infoBytes)) };
}

export async function torrentFileInfoHash(metadata, signal) {
  const { info, infoHash } = await readMetainfoFile(metadata, signal);
  if (!Buffer.isBuffer(info.pieces) || !info.pieces.length || info.pieces.length % 20 !== 0) {
    throw new Error("Choose a .torrent with BitTorrent v1 piece hashes.");
  }
  return infoHash;
}

export async function matchTorrent(metadata, file, signal) {
  const { info, infoBytes, infoHash } = await readMetainfoFile(metadata, signal);
  const { rootName, pieceLength, pieceHashes } = torrentLayout(info, file.size);
  const count = pieceHashes.length / 20;
  for (let index = 0; index < count; index++) {
    const start = index * pieceLength;
    const end = Math.min(start + pieceLength, file.size);
    const hash = sha1.create();
    for (let offset = start; offset < end; offset += BLOCK_SIZE) {
      signal.throwIfAborted();
      hash.update(new Uint8Array(await file.slice(offset, Math.min(offset + BLOCK_SIZE, end)).arrayBuffer()));
    }
    if (!Buffer.from(hash.digest()).equals(pieceHashes.subarray(index * 20, (index + 1) * 20))) {
      throw new Error(`The selected file does not match torrent piece ${index + 1}.`);
    }
  }
  signal.throwIfAborted();
  return { infoBytes, name: rootName, torrent: { info_bytes: infoBytes.length, info_hash: infoHash } };
}
