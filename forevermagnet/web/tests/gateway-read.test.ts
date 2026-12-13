import assert from "node:assert/strict";
import { test } from "node:test";
import { BorshInstructionCoder, utils } from "@coral-xyz/anchor";
import { IQ_IDL, PROGRAM_ID } from "@iqlabs-official/solana-sdk/contract";
import { Keypair, PublicKey } from "@solana/web3.js";
import { Buffer } from "buffer";
import { MAINNET_GENESIS } from "../app/mainnet-rpc.ts";
import type { BoardEntry } from "../app/catalog.ts";

process.env.VITE_FM_GENESIS_HASH = MAINNET_GENESIS;
delete process.env.VITE_FM_GATEWAY_URL;
delete process.env.VITE_FM_RPC_URL;
delete process.env.VITE_FM_HISTORY_RPC_URL;

const gateway = await import("../app/gateway.ts");
const chainArchive = await import("../app/chain-archive.ts");
const catalog = await import("../app/catalog.ts");
const publisher = await import("../app/publisher.ts");

const SIG_QWEN_NEW = "5d37E3F4YY3p1Vo6KzrpwQkwyNpfVXbCdpF37okGBPSMMfKTRDT71FfakyLPLKA24A4TGxyx8akNhvhP2YFhwmuW";
const SIG_QWEN_OLD = "4v6UsHn1663rLnv6iHfC35znt5MdzVNuY8rrVuyhMyc57JFYKi1Xb9fmw4QZFcw7LK8U1MA6FHsQ3Kg9Gci7V7t1";
const SIG_LFM2 = "5af4QiQBbyUGGS3m8JFHrtHec3CPkmRb7NjSUfnD1U2vcpUuVyMvarXfu4QyRH7ajwqCuKXfmsiAJ6kVZk32Kk5r";
const SIG_TEMPLE = "5VoD1scZEaVCVi8LFzrm7qortBjbKdnedeT7AQjPAQFiV1ZPEqDeurtULnU9cF3o26uWpvSzMGQTTEgAqtWQRfCf";
const SIG_BAD_NAME = "5LzovNAx7Lp3BJCwVbgvGY3W7P1vBd3REHMmagvY1wWmuxpF2UGquxpBN618r4nM4eUE5UsBpPGENqnxVYnqi4s5";
const SIG_SPAM = "3QdnkcVGNZDVcmeH1gT9o41rcTqsFqRdqsmMkErnGxRpRmFUD5qskGuvLJktjMSWHtfCUPNw4JqnhWvriihY1Fwf";

const SRC_QWEN_NEW = "3XMJhJnk5r53e33f8is93KPQyFaHxMQU3MiYA6GVGc9GAcDDSw93sBUBvwPsBGj884oNnGYHAHGZWtHvRykHDTjM";
const SRC_QWEN_OLD = "2dSTQLHromrBeyLTNkZ9uGnefkLXbLBpSWTndAXtxh1Qp6oPKSqfcUu1GsVQnkjibHzQ2oszdBVXuTWxAxskEGup";
const SRC_LFM2 = "2BBysUe45Av3p3CgzpH59DQFz4BQ9hrL4G2Znk3Cc1VrsudcLq26u9mQcpFy8ABb2Wq8nPjctKxkc5VFcD42aFR6";
const SRC_TEMPLE = "2ENm8Sr4Kd9YirXov4gFmvB6UFXXXCpeFHcdWh3i5AwkotSkEMQ5xkdG9r3VGSPrAnSwkce2K7fySqbQiQk59598";

async function makeV7ManifestBase64(name: string, payloadText: string, sourceSig: string, mime = "application/octet-stream") {
  const bytes = new TextEncoder().encode(payloadText);
  const prepared = await publisher.prepareV7MetadataFromBlob(new Blob([bytes], { type: mime }), {
    name,
    mime,
    sourceSig,
    category: "other",
    signal: new AbortController().signal,
  });
  return {
    base64: Buffer.from(prepared.manifestBytes).toString("base64"),
    manifestBytes: prepared.manifestBytes,
    infoHash: prepared.infoHash,
    bytes: bytes.byteLength,
  };
}

