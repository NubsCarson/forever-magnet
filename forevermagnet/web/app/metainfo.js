import { Buffer } from "buffer";
import { sha1 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";

const MAX_METAINFO_BYTES = 4 * 1024 * 1024;
const READ_SIZE = 256 * 1024;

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

export async function matchTorrent(metadata, file, signal) {
  if (!metadata.size || metadata.size > MAX_METAINFO_BYTES) {
    throw new Error("Choose a nonempty .torrent up to 4 MiB.");
  }
  const { info, infoBytes } = readMetainfo(Buffer.from(await metadata.arrayBuffer()));
  if (Object.hasOwn(info, "meta version") || (Object.hasOwn(info, "private") && info.private !== 0)) {
    throw new Error("Only public BitTorrent v1 metadata is supported.");
  }
  if (Object.hasOwn(info, "files")) throw new Error("Choose a single-file .torrent.");
  if (info.length !== file.size) throw new Error("The selected file does not match the torrent’s length.");
  const size = info["piece length"];
  const count = Math.ceil(file.size / size);
  const attr = info.attr;
  if (!Number.isSafeInteger(size) || size < 1 || size > 0xffffffff || !Buffer.isBuffer(info.pieces)
    || info.pieces.length !== count * 20 || (attr && (!Buffer.isBuffer(attr) || attr.includes(0x6c)))) {
    throw new Error("The torrent has invalid piece hashes or unsupported attributes.");
  }
  const originalName = info["name.utf-8"] ?? info.name;
  if (!Buffer.isBuffer(originalName)) throw new Error("The torrent is missing a file name.");
  const name = new TextDecoder("utf-8", { fatal: true }).decode(originalName);
  if (!name || /[\\/:\u0000]/.test(name) || name === "." || name === "..") {
    throw new Error("The torrent has an invalid file name.");
  }
  for (let index = 0; index < count; index++) {
    const start = index * size;
    const end = Math.min(start + size, file.size);
    const hash = sha1.create();
    for (let offset = start; offset < end; offset += READ_SIZE) {
      signal.throwIfAborted();
      hash.update(new Uint8Array(await file.slice(offset, Math.min(offset + READ_SIZE, end)).arrayBuffer()));
    }
    if (!Buffer.from(hash.digest()).equals(info.pieces.subarray(index * 20, (index + 1) * 20))) {
      throw new Error(`The selected file does not match torrent piece ${index + 1}.`);
    }
  }
  return { infoBytes, name, torrent: { info_bytes: infoBytes.length, info_hash: bytesToHex(sha1(infoBytes)) } };
}
