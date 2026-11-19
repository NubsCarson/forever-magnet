import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Connection, Keypair } from "@solana/web3.js";
import iq from "@iqlabs-official/solana-sdk";

const rpc = "http://127.0.0.1:19109";
const wsEndpoint = "ws://127.0.0.1:19110";
const siteIndex = "index.html";
const requiredFiles = [siteIndex, "compression-worker.js", "forevermagnet-codec.wasm.gz"];
const contentTypes = {
  ".html": "text/html", ".css": "text/css", ".js": "application/javascript",
  ".gz": "application/octet-stream", ".png": "image/png", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json",
};

async function readExport(directory, directoryPrefix = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const filename = join(directory, entry.name);
    const path = directoryPrefix + entry.name;
    assert(/^[a-z0-9._/-]+$/i.test(path), `Unsupported web asset path: ${path}`);
    if (entry.isDirectory()) {
      files.push(...await readExport(filename, path + "/"));
    } else {
      assert(entry.isFile(), `Expected a regular web asset at ${path}`);
      const type = contentTypes[extname(path).toLowerCase()];
      assert(type, `Unsupported web asset type: ${path}`);
      files.push({ path, type, bytes: await readFile(filename) });
    }
  }
  return files;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const dataUrl = (bytes, type) => `data:${type};base64,${bytes.toString("base64")}`;

function transactionPlan(files, profile) {
  const entries = files.map(({ path, type, bytes }) => {
    const data = dataUrl(bytes, type);
    const chunks = Math.ceil(data.length / profile.chunkSize);
    const metadata = JSON.stringify({ filetype: type, method: 0, filename: path, total_chunks: chunks, data });
    const inline = chunks === 1 && Buffer.byteLength(metadata) <= profile.inlineMaxBytes;
    return { path, bytes: bytes.length, sha256: sha256(bytes), transactions: inline ? 1 : chunks + 1 };
  });
  return {
    profile: profile.version,
    assets: entries,
    assetBytes: entries.reduce((sum, entry) => sum + entry.bytes, 0),
    assetTransactions: entries.reduce((sum, entry) => sum + entry.transactions, 0),
  };
}

function checkExport(files) {
  for (const path of requiredFiles) assert(files.some((file) => file.path === path), `Missing ${path}`);
  const html = files.find((file) => file.path === siteIndex).bytes.toString("utf8");
  const assets = [...html.matchAll(/\b(?:src|href)="([^"]+)"/g)].map((match) => match[1]);
  assert(assets.some((path) => path.startsWith("./") && path.endsWith(".js")), "Missing relative JavaScript entry");
  for (const path of assets) {
    assert(path.startsWith("./") && files.some((file) => file.path === path.slice(2)),
      `Index asset must resolve within its own manifest: ${path}`);
  }
}

async function ensureSurfpool() {
  const response = await fetch(rpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "surfnet_getSurfnetInfo" }),
    signal: AbortSignal.timeout(8_000),
    redirect: "error",
  });
  assert(response.ok && (await response.json()).result, "Expected a local Surfpool RPC");
}

async function fund(connection, signer) {
  const signature = await connection.requestAirdrop(signer.publicKey, 2_000_000_000);
  for (let attempt = 0; attempt < 60; attempt++) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    assert(!status?.err, "Local airdrop failed");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await sleep(250);
  }
  throw new Error("Local airdrop confirmation timed out");
}

async function gatewayRequest(url, timeout = 90_000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error" });
  if (!response.ok) throw new Error(`Gateway returned HTTP ${response.status} for ${url}: ${(await response.text()).slice(0, 300)}`);
  return response;
}

