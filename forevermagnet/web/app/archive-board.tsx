import type { BoardCursor, BoardEntry } from "./catalog.ts";
import type { BoardLocation, FileCategory } from "./board-location.ts";
import type { OpenArchive } from "./ui-types.ts";
import { errorMessage } from "./validation.ts";
import { useEffect, useRef, useState } from "react";
import { boardUrl, fileCategories, fileCategoryKeys } from "./board-location.ts";
import { loadBoardPage } from "./catalog.ts";
import { seedPeerOrigin, size } from "./gateway.ts";
import { loadSeedLinks } from "./magnet.ts";
import { shareUrl } from "./navigation.ts";
import PendingStatus from "./pending-status.tsx";

interface BoardProps {
  location: BoardLocation;
  onQueryChange(value: string): void;
  onCategoriesChange(categories: FileCategory[]): void;
  searchBoard(value: string): void;
  openArchive: OpenArchive;
  openPublish(): void;
  openImport(): void;
  openBrowse(): void;
  openRecent(): void;
  openCategory(category: FileCategory | null): void;
  openSearch(): void;
}

const classification = [
  { category: "audio", content: /^audio\//, extension: /\.(aac|flac|m4a|mp3|ogg|opus|wav)$/i },
  { category: "video", content: /^video\//, extension: /\.(avi|m4v|mkv|mov|mp4|webm)$/i },
  { category: "image", content: /^image\//, extension: /\.(avif|gif|jpe?g|png|svg|tiff?|webp)$/i },
  { category: "document", content: /^(?:text\/|application\/(?:pdf$|rtf$|json$|msword$|vnd\.(?:ms-excel|ms-powerpoint|openxmlformats|oasis\.opendocument)))/,
    extension: /\.(csv|docx?|json|md|od[pts]|pdf|pptx?|rtf|txt|xlsx?)$/i },
  { category: "archive", content: /^application\/(?:zip|gzip|zstd|x-(?:7z-compressed|bzip2?|gzip|rar-compressed|tar|xz)|vnd\.rar)$/,
    extension: /\.(7z|bz2|gz|rar|tar|tbz2|tgz|txz|xz|zip|zst)$/i },
  { category: "application", content: /^application\/(?:wasm|x-(?:apple-diskimage|deb|debian-package|executable|msdownload|msi|rpm)|vnd\.android\.package-archive)$/,
    extension: /\.(apk|appimage|deb|dmg|exe|msi|pkg|rpm|wasm)$/i },
] as const;
const sortableColumns = { name: "Name", at: "Uploaded", bytes: "Size" };
const dates = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

function fileCategory({ mime, name }: BoardEntry): FileCategory {
  const type = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  return (classification.find(({ content }) => content.test(type)) ??
    classification.find(({ extension }) => extension.test(name)))?.category ?? "other";
}

export default function ArchiveBoard({
  location, onQueryChange, onCategoriesChange, searchBoard, openArchive, openPublish, openImport, openBrowse,
  openRecent, openCategory, openSearch,
}: BoardProps) {
  const { view, query, categories } = location;
  const browsing = view === "browse" || view === "recent";
  const [entries, setEntries] = useState<BoardEntry[]>([]);
  const [cursor, setCursor] = useState<BoardCursor | null>(null);
  const [sort, setSort] = useState<{ column: keyof typeof sortableColumns; descending: boolean } | null>(
    () => view === "recent" ? { column: "at", descending: true } : null,
  );
  const [loading, setLoading] = useState(true);
  const [incomplete, setIncomplete] = useState(false);
  const [error, setError] = useState("");
  const [magnet, setMagnet] = useState<string | null>(null);
  const [magnetStatus, setMagnetStatus] = useState("");
  const [checkingPeer, setCheckingPeer] = useState(false);
  const controller = useRef<AbortController>(null);
  const copying = useRef<AbortController>(null);
  const [copiedSignature, setCopiedSignature] = useState("");

  async function load(next: BoardCursor | null, control: AbortController | null) {
    if (!control) return;
    setLoading(true);
    setError("");
    try {
      const page = await loadBoardPage(next, control.signal);
      control.signal.throwIfAborted();
      setEntries((current) => [...new Map([...current, ...page.archives]
        .map((entry) => [entry.signature, entry])).values()]);
      setCursor(page.next);
      if (page.incomplete) setIncomplete(true);
    } catch (failure) {
      if (!control.signal.aborted) setError(errorMessage(failure));
    } finally {
      if (!control.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    if (!browsing) return;
    const control = new AbortController();
    controller.current = control;
    void load(null, control);
    return () => { control.abort(); copying.current?.abort(); };
  }, [browsing]);

  async function copyMagnet(entry: BoardEntry) {
    if (copying.current) return;
    const control = new AbortController();
    copying.current = control;
    setMagnet(null);
    setCheckingPeer(true);
    setMagnetStatus("");
    setCopiedSignature("");
    try {
      const { magnet: link } = await loadSeedLinks({ ...entry, info_hash: entry.infoHash }, control.signal);
      if (control.signal.aborted) return;
      try {
        await navigator.clipboard.writeText(link);
        setCopiedSignature(entry.signature);
        setMagnetStatus("Forever Magnet copied.");
      } catch {
        setMagnet(link);
        setMagnetStatus("Copy the magnet below.");
      }
    } catch (failure) {
      if (!control.signal.aborted) setMagnetStatus(errorMessage(failure));
    } finally {
      if (!control.signal.aborted) setCheckingPeer(false);
      copying.current = null;
    }
  }

  const term = query.trim().toLowerCase();
  const visible = entries.filter((entry) =>
    (!categories.length || categories.includes(fileCategory(entry))) &&
    (entry.name.toLowerCase().includes(term) || entry.signature.toLowerCase().includes(term) || entry.infoHash.includes(term)));
  if (sort) {
    const { column, descending } = sort;
    visible.sort((left, right) => {
      if (column === "at" && (left.at === null || right.at === null)) {
        return Number(left.at === null) - Number(right.at === null);
      }
      const order = column === "name" ? left.name.localeCompare(right.name) : (left[column] ?? 0) - (right[column] ?? 0);
      return descending ? -order : order;
    });
  }
  const hasPeer = Boolean(seedPeerOrigin());
  const title = term ? `Search results for ${query.trim()}` : view === "recent" ? "Recent Torrents"
    : categories.length === 1 && categories[0] ? `${fileCategories[categories[0]]} Torrents` : "Browse Torrents";

  if (view === "categories") return <section className="archive-board" aria-labelledby="board-title">
    <h1 id="board-title" className="board-title">Browse Torrents</h1>
    <nav className="category-directory" aria-label="Torrent categories">
      {[null, ...fileCategoryKeys].map((category) => <a key={category ?? "all"}
        href={boardUrl({ view: "browse", query: "", categories: category ? [category] : [] }).href} onClick={(event) => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
          event.preventDefault();
          openCategory(category);
        }}>{category ? fileCategories[category] : "All Torrents"}</a>)}
    </nav>
  </section>;

  const searchForm = <form className="board-search" onSubmit={(event) => { event.preventDefault(); searchBoard(query); }}>
    <input type="search" aria-label="Search the torrent board" value={query}
      placeholder={browsing ? "Search or paste a magnet" : "Search Forever Magnet"}
      onChange={(event) => onQueryChange(event.target.value)} />
    <div className="board-categories" role="group" aria-label="File types">
      <label><input type="checkbox" checked={!categories.length} onChange={() => onCategoriesChange([])} />All</label>
      {fileCategoryKeys.map((value) => <label key={value}>
        <input type="checkbox" checked={categories.includes(value)} onChange={(event) => {
          onCategoriesChange(event.target.checked ? [...categories, value] : categories.filter((item) => item !== value));
        }} />{fileCategories[value]}
      </label>)}
    </div>
    <div className="board-search-actions">
      <button type="submit" data-icon="magnifier">{browsing ? "Search" : "Search Torrents"}</button>
      {browsing && <button type="button" className="classic-link" data-icon="house" onClick={openSearch}>Search home</button>}
    </div>
  </form>;
  if (!browsing) return <section className="archive-board partner-lobby" aria-labelledby="board-title">
    <h1 id="board-title"><img src="./forever-magnet-engraved.webp" width="270" height="306" alt="Forever Magnet" /></h1>
    <nav className="classic-nav" aria-label="Torrent index">
      <strong>Search Torrents</strong>
      <button type="button" className="classic-link" data-icon="folder_explore" onClick={openBrowse}>Browse Torrents</button>
      <button type="button" className="classic-link" data-icon="arrow_down" onClick={openRecent}>Recent Torrents</button>
      <button type="button" className="classic-link" data-icon="page_white_put" onClick={openPublish}>Publish</button>
      <button type="button" className="classic-link" data-icon="link_add" onClick={openImport}>Import magnet</button>
    </nav>
    {searchForm}
  </section>;
  return <section className="archive-board" aria-labelledby="board-title">
    {searchForm}
    <h1 id="board-title" className="board-title">{title}</h1>
    {loading && <PendingStatus>{entries.length ? "Reading older listings…" : "Reading the on-chain board…"}</PendingStatus>}
    <div className="board-table-wrap" aria-busy={loading}>
      <table className="board-table">
        <thead><tr>
          <th scope="col" className="board-category">Category</th>
          {(Object.keys(sortableColumns) as (keyof typeof sortableColumns)[]).map((column) => <th key={column}
            scope="col" className={`board-${column}`} aria-sort={sort?.column === column ? (sort.descending ? "descending" : "ascending") : undefined}>
            <button type="button" data-icon={sort?.column === column ? (sort.descending ? "arrow_down" : "arrow_up") : "table_sort"}
              onClick={() => setSort((current) => ({ column,
              descending: current?.column === column ? !current.descending : column !== "name" }))}>
              {sortableColumns[column]}
            </button>
          </th>)}
          {hasPeer && <th scope="col" className="board-magnet"><span className="visually-hidden">Magnet</span></th>}
        </tr></thead>
        <tbody>
          {visible.map((entry) => {
            const category = fileCategories[fileCategory(entry)];
            const timestamp = new Date((entry.at ?? Number.NaN) * 1000);
            const date = Number.isNaN(timestamp.getTime()) ? "" : dates.format(timestamp);
            return <tr key={entry.signature}>
              <td className="board-category">{category}</td>
              <th scope="row" className="board-name"><a href={shareUrl("id", entry.signature).href} onClick={(event) => {
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                void openArchive(entry.signature);
              }}>{entry.name}</a><small className="board-entry-meta">{category} · {date && `${date} · `}{size(entry.bytes)}</small></th>
              <td className="board-at">{date || "—"}</td>
              <td className="board-bytes">{size(entry.bytes)}</td>
              {hasPeer && <td className="board-magnet"><button type="button" disabled={checkingPeer}
                data-icon={copiedSignature === entry.signature ? "tick" : undefined}
                aria-label={`Copy magnet for ${entry.name}`} title={copiedSignature === entry.signature ? "Magnet copied" : "Copy magnet"}
                onClick={() => void copyMagnet(entry)}>
                {copiedSignature !== entry.signature && <span className="magnet-mark" aria-hidden="true">🧲</span>}
              </button></td>}
            </tr>;
          })}
          {!visible.length && !loading && !error && <tr><td colSpan={hasPeer ? 5 : 4}>
            {term || categories.length ? "No matching listings in these results." : "No public archive listings found."}
          </td></tr>}
        </tbody>
      </table>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {incomplete && <p className="muted">Some listings could not be verified through the configured RPC.</p>}
    {checkingPeer && <PendingStatus>Checking the BitTorrent peer…</PendingStatus>}
    {magnetStatus && <p role="status">{magnetStatus}</p>}
    {magnet && <input aria-label="BitTorrent magnet" value={magnet} readOnly onFocus={(event) => event.target.select()} />}
    {(cursor || error) && <button type="button" data-icon={error ? "arrow_refresh" : "arrow_right"} disabled={loading}
      onClick={() => void load(cursor, controller.current)}>{loading ? "Loading…" : error ? "Retry" : "Load older listings"}</button>}
  </section>;
}
