import React, { useEffect, useRef, useState } from "react";
import SiteHeader from "./site-header.jsx";
import { loadArchive, size, validSignature } from "./gateway.js";
import { connectWallet, MAX_FILE_BYTES, prepareArchive, publishArchive, RPC_URL } from "./publisher.js";

export default function Home() {
  const picker = useRef(null);
  const torrentPicker = useRef(null);
  const active = useRef(null);
  const pendingLookup = useRef(null);
  const receipts = useRef([]);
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
  const [copied, setCopied] = useState("");
  const [drag, setDrag] = useState(false);
  const busy = stage?.phase === "preparing" || stage?.phase === "publishing";

  useEffect(() => {
    const control = new AbortController();
    const id = new URLSearchParams(window.location.search).get("id");
    if (validSignature(id)) {
      pendingLookup.current = control;
      setSignature(id);
      setLookup({ busy: true, error: "" });
      loadArchive(id, control.signal)
        .then((archive) => {
          if (!control.signal.aborted) {
            setAsset(archive);
            setLookup({ busy: false, error: "" });
          }
        })
        .catch((failure) => {
          if (!control.signal.aborted) setLookup({ busy: false, error: failure.message });
        });
    }
    return () => {
      control.abort();
      pendingLookup.current?.abort();
      active.current?.abort();
    };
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

  function remember(id) {
    const url = new URL(window.location.href);
    url.searchParams.set("id", id);
    window.history.replaceState(window.history.state, "", url);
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
      setSignature(id);
      remember(id);
      const archive = await loadArchive(id, control.signal);
      if (archive.sha256 !== plan.sha256 || archive.bytes !== plan.bytes || archive.info_hash !== plan.infoHash) {
        throw new Error("The gateway returned bytes or a torrent hash that differ from the prepared archive.");
      }
      setAsset(archive);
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

  async function open(event) {
    event.preventDefault();
    const id = signature.trim();
    pendingLookup.current?.abort();
    const control = new AbortController();
    pendingLookup.current = control;
    setLookup({ busy: true, error: "" });
    setCopied("");
    try {
      const archive = await loadArchive(id, control.signal);
      if (!control.signal.aborted) {
        setAsset(archive);
        remember(id);
        setLookup({ busy: false, error: "" });
      }
    } catch (failure) {
      if (!control.signal.aborted) {
        setLookup({ busy: false, error: failure.message });
      }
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

  return (
    <div className="shell">
      <SiteHeader wallet={wallet} />
      <main>
        <div className="hero">
          <h1>Publish a file</h1>
          <p>Compress a file in your browser and publish a BitTorrent seed backed by Solana.</p>
        </div>
        <div className="workspace">
          <form id="publish" className="panel publish" onSubmit={prepare}>
            <div className="panel-head">
              <h2>File to publish</h2>
              <span className="pill">Up to {size(MAX_FILE_BYTES)}</span>
            </div>
            <input className="visually-hidden" type="file" ref={picker} aria-label="File to publish"
              onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} tabIndex={-1} />
            <button type="button" className={`drop${drag ? " drag" : ""}`} disabled={busy}
              onClick={() => picker.current?.click()}
              onDragOver={(event) => { event.preventDefault(); if (!busy) setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(event) => { event.preventDefault(); setDrag(false); select(event.dataTransfer.files[0]); }}>
              <span className="upload-mark" aria-hidden="true">↑</span>
              <span className="drop-title">{file ? file.name : "Drop a file here"}</span>
              <span className="drop-note">{file ? `${size(file.size)} · Click to replace` : "or click to browse"}</span>
            </button>
            <label className="token-label">Existing single-file .torrent (optional)
              <input type="file" ref={torrentPicker} accept=".torrent,application/x-bittorrent" disabled={busy}
                onChange={(event) => { setMetainfo(event.target.files?.[0] ?? null); clearPlan(); }} />
            </label>
            {metainfo && <div className="actions">
              <button type="button" disabled={busy} onClick={() => {
                torrentPicker.current.value = "";
                setMetainfo(null);
                clearPlan();
              }}>Clear torrent</button>
            </div>}
            <p className="hint">Add a public v1 .torrent to preserve its original infohash.</p>
            {!RPC_URL && <p className="hint">Set a Solana RPC endpoint in this build to publish.</p>}
            {error && <p className="error" role="alert">{error}</p>}
            {!plan
              ? <button type="submit" className="primary" disabled={!file || busy}>Prepare file</button>
              : <section className="quote" aria-label="Prepared archive">
                <div className="panel-head"><h2>Prepared archive</h2></div>
                <dl>
                  <div><dt>Original file</dt><dd>{size(plan.bytes)}</dd></div>
                  <div><dt>Stored block bytes</dt><dd>{size(plan.storedBytes)}</dd></div>
                  <div><dt>Code-In objects</dt><dd>{plan.blocks.length + 1}</dd></div>
                  {plan.torrent && <div><dt>Original infohash</dt><dd className="file-name">{plan.torrent.info_hash}</dd></div>}
                </dl>
                <p className="hint">Publishing writes the archive to the configured Solana network. Your wallet approves the transactions and pays the network and Code-In fees.</p>
                <div className="quote-actions">
                  {!wallet && <button type="button" className="quote-cancel" disabled={connecting || busy || !RPC_URL}
                    onClick={connect}>{connecting ? "Connecting…" : "Connect wallet"}</button>}
                  <button type="button" className="primary" disabled={!wallet || busy || !RPC_URL || stage?.phase === "ready"}
                    onClick={publish}>Publish with wallet</button>
                </div>
              </section>}
            {busy && <div className="progress" role="status" aria-live="polite">
              <div><span>{stage.phase === "publishing" ? "Writing and verifying on IQ" : "Preparing in your browser"}</span>
                <span>{percent ?? 0}%</span></div>
              <progress value={percent ?? 0} max="100" />
              {stage.phase === "publishing" && <small>{stage.done} / {stage.total} objects verified</small>}
            </div>}
          </form>
          <form id="open" className="panel retrieve" onSubmit={open}>
            <h2>Open an inscription</h2>
            <label className="visually-hidden" htmlFor="signature">IQ inscription signature</label>
            <div className="open-row">
              <input id="signature" value={signature} onChange={(event) => setSignature(event.target.value)}
                placeholder="Paste an IQ signature" spellCheck={false} />
              <button type="submit" aria-label="Open inscription" disabled={lookup.busy}>{lookup.busy ? "…" : "↗"}</button>
            </div>
            {lookup.error && <p className="error" role="alert">{lookup.error}</p>}
          </form>
        </div>

        {asset && <section className="panel result" aria-labelledby="result-title">
          <div className="panel-head">
            <div><h2 id="result-title">Ready to share</h2><p className="file-name">{asset.name}</p></div>
            <span className="pill ready">Verified on IQ</span>
          </div>
          <dl className="metrics">
            <div><dt>Published file</dt><dd>{size(asset.bytes)}</dd></div>
            <div><dt>Torrent pieces</dt><dd>{asset.pieces}</dd></div>
          </dl>
          <label className="result-label" htmlFor="magnet">Magnet link</label>
          <div className="magnet-row">
            <input id="magnet" value={asset.magnet} readOnly onFocus={(event) => event.target.select()} />
            <button type="button" className="primary" onClick={() => copy(asset.magnet, "magnet")}>
              {copied === "magnet" ? "Copied" : "Copy magnet"}
            </button>
          </div>
          {copied === "failure" && <p className="hint" role="status">Select the link to copy it manually.</p>}
          <div className="actions">
            <a href={asset.magnet}>Open magnet ↗</a>
            <a href={asset.torrent}>Download .torrent ↓</a>
            {asset.file && <a href={asset.file}>Download file</a>}
            <button type="button" onClick={() => copy(window.location.href, "share")}>{copied === "share" ? "Copied" : "Copy share page"}</button>
          </div>
        </section>}
      </main>
      <footer><span>Forever Seed</span><span>Solana IQ storage · BitTorrent distribution</span></footer>
    </div>
  );
}
