import { shareUrl } from "./navigation.ts";

export const fileCategories = {
  audio: "Audio", video: "Video", image: "Images", document: "Documents",
  archive: "Archives", application: "Applications", game: "Games", other: "Other",
};
export type FileCategory = keyof typeof fileCategories;
export const fileCategoryKeys = Object.keys(fileCategories) as FileCategory[];

export const formats: Record<FileCategory, Record<string, readonly string[]>> = {
  audio: { Music: ["aac", "mp3", "m4a", "ogg", "opus", "wma"], FLAC: ["flac"], "Audio books": ["m4b", "aa", "aax"], "WAV / AIFF": ["wav", "aif", "aiff"] },
  video: { "MP4 / MOV": ["mp4", "mov", "m4v"], Matroska: ["mkv"], WebM: ["webm"], AVI: ["avi"], MPEG: ["mpg", "mpeg", "ts", "m2ts"] },
  application: { Windows: ["exe", "msi", "msix"], Mac: ["dmg", "pkg"], UNIX: ["deb", "rpm", "appimage"], Android: ["apk", "aab"], iOS: ["ipa"], WebAssembly: ["wasm"] },
  game: { Nintendo: ["nes", "sfc", "gba", "gb", "gbc", "nds"], "Sega Mega Drive": ["gen", "smd"], Doom: ["wad", "pk3"] },
  document: { "E-books": ["epub", "mobi", "azw", "azw3"], Comics: ["cbz", "cbr"], PDF: ["pdf"], Text: ["txt", "md", "rtf"], Office: ["doc", "docx", "odt", "xls", "xlsx", "ods", "ppt", "pptx", "odp"], Data: ["csv", "json"] },
  image: { JPEG: ["jpg", "jpeg"], PNG: ["png"], GIF: ["gif"], Vector: ["svg"], WebP: ["webp"], AVIF: ["avif"], TIFF: ["tif", "tiff"] },
  archive: { ZIP: ["zip"], "7-Zip": ["7z"], RAR: ["rar"], "Tar & compressed": ["tar", "gz", "tgz", "bz2", "tbz2", "xz", "txz", "zst"] },
  other: { "Disk images": ["iso", "img"], Binary: ["bin"] },
};

export type BoardView = "home" | "categories" | "browse" | "recent";
export interface BoardLocation {
  view: BoardView;
  query: string;
  categories: FileCategory[];
  format?: string | undefined;
  lucky?: boolean;
}

export function readBoardLocation(params: URLSearchParams): BoardLocation {
  const view = params.get("view");
  const categories = (params.get("cat") ?? "").split(",")
    .filter((category): category is FileCategory => Object.hasOwn(fileCategories, category));
  const format = params.get("format") ?? "";
  return {
    view: view === "categories" || view === "browse" || view === "recent" ? view : "home",
    query: params.get("q") ?? "",
    categories: [...new Set(categories)],
    format: categories.length === 1 && categories[0] && Object.hasOwn(formats[categories[0]], format) ? format : undefined,
  };
}

export function boardUrl({ view, query, categories, format }: BoardLocation) {
  const url = view === "home" ? shareUrl() : shareUrl("view", view);
  if (query) url.searchParams.set("q", query);
  if (categories.length) url.searchParams.set("cat", categories.join(","));
  if (format) url.searchParams.set("format", format);
  return url;
}

const classification = [
  { category: "audio", content: /^audio\// },
  { category: "video", content: /^video\// },
  { category: "image", content: /^image\// },
  { category: "document", content: /^(?:text\/|application\/(?:pdf$|rtf$|json$|msword$|vnd\.(?:ms-excel|ms-powerpoint|openxmlformats|oasis\.opendocument)))/ },
  { category: "archive", content: /^application\/(?:zip|gzip|zstd|x-(?:7z-compressed|bzip2?|gzip|rar-compressed|tar|xz)|vnd\.rar)$/ },
  { category: "application", content: /^application\/(?:wasm|x-(?:apple-diskimage|deb|debian-package|executable|msdownload|msi|rpm)|vnd\.android\.package-archive)$/ },
] as const;
const byExtension = new Map(fileCategoryKeys.flatMap(category =>
  Object.entries(formats[category]).flatMap(([format, extensions]) =>
    extensions.map(extension => [extension, { category, format }] as const))));

export function classify({ mime, name }: { mime: string; name: string }) {
  const type = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  const suffix = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  const match = suffix ? byExtension.get(suffix) : undefined;
  const category = classification.find(({ content }) => content.test(type))?.category ?? match?.category ?? "other";
  return { category, format: match?.category === category ? match.format : undefined };
}
