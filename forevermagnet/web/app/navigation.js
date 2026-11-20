export function shareUrl(key, value) {
  const url = new URL(window.location.href);
  url.search = key ? new URLSearchParams({ [key]: value }).toString() : "";
  url.hash = "";
  return url;
}

export function saveDownload(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
