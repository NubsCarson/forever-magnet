import { MAINNET_GENESIS, PUBLIC_HISTORY_RPC, PUBLIC_LIVE_RPC } from "../app/mainnet-rpc.ts";
import { errorMessage, isRecord, isUnknownArray } from "../app/validation.ts";
import { createRequire } from "node:module";
import { parseArgs } from "node:util";

const publicKey = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const signature = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const pageSize = 2;
const packageJson: unknown = createRequire(import.meta.url)("../package.json");
if (!isRecord(packageJson) || !isRecord(packageJson.dependencies)
  || typeof packageJson.dependencies["@solana/web3.js"] !== "string") {
  throw new Error("Missing pinned Solana web3.js version.");
}
const sdkVersion = packageJson.dependencies["@solana/web3.js"];
const postHeaders = { "content-type": "application/json", "solana-client": `js/${sdkVersion}` };
const preflightHeaders = Object.keys(postHeaders);

const usage = `Read-only Mainnet RPC preflight

To check the local profile without making network requests:
node --env-file=.env.mainnet-rehearsal.local --import tsx scripts/check-rehearsal-rpc.ts --config-only

The live and historical RPC checks use the app's public endpoints by default.
FM_REHEARSAL_LIVE_RPC and FM_REHEARSAL_ARCHIVE_RPC are optional preflight overrides.
Pass --address and --signature together to check older history.
node --import tsx scripts/check-rehearsal-rpc.ts --origin HTTPS_ORIGIN [--address PUBLIC_KEY --signature OLDER_TX_SIGNATURE [--before ADDRESS_HISTORY_CURSOR]]
`;

function secureUrl(input: string | undefined, label: string, protocol = "https:") {
  const scheme = protocol.slice(0, -1).toUpperCase();
  let url;
  try { url = new URL(input ?? ""); }
  catch { throw new Error(`${label} must be a valid ${scheme} URL.`); }
  if (url.protocol !== protocol || url.username || url.password || url.hash) {
    throw new Error(`${label} must use ${scheme} without login credentials or a fragment.`);
  }
  return url;
}

function siteOrigin(input: string | undefined) {
  const site = secureUrl(input, "Site origin");
  if (site.pathname !== "/" || site.search) throw new Error("Pass the HTTPS site origin without a path or query.");
  return site.origin;
}

