"use client";
// Modified for Forever Seed branding.

import { useEffect, useRef, useState } from "react";
import SiteHeader from "./site-header";
import CostQuote from "./cost-quote";
import { API, request, size } from "./gateway";
import usePublishJob from "./use-publish-job";

function packFile(file, progress, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const worker = new Worker("/compression-worker.js");
    function finish(error, packed) {
      worker.terminate();
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(packed);
    }
    function abort() { finish(signal.reason); }
    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.error) finish(new Error(data.error));
      else if (data.packed) finish(null, data.packed);
      else progress(data.progress);
    };
    worker.onerror = () => finish(new Error("Could not start browser compression."));
    worker.postMessage(file);
  });
}

function post(packed, name, token, progress, signal) {
  return new Promise((resolve, reject) => {
    const data = new FormData();
    if (signal.aborted) return reject(signal.reason);
    data.append("packed", packed, name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API + "/api/uploads");
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) progress(Math.round((event.loaded / event.total) * 100));
    };
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.onerror = () => reject(new Error("Could not reach the upload gateway."));
    xhr.onload = () => {
      let result;
      try { result = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 202 && result?.job) resolve(result.job);
      else reject(new Error(result?.error || "Upload rejected by the gateway."));
    };
    xhr.send(data);
  });
}

function validSignature(value) {
  return /^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(value);
}

