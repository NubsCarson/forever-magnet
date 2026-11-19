export const API = (import.meta.env?.VITE_FM_API_URL || "").replace(/\/+$/, "");

export function validSignature(value) {
  return typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);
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
  if (topics.length !== 1 || topics[0].toLowerCase() !== `urn:btih:${body.info_hash}`) {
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
