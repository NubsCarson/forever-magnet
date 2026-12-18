import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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
const webSeedPanel = await import("../app/web-seed-panel.tsx");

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

test('Export verified site torrents and preserve v7 magnet sources (spec/archive/index.md, "Story: Export a torrent with an IQ web seed")', async () => {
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

  const originalFetch = globalThis.fetch;
  const settings = gateway.connectionSettings;
  try {
    gateway.applyConnectionSettings({ ...settings, gateway: gw, fallbacks: [] });
    const signal = new AbortController().signal;
    const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
    const payload = Buffer.alloc(4 * 1024 * 1024 + 37, "torrent source");
    const pieces: Buffer[] = [];
    const pieceLength = 300001;
    for (let start = 0; start < payload.length; start += pieceLength) {
      pieces.push(createHash("sha1").update(payload.subarray(start, start + pieceLength)).digest());
    }
    const info = Buffer.concat([
      Buffer.from(`d6:lengthi${payload.length}e4:name8:file.bin12:piece lengthi${pieceLength}e6:pieces${pieces.length * 20}:`),
      ...pieces, Buffer.from("6:source6:origine"),
    ]);
    const infoHash = createHash("sha1").update(info).digest("hex");
    const infoIndex = Buffer.from(JSON.stringify([{ id: SOURCE_SIG, sha256: sha256(info) }]));
    const index = { id: "3".repeat(88), sha256: sha256(infoIndex) };
    const blob = (value: unknown) => Buffer.from(JSON.stringify(value));
    const header = { name: "file.bin", mime: "application/octet-stream", bytes: payload.length, sha256: sha256(payload) };
    const manifest = blob({
      ...header, version: 6, torrent: { info_bytes: info.length, info_hash: infoHash, index },
      paths: { "payload.bin": { chunked: { version: 1, bytes: payload.length, chunkBytes: metainfo.BLOCK_SIZE,
        index: { id: "2".repeat(88), sha256: "b".repeat(64) } } } },
    });
    globalThis.fetch = async input => {
      const signature = String(input).split("/").pop();
      const data = signature === index.id ? infoIndex : signature === SOURCE_SIG ? info : null;
      return Response.json({ signature, data: data?.toString("base64") });
    };
    const archive = await chainArchive.readArchiveManifest(mockReader, MANIFEST_SIG, manifest, signal);
    const request = { archive, gateway: gw, wallet: null, receipt: { manifest: SOURCE_SIG }, onReceipt: () => assert.fail() };
    const siteUrl = `${gw}/site/${MANIFEST_SIG}/payload.bin`;
    const torrentUrl = `${gw}/torrent/${MANIFEST_SIG}.torrent`;
    const tracker = `${gw}/announce/${MANIFEST_SIG}`;
    const hosted = (announce = "", seed = siteUrl, extra = "") => Buffer.concat([
      Buffer.from(`d${announce ? "8:announce" + announce.length + ":" + announce : ""}${extra}4:info`),
      info, Buffer.from(`8:url-listl${seed.length}:${seed}ee`),
    ]);
    const probe = async (body: Buffer<ArrayBuffer>, status = 200) => {
      globalThis.fetch = async input => {
        assert.equal(input, torrentUrl);
        return new Response(body, { status });
      };
      return webSeed.siteTorrentSource(archive, gw, signal);
    };
    for (const announce of ["", tracker]) {
      const source = await probe(hosted(announce));
      assert.deepEqual(source, { url: torrentUrl, tracker: Boolean(announce) });
      const magnet = new URL(webSeed.webSeedMagnet(archive.info_hash, archive.name, gw, archive.signature, source.url, undefined, source.tracker));
      assert.equal(magnet.searchParams.get("xt"), "urn:btih:" + infoHash);
      assert.equal(magnet.searchParams.get("ws"), siteUrl);
      assert.equal(magnet.searchParams.get("xs"), torrentUrl);
      assert.equal(magnet.searchParams.get("tr"), announce || null);
    }
    const tampered = hosted();
    tampered[tampered.indexOf("origin")] = 0x58;
    assert.equal(await probe(tampered), undefined);
    assert.equal(await probe(hosted(tracker + "/other")), undefined);
    assert.equal(await probe(hosted("", siteUrl + "/other")), undefined);
    assert.equal(await probe(hosted("", siteUrl, "13:announce-listll3:badee")), undefined);
    assert.equal(await probe(hosted(), 206), undefined);
    assert.equal(await probe(Buffer.from("no metadata"), 404), undefined);

    const ranges: string[] = [];
    function serveRanges(fault = "") {
      globalThis.fetch = async (input, init) => {
        assert.equal(input, siteUrl);
        const range = new Headers(init?.headers).get("Range") ?? "";
        ranges.push(range);
        const match = /^bytes=(\d+)-(\d+)$/.exec(range);
        assert.ok(match);
        const start = Number(match[1]);
        const end = Number(match[2]);
        const bytes = Buffer.from(payload.subarray(start, end + 1));
        if (fault === "tail" && bytes.length === 128) bytes[0] = 0;
        const headers = { "Content-Range": `bytes ${start}-${end}/${payload.length + Number(fault === "header")}` };
        return new Response(fault === "short" && end === payload.length - 1 ? bytes.subarray(0, -1) : bytes, { status: fault === "status" ? 200 : 206, headers });
      };
    }
    serveRanges();
    const exported = metainfo.readMetainfo(await webSeed.exportWebSeed(request, signal));
    assert.deepEqual(exported.infoBytes, info);
    assert.deepEqual(exported.metadata["url-list"], [Buffer.from(siteUrl)]);
    assert.deepEqual(ranges, ["bytes=0-4194303", `bytes=4194304-${payload.length - 1}`, `bytes=${payload.length - 128}-${payload.length - 1}`]);
    for (const fault of ["status", "header", "short", "tail"]) {
      serveRanges(fault);
      await assert.rejects(webSeed.exportWebSeed(request, signal), /range|fewer bytes/);
    }
    serveRanges();
    await assert.rejects(webSeed.exportWebSeed({ ...request, archive: { ...archive, sha256: "0".repeat(64) } }, signal), /verified file/);
    payload[0] = 0;
    await assert.rejects(webSeed.exportWebSeed(request, signal), /piece 1/);

    const small = Buffer.from("small browser archive ".repeat(12));
    const digest = sha256(small);
    const smallManifest = blob({ ...header, bytes: small.length, sha256: digest, version: 3,
      pieces: [{ signature: SOURCE_SIG, sha256: digest, sha1: createHash("sha1").update(small).digest("hex") }],
      "payload.bin": { txId: SOURCE_SIG, hash: digest },
    });
    const smallArchive = await chainArchive.readArchiveManifest(mockReader, MANIFEST_SIG, smallManifest, signal);
    const smallRequest = { ...request, archive: smallArchive };
    globalThis.fetch = async (input, init) => {
      assert.equal(input, siteUrl);
      const range = new Headers(init?.headers).get("Range");
      if (!range) return new Response(small);
      assert.equal(range, "bytes=0-127");
      return new Response(small.subarray(0, 128), { status: 206 });
    };
    assert.equal(await webSeed.siteTorrentSource(smallArchive, gw, signal), undefined);
    const smallTorrent = metainfo.readMetainfo(await webSeed.exportWebSeed(smallRequest, signal));
    assert.equal(bytesToHex(sha1(smallTorrent.infoBytes)), smallArchive.info_hash);
    assert.deepEqual(smallTorrent.metadata["url-list"], [Buffer.from(siteUrl)]);
    globalThis.fetch = async () => new Response(small, { status: 206 });
    await assert.rejects(webSeed.exportWebSeed(smallRequest, signal), /site file/);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(settings);
  }
});

