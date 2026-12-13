import type { BoardCursor, BoardEntry } from "./catalog.ts";
import type { BoardLocation, FileCategory } from "./board-location.ts";
import type { OpenArchive } from "./ui-types.ts";
import { errorMessage } from "./validation.ts";
import { Fragment, type MouseEvent, useEffect, useRef, useState } from "react";
import { boardUrl, classify, fileCategories, fileCategoryKeys, formats } from "./board-location.ts";
import { loadBoardPage, mergeBoardEntry } from "./catalog.ts";
import { size, webSeedGateway, weightsRunUrl } from "./gateway.ts";
import { shareUrl } from "./navigation.ts";
import { torrentFileUrl, webSeedMagnet } from "./web-seed.ts";
import MagnetIcon from "./magnet-icon.tsx";
import PendingStatus from "./pending-status.tsx";

interface BoardProps {
  location: BoardLocation;
  onQueryChange(value: string): void;
  onCategoriesChange(categories: FileCategory[]): void;
  searchBoard(value: string, lucky?: boolean): void;
  openArchive: OpenArchive;
  openCategory(category: FileCategory | null, format?: string): void;
  finishLucky(): void;
}

const sortableColumns = { name: "Name", at: "Uploaded", bytes: "Size" };
const times = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dates = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });

