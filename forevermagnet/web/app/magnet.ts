import type { ChainArchive } from "./chain-archive.ts";
import { isRecord } from "./validation.ts";
import { sha1 } from "@noble/hashes/legacy";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { localTorrentOrigin, parseArchiveInput, seedPeerOrigin } from "./gateway.ts";
import { readMetainfo, torrentLayout } from "./metainfo.ts";
import { MAX_FILE_BYTES } from "./publisher.ts";

function responseError(value: unknown): string {
  return isRecord(value) && typeof value.error === "string" ? value.error : "";
}

const MAX_INFO_BYTES = 4 * 1024 * 1024;

function request(url: string, signal: AbortSignal, options?: RequestInit, timeout = 20_000) {
  return fetch(url, { ...options, redirect: "error", credentials: "omit",
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) });
}

export async function loadSeedLinks(archive: Pick<ChainArchive, "signature" | "info_hash" | "sha256" | "bytes" | "name">, signal: AbortSignal) {
  const origin = seedPeerOrigin();
  if (!origin) throw new Error("This build needs a configured BitTorrent peer to create a magnet.");
  const base = `${origin}/api/seed/${archive.signature}`;
  const tracker = `${origin}/announce/${archive.signature}`;
  const response = await request(base, signal);
  if (!response.ok) throw new Error("The BitTorrent peer could not open this archive. Try again shortly.");
  const seed: unknown = await response.json();
  if (!isRecord(seed) || typeof seed.magnet !== "string" || seed.signature !== archive.signature || seed.info_hash !== archive.info_hash ||
      seed.sha256 !== archive.sha256 || seed.bytes !== archive.bytes) {
    throw new Error("The BitTorrent peer returned a different archive.");
  }
  const params = new URL(seed.magnet);
  const parsed = parseArchiveInput(seed.magnet);
  if (params.protocol !== "magnet:" || parsed.kind !== "archive" || parsed.id !== archive.signature || parsed.expectedHash !== archive.info_hash
      || !params.searchParams.getAll("tr").includes(tracker)) {
    throw new Error("The peer did not advertise a tracker for this archive.");
  }
  const query = new URLSearchParams({ dn: archive.name, tr: tracker });
  const webSeed = `${base}/file`;
  if (seed.file === webSeed && params.searchParams.getAll("ws").includes(webSeed)) query.set("ws", webSeed);
  return { magnet: `magnet:?xt=urn:btih:${archive.info_hash}&${query}`, torrent: `${base}/torrent` };
}

export async function importTorrent(magnet: string, infoHash: string, signal: AbortSignal, onProgress: (percent: number | null) => void) {
  const origin = localTorrentOrigin();
  if (!origin) throw new Error("Start the local Forever Magnet peer to import a torrent.");
  const route = `${origin}/api/torrents/${infoHash}`;
  let response = await request(route, signal);
  if (response.status === 404) {
    const body = new FormData();
    body.set("magnet", new URL(magnet).href);
    const added = await request(`${origin}/api/torrents`, signal, { method: "POST", body }, 95_000);
    const item: unknown = await added.json().catch(() => null);
    if (!added.ok || !isRecord(item) || item.info_hash !== infoHash) {
      throw new Error(responseError(item) || "The local peer could not find the torrent. Its metadata needs a reachable seeder.");
    }
    response = await request(route, signal);
  }
  for (;;) {
    if (!response.ok) throw new Error("The local peer could not read this torrent.");
    const body: unknown = await response.json();
    const torrent = isRecord(body) ? body.torrent : null;
    const stats = isRecord(torrent) && isRecord(torrent.stats) ? torrent.stats : {};
    if (!isRecord(torrent) || torrent.info_hash !== infoHash || stats.state === "error" || stats.error) {
      throw new Error("The local peer could not download the requested torrent.");
    }
    const total = typeof stats.total_bytes === "number" ? stats.total_bytes : 0;
    if (total > MAX_FILE_BYTES) {
      await request(`${route}/pause`, signal, { method: "POST" });
      throw new Error("The torrent exceeds the 100 MiB archive limit.");
    }
    if (stats.finished === true) break;
    onProgress(total && typeof stats.progress_bytes === "number" ? Math.floor(100 * stats.progress_bytes / total) : null);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    signal.throwIfAborted();
    response = await request(route, signal);
  }

  const snapshot = await request(`${route}/snapshot`, signal, undefined, 60_000);
  if (!snapshot.ok) throw new Error(responseError(await snapshot.json().catch(() => null)) || "Could not read the completed torrent.");
  const length = Number(snapshot.headers.get("content-length"));
  const infoLength = Number(snapshot.headers.get("x-fm-info-length"));
  const bytes = length - infoLength;
  if (!Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_FILE_BYTES ||
      !Number.isSafeInteger(infoLength) || infoLength < 1 || infoLength > MAX_INFO_BYTES) {
    throw new Error("The local torrent export has invalid sizes.");
  }
  const blob = await snapshot.blob();
  if (blob.size !== length) throw new Error("The local torrent export is incomplete.");
  const metainfo = Buffer.concat([Buffer.from("d4:info"),
    Buffer.from(await blob.slice(bytes).arrayBuffer()), Buffer.from("e")]);
  const { info, infoBytes } = readMetainfo(metainfo);
  if (bytesToHex(sha1(infoBytes)) !== infoHash) throw new Error("The local torrent metadata does not match the magnet.");
  const { rootName } = torrentLayout(info, bytes);
  return {
    file: new File([blob.slice(0, bytes)], rootName, { type: "application/octet-stream" }),
    metainfo: new File([metainfo], `${rootName}.torrent`, { type: "application/x-bittorrent" }),
  };
}
