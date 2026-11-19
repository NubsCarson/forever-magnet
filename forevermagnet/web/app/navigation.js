export function shareUrl(key, value) {
  const url = new URL(window.location.href);
  url.search = key ? new URLSearchParams({ [key]: value }).toString() : "";
  url.hash = "";
  return url;
}
