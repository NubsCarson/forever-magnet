import assert from "node:assert/strict";
import { test } from "node:test";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import type { CodeInReader } from "../app/chain-archive.ts";
import { MAINNET_GENESIS } from "../app/mainnet-rpc.ts";

process.env.VITE_FM_GENESIS_HASH = MAINNET_GENESIS;
delete process.env.VITE_FM_GATEWAY_URL;

const gateway = await import("../app/gateway.ts");
const chainArchive = await import("../app/chain-archive.ts");
const metainfo = await import("../app/metainfo.ts");
const publisher = await import("../app/publisher.ts");
const webSeed = await import("../app/web-seed.ts");

const SOURCE_SIG = "4".repeat(88);
const MANIFEST_SIG = "5".repeat(88);

const mockReader = {
  isSignature: (value: unknown): value is string => gateway.validSignature(value),
  historyConnection: async () => null,
  signaturePage: async () => [],
  read: async () => null,
} as unknown as CodeInReader;

test("v7 manifest encode/decode preserves metadata, piece hashes, and BEP-19 infohash", async () => {
  const payloadBytes = new TextEncoder().encode("TempleOS.ISO test payload bytes for v7 single-session verification");
  const blob = new Blob([payloadBytes], { type: "application/x-iso9660-image" });
  const prepared = await publisher.prepareV7MetadataFromBlob(blob, {
    name: "TempleOS.ISO",
    mime: "application/x-iso9660-image",
    sourceSig: SOURCE_SIG,
    category: "other",
    summary: "TempleOS official ISO single-session reference",
    encoding: "raw",
    signal: new AbortController().signal,
  });

  assert.equal(prepared.input.sha256, bytesToHex(sha256(payloadBytes)));
  assert.equal(prepared.input.sourceSig, SOURCE_SIG);
  assert.ok(prepared.manifestBytes.byteLength < 600, "v7 manifest should fit in a single inline Code-In tx");
  assert.equal(
    publisher.encodeSingleSessionDataUrl(payloadBytes, "TempleOS ISO.iso", "application/x-iso9660-image"),
    `data:application/octet-stream;name=TempleOS%20ISO.iso;base64,${Buffer.from(payloadBytes).toString("base64")}`,
  );
  assert.equal(
    publisher.encodeSingleSessionDataUrl(payloadBytes, "clip.mp4", "video/mp4"),
    `data:video/mp4;name=clip.mp4;base64,${Buffer.from(payloadBytes).toString("base64")}`,
  );

  const listing = chainArchive.readArchiveListing(mockReader, MANIFEST_SIG, prepared.manifestBytes);
  assert.equal(listing.name, "TempleOS.ISO");
  assert.equal(listing.bytes, payloadBytes.byteLength);
  assert.equal(listing.sourceSig, SOURCE_SIG);
  assert.equal(listing.category, "other");
  assert.equal(listing.summary, "TempleOS official ISO single-session reference");
  assert.equal(listing.infoHash, prepared.infoHash);
  assert.equal(listing.hasSeed, true);

  const archive = await chainArchive.readArchiveManifest(
    mockReader,
    MANIFEST_SIG,
    prepared.manifestBytes,
    new AbortController().signal,
  );
  assert.equal(archive.singleFile, true);
  assert.equal(archive.singleSession?.sourceSig, SOURCE_SIG);
  assert.equal(archive.info_hash, prepared.infoHash);
  assert.ok(archive.infoBytes);
  assert.equal(bytesToHex(sha1(archive.infoBytes)), archive.info_hash);

  // Tampered infohash in manifest must fail closed.
  const decoded = JSON.parse(new TextDecoder().decode(prepared.manifestBytes)) as Record<string, unknown>;
  (decoded.torrent as Record<string, unknown>).info_hash = "f".repeat(40);
  const tampered = new TextEncoder().encode(JSON.stringify(decoded));
  assert.throws(
    () => chainArchive.readArchiveListing(mockReader, MANIFEST_SIG, tampered),
    /infohash failed verification/,
  );
});

