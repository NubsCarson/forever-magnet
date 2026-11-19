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

  const url = webUrl(input);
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
