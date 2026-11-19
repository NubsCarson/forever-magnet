import { Buffer } from "buffer";

export const API = (import.meta.env?.VITE_FM_API_URL || "").replace(/\/+$/, "");
export const RPC_URL = import.meta.env?.VITE_FM_RPC_URL || "";
export const RPC_WS_URL = import.meta.env?.VITE_FM_RPC_WS_URL || "";
export const GENESIS_HASH = (import.meta.env?.VITE_FM_GENESIS_HASH || "").trim();
const HISTORY_RPC_URL = (import.meta.env?.VITE_FM_HISTORY_RPC_URL || "").trim();

export function isLoopback(host) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(host);
}

function checkedEndpoint(value, websocket = false) {
  let endpoint;
  try { endpoint = new URL(value); }
  catch { throw new Error("A valid Solana RPC endpoint is required."); }
  const secure = websocket ? "wss:" : "https:";
  const local = websocket ? "ws:" : "http:";
  if (endpoint.protocol !== secure && !(isLoopback(endpoint.hostname) && endpoint.protocol === local)) {
    throw new Error("The Solana RPC must use HTTPS, with WSS for a configured WebSocket.");
  }
  return endpoint.href;
}

export async function connectArchiveRpc(signal, endpoint = RPC_URL) {
  const rpc = checkedEndpoint(endpoint);
  const wsEndpoint = endpoint === RPC_URL && RPC_WS_URL ? checkedEndpoint(RPC_WS_URL, true) : undefined;
  // The Code-In SDK uses Buffer in code shared with its Node build.
  globalThis.Buffer ??= Buffer;
  const { Connection } = await import("@solana/web3.js");
  signal.throwIfAborted();
  return new Connection(rpc, {
    commitment: "confirmed", wsEndpoint,
    fetch: (url, options) => fetch(url, {
      ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    }),
  });
}

export async function connectHistoryRpc(primary, signal) {
  if (!HISTORY_RPC_URL || checkedEndpoint(HISTORY_RPC_URL) === primary.rpcEndpoint) return null;
  const history = await connectArchiveRpc(signal, HISTORY_RPC_URL);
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
      return { kind: "external" };
    }
  }

  const relative = /^(?:\?(?=.)|\/(?!\/))/.test(input) && !/[\\\x00-\x1f\x7f]/.test(input);
  const url = relative ? new URL(input, "https://forever-seed.invalid/") : webUrl(input);
  if (url) {
    const route = url.pathname.match(/^\/api\/seed\/([^/]+)(?:\/(?:torrent|file(?:\/.*)?))?\/?$/);
    const id = route?.[1] ?? url.pathname.match(/^\/announce\/([^/]+)\/?$/)?.[1];
    if (validSignature(id)) return { kind: "archive", id };
    if (/\.torrent$/i.test(url.pathname)) return { kind: "external" };
    const ids = url.searchParams.getAll("id");
    if (ids.length === 1 && validSignature(ids[0])) return { kind: "archive", id: ids[0] };
  }

  throw new Error("Enter an IQ inscription signature, Forever Seed share link, magnet link, or .torrent URL.");
}

export function size(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}
