import React, { useCallback, useEffect, useRef, useState } from "react";
import SiteHeader from "./site-header.jsx";
import ClientIcon from "./client-icon.jsx";
import WorkspacePanel from "./workspace-panel.jsx";
import { loadChainArchive, downloadChainFile } from "./chain-archive.js";
import { parseArchiveInput, size, validSignature } from "./gateway.js";
import { connectWallet, MAX_FILE_BYTES, prepareArchive, publishArchive, RPC_URL } from "./publisher.js";

const HISTORY_KEY = "forever-seed:recent-archives";
const HISTORY_LIMIT = 8;
const categories = [
  { value: "all", label: "All items", icon: "list" },
  { value: "drafts", label: "Drafts", icon: "draft" },
  { value: "archives", label: "Archives", icon: "archive" },
];
const archiveTabs = ["General", "Content", "Links"];

function Meter({ value, label }) {
  return <div className="meter">
    <progress max="100" value={value} aria-label={label} />
    <span>{value}%</span>
  </div>;
}

function recentArchives() {
  try {
    const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((archive) => validSignature(archive?.signature) &&
      typeof archive.name === "string" && Number.isSafeInteger(archive.bytes) && archive.bytes > 0 &&
      Number.isSafeInteger(archive.pieces) && archive.pieces > 0).slice(0, HISTORY_LIMIT) : [];
  } catch {
    return [];
  }
}