test("buildSingleSessionTorrent emits valid .torrent instantly with zero network calls and omits non-binary fallbacks", async () => {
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
    assert.ok(!torrentStr.includes(`https://gateway.iqlabs.dev/media/${SOURCE_SIG}`), "must omit gateway.iqlabs.dev for binary v7 payloads");
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("singleSessionWebSeedUrls filters non-binary fallbacks by MIME type and omits fallbacks for >100 MiB archives", async () => {
  const payloadBytes = new TextEncoder().encode("Simulated 503 MiB model manifest test");
  const baseArchive = await makeV7Archive("Huihui-Qwen3.5-0.8B.gguf", payloadBytes);
  const largeBytes = 503 * 1024 * 1024;
  const largeArchive: ChainArchive = {
    ...baseArchive,
    bytes: largeBytes,
  };

  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    const smallBinaryUrls = webSeed.singleSessionWebSeedUrls(
      "https://gateway.solanainternet.com",
      SOURCE_SIG,
      16 * 1024 * 1024,
      "application/octet-stream",
    );
    assert.deepEqual(smallBinaryUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
    ]);

    const smallMediaUrls = webSeed.singleSessionWebSeedUrls(
      "https://gateway.solanainternet.com",
      SOURCE_SIG,
      16 * 1024 * 1024,
      "video/mp4",
    );
    assert.deepEqual(smallMediaUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
      `https://gateway.iqlabs.dev/media/${SOURCE_SIG}`,
    ]);

    const largeMediaUrls = webSeed.singleSessionWebSeedUrls(
      "https://gateway.solanainternet.com",
      SOURCE_SIG,
      largeBytes,
      "video/mp4",
    );
    assert.deepEqual(largeMediaUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
    ]);

    // Custom binary-capable fallback gateways remain included for <= 100 MiB binary payloads.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      fallbacks: ["https://gateway.iqlabs.dev", "https://backup-gateway.example"],
    });
    const customFallbackBinaryUrls = webSeed.singleSessionWebSeedUrls(
      "https://gateway.solanainternet.com",
      SOURCE_SIG,
      16 * 1024 * 1024,
      "application/octet-stream",
    );
    assert.deepEqual(customFallbackBinaryUrls, [
      `https://gateway.solanainternet.com/media/${SOURCE_SIG}`,
      `https://backup-gateway.example/media/${SOURCE_SIG}`,
    ]);

    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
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

