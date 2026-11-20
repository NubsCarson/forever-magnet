// Modified for Forever Magnet. See the repository NOTICE.
import { Buffer } from "buffer";

export const appEnvironment = import.meta.env ?? globalThis.process?.env ?? {};
export const GENESIS_HASH = (appEnvironment.VITE_FM_GENESIS_HASH || "").trim();
const mainnet = GENESIS_HASH === "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
export const DEFAULT_CONNECTION_SETTINGS = Object.freeze({
  rpc: (appEnvironment.VITE_FM_RPC_URL || "").trim(),
  websocket: (appEnvironment.VITE_FM_RPC_WS_URL || "").trim(),
  archive: (appEnvironment.VITE_FM_HISTORY_RPC_URL || "").trim(),
  gateway: (appEnvironment.VITE_FM_GATEWAY_URL ?? (mainnet ? "https://gateway.iqlabs.dev" : "")).trim().replace(/\/+$/, ""),
  fallbacks: Object.freeze([]),
});
const basePath = typeof document === "undefined" ? "" : new URL(".", document.baseURI).pathname;
const SETTINGS_KEY = `forever-seed:connections:v1:${GENESIS_HASH || "read-only"}:${basePath}`;

export let connectionSettings = loadConnectionSettings();
export let RPC_URL = connectionSettings.rpc;
export let WALLET_WRITES_ENABLED = Boolean(RPC_URL && GENESIS_HASH);

function isLoopback(host) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(host);
}

function checkedEndpoint(value, label = "Solana RPC", websocket = false) {
  let endpoint;
  try { endpoint = new URL(value); }
  catch { throw new Error(`Enter a valid ${label} URL.`); }
  const secure = websocket ? "wss:" : "https:";
  const local = websocket ? "ws:" : "http:";
  if ((endpoint.protocol !== secure && !(isLoopback(endpoint.hostname) && endpoint.protocol === local))
      || endpoint.username || endpoint.password || endpoint.hash) {
    throw new Error(`${label} requires ${secure.slice(0, -1).toUpperCase()} or a loopback URL, without login credentials or a fragment.`);
  }
  return endpoint.href;
}

function normalizeConnectionSettings(settings) {
  const value = (key) => typeof settings?.[key] === "string" ? settings[key].trim() : "";
  const rpc = value("rpc");
  const websocket = value("websocket");
  const archive = value("archive");
  const gateway = value("gateway");
  const primary = gateway ? gatewayOrigin(gateway) : "";
  const savedFallbacks = Array.isArray(settings?.fallbacks) ? settings.fallbacks : [];
  const fallbacks = savedFallbacks.map(gatewayOrigin).filter((url) => url !== primary);
  return Object.freeze({
    rpc: checkedEndpoint(rpc),
    websocket: websocket ? checkedEndpoint(websocket, "Solana WebSocket", true) : "",
    archive: archive ? checkedEndpoint(archive, "Archive RPC") : "",
    gateway: primary,
    fallbacks: Object.freeze([...new Set(fallbacks)]),
  });
}

export function gatewayOrigin(value) {
  const gateway = new URL(checkedEndpoint(value, "IQ Gateway"));
  if (gateway.search) throw new Error("Enter a gateway URL without a query string.");
  return gateway.href.replace(/\/+$/, "");
}

export function webSeedGateway(value = connectionSettings.gateway || appEnvironment.VITE_FM_WEB_SEED_GATEWAY_URL) {
  if (!value?.trim()) throw new Error("Set an IQ Gateway in Tools → Settings to use a web seed.");
  return gatewayOrigin(value.trim());
}