function makeRpcCodeInTx(signature: string, encodedPayload: string, indexedKeys: PublicKey[]) {
  const signer = Keypair.generate().publicKey;
  const coder = new BorshInstructionCoder(IQ_IDL);
  const data = coder.encode("user_inventory_code_in", {
    on_chain_path: "",
    metadata: JSON.stringify({ data: encodedPayload }),
    session: null,
  });
  const accountKeys = [signer, PROGRAM_ID, ...indexedKeys];
  return {
    slot: 480_147_422,
    blockTime: 1_796_980_325,
    version: "legacy",
    meta: {
      err: null,
      fee: 5000,
      preBalances: accountKeys.map(() => 0),
      postBalances: accountKeys.map(() => 0),
      loadedAddresses: { writable: [], readonly: [] },
    },
    transaction: {
      signatures: [signature],
      message: {
        header: { numRequiredSignatures: 1, numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: indexedKeys.length + 1 },
        accountKeys: accountKeys.map((key) => key.toBase58()),
        recentBlockhash: "11111111111111111111111111111111",
        instructions: [
          {
            programIdIndex: 1,
            accounts: [0, ...indexedKeys.map((_, index) => index + 2)],
            data: utils.bytes.bs58.encode(data),
          },
        ],
      },
    },
  };
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("loadBoardPage reads IQ Gateway /table/{pda}/rows first with zero RPC calls and deduplicates Qwen3.5 to newest", async () => {
  const boardPda = (await catalog.boardReference()).toBase58();
  const qwenNew = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_NEW);
  const qwenOld = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_OLD);
  const lfm2 = await makeV7ManifestBase64("LFM2-350M-Q4_K_M.gguf", "lfm2-model-bytes", SRC_LFM2);
  const temple = await makeV7ManifestBase64("TempleOS.ISO", "templeos-iso-bytes", SRC_TEMPLE, "application/x-iso9660-image");
  const badManifest = Buffer.from(JSON.stringify({
    version: 7,
    name: "Invalid (Paren) Name.mp4",
    bytes: 123,
    mime: "video/mp4",
    sha256: "a".repeat(64),
    sourceSig: SRC_TEMPLE,
  })).toString("base64");

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === `https://gateway.solanainternet.com/table/${boardPda}/rows?limit=12`) {
        return jsonResponse({
          tablePda: boardPda,
          count: 5,
          limit: 12,
          before: null,
          nextCursor: null,
          cached: true,
          rows: [
            { __txSignature: SIG_BAD_NAME, __blockTime: 1_797_026_353, body: badManifest },
            { __txSignature: SIG_QWEN_NEW, __blockTime: 1_796_980_325, body: qwenNew.base64 },
            { __txSignature: SIG_QWEN_OLD, __blockTime: 1_796_973_575, body: qwenOld.base64 },
            { __txSignature: SIG_LFM2, __blockTime: 1_796_972_541, body: lfm2.base64 },
            { __txSignature: SIG_TEMPLE, __blockTime: 1_796_951_359, body: temple.base64 },
          ],
        });
      }
      throw new Error(`Unexpected network request: ${url}`);
    }) as typeof fetch;

    let entries: BoardEntry[] = [];
    const page = await catalog.loadBoardPage(null, new AbortController().signal, (entry) => {
      entries = catalog.mergeBoardEntry(entries, entry);
    });

    assert.equal(page.incomplete, false);
    assert.equal(page.next, null);
    assert.deepEqual(requestedUrls, [`https://gateway.solanainternet.com/table/${boardPda}/rows?limit=12`]);
    assert.equal(entries.length, 3);
    assert.deepEqual(entries.map((entry) => entry.signature), [SIG_QWEN_NEW, SIG_LFM2, SIG_TEMPLE]);
    assert.equal(entries[0]?.sourceSig, SRC_QWEN_NEW);
    assert.equal(entries[0]?.at, 1_796_980_325);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("loadBoardPage falls back to /table/{pda}/index + /data/{sig} and preserves blockTime for deduplication", async () => {
  const boardPda = (await catalog.boardReference()).toBase58();
  const qwenNew = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_NEW);
  const qwenOld = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_OLD);
  const temple = await makeV7ManifestBase64("TempleOS.ISO", "templeos-iso-bytes", SRC_TEMPLE, "application/x-iso9660-image");

  const dataPayloads: Record<string, { data: string; blockTime: number }> = {
    [SIG_QWEN_OLD]: { data: qwenOld.base64, blockTime: 1_796_973_575 },
    [SIG_QWEN_NEW]: { data: qwenNew.base64, blockTime: 1_796_980_325 },
    [SIG_TEMPLE]: { data: temple.base64, blockTime: 1_796_951_359 },
  };

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      fallbacks: [],
    });
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.endsWith(`/table/${boardPda}/rows?limit=12`)) {
        return new Response("not found", { status: 404 });
      }
      if (url.endsWith(`/table/${boardPda}/index`)) {
        return jsonResponse({
          tablePda: boardPda,
          // Deliberately put older Qwen3.5 before newer to prove blockTime from /data/{sig} selects newest.
          signatures: [SIG_QWEN_OLD, SIG_QWEN_NEW, SIG_TEMPLE],
        });
      }
      const match = /\/data\/([^/?]+)$/.exec(url);
      const sig = match?.[1];
      if (sig && dataPayloads[sig]) {
        return jsonResponse({
          id: sig,
          signature: sig,
          chain: "solana",
          data: dataPayloads[sig].data,
          blockTime: dataPayloads[sig].blockTime,
        });
      }
      throw new Error(`Unexpected network request: ${url}`);
    }) as typeof fetch;

    let entries: BoardEntry[] = [];
    const page = await catalog.loadBoardPage(null, new AbortController().signal, (entry) => {
      entries = catalog.mergeBoardEntry(entries, entry);
    });

    assert.equal(page.incomplete, false);
    assert.equal(page.next, null);
    assert.ok(requestedUrls.every((url) => url.startsWith("https://gateway.solanainternet.com/")));
    assert.equal(entries.length, 2);
    assert.equal(entries[0]?.signature, SIG_QWEN_NEW);
    assert.equal(entries[0]?.sourceSig, SRC_QWEN_NEW);
    assert.equal(entries[0]?.at, 1_796_980_325);
    assert.equal(entries[1]?.signature, SIG_TEMPLE);
    assert.equal(entries[1]?.at, 1_796_951_359);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("loadBoardPage fails over to secondary gateway row schema and deduplicates repeated rows", async () => {
  const boardPda = (await catalog.boardReference()).toBase58();
  const temple = await makeV7ManifestBase64("TempleOS.ISO", "templeos-iso-bytes", SRC_TEMPLE, "application/x-iso9660-image");

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url.startsWith("https://gateway.solanainternet.com/")) {
        return new Response("upstream unavailable", { status: 503 });
      }
      if (url === `https://gateway.iqlabs.dev/table/${boardPda}/rows?limit=12`) {
        return jsonResponse({
          tablePda: boardPda,
          count: 2,
          limit: 12,
          before: null,
          nextCursor: null,
          cached: true,
          rows: [
            { signature: SIG_TEMPLE, __blockTime: 1_796_951_359, data: temple.base64 },
            { signature: SIG_TEMPLE, __blockTime: 1_796_951_359, data: temple.base64 },
          ],
        });
      }
      throw new Error(`Unexpected network request: ${url}`);
    }) as typeof fetch;

    let entries: BoardEntry[] = [];
    const page = await catalog.loadBoardPage(null, new AbortController().signal, (entry) => {
      entries = catalog.mergeBoardEntry(entries, entry);
    });

    assert.equal(page.incomplete, false);
    assert.equal(page.next, null);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.signature, SIG_TEMPLE);
    assert.equal(entries[0]?.at, 1_796_951_359);
    assert.deepEqual(requestedUrls, [
      `https://gateway.solanainternet.com/table/${boardPda}/rows?limit=12`,
      `https://gateway.iqlabs.dev/table/${boardPda}/rows?limit=12`,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("loadChainArchive (?id=) loads >24h manifest via gateway /data/{sig} with zero RPC calls and fails over on tamper", async () => {
  const qwen = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_NEW);
  const tamperedObj = JSON.parse(new TextDecoder().decode(qwen.manifestBytes)) as Record<string, unknown>;
  (tamperedObj.torrent as Record<string, unknown>).info_hash = "f".repeat(40);
  const tamperedBase64 = Buffer.from(JSON.stringify(tamperedObj)).toString("base64");

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);

    // 1. Primary returns valid manifest -> 0 RPC calls.
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === `https://gateway.solanainternet.com/data/${SIG_QWEN_NEW}`) {
        return jsonResponse({
          id: SIG_QWEN_NEW,
          signature: SIG_QWEN_NEW,
          chain: "solana",
          data: qwen.base64,
          blockTime: 1_796_980_325,
        });
      }
      throw new Error(`Unexpected network request: ${url}`);
    }) as typeof fetch;

    const loaded = await chainArchive.loadChainArchive(SIG_QWEN_NEW, new AbortController().signal);
    assert.equal(loaded.signature, SIG_QWEN_NEW);
    assert.equal(loaded.info_hash, qwen.infoHash);
    assert.equal(loaded.singleSession?.sourceSig, SRC_QWEN_NEW);
    assert.deepEqual(requestedUrls, [`https://gateway.solanainternet.com/data/${SIG_QWEN_NEW}`]);

    // 2. Primary returns tampered manifest -> fails over to fallback gateway with 0 RPC calls.
    requestedUrls.length = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === `https://gateway.solanainternet.com/data/${SIG_QWEN_NEW}`) {
        return jsonResponse({ id: SIG_QWEN_NEW, signature: SIG_QWEN_NEW, data: tamperedBase64 });
      }
      if (url === `https://gateway.iqlabs.dev/data/${SIG_QWEN_NEW}`) {
        return jsonResponse({ signature: SIG_QWEN_NEW, data: qwen.base64 });
      }
      throw new Error(`Unexpected network request: ${url}`);
    }) as typeof fetch;

    const recovered = await chainArchive.loadChainArchive(SIG_QWEN_NEW, new AbortController().signal);
    assert.equal(recovered.info_hash, qwen.infoHash);
    assert.deepEqual(requestedUrls, [
      `https://gateway.solanainternet.com/data/${SIG_QWEN_NEW}`,
      `https://gateway.iqlabs.dev/data/${SIG_QWEN_NEW}`,
    ]);

    // 3. All gateways tampered + RPC pruned/403 -> fails closed with manifest verification error.
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes(`/data/${SIG_QWEN_NEW}`)) {
        return jsonResponse({ signature: SIG_QWEN_NEW, data: tamperedBase64 });
      }
      return new Response("Access forbidden", { status: 403 });
    }) as typeof fetch;

    await assert.rejects(
      () => chainArchive.loadChainArchive(SIG_QWEN_NEW, new AbortController().signal),
      /infohash failed verification/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("findCatalogArchive checks gateway first with requireBoard membership enforcement and zero RPC calls", async () => {
  const qwen = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_NEW);
  const catalogPda = (await catalog.catalogReference(qwen.infoHash)).toBase58();
  const boardPda = (await catalog.boardReference()).toBase58();

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === `https://gateway.solanainternet.com/table/${catalogPda}/rows?limit=24`) {
        return jsonResponse({
          tablePda: catalogPda,
          rows: [{ __txSignature: SIG_QWEN_NEW, __blockTime: 1_796_980_325, body: qwen.base64 }],
          nextCursor: null,
        });
      }
      if (url === `https://gateway.solanainternet.com/table/${boardPda}/index`) {
        return jsonResponse({
          tablePda: boardPda,
          signatures: [SIG_QWEN_NEW],
        });
      }
      throw new Error(`Unexpected network request: ${url}`);
    }) as typeof fetch;

    const hit = await catalog.findCatalogArchive(qwen.infoHash, new AbortController().signal, { requireBoard: true });
    assert.equal(hit.incomplete, false);
    assert.equal(hit.archive?.signature, SIG_QWEN_NEW);
    assert.equal(hit.archive?.info_hash, qwen.infoHash);
    assert.deepEqual(requestedUrls, [
      `https://gateway.solanainternet.com/table/${catalogPda}/rows?limit=24`,
      `https://gateway.solanainternet.com/table/${boardPda}/index`,
    ]);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("RPC fallback runs cleanly when gateways are cleared in Settings and rejects unindexed board spoofing", async () => {
  const boardKey = await catalog.boardReference();
  const boardPda = boardKey.toBase58();
  const qwen = await makeV7ManifestBase64("Huihui-Qwen3.5-0.8B-abliterated.Q4_K_M.gguf", "qwen-model-bytes", SRC_QWEN_NEW);
  const rpcTxIndexed = makeRpcCodeInTx(SIG_QWEN_NEW, qwen.base64, [boardKey]);
  const rpcTxUnindexed = makeRpcCodeInTx(SIG_SPAM, qwen.base64, []);

  const requestedUrls: string[] = [];
  const originalFetch = globalThis.fetch;
  try {
    // 1. User cleared gateways in Settings -> loadChainArchive and loadBoardPage use RPC directly.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      rpc: "https://mock-rpc.example",
      gateway: "",
      fallbacks: [],
      customGateway: true,
    });

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      assert.equal(url, "https://mock-rpc.example/");
      const body = JSON.parse(String(init?.body ?? "{}")) as { id: number; method: string; params?: unknown[] };
      if (body.method === "getGenesisHash") {
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: MAINNET_GENESIS });
      }
      if (body.method === "getSignaturesForAddress") {
        return jsonResponse({
          jsonrpc: "2.0",
          id: body.id,
          result: [{ signature: SIG_QWEN_NEW, slot: 480_147_422, err: null, memo: null, blockTime: 1_796_980_325 }],
        });
      }
      if (body.method === "getTransaction") {
        const sig = body.params?.[0];
        if (sig === SIG_QWEN_NEW) return jsonResponse({ jsonrpc: "2.0", id: body.id, result: rpcTxIndexed });
        if (sig === SIG_SPAM) return jsonResponse({ jsonrpc: "2.0", id: body.id, result: rpcTxUnindexed });
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: null });
      }
      throw new Error(`Unexpected RPC method: ${body.method}`);
    }) as typeof fetch;

    const archive = await chainArchive.loadChainArchive(SIG_QWEN_NEW, new AbortController().signal);
    assert.equal(archive.signature, SIG_QWEN_NEW);
    assert.equal(archive.info_hash, qwen.infoHash);
    assert.ok(requestedUrls.every((url) => url === "https://mock-rpc.example/"));

    const entries: BoardEntry[] = [];
    const board = await catalog.loadBoardPage(null, new AbortController().signal, (entry) => entries.push(entry));
    assert.equal(board.incomplete, false);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.signature, SIG_QWEN_NEW);
    assert.equal(entries[0]?.at, 1_796_980_325);

    // 2. With gateway enabled, reader.read(sig, boardKey) rejects unindexed spam not in board index or tx keys.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      rpc: "https://mock-rpc.example",
      fallbacks: [],
    });
    const connection = await gateway.connectArchiveRpc(new AbortController().signal, "https://mock-rpc.example");
    const reader = await chainArchive.openCodeInReader(connection, new AbortController().signal, true);

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === `https://gateway.solanainternet.com/table/${boardPda}/index`) {
        return jsonResponse({ tablePda: boardPda, signatures: [SIG_QWEN_NEW] });
      }
      if (url === `https://gateway.solanainternet.com/data/${SIG_QWEN_NEW}`) {
        return jsonResponse({ id: SIG_QWEN_NEW, signature: SIG_QWEN_NEW, data: qwen.base64 });
      }
      if (url === `https://gateway.solanainternet.com/data/${SIG_SPAM}`) {
        return jsonResponse({ id: SIG_SPAM, signature: SIG_SPAM, data: qwen.base64 });
      }
      if (url === "https://mock-rpc.example/") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id: number; method: string; params?: unknown[] };
        if (body.method === "getTransaction" && body.params?.[0] === SIG_SPAM) {
          return jsonResponse({ jsonrpc: "2.0", id: body.id, result: rpcTxUnindexed });
        }
        return jsonResponse({ jsonrpc: "2.0", id: body.id, result: null });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const validBytes = await reader.read(SIG_QWEN_NEW, boardKey);
    assert.ok(validBytes && Buffer.from(validBytes).equals(qwen.manifestBytes));

    const spoofed = await reader.read(SIG_SPAM, boardKey);
    assert.equal(spoofed, null);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});
