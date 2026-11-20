import React, { useCallback, useEffect, useRef, useState } from "react";
import SiteHeader from "./site-header.jsx";
import ClientIcon from "./client-icon.jsx";
import WorkspacePanel from "./workspace-panel.jsx";
import { findCatalogArchive } from "./catalog.js";
import { loadChainArchive, downloadChainFile } from "./chain-archive.js";
import {
  applyConnectionSettings, DEFAULT_CONNECTION_SETTINGS, GENESIS_HASH, parseArchiveInput, size,
  validateConnectionSettings, validSignature, WALLET_WRITES_ENABLED,
} from "./gateway.js";
import { torrentFileInfoHash } from "./metainfo.js";
import { shareUrl } from "./navigation.js";
import { BLOCK_SIZE, connectWallet, MAX_FILE_BYTES, prepareArchive, publishArchive, publishCatalogPointer } from "./publisher.js";

const HISTORY_KEY = "forever-seed:recent-archives";
const HISTORY_LIMIT = 8;
const statusLabels = {
  all: "All", downloading: "Downloading", completed: "Completed", stopped: "Stopped",
  errored: "Errored", drafts: "Drafts",
};
const archiveTabs = ["General", "Content", "Blocks", "Links"];
const codecs = ["Raw", "DEFLATE", "Zstandard", "Brotli"];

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

async function checkPreparedCatalog(plan, signal) {
  try { return await findCatalogArchive(plan.infoHash, signal, plan); }
  catch {
    signal.throwIfAborted();
    return { archive: null, incomplete: true };
  }
}

