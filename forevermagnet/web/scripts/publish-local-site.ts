import { isRecord } from "../app/validation.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { Connection, Keypair } from "@solana/web3.js";
import iq from "@iqlabs-official/solana-sdk";

interface SiteAsset { path: string; type: string; bytes: Buffer }
interface SiteObject { filename: string; type: string; data: string }
type TransactionProfile = Pick<typeof iq.utils.LEGACY_TX_PROFILE, "version" | "chunkSize" | "inlineMaxBytes">;

const rpc = "http://127.0.0.1:19109";
const wsEndpoint = "ws://127.0.0.1:19110";
const siteIndex = "index.html";
const signaturePattern = /^[1-9A-HJ-NP-Za-km-z]{80,88}$/;
const requiredFiles = [siteIndex, "compression-worker.js", "forevermagnet-codec.wasm.gz", "skill.md"];
const contentTypes: Readonly<Record<string, string>> = {
  ".html": "text/html", ".css": "text/css", ".js": "application/javascript",
  ".gz": "application/octet-stream", ".ico": "image/x-icon", ".png": "image/png", ".svg": "image/svg+xml",
  ".webp": "image/webp", ".woff2": "font/woff2", ".json": "application/json", ".md": "application/octet-stream",
  ".txt": "text/plain",
};

