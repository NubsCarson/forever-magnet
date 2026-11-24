import { Buffer } from "buffer";
import { findCatalogArchive } from "./catalog.ts";
import { readChainFile } from "./chain-archive.ts";
import { MAX_FILE_BYTES } from "./publisher.ts";
import { parseArchiveInput, webUrl } from "./gateway.ts";
import { readHttpChunks } from "./http-chunks.ts";
import { directInfo, MAX_METAINFO_BYTES, readMetainfoFile, torrentLayout } from "./metainfo.ts";

const unsupported = "Choose a public, single-file v1 torrent within the archive block limit.";

interface ConversionSource {
  file: File;
  metainfo: File;
  cleanup?(): Promise<void>;
}

async function saveTorrentSource(directory: FileSystemDirectoryHandle, name: string, size: number,
  chunks: AsyncIterable<Uint8Array<ArrayBuffer>>, signal: AbortSignal) {
  const entry = `forever-magnet-import-${crypto.randomUUID()}`;
  const cleanup = () => directory.removeEntry(entry).catch(() => {});
  try {
    const handle = await directory.getFileHandle(entry, { create: true });
    const writer = await handle.createWritable();
    let written = 0;
    try {
      for await (const chunk of chunks) {
        signal.throwIfAborted();
        written += chunk.length;
        if (written > size) throw new Error("The torrent source exceeded its declared length.");
        await writer.write(chunk);
      }
      signal.throwIfAborted();
      if (written !== size) throw new Error("The torrent source did not return the declared number of bytes.");
      await writer.close();
    } catch (error) {
      await writer.abort().catch(() => {});
      throw error;
    }
    const file = new File([await handle.getFile()], name);
    signal.throwIfAborted();
    return { file, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export async function resolveSourceTorrent(source: File | string, payload: File | null, signal: AbortSignal): Promise<ConversionSource> {
  let hash: string;
  if (typeof source === "string") {
    const parsed = parseArchiveInput(source);
    const id = parsed.kind === "catalog" ? parsed.infoHash : parsed.kind === "archive" ? parsed.expectedHash : undefined;
    if (!source.toLowerCase().startsWith("magnet:?") || !id) throw new Error("Paste a BitTorrent v1 magnet link.");
    hash = id;
  } else {
    const { info, infoHash } = await readMetainfoFile(source, signal);
    if (typeof info.length !== "number" || info.length <= 0 || info.length > MAX_FILE_BYTES || info.files) throw new Error(unsupported);
    torrentLayout(info, info.length);
    if (payload) {
      if (payload.size !== info.length) throw new Error("The source file size differs from the torrent.");
      return { file: payload, metainfo: source };
    }
    hash = infoHash;
  }

  if (!navigator.storage?.getDirectory || !globalThis.FileSystemFileHandle?.prototype.createWritable) {
    throw new Error("Automatic conversion requires browser disk storage. Supply the downloaded file with its .torrent instead.");
  }
  const directory = await navigator.storage.getDirectory();
  signal.throwIfAborted();
  // The index is an optional source of original bytes. Conversion always goes on to paid publication.
  const hit = await findCatalogArchive(hash, signal).catch(() => null);
  signal.throwIfAborted();
  if (hit?.archive) {
    const a = hit.archive;
    if (!a.singleFile || a.bytes > MAX_FILE_BYTES || !a.files[0]) throw new Error(unsupported);
    const staged = await saveTorrentSource(directory, a.name, a.bytes, readChainFile(a, a.files[0], { signal }), signal)
      .catch(() => null);
    if (signal.aborted) await staged?.cleanup();
    signal.throwIfAborted();
    if (staged) {
      const info = a.infoBytes ?? directInfo(a.name, a.bytes, a.blocks);
      const meta = Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]);
      return { ...staged, metainfo: typeof source === "string" ? new File([meta], a.name + ".torrent") : source };
    }
  }

  if (typeof source === "string") {
    const magnet = new URL(source);
    const metadataUrl = webUrl(magnet.searchParams.get("xs") ?? "");
    const seedUrl = webUrl(magnet.searchParams.get("ws") ?? "");
    if (metadataUrl && seedUrl) {
      try {
        const parts: Uint8Array<ArrayBuffer>[] = [];
        for await (const chunk of readHttpChunks(metadataUrl.href, MAX_METAINFO_BYTES, signal, false, false)) parts.push(chunk);
        const blob = new Blob(parts);
        const { info, infoHash } = await readMetainfoFile(blob, signal);
        if (infoHash !== hash) throw new Error("The downloaded metainfo does not match the magnet.");
        if (typeof info.length !== "number" || info.length <= 0 || info.length > MAX_FILE_BYTES) throw new Error(unsupported);
        const layout = torrentLayout(info, info.length);
        if (!layout.singleFile) throw new Error(unsupported);
        if (seedUrl.pathname.endsWith("/")) seedUrl.pathname += encodeURIComponent(layout.rootName);
        const staged = await saveTorrentSource(directory, layout.rootName, info.length,
          readHttpChunks(seedUrl.href, info.length, signal), signal);
        return { ...staged, metainfo: new File([blob], layout.rootName + ".torrent") };
      } catch (error) {
        signal.throwIfAborted();
        if (!magnet.searchParams.has("tr") && magnet.searchParams.getAll("ws").length < 2
          && magnet.searchParams.getAll("xs").length < 2) throw error;
        // Let WebTorrent try the magnet's other advertised sources.
      }
    }
  }

  const { default: WebTorrent } = await import("webtorrent/dist/webtorrent.min.js");
  const input = typeof source === "string" ? source : new Uint8Array(await source.arrayBuffer());
  signal.throwIfAborted();
  const client = new WebTorrent({ dht: false, lsd: false, natPmp: false, natUpnp: false });
  const idle = new AbortController();
  const read = AbortSignal.any([signal, idle.signal]);
  let inactivity: ReturnType<typeof setTimeout> | undefined;
  function resetInactivity() {
    clearTimeout(inactivity);
    inactivity = setTimeout(() => idle.abort(), 60_000);
  }
  let cancel: (() => void) | undefined;
  try {
    return await new Promise<ConversionSource>((resolve, reject) => {
      cancel = () => reject(signal.aborted ? signal.reason : new Error(
        "No browser-compatible source completed the transfer. The torrent needs reachable metadata and a web seed or WebRTC peer. You can also use its .torrent and downloaded file."));
      read.addEventListener("abort", cancel, { once: true });
      resetInactivity();
      client.once("error", reject);
      const torrent = client.add(input, {
        deselect: true, destroyStoreOnDestroy: true, path: crypto.randomUUID(), storeCacheSlots: 0,
      }, ready => {
        void (async () => {
          const entry = ready.files[0];
          if (ready.infoHash !== hash || !entry || ready.files.length !== 1 || entry.length < 1 || entry.length > MAX_FILE_BYTES) throw new Error(unsupported);
          const metainfo = typeof source === "string" ? new File([new Uint8Array(ready.torrentFile)], entry.name + ".torrent") : source;
          const { info, infoHash } = await readMetainfoFile(metainfo, read);
          if (infoHash !== hash || !torrentLayout(info, entry.length).singleFile) throw new Error(unsupported);
          const staged = await saveTorrentSource(directory, entry.name, entry.length, entry, read);
          if (read.aborted) await staged.cleanup();
          read.throwIfAborted();
          return { ...staged, metainfo };
        })().then(resolve, reject);
      });
      torrent.on("download", resetInactivity);
      torrent.once("error", reject);
    });
  } finally {
    clearTimeout(inactivity);
    if (cancel) read.removeEventListener("abort", cancel);
    if (!client.destroyed) client.destroy();
  }
}