export async function readGateway(path, byteLimit, signal, accept) {
  for (const gateway of [connectionSettings.gateway, ...connectionSettings.fallbacks].filter(Boolean)) {
    signal.throwIfAborted();
    try {
      const response = await fetch(gateway + path, {
        credentials: "omit", redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
      });
      if (!response.body) continue;
      const reader = response.body.getReader();
      try {
        if (!response.ok || Number(response.headers.get("content-length")) > byteLimit) continue;
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let length = 0;
        let json = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > byteLimit) break;
          json += decoder.decode(value, { stream: true });
        }
        if (length <= byteLimit) {
          const result = await accept(JSON.parse(json + decoder.decode()));
          if (result != null) return result;
        }
      } finally { void reader.cancel().catch(() => {}); }
    } catch { signal.throwIfAborted(); }
  }
  return null;
}

export function seedPeerOrigin() {
  const value = appEnvironment.VITE_FM_SEED_PEER_URL?.trim();
  if (!value) return "";
  const peer = new URL(checkedEndpoint(value, "BitTorrent peer"));
  if (peer.pathname !== "/" || peer.search) throw new Error("Configure a BitTorrent peer origin without a path or query.");
  return peer.origin;
}

export function localTorrentOrigin() {
  const peer = seedPeerOrigin();
  return peer && isLoopback(new URL(peer).hostname) && isLoopback(window.location.hostname) ? peer : "";
}

function loadConnectionSettings() {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) return normalizeConnectionSettings(JSON.parse(saved));
  } catch { /* An unavailable store or an invalid override falls back to the site's settings. */ }
  return DEFAULT_CONNECTION_SETTINGS;
}

export async function validateConnectionSettings(settings, signal) {
  const candidate = normalizeConnectionSettings(settings);
  const primary = await connectArchiveRpc(signal, candidate.rpc);
  let genesis;
  try { genesis = await primary.getGenesisHash(); }
  catch (cause) {
    signal.throwIfAborted();
    throw new Error("Could not reach the Solana RPC. Check the URL and browser access.", { cause });
  }
  if (typeof genesis !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(genesis)
      || (GENESIS_HASH && GENESIS_HASH !== genesis)) {
    throw new Error("The Solana RPC does not match this site's network.");
  }
  if (candidate.archive && candidate.archive !== primary.rpcEndpoint) {
    const archive = await connectArchiveRpc(signal, candidate.archive);
    let archiveGenesis;
    try { archiveGenesis = await archive.getGenesisHash(); }
    catch (cause) {
      signal.throwIfAborted();
      throw new Error("The archive RPC must be reachable and report its network genesis hash.", { cause });
    }
    if (archiveGenesis !== genesis) throw new Error("The archive RPC is on a different Solana network.");
  }
  const gateways = [candidate.gateway, ...candidate.fallbacks].filter(Boolean);
  if (gateways.length) {
    try {
      await Promise.any(gateways.map(async (gateway) => {
        const health = await fetch(`${gateway}/health`, {
          credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        });
        await health.body?.cancel().catch(() => {});
        if (!health.ok) throw new Error(`HTTP ${health.status}`);
      }));
    } catch (cause) {
      signal.throwIfAborted();
      throw new Error("Could not reach any configured IQ Gateway health endpoint.", { cause });
    }
  }
  signal.throwIfAborted();
  return candidate;
}

