import { createRequire } from "node:module";
import { parseArgs } from "node:util";

const mainnetGenesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const publicKey = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const pageSize = 2;
const sdkVersion = createRequire(import.meta.url)("../package.json").dependencies["@solana/web3.js"];
const postHeaders = { "content-type": "application/json", "solana-client": `js/${sdkVersion}` };
const preflightHeaders = Object.keys(postHeaders);

const usage = `Read-only Mainnet RPC preflight

Set FM_REHEARSAL_LIVE_RPC and FM_REHEARSAL_ARCHIVE_RPC to the proposed HTTPS endpoints.

node scripts/check-rehearsal-rpc.mjs --origin HTTPS_ORIGIN --address PUBLIC_KEY --signature OLDER_TX_SIGNATURE [--before ADDRESS_HISTORY_CURSOR]
`;

function httpsUrl(input, label) {
  let url;
  try { url = new URL(input); }
  catch { throw new Error(`${label} must be a valid HTTPS URL.`); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error(`${label} must use HTTPS without login credentials or a fragment.`);
  }
  return url;
}

async function checkedFetch(url, options, label) {
  let response;
  try {
    response = await fetch(url, {
      ...options, credentials: "omit", redirect: "error", signal: AbortSignal.timeout(20_000),
    });
  } catch { throw new Error(`${label} could not connect over HTTPS without redirects.`); }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${label} returned HTTP ${response.status}.`);
  }
  return response;
}

function allowsOrigin(response, origin) {
  const allowed = response.headers.get("access-control-allow-origin");
  return allowed === origin || allowed === "*";
}

async function checkCors(endpoint, origin, label) {
  if (endpoint.origin === origin) return "same-origin";
  const response = await checkedFetch(endpoint, {
    method: "OPTIONS",
    headers: {
      origin, "access-control-request-method": "POST",
      "access-control-request-headers": preflightHeaders.join(","),
    },
  }, `${label} CORS preflight`);
  await response.body?.cancel().catch(() => {});
  if (!allowsOrigin(response, origin)) throw new Error(`${label} CORS preflight did not allow the site origin.`);
  // POST is a CORS-safelisted method. The JSON and SDK headers require preflight.
  const allowedHeaders = (response.headers.get("access-control-allow-headers") ?? "")
    .split(",").map((value) => value.trim().toLowerCase());
  if (!allowedHeaders.includes("*") && !preflightHeaders.every((header) => allowedHeaders.includes(header))) {
    throw new Error(`${label} CORS preflight did not allow content-type and solana-client.`);
  }
  return "cross-origin";
}

async function rpc(endpoint, origin, label, method, params = []) {
  const request = `${label} ${method}`;
  const response = await checkedFetch(endpoint, {
    method: "POST", headers: { ...postHeaders, origin },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }, request);
  if (endpoint.origin !== origin && !allowsOrigin(response, origin)) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${request} POST did not allow the site origin.`);
  }
  let body;
  try { body = await response.json(); }
  catch { throw new Error(`${request} did not return valid JSON.`); }
  if (body && Object.hasOwn(body, "error")) {
    const code = body.error?.code;
    throw new Error(`${request} returned an RPC error${Number.isSafeInteger(code) ? ` (${code})` : ""}.`);
  }
  if (body?.jsonrpc !== "2.0" || body.id !== 1 || !Object.hasOwn(body, "result")) {
    throw new Error(`${request} returned an invalid JSON-RPC response.`);
  }
  return body.result;
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      origin: { type: "string" }, address: { type: "string" }, signature: { type: "string" },
      before: { type: "string" }, help: { type: "boolean" },
    } }));
  } catch { throw new Error("Unexpected command arguments. Use --help."); }
  if (values.help) { console.log(usage); return; }
  const site = httpsUrl(values.origin, "Site origin");
  if (site.pathname !== "/" || site.search) throw new Error("Pass the HTTPS site origin without a path or query.");
  if (!publicKey.test(values.address ?? "")) throw new Error("Pass the public history address with --address.");
  if (!signature.test(values.signature ?? "")) throw new Error("Pass an older confirmed transaction signature with --signature.");
  if (values.before !== undefined && !signature.test(values.before)) throw new Error("Pass a valid history cursor with --before.");

  const live = httpsUrl(process.env.FM_REHEARSAL_LIVE_RPC, "FM_REHEARSAL_LIVE_RPC");
  const archive = httpsUrl(process.env.FM_REHEARSAL_ARCHIVE_RPC, "FM_REHEARSAL_ARCHIVE_RPC");
  const origin = site.origin;
  const liveAccess = await checkCors(live, origin, "Live RPC");
  const archiveAccess = await checkCors(archive, origin, "Archive RPC");
  for (const [label, endpoint] of [["Live RPC", live], ["Archive RPC", archive]]) {
    if (await rpc(endpoint, origin, label, "getGenesisHash") !== mainnetGenesis) {
      throw new Error(`${label} genesis does not match Solana Mainnet.`);
    }
  }

  const tx = await rpc(archive, origin, "Archive RPC", "getTransaction", [values.signature, {
    encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1,
  }]);
  if (!tx || tx.meta?.err !== null || !Array.isArray(tx.transaction?.signatures)
      || tx.transaction.signatures[0] !== values.signature
      || !Number.isSafeInteger(tx.slot) || tx.slot < 0) {
    throw new Error("Archive RPC did not return the requested successful older transaction.");
  }

  const pageSlots = [];
  const seen = new Set(values.before === undefined ? [] : [values.before]);
  let before = values.before;
  let lastSlot = Infinity;
  for (let index = 0; index < 2; index++) {
    const page = await rpc(archive, origin, "Archive RPC", "getSignaturesForAddress", [values.address, {
      limit: pageSize, commitment: "confirmed", before,
    }]);
    if (!Array.isArray(page) || page.length === 0 || page.length > pageSize) {
      throw new Error(`Archive RPC did not return a usable address history page ${index + 1}. Choose an address with more history at this cursor.`);
    }
    for (const entry of page) {
      const error = entry?.err;
      const validError = error === null || typeof error === "string"
        || (typeof error === "object" && !Array.isArray(error));
      if (typeof entry?.signature !== "string" || !signature.test(entry.signature) || entry.signature === before
          || seen.has(entry.signature) || !Number.isSafeInteger(entry.slot) || entry.slot < 0 || entry.slot > lastSlot
          || !validError || (entry.memo !== null && typeof entry.memo !== "string")
          || (entry.blockTime != null && !Number.isSafeInteger(entry.blockTime))) {
        throw new Error(`Archive RPC returned invalid pagination or rows on address history page ${index + 1}.`);
      }
      seen.add(entry.signature);
      lastSlot = entry.slot;
    }
    pageSlots.push(page.map((entry) => entry.slot));
    before = page.at(-1).signature;
  }

  console.log(JSON.stringify({
    scope: "Read-only RPC transport and sampled history",
    origin, mainnetGenesis,
    liveAccess, archiveAccess,
    archiveTransactionSlot: tx.slot,
    archiveTransactionBlockTime: Number.isSafeInteger(tx.blockTime) ? tx.blockTime : null,
    archiveAddressPageSlots: pageSlots,
  }, null, 2));
  console.log("A compatible workspace and its archive still need a browser rehearsal from the intended origin.");
}

try { await main(); }
catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