export default function ArchiveBoard({
  location, onQueryChange, onCategoriesChange, searchBoard, openArchive, openCategory, finishLucky,
}: BoardProps) {
  const { view, query, categories, format } = location;
  const browsing = view === "browse" || view === "recent";
  const [doubleLine, setDoubleLine] = useState(false);
  const [entries, setEntries] = useState<BoardEntry[]>([]);
  const [cursor, setCursor] = useState<BoardCursor | null>(null);
  const [sort, setSort] = useState<{ column: keyof typeof sortableColumns; descending: boolean } | null>(
    () => view === "recent" ? { column: "at", descending: true } : null,
  );
  const [loading, setLoading] = useState(true);
  const [incomplete, setIncomplete] = useState(false);
  const [error, setError] = useState("");
  const controller = useRef<AbortController>(null);

  async function load(next: BoardCursor | null, control: AbortController | null) {
    if (!control) return;
    setLoading(true);
    setError("");
    try {
      const page = await loadBoardPage(next, control.signal, (entry) => {
        setEntries((current) => mergeBoardEntry(current, entry));
      });
      control.signal.throwIfAborted();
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
    return () => control.abort();
  }, [browsing]);

  const term = query.trim().toLowerCase();
  const visible = entries.filter((entry) => {
    const kind = classify(entry);
    return (!categories.length || categories.includes(kind.category)) && (!format || kind.format === format) &&
      (entry.name.toLowerCase().includes(term) || entry.signature.toLowerCase().includes(term) || entry.infoHash?.includes(term));
  });
  useEffect(() => {
    if (!location.lucky || loading) return;
    finishLucky();
    const pick = visible[Math.floor(Math.random() * visible.length)];
    if (pick && !error) void openArchive(pick.signature);
  }, [location.lucky, loading, error, visible, finishLucky, openArchive]);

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
  const title = term ? `Search results for ${query.trim()}` : view === "recent" ? "Recent Torrents"
    : categories.length === 1 && categories[0] ? `${fileCategories[categories[0]]}${format ? " > " + format : ""} Torrents` : "Browse Torrents";

  function categoryLink(category: FileCategory | null, subtype?: string) {
    return <a href={boardUrl({ view: "browse", query: "", categories: category ? [category] : [], format: subtype }).href}
      onClick={(event) => {
        if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
        event.preventDefault();
        openCategory(category, subtype);
      }}>{subtype ?? (category ? fileCategories[category] : "All Torrents")}</a>;
  }

  if (view === "categories") return <section className="archive-board directory-page" aria-label="Browse torrents">
    <nav className="category-directory" aria-label="Torrent categories">
      {(["audio", "game", "video", "document", "application", "image", "archive", "other"] as const).map(category =>
        <section key={category}><h2>{categoryLink(category)}</h2>
          <ul>{Object.keys(formats[category]).map(subtype =>
            <li key={subtype}>{categoryLink(category, subtype)}</li>)}</ul>
        </section>)}
    </nav>
    <p>{categoryLink(null)}</p>
  </section>;

  const searchForm = <form className={browsing ? "board-search results-search" : "board-search"} onSubmit={(event) => {
    event.preventDefault();
    searchBoard(query, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "lucky");
  }}>
    <input type="search" aria-label="Search the torrent board" value={query}
      placeholder={browsing ? "Search or paste a magnet" : "Search Forever Magnet"}
      onChange={(event) => onQueryChange(event.target.value)} />
    {browsing ? <select aria-label="Filter by file type" value={categories.length === 1 ? categories[0] : categories.length ? "multiple" : ""}
      onChange={event => onCategoriesChange(fileCategoryKeys.filter(key => key === event.target.value))}>
      <option value="">All types</option>
      {categories.length > 1 && <option value="multiple">{categories.map(key => fileCategories[key]).join(", ")}</option>}
      {fileCategoryKeys.map(key => <option key={key} value={key}>{fileCategories[key]}</option>)}
    </select> : <div className="board-categories" role="group" aria-label="File types">
      <label><input type="checkbox" checked={!categories.length} onChange={() => onCategoriesChange([])} />All</label>
      {fileCategoryKeys.map((value) => <label key={value}>
        <input type="checkbox" checked={categories.includes(value)} onChange={(event) => {
          onCategoriesChange(event.target.checked ? [...categories, value] : categories.filter((item) => item !== value));
        }} />{fileCategories[value]}
      </label>)}
    </div>}
    <div className="board-search-actions">
      <button type="submit">{browsing ? "Search" : "Search Torrents"}</button>
      <button type="submit" value="lucky">I'm Feeling Lucky</button>
    </div>
  </form>;
  if (!browsing) return <section className="archive-board partner-lobby" aria-labelledby="board-title">
    <h1 id="board-title"><img src="./forever-magnet-engraved.webp" width="270" height="306" alt="Forever Magnet" /></h1>
    {searchForm}
  </section>;
  const today = new Date().toDateString();
  let gateway = "";
  try { gateway = webSeedGateway(); } catch { /* The configured gateway is optional. */ }
  return <section className={doubleLine ? "archive-board listings double-line" : "archive-board listings"} aria-labelledby="board-title">
    {searchForm}
    <h1 id="board-title" className="results-title">{title}</h1>
    {loading && <PendingStatus>{cursor ? "Reading older listings…" : entries.length ? "Reading more listings…" : "Reading the on-chain board…"}</PendingStatus>}
    <div className="board-table-wrap" aria-busy={loading}>
      <table className="board-table">
        <thead><tr>
          <th scope="col" className="board-category">Type</th>
          {(Object.keys(sortableColumns) as (keyof typeof sortableColumns)[]).map((column) => <Fragment key={column}>
            {column === "bytes" && <th scope="col" className="board-magnet"><span className="visually-hidden">Magnet and .torrent links</span></th>}
            <th
            scope="col" className={`board-${column}`} aria-sort={sort?.column === column ? (sort.descending ? "descending" : "ascending") : undefined}>
            <button type="button"
              onClick={() => setSort((current) => ({ column,
              descending: current?.column === column ? !current.descending : column !== "name" }))}>
              {sortableColumns[column]}
            </button>
            {column === "name" && <span className="line-switch">View: {["Single", "Double"].map((label, index) =>
              <span key={label}>{index > 0 && " / "}<button className="classic-link" type="button"
                aria-pressed={doubleLine === Boolean(index)} onClick={() => setDoubleLine(Boolean(index))}>{label}</button></span>)}</span>}
          </th></Fragment>)}
          <th scope="col" className="board-count">Files</th><th scope="col" className="board-count">Blocks</th>
        </tr></thead>
        <tbody>
          {visible.map((entry) => {
            const kind = classify(entry);
            const category = [fileCategories[kind.category], kind.format].filter(Boolean).join(" > ");
            const timestamp = new Date((entry.at ?? Number.NaN) * 1000);
            const date = Number.isNaN(timestamp.getTime()) ? "" : timestamp.toDateString() === today
              ? "Today " + times.format(timestamp) : dates.format(timestamp);
            const runUrl = weightsRunUrl(entry.name, entry.sourceSig);
            const details = {
              href: shareUrl("id", entry.signature).href,
              onClick(event: MouseEvent<HTMLAnchorElement>) {
                if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
                event.preventDefault();
                void openArchive(entry.signature);
              },
            };
            return <tr key={entry.signature}>
              <td className="board-category">{categoryLink(kind.category)}{kind.format && <> &gt; {categoryLink(kind.category, kind.format)}</>}</td>
              <th scope="row" className="board-name"><a {...details}>{entry.name}</a>{runUrl && <>{" "}<a className="board-run-link" href={runUrl} target="_blank" rel="noopener noreferrer"
                title="Run this .gguf model in your browser">[Run in Browser]</a></>}<small className="board-entry-meta">{category} · {date && `${date} · `}{size(entry.bytes)}</small></th>
              <td className="board-at">{date ? <time dateTime={timestamp.toISOString()} title={timestamp.toLocaleString()}>{date}</time> : "-"}</td>
              <td className="board-magnet">{entry.hasSeed && entry.infoHash && gateway && <span className="board-magnet-actions">
                {entry.sourceSig ? <>
                  <a aria-label={"Magnet link for " + entry.name} title="Open magnet in a torrent client"
                    href={webSeedMagnet(entry.infoHash, entry.name, gateway, entry.signature, undefined, entry.sourceSig)}><MagnetIcon /></a>
                  <a className="board-torrent-link" href={torrentFileUrl(gateway, entry.signature)} download={`${entry.name}.torrent`}
                    title="Download .torrent file (recommended for qBittorrent when 0 P2P seeders are online)">.torrent</a>
                </> : <a {...details} className="board-torrent-link" aria-label={"Open torrent options for " + entry.name}
                  title="Open the archive to verify and download the .torrent"><span className="board-magnet-actions"><MagnetIcon />.torrent</span></a>}
              </span>}</td>
              <td className="board-bytes">{size(entry.bytes)}</td>
              <td className="board-count">{entry.files ?? "-"}</td><td className="board-count">{entry.blocks}</td>

            </tr>;
          })}
          {!visible.length && !loading && !error && <tr><td colSpan={7}>
            {term || categories.length ? "No matching listings in these results." : "No public archive listings found."}
          </td></tr>}
        </tbody>
      </table>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {incomplete && <p className="muted">Some listings could not be verified through the configured RPC.</p>}
    {(cursor || error) && <button type="button" disabled={loading}
      onClick={() => void load(cursor, controller.current)}>{loading ? "Loading…" : error ? "Retry" : "Load older listings"}</button>}
  </section>;
}
