export const API = (import.meta.env?.VITE_FM_API_URL || "").replace(/\/+$/, "");

export function validSignature(value) {
  return typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);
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
      const external = { kind: "external", href: url.href, label: "Open in BitTorrent client" };
      const hints = new Set();
      const routes = [["ws", /^\/api\/seed\/([^/]+)\/file\/?$/], ["tr", /^\/announce\/([^/]+)\/?$/]];
      for (const [key, path] of routes) {
        for (const link of url.searchParams.getAll(key)) {
          const id = webUrl(link)?.pathname.match(path)?.[1];
          if (validSignature(id)) hints.add(id);
        }
      }
      if (hashes.size === 1 && hints.size === 1) {
        return { kind: "archive", id: [...hints][0], expectedHash: [...hashes][0], external };
      }
      return external;
    }
  }

  const url = webUrl(input);
  if (url) {
    const route = url.pathname.match(/^\/api\/seed\/([^/]+)(?:\/(torrent|file(?:\/.*)?))?\/?$/);
    const id = route?.[1] ?? url.pathname.match(/^\/announce\/([^/]+)\/?$/)?.[1];
    const external = { kind: "external", href: url.href, label: "Open .torrent file" };
    if (validSignature(id)) {
      return route?.[2] === "torrent" ? { kind: "archive", id, external } : { kind: "archive", id };
    }
    if (/\.torrent$/i.test(url.pathname)) return external;
    const ids = url.searchParams.getAll("id");
    if (ids.length === 1 && validSignature(ids[0])) return { kind: "archive", id: ids[0] };
  }

  throw new Error("Enter an IQ inscription signature, Forever Seed share link, magnet link, or .torrent URL.");
}

export async function loadArchive(signature, signal) {
  if (!validSignature(signature)) throw new Error("Enter an IQ inscription signature.");
  const path = API + "/api/seed/" + encodeURIComponent(signature);
  const response = await fetch(path, { cache: "no-store", signal });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof body?.error === "string" && body.error
    ? body.error : "The gateway could not complete the request.");
  if (body?.signature !== signature || typeof body.name !== "string" || !body.name
    || !Number.isSafeInteger(body.bytes) || body.bytes < 1
    || !Number.isSafeInteger(body.pieces) || body.pieces < 1
    || typeof body.info_hash !== "string" || !/^[a-f0-9]{40}$/.test(body.info_hash)
    || typeof body.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(body.sha256)
    || typeof body.magnet !== "string" || !body.magnet.startsWith("magnet:?")) {
    throw new Error("The gateway returned invalid archive details.");
  }
  const topics = new URL(body.magnet).searchParams.getAll("xt");
  if (topics.length !== 1 || v1InfoHash(topics[0]) !== body.info_hash) {
    throw new Error("The gateway magnet does not match the archive infohash.");
  }
  const file = body.file ? path + "/file" : null;
  const files = file ? [{ name: body.name, bytes: body.bytes, url: file }]
    : Array.isArray(body.files) ? body.files.flatMap((entry) => {
      const parts = typeof entry?.path === "string" ? entry.path.split("/") : [];
      if (!parts.length || parts.some((part) => !part || part === "." || part === ".." || /[\\\0]/.test(part))
        || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) return [];
      return [{ name: entry.path, bytes: entry.bytes, url: path + "/file/" + parts.map(encodeURIComponent).join("/") }];
    }) : [];
  return {
    signature, name: body.name, bytes: body.bytes, pieces: body.pieces,
    info_hash: body.info_hash, sha256: body.sha256, magnet: body.magnet,
    mime: typeof body.mime === "string" ? body.mime : undefined,
    torrent: path + "/torrent", file, files,
  };
}

export function size(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}
