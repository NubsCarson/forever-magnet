import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import type { WebSeedReceipt } from "./web-seed.ts";
import { errorMessage, isRecord } from "./validation.ts";
import { useEffect, useRef, useState } from "react";
import { GENESIS_HASH, size, validSignature, WALLET_WRITES_ENABLED, webSeedGateway } from "./gateway.ts";
import { saveDownload } from "./navigation.ts";
import { exportWebSeed, publishTorrentUrl, WEB_SEED_LIMIT } from "./web-seed.ts";
import PendingStatus from "./pending-status.tsx";

interface WebSeedProps {
  archive: ChainArchive;
  wallet: ConnectedWallet | null;
  connect(): Promise<void>;
  connecting: boolean;
  busy: boolean;
  onWriteBusy(writing: boolean): void;
}

export default function WebSeedPanel({ archive, wallet, connect, connecting, busy, onWriteBusy }: WebSeedProps) {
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
  const [working, setWorking] = useState<"seed" | "link" | null>(null);
  const [torrentUrl, setTorrentUrl] = useState("");
  const [linkStatus, setLinkStatus] = useState("");
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);

  if (!archive.singleFile || archive.bytes > WEB_SEED_LIMIT) return null;

  async function create(action: "seed" | "link") {
    if (!gateway || busy || request.current) return;
    const control = new AbortController();
    request.current = control;
    setError("");
    setWorking(action);
    onWriteBusy(true);
    try {
      const options = {
        archive, wallet, gateway, receipt, onReceipt: (confirmed: WebSeedReceipt) => {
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
        return;
      }
      const ready = await exportWebSeed(options, control.signal);
      control.signal.throwIfAborted();
      setResult(ready);
    } catch (failure) {
      if (!control.signal.aborted) setError(failure instanceof Error && failure.name === "TimeoutError"
        ? "The gateway took too long. Try verifying the web seed again." : errorMessage(failure));
    } finally {
      setWorking(null);
      onWriteBusy(false);
      request.current = null;
    }
  }

  return <section className="link-pane" aria-label="BitTorrent web seed">
    <h3>IQ-backed .torrent</h3>
    {!gateway && <p className="muted">Set an IQ Gateway in Settings to export a .torrent.</p>}
    {gateway && !result && <>
      {!receipt.manifest && <p className="muted">
        Publish a public web seed for this {size(archive.bytes)} file. IQ and Solana fees apply.
      </p>}
      <div className="dialog-actions">
        <button type="button" data-icon={receipt.manifest ? "tick" : wallet ? "page_white_put" : "key"}
          disabled={busy || connecting || (!receipt.manifest && !WALLET_WRITES_ENABLED)}
          onClick={wallet || receipt.manifest ? () => void create("seed") : connect}>
          {receipt.manifest ? "Verify .torrent" : wallet
            ? "Publish web seed" : connecting ? "Connecting…" : "Connect wallet for .torrent"}
        </button>
      </div>
      {working === "seed" && <PendingStatus>{receipt.manifest ? "Checking web seed…" : "Publishing web seed…"}</PendingStatus>}
    </>}
    {result && <>
      <p className="muted" role="status">Web seed verified. Share the .torrent with a BitTorrent client.</p>
      <div className="dialog-actions">
        <button type="button" data-icon="disk" onClick={() => {
          saveDownload(new Blob([result], { type: "application/x-bittorrent" }), `${archive.name}.torrent`);
        }}>Save .torrent</button>
        {!torrentUrl && (receipt.site || WALLET_WRITES_ENABLED) && <button type="button"
          data-icon={receipt.site ? "tick" : wallet ? "page_white_put" : "key"} disabled={busy || connecting}
          onClick={wallet || receipt.site ? () => void create("link") : connect}>
          {receipt.site ? "Verify .torrent URL" : wallet ? "Publish .torrent URL" : "Connect wallet to publish URL"}
        </button>}
      </div>
      {!torrentUrl && !receipt.site && WALLET_WRITES_ENABLED &&
        <p className="muted">Publishing a public .torrent URL has additional IQ and Solana fees.</p>}
      {working === "link" && <PendingStatus>{receipt.site ? "Checking .torrent URL…" : "Publishing .torrent URL…"}</PendingStatus>}
      {torrentUrl && <div className="link-pane">
        <label htmlFor="hosted-torrent-url">Public .torrent URL</label>
        <input id="hosted-torrent-url" value={torrentUrl} readOnly onFocus={(event) => event.target.select()} />
        <div className="dialog-actions">
          <button type="button" data-icon="page_white_copy" onClick={async () => {
            try { await navigator.clipboard.writeText(torrentUrl); setLinkStatus("Link copied"); }
            catch { setLinkStatus("Select the URL to copy it."); }
          }}>Copy .torrent URL</button>
        </div>
        {linkStatus && <p role="status">{linkStatus}</p>}
      </div>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
