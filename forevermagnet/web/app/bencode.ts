import { Buffer } from "buffer";
import { isRecord } from "./validation.ts";

export type Bencode = Buffer<ArrayBuffer> | number | Bencode[] | BencodeDictionary;
export interface BencodeDictionary { [key: string]: Bencode }

export function isBencodeDictionary(value: Bencode | undefined): value is BencodeDictionary {
  return isRecord(value) && !Buffer.isBuffer(value);
}

// Keep the actual bencoded info dictionary. Re-encoding it would change some infohashes.
export function readMetainfo(bytes: Buffer<ArrayBuffer>) {
  let cursor = 0;
  let infoBytes: Buffer<ArrayBuffer> | undefined;

  function require(condition: unknown): asserts condition {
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

  function value(depth: number): Bencode {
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
        const list: Bencode[] = [];
        while (bytes[cursor] !== 0x65) list.push(value(depth + 1));
        cursor++;
        return list;
      }
      case 0x64: {
        cursor++;
        const dictionary: BencodeDictionary = Object.create(null);
        let previous: Buffer<ArrayBuffer> | undefined;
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
  require(cursor === bytes.length && infoBytes?.[0] === 0x64 && isBencodeDictionary(root) && isBencodeDictionary(root.info));
  return { info: root.info, infoBytes, metadata: root };
}
