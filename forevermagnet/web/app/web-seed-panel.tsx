import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import type { WebSeedReceipt } from "./web-seed.ts";
import { errorMessage, isRecord } from "./validation.ts";
import { useEffect, useRef, useState } from "react";
import { GENESIS_HASH, size, validSignature, WALLET_WRITES_ENABLED, webSeedGateway } from "./gateway.ts";
import { copyToClipboard, saveDownload } from "./navigation.ts";
import {
  buildSingleSessionTorrent, exportWebSeed, fetchVerifiedSiteTorrent, findWebSeed, publishTorrentUrl, siteTorrentSource, torrentFileUrl, webSeedMagnet, WEB_SEED_LIMIT,
} from "./web-seed.ts";
import MagnetIcon from "./magnet-icon.tsx";
import PendingStatus from "./pending-status.tsx";

interface WebSeedProps {
  archive: ChainArchive;
  publish: boolean;
  showExport: boolean;
  wallet: ConnectedWallet | null;
  connect(): Promise<void>;
  connecting: boolean;
  busy: boolean;
  onWriteBusy(writing: boolean): void;
}

export async function settleSiteSource(
  lookup: Promise<Awaited<ReturnType<typeof siteTorrentSource>>>,
): Promise<{ status: "unavailable" } | { status: "ready"; url: string; tracker: boolean }> {
  try {
    const source = await lookup;
    return source ? { status: "ready", ...source } : { status: "unavailable" };
  } catch {
    return { status: "unavailable" };
  }
}

