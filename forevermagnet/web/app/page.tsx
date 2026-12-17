import type { PublicKey } from "@solana/web3.js";
import type { ReactNode } from "react";
import type { CatalogResult } from "./catalog.ts";
import type { ArchiveFile, ChainArchive, DownloadProgress } from "./chain-archive.ts";
import type { ArchiveInput, ConnectionSettings } from "./gateway.ts";
import type { ArchivePlan, ArchivePublishQuote, ArchivePublishSession, ConnectedWallet, PublishProgress, WalletOption } from "./publisher.ts";
import type { BoardLocation, BoardView, FileCategory } from "./board-location.ts";
import type { Pane } from "./ui-types.ts";
import { errorMessage } from "./validation.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import SiteHeader from "./site-header.tsx";
import UploadGateway from "./upload-gateway.tsx";
import WebSeedPanel from "./web-seed-panel.tsx";
import ArchiveBoard from "./archive-board.tsx";
import { boardUrl, classify, fileCategories, readBoardLocation } from "./board-location.ts";
import PendingStatus from "./pending-status.tsx";
import { findCatalogArchive } from "./catalog.ts";
import { loadChainArchive, downloadChainFile } from "./chain-archive.ts";
import {
  applyConnectionSettings, checkGatewayHealth, connectionSettings, DEFAULT_CONNECTION_SETTINGS, DONATION_ADDRESS,
  gatewayOrigin, GENESIS_HASH, inscriptionLinks, parseArchiveInput, size, STREAMED_WEB_SEEDS_ENABLED, surfpoolWalletEnabled,
  validateConnectionSettings, WALLET_WRITES_ENABLED, WEIGHTS_URL, weightsRunUrl,
} from "./gateway.ts";
import { resolveSourceTorrent } from "./convert-torrent.ts";
import { saveDownload, shareUrl } from "./navigation.ts";
import {
  ARCHIVE_UPLOAD_FEE_ENABLED, BLOCK_SIZE, completeArchiveUpload, connectWallet, discoverWallets, hasPendingUpload, MAX_FILE_BYTES,
  prepareArchive, publishArchive, publishCatalogPointer, quoteArchivePublish, returnUploadBalance, subscribeWallets,
} from "./publisher.ts";
import { WEB_SEED_LIMIT } from "./web-seed.ts";

type Stage = { phase: "preparing" | "checking"; progress: number }
  | ({ phase: "publishing" } & PublishProgress) | { phase: "prepared" | "quoting" | "returning" | "ready" };
interface Listing { busy?: boolean; message?: string; error?: string }
interface Lookup {
  busy?: boolean;
  error: string;
  notice?: string;
}
type Download = DownloadProgress & { signature: string; status: "downloading" };
type DownloadResult = { status: "completed"; name: string; bytes: number }
  | { status: "errored"; error: string } | { status: "stopped" };

const archiveSections = ["Files", "Blocks", "Links"] as const;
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

const addViews = { add: "publish", draft: "file", convert: "add-link" } as const;

function paneForLocation(query: URLSearchParams): Pane {
  if (query.has("id")) return "lookup";
  switch (query.get("view")) {
    case addViews.add: return "add";
    case addViews.draft: return "draft";
    case addViews.convert: return "convert";
    default: return "board";
  }
}

