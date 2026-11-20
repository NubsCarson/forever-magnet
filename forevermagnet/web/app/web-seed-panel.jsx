import { useEffect, useRef, useState } from "react";
import { GENESIS_HASH, size, validSignature, WALLET_WRITES_ENABLED, webSeedGateway } from "./gateway.js";
import { saveDownload } from "./navigation.js";
import { exportWebSeed, WEB_SEED_LIMIT } from "./web-seed.js";
import PendingStatus from "./pending-status.jsx";

export default function WebSeedPanel({ archive, wallet, connect, connecting, walletError, busy, onWriteBusy }) {
  const storageKey = `forever-magnet:web-seed:v1:${GENESIS_HASH}:${archive.signature}`;
  const [receipt, setReceipt] = useState(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey));
      return {
        raw: validSignature(saved?.raw) ? saved.raw : undefined,
        manifest: validSignature(saved?.manifest) ? saved.manifest : undefined,
      };
    } catch { return {}; }
  });
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const request = useRef(null);
  useEffect(() => () => request.current?.abort(), []);

  if (!archive.singleFile || archive.bytes > WEB_SEED_LIMIT) return null;
  let gateway;
  try { gateway = webSeedGateway(); }
  catch { /* The connection settings explain how to configure a gateway. */ }

  async function create() {
    if (busy || request.current) return;
    const control = new AbortController();
    request.current = control;
    setError("");
    setWorking(true);
    onWriteBusy(true);
    try {
      const ready = await exportWebSeed({ archive, wallet, gateway, receipt, onReceipt: (confirmed) => {
        setReceipt(confirmed);
        try { sessionStorage.setItem(storageKey, JSON.stringify(confirmed)); }
        catch { /* Keep the confirmed receipt in this panel when storage is unavailable. */ }
      } }, control.signal);
      control.signal.throwIfAborted();
      setResult(ready);
    } catch (failure) {
      if (!control.signal.aborted) setError(failure.name === "TimeoutError"
        ? "The gateway took too long. Try verifying the web seed again." : failure.message);
    } finally {
      setWorking(false);
      onWriteBusy(false);
      request.current = null;
    }
  }

  return <section className="link-pane" aria-label="BitTorrent web seed">
    <h3>BitTorrent web seed</h3>
    {!gateway && <p className="muted">Set an IQ Gateway in Tools → Settings to export a .torrent.</p>}
    {gateway && !result && <>
      {!receipt.manifest && <p className="muted">
        Publish a public raw copy ({size(archive.bytes)}) and a site manifest. IQ Code-In and Solana fees apply.
      </p>}
      <div className="dialog-actions">
        <button type="button" disabled={busy || connecting || (!receipt.manifest && !WALLET_WRITES_ENABLED)}
          onClick={wallet || receipt.manifest ? create : connect}>
          {receipt.manifest ? "Verify web seed" : wallet
            ? "Publish web seed" : connecting ? "Connecting…" : "Connect wallet for web seed"}
        </button>
      </div>
      {working && <PendingStatus>{receipt.manifest ? "Checking web seed…" : "Publishing web seed…"}</PendingStatus>}
    </>}
    {result && <>
      <p className="muted" role="status">Web seed verified. Share the .torrent with a BitTorrent client.</p>
      <div className="dialog-actions"><button type="button" onClick={() => {
        saveDownload(new Blob([result], { type: "application/x-bittorrent" }), `${archive.name}.torrent`);
      }}>Save .torrent</button></div>
    </>}
    {(error || (!wallet && walletError)) && <p className="error" role="alert">{error || walletError}</p>}
  </section>;
}
