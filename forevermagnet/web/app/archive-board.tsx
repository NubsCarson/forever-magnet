import type { FormEvent } from "react";
import type { BoardCursor, BoardEntry } from "./catalog.ts";
import type { OpenArchive, RecentArchive } from "./ui-types.ts";
import { errorMessage } from "./validation.ts";
import { useEffect, useRef, useState } from "react";
import { loadBoardPage } from "./catalog.ts";
import { parseArchiveInput, seedPeerOrigin, size } from "./gateway.ts";
import { loadSeedLinks } from "./magnet.ts";
import { shareUrl } from "./navigation.ts";
import PendingStatus from "./pending-status.tsx";

interface BoardProps {
  browsing: boolean;
  openArchive: OpenArchive;
  openPublish(): void;
  openImport(): void;
  openBrowse(): void;
  openSearch(): void;
  recent: readonly RecentArchive[];
}

const fileTypes = { audio: "Audio", video: "Video", image: "Images", other: "Other" };

export default function ArchiveBoard({ browsing, openArchive, openPublish, openImport, openBrowse, openSearch, recent }: BoardProps) {
  const [entries, setEntries] = useState<BoardEntry[]>([]);
  const [cursor, setCursor] = useState<BoardCursor | null>(null);
  const [query, setQuery] = useState("");
  const [categories, setCategories] = useState<string[]>([]);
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

  function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    let parsed;
    try { parsed = parseArchiveInput(query); }
    catch { /* Names are filtered in the listings. */ }
    if (parsed && parsed.kind !== "external") void openArchive(query);
    else openBrowse();
  }

  const term = query.trim().toLowerCase();
  const visible = entries.filter(({ name, signature, infoHash, mime }) => {
    const type = mime?.split("/")[0];
    return (!categories.length || categories.includes(type && Object.hasOwn(fileTypes, type) ? type : "other"))
      && (name.toLowerCase().includes(term) || signature.toLowerCase().includes(term) || infoHash.includes(term));
  });
  const hasPeer = Boolean(seedPeerOrigin());
  if (!browsing) return <section className="archive-board partner-lobby" aria-labelledby="board-title">
    <header className="partner-lobby-header">
      <h1 id="board-title"><img src="./forever-magnet-engraved.webp" width="240" height="272" alt="Forever Magnet" /></h1>
      <nav aria-label="Torrent index">
        <strong>Search Torrents</strong>
        <button type="button" onClick={() => { setQuery(""); openBrowse(); }}>Browse Torrents</button>
        <button type="button" onClick={openPublish}>Publish</button>
        <button type="button" onClick={openImport}>Import magnet</button>
      </nav>
    </header>
    <form className="partner-search" onSubmit={search}>
      <input type="search" aria-label="Search the torrent board" value={query}
        placeholder="Search Forever Magnet" onChange={(event) => setQuery(event.target.value)} />
      <div className="partner-categories" role="group" aria-label="File types">
        <label><input type="checkbox" checked={!categories.length} onChange={() => setCategories([])} />All</label>
        {Object.entries(fileTypes).map(([value, label]) => <label key={value}>
          <input type="checkbox" checked={categories.includes(value)} onChange={(event) => {
            setCategories((current) => event.target.checked ? [...current, value] : current.filter((item) => item !== value));
          }} />{label}
        </label>)}
      </div>
      <button type="submit">Search Torrents</button>
    </form>
  </section>;
  return <section className="archive-board" aria-labelledby="board-title">
    <header className="board-intro">
      <h1 id="board-title">On-chain torrent index</h1>
      <form className="board-search" onSubmit={search}>
        <input aria-label="Search the torrent board" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter names, or paste a magnet or infohash…" />
        <button type="submit">Search</button>
        <button type="button" onClick={() => { setQuery(""); setCategories([]); openSearch(); }}>Search home</button>
      </form>
    </header>
    {loading && <PendingStatus>{entries.length ? "Reading older listings…" : "Reading the on-chain board…"}</PendingStatus>}
    <div className="board-table-wrap" aria-busy={loading}>
      <table className="board-table">
        <thead><tr><th scope="col">Name</th><th scope="col">Uploaded</th><th scope="col">Size</th>
          {hasPeer && <th scope="col">Magnet</th>}</tr></thead>
        <tbody>
          {visible.map((entry) => <tr key={entry.signature}>
            <th scope="row"><a href={shareUrl("id", entry.signature).href} onClick={(event) => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              void openArchive(entry.signature);
            }}>{entry.name}</a><small title={entry.infoHash}>{entry.infoHash.slice(0, 12)}…</small></th>
            <td>{entry.at ? new Date(entry.at * 1000).toLocaleDateString() : "—"}</td>
            <td>{size(entry.bytes)}</td>
            {hasPeer && <td><button type="button" onClick={() => void copyMagnet(entry)}>
              {copiedSignature === entry.signature ? "Copied" : "Copy magnet"}
            </button></td>}
          </tr>)}
          {!visible.length && !loading && !error && <tr><td colSpan={hasPeer ? 4 : 3}>
            {term ? "No matching listings in these results." : "No public archive listings found."}
          </td></tr>}
        </tbody>
      </table>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {incomplete && <p className="muted">Some listings could not be verified through the configured RPC.</p>}
    {checkingPeer && <PendingStatus>Checking the BitTorrent peer…</PendingStatus>}
    {magnetStatus && <p role="status">{magnetStatus}</p>}
    {magnet && <input aria-label="BitTorrent magnet" value={magnet} readOnly onFocus={(event) => event.target.select()} />}
    {(cursor || error) && <button type="button" disabled={loading}
      onClick={() => void load(cursor, controller.current)}>{loading ? "Loading…" : error ? "Retry" : "Load older listings"}</button>}
    {recent.length > 0 && <details className="board-recent">
      <summary>Recently opened on this device</summary>
      <ul>{recent.map((entry) => <li key={entry.signature}>
        <button type="button" onClick={() => void openArchive(entry.signature)}>{entry.name}</button>
      </li>)}</ul>
    </details>}
  </section>;
}
