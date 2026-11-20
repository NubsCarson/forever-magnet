import type { PublicKey } from "@solana/web3.js";
import type { CatalogResult } from "./catalog.ts";
import type { ArchiveFile, ChainArchive, DownloadProgress } from "./chain-archive.ts";
import type { ArchiveInput, ConnectionSettings } from "./gateway.ts";
import type { ArchivePlan, ArchivePublishQuote, ArchivePublishSession, ConnectedWallet, PublishProgress } from "./publisher.ts";
import type { BoardView, FileCategory } from "./board-location.ts";
import type { CopyTarget, Pane } from "./ui-types.ts";
import { errorMessage } from "./validation.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import SiteHeader from "./site-header.tsx";
import WorkspacePanel from "./workspace-panel.tsx";
import WebSeedPanel from "./web-seed-panel.tsx";
import MagnetShare from "./magnet-share.tsx";
import ArchiveBoard from "./archive-board.tsx";
import { boardUrl, readBoardLocation } from "./board-location.ts";
import PendingStatus from "./pending-status.tsx";
import { findCatalogArchive } from "./catalog.ts";
import { loadChainArchive, downloadChainFile } from "./chain-archive.ts";
import {
  applyConnectionSettings, DEFAULT_CONNECTION_SETTINGS, GENESIS_HASH, inscriptionLinks, parseArchiveInput, size,
  localTorrentOrigin, validateConnectionSettings, WALLET_WRITES_ENABLED,
} from "./gateway.ts";
import { importTorrent } from "./magnet.ts";
import { torrentFileInfoHash } from "./metainfo.ts";
import { saveDownload, shareUrl } from "./navigation.ts";
import {
  ARCHIVE_UPLOAD_FEE_ENABLED, BLOCK_SIZE, completeArchiveUpload, connectWallet, hasPendingUpload, MAX_FILE_BYTES,
  prepareArchive, publishArchive, publishCatalogPointer, quoteArchivePublish, returnUploadBalance,
} from "./publisher.ts";
import { WEB_SEED_LIMIT } from "./web-seed.ts";

type Stage = { phase: "preparing" | "checking"; progress: number }
  | ({ phase: "publishing" } & PublishProgress) | { phase: "prepared" | "quoting" | "returning" | "ready" };
interface Listing { busy?: boolean; message?: string; error?: string }
interface Lookup {
  busy?: boolean;
  error: string;
  notice?: string;
  importing?: boolean;
  importSource?: { magnet: string; infoHash: string } | null;
  progress?: number | null;
}
type Download = DownloadProgress & { signature: string; status: "downloading" };
type DownloadResult = { status: "completed"; name: string; bytes: number }
  | { status: "errored"; error: string } | { status: "stopped" };

const archiveSections = { Files: "page_white_text", Blocks: "database", Links: "link" };
const codecs = ["Raw", "DEFLATE", "Zstandard", "Brotli"];
const solAmount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 9 });

function Meter({ value, label }: { value: number; label: string }) {
  return <div className="meter">
    <progress max="100" value={value} aria-label={label} />
    <span>{value}%</span>
  </div>;
}

async function checkPreparedCatalog(plan: ArchivePlan, signal: AbortSignal): Promise<CatalogResult> {
  try { return await findCatalogArchive(plan.infoHash, signal, { prepared: plan }); }
  catch {
    signal.throwIfAborted();
    return { archive: null, incomplete: true };
  }
}

