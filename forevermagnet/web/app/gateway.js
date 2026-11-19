export const API = (import.meta.env?.VITE_FM_API_URL || "").replace(/\/+$/, "");

export function validSignature(value) {
  return typeof value === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);
}

export async function loadArchive(signature, signal) {
  if (!validSignature(signature)) throw new Error("Enter an IQ inscription signature.");
  const path = API + "/api/seed/" + encodeURIComponent(signature);
  const response = await fetch(path, { cache: "no-store", signal });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(body?.error || "The gateway could not complete the request.");
  if (body?.signature !== signature || !/^[a-f0-9]{40}$/.test(body.info_hash)
    || typeof body.magnet !== "string" || !body.magnet.startsWith("magnet:?")) {
    throw new Error("The gateway returned invalid archive details.");
  }
  return { ...body, torrent: path + "/torrent", file: body.file ? path + "/file" : null };
}

export function size(bytes = 0) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}
