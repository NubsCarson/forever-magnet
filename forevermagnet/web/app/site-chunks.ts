import { isRecord, isUnknownArray } from "./validation.ts";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";

export const SITE_CHUNK_FANOUT = 128;

export function siteBlob(filename: string) {
  return { filename: "iqgit-blob:" + filename, filetype: "application/octet-stream" };
}

export interface SiteChunkReference { id: string; sha256: string }

export interface SiteChunkedFile {
  version: 1;
  bytes: number;
  chunkBytes: number;
  index: SiteChunkReference;
}

type SignatureCheck = (value: unknown) => value is string;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const utf8Encoder = new TextEncoder();
const maxReferenceBytes = JSON.stringify({ id: "1".repeat(88), sha256: "0".repeat(64) }).length + 1;

export function siteChunkIndexSizes(count: number) {
  const sizes = [];
  do {
    for (let offset = 0; offset < count; offset += SITE_CHUNK_FANOUT) {
      sizes.push(1 + Math.min(count - offset, SITE_CHUNK_FANOUT) * maxReferenceBytes);
    }
    count = Math.ceil(count / SITE_CHUNK_FANOUT);
  } while (count > 1);
  return sizes;
}

export async function writeSiteChunkIndex(references: SiteChunkReference[], write: (bytes: Uint8Array<ArrayBuffer>) => Promise<string>) {
  if (!references.length) throw new Error("A site chunk index requires at least one chunk.");
  let nodes = references;
  do {
    const parents: SiteChunkReference[] = [];
    for (let offset = 0; offset < nodes.length; offset += SITE_CHUNK_FANOUT) {
      const bytes = utf8Encoder.encode(JSON.stringify(nodes.slice(offset, offset + SITE_CHUNK_FANOUT)));
      const id = await write(bytes);
      parents.push({ id, sha256: bytesToHex(sha256(bytes)) });
    }
    nodes = parents;
  } while (nodes.length > 1);
  return nodes[0]!;
}

export function parseSiteChunkReference(value: unknown, isSignature: SignatureCheck): SiteChunkReference {
  if (!isRecord(value) || !isSignature(value.id) || typeof value.sha256 !== "string"
      || !/^[a-f0-9]{64}$/.test(value.sha256)) {
    throw new Error("Invalid site chunk reference.");
  }
  return { id: value.id, sha256: value.sha256 };
}

/** Walk the index in file order, keeping one page per tree level in memory. */
export async function* readSiteChunks(file: SiteChunkedFile,
  readVerified: (reference: SiteChunkReference) => Promise<Uint8Array<ArrayBuffer>>, isSignature: SignatureCheck) {
  const chunkCount = Math.ceil(file.bytes / file.chunkBytes);
  let rootSpan = 1;
  while (Math.ceil(chunkCount / rootSpan) > SITE_CHUNK_FANOUT) rootSpan *= SITE_CHUNK_FANOUT;
  let remainingBytes = file.bytes;

  async function* walk(node: SiteChunkReference, count: number, span: number): AsyncGenerator<Uint8Array<ArrayBuffer>> {
    const children: unknown = JSON.parse(utf8.decode(await readVerified(node)));
    if (!isUnknownArray(children) || children.length !== Math.ceil(count / span)) {
      throw new Error("Invalid site chunk index.");
    }
    const references = children.map((reference) => parseSiteChunkReference(reference, isSignature));
    for (const [position, reference] of references.entries()) {
      if (span > 1) {
        yield* walk(reference, Math.min(span, count - position * span), span / SITE_CHUNK_FANOUT);
      } else {
        const bytes = await readVerified(reference);
        if (bytes.byteLength !== Math.min(remainingBytes, file.chunkBytes)) {
          throw new Error("Invalid site chunk length.");
        }
        remainingBytes -= bytes.byteLength;
        yield bytes;
      }
    }
  }

  yield* walk(file.index, chunkCount, rootSpan);
}