export default function Home() {
  const picker = useRef(null);
  const torrentPicker = useRef(null);
  const active = useRef(null);
  const pendingLookup = useRef(null);
  const receipts = useRef([]);
  const details = useRef(null);
  const splitterDrag = useRef(null);
  const [wallet, setWallet] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [file, setFile] = useState(null);
  const [metainfo, setMetainfo] = useState(null);
  const [plan, setPlan] = useState(null);
  const [stage, setStage] = useState(null);
  const [error, setError] = useState("");
  const [signature, setSignature] = useState("");
  const [lookup, setLookup] = useState({ busy: false, error: "" });
  const [asset, setAsset] = useState(null);
  const [download, setDownload] = useState(null);
  const [downloadError, setDownloadError] = useState("");
  const [recent, setRecent] = useState(recentArchives);
  const [copied, setCopied] = useState("");
  const [drag, setDrag] = useState(false);
  const [pane, setPane] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    return query.has("workspace") && !validSignature(query.get("id")) ? "workspace" : "draft";
  });
  const [tab, setTab] = useState("General");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(null);
  const [detailHeight, setDetailHeight] = useState(null);
  const writing = stage?.phase === "preparing" || stage?.phase === "publishing";
  const busy = writing || Boolean(download);

  useEffect(() => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(recent)); }
    catch { /* Storage may be disabled in this browser. */ }
  }, [recent]);

  const showArchive = useCallback((archive) => {
    const { signature: id, name, bytes, pieces } = archive;
    const url = new URL(window.location.href);
    url.searchParams.set("id", id);
    window.history.replaceState(window.history.state, "", url);
    setAsset(archive);
    setDownloadError("");
    setSignature(id);
    setPane("archive");
    setTab("General");
    setLookup({ busy: false, error: "" });
    setFilter((current) => current === "drafts" ? "archives" : current);
    setRecent((entries) => [{ signature: id, name, bytes, pieces },
      ...entries.filter((entry) => entry.signature !== id)].slice(0, HISTORY_LIMIT));
  }, []);

  useEffect(() => {
    const provider = wallet?.provider;
    if (!provider?.on || !provider.removeListener) return;
    const disconnect = () => setWallet(null);
    const accountChanged = (key) => { if (key?.toString() !== wallet.address) disconnect(); };
    provider.on("disconnect", disconnect);
    provider.on("accountChanged", accountChanged);
    return () => {
      provider.removeListener("disconnect", disconnect);
      provider.removeListener("accountChanged", accountChanged);
    };
  }, [wallet]);

  function clearPlan() {
    receipts.current = [];
    setPlan(null);
    setStage(null);
    setError("");
  }

  function select(candidate) {
    if (!candidate || active.current) return;
    setPane("draft");
    setFilter((current) => current === "archives" ? "all" : current);
    if (!candidate.size || candidate.size > MAX_FILE_BYTES) {
      setFile(null);
      clearPlan();
      setError("Choose a nonempty file up to 100 MiB.");
      return;
    }
    setFile(candidate);
    clearPlan();
  }

  async function connect() {
    setError("");
    setConnecting(true);
    try { setWallet(await connectWallet()); }
    catch (failure) { setError(failure.message); }
    finally { setConnecting(false); }
  }

  async function prepare(event) {
    event.preventDefault();
    if (!file || active.current) return;
    setError("");
    setCopied("");
    const control = new AbortController();
    active.current = control;
    setStage({ phase: "preparing", progress: 0 });
    try {
      const result = await prepareArchive(file, control.signal, (progress) =>
        setStage({ phase: "preparing", progress }), metainfo);
      control.signal.throwIfAborted();
      receipts.current = [];
      setPlan(result);
      setStage({ phase: "prepared" });
    } catch (failure) {
      if (!control.signal.aborted) {
        setError(failure.message);
        setStage(null);
      }
    } finally {
      active.current = null;
    }
  }

  async function publish() {
    if (!plan || !wallet || !RPC_URL || active.current) return;
    const control = new AbortController();
    active.current = control;
    setError("");
    setCopied("");
    setAsset(null);
    setStage({ phase: "publishing", done: 0, total: plan.blocks.length + 1, percent: 0 });
    try {
      const id = await publishArchive(plan, wallet, receipts.current, control.signal, (progress) =>
        setStage({ phase: "publishing", ...progress }));
      control.signal.throwIfAborted();
      pendingLookup.current?.abort();
      setLookup({ busy: false, error: "" });
      const archive = await loadChainArchive(id, control.signal);
      control.signal.throwIfAborted();
      if (archive.sha256 !== plan.sha256 || archive.bytes !== plan.bytes || archive.info_hash !== plan.infoHash) {
        throw new Error("The on-chain archive manifest differs from the prepared archive.");
      }
      showArchive(archive);
      setStage({ phase: "ready" });
    } catch (failure) {
      if (!control.signal.aborted) {
        setError(failure.message);
        setStage({ phase: "prepared" });
      }
    } finally {
      active.current = null;
    }
  }

  const openArchive = useCallback(async (value) => {
    if (active.current) return;
    pendingLookup.current?.abort();
    const control = new AbortController();
    pendingLookup.current = control;
    setSignature(value);
    setPane("lookup");
    setLookup({ busy: true, error: "" });
    setCopied("");
    try {
      const parsed = parseArchiveInput(value);
      if (parsed.kind === "external") throw new Error("This link has no Forever Seed inscription. Ask the uploader for its share link.");
      const archive = await loadChainArchive(parsed.id, control.signal);
      if (parsed.expectedHash && archive.info_hash !== parsed.expectedHash) {
        throw new Error("The magnet does not match the verified archive’s infohash.");
      }
      if (!control.signal.aborted) showArchive(archive);
    } catch (failure) {
      if (!control.signal.aborted) {
        setLookup({ busy: false, error: failure.message });
      }
    } finally {
      if (pendingLookup.current === control) pendingLookup.current = null;
    }
  }, [showArchive]);

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("id");
    if (validSignature(id)) void openArchive(id);
    return () => {
      pendingLookup.current?.abort();
      active.current?.abort();
    };
  }, [openArchive]);

  async function downloadFromSolana(entry) {
    if (!asset || active.current) return;
    if (!entry) {
      setTab("Content");
      return;
    }
    const control = new AbortController();
    active.current = control;
    setDownloadError("");
    setDownload({ done: 0, total: asset.pieces });
    try {
      const blob = await downloadChainFile(asset, entry, { signal: control.signal, onProgress: setDownload });
      control.signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = entry.name.split("/").at(-1);
      document.body.append(link);
      try { link.click(); }
      finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch (failure) {
      if (!control.signal.aborted) setDownloadError(failure.message);
    } finally {
      active.current = null;
      setDownload(null);
    }
  }

  async function copy(value, kind) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
    } catch {
      setCopied("failure");
    }
  }

  const percent = stage?.phase === "publishing"
    ? Math.round((stage.done + stage.percent / 100) * 100 / stage.total)
    : stage?.progress;
  const hasDraft = Boolean(file && stage?.phase !== "ready");
  const activeArchive = pane === "archive" ? asset : null;
  const term = search.trim().toLowerCase();
  const visibleDraft = filter !== "archives" && hasDraft && file.name.toLowerCase().includes(term);
  const visibleArchives = filter === "drafts" ? [] : recent.filter((entry) =>
    entry.name.toLowerCase().includes(term) || entry.signature.toLowerCase().includes(term));
  if (sort) {
    visibleArchives.sort((left, right) => {
      const order = sort.key === "name" ? left.name.localeCompare(right.name) : left[sort.key] - right[sort.key];
      return sort.descending ? -order : order;
    });
  }
  const counts = { all: recent.length + Number(hasDraft), drafts: Number(hasDraft), archives: recent.length };
  const draftStatus = stage?.phase === "preparing" ? "Preparing" : stage?.phase === "publishing" ? "Publishing"
    : stage?.phase === "prepared" ? "Prepared" : "Draft";
  const draftPercent = writing ? Math.min(100, Math.max(0, percent ?? 0)) : plan ? 100 : 0;

  function sortColumn(key) {
    setSort((current) => ({ key, descending: current?.key === key ? !current.descending : false }));
  }

  function addFile() {
    inspectDraft();
    picker.current?.click();
  }

  function inspectDraft() {
    if (busy) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    setPane("draft");
  }

  function resizeDetails(height) {
    setDetailHeight(Math.min(Math.max(132, window.innerHeight - 275), Math.max(132, height)));
  }

  return (
    <div className="client-window">
      <SiteHeader archive={activeArchive} busy={busy} copied={copied} addFile={addFile} copy={copy}
        downloadArchive={() => void downloadFromSolana(asset.singleFile ? asset.files[0] : null)}
        openInscription={() => { setPane("lookup"); setCopied(""); }}
        openWorkspaces={() => {
          pendingLookup.current?.abort();
          setLookup({ busy: false, error: "" });
          setError("");
          setCopied("");
          setPane("workspace");
        }} />
      <input className="visually-hidden" type="file" ref={picker} aria-label="File to publish" tabIndex={-1}
        onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} />
      <main className="client-workspace">
        <aside className="filters" aria-label="Transfer filters">
          <h2>Archives</h2>
          <div className="filter-list">
            {categories.map(({ value, label, icon }) => (
              <button type="button" key={value} aria-pressed={pane !== "workspace" && filter === value}
                onClick={() => {
                  setFilter(value);
                  if (pane === "workspace") setPane(asset && value !== "drafts" ? "archive" : "draft");
                }}>
                <ClientIcon name={icon} /><span>{label}</span><span className="filter-count">{counts[value]}</span>
              </button>
            ))}
          </div>
        </aside>
        {pane === "workspace" ? <WorkspacePanel wallet={wallet} connect={connect} connecting={connecting}
          archive={asset} openArchive={openArchive} copy={copy} copied={copied} walletError={error} />
          : <div className="main-pane">
          <section className="transfer-list" aria-labelledby="transfer-title">
            <div className="list-bar">
              <h1 id="transfer-title">Transfers</h1>
              <label className="visually-hidden" htmlFor="archive-filter">Filter transfers</label>
              <input id="archive-filter" type="search" value={search}
                onChange={(event) => setSearch(event.target.value)} placeholder="Filter transfers…" />
            </div>
            <div className="transfer-scroll">
              <table className="transfer-table">
                <colgroup><col className="transfer-name" /><col className="transfer-size" />
                  <col className="transfer-progress" /><col className="transfer-status" /><col className="transfer-pieces" />
                </colgroup>
                <thead><tr>
                  {[
                    { key: "name", label: "Name" }, { key: "bytes", label: "Size" },
                    { label: "Progress" }, { label: "Status" }, { key: "pieces", label: "Blocks" },
                  ].map(({ key, label }) => (
                    <th key={label} scope="col" aria-sort={key && sort?.key === key
                      ? sort.descending ? "descending" : "ascending" : undefined}>
                      {key ? <button type="button" onClick={() => sortColumn(key)}>
                        {label}{sort?.key === key && <span aria-hidden="true">{sort.descending ? " ▾" : " ▴"}</span>}
                      </button> : label}
                    </th>
                  ))}
                </tr></thead>
                <tbody>
                  {visibleDraft && <tr className={pane === "draft" ? "selected" : ""} onClick={inspectDraft}>
                    <th scope="row"><button type="button" className="transfer-label" title={file.name}>
                      <ClientIcon name="draft" /><span>{file.name}</span>
                    </button></th>
                    <td>{size(file.size)}</td>
                    <td><Meter value={draftPercent} label="Draft progress" /></td>
                    <td>{draftStatus}</td><td>—</td>
                  </tr>}
                  {visibleArchives.map((entry) => {
                    const selected = activeArchive?.signature === entry.signature;
                    return <tr key={entry.signature} className={selected ? "selected" : ""}
                      onClick={() => openArchive(entry.signature)}>
                      <th scope="row"><button type="button" className="transfer-label" title={entry.name}
                        aria-current={selected ? "true" : undefined} disabled={busy}>
                        <ClientIcon name="archive" /><span>{entry.name}</span>
                      </button></th>
                      <td>{size(entry.bytes)}</td>
                      <td><Meter value={100} label="Archive published" /></td>
                      <td>Published</td><td>{entry.pieces}</td>
                    </tr>;
                  })}
                  {!visibleDraft && !visibleArchives.length && (
                    <tr><td colSpan={5} className="empty-list">
                      {term ? "No transfers match this filter." : filter === "drafts" ? "No draft selected."
                        : filter === "archives" ? "No archives opened in this browser."
                          : "Add a file to publish or open an existing inscription."}
                    </td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
          <section className="inspector" aria-label="Transfer details">
            {activeArchive && <div className="pane-splitter" role="separator" aria-label="Resize transfer details"
              aria-orientation="horizontal" aria-controls="transfer-details" tabIndex={0}
              aria-valuemin={132} aria-valuemax={Math.max(205, window.innerHeight - 275)}
              aria-valuenow={detailHeight ?? 205}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                splitterDrag.current = { y: event.clientY, height: details.current.clientHeight };
              }}
              onPointerMove={(event) => {
                const drag = splitterDrag.current;
                if (drag) resizeDetails(drag.height + drag.y - event.clientY);
              }}
              onLostPointerCapture={() => { splitterDrag.current = null; }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                event.preventDefault();
                resizeDetails(details.current.clientHeight + (event.key === "ArrowUp" ? 24 : -24));
              }} />}
            <div className="pane-tabs" role="group" aria-label="Details view">
              {activeArchive ? archiveTabs.map((label) => (
                <button key={label} type="button" aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>
              )) : <span className="pane-tab">{pane === "lookup" ? "Open inscription" : "Publish"}</span>}
            </div>
            <div className={activeArchive && detailHeight ? "pane-body pane-resized" : "pane-body"}
              id="transfer-details" ref={details} style={activeArchive && detailHeight ? { height: detailHeight } : undefined}>
              {pane === "draft" && <form onSubmit={prepare} className="draft-form">
                <div className="draft-head">
                  <h2>Publish a file</h2><span className="muted">{size(MAX_FILE_BYTES)} maximum</span>
                </div>
                <div className={drag ? "payload-field drag" : "payload-field"}
                  onDragOver={(event) => { event.preventDefault(); if (!busy) setDrag(true); }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(event) => { event.preventDefault(); setDrag(false); select(event.dataTransfer.files[0]); }}>
                  <ClientIcon name="draft" size={25} />
                  <div className="payload-name">
                    <strong>{file ? file.name : "Drop a payload file here"}</strong>
                    <span>{file ? size(file.size) : "or choose a file from this device"}</span>
                  </div>
                  <button type="button" disabled={busy} onClick={addFile}>{file ? "Replace…" : "Browse…"}</button>
                </div>
                <div className="torrent-field">
                  <div><strong>{metainfo ? metainfo.name : "Existing .torrent"}</strong>
                    <span>Optional · Preserve the infohash of a public single-file v1 torrent</span></div>
                  <input className="visually-hidden" type="file" ref={torrentPicker} tabIndex={-1}
                    aria-label="Existing single-file .torrent (optional)" accept=".torrent,application/x-bittorrent"
                    disabled={busy} onChange={(event) => { setMetainfo(event.target.files?.[0] ?? null); clearPlan(); }} />
                  {metainfo ? <button type="button" disabled={busy} onClick={() => {
                    torrentPicker.current.value = "";
                    setMetainfo(null);
                    clearPlan();
                  }}>Clear torrent</button> : <button type="button" disabled={busy}
                    onClick={() => torrentPicker.current?.click()}>Attach .torrent…</button>}
                </div>
                {!RPC_URL && <p className="muted">Publishing requires a configured Solana RPC.</p>}
                {error && <p className="error" role="alert">{error}</p>}
                {plan && <div className="prepared">
                  <h3>Prepared archive</h3>
                  <dl className="properties">
                    <dt>Original size</dt><dd>{size(plan.bytes)}</dd>
                    <dt>Stored blocks</dt><dd>{size(plan.storedBytes)}</dd>
                    <dt>Code-In objects</dt><dd>{plan.blocks.length + 1}</dd>
                    <dt>Infohash</dt><dd className="digest">{plan.infoHash}</dd>
                  </dl>
                  <p className="muted">Your wallet approves the Code-In transactions and pays the fees.</p>
                </div>}
                {writing && <div className="progress-status" role="status">
                  <span>{stage.phase === "publishing" ? `Writing on IQ · ${stage.done}/${stage.total} verified` : "Preparing in this browser"}</span>
                  <Meter value={draftPercent} label="Preparation or publication progress" />
                </div>}
                <div className="dialog-actions">
                  {!plan ? <button type="submit" className="default-button" disabled={!file || busy}>Prepare file</button>
                    : <>
                      {!wallet && <button type="button" disabled={!RPC_URL || busy || connecting}
                        onClick={connect}>{connecting ? "Connecting…" : "Connect wallet"}</button>}
                      <button type="button" className="default-button" disabled={!wallet || busy || !RPC_URL || stage?.phase === "ready"}
                        onClick={publish}>Publish with wallet</button>
                    </>}
                </div>
              </form>}
              {pane === "lookup" && <form className="lookup-form" onSubmit={(event) => {
                event.preventDefault();
                void openArchive(signature);
              }}>
                <h2>Open an on-chain archive</h2>
                <label htmlFor="signature">Archive link or inscription signature</label>
                <div className="open-row">
                  <input id="signature" value={signature} onChange={(event) => {
                    pendingLookup.current?.abort();
                    setSignature(event.target.value);
                    setLookup({ busy: false, error: "" });
                  }}
                    placeholder="Signature, share link, or Forever Seed torrent link" spellCheck={false} autoFocus />
                  <button type="submit" className="default-button" disabled={!signature.trim() || lookup.busy}>
                    {lookup.busy ? "Opening…" : "Open"}
                  </button>
                </div>
                {lookup.error && <p className="error" role="alert">{lookup.error}</p>}
              </form>}
              {activeArchive && <div className="archive-details">
                <div className="archive-heading">
                  <ClientIcon name="archive" size={24} />
                  <div><h2>Ready to share</h2><p>{asset.name}</p></div>
                </div>
                {download && <div className="progress-status" role="status">
                  <span>Verifying Solana blocks · {download.done}/{download.total}</span>
                  <Meter value={Math.round(download.done * 100 / download.total)} label="Download verification progress" />
                </div>}
                {downloadError && <p className="error" role="alert">{downloadError}</p>}
                {tab === "General" && <dl className="properties">
                  <dt>Size</dt><dd>{size(asset.bytes)}</dd>
                  <dt>Storage blocks</dt><dd>{asset.pieces}</dd>
                  <dt>Source</dt><dd>Solana Code-In</dd>
                  {asset.mime && <><dt>Content type</dt><dd>{asset.mime}</dd></>}
                  <dt>Infohash</dt><dd className="digest">{asset.info_hash}</dd>
                  <dt>Inscription</dt><dd className="digest">{asset.signature}</dd>
                </dl>}
                {tab === "Content" && <table className="content-table">
                  <thead><tr><th scope="col">File</th><th scope="col">Size</th><th scope="col"><span className="visually-hidden">Action</span></th></tr></thead>
                  <tbody>{asset.files.map((entry) => <tr key={entry.name}>
                    <th scope="row">{entry.name}</th><td>{size(entry.bytes)}</td><td>
                      <button type="button" disabled={busy} onClick={() => void downloadFromSolana(entry)}>Download</button>
                    </td>
                  </tr>)}</tbody>
                </table>}
                {tab === "Links" && <div className="link-pane">
                  <label htmlFor="archive-link">Archive share link</label>
                  <input id="archive-link" value={window.location.href} readOnly onFocus={(event) => event.target.select()} />
                </div>}
              </div>}
            </div>
          </section>
        </div>}
      </main>
      <footer className="statusbar">
        <span>{Number(hasDraft)} draft · {recent.length} {recent.length === 1 ? "archive" : "archives"}</span>
        <span aria-live="polite">{copied === "share" ? "Share link copied"
          : copied === "donation" ? "Donation address copied"
            : copied === "workspace" ? "Workspace link copied"
            : copied === "failure" ? "Clipboard unavailable. Select the text to copy it." : "Built by the IQ Labs community"}</span>
        <span title={wallet?.address}><i className={wallet ? "connected" : ""} aria-hidden="true" />
          {wallet ? `Wallet ${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : "Wallet disconnected"}</span>
      </footer>
    </div>
  );
}
