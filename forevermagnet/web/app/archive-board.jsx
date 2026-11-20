import { useEffect, useRef, useState } from "react";
import { loadBoardPage } from "./catalog.js";
import { parseArchiveInput, seedPeerOrigin, size } from "./gateway.js";
import { loadSeedLinks } from "./magnet.js";
import { shareUrl } from "./navigation.js";

export default function ArchiveBoard({ openArchive, openPublish, recent }) {
  const [entries, setEntries] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [incomplete, setIncomplete] = useState(false);
  const [error, setError] = useState("");
  const [magnet, setMagnet] = useState(null);
  const [magnetStatus, setMagnetStatus] = useState("");
  const controller = useRef(null);
  const copying = useRef(null);
  const [copiedSignature, setCopiedSignature] = useState("");

  async function load(next, control) {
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
      if (!control.signal.aborted) setError(failure.message);
    } finally {
      if (!control.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const control = new AbortController();
    controller.current = control;
    void load(null, control);
    return () => { control.abort(); copying.current?.abort(); };
  }, []);

  async function copyMagnet(entry) {
    if (copying.current) return;
    const control = new AbortController();
    copying.current = control;
    setMagnet(null);
    setMagnetStatus("Checking the BitTorrent peer…");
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
      if (!control.signal.aborted) setMagnetStatus(failure.message);
    } finally {
      copying.current = null;
    }
  }

  function search(event) {
    event.preventDefault();
    let parsed;
    try { parsed = parseArchiveInput(query); }
    catch { return; }
    if (parsed.kind !== "external") void openArchive(query);
  }

  const term = query.trim().toLowerCase();
  const visible = entries.filter(({ name, signature, infoHash }) =>
    name.toLowerCase().includes(term) || signature.toLowerCase().includes(term) || infoHash.includes(term));
  const hasPeer = Boolean(seedPeerOrigin());
  return <section className="archive-board" aria-labelledby="board-title">
    <header className="board-intro">
      <h1 id="board-title">On-chain torrent index</h1>
      <p>Find an existing archive or publish a file to get a Forever Magnet.</p>
      <form className="board-search" onSubmit={search}>
        <input aria-label="Search the torrent board" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="Name, v1 infohash, or magnet" />
        <button type="submit">Search</button>
        <button type="button" className="default-button" onClick={openPublish}>Publish a file</button>
      </form>
    </header>
    <div className="board-heading"><h2>Archive listings</h2></div>
    <div className="board-table-wrap">
      <table className="board-table">
        <thead><tr><th scope="col">Archive</th><th scope="col">Size</th><th scope="col">Listed</th>
          {hasPeer && <th scope="col">BitTorrent</th>}</tr></thead>
        <tbody>
          {visible.map((entry) => <tr key={entry.signature}>
            <th scope="row"><a href={shareUrl("id", entry.signature).href} onClick={(event) => {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
              event.preventDefault();
              void openArchive(entry.signature);
            }}>{entry.name}</a><small title={entry.infoHash}>{entry.infoHash.slice(0, 12)}…</small></th>
            <td>{size(entry.bytes)}</td>
            <td>{entry.at ? new Date(entry.at * 1000).toLocaleDateString() : "—"}</td>
            {hasPeer && <td><button type="button" onClick={() => void copyMagnet(entry)}>
              {copiedSignature === entry.signature ? "Copied" : "Copy magnet"}
            </button></td>}
          </tr>)}
          {!visible.length && <tr><td colSpan={hasPeer ? 4 : 3}>
            {loading ? "Reading the on-chain board…" : term ? "No matching listings in these results." : "No public archive listings found."}
          </td></tr>}
        </tbody>
      </table>
    </div>
    {error && <p className="error" role="alert">{error}</p>}
    {incomplete && <p className="muted">Some listings could not be verified through the configured RPC.</p>}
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