async function checkLocalConfig() {
  const settings = [
    "VITE_FM_GENESIS_HASH", "FM_REHEARSAL_ORIGIN",
    "FM_REHEARSAL_TEST_WALLET", "FM_REHEARSAL_MAX_SPEND_LAMPORTS",
  ];
  const config = Object.fromEntries(settings.map((key) => [key, process.env[key]?.trim() ?? ""]));
  const missing = settings.filter((key) => !config[key]);
  if (missing.length) throw new Error(`Set these local rehearsal settings before checking the profile: ${missing.join(", ")}.`);
  if (config.VITE_FM_GENESIS_HASH !== MAINNET_GENESIS) {
    throw new Error("VITE_FM_GENESIS_HASH must pin Solana Mainnet.");
  }
  const origin = siteOrigin(config.FM_REHEARSAL_ORIGIN);
  secureUrl(process.env.VITE_FM_RPC_URL?.trim() || PUBLIC_LIVE_RPC, "Live RPC");
  if (process.env.VITE_FM_HISTORY_RPC_URL?.trim()) {
    secureUrl(process.env.VITE_FM_HISTORY_RPC_URL, "Archive RPC");
  }
  if (process.env.VITE_FM_RPC_WS_URL?.trim()) secureUrl(process.env.VITE_FM_RPC_WS_URL, "VITE_FM_RPC_WS_URL", "wss:");

  const rootId = process.env.VITE_FM_WORKSPACE_ROOT?.trim() ?? "";
  const owner = process.env.VITE_FM_WORKSPACE_OWNER?.trim() ?? "";
  if (Boolean(rootId) !== Boolean(owner)) {
    throw new Error("Set both VITE_FM_WORKSPACE_ROOT and VITE_FM_WORKSPACE_OWNER to read existing workspace links.");
  }
  const { PublicKey } = await import("@solana/web3.js");
  const feeRecipient = process.env.VITE_FM_SERVICE_FEE_RECIPIENT?.trim() ?? "";
  const feeOrigin = process.env.VITE_FM_UPLOAD_FEE_ORIGIN?.trim() ?? "";
  if (Boolean(feeRecipient) !== Boolean(feeOrigin) || (feeOrigin && feeOrigin !== origin)) {
    throw new Error("Set both VITE_FM_SERVICE_FEE_RECIPIENT and VITE_FM_UPLOAD_FEE_ORIGIN to rehearse a paid upload. The fee origin must match the dedicated HTTPS rehearsal origin.");
  }
  const addresses = {
    FM_REHEARSAL_TEST_WALLET: config.FM_REHEARSAL_TEST_WALLET ?? "",
    ...(owner ? { VITE_FM_WORKSPACE_OWNER: owner } : {}),
    ...(feeRecipient ? { VITE_FM_SERVICE_FEE_RECIPIENT: feeRecipient } : {}),
  };
  for (const [key, input] of Object.entries(addresses)) {
    try {
      const address = new PublicKey(input);
      if (address.equals(PublicKey.default) || address.toBase58() !== input) throw new Error("Noncanonical address");
    } catch { throw new Error(`${key} must be a public Solana address.`); }
  }
  let workspaceRootPda: string | undefined;
  if (rootId) {
    const [{ getDbRootPda }, { toSeedBytes }] = await Promise.all([
      import("@iqlabs-official/solana-sdk/contract"), import("@iqlabs-official/solana-sdk/utils"),
    ]);
    try { workspaceRootPda = getDbRootPda(toSeedBytes(rootId)).toBase58(); }
    catch { throw new Error("VITE_FM_WORKSPACE_ROOT must contain the original IQ database root ID."); }
  }
  const budget = config.FM_REHEARSAL_MAX_SPEND_LAMPORTS ?? "";
  if (!/^[1-9][0-9]{0,19}$/.test(budget) || BigInt(budget) > 18_446_744_073_709_551_615n) {
    throw new Error("FM_REHEARSAL_MAX_SPEND_LAMPORTS must be a positive whole number of lamports.");
  }
  console.log(JSON.stringify({ scope: "Local configuration only", origin, workspaceRootPda,
    paidUploads: Boolean(feeRecipient), maxSpendLamports: budget }, null, 2));
  console.log("Run the RPC preflight and review the archive publishing budget before a wallet rehearsal.");
}

async function checkedFetch(url: URL, options: RequestInit, label: string) {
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

function allowsOrigin(response: Response, origin: string) {
  const allowed = response.headers.get("access-control-allow-origin");
  return allowed === origin || allowed === "*";
}

async function checkCors(endpoint: URL, origin: string, label: string) {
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

async function rpc(endpoint: URL, origin: string, label: string, method: string, params: readonly unknown[] = []): Promise<unknown> {
  const request = `${label} ${method}`;
  const response = await checkedFetch(endpoint, {
    method: "POST", headers: { ...postHeaders, origin },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }, request);
  if (endpoint.origin !== origin && !allowsOrigin(response, origin)) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`${request} POST did not allow the site origin.`);
  }
  let body: unknown;
  try { body = await response.json(); }
  catch { throw new Error(`${request} did not return valid JSON.`); }
  if (isRecord(body) && Object.hasOwn(body, "error")) {
    const code = isRecord(body.error) ? body.error.code : undefined;
    throw new Error(`${request} returned an RPC error${Number.isSafeInteger(code) ? ` (${code})` : ""}.`);
  }
  if (!isRecord(body) || body.jsonrpc !== "2.0" || body.id !== 1 || !Object.hasOwn(body, "result")) {
    throw new Error(`${request} returned an invalid JSON-RPC response.`);
  }
  return body.result;
}

