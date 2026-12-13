import assert from "node:assert/strict";
import { test } from "node:test";
import { MAINNET_GENESIS } from "../app/mainnet-rpc.ts";

// Configure Mainnet streaming environment before loading gateway.ts defaults.
process.env.VITE_FM_GENESIS_HASH = MAINNET_GENESIS;
process.env.VITE_FM_WEB_SEED_GATEWAY_URL = "https://gateway.solanainternet.com";
delete process.env.VITE_FM_GATEWAY_URL;
delete process.env.VITE_FM_TPU_RELAY_URL;
delete process.env.VITE_FM_RPC_URL;

const gateway = await import("../app/gateway.ts");
const catalog = await import("../app/catalog.ts");

const SAMPLE_SIGNATURE = "5".repeat(88);
const SAMPLE_PUBKEY = "USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7";

test("Mainnet defaults use gateway.solanainternet.com primary, gateway.iqlabs.dev fallback, and default /tpu/blast", () => {
  assert.equal(gateway.DEFAULT_MAINNET_GATEWAY, "https://gateway.solanainternet.com");
  assert.equal(gateway.DEFAULT_MAINNET_FALLBACK_GATEWAY, "https://gateway.iqlabs.dev");
  assert.equal(gateway.DEFAULT_CONNECTION_SETTINGS.gateway, "https://gateway.solanainternet.com");
  assert.deepEqual(gateway.DEFAULT_CONNECTION_SETTINGS.fallbacks, ["https://gateway.iqlabs.dev"]);
  assert.equal(gateway.DEFAULT_CONNECTION_SETTINGS.tpuRelayUrl, "https://gateway.solanainternet.com/tpu/blast");
  assert.equal(gateway.DEFAULT_CONNECTION_SETTINGS.customGateway, false);
});

test("webSeedGateway respects explicit primary/custom/cleared choices without breaking streaming defaults", () => {
  try {
    // 1. Build default uses VITE_FM_WEB_SEED_GATEWAY_URL for web seeds.
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    assert.equal(gateway.webSeedGateway(), "https://gateway.solanainternet.com");

    // 2. Changing only RPC preserves default streaming web-seed gateway.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      rpc: "https://custom-rpc.example",
      customGateway: false,
    });
    assert.equal(gateway.webSeedGateway(), "https://gateway.solanainternet.com");

    // 3. Explicitly selecting a custom primary gateway routes web seeds to it.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      gateway: "https://backup-gateway.example",
      customGateway: true,
    });
    assert.equal(gateway.webSeedGateway(), "https://backup-gateway.example");

    // 4. Explicitly selecting https://gateway.iqlabs.dev (the default read gateway) overrides web seeds predictably.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      gateway: "https://gateway.iqlabs.dev",
      customGateway: true,
    });
    assert.equal(gateway.webSeedGateway(), "https://gateway.iqlabs.dev");

    // 5. Explicitly clearing primary gateway disables web seeds instead of silently hitting default.
    gateway.applyConnectionSettings({
      ...gateway.DEFAULT_CONNECTION_SETTINGS,
      gateway: "",
      customGateway: true,
    });
    assert.throws(() => gateway.webSeedGateway(), /Set an IQ Gateway in Settings/);

    // 6. Per-call override always takes precedence.
    assert.equal(gateway.webSeedGateway("https://override.example/"), "https://override.example");

    // 7. Restoring defaults restores streaming web-seed default.
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    assert.equal(gateway.webSeedGateway(), "https://gateway.solanainternet.com");
  } finally {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test("notifyGatewayTable and notifyCatalogWrite POST best-effort /table/<pda>/notify to configured gateways", async () => {
  const calls: { url: string; method: string; body: string }[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : "" });
    if (url.includes("gateway.solanainternet.com")) {
      return new Response("gateway error", { status: 503 });
    }
    return new Response(JSON.stringify({ ok: true, cached: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;

  try {
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
    await gateway.notifyGatewayTable(SAMPLE_PUBKEY, SAMPLE_SIGNATURE, SAMPLE_PUBKEY);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls.map((c) => c.url).sort(), [
      `https://gateway.iqlabs.dev/table/${SAMPLE_PUBKEY}/notify`,
      `https://gateway.solanainternet.com/table/${SAMPLE_PUBKEY}/notify`,
    ]);
    for (const call of calls) {
      assert.equal(call.method, "POST");
      assert.deepEqual(JSON.parse(call.body), { txSignature: SAMPLE_SIGNATURE, signer: SAMPLE_PUBKEY });
    }

    // Catalog write notifies both board and infoHash reference addresses.
    calls.length = 0;
    const infoHash = "b".repeat(40);
    const expectedCatalogPda = (await catalog.catalogReference(infoHash)).toBase58();
    const expectedBoardPda = (await catalog.indexReference("forever-magnet:board:v1")).toBase58();
    await catalog.notifyCatalogWrite(infoHash, SAMPLE_SIGNATURE, SAMPLE_PUBKEY);
    assert.equal(calls.length, 4);
    assert.deepEqual(calls.map((c) => c.url).sort(), [
      `https://gateway.iqlabs.dev/table/${expectedBoardPda}/notify`,
      `https://gateway.iqlabs.dev/table/${expectedCatalogPda}/notify`,
      `https://gateway.solanainternet.com/table/${expectedBoardPda}/notify`,
      `https://gateway.solanainternet.com/table/${expectedCatalogPda}/notify`,
    ].sort());

    // Network throws never reject best-effort notifications.
    globalThis.fetch = (async () => { throw new Error("offline"); }) as typeof fetch;
    await assert.doesNotReject(gateway.notifyGatewayTable(SAMPLE_PUBKEY, SAMPLE_SIGNATURE));
    await assert.doesNotReject(catalog.notifyCatalogWrite(infoHash, SAMPLE_SIGNATURE));

    // Invalid PDA or signature skips network requests.
    calls.length = 0;
    globalThis.fetch = (async () => { calls.push({ url: "unexpected", method: "POST", body: "" }); return new Response(); }) as typeof fetch;
    await gateway.notifyGatewayTable("not-a-pda", SAMPLE_SIGNATURE);
    await gateway.notifyGatewayTable(SAMPLE_PUBKEY, "short");
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = originalFetch;
    gateway.applyConnectionSettings(gateway.DEFAULT_CONNECTION_SETTINGS);
  }
});

test('Round-trip gateway torrent URLs and keep conflicting hints untrusted (spec/archive/index.md, "Pasted torrent links keep the archive verification boundary")', () => {
  const id = SAMPLE_SIGNATURE;
  const url = `https://gateway.solanainternet.com/torrent/${id}.torrent`;
  const hash = "9d".repeat(20);
  const magnet = `magnet:?xt=urn:btih:${hash}&xs=${encodeURIComponent(url)}`;
  assert.deepEqual(gateway.parseArchiveInput(url), { kind: "archive", id });
  assert.deepEqual(gateway.parseArchiveInput(magnet), { kind: "archive", id, expectedHash: hash });
  assert.deepEqual(gateway.parseArchiveInput(magnet + "&tr=https://example.org/announce/" + "4".repeat(88)),
    { kind: "catalog", infoHash: hash });
  assert.deepEqual(gateway.parseArchiveInput("https://example.org/torrent/unrelated.torrent"), { kind: "external" });
});
