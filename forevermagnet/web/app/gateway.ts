import { MAINNET_GENESIS, PUBLIC_HISTORY_RPC, PUBLIC_LIVE_RPC } from "./mainnet-rpc.ts";
// Modified for Forever Magnet. See the repository NOTICE.
import type { Connection } from "@solana/web3.js";
import { isRecord, isUnknownArray } from "./validation.ts";
import { Buffer } from "buffer";

function trimTrailingSlash(value: string) {
  return value.trim().replace(/\/+$/, "");
}

export function resolveDefaultTpuRelayUrl(gateway: string, explicit?: string): string {
  if (explicit !== undefined) {
    const trimmed = trimTrailingSlash(explicit);
    if (!trimmed || /^(?:off|none|false|0)$/i.test(trimmed)) return "";
    return trimmed;
  }
  if (trimTrailingSlash(gateway) === DEFAULT_MAINNET_GATEWAY) {
    return `${DEFAULT_MAINNET_GATEWAY}/tpu/blast`;
  }
  return "";
}

export interface ConnectionSettings {
  readonly rpc: string;
  readonly websocket: string;
  readonly archive: string;
  readonly gateway: string;
  readonly fallbacks: readonly string[];
  readonly customGateway?: boolean;
  readonly tpuRelayUrl?: string;
}

type SolanaSignature = string & { readonly __solanaSignature: unique symbol };

export type ArchiveInput =
  | { kind: "archive"; id: string; expectedHash?: string }
  | { kind: "catalog"; infoHash: string }
  | { kind: "external" };

export function installBuffer() {
  // The IQ SDK uses the global Buffer in both runtimes.
  const host: { Buffer?: typeof Buffer } = globalThis;
  host.Buffer ??= Buffer;
}

export const appEnvironment: Pick<ImportMetaEnv, Extract<keyof ImportMetaEnv, `VITE_FM_${string}`>> = import.meta.env ?? globalThis.process?.env ?? {};
export const STREAMED_WEB_SEEDS_ENABLED = appEnvironment.VITE_FM_STREAMED_WEB_SEEDS === "1";
export const DONATION_ADDRESS = (appEnvironment.VITE_FM_DONATION_ADDRESS ?? "").trim();
export const GENESIS_HASH = (appEnvironment.VITE_FM_GENESIS_HASH || "").trim();
export const surfpoolWalletEnabled = typeof __FM_SURFPOOL_WALLET__ !== "undefined" && __FM_SURFPOOL_WALLET__
  && typeof window !== "undefined" && window.location.origin === "http://127.0.0.1:19114";
const mainnet = GENESIS_HASH === MAINNET_GENESIS;
export const DEFAULT_MAINNET_GATEWAY = "https://gateway.solanainternet.com";
export const DEFAULT_MAINNET_FALLBACK_GATEWAY = "https://gateway.iqlabs.dev";
export const DEFAULT_WEIGHTS_URL = "https://weights.sol.site";
export const WEIGHTS_URL = trimTrailingSlash(appEnvironment.VITE_FM_WEIGHTS_URL ?? DEFAULT_WEIGHTS_URL);

export function weightsRunUrl(name: string, sourceSig?: string): string | null {
  if (!WEIGHTS_URL || !sourceSig || !/\.gguf$/i.test(name.trim())) return null;
  return `${WEIGHTS_URL}/?sig=${encodeURIComponent(sourceSig)}`;
}
export const DEFAULT_WEB_SEED_GATEWAY = trimTrailingSlash(appEnvironment.VITE_FM_WEB_SEED_GATEWAY_URL ?? "");
const defaultGateway = trimTrailingSlash(appEnvironment.VITE_FM_GATEWAY_URL ?? (mainnet ? DEFAULT_MAINNET_GATEWAY : ""));
const defaultTpuRelayUrl = resolveDefaultTpuRelayUrl(defaultGateway, appEnvironment.VITE_FM_TPU_RELAY_URL);
export const DEFAULT_CONNECTION_SETTINGS: ConnectionSettings = Object.freeze({
  rpc: appEnvironment.VITE_FM_RPC_URL?.trim() || (mainnet ? PUBLIC_LIVE_RPC : ""),
  websocket: (appEnvironment.VITE_FM_RPC_WS_URL || "").trim(),
  archive: (appEnvironment.VITE_FM_HISTORY_RPC_URL || "").trim(),
  gateway: defaultGateway,
  fallbacks: Object.freeze(
    mainnet && defaultGateway !== DEFAULT_MAINNET_FALLBACK_GATEWAY
      ? [DEFAULT_MAINNET_FALLBACK_GATEWAY]
      : [],
  ),
  customGateway: false,
  tpuRelayUrl: defaultTpuRelayUrl,
});
const basePath = typeof document === "undefined" ? "" : new URL(".", document.baseURI).pathname;
const SETTINGS_KEY = `forever-seed:connections:v1:${GENESIS_HASH || "read-only"}:${basePath}`;