export default function Home() {
  const picker = useRef(null);
  const [config, setConfig] = useState(null);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [file, setFile] = useState(null);
  const [token, setToken] = useState("");
  const [asset, setAsset] = useState(null);
  const [signature, setSignature] = useState("");
  const [lookup, setLookup] = useState({ busy: false, error: "" });
  const [drag, setDrag] = useState(false);
  const [copied, setCopied] = useState("");
  const result = useRef(null);
  const preparing = useRef(null);
  const { stage, setStage, error, setError, track, pending, decide } = usePublishJob((detail) => {
    setAsset(detail);
    setSignature(detail.signature);
    remember(detail.signature);
    result.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  });
  const busy = Boolean(stage && !["ready", "failed", "cancelled"].includes(stage.phase));
  const reviewing = stage?.phase === "review";

  useEffect(() => () => preparing.current?.abort(), []);

  useEffect(() => {
    const control = new AbortController();
    request("/api/config", { signal: control.signal })
      .then(setConfig).catch((failure) => { if (failure.name !== "AbortError") setConnectionFailed(true); });
    const id = new URLSearchParams(window.location.search).get("id");
    if (id && validSignature(id)) {
      setSignature(id);
      setLookup({ busy: true, error: "" });
      request(`/api/seed/${id}`, { signal: control.signal })
        .then((value) => { setAsset(value); setLookup({ busy: false, error: "" }); })
        .catch((failure) => {
          if (failure.name !== "AbortError") setLookup({ busy: false, error: failure.message });
        });
    }
    return () => control.abort();
  }, []);

  function remember(id) {
    const page = new URL(window.location.href);
    page.searchParams.set("id", id);
    window.history.replaceState(window.history.state, "", page);
  }

  function select(candidate) {
    if (!candidate || busy) return;
    if (!candidate.size || (config && candidate.size > config.max_upload_bytes)) {
      setError(candidate.size ? `Choose a file up to ${size(config.max_upload_bytes)}.` : "That file is empty.");
      return;
    }
    setFile(candidate);
    setStage(null);
    setError("");
  }

  async function prepare(event) {
    event.preventDefault();
    if (!file || busy || !config?.writable) return;
    setError("");
    setAsset(null);
    setCopied("");
    const control = new AbortController();
    preparing.current = control;
    setStage({ phase: "compressing", progress: 0 });
    try {
      const packed = await packFile(file, (progress) => setStage({ phase: "compressing", progress }), control.signal);
      setStage({ phase: "uploading", progress: 0 });
      const id = await post(packed, file.name, token, (progress) => setStage({ phase: "uploading", progress }), control.signal);
      track({ id, token }, "verifying");
    } catch (failure) {
      if (!control.signal.aborted) {
        setError(failure.message);
        setStage({ phase: "failed" });
      }
    } finally {
      preparing.current = null;
    }
  }

  async function open(event) {
    event.preventDefault();
    const id = signature.trim();
    if (!validSignature(id)) {
      setLookup({ busy: false, error: "Enter an IQ inscription signature." });
      return;
    }
    setLookup({ busy: true, error: "" });
    setCopied("");
    try {
      setAsset(await request(`/api/seed/${id}`));
      remember(id);
      setLookup({ busy: false, error: "" });
      result.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (failure) {
      setLookup({ busy: false, error: failure.message });
    }
  }

  async function copy(value, kind) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
    } catch {
      setCopied(`failure-${kind}`);
    }
  }

  const stages = {
    uploading: "Sending packed file to the gateway",
    compressing: "Compressing in your browser",
    verifying: "Verifying packed file",
    quoting: "Estimating Solana and IQ costs",
    review: "Awaiting approval",
    inscribing: "Writing and verifying on IQ",
  };
  const percent = ["compressing", "uploading"].includes(stage?.phase) ? stage.progress ?? null
    : stage?.phase === "inscribing" ? Math.round(100 * stage.done / stage.total) : null;

  return (
    <div className="shell">
      <SiteHeader active="publish" connected={config ? true : connectionFailed ? false : null}
        connection={config ? "IQ gateway connected" : connectionFailed ? "Gateway offline" : "Connecting to IQ"} />

      <main>
        <div className="hero">
          <h1>Publish a file</h1>
          <p>Compress a file losslessly in your browser and publish a BitTorrent seed backed by Solana.</p>
        </div>

        <div className="workspace">
          <form className="panel publish" onSubmit={prepare}>
            <div className="panel-head">
              <h2>Upload file</h2>
              {config?.max_upload_bytes && <span className="pill">Up to {size(config.max_upload_bytes)}</span>}
            </div>

            <input className="visually-hidden" type="file" ref={picker}
              onChange={(event) => { select(event.target.files?.[0]); event.target.value = ""; }} tabIndex={-1} />
            <button type="button" className={`drop${drag ? " drag" : ""}`}
              disabled={busy} onClick={() => picker.current?.click()}
              onDragOver={(event) => { event.preventDefault(); if (!busy) setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(event) => { event.preventDefault(); setDrag(false); select(event.dataTransfer.files[0]); }}>
              <span className="upload-mark" aria-hidden="true">↑</span>
              <span className="drop-title">{file ? file.name : "Drop a file here"}</span>
              <span className="drop-note">{file ? `${size(file.size)} · Click to replace` : "or click to browse"}</span>
            </button>

            <p className="hint">Downloads preserve the original bytes.</p>

            {config?.upload_token_required && <label className="token-label">Upload token
              <input type="password" value={token} onChange={(event) => setToken(event.target.value)} disabled={busy} required />
            </label>}
            {error && <p className="error" role="alert">{error}</p>}
            {config && !config.writable && <p className="hint">This gateway is configured for downloads only.</p>}
            {reviewing ? <CostQuote quote={stage.quote} description={`${size(stage.output_bytes)} to inscribe`}
              pending={pending} onDecision={decide} /> : <button type="submit" className="primary" disabled={!file || busy || !config?.writable}>
              {busy ? stages[stage.phase] : "Compress and estimate"}
            </button>}
            {stage?.phase === "cancelled" && <p className="hint" role="status">Upload cancelled.</p>}
          </form>

          <div className="side">
            <section className="panel ladder" aria-labelledby="flow-title">
              <div className="panel-head"><h2 id="flow-title">Publish status</h2></div>
              <ol>
                {[
                  ["Prepare file", "Compress and verify the packed bytes", ["uploading", "compressing", "verifying"], "↓"],
                  ["Review cost", "Check the estimate before publishing", ["quoting", "review"], "◎"],
                  ["Inscribe on IQ", "Store and verify each piece on Solana", ["inscribing"], "≋"],
                  ["Share magnet", "Open in qBittorrent or another client", ["ready"], "↗"],
                ].map(([title, note, phases, icon]) => (
                  <li key={title} className={phases.includes(stage?.phase) ? "current" : ""}>
                    <span className="step" aria-hidden="true">{icon}</span>
                    <div><strong>{title}</strong><small>{note}</small></div>
                  </li>
                ))}
              </ol>
              {busy && <div className="progress" role="status" aria-live="polite">
                <div><span>{stages[stage.phase]}</span>{percent !== null && <span>{percent}%</span>}</div>
                {!reviewing && <progress value={percent ?? undefined} max="100" />}
                {stage.phase === "inscribing" && <small>{stage.done} / {stage.total} IQ objects verified</small>}
              </div>}
            </section>

            <form className="panel retrieve" onSubmit={open}>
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
        </div>

        <div ref={result}>
          {asset && <section className="panel result" aria-labelledby="result-title">
            <div className="panel-head">
              <div><h2 id="result-title">Ready to share</h2><p className="file-name">{asset.name}</p></div>
              <span className="pill ready">Verified on IQ</span>
            </div>
            <dl className="metrics">
              {stage?.signature === asset.signature && <div><dt>Input</dt><dd>{size(stage.input_bytes)}</dd></div>}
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
            {copied.startsWith("failure-") && <p className="hint" role="status">Select the link to copy it manually.</p>}
            <div className="actions">
              <a href={asset.magnet}>Open magnet ↗</a>
              {config?.torrent_workspace && <a href={`/torrents?magnet=${encodeURIComponent(asset.magnet)}`}>Use in Forever Seed ↗</a>}
              <a href={asset.torrent}>Download .torrent ↓</a>
              {asset.file && <a href={asset.file}>Download file</a>}
              <button type="button" onClick={() => copy(window.location.href, "share")}>{copied === "share" ? "Copied" : "Copy share page"}</button>
            </div>
          </section>}
        </div>
      </main>

      <footer><span>Forever Seed</span><span>Solana IQ storage · BitTorrent distribution</span></footer>
    </div>
  );
}
