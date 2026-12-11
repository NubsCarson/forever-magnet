import assert from "node:assert/strict";
import { test } from "node:test";
import { sha1 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import type { ChainArchive, CodeInReader } from "../app/chain-archive.ts";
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

async function makeV7Archive(name: string, payloadBytes: Uint8Array<ArrayBuffer>): Promise<ChainArchive> {
  const blob = new Blob([payloadBytes], { type: "application/octet-stream" });
  const prepared = await publisher.prepareV7MetadataFromBlob(blob, {
    name,
    sourceSig: SOURCE_SIG,
    signal: new AbortController().signal,
  });
  return chainArchive.readArchiveManifest(
    mockReader,
    MANIFEST_SIG,
    prepared.manifestBytes,
    new AbortController().signal,
  );
}

test("torrentFileUrl builds gateway /torrent/<manifestSig>.torrent URL", () => {
  assert.equal(
    webSeed.torrentFileUrl("https://gateway.solanainternet.com", MANIFEST_SIG),
    `https://gateway.solanainternet.com/torrent/${MANIFEST_SIG}.torrent`,
  );
});

test("trackerAnnounceUrl builds gateway /announce/<manifest> URL", () => {
  assert.equal(
    webSeed.trackerAnnounceUrl("https://gateway.solanainternet.com", MANIFEST_SIG),
    `https://gateway.solanainternet.com/announce/${MANIFEST_SIG}`,
  );
});

test("webSeedMagnet includes tr= and xs= for v7 archives and respects custom torrentUrl", () => {
  const hash = "a".repeat(40);
  const gw = "https://gateway.solanainternet.com";

  const v7Magnet = webSeed.webSeedMagnet(hash, "TempleOS.ISO", gw, MANIFEST_SIG, undefined, SOURCE_SIG);
  const v7Params = new URLSearchParams(v7Magnet.slice(v7Magnet.indexOf("?") + 1));
  assert.equal(v7Params.get("ws"), `${gw}/media/${SOURCE_SIG}`);
  assert.equal(v7Params.get("tr"), `${gw}/announce/${MANIFEST_SIG}`);
  assert.equal(v7Params.get("xs"), `${gw}/torrent/${MANIFEST_SIG}.torrent`);

  const customXs = `${gw}/site/custom/file.torrent`;
  const customMagnet = webSeed.webSeedMagnet(hash, "TempleOS.ISO", gw, MANIFEST_SIG, customXs, SOURCE_SIG);
  const customParams = new URLSearchParams(customMagnet.slice(customMagnet.indexOf("?") + 1));
  assert.equal(customParams.get("tr"), `${gw}/announce/${MANIFEST_SIG}`);
  assert.equal(customParams.get("xs"), customXs);

  const legacyMagnet = webSeed.webSeedMagnet(hash, "legacy.bin", gw, MANIFEST_SIG);
  const legacyParams = new URLSearchParams(legacyMagnet.slice(legacyMagnet.indexOf("?") + 1));
  assert.equal(legacyParams.get("ws"), `${gw}/site/${MANIFEST_SIG}/payload.bin`);
  assert.equal(legacyParams.get("tr"), null);
  assert.equal(legacyParams.get("xs"), null);
});

test("buildSingleSessionTorrent emits valid .torrent instantly with zero network calls", async () => {
  const payloadBytes = new TextEncoder().encode("Instant v7 .torrent generation test payload");
  const archive = await makeV7Archive("TempleOS.ISO", payloadBytes);

  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    globalThis.fetch = (async () => {
      throw new Error("fetch must not be called for instant v7 .torrent export");
    }) as typeof fetch;

    const torrentBytes = webSeed.buildSingleSessionTorrent(archive);
    const parsed = metainfo.readMetainfo(Buffer.from(torrentBytes));
    assert.equal(bytesToHex(sha1(parsed.infoBytes)), archive.info_hash);

    const torrentStr = Buffer.from(torrentBytes).toString("latin1");
    assert.ok(torrentStr.includes(`https://gateway.solanainternet.com/media/${SOURCE_SIG}`));
    assert.ok(torrentStr.includes(`https://gateway.iqlabs.dev/media/${SOURCE_SIG}`));

    // exportWebSeed with verify: false also uses zero-fetch fast path.
    const fastBytes = await webSeed.exportWebSeed(
      {
        archive,
        wallet: null,
        receipt: null,
        onReceipt: () => {},
        verify: false,
      },
      new AbortController().signal,
    );
    assert.deepEqual(Buffer.from(fastBytes), Buffer.from(torrentBytes));
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("singleSessionWebSeedUrls and buildSingleSessionTorrent omit fallback gateways for >100 MiB archives", async () => {
  const payloadBytes = new TextEncoder().encode("Simulated 503 MiB model manifest test");
  const baseArchive = await makeV7Archive("Huihui-Qwen3.5-0.8B.gguf", payloadBytes);
  const largeBytes = 503 * 1024 * 1024;
  const largeArchive: ChainArchive = {
    ...baseArchive,
    bytes: largeBytes,
  };

  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    const smallUrls = webSeed.singleSessionWebSeedUrls(
      "https://gateway.solanainternet.com",
      SOURCE_SIG,
      16 * 1024 * 1024,
    );
    assert.deepEqual(smallUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
      `https://gateway.iqlabs.dev/media/${SOURCE_SIG}`,
    ]);

    const largeUrls = webSeed.singleSessionWebSeedUrls(
      "https://gateway.solanainternet.com",
      SOURCE_SIG,
      largeBytes,
    );
    assert.deepEqual(largeUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
    ]);

    const torrentBytes = webSeed.buildSingleSessionTorrent(largeArchive);
    const parsed = metainfo.readMetainfo(Buffer.from(torrentBytes));
    assert.equal(bytesToHex(sha1(parsed.infoBytes)), largeArchive.info_hash);

    const torrentStr = Buffer.from(torrentBytes).toString("latin1");
    assert.ok(torrentStr.includes(`https://gateway.solanainternet.com/media/${SOURCE_SIG}`));
    assert.ok(!torrentStr.includes("gateway.iqlabs.dev"), "must omit fallback gateway for >100 MiB archives");
  } finally {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("buildSingleSessionTorrent fails closed when infoBytes is missing or tampered", async () => {
  const payloadBytes = new TextEncoder().encode("Tamper check payload");
  const archive = await makeV7Archive("check.bin", payloadBytes);

  assert.throws(
    () => webSeed.buildSingleSessionTorrent({ ...archive, infoBytes: undefined } as unknown as ChainArchive),
    /BitTorrent v1 piece hashes/,
  );
  assert.throws(
    () => webSeed.buildSingleSessionTorrent({ ...archive, info_hash: "0".repeat(40) }),
    /BitTorrent v1 piece hashes/,
  );
});