async function publish(connection, signer, path, type, bytes) {
  console.error(`Inscribing ${path} (${bytes.length} bytes)`);
  let next = 25;
  const signature = await iq.writer.codeIn({ connection, signer }, dataUrl(bytes, type), path, 0, type, (progress) => {
    if (progress < next) return;
    console.error(`  ${path} ${progress}%`);
    next = (Math.floor(progress / 25) + 1) * 25;
  }, "medium");
  assert.match(signature, /^[1-9A-HJ-NP-Za-km-z]{80,88}$/);
  return signature;
}

async function main() {
  const { values } = parseArgs({
    options: { help: { type: "boolean" }, plan: { type: "boolean" }, dist: { type: "string" },
      "gateway-port": { type: "string", default: "19112" }, report: { type: "string" },
      verify: { type: "string" } },
  });
  if (values.help) {
    console.log("Usage: node scripts/publish-local-site.mjs [--plan | --verify SIGNATURE] [--dist DIRECTORY] [--gateway-port 19112] [--report PATH]");
    return;
  }
  const directory = values.dist ? resolve(values.dist) : fileURLToPath(new URL("../dist", import.meta.url));
  const files = await readExport(directory);
  checkExport(files);
  if (values.plan) {
    console.log(JSON.stringify(transactionPlan(files, iq.utils.LEGACY_TX_PROFILE), null, 2));
    return;
  }

  const port = Number(values["gateway-port"]);
  assert(Number.isInteger(port) && port > 0 && port <= 65_535, "Invalid gateway port");
  const gateway = `http://127.0.0.1:${port}`;
  await gatewayRequest(gateway + "/health", 8_000);
  let signature = values.verify;
  let plan = transactionPlan(files, iq.utils.LEGACY_TX_PROFILE);
  const paths = Object.create(null);
  if (signature === undefined) {
    await ensureSurfpool();
    process.env.FRESH_RPC_URL = rpc;
    process.env.RECENT_RPC_URL = rpc;
    iq.setRpcUrl(rpc);
    const connection = new Connection(rpc, { commitment: "confirmed", wsEndpoint });
    const signer = Keypair.generate();
    plan = transactionPlan(files, await iq.utils.resolveTxProfile(connection, signer));
    console.error(`Static export needs ${plan.assetTransactions} ${plan.profile} asset transactions, plus the manifest and wallet setup`);
    await fund(connection, signer);
    for (const file of files) {
      paths[file.path] = { id: await publish(connection, signer, file.path, file.type, file.bytes) };
    }
    const manifestJson = JSON.stringify({ index: { path: siteIndex }, paths });
    signature = await publish(connection, signer, "site-manifest.json", "application/json", Buffer.from(manifestJson));
  }
  assert.match(signature, /^[1-9A-HJ-NP-Za-km-z]{80,88}$/);
  const siteUrl = gateway + "/site/" + signature + "/";
  console.error(`Checking the local IQ Gateway site at ${siteUrl}`);
  const manifest = { index: { path: siteIndex }, paths };
  const evidence = { siteUrl, signature, plan, manifest, verified: false };
  const saveReport = async () => {
    if (values.report) await writeFile(resolve(values.report), JSON.stringify(evidence, null, 2) + "\n");
  };
  await saveReport();

  const normalized = await (await gatewayRequest(siteUrl + "manifest")).json();
  assert.equal(normalized.manifestSig, signature);
  assert.equal(normalized.indexPath, siteIndex);
  assert.deepEqual(Object.keys(normalized.files).sort(), files.map((file) => file.path).sort());
  for (const { path, bytes, type } of files) {
    if (values.verify) paths[path] = { id: normalized.files[path] };
    assert.equal(normalized.files[path], paths[path].id, `Manifest differs for ${path}`);
    const response = await gatewayRequest(path === siteIndex ? siteUrl : siteUrl + path);
    assert.equal(response.headers.get("Content-Type")?.split(";")[0], type, `Wrong content type for ${path}`);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, `Gateway bytes differ for ${path}`);
  }

  evidence.verified = true;
  await saveReport();
  console.log(JSON.stringify(evidence, null, 2));
}

await main();