export let connectionSettings = loadConnectionSettings();
export let RPC_URL = connectionSettings.rpc;
export let WALLET_WRITES_ENABLED = Boolean(RPC_URL && GENESIS_HASH);

export function isLoopback(host: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(host);
}

function checkedEndpoint(value: string, label = "Solana RPC", websocket = false) {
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

function normalizeConnectionSettings(settings: unknown): ConnectionSettings {
  const input = isRecord(settings) ? settings : {};
  const value = (key: keyof ConnectionSettings) => {
    const field = input[key];
    return typeof field === "string" ? field.trim() : "";
  };
  const rpc = value("rpc");
  const websocket = value("websocket");
  const archive = value("archive");
  const gateway = value("gateway");
  const primary = gateway ? gatewayOrigin(gateway) : "";
  const savedFallbacks = isUnknownArray(input.fallbacks) ? input.fallbacks : [];
  const fallbacks = savedFallbacks.map((url: unknown) => {
    if (typeof url !== "string") throw new Error("Invalid fallback gateway URL.");
    return gatewayOrigin(url);
  }).filter((url) => url !== primary);
  const customGateway = typeof input.customGateway === "boolean"
    ? input.customGateway
    : primary !== DEFAULT_CONNECTION_SETTINGS.gateway;
  const rawTpuRelay = Object.hasOwn(input, "tpuRelayUrl")
    ? (typeof input.tpuRelayUrl === "string" ? input.tpuRelayUrl.trim() : "")
    : resolveDefaultTpuRelayUrl(primary);
  const tpuRelayUrl = rawTpuRelay ? checkedEndpoint(rawTpuRelay, "TPU Relay").replace(/\/+$/, "") : "";
  return Object.freeze({
    rpc: checkedEndpoint(rpc),
    websocket: websocket ? checkedEndpoint(websocket, "Solana WebSocket", true) : "",
    archive: archive ? checkedEndpoint(archive, "Archive RPC") : "",
    gateway: primary,
    fallbacks: Object.freeze([...new Set(fallbacks)]),
    customGateway,
    tpuRelayUrl,
  });
}

export function gatewayOrigin(value: string) {
  const gateway = new URL(checkedEndpoint(value, "IQ Gateway"));
  if (gateway.search) throw new Error("Enter a gateway URL without a query string.");
  return gateway.href.replace(/\/+$/, "");
}

const NON_BINARY_MEDIA_GATEWAY_HOSTS = new Set(["gateway.iqlabs.dev"]);
const STOCK_MEDIA_MIME_PREFIXES = ["image/", "audio/", "video/"] as const;
const STOCK_MEDIA_EXTRA_MIMES = new Set(["application/vnd.apple.mpegurl"]);

export function supportsBinaryMediaGateway(gateway: string): boolean {
  try {
    const hostname = new URL(gatewayOrigin(gateway)).hostname.toLowerCase();
    return !NON_BINARY_MEDIA_GATEWAY_HOSTS.has(hostname);
  } catch {
    return false;
  }
}

export function isStockMediaMime(mime?: string): boolean {
  if (!mime) return false;
  const normalized = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!normalized || normalized === "image/svg+xml") return false;
  return STOCK_MEDIA_MIME_PREFIXES.some((prefix) => normalized.startsWith(prefix))
    || STOCK_MEDIA_EXTRA_MIMES.has(normalized);
}