export default function Home() {
  const picker = useRef(null);
  const torrentPicker = useRef(null);
  const catalogPicker = useRef(null);
  const lookupField = useRef(null);
  const active = useRef(null);
  const pendingLookup = useRef(null);
  const workspaceWrite = useRef(false);
  const displayedUrl = useRef(window.location.href);
  const receipts = useRef([]);
  const details = useRef(null);
  const splitterDrag = useRef(null);
  const [wallet, setWallet] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState("");
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [workspaceSeed, setWorkspaceSeed] = useState(() => new URLSearchParams(window.location.search).get("workspace"));
  const [file, setFile] = useState(null);
  const [metainfo, setMetainfo] = useState(null);
  const [plan, setPlan] = useState(null);
  const [catalog, setCatalog] = useState(null);
  const [listing, setListing] = useState(null);
  const [stage, setStage] = useState(null);
  const [error, setError] = useState("");
  const [signature, setSignature] = useState("");
  const [lookup, setLookup] = useState({ busy: false, error: "" });
  const [asset, setAsset] = useState(null);
  const [download, setDownload] = useState(null);
  const [downloadResults, setDownloadResults] = useState({});
  const [recent, setRecent] = useState(recentArchives);
  const [copied, setCopied] = useState("");
  const [drag, setDrag] = useState(false);
  const [pane, setPane] = useState(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("id") || query.get("view") === "add-link") return "lookup";
    return query.has("workspace") || query.get("view") === "workspaces" ? "workspace" : "draft";
  });
  const [tab, setTab] = useState("General");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState(null);
  const [detailHeight, setDetailHeight] = useState(null);
  const writing = stage?.phase === "preparing" || stage?.phase === "checking" || stage?.phase === "publishing";
  const busy = writing || Boolean(download) || workspaceBusy || Boolean(listing?.busy);

  const navigate = useCallback((url) => {
    if (url.href !== window.location.href) window.history.pushState(window.history.state, "", url);
    displayedUrl.current = window.location.href;
  }, []);

  const openWorkspaceRoute = useCallback((seed) => {
    setWorkspaceSeed(seed);
    navigate(shareUrl("workspace", seed));
  }, [navigate]);

  const onWriteBusy = useCallback((value) => {
    workspaceWrite.current = value;
    setWorkspaceBusy(value);
  }, []);

  useEffect(() => {
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(recent)); }
    catch { /* Storage may be disabled in this browser. */ }
  }, [recent]);

  const showArchive = useCallback((archive) => {
    const { signature: id, name, bytes, pieces } = archive;
    if (new URLSearchParams(window.location.search).get("id") !== id) navigate(shareUrl("id", id));
    setAsset(archive);
    setSignature(id);
    setPane("archive");
    setTab("General");
    setLookup({ busy: false, error: "" });
    setListing(null);
    setRecent((entries) => [{ signature: id, name, bytes, pieces },
      ...entries.filter((entry) => entry.signature !== id)].slice(0, HISTORY_LIMIT));
  }, [navigate]);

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
    setCatalog(null);
    setStage(null);
    setError("");
  }

  function select(candidate) {
    if (!candidate || active.current || workspaceWrite.current) return;
    inspectDraft();
    setFilter((current) => current === "drafts" ? current : "all");
    setSearch("");
    if (!candidate.size || candidate.size > MAX_FILE_BYTES) {
      setError("Choose a nonempty file up to 100 MiB.");
      return;
    }
    if (file) setMetainfo(null);
    setFile(candidate);
    clearPlan();
  }

  async function connect() {
    if (connecting) return;
    setWalletError("");
    setConnecting(true);
    try { setWallet(await connectWallet()); }
    catch (failure) { setWalletError(failure.message); }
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
      setStage({ phase: "checking", progress: 100 });
      const matches = await checkPreparedCatalog(result, control.signal);
      control.signal.throwIfAborted();
      receipts.current = [];
      setPlan(result);
      setCatalog(matches);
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
    if (!plan || !wallet || !WALLET_WRITES_ENABLED || active.current) return;
    const control = new AbortController();
    active.current = control;
    setError("");
    setCopied("");
    try {
      if (!catalog?.archive && !receipts.current.some(Boolean)) {
        setStage({ phase: "checking", progress: 100 });
        const matches = await checkPreparedCatalog(plan, control.signal);
        control.signal.throwIfAborted();
        setCatalog(matches);
        if (matches.archive) {
          setStage({ phase: "prepared" });
          return;
        }
      }
      setStage({ phase: "publishing", done: 0, total: plan.blocks.length + 1, percent: 0 });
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
      setFile(null);
      setMetainfo(null);
      setPlan(null);
      setCatalog(null);
      receipts.current = [];
      setFilter("all");
      setSearch("");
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
    if (active.current || workspaceWrite.current) return;
    pendingLookup.current?.abort();
    const control = new AbortController();
    pendingLookup.current = control;
    setSignature(typeof value === "string" ? value : "");
    setPane("lookup");
    setLookup({ busy: true, error: "" });
    setCopied("");
    try {
      const parsed = typeof value === "string" ? parseArchiveInput(value) :
        { kind: "catalog", infoHash: await torrentFileInfoHash(value, control.signal) };
      if (parsed.kind === "external") {
        throw new Error("Use a v1 magnet, a local .torrent file, or a Forever Magnet share link.");
      }
      if (parsed.kind === "catalog") {
        setSignature(parsed.infoHash);
        const { archive, incomplete } = await findCatalogArchive(parsed.infoHash, control.signal);
        control.signal.throwIfAborted();
        if (archive) showArchive(archive);
        else setLookup({ busy: false, error: "", notice: incomplete
          ? "The catalog search was incomplete. A matching archive may still exist."
          : "No matching archive was found in the configured RPC history." });
        return;
      }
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

  async function listArchive() {
    if (!activeArchive || !wallet || !WALLET_WRITES_ENABLED || active.current || workspaceWrite.current) return;
    const control = new AbortController();
    active.current = control;
    setListing({ busy: true });
    try {
      const match = await findCatalogArchive(activeArchive.info_hash, control.signal, activeArchive);
      if (match.incomplete) throw new Error("The catalog could not be checked. Try again before paying to list this archive.");
      if (!match.archive) await publishCatalogPointer(activeArchive, wallet, control.signal);
      control.signal.throwIfAborted();
      setListing({ message: match.archive ? "A matching archive is already listed." : "Archive listed in the catalog." });
    } catch (failure) {
      if (!control.signal.aborted) setListing({ error: failure.message });
    } finally {
      active.current = null;
    }
  }

  function installConnections(settings) {
    if (active.current || workspaceWrite.current) throw new Error("Wait for the active transfer or workspace write to finish.");
    const saved = applyConnectionSettings(settings);
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    setError("");
    setCatalog(null);
    setListing(null);
    setWalletError("");
    setConnectionRevision((revision) => revision + 1);
    if (!GENESIS_HASH) {
      setAsset(null);
      if (pane === "archive") setPane("lookup");
    }
    return saved;
  }

  async function saveConnections(values, signal) {
    const settings = await validateConnectionSettings(values, signal);
    signal.throwIfAborted();
    return installConnections(settings);
  }

  useEffect(() => {
    function restoreLocation() {
      if (active.current || workspaceWrite.current) {
        window.history.pushState(window.history.state, "", displayedUrl.current);
        return;
      }
      displayedUrl.current = window.location.href;
      pendingLookup.current?.abort();
      setLookup({ busy: false, error: "" });
      setCopied("");
      setFilter("all");
      setSearch("");
      const query = new URLSearchParams(window.location.search);
      const id = query.get("id");
      if (query.has("id")) {
        if (query.has("workspace")) setWorkspaceSeed(query.get("workspace"));
        void openArchive(id);
      } else if (query.has("workspace") || query.get("view") === "workspaces") {
        setWorkspaceSeed(query.get("workspace"));
        setPane("workspace");
      } else {
        setSignature("");
        setPane(query.get("view") === "add-link" ? "lookup" : "draft");
      }
    }
    restoreLocation();
    window.addEventListener("popstate", restoreLocation);
    return () => {
      window.removeEventListener("popstate", restoreLocation);
      pendingLookup.current?.abort();
      active.current?.abort();
    };
  }, [openArchive]);

  useEffect(() => {
    if (stage?.phase !== "publishing" && !workspaceBusy && !listing?.busy) return;
    function confirmLeave(event) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", confirmLeave);
    return () => window.removeEventListener("beforeunload", confirmLeave);
  }, [stage?.phase, workspaceBusy, listing?.busy]);

  async function downloadFromSolana(entry) {
    if (!asset || active.current) return;
    if (!entry) {
      setTab("Content");
      return;
    }
    const control = new AbortController();
    active.current = control;
    const signature = asset.signature;
    setCopied("");
    setDownload({ signature, done: 0, total: Math.ceil(asset.bytes / BLOCK_SIZE), status: "downloading" });
    let result;
    try {
      const blob = await downloadChainFile(asset, entry, {
        signal: control.signal,
        onProgress: (progress) => setDownload({ signature, ...progress, status: "downloading" }),
      });
      control.signal.throwIfAborted();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = entry.name.split("/").at(-1);
      document.body.append(link);
      try {
        link.click();
        result = { status: "completed", name: entry.name };
      }
      finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch (failure) {
      result = control.signal.aborted ? { status: "stopped" } : { status: "errored", error: failure.message };
    } finally {
      active.current = null;
      setDownload(null);
      if (result) setDownloadResults((current) => ({ ...current, [signature]: result }));
    }
  }

  async function copy(value, kind) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      return true;
    } catch {
      setCopied("failure");
      if (kind === "share") setTab("Links");
      return false;
    }
  }

  const percent = stage?.phase === "publishing"
    ? Math.round((stage.done + stage.percent / 100) * 100 / stage.total)
    : stage?.progress;
  const hasDraft = Boolean(file && stage?.phase !== "ready");
  const activeArchive = pane === "archive" ? asset : null;
  const downloadPercent = download ? Math.round(download.done * 100 / download.total) : 0;
  const downloadResult = activeArchive && downloadResults[activeArchive.signature];
  const term = search.trim().toLowerCase();
  const rows = recent.map((entry) => ({ ...entry,
    status: download?.signature === entry.signature ? download.status : downloadResults[entry.signature]?.status,
  }));
  if (hasDraft) rows.unshift({ status: "drafts", name: file.name, bytes: file.size, pieces: plan?.blocks.length });
  const visibleRows = rows.filter((entry) => (filter === "all" || entry.status === filter)
    && (entry.name.toLowerCase().includes(term) || entry.signature?.toLowerCase().includes(term)));
  if (sort) {
    visibleRows.sort((left, right) => {
      if (left[sort.key] == null || right[sort.key] == null) {
        return Number(left[sort.key] == null) - Number(right[sort.key] == null);
      }
      const order = sort.key === "name" ? left.name.localeCompare(right.name) : left[sort.key] - right[sort.key];
      return sort.descending ? -order : order;
    });
  }
  const counts = { all: rows.length };
  for (const { status } of rows) {
    if (status) counts[status] = (counts[status] ?? 0) + 1;
  }
  const draftStatus = stage?.phase === "preparing" ? "Preparing" : stage?.phase === "checking" ? "Checking catalog"
    : stage?.phase === "publishing" ? "Publishing"
    : stage?.phase === "prepared" ? "Prepared" : "Draft";
  const draftPercent = writing ? Math.min(100, Math.max(0, percent ?? 0)) : plan ? 100 : 0;
  const archiveLink = activeArchive ? shareUrl("id", activeArchive.signature).href : undefined;

  function sortColumn(key) {
    setSort((current) => ({ key, descending: current?.key === key ? !current.descending : false }));
  }

  function addFile() {
    if (!busy && !active.current && !workspaceWrite.current) picker.current?.click();
  }

  function inspectDraft() {
    if (busy || active.current || workspaceWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    navigate(shareUrl());
    setPane("draft");
  }

  function openInscription() {
    if (busy || active.current || workspaceWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    setSignature("");
    setSearch("");
    setFilter("all");
    setCopied("");
    navigate(shareUrl("view", "add-link"));
    setPane("lookup");
    lookupField.current?.focus();
  }

  function openWorkspaces() {
    if (busy || active.current || workspaceWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    setCopied("");
    navigate(workspaceSeed ? shareUrl("workspace", workspaceSeed) : shareUrl("view", "workspaces"));
    setPane("workspace");
  }

  function resizeDetails(height) {
    setDetailHeight(Math.min(Math.max(132, window.innerHeight - 275), Math.max(132, height)));
  }

  function selectStatus(value) {
    if (workspaceWrite.current) return;
    if (value === "drafts" || (pane === "workspace" && !asset)) inspectDraft();
    else if (pane === "workspace") showArchive(asset);
    setFilter(value);
  }

  return (
    <div className="client-window">
      <SiteHeader archive={activeArchive} archiveLink={archiveLink} busy={busy} addFile={addFile} copy={copy} goHome={inspectDraft}
        onSaveConnections={saveConnections} onResetConnections={() => installConnections(DEFAULT_CONNECTION_SETTINGS)}
        filter={pane === "workspace" ? undefined : { value: search, onChange: setSearch }}
        downloadArchive={() => void downloadFromSolana(asset.singleFile ? asset.files[0] : null)}
        stopDownload={download ? () => active.current?.abort() : undefined}
        openInscription={openInscription}
        openWorkspaces={openWorkspaces} />
      <input className="visually-hidden" type="file" ref={picker} aria-label="File to publish" tabIndex={-1}
        onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} />
      <main className="client-workspace">
        <aside className="filters" aria-label="Transfer filters">
          <h2>Status</h2>
          <div className="filter-list">
            {Object.entries(statusLabels).map(([value, label]) => (
              <button type="button" key={value} aria-pressed={pane !== "workspace" && filter === value}
                disabled={workspaceBusy || (value === "drafts" && busy)} onClick={() => selectStatus(value)}>
                <span className="status-icon" data-status={value} aria-hidden="true" />
                <span>{label}</span><span className="filter-count">{counts[value] ?? 0}</span>
              </button>
            ))}
          </div>
          <div className="rail-workspace">
            <h2>Categories</h2>
            <button type="button" aria-pressed={pane === "workspace"} disabled={busy} onClick={openWorkspaces}>
              <ClientIcon name="list" /><span>Shared workspaces</span>
            </button>
          </div>
        </aside>
        {pane === "workspace" ? <WorkspacePanel wallet={wallet} connect={connect} connecting={connecting}
          archive={asset} openArchive={openArchive} copy={copy} copied={copied} walletError={walletError}
          routeSeed={workspaceSeed} onWorkspaceOpen={openWorkspaceRoute} onWriteBusy={onWriteBusy}
          connectionRevision={connectionRevision} />
          : <div className="main-pane">
          <section className="transfer-list" aria-labelledby="transfer-title">
            <div className="list-bar">
              <h1 id="transfer-title">Transfers ({visibleRows.length})</h1>
            </div>
            <div className="transfer-scroll">
              <table className="transfer-table">
                <colgroup><col className="transfer-name" /><col className="transfer-size" />
                  <col className="transfer-progress" /><col className="transfer-status" /><col className="transfer-downloaded" />
                  <col className="transfer-pieces" />
                </colgroup>
                <thead><tr>
                  {[
                    { key: "name", label: "Name" }, { key: "bytes", label: "Size" },
                    { label: "Progress" }, { label: "Status" }, { label: "Downloaded" }, { key: "pieces", label: "Blocks" },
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
                  {visibleRows.map((entry) => {
                    const draft = entry.status === "drafts";
                    const selected = draft ? pane === "draft" : activeArchive?.signature === entry.signature;
                    const downloading = entry.status === "downloading";
                    const completed = entry.status === "completed";
                    const downloadedBytes = downloading ? Math.min(entry.bytes, download.done * BLOCK_SIZE)
                      : completed ? entry.bytes : 0;
                    return <tr key={entry.signature ?? "draft"} className={selected ? "selected" : ""}
                      onClick={() => {
                        if (busy || selected) return;
                        if (draft) inspectDraft();
                        else void openArchive(entry.signature);
                      }}>
                      <th scope="row"><button type="button" className="transfer-label" title={entry.name}
                        aria-current={selected ? "true" : undefined} disabled={busy}>
                        <ClientIcon name={draft ? "draft" : "archive"} /><span>{entry.name}</span>
                      </button></th>
                      <td>{size(entry.bytes)}</td>
                      <td><Meter value={draft ? draftPercent : downloading ? downloadPercent : completed ? 100 : 0}
                        label={draft ? "Draft progress" : "Download progress"} /></td>
                      <td>{draft ? draftStatus : statusLabels[entry.status] ?? "Ready"}</td>
                      <td>{draft ? "—" : size(downloadedBytes)}</td><td>{entry.pieces ?? "—"}</td>
                    </tr>;
                  })}
                  {!visibleRows.length && (
                    <tr><td colSpan={6} className="empty-list">
                      {term ? "No transfers match this filter." : filter === "drafts" ? "No draft selected."
                        : filter !== "all" ? "No transfers with this status."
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
              aria-valuenow={detailHeight ?? Math.min(360, Math.max(244, Math.round(window.innerHeight * 0.35)))}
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
                const height = details.current.clientHeight;
                const targets = { ArrowUp: height + 24, ArrowDown: height - 24, Home: 132, End: window.innerHeight };
                if (!Object.hasOwn(targets, event.key)) return;
                event.preventDefault();
                resizeDetails(targets[event.key]);
              }} />}
            {!activeArchive && <div className="pane-tabs">
              <span className="pane-tab">{pane === "lookup" ? "Add Link" : "Publish"}</span>
            </div>}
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
                {!WALLET_WRITES_ENABLED && <p className="muted">Publishing requires a Solana RPC and its network genesis hash.</p>}
                {(error || (!wallet && walletError)) && <p className="error" role="alert">{error || walletError}</p>}
                {plan && <div className="prepared">
                  <h3>Prepared archive</h3>
                  <dl className="properties">
                    <dt>Original size</dt><dd>{size(plan.bytes)}</dd>
                    <dt>Stored blocks</dt><dd>{size(plan.storedBytes)}</dd>
                    <dt>Code-In objects</dt><dd>{plan.blocks.length + 1}</dd>
                    <dt>Infohash</dt><dd className="digest">{plan.infoHash}</dd>
                  </dl>
                  <p className="muted">Your wallet approves the Code-In transactions and pays the fees.</p>
                  {catalog?.archive && <p role="status">
                    Matching archive found. Open it to reuse the existing copy without paying to upload.
                  </p>}
                  {catalog?.incomplete && <p className="muted" role="status">
                    The catalog search was incomplete. A matching archive may still exist.
                  </p>}
                </div>}
                {writing && <div className="progress-status" role="status">
                  <span>{stage.phase === "publishing" ? `Writing on IQ · ${stage.done}/${stage.total} verified`
                    : stage.phase === "checking" ? "Checking the archive catalog" : "Preparing in this browser"}</span>
                  <Meter value={draftPercent} label="Preparation or publication progress" />
                </div>}
                <div className="dialog-actions">
                  {!plan ? <button type="submit" className="default-button" disabled={!file || busy}>Prepare file</button>
                    : <>
                      {catalog?.archive && <button type="button" className="default-button" disabled={busy}
                        onClick={() => showArchive(catalog.archive)}>Open existing archive</button>}
                      {!wallet && <button type="button" disabled={!WALLET_WRITES_ENABLED || busy || connecting}
                        onClick={connect}>{connecting ? "Connecting…" : "Connect wallet"}</button>}
                      <button type="button" className={catalog?.archive ? undefined : "default-button"}
                        disabled={!wallet || busy || !WALLET_WRITES_ENABLED || stage?.phase === "ready"}
                        onClick={publish}>{catalog?.archive ? "Publish another copy" : "Publish with wallet"}</button>
                    </>}
                </div>
              </form>}
              {pane === "lookup" && <form className="lookup-form" onSubmit={(event) => {
                event.preventDefault();
                void openArchive(signature);
              }}>
                <h2>Add Link</h2>
                <label htmlFor="signature">Archive link, magnet, or v1 infohash</label>
                <div className="open-row">
                  <input id="signature" ref={lookupField} value={signature} onChange={(event) => {
                    pendingLookup.current?.abort();
                    setSignature(event.target.value);
                    setLookup({ busy: false, error: "" });
                  }}
                    placeholder="Enter a signature, link, or infohash" spellCheck={false}
                    autoFocus={new URLSearchParams(window.location.search).get("view") === "add-link"} />
                  <button type="submit" className="default-button" disabled={!signature.trim() || lookup.busy}>
                    {lookup.busy ? "Opening…" : "Open"}
                  </button>
                </div>
                <input className="visually-hidden" type="file" ref={catalogPicker} tabIndex={-1}
                  aria-label="Torrent file for catalog lookup" accept=".torrent,application/x-bittorrent"
                  onChange={(event) => {
                    const torrent = event.target.files?.[0];
                    event.target.value = "";
                    if (torrent) void openArchive(torrent);
                  }} />
                <div className="dialog-actions"><button type="button" disabled={lookup.busy}
                  onClick={() => catalogPicker.current?.click()}>Find using .torrent…</button></div>
                {lookup.notice && <p className="muted" role="status">{lookup.notice}</p>}
                {lookup.error && <p className="error" role="alert">{lookup.error}</p>}
              </form>}
              {activeArchive && <div className="archive-details">
                <div className="archive-heading">
                  <ClientIcon name="archive" size={24} />
                  <div><h2>{asset.name}</h2><p>Ready to share</p></div>
                </div>
                {download && <div className="progress-status" role="status">
                  <span>Checking blocks · {download.done}/{download.total}</span>
                  <Meter value={downloadPercent} label="Download verification progress" />
                </div>}
                {!download && downloadResult?.status === "completed" &&
                  <p className="download-verified" role="status">✓ Verified download · {downloadResult.name}</p>}
                {!download && downloadResult?.status === "stopped" && <p className="muted" role="status">Download stopped.</p>}
                {!download && downloadResult?.status === "errored" && <p className="error" role="alert">{downloadResult.error}</p>}
                {tab === "General" && <dl className="properties">
                  <dt>Size</dt><dd>{size(asset.bytes)}</dd>
                  <dt>Storage blocks</dt><dd>{asset.pieces}</dd>
                  <dt>Source</dt><dd>Solana Code-In</dd>
                  {asset.mime && <><dt>Content type</dt><dd>{asset.mime}</dd></>}
                  <dt>Info Hash v1</dt><dd className="digest">{asset.info_hash}</dd>
                  <dt>SHA-256</dt><dd className="digest">{asset.sha256}</dd>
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
                {tab === "Blocks" && <table className="content-table block-table">
                  <thead><tr><th scope="col">Block</th><th scope="col">Codec</th><th scope="col">Code-In signature</th></tr></thead>
                  <tbody>{asset.blocks.map(({ signature, codec }, index) => <tr key={index}>
                    <th scope="row">{index + 1}</th><td>{codecs[codec]}</td><td className="digest">{signature}</td>
                  </tr>)}</tbody>
                </table>}
                {tab === "Links" && <div className="link-pane">
                  <label htmlFor="archive-link">Archive share link</label>
                  <input id="archive-link" value={archiveLink} readOnly onFocus={(event) => event.target.select()} />
                  {WALLET_WRITES_ENABLED && <>
                    <p className="muted">Older archives can be listed by infohash. A new listing pays IQ and Solana fees.</p>
                    <div className="dialog-actions">
                      <button type="button" disabled={busy || connecting || Boolean(listing?.message)}
                        onClick={wallet ? listArchive : connect}>{listing?.busy ? "Checking catalog…"
                          : wallet ? "List in catalog" : connecting ? "Connecting…" : "Connect wallet to list"}</button>
                    </div>
                    {listing?.message && <p role="status">{listing.message}</p>}
                    {(listing?.error || (!wallet && walletError)) &&
                      <p className="error" role="alert">{listing?.error || walletError}</p>}
                  </>}
                </div>}
              </div>}
            </div>
            {activeArchive && <div className="pane-tabs pane-tabs-bottom" role="group" aria-label="Details view">
              {archiveTabs.map((label) => (
                <button key={label} type="button" aria-pressed={tab === label} onClick={() => setTab(label)}>{label}</button>
              ))}
            </div>}
          </section>
        </div>}
      </main>
      <footer className="statusbar">
        <span>{hasDraft ? "1 draft" : "0 drafts"} · {recent.length} {recent.length === 1 ? "archive" : "archives"}</span>
        <span aria-live="polite">{copied === "share" ? "Share link copied"
          : copied === "donation" ? "Donation address copied"
            : copied === "workspace" ? "Workspace link copied"
            : copied === "failure" ? "Clipboard unavailable. Select the text to copy it."
              : download ? `Solana download · ${downloadPercent}%` : "Built by the IQ Labs community"}</span>
        <span title={wallet?.address}><i className={wallet ? "connected" : ""} aria-hidden="true" />
          {wallet ? `Wallet ${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)}` : "Wallet disconnected"}</span>
      </footer>
    </div>
  );
}