export default function Home() {
  const picker = useRef<HTMLInputElement>(null);
  const torrentPicker = useRef<HTMLInputElement>(null);
  const catalogPicker = useRef<HTMLInputElement>(null);
  const lookupField = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController>(null);
  const pendingLookup = useRef<AbortController>(null);
  const webSeedWrite = useRef(false);
  const displayedUrl = useRef(window.location.href);
  const receipts = useRef<string[]>([]);
  const uploadSession = useRef<ArchivePublishSession>({});
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState("");
  const [webSeedBusy, setWebSeedBusy] = useState(false);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [workspaceSeed, setWorkspaceSeed] = useState(() => new URLSearchParams(window.location.search).get("workspace"));
  const [file, setFile] = useState<File | null>(null);
  const [metainfo, setMetainfo] = useState<File | null>(null);
  const [plan, setPlan] = useState<ArchivePlan | null>(null);
  const [uploadApproval, setUploadApproval] = useState<{ quote: ArchivePublishQuote; owner: string } | null>(null);
  const [uploadRecovery, setUploadRecovery] = useState<{ receipt?: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogResult | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState("");
  const [signature, setSignature] = useState("");
  const [lookup, setLookup] = useState<Lookup>({ busy: false, error: "" });
  const [asset, setAsset] = useState<ChainArchive | null>(null);
  const [download, setDownload] = useState<Download | null>(null);
  const [downloadResults, setDownloadResults] = useState<Record<string, DownloadResult>>({});
  const [copied, setCopied] = useState("");
  const [drag, setDrag] = useState(false);
  const [pane, setPane] = useState<Pane>(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("id") || query.get("view") === "add-link") return "lookup";
    if (query.has("workspace")) return "workspace";
    return query.get("view") === "publish" ? "draft" : "board";
  });
  const [boardLocation, setBoardLocation] = useState(() => readBoardLocation(new URLSearchParams(window.location.search)));
  const [archiveSection, setArchiveSection] = useState<keyof typeof archiveSections | null>(null);
  const writing = stage?.phase === "preparing" || stage?.phase === "publishing";
  const busy = writing || stage?.phase === "checking" || stage?.phase === "quoting" || stage?.phase === "returning"
    || Boolean(download) || webSeedBusy || Boolean(listing?.busy) || Boolean(lookup.importing);
  const uploadPending = Boolean(uploadSession.current.started);
  const uploadQuote = uploadApproval && uploadApproval.owner === wallet?.address ? uploadApproval.quote : null;
  const uploadWalletMismatch = uploadPending && !uploadQuote;
  const storedUploadPending = Boolean(wallet && hasPendingUpload(wallet));
  const canRecoverUpload = uploadPending ? !uploadWalletMismatch : storedUploadPending;
  const draftLocked = busy || uploadPending;
  const recoveredReceipt = uploadRecovery?.receipt;

  const navigate = useCallback((url: URL) => {
    if (url.href !== window.location.href) window.history.pushState(window.history.state, "", url);
    displayedUrl.current = window.location.href;
  }, []);

  const onWebSeedWriteBusy = useCallback((value: boolean) => {
    webSeedWrite.current = value;
    setWebSeedBusy(value);
  }, []);

  const showArchive = useCallback((archive: ChainArchive) => {
    const id = archive.signature;
    if (new URLSearchParams(window.location.search).get("id") !== id) navigate(shareUrl("id", id));
    setAsset(archive);
    setSignature(id);
    setPane("archive");
    setArchiveSection(null);
    setLookup({ busy: false, error: "" });
    setListing(null);
  }, [navigate]);

  useEffect(() => {
    const provider = wallet?.provider;
    if (!wallet || !provider?.on || !provider.removeListener) return;
    const disconnect = () => setWallet(null);
    const accountChanged = (key?: PublicKey | null) => { if (key?.toString() !== wallet.address) disconnect(); };
    provider.on("disconnect", disconnect);
    provider.on("accountChanged", accountChanged);
    return () => {
      provider.removeListener?.("disconnect", disconnect);
      provider.removeListener?.("accountChanged", accountChanged);
    };
  }, [wallet]);

  function clearPlan() {
    receipts.current = [];
    uploadSession.current = {};
    setPlan(null);
    setUploadApproval(null);
    setUploadRecovery(null);
    setCatalog(null);
    setStage(null);
    setError("");
  }

  function select(candidate?: File) {
    if (!candidate || active.current || webSeedWrite.current || uploadSession.current.started) return false;
    inspectDraft();
    if (!candidate.size || candidate.size > MAX_FILE_BYTES) {
      setError("Choose a nonempty file up to 100 MiB.");
      return false;
    }
    if (file) setMetainfo(null);
    setFile(candidate);
    clearPlan();
    return true;
  }

  async function connect() {
    if (wallet || connecting || busy || active.current || webSeedWrite.current) return;
    setWalletError("");
    setConnecting(true);
    try { setWallet(await connectWallet()); }
    catch (failure) { setWalletError(errorMessage(failure)); }
    finally { setConnecting(false); }
  }

  async function disconnect() {
    if (!wallet || connecting || busy || active.current || webSeedWrite.current) return;
    setWalletError("");
    setConnecting(true);
    try {
      await wallet.provider.disconnect?.();
      setWallet(null);
    } catch (failure) { setWalletError(errorMessage(failure)); }
    finally { setConnecting(false); }
  }

  async function prepare(candidate: File, metadata: Blob | null) {
    if (active.current || webSeedWrite.current || uploadSession.current.started) return;
    setError("");
    setCopied("");
    const control = new AbortController();
    active.current = control;
    setStage({ phase: "preparing", progress: 0 });
    try {
      const result = await prepareArchive(candidate, {
        signal: control.signal,
        ...(metadata ? { metainfo: metadata } : {}),
        onProgress: (progress) => setStage({ phase: "preparing", progress }),
      });
      control.signal.throwIfAborted();
      setStage({ phase: "checking", progress: 100 });
      const matches = await checkPreparedCatalog(result, control.signal);
      control.signal.throwIfAborted();
      receipts.current = [];
      setPlan(result);
      setUploadApproval(null);
      setUploadRecovery(null);
      setCatalog(matches);
      setStage({ phase: "prepared" });
    } catch (failure) {
      if (!control.signal.aborted) {
        setError(errorMessage(failure));
        setStage(null);
      }
    } finally {
      active.current = null;
    }
  }

  async function reviewUploadFee() {
    if (!plan || !wallet || !WALLET_WRITES_ENABLED || active.current || uploadWalletMismatch) return;
    const control = new AbortController();
    active.current = control;
    setStage({ phase: "quoting" });
    setError("");
    try {
      const quote = await quoteArchivePublish(plan, wallet, control.signal);
      control.signal.throwIfAborted();
      if (!quote) throw new Error("The upload fee is unavailable.");
      setUploadApproval({ quote, owner: wallet.address });
    } catch (failure) {
      if (!control.signal.aborted) setError(errorMessage(failure));
    } finally {
      if (!control.signal.aborted) setStage({ phase: "prepared" });
      active.current = null;
    }
  }

  async function reclaimUploadBalance() {
    if (!wallet || !canRecoverUpload || !WALLET_WRITES_ENABLED || active.current) return;
    const control = new AbortController();
    active.current = control;
    setStage({ phase: "returning" });
    setError("");
    try {
      const session = uploadSession.current.started ? uploadSession.current : {};
      const receipt = await returnUploadBalance(wallet, session, control.signal);
      control.signal.throwIfAborted();
      uploadSession.current = {};
      setUploadApproval(null);
      setUploadRecovery(receipt ? { receipt } : {});
    } catch (failure) {
      if (!control.signal.aborted) setError(errorMessage(failure));
    } finally {
      if (!control.signal.aborted) setStage(plan ? { phase: "prepared" } : null);
      active.current = null;
    }
  }

  async function publish() {
    if (!plan || !wallet || !WALLET_WRITES_ENABLED || active.current || (ARCHIVE_UPLOAD_FEE_ENABLED && !uploadQuote)) return;
    const control = new AbortController();
    active.current = control;
    setError("");
    setCopied("");
    try {
      if (!catalog?.archive && !canRecoverUpload && !receipts.current.some(Boolean)) {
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
        setStage({ phase: "publishing", ...progress }), uploadQuote, uploadSession.current);
      control.signal.throwIfAborted();
      pendingLookup.current?.abort();
      setLookup({ busy: false, error: "" });
      const archive = await loadChainArchive(id, control.signal);
      control.signal.throwIfAborted();
      if (archive.sha256 !== plan.sha256 || archive.bytes !== plan.bytes || archive.info_hash !== plan.infoHash) {
        throw new Error("The on-chain archive manifest differs from the prepared archive.");
      }
      if (uploadSession.current.started) await completeArchiveUpload(wallet, uploadSession.current, control.signal);
      control.signal.throwIfAborted();
      showArchive(archive);
      setStage({ phase: "ready" });
      setFile(null);
      setMetainfo(null);
      setPlan(null);
      setUploadApproval(null);
      setCatalog(null);
      receipts.current = [];
      uploadSession.current = {};
    } catch (failure) {
      if (!control.signal.aborted) {
        setError(errorMessage(failure));
        setStage({ phase: "prepared" });
      }
    } finally {
      active.current = null;
    }
  }

  const openArchive = useCallback(async (value: string | File) => {
    if (active.current || webSeedWrite.current || uploadSession.current.started) return;
    pendingLookup.current?.abort();
    const control = new AbortController();
    pendingLookup.current = control;
    setSignature(typeof value === "string" ? value : "");
    setPane("lookup");
    setLookup({ busy: true, error: "" });
    setCopied("");
    try {
      const parsed: ArchiveInput = typeof value === "string" ? parseArchiveInput(value) :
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
          : "No matching archive was found in the configured RPC history.",
          importSource: typeof value === "string" && /^magnet:\?/i.test(value.trim())
            ? { magnet: value.trim(), infoHash: parsed.infoHash } : null,
        });
        return;
      }
      const archive = await loadChainArchive(parsed.id, control.signal);
      if (parsed.expectedHash && archive.info_hash !== parsed.expectedHash) {
        throw new Error("The magnet does not match the verified archive’s infohash.");
      }
      if (!control.signal.aborted) showArchive(archive);
    } catch (failure) {
      if (!control.signal.aborted) {
        setLookup({ busy: false, error: errorMessage(failure) });
      }
    } finally {
      if (pendingLookup.current === control) pendingLookup.current = null;
    }
  }, [showArchive]);

  async function downloadMagnet() {
    if (busy || !lookup.importSource) return;
    const source = lookup.importSource;
    const control = new AbortController();
    pendingLookup.current?.abort();
    pendingLookup.current = control;
    setLookup({ importSource: source, importing: true, error: "" });
    try {
      const { file: payload, metainfo: original } = await importTorrent(source.magnet, source.infoHash, control.signal,
        (progress) => setLookup({ importSource: source, importing: true, progress, error: "" }));
      control.signal.throwIfAborted();
      pendingLookup.current = null;
      if (!select(payload)) {
        setLookup({ importSource: source, error: "" });
        return;
      }
      setMetainfo(original);
      await prepare(payload, original);
    } catch (failure) {
      if (!control.signal.aborted) setLookup({ importSource: source, error: errorMessage(failure) });
    } finally {
      if (pendingLookup.current === control) pendingLookup.current = null;
    }
  }

  async function listArchive() {
    if (!activeArchive || !wallet || !WALLET_WRITES_ENABLED || active.current || webSeedWrite.current) return;
    const control = new AbortController();
    active.current = control;
    setListing({ busy: true });
    try {
      const match = await findCatalogArchive(activeArchive.info_hash, control.signal, { prepared: activeArchive, requireBoard: true });
      if (match.incomplete) throw new Error("The catalog could not be checked. Try again before paying to list this archive.");
      if (!match.archive) await publishCatalogPointer(activeArchive, wallet, control.signal);
      control.signal.throwIfAborted();
      setListing({ message: match.archive ? "A matching archive is already on the board." : "Archive listed on the board." });
    } catch (failure) {
      if (!control.signal.aborted) setListing({ error: errorMessage(failure) });
    } finally {
      active.current = null;
    }
  }

  function installConnections(settings: ConnectionSettings) {
    if (active.current || webSeedWrite.current) throw new Error("Wait for the active transfer or web seed write to finish.");
    const saved = applyConnectionSettings(settings);
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    setError("");
    setCatalog(null);
    if (!uploadSession.current.started) setUploadApproval(null);
    setListing(null);
    setWalletError("");
    setConnectionRevision((revision) => revision + 1);
    if (!GENESIS_HASH) {
      setAsset(null);
      if (pane === "archive") setPane("lookup");
    }
    return saved;
  }

  async function saveConnections(values: ConnectionSettings, signal: AbortSignal) {
    const settings = await validateConnectionSettings(values, signal);
    signal.throwIfAborted();
    return installConnections(settings);
  }

  useEffect(() => {
    function restoreLocation() {
      if (active.current || webSeedWrite.current || uploadSession.current.started) {
        window.history.pushState(window.history.state, "", displayedUrl.current);
        return;
      }
      displayedUrl.current = window.location.href;
      pendingLookup.current?.abort();
      setLookup({ busy: false, error: "" });
      setCopied("");
      const query = new URLSearchParams(window.location.search);
      setBoardLocation(readBoardLocation(query));
      const id = query.get("id");
      if (query.has("id")) {
        if (query.has("workspace")) setWorkspaceSeed(query.get("workspace"));
        void openArchive(id ?? "");
      } else if (query.has("workspace")) {
        setWorkspaceSeed(query.get("workspace"));
        setPane("workspace");
      } else {
        setSignature("");
        setPane(query.get("view") === "add-link" ? "lookup" : query.get("view") === "publish" ? "draft" : "board");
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
    if (stage?.phase !== "publishing" && stage?.phase !== "returning" && !uploadPending && !webSeedBusy && !listing?.busy) return;
    function confirmLeave(event: BeforeUnloadEvent) { event.preventDefault(); event.returnValue = true; }
    window.addEventListener("beforeunload", confirmLeave);
    return () => window.removeEventListener("beforeunload", confirmLeave);
  }, [stage?.phase, uploadPending, webSeedBusy, listing?.busy]);

  async function downloadFromSolana(entry?: ArchiveFile | null) {
    if (!asset || active.current) return;
    if (!entry) {
      setArchiveSection("Files");
      return;
    }
    const control = new AbortController();
    active.current = control;
    const signature = asset.signature;
    setCopied("");
    setDownload({ signature, done: 0, total: Math.ceil(asset.bytes / BLOCK_SIZE), status: "downloading" });
    let result: DownloadResult | undefined;
    try {
      const blob = await downloadChainFile(asset, entry, {
        signal: control.signal,
        onProgress: (progress) => setDownload({ signature, ...progress, status: "downloading" }),
      });
      control.signal.throwIfAborted();
      saveDownload(blob, entry.name.split("/").at(-1) ?? entry.name);
      result = { status: "completed", name: entry.name, bytes: blob.size };
    } catch (failure) {
      result = control.signal.aborted ? { status: "stopped" } : { status: "errored", error: errorMessage(failure) };
    } finally {
      active.current = null;
      setDownload(null);
      const completed = result;
      if (completed) setDownloadResults((current) => ({ ...current, [signature]: completed }));
    }
  }

  async function copy(value: string, kind: CopyTarget) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      return true;
    } catch {
      setCopied("failure");
      if (kind === "share") setArchiveSection("Links");
      return false;
    }
  }

  const percent = stage?.phase === "publishing"
    ? Math.round((stage.done + stage.percent / 100) * 100 / stage.total)
    : stage && "progress" in stage ? stage.progress : undefined;
  const activeArchive = pane === "archive" ? asset : null;
  const downloadPercent = download ? Math.min(99, Math.floor(download.done * 100 / download.total)) : 0;
  const downloadResult = activeArchive && downloadResults[activeArchive.signature];
  const draftPercent = writing ? Math.min(100, Math.max(0, percent ?? 0)) : plan ? 100 : 0;
  const archiveLink = activeArchive ? shareUrl("id", activeArchive.signature).href : undefined;
  const explorerLinks = activeArchive ? inscriptionLinks(activeArchive.signature) : [];

  function addFile() {
    if (!draftLocked && !active.current && !webSeedWrite.current) picker.current?.click();
  }

  function inspectDraft() {
    if (draftLocked || active.current || webSeedWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    navigate(shareUrl("view", "publish"));
    setPane("draft");
  }

  function openInscription() {
    if (draftLocked || active.current || webSeedWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    setSignature("");
    setCopied("");
    navigate(shareUrl("view", "add-link"));
    setPane("lookup");
    lookupField.current?.focus();
  }

  function openBoard(view: BoardView = "home", query = "", categories: FileCategory[] = []) {
    if (draftLocked || active.current || webSeedWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    const location = { view, query, categories };
    navigate(boardUrl(location));
    setBoardLocation(location);
    setPane("board");
  }

  function updateBoardCategories(categories: FileCategory[]) {
    const location = { ...boardLocation, categories };
    if (location.view === "browse" || location.view === "recent") {
      const url = boardUrl(location);
      window.history.replaceState(window.history.state, "", url);
      displayedUrl.current = url.href;
    }
    setBoardLocation(location);
  }

  function searchBoard(query: string) {
    let parsed;
    try { parsed = parseArchiveInput(query); }
    catch { /* Plain names filter the public board. */ }
    if (parsed && parsed.kind !== "external") void openArchive(query);
    else openBoard("browse", query.trim(), pane === "board" ? boardLocation.categories : []);
  }

  return (
    <div className={pane === "board" && boardLocation.view === "home" ? "client-window partner-home" : "client-window"}>
      <SiteHeader busy={busy} uploadPending={uploadPending} copy={copy} walletAddress={wallet?.address ?? null} connecting={connecting}
        walletError={walletError} connect={connect} disconnect={disconnect} goHome={() => openBoard()}
        boardView={boardLocation.view} openBrowse={() => openBoard("categories")} openRecent={() => openBoard("recent")}
        searchBoard={searchBoard}
        openPublish={inspectDraft} pane={pane}
        onSaveConnections={saveConnections} onResetConnections={() => installConnections(DEFAULT_CONNECTION_SETTINGS)}
        openInscription={openInscription} />
      <input className="visually-hidden" type="file" ref={picker} aria-label="File to publish" tabIndex={-1}
        onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} />
      <main className="client-workspace">
        {pane === "board" ? <ArchiveBoard key={`${connectionRevision}:${boardLocation.view}`} location={boardLocation}
          openArchive={openArchive} searchBoard={searchBoard} openPublish={inspectDraft} openImport={openInscription}
          onQueryChange={(query) => setBoardLocation((current) => ({ ...current, query }))}
          onCategoriesChange={updateBoardCategories}
          openBrowse={() => openBoard("categories")} openRecent={() => openBoard("recent")}
          openCategory={(category) => openBoard("browse", "", category ? [category] : [])} openSearch={() => openBoard()} />
          : pane === "workspace" && workspaceSeed !== null ? <WorkspacePanel openArchive={openArchive} copy={copy} copied={copied}
          routeSeed={workspaceSeed}
          connectionRevision={connectionRevision} />
          : <div className="main-pane">
          <section className="inspector" aria-label={activeArchive ? "Archive details" : pane === "lookup" ? "Open an archive" : "Publish"}>
            <div className="pane-body">
              {pane === "draft" && <form className="draft-form" onSubmit={(event) => {
                event.preventDefault();
                if (file) void prepare(file, metainfo);
              }}>
                <div className="draft-head">
                  <h2>Publish a file</h2><span className="muted">{size(MAX_FILE_BYTES)} maximum</span>
                </div>
                <div className={drag ? "payload-field drag" : "payload-field"}
                  onDragOver={(event) => { event.preventDefault(); if (!draftLocked) setDrag(true); }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(event) => { event.preventDefault(); setDrag(false); select(event.dataTransfer.files[0]); }}>
                  <div className="payload-name">
                    <strong>{file ? file.name : "Drop a file here"}</strong>
                    <span>{file ? size(file.size) : "or choose a file from this device"}</span>
                  </div>
                  <button type="button" data-icon="folder" disabled={draftLocked} onClick={addFile}>{file ? "Replace…" : "Browse…"}</button>
                </div>
                <div className="torrent-field">
                  <div><strong>{metainfo ? metainfo.name : "Existing .torrent"}</strong>
                    <span>Optional · Preserve the infohash of a public single-file v1 torrent</span></div>
                  <input className="visually-hidden" type="file" ref={torrentPicker} tabIndex={-1}
                    aria-label="Existing single-file .torrent (optional)" accept=".torrent,application/x-bittorrent"
                    disabled={draftLocked} onChange={(event) => { setMetainfo(event.target.files?.[0] ?? null); clearPlan(); }} />
                  {metainfo ? <button type="button" data-icon="cross" disabled={draftLocked} onClick={() => {
                    if (torrentPicker.current) torrentPicker.current.value = "";
                    setMetainfo(null);
                    clearPlan();
                  }}>Clear torrent</button> : <button type="button" data-icon="attach" disabled={draftLocked}
                    onClick={() => torrentPicker.current?.click()}>Attach .torrent…</button>}
                </div>
                {!WALLET_WRITES_ENABLED && <p className="muted">Publishing requires a Solana RPC and its network genesis hash.</p>}
                {error && <p className="error" role="alert">{error}</p>}
                {uploadRecovery && <p role="status">{recoveredReceipt
                  ? "Burner session closed. This archive was already published."
                  : "Burner session closed."}</p>}
                {storedUploadPending && !uploadPending && !busy && <p role="status">
                  You have a pending burner session. Prepare the same file and any attached .torrent to resume,
                  or return its unused funds.</p>}
                {plan && <div className="prepared">
                  <h3>Prepared archive</h3>
                  <dl className="properties">
                    <dt>Original size</dt><dd>{size(plan.bytes)}</dd>
                    <dt>Stored blocks</dt><dd>{size(plan.storedBytes)}</dd>
                    <dt>Code-In objects</dt><dd>{plan.blocks.length + 1}</dd>
                    <dt>Infohash</dt><dd className="digest">{plan.infoHash}</dd>
                  </dl>
                  {uploadQuote && <>
                    <h3>Upload costs</h3>
                    <dl className="properties">
                      <dt>App upload fee</dt><dd>{solAmount.format(uploadQuote.appFeeLamports / 1_000_000_000)} SOL</dd>
                      {uploadQuote.retainedRentLamports > 0 && <>
                        <dt>First-time IQ account rent</dt><dd>{solAmount.format(uploadQuote.retainedRentLamports / 1_000_000_000)} SOL</dd>
                      </>}
                      <dt>Maximum wallet funding</dt><dd>{solAmount.format(uploadQuote.fundingLamports / 1_000_000_000)} SOL</dd>
                      <dt>Fee recipient</dt><dd className="digest">{uploadQuote.recipient}</dd>
                    </dl>
                    <p className="muted">Your wallet funds the burner and pays the funding transaction's network fee.
                      The burner pays IQ and Solana costs and pays the app fee once when the archive is published.
                      Unused spendable funds return to your wallet. Solana holds any rent reserved for IQ accounts.</p>
                  </>}
                  {ARCHIVE_UPLOAD_FEE_ENABLED && !uploadQuote && !uploadPending && <p className="muted">
                    Reviewing the fee asks your wallet to sign a message to unlock your burner.
                    Publishing requires separate wallet approval for the SOL deposit.</p>}
                  {!ARCHIVE_UPLOAD_FEE_ENABLED && <p className="muted">Your wallet approves the Code-In transactions and pays the fees.</p>}
                  {uploadPending && !busy && <p role="status">{uploadWalletMismatch
                    ? "Reconnect the wallet that started this upload."
                    : "Resume this upload or return the unused burner balance before replacing the file."}</p>}
                  {catalog?.archive && <p role="status">
                    Matching archive found. Open it to reuse the existing copy without paying to upload.
                  </p>}
                  {catalog?.incomplete && <p className="muted" role="status">
                    The catalog search was incomplete. A matching archive may still exist.
                  </p>}
                </div>}
                {stage?.phase === "checking" && <PendingStatus>Checking the archive catalog…</PendingStatus>}
                {stage?.phase === "quoting" && <PendingStatus>Calculating upload costs…</PendingStatus>}
                {stage?.phase === "returning" && <PendingStatus>Returning unused burner funds…</PendingStatus>}
                {writing && <div className="progress-status" role="status">
                  <span>{stage.phase === "publishing" ? `Writing on IQ · ${stage.done}/${stage.total} verified`
                    : "Preparing in this browser"}</span>
                  <Meter value={draftPercent} label="Preparation or publication progress" />
                </div>}
                <div className="dialog-actions">
                  {recoveredReceipt && <button type="button" data-icon="folder_go" disabled={draftLocked}
                    onClick={() => void openArchive(recoveredReceipt)}>Open archive</button>}
                  {(canRecoverUpload || uploadWalletMismatch) && <button type="button" data-icon="coins"
                    disabled={busy || uploadWalletMismatch || !WALLET_WRITES_ENABLED} onClick={reclaimUploadBalance}>
                    Return unused funds</button>}
                  {!plan ? <button type="submit" className="default-button" data-icon="package" disabled={!file || busy}>Prepare file</button>
                    : <>
                      {catalog?.archive && <button type="button" className="default-button" data-icon="folder_go" disabled={draftLocked}
                        onClick={() => { if (catalog.archive) showArchive(catalog.archive); }}>Open existing archive</button>}
                      {!wallet && <button type="button" data-icon="key" disabled={!WALLET_WRITES_ENABLED || busy || connecting}
                        onClick={connect}>{connecting ? "Connecting…" : "Connect wallet"}</button>}
                      {ARCHIVE_UPLOAD_FEE_ENABLED && !uploadQuote
                        ? <button type="button" data-icon="coins" className={catalog?.archive ? undefined : "default-button"}
                          disabled={!wallet || busy || !WALLET_WRITES_ENABLED || uploadWalletMismatch} onClick={reviewUploadFee}>Review upload fee</button>
                        : <button type="button" data-icon="page_white_put" className={catalog?.archive ? undefined : "default-button"}
                          disabled={!wallet || busy || !WALLET_WRITES_ENABLED || stage?.phase === "ready"} onClick={publish}>
                          {canRecoverUpload ? "Resume upload" : uploadQuote ? "Fund burner and publish"
                            : catalog?.archive ? "Publish another copy" : "Publish with wallet"}
                        </button>}
                    </>}
                </div>
              </form>}
              {pane === "lookup" && <form className="lookup-form" onSubmit={(event) => {
                event.preventDefault();
                void openArchive(signature);
              }}>
                <h2>Open an archive</h2>
                <label htmlFor="signature">Archive link, magnet, or v1 infohash</label>
                <div className="open-row">
                  <input id="signature" ref={lookupField} disabled={lookup.importing} value={signature} onChange={(event) => {
                    pendingLookup.current?.abort();
                    setSignature(event.target.value);
                    setLookup({ busy: false, error: "" });
                  }}
                    placeholder="Enter a signature, link, or infohash" spellCheck={false}
                    autoFocus={new URLSearchParams(window.location.search).get("view") === "add-link"} />
                  <button type="submit" className="default-button" data-icon="folder_go" disabled={!signature.trim() || lookup.busy || lookup.importing}>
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
                <div className="dialog-actions"><button type="button" data-icon="page_white_find" disabled={lookup.busy || lookup.importing}
                  onClick={() => catalogPicker.current?.click()}>Find using .torrent…</button></div>
                {lookup.busy && <PendingStatus>Opening archive…</PendingStatus>}
                {lookup.notice && <p className="muted" role="status">{lookup.notice}</p>}
                {lookup.importSource && localTorrentOrigin() && <div className="dialog-actions">
                  {lookup.importing ? <>
                    {lookup.progress == null ? <PendingStatus>Waiting for torrent peers…</PendingStatus>
                      : <div className="progress-status" role="status"><span>Downloading from peers</span>
                        <Meter value={lookup.progress} label="Torrent download progress" />
                      </div>}
                    <button type="button" data-icon="control_stop" onClick={() => {
                      pendingLookup.current?.abort();
                      setLookup({ importSource: lookup.importSource ?? null, notice: "Stopped waiting. The local peer may continue the download.", error: "" });
                    }}>Stop waiting</button>
                  </> : <button type="button" data-icon="link_add" onClick={downloadMagnet}>Clone magnet from peers</button>}
                </div>}
                {lookup.importSource && !localTorrentOrigin() &&
                  <p className="muted">Open Forever Magnet with its local BitTorrent peer to clone from this swarm.</p>}
                {lookup.error && <p className="error" role="alert">{lookup.error}</p>}
              </form>}
              {activeArchive && <div className="archive-details">
                <header className="archive-heading"><h2>{activeArchive.name}</h2></header>
                <div className="archive-metadata">
                  <dl className="properties">
                    <dt>Size</dt><dd>{size(activeArchive.bytes)}</dd>
                    <dt>Storage blocks</dt><dd>{activeArchive.pieces}</dd>
                    <dt>Source</dt><dd>Solana Code-In</dd>
                    {activeArchive.mime && <><dt>Content type</dt><dd>{activeArchive.mime}</dd></>}
                  </dl>
                  <dl className="properties">
                    <dt>Info Hash v1</dt><dd className="digest">{activeArchive.info_hash}</dd>
                    <dt>SHA-256</dt><dd className="digest">{activeArchive.sha256}</dd>
                    <dt>Inscription</dt><dd>
                      <span className="digest">{activeArchive.signature}</span>
                      {explorerLinks.length > 0 && <div className="inscription-links">
                        {explorerLinks.map(({ label, href }) => <a key={label} href={href} target="_blank" rel="noopener noreferrer" data-icon="link">{label}</a>)}
                      </div>}
                    </dd>
                  </dl>
                </div>
                <MagnetShare key={activeArchive.signature} archive={activeArchive} busy={busy}>
                  <button type="button" className="classic-link" data-icon="arrow_down" disabled={busy}
                    onClick={() => void downloadFromSolana(activeArchive.singleFile ? activeArchive.files[0] : null)}>Download</button>
                  {download && <button type="button" className="classic-link" data-icon="control_stop"
                    onClick={() => active.current?.abort()}>Stop</button>}
                  <button type="button" className="classic-link" data-icon="page_white_copy" disabled={!archiveLink}
                    onClick={() => { if (archiveLink) void copy(archiveLink, "share"); }}>Copy Link</button>
                </MagnetShare>
                {archiveSection !== "Links" && activeArchive.singleFile && activeArchive.bytes <= WEB_SEED_LIMIT &&
                  <div className="dialog-actions"><button type="button" data-icon="package" disabled={busy}
                    onClick={() => setArchiveSection("Links")}>Get IQ-backed .torrent</button></div>}
                {download && <div className="progress-status" role="status">
                  <span>Checking blocks · {download.done}/{download.total}</span>
                  <Meter value={downloadPercent} label="Download verification progress" />
                </div>}
                {!download && downloadResult?.status === "completed" &&
                  <p className="download-verified" role="status">✓ Verified download · {downloadResult.name}</p>}
                {!download && downloadResult?.status === "stopped" && <p className="muted" role="status">Download stopped.</p>}
                {!download && downloadResult?.status === "errored" && <p className="error" role="alert">{downloadResult.error}</p>}
                <div className="classic-nav archive-section-links" role="group" aria-label="Archive sections">
                  {(Object.keys(archiveSections) as (keyof typeof archiveSections)[]).map((label) => (
                    <button key={label} type="button" className="classic-link" data-icon={archiveSections[label]}
                      disabled={webSeedBusy} aria-expanded={archiveSection === label} aria-controls="archive-extra"
                      onClick={() => setArchiveSection(archiveSection === label ? null : label)}>{label}</button>
                  ))}
                </div>
                <div id="archive-extra" hidden={archiveSection === null}>
                  {archiveSection === "Files" && <table className="content-table">
                    <thead><tr><th scope="col">File</th><th scope="col">Size</th><th scope="col"><span className="visually-hidden">Action</span></th></tr></thead>
                    <tbody>{activeArchive.files.map((entry) => <tr key={entry.name}>
                      <th scope="row">{entry.name}</th><td>{size(entry.bytes)}</td><td>
                        <button type="button" data-icon="arrow_down" disabled={busy} onClick={() => void downloadFromSolana(entry)}>Download</button>
                      </td>
                    </tr>)}</tbody>
                  </table>}
                  {archiveSection === "Blocks" && <table className="content-table block-table">
                    <thead><tr><th scope="col">Block</th><th scope="col">Codec</th><th scope="col">Code-In signature</th></tr></thead>
                    <tbody>{activeArchive.blocks.map(({ signature, codec }, index) => <tr key={index}>
                      <th scope="row">{index + 1}</th><td>{codecs[codec]}</td><td className="digest">{signature}</td>
                    </tr>)}</tbody>
                  </table>}
                  {archiveSection === "Links" && <div className="link-pane">
                    <label htmlFor="archive-link">Archive share link</label>
                    <input id="archive-link" value={archiveLink} readOnly onFocus={(event) => event.target.select()} />
                    {WALLET_WRITES_ENABLED && <>
                      <p className="muted">Add an older archive to the public board. A new listing pays IQ and Solana fees.</p>
                      <div className="dialog-actions">
                        <button type="button" data-icon={wallet ? "link_add" : "key"} disabled={busy || connecting || Boolean(listing?.message)}
                          onClick={wallet ? listArchive : connect}>{listing?.busy ? "Checking catalog…"
                            : wallet ? "List on board" : connecting ? "Connecting…" : "Connect wallet to list"}</button>
                      </div>
                      {listing?.busy && <PendingStatus>Checking the board listing…</PendingStatus>}
                      {listing?.message && <p role="status">{listing.message}</p>}
                      {listing?.error && <p className="error" role="alert">{listing.error}</p>}
                    </>}
                    <WebSeedPanel key={`${activeArchive.signature}:${connectionRevision}`} archive={activeArchive} wallet={wallet}
                      connect={connect} connecting={connecting}
                      busy={busy} onWriteBusy={onWebSeedWriteBusy} />
                  </div>}
                </div>
              </div>}
            </div>
          </section>
        </div>}
      </main>
      <footer className="statusbar">
        <span aria-live="polite">{copied === "share" ? "Share link copied"
          : copied === "donation" ? "Donation address copied"
            : copied === "workspace" ? "Workspace link copied"
            : copied === "failure" ? "Clipboard unavailable. Select the text to copy it."
              : download ? `Solana download · ${downloadPercent}%` : null}</span>
      </footer>
    </div>
  );
}