export function inscriptionLinks(signature: string) {
  if (!validSignature(signature)) return [];
  const links = [];
  if (mainnet) links.push({ label: "Solscan", href: `https://solscan.io/tx/${signature}` });
  for (const gateway of [connectionSettings.gateway, ...connectionSettings.fallbacks]) {
    if (!gateway) continue;
    let origin;
    try { origin = gatewayOrigin(gateway); }
    catch { continue; }
    links.push({ label: "IQ Gateway", href: `${origin}/view/${signature}` });
    break;
  }
  return links;
}

export function webSeedGateway(value?: string) {
  if (value !== undefined) {
    if (!value.trim()) throw new Error("Set an IQ Gateway in Settings to use a web seed.");
    return gatewayOrigin(value.trim());
  }
  const { gateway, customGateway } = connectionSettings;
  const defaultSeedGateway = (appEnvironment.VITE_FM_WEB_SEED_GATEWAY_URL ?? "").trim();
  const selected = customGateway ? gateway : (defaultSeedGateway || gateway);
  if (!selected.trim()) throw new Error("Set an IQ Gateway in Settings to use a web seed.");
  return gatewayOrigin(selected.trim());
}

export async function notifyGatewayTable(tablePda: string, txSignature: string, signer?: string, signal?: AbortSignal) {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(tablePda) || !validSignature(txSignature)) return;
  const gateways = [...new Set([connectionSettings.gateway, ...connectionSettings.fallbacks].filter(Boolean))];
  if (!gateways.length) return;
  const body = JSON.stringify({ txSignature, ...(signer ? { signer } : {}) });
  await Promise.allSettled(gateways.map(async (gateway) => {
    let origin: string;
    try { origin = gatewayOrigin(gateway); }
    catch { return; }
    try {
      const timeout = AbortSignal.timeout(4_000);
      const response = await fetch(`${origin}/table/${encodeURIComponent(tablePda)}/notify`, {
        method: "POST",
        credentials: "omit",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body,
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      await response.body?.cancel().catch(() => {});
    } catch { /* Best-effort cache notification must never fail a confirmed write. */ }
  }));
}

export async function readGateway<T>(path: string, byteLimit: number, signal: AbortSignal,
  accept: (data: unknown) => T | null | Promise<T | null>): Promise<T | null> {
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

function loadConnectionSettings() {
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) return normalizeConnectionSettings(JSON.parse(saved));
  } catch { /* An unavailable store or an invalid override falls back to the site's settings. */ }
  return DEFAULT_CONNECTION_SETTINGS;
}

export async function checkGatewayHealth(gateway: string, signal: AbortSignal) {
  try {
    const health = await fetch(`${gateway}/health`, {
      credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    await health.body?.cancel().catch(() => {});
    if (!health.ok) throw new Error(`HTTP ${health.status}`);
  } catch (cause) {
    signal.throwIfAborted();
    throw new Error("Could not reach this IQ Gateway from the browser.", { cause });
  }
}

export async function validateConnectionSettings(settings: ConnectionSettings, signal: AbortSignal) {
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
      await Promise.any(gateways.map((gateway) => checkGatewayHealth(gateway, signal)));
    } catch (cause) {
      signal.throwIfAborted();
      throw new Error("Could not reach any configured IQ Gateway health endpoint.", { cause });
    }
  }
  signal.throwIfAborted();
  return candidate;
}

export function applyConnectionSettings(settings: ConnectionSettings) {
  connectionSettings = settings;
  RPC_URL = settings.rpc;
  WALLET_WRITES_ENABLED = Boolean(RPC_URL && GENESIS_HASH);
  try {
    if (settings === DEFAULT_CONNECTION_SETTINGS) localStorage.removeItem(SETTINGS_KEY);
    else localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    return true;
  } catch { return false; }
}

export async function connectArchiveRpc(signal: AbortSignal, endpoint = connectionSettings.rpc) {
  const rpc = checkedEndpoint(endpoint);
  const { websocket } = connectionSettings;
  const wsEndpoint = endpoint === RPC_URL && websocket ? checkedEndpoint(websocket, "Solana WebSocket", true) : undefined;
  // The Code-In SDK uses Buffer in code shared with its Node build.
  installBuffer();
  const { Connection } = await import("@solana/web3.js");
  signal.throwIfAborted();
  return new Connection(rpc, {
    commitment: "confirmed", ...(wsEndpoint === undefined ? {} : { wsEndpoint }),
    fetch: (url, options) => fetch(url, {
      ...options, credentials: "omit", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
    }),
  });
}