export function applyConnectionSettings(settings) {
  connectionSettings = settings;
  RPC_URL = settings.rpc;
  WALLET_WRITES_ENABLED = Boolean(RPC_URL && GENESIS_HASH);
  try {
    if (settings === DEFAULT_CONNECTION_SETTINGS) localStorage.removeItem(SETTINGS_KEY);
    else localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch { return false; }
}

export async function connectArchiveRpc(signal, endpoint = connectionSettings.rpc) {
  const rpc = checkedEndpoint(endpoint);
  const { websocket } = connectionSettings;
  const wsEndpoint = endpoint === RPC_URL && websocket ? checkedEndpoint(websocket, "Solana WebSocket", true) : undefined;
  // The Code-In SDK uses Buffer in code shared with its Node build.
  globalThis.Buffer ??= Buffer;
  const { Connection } = await import("@solana/web3.js");
  signal.throwIfAborted();
  return new Connection(rpc, {
    commitment: "confirmed", wsEndpoint,
    fetch: (url, options) => fetch(url, {
      ...options, credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    }),
  });
}

export async function connectHistoryRpc(primary, signal) {
  const { archive } = connectionSettings;
  if (!archive || checkedEndpoint(archive, "Archive RPC") === primary.rpcEndpoint) return null;
  const history = await connectArchiveRpc(signal, archive);
  const [expected, observed] = await Promise.all([GENESIS_HASH || primary.getGenesisHash(), history.getGenesisHash()]);
  signal.throwIfAborted();
  if (expected !== observed) throw new Error("The archive RPC is on a different Solana network.");
  return history;
}

export function validSignature(value) {
  return typeof value === "string" && value.length >= 64 && value.length <= 88
    && !/[^1-9A-HJ-NP-Za-km-z]/.test(value);
}

function webUrl(value) {
  if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\\\x00-\x1f\x7f]/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function v1InfoHash(topic) {
  const [, hash] = /^urn:btih:([a-f\d]{40}|[a-z2-7]{32})$/i.exec(topic) ?? [];
  if (!hash) return null;
  if (hash.length === 40) return hash.toLowerCase();

  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let pending = 0;
  let hex = "";
  for (const letter of hash.toUpperCase()) {
    pending = (pending << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      hex += ((pending >> bits) & 0xff).toString(16).padStart(2, "0");
    }
  }
  return hex;
}

export function parseArchiveInput(value) {
  const input = typeof value === "string" ? value.trim() : "";
  if (validSignature(input)) return { kind: "archive", id: input };
  if (/^[a-f\d]{40}$/i.test(input)) return { kind: "catalog", infoHash: input.toLowerCase() };

  if (/^magnet:\?/i.test(input) && !/[\x00-\x1f\x7f]/.test(input)) {
    const url = new URL(input);
    const topics = url.searchParams.getAll("xt");
    const hashes = new Set(topics.map(v1InfoHash).filter(Boolean));
    if (hashes.size || topics.some((topic) => /^urn:btmh:1220[a-f\d]{64}$/i.test(topic))) {
      const hints = new Set();
      const routes = [["ws", /^\/api\/seed\/([^/]+)\/file\/?$/], ["tr", /^\/announce\/([^/]+)\/?$/]];
      for (const [key, path] of routes) {
        for (const link of url.searchParams.getAll(key)) {
          const id = webUrl(link)?.pathname.match(path)?.[1];
          if (validSignature(id)) hints.add(id);
        }
      }
      if (hashes.size === 1 && hints.size === 1) {
        return { kind: "archive", id: [...hints][0], expectedHash: [...hashes][0] };
      }
      if (hashes.size === 1) return { kind: "catalog", infoHash: [...hashes][0] };
      return { kind: "external" };
    }
  }

  const relative = /^(?:\?(?=.)|\/(?!\/))/.test(input) && !/[\\\x00-\x1f\x7f]/.test(input);
  const url = relative ? new URL(input, "https://forever-magnet.invalid/") : webUrl(input);
  if (url) {
    const route = url.pathname.match(/^\/api\/seed\/([^/]+)(?:\/(?:torrent|file(?:\/.*)?))?\/?$/);
    const id = route?.[1] ?? url.pathname.match(/^\/announce\/([^/]+)\/?$/)?.[1];
    if (validSignature(id)) return { kind: "archive", id };
    if (/\.torrent$/i.test(url.pathname)) return { kind: "external" };
    const ids = url.searchParams.getAll("id");
    if (ids.length === 1 && validSignature(ids[0])) return { kind: "archive", id: ids[0] };
  }

  throw new Error("Enter an archive link, IQ inscription signature, v1 magnet, or v1 infohash.");
}

export function size(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}