export default function Home() {
  const picker = useRef<HTMLInputElement>(null);
  const [sourceMagnet, setSourceMagnet] = useState("");
  const [sourceTorrent, setSourceTorrent] = useState<File | null>(null);
  const [sourcePayload, setSourcePayload] = useState<File | null>(null);
  const active = useRef<AbortController>(null);
  const pendingLookup = useRef<AbortController>(null);
  const webSeedWrite = useRef(false);
  const displayedUrl = useRef(window.location.href);
  const receipts = useRef<string[]>([]);
  const uploadSession = useRef<ArchivePublishSession>({});
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [wallets, setWallets] = useState<WalletOption[]>(() => discoverWallets());
  const [walletPickerOpen, setWalletPickerOpen] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [walletError, setWalletError] = useState<ReactNode>(null);
  const [webSeedBusy, setWebSeedBusy] = useState(false);
  const [connectionRevision, setConnectionRevision] = useState(0);
  const [file, setFile] = useState<File | null>(null);
  const importedFileCleanup = useRef<(() => Promise<void>) | undefined>(undefined);
  const [metainfo, setMetainfo] = useState<File | null>(null);
  const [plan, setPlan] = useState<ArchivePlan | null>(null);
  const [uploadApproval, setUploadApproval] = useState<ArchivePublishQuote | null>(null);
  const [uploadRecovery, setUploadRecovery] = useState<{ receipt?: string } | null>(null);
  const [catalog, setCatalog] = useState<CatalogResult | null>(null);
  const [listing, setListing] = useState<Listing | null>(null);
  const [unlisted, setUnlisted] = useState<{ archive: ChainArchive; revision: number } | null>(null);
  const [stage, setStage] = useState<Stage | null>(null);
  const [error, setError] = useState("");
  const [lookup, setLookup] = useState<Lookup>({ busy: false, error: "" });
  const [asset, setAsset] = useState<ChainArchive | null>(null);
  const [download, setDownload] = useState<Download | null>(null);
  const [downloadResults, setDownloadResults] = useState<Record<string, DownloadResult>>({});
  const [drag, setDrag] = useState(false);
  const [pane, setPane] = useState<Pane>(() => paneForLocation(new URLSearchParams(window.location.search)));
  const [boardLocation, setBoardLocation] = useState(() => readBoardLocation(new URLSearchParams(window.location.search)));
  const [archiveSection, setArchiveSection] = useState<(typeof archiveSections)[number] | "Publish seed" | null>(null);
  const writing = stage?.phase === "preparing" || stage?.phase === "publishing";
  const busy = writing || stage?.phase === "checking" || stage?.phase === "quoting" || stage?.phase === "returning"
    || Boolean(download) || webSeedBusy || Boolean(listing?.busy);
  const uploadPending = Boolean(uploadSession.current.started);
  const uploadQuote = uploadApproval && uploadApproval.owner === wallet?.address ? uploadApproval : null;
  const uploadWalletMismatch = uploadPending && !uploadQuote;
  const storedUploadPending = Boolean(wallet && !busy && !uploadPending && hasPendingUpload(wallet));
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
    setPane("archive");
    setArchiveSection("Files");
    setLookup({ busy: false, error: "" });
    setListing(null);
  }, [navigate]);

  useEffect(() => {
    setWallets(discoverWallets());
    return subscribeWallets(() => setWallets(discoverWallets()));
  }, []);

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
    if (!candidate || active.current || webSeedWrite.current || uploadSession.current.started) return;
    if (lookup.busy) return;
    if (!candidate.size || candidate.size > MAX_FILE_BYTES) {
      setError(candidate.size ? "This file exceeds the archive block limit." : "Choose a nonempty file.");
      return;
    }
    if (metainfo) return;
    setFile(candidate);
    clearPlan();
  }

  async function connect(walletId?: string) {
    if (wallet || connecting || busy || active.current || webSeedWrite.current) return;
    if (!walletId && !surfpoolWalletEnabled) {
      const detected = discoverWallets();
      setWallets(detected);
      if (detected.length > 1) {
        setWalletError("");
        setWalletPickerOpen(true);
        return;
      }
    }
    setWalletPickerOpen(false);
    setWalletError("");
    setConnecting(true);
    try {
      const account = await connectWallet(walletId);
      setWallet(account);
      if (!account) setWalletError(<>Install or enable a Solana wallet such as{" "}
        <a href="https://phantom.com/download" target="_blank" rel="noopener noreferrer">Phantom</a>,{" "}
        <a href="https://solflare.com/download" target="_blank" rel="noopener noreferrer">Solflare</a>, or{" "}
        <a href="https://backpack.app/downloads" target="_blank" rel="noopener noreferrer">Backpack</a> to connect.
        On mobile, open this site in your wallet app’s browser.</>);
    }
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
      const matches = metadata ? null : await checkPreparedCatalog(result, control.signal);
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

  async function convertTorrent() {
    const source = sourceTorrent ?? sourceMagnet.trim();
    if (!source || draftLocked || active.current || webSeedWrite.current || lookup.busy) return;
    const control = new AbortController();
    pendingLookup.current = control;
    setLookup({ busy: true, error: "" });
    try {
      const original = await resolveSourceTorrent(source, sourcePayload, control.signal);
      control.signal.throwIfAborted();
      clearPlan();
      void importedFileCleanup.current?.();
      importedFileCleanup.current = original.cleanup;
      setFile(original.file);
      setMetainfo(original.metainfo);
      navigate(shareUrl("view", addViews.draft));
      setPane("draft");
      setLookup({ busy: false, error: "" });
      await prepare(original.file, original.metainfo);
    } catch (failure) {
      if (!control.signal.aborted) setLookup({ busy: false, error: errorMessage(failure) });
    } finally {
      if (pendingLookup.current === control) pendingLookup.current = null;
    }
  }

  async function reviewUploadFee() {
    if (!plan || !file || !wallet || !WALLET_WRITES_ENABLED || active.current || uploadWalletMismatch) return;
    const control = new AbortController();
    active.current = control;
    setStage({ phase: "quoting" });
    setError("");
    try {
      const reviewed = await quoteArchivePublish(plan, file, metainfo, wallet, control.signal);
      control.signal.throwIfAborted();
      if (!reviewed) throw new Error("The upload fee is unavailable.");
      setPlan(reviewed.plan);
      setUploadApproval(reviewed.quote);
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
      if (!control.signal.aborted) {
        if (!uploadSession.current.started) setUploadApproval(null);
        setError(errorMessage(failure));
      }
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
    try {
      if (!metainfo && !catalog?.archive && !canRecoverUpload && !receipts.current.some(Boolean)) {
        setStage({ phase: "checking", progress: 100 });
        const matches = await checkPreparedCatalog(plan, control.signal);
        control.signal.throwIfAborted();
        setCatalog(matches);
        if (matches.archive) {
          setStage({ phase: "prepared" });
          return;
        }
      }
      setStage({ phase: "publishing", done: 0, total: plan.objectCount, percent: 0 });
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
      void importedFileCleanup.current?.();
      importedFileCleanup.current = undefined;
      setFile(null);
      setMetainfo(null);
      setPlan(null);
      setUploadApproval(null);
      setCatalog(null);
      receipts.current = [];
      uploadSession.current = {};
    } catch (failure) {
      if (!control.signal.aborted) {
        if (!uploadSession.current.started) setUploadApproval(null);
        setError(errorMessage(failure));
        setStage({ phase: "prepared" });
      }
    } finally {
      active.current = null;
    }
  }

  const openArchive = useCallback(async (value: string) => {
    if (active.current || webSeedWrite.current || uploadSession.current.started) return;
    pendingLookup.current?.abort();
    const control = new AbortController();
    pendingLookup.current = control;
    setPane("lookup");
    setLookup({ busy: true, error: "" });
    try {
      const parsed: ArchiveInput = parseArchiveInput(value);
      if (parsed.kind === "external") {
        throw new Error("Use a v1 magnet, a local .torrent file, or a Forever Magnet share link.");
      }
      if (parsed.kind === "catalog") {
        control.signal.throwIfAborted();
        const { archive, incomplete } = await findCatalogArchive(parsed.infoHash, control.signal);
        control.signal.throwIfAborted();
        if (archive) showArchive(archive);
        else setLookup({ busy: false, error: "", notice: incomplete
          ? "The catalog search was incomplete. A matching archive may still exist."
          : "No matching archive was found in the configured RPC history.",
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

  async function saveUploadGateway(value: string, signal: AbortSignal) {
    const gateway = gatewayOrigin(value.trim());
    await checkGatewayHealth(gateway, signal);
    signal.throwIfAborted();
    if (uploadSession.current.started) throw new Error("Finish or recover the pending upload before changing the gateway.");
    if (pendingLookup.current && !pendingLookup.current.signal.aborted) {
      throw new Error("Wait for the current lookup to finish before changing the gateway.");
    }
    return installConnections({
      ...connectionSettings, gateway, customGateway: true, fallbacks: connectionSettings.fallbacks.filter((value) => value !== gateway),
    });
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
      const query = new URLSearchParams(window.location.search);
      setBoardLocation(readBoardLocation(query));
      const id = query.get("id");
      if (query.has("id")) {
        void openArchive(id ?? "");
      } else {
        setPane(paneForLocation(query));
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

  const percent = stage?.phase === "publishing"
    ? Math.round((stage.done + stage.percent / 100) * 100 / stage.total)
    : stage && "progress" in stage ? stage.progress : undefined;
  const activeArchive = pane === "archive" ? asset : null;
  const canListArchive = unlisted?.archive === activeArchive && unlisted.revision === connectionRevision;
  useEffect(() => {
    if (!activeArchive || archiveSection !== "Links" || !WALLET_WRITES_ENABLED) return;
    const control = new AbortController();
    void findCatalogArchive(activeArchive.info_hash, control.signal, { prepared: activeArchive, requireBoard: true })
      .then(({ archive, incomplete }) => {
        if (!control.signal.aborted) setUnlisted(archive || incomplete ? null : { archive: activeArchive, revision: connectionRevision });
      })
      .catch(() => { if (!control.signal.aborted) setUnlisted(null); });
    return () => control.abort();
  }, [activeArchive, archiveSection, connectionRevision]);
  const downloadPercent = download ? Math.min(99, Math.floor(download.done * 100 / download.total)) : 0;
  const downloadResult = activeArchive && downloadResults[activeArchive.signature];
  const draftPercent = writing ? Math.min(100, Math.max(0, percent ?? 0)) : plan ? 100 : 0;
  const archiveLink = activeArchive ? shareUrl("id", activeArchive.signature).href : undefined;
  const explorerLinks = activeArchive ? inscriptionLinks(activeArchive.signature) : [];

  function addFile() {
    if (!draftLocked && !active.current && !webSeedWrite.current) picker.current?.click();
  }

  function openAddStep(step: keyof typeof addViews) {
    if (draftLocked || active.current || webSeedWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    if (step === "draft" && metainfo) {
      clearPlan();
      void importedFileCleanup.current?.();
      importedFileCleanup.current = undefined;
      setFile(null);
      setMetainfo(null);
    }
    navigate(shareUrl("view", addViews[step]));
    setPane(step);
  }

  function openBoard(view: BoardView = "home", filters: Partial<Omit<BoardLocation, "view">> = {}) {
    if (draftLocked || active.current || webSeedWrite.current) return;
    pendingLookup.current?.abort();
    setLookup({ busy: false, error: "" });
    const location = { view, query: "", categories: [], ...filters };
    navigate(boardUrl(location));
    setBoardLocation(location);
    setPane("board");
  }

  function updateBoardCategories(categories: FileCategory[]) {
    const location = { ...boardLocation, categories, format: undefined, lucky: false };
    if (location.view === "browse" || location.view === "recent") {
      const url = boardUrl(location);
      window.history.replaceState(window.history.state, "", url);
      displayedUrl.current = url.href;
    }
    setBoardLocation(location);
  }

  function searchBoard(query: string, lucky = false) {
    let parsed;
    try { parsed = parseArchiveInput(query); }
    catch { /* Plain names filter the public board. */ }
    if (parsed && parsed.kind !== "external") void openArchive(query);
    else openBoard(lucky && pane === "board" && boardLocation.view === "recent" ? "recent" : "browse", {
      query: query.trim(), categories: pane === "board" ? boardLocation.categories : [],
      format: pane === "board" ? boardLocation.format : undefined, lucky,
    });
  }

  const archiveType = activeArchive && classify(activeArchive);
  const archiveWeightsUrl = activeArchive
    ? weightsRunUrl(activeArchive.name, activeArchive.singleSession?.sourceSig)
    : null;

  return (
    <div className="client-window">
      {WEIGHTS_URL && <aside className="classic-notice" aria-label="Browser LLM weights notice">
        <strong>New:</strong> Run on-chain <code>.gguf</code> open-weight LLMs directly in your browser -&gt;{" "}
        <a href={WEIGHTS_URL} target="_blank" rel="noopener noreferrer">{WEIGHTS_URL.replace(/^https?:\/\//i, "")}</a>
      </aside>}
      <SiteHeader busy={busy} uploadPending={uploadPending} walletAddress={wallet?.address ?? null}
        walletName={wallet?.name ?? null} wallets={wallets} walletPickerOpen={walletPickerOpen}
        onCloseWalletPicker={() => setWalletPickerOpen(false)} connecting={connecting}
        walletError={walletError} connect={connect} disconnect={disconnect} goHome={() => openBoard()}
        boardView={boardLocation.view} openBrowse={() => openBoard("categories")} openRecent={() => openBoard("recent")}
        openPublish={() => openAddStep("add")} pane={pane}
        onSaveConnections={saveConnections} onResetConnections={() => installConnections(DEFAULT_CONNECTION_SETTINGS)} />
      <input className="visually-hidden" type="file" ref={picker} aria-label="File to publish" tabIndex={-1}
        onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} />
      <main className="client-workspace">
        {(pane !== "board" || boardLocation.view === "categories") && <form className="masthead-search" role="search" onSubmit={(event) => {
          event.preventDefault();
          const query = new FormData(event.currentTarget).get("q");
          if (typeof query === "string") searchBoard(query, (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "lucky");
        }}>
          <input type="search" name="q" aria-label="Search the torrent board" placeholder="Search torrents" disabled={busy || uploadPending} />
          <button type="submit" disabled={busy || uploadPending}>Search</button>
          <button type="submit" value="lucky" disabled={busy || uploadPending}>I'm Feeling Lucky</button>
        </form>}
        {pane === "board" ? <ArchiveBoard key={`${connectionRevision}:${boardLocation.view}`} location={boardLocation}
          openArchive={openArchive} searchBoard={searchBoard}
          onQueryChange={(query) => setBoardLocation((current) => ({ ...current, query, lucky: false }))}
          onCategoriesChange={updateBoardCategories}
          openCategory={(category, format) => openBoard("browse", { categories: category ? [category] : [], format })}
          finishLucky={() => setBoardLocation(current => ({ ...current, lucky: false }))} />
          : <div className="main-pane">
          <section className="inspector" aria-label={activeArchive ? "Archive details" : "Add torrent"}>
            <div className="pane-body">
              {pane === "add" && <section className="source-chooser" aria-labelledby="source-question">
                <h2 id="source-question">What are you starting with?</h2>
                <div className="source-options">
                  <div><button type="button" onClick={() => openAddStep("draft")}>A file on my device</button>
                    <p>Publish your file on Solana and get a shareable Forever Magnet page.</p></div>
                  <span className="source-or">or</span>
                  <div><button type="button" onClick={() => openAddStep("convert")}>A magnet or .torrent</button>
                    <p>Convert an existing torrent into a new Forever Magnet. Review the fee before you publish.</p></div>
                </div>
              </section>}
              {(pane === "draft" || pane === "convert") && <div className="method-nav">
                <button type="button" className="classic-link" disabled={draftLocked} onClick={() => openAddStep("add")}>Change method</button>
              </div>}
              {pane === "draft" && <form className="draft-form" aria-labelledby="create-torrent-title" onSubmit={(event) => {
                event.preventDefault();
                if (file && !lookup.busy) void prepare(file, metainfo);
              }}>
                <fieldset className="add-fields" disabled={lookup.busy}>
                <div className="draft-head">
                  <h2 id="create-torrent-title">{metainfo ? "Review torrent conversion" : "Create a Forever Magnet"}</h2>
                </div>
                {metainfo ? <p>Verify the source and review the upload fee. Publishing creates a new Forever Magnet page with the original infohash.</p> : <p>Record your file on Solana with IQ Code-In and share its Forever Magnet page.
                  Preparing the file is free and checks for an existing copy. You pay when you publish.</p>}
                {plan && plan.bytes > WEB_SEED_LIMIT && !plan.streamSeed
                  ? <p>This upload uses the original browser-only archive format.</p>
                  : STREAMED_WEB_SEEDS_ENABLED
                  ? <p>Files over 512 KiB use verified chunks. A compatible IQ Gateway can serve them to torrent clients.</p>
                  : <p>Files up to {WEB_SEED_LIMIT / 1024} KiB include an IQ Gateway web seed. Larger files use browser downloads, which depend on available memory.</p>}
                {metainfo && file ? <p className="torrent-field"><strong>{file.name}</strong> · {size(file.size)}</p> : <>
                <div className={drag ? "payload-field drag" : "payload-field"}
                  onDragOver={(event) => { event.preventDefault(); if (!draftLocked) setDrag(true); }}
                  onDragLeave={() => setDrag(false)}
                  onDrop={(event) => { event.preventDefault(); setDrag(false); select(event.dataTransfer.files[0]); }}>
                  <div className="payload-name">
                    <strong>{file ? file.name : "Drop a file here"}</strong>
                    <span>{file ? size(file.size) : "or choose a file from this device"}</span>
                  </div>
                  <button type="button" autoFocus disabled={draftLocked} onClick={addFile}>{file ? "Replace…" : "Browse…"}</button>
                </div>
                </>}
                <UploadGateway gateway={connectionSettings.gateway} disabled={draftLocked || Boolean(lookup.busy)} onApply={saveUploadGateway} />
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
                    <dt>Code-In objects</dt><dd>{plan.objectCount}</dd>
                    <dt>BitTorrent web seed</dt><dd>{plan.seedPayload ? "Included with an additional raw file inscription"
                      : plan.bytes <= WEB_SEED_LIMIT ? "Included using the file block"
                      : plan.streamSeed ? "IQ Gateway serves verified chunks" : "Use the archive page to download"}</dd>
                    <dt>Infohash</dt><dd className="digest">{plan.infoHash}</dd>
                  </dl>
                  {uploadQuote && <>
                    <h3>Upload costs</h3>
                    <dl className="properties">
                      <dt>App upload fee</dt>
                      <dd>
                        {uploadQuote.appFeeLamports === 0
                          ? uploadQuote.feeDiscountPercent === 100
                            ? "0 SOL (100% off · 1M+ $WEIGHTS)"
                            : "0 SOL"
                          : uploadQuote.feeDiscountPercent === 50
                            ? `${solAmount.format(uploadQuote.appFeeLamports / 1_000_000_000)} SOL (50% off · 100k+ $WEIGHTS)`
                            : `${solAmount.format(uploadQuote.appFeeLamports / 1_000_000_000)} SOL (50% off w/ 100k $WEIGHTS · 0 SOL w/ 1M)`}
                      </dd>
                      {uploadQuote.retainedRentLamports > 0 && <>
                        <dt>First-time IQ account rent</dt><dd>{solAmount.format(uploadQuote.retainedRentLamports / 1_000_000_000)} SOL</dd>
                      </>}
                      <dt>Maximum wallet funding</dt><dd>{solAmount.format(uploadQuote.fundingLamports / 1_000_000_000)} SOL</dd>
                      {uploadQuote.appFeeLamports > 0 && <>
                        <dt>Fee recipient</dt><dd className="digest">{uploadQuote.recipient}</dd>
                      </>}
                    </dl>
                    <p className="muted">
                      {uploadQuote.appFeeLamports === 0
                        ? uploadQuote.feeDiscountPercent === 100
                          ? "Your wallet funds the burner and pays the funding transaction's network fee. The burner pays IQ and Solana costs only (app fee skipped for 1M+ $WEIGHTS holders). Unused spendable funds return to your wallet. Solana holds any rent reserved for IQ accounts."
                          : "Your wallet funds the burner and pays the funding transaction's network fee. The burner pays IQ and Solana costs only. Unused spendable funds return to your wallet. Solana holds any rent reserved for IQ accounts."
                        : "Your wallet funds the burner and pays the funding transaction's network fee. The burner pays IQ and Solana costs and pays the app fee once when the archive is published. Unused spendable funds return to your wallet. Solana holds any rent reserved for IQ accounts."}
                    </p>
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
                  {recoveredReceipt && <button type="button" disabled={draftLocked}
                    onClick={() => void openArchive(recoveredReceipt)}>Open archive</button>}
                  {(canRecoverUpload || uploadWalletMismatch) && <button type="button"
                    disabled={busy || uploadWalletMismatch || !WALLET_WRITES_ENABLED} onClick={reclaimUploadBalance}>
                    Return unused funds</button>}
                  {!plan ? <button type="submit" className="default-button" disabled={!file || busy}>Prepare file</button>
                    : <>
                      {catalog?.archive && <button type="button" className="default-button" disabled={draftLocked}
                        onClick={() => { if (catalog.archive) showArchive(catalog.archive); }}>Open existing archive</button>}
                      {!wallet && <button type="button" disabled={!WALLET_WRITES_ENABLED || busy || connecting}
                        onClick={() => void connect()}>{connecting ? "Connecting…" : surfpoolWalletEnabled ? "Connect test wallet" : "Connect wallet"}</button>}
                      {ARCHIVE_UPLOAD_FEE_ENABLED && !uploadQuote
                        ? <button type="button" className={catalog?.archive ? undefined : "default-button"}
                          disabled={!wallet || busy || !WALLET_WRITES_ENABLED || uploadWalletMismatch} onClick={reviewUploadFee}>Review upload fee</button>
                        : <button type="button" className={catalog?.archive ? undefined : "default-button"}
                          disabled={!wallet || busy || !WALLET_WRITES_ENABLED || stage?.phase === "ready"} onClick={publish}>
                          {canRecoverUpload ? "Resume upload" : uploadQuote ? "Fund burner and publish"
                            : catalog?.archive ? "Publish another copy" : "Publish with wallet"}
                        </button>}
                    </>}
                </div>
                </fieldset>
              </form>}
              {pane === "convert" && <form className="lookup-form" aria-labelledby="convert-title" onSubmit={event => {
                event.preventDefault();
                void convertTorrent();
              }}>
                <h2 id="convert-title">Convert an existing torrent</h2>
                <p>Choose a public, single-file v1 torrent.
                  We verify the file before you review the fee. Publishing preserves the original infohash.</p>
                <fieldset className="add-fields" disabled={draftLocked || lookup.busy}>
                  <label htmlFor="source-magnet">Magnet link</label>
                  <input id="source-magnet" type="text" autoFocus spellCheck={false} placeholder="magnet:?xt=urn:btih:…"
                    value={sourceMagnet} onChange={event => {
                      setSourceMagnet(event.target.value); setSourceTorrent(null); setSourcePayload(null); setLookup({ error: "" });
                    }} />
                  <label htmlFor="source-torrent">Or choose a .torrent file</label>
                  <input id="source-torrent" type="file" accept=".torrent,application/x-bittorrent" onChange={event => {
                    const selected = event.target.files?.[0];
                    if (selected) { setSourceTorrent(selected); setSourceMagnet(""); setSourcePayload(null); setLookup({ error: "" }); }
                    event.target.value = "";
                  }} />
                  {sourceTorrent && <><p>{sourceTorrent.name}</p><details><summary>{sourcePayload ? sourcePayload.name : "Already have the downloaded file?"}</summary>
                    <label htmlFor="source-payload">Use your copy as the source</label>
                    <input id="source-payload" type="file" onChange={event => setSourcePayload(event.target.files?.[0] ?? null)} />
                  </details></>}
                  <div className="dialog-actions"><button type="submit" className="default-button"
                    disabled={!sourceTorrent && !sourceMagnet.trim()}>Prepare conversion</button></div>
                </fieldset>
                <UploadGateway gateway={connectionSettings.gateway} disabled={draftLocked || Boolean(lookup.busy)} onApply={saveUploadGateway} />
                {lookup.busy && <PendingStatus>Retrieving torrent metadata and file…</PendingStatus>}
                {lookup.error && <p className="error" role="alert">{lookup.error}</p>}
              </form>}
              {pane === "lookup" && <section className="lookup-form" aria-label="Archive lookup">
                {lookup.busy && <PendingStatus>Opening archive…</PendingStatus>}
                {lookup.notice && <p role="status">{lookup.notice}</p>}
                {lookup.error && <p className="error" role="alert">{lookup.error}</p>}
                {!lookup.busy && <button type="button" onClick={() => openAddStep("convert")}>Convert a torrent</button>}
              </section>}
              {activeArchive && archiveType && <div className="archive-details">
                <h1 className="detail-caption">Details for this torrent</h1>
                <header className="archive-heading"><h2>{activeArchive.name}</h2></header>
                <div className="archive-metadata">
                  <dl className="properties">
                    <dt>Type:</dt><dd><button type="button" className="classic-link" disabled={busy}
                      onClick={() => openBoard("browse", { categories: [archiveType.category], format: archiveType.format })}>
                      {fileCategories[archiveType.category]}{archiveType.format && " > " + archiveType.format}</button></dd>
                    <dt>Files:</dt><dd>{activeArchive.files.length}</dd>
                    <dt>Size:</dt><dd>{size(activeArchive.bytes)}{activeArchive.bytes >= 1024 && ` (${activeArchive.bytes.toLocaleString()} bytes)`}</dd>
                  </dl>
                  <dl className="properties">
                    <dt>Source:</dt><dd>Solana Code-In
                      {explorerLinks.length > 0 && <span className="inscription-links">
                        {explorerLinks.map(({ label, href }) => <a key={label} href={href} target="_blank" rel="noopener noreferrer">{label}</a>)}
                      </span>}
                    </dd>
                    <dt>Blocks:</dt><dd>{activeArchive.pieces}</dd>
                    <dt>Info Hash:</dt><dd className="digest">{activeArchive.info_hash}</dd>
                  </dl>
                </div>
                <div className="classic-nav archive-actions" role="group" aria-label="Archive controls">
                  {activeArchive.singleFile &&
                    <WebSeedPanel key={`${activeArchive.signature}:${connectionRevision}`}
                      archive={activeArchive} publish={archiveSection === "Publish seed"}
                      showExport={archiveSection === "Links" || archiveSection === "Publish seed"} wallet={wallet} connect={() => connect()}
                      connecting={connecting} busy={busy} onWriteBusy={onWebSeedWriteBusy} />}
                  <button type="button" className="classic-link" disabled={busy}
                    onClick={() => void downloadFromSolana(activeArchive.singleFile ? activeArchive.files[0] : null)}>Download</button>
                  {archiveWeightsUrl && <a className="classic-link archive-run-weights" href={archiveWeightsUrl}
                    target="_blank" rel="noopener noreferrer">Run in Browser</a>}
                  {download && <button type="button" className="classic-link"
                    onClick={() => active.current?.abort()}>Stop</button>}
                </div>
                {download && <div className="progress-status" role="status">
                  <span>Checking blocks · {download.done}/{download.total}</span>
                  <Meter value={downloadPercent} label="Download verification progress" />
                </div>}
                {!download && downloadResult?.status === "completed" &&
                  <p className="download-verified" role="status">Verified download · {downloadResult.name}</p>}
                {!download && downloadResult?.status === "stopped" && <p className="muted" role="status">Download stopped.</p>}
                {!download && downloadResult?.status === "errored" && <p className="error" role="alert">{downloadResult.error}</p>}
                <div className="classic-nav archive-section-links" role="group" aria-label="Archive sections">
                  {archiveSections.map((label) => (
                    <button key={label} type="button" className="classic-link"
                      disabled={webSeedBusy} aria-expanded={archiveSection === label} aria-controls="archive-extra"
                      onClick={() => setArchiveSection(archiveSection === label ? null : label)}>{label}</button>
                  ))}
                </div>
                <div id="archive-extra" hidden={archiveSection === null}>
                  {archiveSection === "Files" && <section className="archive-file-box" aria-label="Torrent files">
                    <h3>File list</h3>
                    <ul>{activeArchive.files.map(entry => <li key={entry.name}>
                      {activeArchive.singleFile ? <span>{entry.name}</span> : <button type="button" className="classic-link" disabled={busy}
                        onClick={() => void downloadFromSolana(entry)}>{entry.name}</button>}
                      <span>{size(entry.bytes)}</span>
                    </li>)}</ul>
                  </section>}
                  {archiveSection === "Blocks" && (activeArchive.singleSession ? <dl className="properties">
                    <dt>Storage mode</dt><dd>Single-session IQ Code-In reference (v7)</dd>
                    <dt>Source inscription</dt><dd className="digest">{activeArchive.singleSession.sourceSig}</dd>
                    {activeArchive.singleSession.category && <><dt>Category</dt><dd>{activeArchive.singleSession.category}</dd></>}
                    {activeArchive.singleSession.summary && <><dt>Summary</dt><dd>{activeArchive.singleSession.summary}</dd></>}
                    {activeArchive.singleSession.encoding && <><dt>Encoding</dt><dd>{activeArchive.singleSession.encoding}</dd></>}
                    {activeArchive.singleSession.url && <><dt>Reference URL</dt><dd><a href={activeArchive.singleSession.url} target="_blank" rel="noopener noreferrer">{activeArchive.singleSession.url}</a></dd></>}
                  </dl> : activeArchive.payload ? <dl className="properties">
                    <dt>Storage blocks</dt><dd>{activeArchive.pieces}</dd>
                    <dt>Chunk size</dt><dd>{size(activeArchive.payload.chunkBytes)}</dd>
                    <dt>Index inscription</dt><dd className="digest">{activeArchive.payload.index.id}</dd>
                  </dl> : <table className="content-table block-table">
                    <thead><tr><th scope="col">Block</th><th scope="col">Codec</th><th scope="col">Code-In signature</th></tr></thead>
                    <tbody>{activeArchive.blocks.map(({ signature, codec }, index) => <tr key={index}>
                      <th scope="row">{index + 1}</th><td>{codecs[codec]}</td><td className="digest">{signature}</td>
                    </tr>)}</tbody>
                  </table>)}
                  {archiveSection === "Links" && <div className="link-pane">
                    <label htmlFor="archive-link">Archive share link</label>
                    <input id="archive-link" value={archiveLink} readOnly onFocus={(event) => event.target.select()} />
                    <dl className="properties">
                      <dt>SHA-256</dt><dd className="digest">{activeArchive.sha256}</dd>
                      <dt>Inscription</dt><dd className="digest">{activeArchive.signature}</dd>
                    </dl>
                    {WALLET_WRITES_ENABLED && canListArchive && !listing?.message && <>
                      <p className="muted">List this archive in Browse Torrents. Listing pays IQ and Solana fees.</p>
                      <div className="dialog-actions">
                        <button type="button" disabled={busy || connecting}
                          onClick={wallet ? listArchive : () => void connect()}>{listing?.busy ? "Checking catalog…"
                            : wallet ? "List on board" : connecting ? "Connecting…" : "Connect wallet to list"}</button>
                      </div>
                    </>}
                    {listing?.busy && <PendingStatus>Checking the board listing…</PendingStatus>}
                    {listing?.message && <p role="status">{listing.message}</p>}
                    {listing?.error && <p className="error" role="alert">{listing.error}</p>}
                    {WALLET_WRITES_ENABLED && activeArchive.singleFile && (activeArchive.hasSeed || activeArchive.bytes <= WEB_SEED_LIMIT) &&
                      <div className="dialog-actions"><button type="button" disabled={busy}
                        onClick={() => setArchiveSection("Publish seed")}>Publish web seed…</button></div>}
                  </div>}
                </div>
              </div>}
            </div>
          </section>
        </div>}
      </main>
      <footer className="statusbar">
        <span aria-live="polite">{download ? `Solana download · ${downloadPercent}%` : null}</span>
        <p>Donations welcome{DONATION_ADDRESS && <> · Solana <code>{DONATION_ADDRESS}</code></>}</p>
      </footer>
    </div>
  );
}