export async function connectHistoryRpc(primary: Connection, signal: AbortSignal) {
  const endpoint = new URL(primary.rpcEndpoint);
  const publicFallback = mainnet && endpoint.protocol === "https:" && !isLoopback(endpoint.hostname);
  const archive = connectionSettings.archive || (publicFallback ? PUBLIC_HISTORY_RPC : "");
  if (!archive || checkedEndpoint(archive, "Archive RPC") === primary.rpcEndpoint) return null;
  const history = await connectArchiveRpc(signal, archive);
  const [expected, observed] = await Promise.all([GENESIS_HASH || primary.getGenesisHash(), history.getGenesisHash()]);
  signal.throwIfAborted();
  if (expected !== observed) throw new Error("The archive RPC is on a different Solana network.");
  return history;
}

export async function connectArchiveRead(signal: AbortSignal) {
  const primary = await connectArchiveRpc(signal);
  if (GENESIS_HASH) {
    let observed: string;
    try { observed = await primary.getGenesisHash(); }
    catch (failure) {
      signal.throwIfAborted();
      const history = await connectHistoryRpc(primary, signal);
      if (!history) throw failure;
      return { connection: history, usingHistory: true };
    }
    if (observed !== GENESIS_HASH) throw new Error("The archive RPC returned the wrong Solana network.");
  }
  return { connection: primary, usingHistory: false };
}

export function validSignature(value: unknown): value is SolanaSignature {
  return typeof value === "string" && value.length >= 64 && value.length <= 88
    && !/[^1-9A-HJ-NP-Za-km-z]/.test(value);
}

export function webUrl(value: string) {
  if (!/^https?:\/\/[^/?#@]+(?:[/?#]|$)/i.test(value) || /[\\\x00-\x1f\x7f]/.test(value)) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function v1InfoHash(topic: string) {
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

const torrentPath = /^\/torrent\/([^/]+)\.torrent$/;

export function parseArchiveInput(value: unknown): ArchiveInput {
  const input = typeof value === "string" ? value.trim() : "";
  if (validSignature(input)) return { kind: "archive", id: input };
  if (/^[a-f\d]{40}$/i.test(input)) return { kind: "catalog", infoHash: input.toLowerCase() };

  if (/^magnet:\?/i.test(input) && !/[\x00-\x1f\x7f]/.test(input)) {
    const url = new URL(input);
    const topics = url.searchParams.getAll("xt");
    const hashes = new Set(topics.map(v1InfoHash).filter((hash) => hash !== null));
    if (hashes.size || topics.some((topic) => /^urn:btmh:1220[a-f\d]{64}$/i.test(topic))) {
      const hints = new Set<string>();
      const routes = [["xs", torrentPath], ["ws", /^\/api\/seed\/([^/]+)\/file\/?$/], ["tr", /^\/announce\/([^/]+)\/?$/]] as const;
      for (const [key, path] of routes) {
        for (const link of url.searchParams.getAll(key)) {
          const id = webUrl(link)?.pathname.match(path)?.[1];
          if (validSignature(id)) hints.add(id);
        }
      }
      const [hash] = hashes;
      const [hint] = hints;
      if (hash && hashes.size === 1) {
        if (hint && hints.size === 1) return { kind: "archive", id: hint, expectedHash: hash };
        return { kind: "catalog", infoHash: hash };
      }
      return { kind: "external" };
    }
  }

  const relative = /^(?:\?(?=.)|\/(?!\/))/.test(input) && !/[\\\x00-\x1f\x7f]/.test(input);
  const url = relative ? new URL(input, "https://forever-magnet.invalid/") : webUrl(input);
  if (url) {
    const route = url.pathname.match(/^\/api\/seed\/([^/]+)(?:\/(?:torrent|file(?:\/.*)?))?\/?$/);
    const id = route?.[1] ?? url.pathname.match(torrentPath)?.[1] ?? url.pathname.match(/^\/announce\/([^/]+)\/?$/)?.[1];
    if (validSignature(id)) return { kind: "archive", id };
    const hosted = /^\/site\/([^/]+)\/([^/]+)\.torrent$/.exec(url.pathname);
    if (validSignature(hosted?.[1]) && validSignature(hosted?.[2])) return { kind: "archive", id: hosted[2] };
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