async function makeV6Archive(payload: Buffer<ArrayBuffer>, pieceLength = 300001) {
  const gw = "https://gateway.solanainternet.com";
  const signal = new AbortController().signal;
  const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const pieces: Buffer[] = [];
  for (let start = 0; start < payload.length; start += pieceLength) {
    pieces.push(createHash("sha1").update(payload.subarray(start, start + pieceLength)).digest());
  }
  const info = Buffer.concat([
    Buffer.from(`d6:lengthi${payload.length}e4:name8:file.bin12:piece lengthi${pieceLength}e6:pieces${pieces.length * 20}:`),
    ...pieces,
    Buffer.from("e"),
  ]);
  const infoHash = createHash("sha1").update(info).digest("hex");
  const infoIndex = Buffer.from(JSON.stringify([{ id: SOURCE_SIG, sha256: sha256(info) }]));
  const index = { id: "3".repeat(88), sha256: sha256(infoIndex) };
  const manifest = Buffer.from(JSON.stringify({
    name: "file.bin",
    mime: "application/octet-stream",
    bytes: payload.length,
    sha256: sha256(payload),
    version: 6,
    torrent: { info_bytes: info.length, info_hash: infoHash, index },
    paths: {
      "payload.bin": {
        chunked: {
          version: 1,
          bytes: payload.length,
          chunkBytes: metainfo.BLOCK_SIZE,
          index: { id: "2".repeat(88), sha256: "b".repeat(64) },
        },
      },
    },
  }));
  const originalFetch = globalThis.fetch;
  const settings = gateway.connectionSettings;
  try {
    gateway.applyConnectionSettings({ ...settings, gateway: gw, fallbacks: [] });
    globalThis.fetch = async (input) => {
      const signature = String(input).split("/").pop();
      const data = signature === index.id ? infoIndex : signature === SOURCE_SIG ? info : null;
      return Response.json({ signature, data: data?.toString("base64") });
    };
    const archive = await chainArchive.readArchiveManifest(mockReader, MANIFEST_SIG, manifest, signal);
    return { archive, info, infoHash, gw };
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(settings);
  }
}