test("v7 walletless download verifies SHA-256, fails closed on mismatch, and falls back to secondary gateway", async () => {
  const payloadBytes = new TextEncoder().encode("Verified v7 media stream bytes");
  const blob = new Blob([payloadBytes], { type: "application/octet-stream" });
  const prepared = await publisher.prepareV7MetadataFromBlob(blob, {
    name: "model.gguf",
    sourceSig: SOURCE_SIG,
    signal: new AbortController().signal,
  });
  const archive = await chainArchive.readArchiveManifest(
    mockReader,
    MANIFEST_SIG,
    prepared.manifestBytes,
    new AbortController().signal,
  );

  const originalFetch = globalThis.fetch;
  const requestedUrls: string[] = [];
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);

    // 1. Primary fails with corrupted bytes -> fallback gateway succeeds and verifies SHA-256.
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.startsWith("https://gateway.solanainternet.com/media/")) {
        const corrupt = new Uint8Array(payloadBytes);
        corrupt[0] = (corrupt[0] ?? 0) ^ 0xff;
        return new Response(corrupt, { status: 200 });
      }
      return new Response(payloadBytes, { status: 200 });
    }) as typeof fetch;

    const downloaded = await chainArchive.downloadChainFile(archive, archive.files[0]!, {
      signal: new AbortController().signal,
    });
    assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), payloadBytes);
    assert.deepEqual(requestedUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
      `https://gateway.iqlabs.dev/media/${SOURCE_SIG}`,
    ]);

    // 2. Both gateways return corrupted bytes -> strictly fails closed!
    globalThis.fetch = (async () => {
      const corrupt = new Uint8Array(payloadBytes);
      corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 0x01;
      return new Response(corrupt, { status: 200 });
    }) as typeof fetch;

    await assert.rejects(
      () => chainArchive.downloadChainFile(archive, archive.files[0]!, { signal: new AbortController().signal }),
      /failed verification|SHA-256/i,
    );
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("v7 BEP-19 .torrent web seed sets url-list to primary and fallback /media/<sourceSig>", async () => {
  const payloadBytes = new TextEncoder().encode("BEP-19 v7 single-session torrent payload");
  const blob = new Blob([payloadBytes], { type: "application/octet-stream" });
  const prepared = await publisher.prepareV7MetadataFromBlob(blob, {
    name: "TempleOS.ISO",
    sourceSig: SOURCE_SIG,
    signal: new AbortController().signal,
  });
  const archive = await chainArchive.readArchiveManifest(
    mockReader,
    MANIFEST_SIG,
    prepared.manifestBytes,
    new AbortController().signal,
  );

  const magnet = webSeed.webSeedMagnet(
    archive.info_hash,
    archive.name,
    "https://gateway.solanainternet.com",
    MANIFEST_SIG,
    undefined,
    SOURCE_SIG,
  );
  assert.ok(magnet.includes(encodeURIComponent(`https://gateway.solanainternet.com/media/${SOURCE_SIG}`)));

  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      const range = headers.get("Range");
      if (range) {
        return new Response(payloadBytes, { status: 206 });
      }
      return new Response(payloadBytes, { status: 200 });
    }) as typeof fetch;

    const torrentBytes = await webSeed.exportWebSeed(
      {
        archive,
        wallet: null,
        receipt: null,
        onReceipt: () => {},
      },
      new AbortController().signal,
    );
    const torrentStr = Buffer.from(torrentBytes).toString("latin1");
    assert.ok(torrentStr.includes(`https://gateway.solanainternet.com/media/${SOURCE_SIG}`));
    assert.ok(torrentStr.includes(`https://gateway.iqlabs.dev/media/${SOURCE_SIG}`));
    const parsed = metainfo.readMetainfo(Buffer.from(torrentBytes));
    assert.equal(bytesToHex(sha1(parsed.infoBytes)), archive.info_hash);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});