async function main() {
  let values;
  try {
    ({ values } = parseArgs({ options: {
      origin: { type: "string" }, address: { type: "string" }, signature: { type: "string" },
      before: { type: "string" }, "config-only": { type: "boolean" }, help: { type: "boolean" },
    } }));
  } catch { throw new Error("Unexpected command arguments. Use --help."); }
  if (values.help) { console.log(usage); return; }
  if (values["config-only"]) { await checkLocalConfig(); return; }
  const origin = siteOrigin(values.origin ?? process.env.FM_REHEARSAL_ORIGIN);
  const checkHistory = values.address !== undefined || values.signature !== undefined || values.before !== undefined;
  if (checkHistory) {
    if (!publicKey.test(values.address ?? "")) throw new Error("Pass the public history address with --address.");
    if (!signature.test(values.signature ?? "")) throw new Error("Pass an older confirmed transaction signature with --signature.");
    if (values.before !== undefined && !signature.test(values.before)) throw new Error("Pass a valid history cursor with --before.");
  }
  const live = secureUrl(process.env.FM_REHEARSAL_LIVE_RPC?.trim()
    || process.env.VITE_FM_RPC_URL?.trim() || PUBLIC_LIVE_RPC, "Live RPC");
  const liveAccess = await checkCors(live, origin, "Live RPC");
  if (await rpc(live, origin, "Live RPC", "getGenesisHash") !== MAINNET_GENESIS) {
    throw new Error("Live RPC genesis does not match Solana Mainnet.");
  }
  if (!checkHistory) {
    console.log(JSON.stringify({ scope: "Live Mainnet RPC transport", origin, liveAccess }, null, 2));
    return;
  }

  const archive = secureUrl(process.env.FM_REHEARSAL_ARCHIVE_RPC?.trim()
    || process.env.VITE_FM_HISTORY_RPC_URL?.trim() || PUBLIC_HISTORY_RPC, "Archive RPC");
  const archiveAccess = await checkCors(archive, origin, "Archive RPC");
  if (await rpc(archive, origin, "Archive RPC", "getGenesisHash") !== MAINNET_GENESIS) {
    throw new Error("Archive RPC genesis does not match Solana Mainnet.");
  }

  const tx = await rpc(archive, origin, "Archive RPC", "getTransaction", [values.signature, {
    encoding: "json", commitment: "confirmed", maxSupportedTransactionVersion: 1,
  }]);
  if (!isRecord(tx) || !isRecord(tx.meta) || tx.meta.err !== null
      || !isRecord(tx.transaction) || !isUnknownArray(tx.transaction.signatures)
      || tx.transaction.signatures[0] !== values.signature
      || typeof tx.slot !== "number" || !Number.isSafeInteger(tx.slot) || tx.slot < 0) {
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
    if (!isUnknownArray(page) || page.length === 0 || page.length > pageSize) {
      throw new Error(`Archive RPC did not return a usable address history page ${index + 1}. Choose an address with more history at this cursor.`);
    }
    const slots: number[] = [];
    let lastSignature = before;
    for (const entry of page) {
      if (!isRecord(entry)) throw new Error("Archive RPC returned an invalid history row.");
      const error = entry.err;
      const validError = error === null || typeof error === "string"
        || (typeof error === "object" && !Array.isArray(error));
      if (typeof entry?.signature !== "string" || !signature.test(entry.signature) || entry.signature === before
          || seen.has(entry.signature) || typeof entry.slot !== "number" || !Number.isSafeInteger(entry.slot) || entry.slot < 0 || entry.slot > lastSlot
          || !validError || (entry.memo !== null && typeof entry.memo !== "string")
          || (entry.blockTime != null && !Number.isSafeInteger(entry.blockTime))) {
        throw new Error(`Archive RPC returned invalid pagination or rows on address history page ${index + 1}.`);
      }
      seen.add(entry.signature);
      lastSlot = entry.slot;
      slots.push(entry.slot);
      lastSignature = entry.signature;
    }
    pageSlots.push(slots);
    before = lastSignature;
  }

  console.log(JSON.stringify({
    scope: "Read-only RPC transport and sampled history",
    origin, mainnetGenesis: MAINNET_GENESIS,
    liveAccess, archiveAccess,
    archiveTransactionSlot: tx.slot,
    archiveTransactionBlockTime: Number.isSafeInteger(tx.blockTime) ? tx.blockTime : null,
    archiveAddressPageSlots: pageSlots,
  }, null, 2));
  console.log("Open the sampled archive in the browser from the intended origin to verify recovery.");
}

try { await main(); }
catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