test("fetchVerifiedSiteTorrent downloads verified v6 .torrent without fetching payload chunks", async () => {
  const payload = Buffer.alloc(600_050, "v6-fast-torrent");
  const { archive, info, infoHash, gw } = await makeV6Archive(payload);
  const siteUrl = `${gw}/site/${MANIFEST_SIG}/payload.bin`;
  const torrentUrl = `${gw}/torrent/${MANIFEST_SIG}.torrent`;
  const trackerUrl = `${gw}/announce/${MANIFEST_SIG}`;
  const hosted = Buffer.concat([
    Buffer.from(`d8:announce${trackerUrl.length}:${trackerUrl}4:info`),
    info,
    Buffer.from(`8:url-listl${siteUrl.length}:${siteUrl}ee`),
  ]);

  const originalFetch = globalThis.fetch;
  const requested: string[] = [];
  try {
    globalThis.fetch = async (input) => {
      const url = String(input);
      requested.push(url);
      assert.equal(url, torrentUrl, "must fetch only /torrent/<sig>.torrent and never payload chunks");
      return new Response(hosted, { status: 200 });
    };
    const verified = await webSeed.fetchVerifiedSiteTorrent(archive, gw, new AbortController().signal);
    assert.deepEqual(requested, [torrentUrl]);
    assert.equal(verified.url, torrentUrl);
    assert.equal(verified.tracker, true);
    assert.deepEqual(verified.bytes, hosted);
    const decoded = metainfo.readMetainfo(verified.bytes);
    assert.equal(bytesToHex(sha1(decoded.infoBytes)), infoHash);
    assert.deepEqual(decoded.metadata["url-list"], [Buffer.from(siteUrl)]);
    assert.deepEqual(decoded.metadata.announce, Buffer.from(trackerUrl));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("fetchVerifiedSiteTorrent rejects infohash mismatch and tampered gateway .torrent bytes", async () => {
  const payload = Buffer.alloc(310_000, "v6-tamper-check");
  const { archive, info, gw } = await makeV6Archive(payload);
  const siteUrl = `${gw}/site/${MANIFEST_SIG}/payload.bin`;
  const badInfo = Buffer.from(info);
  const nameOffset = badInfo.indexOf("file.bin");
  badInfo[nameOffset] = 0x58; // "Xile.bin" changes SHA-1(bencode(info))
  const mismatched = Buffer.concat([
    Buffer.from("d4:info"),
    badInfo,
    Buffer.from(`8:url-listl${siteUrl.length}:${siteUrl}ee`),
  ]);

  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response(mismatched, { status: 200 });
    await assert.rejects(
      webSeed.fetchVerifiedSiteTorrent(archive, gw, new AbortController().signal),
      /infohash does not match/,
    );

    const wrongSeed = Buffer.concat([
      Buffer.from("d4:info"),
      info,
      Buffer.from(`8:url-listl${siteUrl.length + 6}:${siteUrl}/other` + "ee"),
    ]);
    globalThis.fetch = async () => new Response(wrongSeed, { status: 200 });
    await assert.rejects(
      webSeed.fetchVerifiedSiteTorrent(archive, gw, new AbortController().signal),
      /web seed/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("createPieceVerifier verifies across arbitrary chunk boundaries and rejects corruption or length errors", () => {
  const payload = Buffer.alloc(100);
  for (let i = 0; i < payload.length; i++) payload[i] = (i * 37 + 11) & 0xff;
  const pieceLength = 30;
  const pieceDigests: Buffer[] = [];
  for (let offset = 0; offset < payload.length; offset += pieceLength) {
    pieceDigests.push(createHash("sha1").update(payload.subarray(offset, offset + pieceLength)).digest());
  }
  const concatHashes = Buffer.concat(pieceDigests);
  const hexHashes = pieceDigests.map((buf) => ({ sha1: buf.toString("hex") }));

  // Arbitrary splits crossing piece boundaries, including a chunk spanning 2 boundaries and a short final piece.
  const splits = [0, 10, 35, 70, 88, 100];
  for (const expected of [concatHashes, hexHashes]) {
    const verifier = metainfo.createPieceVerifier(payload.length, pieceLength, expected);
    for (let i = 0; i < splits.length - 1; i++) {
      verifier.update(payload.subarray(splits[i], splits[i + 1]));
    }
    verifier.finish();
  }

  // Corrupted byte in piece 2 fails immediately when piece 2 completes.
  const corrupted = Buffer.from(payload);
  corrupted[45] = (corrupted[45] ?? 0) ^ 0xff;
  const corruptVerifier = metainfo.createPieceVerifier(
    corrupted.length,
    pieceLength,
    concatHashes,
    (piece) => `Corrupt piece ${piece}`,
  );
  corruptVerifier.update(corrupted.subarray(0, 40));
  assert.throws(() => corruptVerifier.update(corrupted.subarray(40, 75)), /Corrupt piece 2/);

  // Truncated stream fails on finish().
  const shortVerifier = metainfo.createPieceVerifier(payload.length, pieceLength, concatHashes);
  shortVerifier.update(payload.subarray(0, 90));
  assert.throws(() => shortVerifier.finish(), /before all torrent pieces/);

  // Oversized stream fails on update().
  const overVerifier = metainfo.createPieceVerifier(payload.length, pieceLength, concatHashes);
  assert.throws(() => overVerifier.update(Buffer.alloc(101)), /exceeded its expected byte length/);
});

test("siteSource fallback settles cleanly to unavailable when siteTorrentSource rejects or AbortSignal.timeout throws", async () => {
  const payload = Buffer.alloc(64_000, "v6-fallback");
  const { archive, gw } = await makeV6Archive(payload);

  // 1. Direct rejection settles cleanly instead of hanging in checking state.
  assert.deepEqual(
    await webSeedPanel.settleSiteSource(Promise.reject(new TypeError("AbortSignal.timeout is not a function"))),
    { status: "unavailable" },
  );
  assert.deepEqual(
    await webSeedPanel.settleSiteSource(Promise.resolve(undefined)),
    { status: "unavailable" },
  );
  assert.deepEqual(
    await webSeedPanel.settleSiteSource(Promise.resolve({ url: `${gw}/torrent/${MANIFEST_SIG}.torrent`, tracker: true })),
    { status: "ready", url: `${gw}/torrent/${MANIFEST_SIG}.torrent`, tracker: true },
  );

  // 2. siteTorrentSource catches missing/throwing AbortSignal.timeout and settles to undefined.
  const originalTimeout = AbortSignal.timeout;
  try {
    (AbortSignal as unknown as { timeout: unknown }).timeout = () => {
      throw new TypeError("AbortSignal.timeout is unavailable");
    };
    const source = await webSeed.siteTorrentSource(archive, gw, new AbortController().signal);
    assert.equal(source, undefined);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});
