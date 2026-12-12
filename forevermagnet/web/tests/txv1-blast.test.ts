import assert from "node:assert/strict";
import { test } from "node:test";
import { ed25519 } from "@noble/curves/ed25519.js";
import { Connection, Keypair, SystemProgram } from "@solana/web3.js";
import { Buffer } from "buffer";
import { resolveDefaultTpuRelayUrl } from "../app/gateway.ts";
import {
  POST_CHUNK_COMPUTE_UNIT_LIMIT,
  blastOrRpcFallback,
  buildV1Transaction,
  codeInTxV1,
  extractRawTxSignature,
  postTpuBlast,
  withTpuRelay,
} from "../app/txv1-blast.ts";

test("resolveDefaultTpuRelayUrl enables /tpu/blast on gateway.solanainternet.com and respects explicit overrides", () => {
  assert.equal(
    resolveDefaultTpuRelayUrl("https://gateway.solanainternet.com"),
    "https://gateway.solanainternet.com/tpu/blast",
  );
  assert.equal(
    resolveDefaultTpuRelayUrl("https://gateway.solanainternet.com/"),
    "https://gateway.solanainternet.com/tpu/blast",
  );
  assert.equal(resolveDefaultTpuRelayUrl("https://gateway.iqlabs.dev"), "");
  assert.equal(resolveDefaultTpuRelayUrl("https://gateway.solanainternet.com", "off"), "");
  assert.equal(
    resolveDefaultTpuRelayUrl("https://gateway.iqlabs.dev", "https://custom.relay/tpu/blast/"),
    "https://custom.relay/tpu/blast",
  );
});

test("buildV1Transaction encodes 15,000 CU limit in SIMD-0385 config section with valid ed25519 signature", () => {
  const signer = Keypair.generate();
  const recipient = Keypair.generate().publicKey;
  const blockhash = Keypair.generate().publicKey.toBase58();
  const ix = SystemProgram.transfer({
    fromPubkey: signer.publicKey,
    toPubkey: recipient,
    lamports: 1,
  });

  const { raw, signature } = buildV1Transaction(signer, [ix], blockhash, POST_CHUNK_COMPUTE_UNIT_LIMIT);
  assert.equal(raw[0], 129, "v1 version byte must be 129");
  assert.equal(raw.readUInt32LE(4), (1 << 2) | (1 << 3), "config mask must enable CU limit and loaded accounts size");
  const numAccounts = raw[41]!;
  const cuOffset = 42 + numAccounts * 32;
  assert.equal(raw.readUInt32LE(cuOffset), 15_000, "compute unit limit must be 15,000 CU");
  assert.equal(extractRawTxSignature(raw), signature);

  const message = raw.subarray(0, raw.length - 64);
  const sigBytes = raw.subarray(raw.length - 64);
  assert.equal(ed25519.verify(sigBytes, message, signer.publicKey.toBytes()), true);
});