async function readExport(directory: string, directoryPrefix = ""): Promise<SiteAsset[]> {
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

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const dataUrl = (bytes: Buffer, type: string) => `data:${type};base64,${bytes.toString("base64")}`;

function assetObject(file: SiteAsset, gitTree: boolean): SiteObject {
  return gitTree
    ? { filename: `iqgit-blob:${file.path}`, type: "application/octet-stream", data: file.bytes.toString("base64") }
    : { filename: file.path, type: file.type, data: dataUrl(file.bytes, file.type) };
}

function transactionPlan(files: readonly SiteAsset[], profile: TransactionProfile, gitTree: boolean) {
  const entries = files.map((file) => {
    const { path, bytes } = file;
    const { filename, type, data } = assetObject(file, gitTree);
    const chunks = Math.ceil(data.length / profile.chunkSize);
    const metadata = JSON.stringify({ filetype: type, method: 0, filename, total_chunks: chunks, data });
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

function checkExport(files: readonly SiteAsset[], gitTree: boolean) {
  for (const path of requiredFiles) assert(files.some((file) => file.path === path), `Missing ${path}`);
  if (gitTree) {
    const config = files.find((file) => file.path === "iqpages.json");
    assert(config, "Missing iqpages.json in the static export");
    const pages: unknown = JSON.parse(config.bytes.toString("utf8"));
    assert(isRecord(pages) && pages.entry === siteIndex, "Unexpected IQ Git Pages entry file");
  }
  const index = files.find((file) => file.path === siteIndex);
  assert(index, "Missing site index");
  const html = index.bytes.toString("utf8");
  const localHtml = html.replace(/<link\b[^>]*\brel="canonical"[^>]*>/gi, "");
  const assets = [...localHtml.matchAll(/\b(?:src|href)="([^"]+)"/g)].flatMap((match) => match[1] === undefined ? [] : [match[1]]);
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
  const body: unknown = await response.json();
  assert(response.ok && isRecord(body) && body.result, "Expected a local Surfpool RPC");
}

async function fund(connection: Connection, signer: Keypair) {
  const signature = await connection.requestAirdrop(signer.publicKey, 2_000_000_000);
  for (let attempt = 0; attempt < 60; attempt++) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    assert(!status?.err, "Local airdrop failed");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await sleep(250);
  }
  throw new Error("Local airdrop confirmation timed out");
}

async function gatewayRequest(url: string, timeout = 90_000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: "error" });
  if (!response.ok) throw new Error(`Gateway returned HTTP ${response.status} for ${url}: ${(await response.text()).slice(0, 300)}`);
  return response;
}

async function readSite(gateway: string, signature: string) {
  assert.match(signature, signaturePattern);
  const base = gateway + "/site/" + signature + "/";
  const manifest: unknown = await (await gatewayRequest(base + "manifest")).json();
  assert(isRecord(manifest), "Invalid gateway site manifest");
  assert.equal(manifest.manifestSig, signature);
  assert.equal(manifest.indexPath, siteIndex);
  assert(isRecord(manifest.files),
    "Invalid gateway site manifest");
  return { base, files: manifest.files };
}

async function matchesAsset(base: string, { path, type, bytes }: SiteAsset) {
  const response = await gatewayRequest(path === siteIndex ? base : base + path);
  return response.headers.get("Content-Type")?.split(";")[0] === type
    && Buffer.from(await response.arrayBuffer()).equals(bytes);
}

function siteManifest(files: readonly SiteAsset[], ids: Record<string, string>, gitTree: boolean) {
  const paths = Object.fromEntries(files.filter(({ path }) => ids[path]).map(({ path, bytes }) => [
    path, gitTree ? { txId: ids[path], hash: sha256(bytes) } : { id: ids[path] },
  ]));
  return gitTree ? paths : { index: { path: siteIndex }, paths };
}

async function publish(connection: Connection, signer: Keypair, { filename, type, data }: SiteObject) {
  console.error(`Inscribing ${filename} (${data.length} encoded characters)`);
  let next = 25;
  const signature = await iq.writer.codeIn({ connection, signer }, data, filename, 0, type, (progress) => {
    if (progress < next) return;
    console.error(`  ${filename} ${progress}%`);
    next = (Math.floor(progress / 25) + 1) * 25;
  }, "medium");
  assert.match(signature, signaturePattern);
  return signature;
}

async function main() {
  const { values } = parseArgs({
    options: { help: { type: "boolean" }, plan: { type: "boolean" }, dist: { type: "string" },
      "gateway-port": { type: "string", default: "19112" }, report: { type: "string" },
      verify: { type: "string" }, reuse: { type: "string" }, "git-tree": { type: "boolean" } },
  });
  if (values.help) {
    console.log("Usage: node --import tsx scripts/publish-local-site.ts [--plan | --verify SIGNATURE | --reuse SIGNATURE] [--git-tree] [--dist DIRECTORY] [--gateway-port 19112] [--report PATH]");
    return;
  }
  assert([values.plan, values.verify, values.reuse].filter(Boolean).length <= 1,
    "Use only one of --plan, --verify, or --reuse");
  const directory = values.dist ? resolve(values.dist) : fileURLToPath(new URL("../dist", import.meta.url));
  const files = await readExport(directory);
  const gitTree = Boolean(values["git-tree"]);
  checkExport(files, gitTree);
  if (values.plan) {
    console.log(JSON.stringify(transactionPlan(files, iq.utils.LEGACY_TX_PROFILE, gitTree), null, 2));
    return;
  }

  const port = Number(values["gateway-port"]);
  assert(Number.isInteger(port) && port > 0 && port <= 65_535, "Invalid gateway port");
  const gateway = `http://127.0.0.1:${port}`;
  await gatewayRequest(gateway + "/health", 8_000);
  let signature = values.verify;
  let plan = transactionPlan(files, iq.utils.LEGACY_TX_PROFILE, gitTree);
  const ids: Record<string, string> = Object.create(null);
  const reused = [];
  if (signature === undefined) {
    await ensureSurfpool();
    process.env.FRESH_RPC_URL = rpc;
    process.env.RECENT_RPC_URL = rpc;
    iq.setRpcUrl(rpc);
    const connection = new Connection(rpc, { commitment: "confirmed", wsEndpoint });
    const signer = Keypair.generate();
    plan = transactionPlan(files, await iq.utils.resolveTxProfile(connection, signer), gitTree);
    const previous = values.reuse ? await readSite(gateway, values.reuse) : null;
    if (previous) {
      for (const file of files) {
        const id = previous.files[file.path];
        if (typeof id === "string" && signaturePattern.test(id) && await matchesAsset(previous.base, file)) {
          ids[file.path] = id;
          reused.push(file.path);
        }
      }
    }
    const writes = plan.assets.reduce((sum, asset) => sum + (ids[asset.path] ? 0 : asset.transactions), 0);
    console.error(`Static export needs ${writes} ${plan.profile} asset transactions, plus the manifest and wallet setup. Reusing ${reused.length} assets.`);
    await fund(connection, signer);
    for (const file of files) {
      if (ids[file.path]) continue;
      ids[file.path] = await publish(connection, signer, assetObject(file, gitTree));
    }
    const manifestJson = Buffer.from(JSON.stringify(siteManifest(files, ids, gitTree)));
    signature = await publish(connection, signer, {
      filename: "site-manifest.json", type: "application/json", data: dataUrl(manifestJson, "application/json"),
    });
  }
  assert.match(signature, signaturePattern);
  const siteUrl = gateway + "/site/" + signature + "/";
  console.error(`Checking the local IQ Gateway site at ${siteUrl}`);
  const evidence = { siteUrl, signature, plan, manifest: siteManifest(files, ids, gitTree), reused, verified: false };
  const saveReport = async () => {
    if (values.report) await writeFile(resolve(values.report), JSON.stringify(evidence, null, 2) + "\n");
  };
  await saveReport();

  const served = await readSite(gateway, signature);
  assert.deepEqual(Object.keys(served.files).sort(), files.map((file) => file.path).sort());
  for (const file of files) {
    const id = served.files[file.path];
    assert(typeof id === "string" && signaturePattern.test(id), `Invalid asset inscription for ${file.path}`);
    if (values.verify) ids[file.path] = id;
    assert.equal(id, ids[file.path], `Manifest differs for ${file.path}`);
    assert(await matchesAsset(served.base, file), `Gateway type or bytes differ for ${file.path}`);
  }
  evidence.manifest = siteManifest(files, ids, gitTree);

  evidence.verified = true;
  await saveReport();
  console.log(JSON.stringify(evidence, null, 2));
}

await main();