export default function WebSeedPanel({ archive, publish, showExport, wallet, connect, connecting, busy, onWriteBusy }: WebSeedProps) {
  let gateway: string | undefined;
  try { gateway = webSeedGateway(); }
  catch { /* The connection settings explain how to configure a gateway. */ }
  const legacyKey = `forever-magnet:web-seed:v1:${GENESIS_HASH}:${archive.signature}`;
  const storageKey = `${legacyKey}:${gateway ?? ""}`;
  const [receipt, setReceipt] = useState<WebSeedReceipt>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? sessionStorage.getItem(legacyKey) ?? "null");
      if (!isRecord(saved)) return {};
      return {
        ...(validSignature(saved.raw) && { raw: saved.raw }),
        ...(validSignature(saved.manifest) && { manifest: saved.manifest }),
        ...(validSignature(saved.torrent) && { torrent: saved.torrent }),
        ...(validSignature(saved.site) && { site: saved.site }),
      };
    } catch { return {}; }
  });
  const [result, setResult] = useState<Awaited<ReturnType<typeof exportWebSeed>> | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState<"seed" | "link" | "download" | null>(null);
  const [torrentUrl, setTorrentUrl] = useState("");
  const [siteSource, setSiteSource] = useState<{ status: "checking" } | Awaited<ReturnType<typeof settleSiteSource>>>(
    () => (gateway && archive.payload ? { status: "checking" } : { status: "unavailable" }),
  );
  const [linkStatus, setLinkStatus] = useState("");
  const [copyStatus, setCopyStatus] = useState<"copied" | "manual" | null>(null);
  const [torrentUrlCopyStatus, setTorrentUrlCopyStatus] = useState<"copied" | "manual" | null>(null);
  const [verification, setVerification] = useState<"torrent" | "file" | "range" | "downloaded" | null>(null);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const [discovery, setDiscovery] = useState<"checking" | "done" | "failed">("checking");
  const [attempt, setAttempt] = useState(0);
  const manifest = archive.hasSeed ? archive.signature : receipt.manifest;
  const canFindSeed = archive.singleFile && !archive.singleSession && archive.bytes <= WEB_SEED_LIMIT;
  useEffect(() => {
    if (!gateway) return;
    const control = new AbortController();
    if (archive.payload) {
      setSiteSource({ status: "checking" });
      void settleSiteSource(siteTorrentSource(archive, gateway, control.signal)).then(state => {
        if (!control.signal.aborted) setSiteSource(state);
      });
      return () => control.abort();
    }
    if (manifest || !canFindSeed) return;
    setDiscovery("checking");
    void findWebSeed(archive.sha256, control.signal).then(found => {
      if (control.signal.aborted) return;
      if (found) setReceipt(saved => ({ ...saved, manifest: found }));
      setDiscovery("done");
    }).catch(() => { if (!control.signal.aborted) setDiscovery("failed"); });
    return () => control.abort();
  }, [manifest, gateway, canFindSeed, archive, attempt]);

  if (!archive.singleFile) return null;
  const canPublish = publish && WALLET_WRITES_ENABLED;

  async function run(action: "seed" | "link" | "download") {
    if (!gateway || busy || request.current) return;
    if (action === "download" && !manifest) return;
    if (action === "download" && archive.singleSession) {
      setError("");
      try {
        const ready = buildSingleSessionTorrent(archive, gateway);
        saveDownload(new Blob([ready], { type: "application/x-bittorrent" }), `${archive.name}.torrent`);
        setVerification("downloaded");
      } catch (failure) {
        setError(errorMessage(failure));
      }
      return;
    }
    const writing = (action === "seed" && !manifest) || (action === "link" && !receipt.site);
    if (writing && (!canPublish || !wallet)) return;
    const control = new AbortController();
    request.current = control;
    setError("");
    setVerification(null);
    setWorking(action);
    if (writing) onWriteBusy(true);
    try {
      const options = {
        archive, wallet: writing ? wallet : null, gateway, onVerify: setVerification,
        receipt: manifest ? { ...receipt, manifest } : receipt, onReceipt: (confirmed: WebSeedReceipt) => {
          setReceipt(confirmed);
          try { localStorage.setItem(storageKey, JSON.stringify(confirmed)); }
          catch { /* Keep the confirmed receipt in this panel when storage is unavailable. */ }
        },
      };
      if (action === "link") {
        if (!result) return;
        const url = await publishTorrentUrl(options, result, control.signal);
        control.signal.throwIfAborted();
        setTorrentUrl(url);
        setCopyStatus(null);
        return;
      }
      if (action === "download" && !result && archive.payload && siteSource.status !== "unavailable") {
        setVerification("torrent");
        try {
          const fetchSignal = siteSource.status === "checking"
            ? AbortSignal.any([control.signal, AbortSignal.timeout(4_000)])
            : control.signal;
          const verified = await fetchVerifiedSiteTorrent(archive, gateway, fetchSignal);
          control.signal.throwIfAborted();
          if (siteSource.status === "checking") {
            setSiteSource({ status: "ready", url: verified.url, tracker: verified.tracker });
          }
          saveDownload(new Blob([verified.bytes], { type: "application/x-bittorrent" }), `${archive.name}.torrent`);
          setVerification("downloaded");
          return;
        } catch {
          control.signal.throwIfAborted();
        }
      }
      const ready = result ?? await exportWebSeed(options, control.signal);
      control.signal.throwIfAborted();
      setResult(ready);
      if (action === "download") {
        saveDownload(new Blob([ready], { type: "application/x-bittorrent" }), `${archive.name}.torrent`);
        setVerification("downloaded");
      }
    } catch (failure) {
      if (!control.signal.aborted) setError(failure instanceof Error && failure.name === "TimeoutError"
        ? "The gateway took too long. Try verifying the web seed again." : errorMessage(failure));
    } finally {
      setWorking(null);
      if (writing) onWriteBusy(false);
      request.current = null;
    }
  }

  const unavailable = !manifest && !canFindSeed ? "Use Download to save this archive in your browser."
    : !gateway ? "Set an IQ Gateway in Settings to download a .torrent."
    : manifest ? "" : discovery === "checking" ? "Checking for a published web seed…"
    : discovery === "failed" ? "Web seed lookup failed." : "No indexed web seed found. Use Download for the file.";
  const checkingSource = Boolean(gateway && archive.payload && siteSource.status === "checking");
  const verifiedSiteSource = archive.payload && siteSource.status === "ready" ? siteSource : undefined;
  const magnet = gateway && manifest && !checkingSource && webSeedMagnet(archive.info_hash, archive.name, gateway, manifest, verifiedSiteSource?.url || torrentUrl, archive.singleSession?.sourceSig, verifiedSiteSource?.tracker);
  const directTorrentUrl = gateway && manifest && archive.singleSession ? torrentFileUrl(gateway, manifest) : verifiedSiteSource?.url;
  return <>
    {magnet && <div className="archive-magnet-box">
      <button type="button" className="classic-link magnet-copy" aria-label="Copy magnet link" onClick={async () => {
        setCopyStatus(await copyToClipboard(magnet) ? "copied" : "manual");
      }}>
        <span className="magnet-caption"><strong>Magnet link</strong> <span>Click to copy</span></span>
        <code>{magnet}</code>
      </button>
      <small className="magnet-hint">{archive.singleSession || verifiedSiteSource?.tracker
        ? "Includes an IQ Gateway tracker and HTTP web seed."
        : "For clients that need metadata, use Download .torrent. The file includes the IQ Gateway web seed."}</small>
      {copyStatus === "copied" && <small role="status">Magnet link copied.</small>}
      {copyStatus === "manual" && <label>Copy the selected magnet link
        <input autoFocus readOnly value={magnet} onFocus={event => event.currentTarget.select()} />
      </label>}
    </div>}
    {checkingSource ? <PendingStatus>Checking torrent link…</PendingStatus>
      : magnet ? <a className="classic-link archive-torrent" href={magnet} title="Open the magnet in your torrent client">
      <MagnetIcon />Get this torrent
    </a> : <span aria-disabled="true" aria-describedby="torrent-unavailable">Torrent unavailable</span>}
    {gateway && manifest && (archive.hasSeed || showExport) && <button type="button" className="classic-link archive-torrent-download"
      disabled={busy || Boolean(working)} onClick={() => void run("download")}>
      Download .torrent
    </button>}
    {directTorrentUrl && <button type="button" className="classic-link" disabled={busy || Boolean(working)} onClick={async () => {
      setTorrentUrlCopyStatus(await copyToClipboard(directTorrentUrl) ? "copied" : "manual");
    }}>
      {torrentUrlCopyStatus === "copied" ? "Copied .torrent URL" : "Copy .torrent URL"}
    </button>}
    {torrentUrlCopyStatus === "copied" && <small className="archive-action-note" role="status">.torrent URL copied.</small>}
    {torrentUrlCopyStatus === "manual" && directTorrentUrl && <label className="archive-action-note">Copy the selected .torrent URL
      <input autoFocus readOnly value={directTorrentUrl} onFocus={event => event.currentTarget.select()} />
    </label>}
    {unavailable && <small id="torrent-unavailable" className="archive-action-note">{unavailable}</small>}
    {!manifest && discovery === "failed" && <button type="button" className="classic-link" onClick={() => setAttempt(value => value + 1)}>Retry lookup</button>}
    {working === "download" && <div className="archive-action-note">
      <span role="status">{verification === "torrent" ? "Fetching verified .torrent…"
        : verification === "range" ? "Checking byte-range support…"
        : `Reading ${size(archive.bytes)} from IQ Gateway…`}</span>
      {" "}<button type="button" className="classic-link" onClick={() => request.current?.abort()}>Cancel</button>
    </div>}
    {!working && verification === "downloaded" && <small className="archive-action-note" role="status">Verified .torrent sent to your browser.</small>}
    {error && <p className="error archive-action-note" role="alert">{error}</p>}
    {publish && <section className="link-pane archive-action-note" aria-label="BitTorrent web seed">
    <h3>Publish web seed</h3>
    {!gateway && <p className="muted">Set an IQ Gateway in Settings to export a .torrent.</p>}
    {gateway && !result && <>
      {!manifest && <p className="muted">This writes a web seed to Solana. IQ and Solana fees apply.</p>}
      {(manifest || (canPublish && archive.bytes <= WEB_SEED_LIMIT)) && <div className="dialog-actions">
        <button type="button"
          disabled={busy || connecting || Boolean(working) || (!manifest && discovery !== "done")}
          onClick={wallet || manifest ? () => void run("seed") : connect}>
          {manifest ? "Verify .torrent" : wallet
            ? "Publish web seed" : connecting ? "Connecting…" : "Connect wallet to create web seed"}
        </button>
      </div>}
      {working === "seed" && <PendingStatus>{manifest ? "Checking web seed…" : "Publishing web seed…"}</PendingStatus>}
    </>}
    {result && <>
      <p className="muted" role="status">Web seed verified. Share the .torrent with a BitTorrent client.</p>
      <div className="dialog-actions">
        {!checkingSource && !directTorrentUrl && !torrentUrl && (receipt.site || canPublish) && <button type="button"
          disabled={busy || connecting || Boolean(working) || (!manifest && discovery !== "done")}
          onClick={wallet || receipt.site ? () => void run("link") : connect}>
          {receipt.site ? "Verify .torrent URL" : wallet ? "Publish .torrent URL" : "Connect wallet to publish URL"}
        </button>}
      </div>
      {!checkingSource && !directTorrentUrl && !torrentUrl && !receipt.site && canPublish &&
        <p className="muted">Publishing a public .torrent URL has additional IQ and Solana fees.</p>}
      {working === "link" && <PendingStatus>{receipt.site ? "Checking .torrent URL…" : "Publishing .torrent URL…"}</PendingStatus>}
      {torrentUrl && <div className="link-pane">
        <label htmlFor="hosted-torrent-url">Public .torrent URL</label>
        <input id="hosted-torrent-url" value={torrentUrl} readOnly onFocus={(event) => event.target.select()} />
        <div className="dialog-actions">
          <button type="button" onClick={async () => {
            setLinkStatus(await copyToClipboard(torrentUrl) ? "Link copied" : "Select the URL to copy it.");
          }}>Copy .torrent URL</button>
        </div>
        {linkStatus && <p role="status">{linkStatus}</p>}
      </div>}
    </>}
  </section>}
  </>;
}