test("postTpuBlast and blastOrRpcFallback send { txs: base64[] } and auto-fallback to RPC on error, dry-run, or partial rejection", async () => {
  const originalFetch = globalThis.fetch;
  const tx1 = Buffer.from("tx-one-bytes");
  const tx2 = Buffer.from("tx-two-bytes");
  const tpuUrl = "https://gateway.solanainternet.com/tpu/blast";

  const rpcSentPayloads: Buffer[] = [];
  const fakeConnection = {
    sendRawTransaction: async (raw: Buffer | Uint8Array) => {
      rpcSentPayloads.push(Buffer.from(raw));
      return "rpc-sig";
    },
  } as unknown as Connection;

  try {
    // 1. Happy path 200 OK (IQ Gateway v2 BlastResponse) -> zero RPC fallback calls.
    let capturedBody = "";
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(JSON.stringify({
        ok: true,
        mode: "mainnet",
        txs_blasted: 2,
        txs_deduped: 0,
        txs_staged: 2,
        streams_ok: 4,
        streams_err: 0,
      }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const okSummary = await blastOrRpcFallback(fakeConnection, tpuUrl, [{ raw: tx1 }, { raw: tx2 }]);
    assert.deepEqual(okSummary, { tpuSent: 2, rpcSent: 0 });
    assert.deepEqual(JSON.parse(capturedBody), {
      txs: [tx1.toString("base64"), tx2.toString("base64")],
    });

    // 1b. Dry-run / local-mock / zero-stream response -> falls back to standard RPC.
    for (const dryPayload of [
      { ok: true, mode: "mainnet-dry-run", txs_blasted: 0, txs_deduped: 0, streams_ok: 0, streams_err: 0 },
      { ok: true, mode: "local-mock", txs_blasted: 2, txs_deduped: 0, streams_ok: 4, streams_err: 0 },
      { ok: true, mode: "mainnet", txs_blasted: 0, txs_deduped: 2, streams_ok: 0, streams_err: 0 },
      { ok: true, mode: "mainnet", txs_blasted: 2, txs_deduped: 0, streams_ok: 0, streams_err: 2 },
    ]) {
      rpcSentPayloads.length = 0;
      globalThis.fetch = (async () => new Response(JSON.stringify(dryPayload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch;
      const fallbackSummary = await blastOrRpcFallback(fakeConnection, tpuUrl, [{ raw: tx1 }, { raw: tx2 }]);
      assert.deepEqual(fallbackSummary, { tpuSent: 0, rpcSent: 2 });
      assert.equal(rpcSentPayloads.length, 2);
    }

    // 2. Non-2xx response -> all items fall back to standard RPC.
    rpcSentPayloads.length = 0;
    globalThis.fetch = (async () => new Response("service unavailable", { status: 503 })) as typeof fetch;
    const errSummary = await blastOrRpcFallback(fakeConnection, tpuUrl, [{ raw: tx1 }, { raw: tx2 }]);
    assert.deepEqual(errSummary, { tpuSent: 0, rpcSent: 2 });
    assert.equal(rpcSentPayloads.length, 2);

    // 3. Partial rejection in results array -> only rejected tx falls back to RPC.
    rpcSentPayloads.length = 0;
    globalThis.fetch = (async () => new Response(JSON.stringify({
      accepted: 1,
      rejected: 1,
      results: [{ ok: true }, { ok: false, error: "congestion" }],
    }), { status: 200, headers: { "Content-Type": "application/json" } })) as typeof fetch;
    const partialSummary = await blastOrRpcFallback(fakeConnection, tpuUrl, [{ raw: tx1 }, { raw: tx2 }]);
    assert.deepEqual(partialSummary, { tpuSent: 1, rpcSent: 1 });
    assert.deepEqual(rpcSentPayloads, [tx2]);

    // 4. Network throw -> postTpuBlast returns ok: false and withTpuRelay falls back to RPC.
    rpcSentPayloads.length = 0;
    globalThis.fetch = (async () => { throw new Error("network down"); }) as typeof fetch;
    const netResult = await postTpuBlast(tpuUrl, [tx1]);
    assert.equal(netResult.ok, false);

    const relayedConn = withTpuRelay(fakeConnection, tpuUrl);
    const sig = await relayedConn.sendRawTransaction(tx1);
    assert.equal(sig, "rpc-sig");
    assert.deepEqual(rpcSentPayloads, [tx1]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("codeInTxV1 sends a single txv1 inline transaction with extraFinalizeKeys for v7 manifests > 700 bytes", async () => {
  const prevProfile = process.env.IQ_TX_PROFILE;
  process.env.IQ_TX_PROFILE = "v1";
  try {
    const signer = Keypair.generate();
    const extraKeyA = Keypair.generate().publicKey;
    const extraKeyB = Keypair.generate().publicKey;
    const blockhash = Keypair.generate().publicKey.toBase58();
    const sentRaw: Buffer[] = [];
    const fakeConnection = {
      rpcEndpoint: "http://127.0.0.1:19999",
      getMultipleAccountsInfo: async () => [
        { data: Buffer.alloc(16384) },
        { data: Buffer.alloc(16384) },
      ],
      getLatestBlockhash: async () => ({ blockhash, lastValidBlockHeight: 100 }),
      sendRawTransaction: async (raw: Buffer | Uint8Array) => {
        const buf = Buffer.from(raw);
        sentRaw.push(buf);
        return extractRawTxSignature(buf);
      },
      confirmTransaction: async () => ({ value: { err: null } }),
    } as unknown as Connection;

    // 1,200-byte payload (> 700-byte legacy inline limit, well within 3,400-byte txv1 inline limit).
    const payload = Buffer.from("A".repeat(900)).toString("base64");
    const sig = await codeInTxV1(
      { connection: fakeConnection, signer },
      payload,
      "forever-magnet-manifest.json",
      0,
      "text/plain",
      { extraFinalizeKeys: [extraKeyA, extraKeyB] },
    );

    assert.equal(sentRaw.length, 1, "Must submit exactly 1 inline txv1 transaction");
    const raw = sentRaw[0]!;
    assert.equal(raw[0], 129, "Inline transaction must use v1 wire format");
    assert.equal(extractRawTxSignature(raw), sig);
    assert(raw.includes(extraKeyA.toBuffer()), "Transaction must include catalog reference key");
    assert(raw.includes(extraKeyB.toBuffer()), "Transaction must include board reference key");
  } finally {
    if (prevProfile === undefined) delete process.env.IQ_TX_PROFILE;
    else process.env.IQ_TX_PROFILE = prevProfile;
  }
});
