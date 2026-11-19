"use client";
// Modified for Forever Seed branding.

import { useEffect, useRef, useState } from "react";
import SiteHeader from "../site-header";
import CostQuote from "../cost-quote";
import { API, request, size } from "../gateway";
import usePublishJob from "../use-publish-job";

function status(stats) {
  if (stats?.state === "error") return "Error";
  if (stats?.state === "paused") return "Paused";
  if (stats?.state === "initializing") return "Checking files";
  if (stats?.finished) return "Seeding";
  if (stats?.state === "live") return "Downloading";
  return "Starting";
}

function percent(stats) {
  if (stats?.finished) return 100;
  return stats?.total_bytes ? Math.round(100 * stats.progress_bytes / stats.total_bytes) : 0;
}

function ForeverSeed({ torrent, config }) {
  const hash = torrent?.info_hash;
  const [published, setPublished] = useState(null);
  const [starting, setStarting] = useState(false);
  const [token, setToken] = useState("");
  const [copied, setCopied] = useState(false);
  const { job, stage, setStage, error, setError, track, pending, decide } = usePublishJob((seed, current, update) => {
    setPublished({ hash: current.hash, seed, warning: update.warning });
  });
  const seed = published?.hash === hash ? published?.seed : null;
  const overLimit = torrent?.stats?.total_bytes > config?.max_upload_bytes;

  useEffect(() => {
    if (!hash) return;
    const control = new AbortController();
    request(`/api/torrents/${hash}/forever`, { signal: control.signal }).then(async ({ signature }) => {
      if (!signature) return;
      const seed = await request(`/api/seed/${signature}`, { signal: control.signal });
      setPublished({ hash, seed });
    }).catch((failure) => {
      if (failure.name !== "AbortError") setError(failure.message);
    });
    return () => control.abort();
  }, [hash]);

  async function start() {
    setStarting(true);
    setStage(null);
    setError("");
    setCopied(false);
    try {
      const headers = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await request(`/api/torrents/${hash}/forever`, { method: "POST", headers });
      if (response.signature) {
        setPublished({ hash, seed: await request(`/api/seed/${response.signature}`) });
      } else {
        track({ id: response.job, hash, name: torrent.name || hash, token }, "archiving");
      }
    } catch (failure) {
      setError(failure.message);
    } finally {
      setStarting(false);
    }
  }

  async function copyMagnet() {
    try {
      await navigator.clipboard.writeText(seed.magnet);
      setCopied(seed.signature);
    } catch {
      setError("Open the share page to select and copy the magnet link.");
    }
  }

  if (!hash || (!config?.writable && !seed)) return null;
  return <section className="forever-seed" aria-label="Forever seed">
    <div className="panel-head">
      <h3>Forever seed{job && job.hash !== hash && ` · ${job.name}`}</h3>
      {seed && !job && <span className="pill ready">Stored on IQ</span>}
    </div>
    {job ? <>
      {stage?.phase === "review" ? <CostQuote quote={stage.quote} description={`${size(stage.input_bytes)} torrent · ${size(stage.output_bytes)} to publish`}
        pending={pending} onDecision={decide} /> : <div role="status">
        <p className="hint">{{ archiving: "Verifying the downloaded pieces and compressing for storage…", quoting: "Estimating Solana and IQ costs…", inscribing: "Writing and verifying on IQ…" }[stage?.phase]}</p>
        {stage?.phase === "inscribing" && <progress aria-label="IQ objects verified" max={stage.total} value={stage.done} />}
      </div>}
    </> : seed ? <>
      <p className="hint">The gateway can seed these files from Solana. The magnet uses the original info hash.</p>
      {published.warning && <p className="error" role="alert">{published.warning}</p>}
      <div className="actions">
        <button type="button" onClick={copyMagnet}>{copied === seed.signature ? "Copied" : "Copy magnet"}</button>
        <a href={seed.torrent}>Download .torrent ↓</a>
        <a href={`/?id=${encodeURIComponent(seed.signature)}`}>Open share page ↗</a>
      </div>
    </> : <>
      <p className="hint">{overLimit ? `This torrent exceeds the ${size(config.max_upload_bytes)} on-chain upload limit.` : torrent.stats?.finished
        ? "Back up a public v1 torrent to IQ without changing its info hash. Review the SOL cost before publishing."
        : "Download all files to estimate the cost of creating a forever seed."}</p>
      {config.upload_token_required && <label className="token-label">Upload token
        <input type="password" value={token} onChange={(event) => setToken(event.target.value)} disabled={starting} />
      </label>}
      <button className="primary" type="button" disabled={starting || !torrent.stats?.finished || overLimit || (config.upload_token_required && !token)}
        onClick={start}>{starting ? "Preparing…" : "Create forever seed"}</button>
      {stage?.phase === "cancelled" && <p className="hint" role="status">Upload cancelled.</p>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}

export default function TorrentWorkspace() {
  const picker = useRef(null);
  const [magnet, setMagnet] = useState("");
  const [file, setFile] = useState(null);
  const [torrents, setTorrents] = useState([]);
  const [selected, setSelected] = useState("");
  const [detail, setDetail] = useState(null);
  const [media, setMedia] = useState(null);
  const [loading, setLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [enabled, setEnabled] = useState(null);
  const [config, setConfig] = useState(null);
  const [online, setOnline] = useState(null);
  const [connectionError, setConnectionError] = useState("");
  const [error, setError] = useState("");
  const [playbackError, setPlaybackError] = useState(false);
  const activeTorrent = torrents.find((item) => item.info_hash === selected) || detail?.torrent;
  const stats = activeTorrent?.stats;

  useEffect(() => {
    const controller = new AbortController();
    if (new URLSearchParams(window.location.search).has("magnet")) {
      setMagnet(new URLSearchParams(window.location.search).get("magnet"));
    }
    request("/api/config", { signal: controller.signal })
      .then((config) => { setConfig(config); setEnabled(config.torrent_workspace); setOnline(true); })
      .catch((failure) => {
        if (failure.name !== "AbortError") {
          setOnline(false);
          setConnectionError("Could not reach the local Forever Seed gateway.");
        }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const control = new AbortController();
    let timer;
    async function refresh() {
      try {
        const list = await request("/api/torrents", { signal: control.signal });
        setTorrents(list);
        setOnline(true);
        setConnectionError("");
      } catch (failure) {
        if (failure.name !== "AbortError") {
          setOnline(false);
          setConnectionError(failure.message);
        }
      } finally {
        if (!control.signal.aborted) timer = setTimeout(refresh, 1400);
      }
    }
    refresh();
    return () => { control.abort(); clearTimeout(timer); };
  }, [enabled]);

  useEffect(() => {
    if (!selected) return;
    const control = new AbortController();
    request(`/api/torrents/${selected}`, { signal: control.signal })
      .then(setDetail).catch((failure) => { if (failure.name !== "AbortError") setError(failure.message); });
    return () => control.abort();
  }, [selected]);

  function show(id) {
    if (id !== selected) {
      setSelected(id);
      setDetail(null);
      setMedia(null);
      setPlaybackError(false);
    }
  }

  async function add(event) {
    event.preventDefault();
    if ((!magnet.trim() && !file) || loading) return;
    const form = new FormData();
    if (file) form.append("file", file);
    else form.append("magnet", magnet.trim());
    setLoading(true);
    setError("");
    try {
      const torrent = await request("/api/torrents", { method: "POST", body: form });
      const list = await request("/api/torrents");
      setTorrents(list);
      show(torrent.info_hash);
      setMagnet("");
      setFile(null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }

  async function toggle() {
    if (!selected || working) return;
    const action = stats?.state === "paused" ? "resume" : "pause";
    setWorking(true);
    setError("");
    try {
      await request(`/api/torrents/${selected}/${action}`, { method: "POST" });
      setTorrents(await request("/api/torrents"));
    } catch (failure) {
      setError(failure.message);
    } finally {
      setWorking(false);
    }
  }

  function fileUrl(file, action) {
    return `${API}/api/torrents/${selected}/files/${file.index}/${action}`;
  }

  return (
    <div className="shell">
      <SiteHeader active="torrents" connection={online === null ? "Connecting" : online ? "Gateway connected" : "Gateway offline"} connected={online} />
      <main>
        <div className="hero torrent-hero">
          <h1>Torrent <em>workspace.</em></h1>
          <p>Add a magnet or .torrent to download, play media, or create an IQ-backed forever seed.</p>
        </div>
        <div className="torrent-layout">
          <div className="side">
            <form className="panel torrent-add" onSubmit={add}>
              <h2>Add a torrent</h2>
              <label htmlFor="magnet-input">Magnet link</label>
              <input id="magnet-input" placeholder="magnet:?xt=urn:btih:…" value={magnet}
                spellCheck={false} disabled={loading || enabled === false}
                onChange={(event) => { setMagnet(event.target.value); setFile(null); }} />
              <input className="visually-hidden" type="file" accept=".torrent,application/x-bittorrent" ref={picker} tabIndex={-1}
                onChange={(event) => {
                  const next = event.target.files[0];
                  if (next) { setFile(next); setMagnet(""); }
                  event.target.value = "";
                }} />
              <button type="button" className="torrent-picker" onClick={() => picker.current?.click()} disabled={loading || enabled === false}>
                <span aria-hidden="true">↥</span> {file ? file.name : "Choose .torrent file"}
              </button>
              <button className="primary" disabled={!enabled || loading || (!magnet.trim() && !file)}>
                {loading ? "Opening torrent…" : "Start downloading"}
              </button>
              {loading && <p className="hint" role="status">Waiting for torrent metadata. A magnet needs a reachable peer.</p>}
              {enabled === false && <p className="hint">The torrent workspace is available on the local gateway.</p>}
              {connectionError && <p className="error" role="alert">{connectionError}</p>}
              {error && <p className="error" role="alert">{error}</p>}
            </form>

            <section className="panel torrent-library" aria-labelledby="transfers-title">
              <div className="panel-head"><h2 id="transfers-title">Transfers</h2><span className="pill">{torrents.length}</span></div>
              {torrents.length === 0 ? <p className="hint">Your torrents will appear here.</p> : <ul>
                {torrents.map((torrent) => (
                  <li key={torrent.info_hash}>
                    <button type="button" aria-pressed={selected === torrent.info_hash} onClick={() => show(torrent.info_hash)}>
                      <strong>{torrent.name || torrent.info_hash}</strong>
                      <span>{status(torrent.stats)} <small>{percent(torrent.stats)}%</small></span>
                      <progress aria-label="Downloaded" value={percent(torrent.stats)} max="100" />
                    </button>
                  </li>
                ))}
              </ul>}
            </section>
          </div>

          <section className="panel torrent-content" aria-label="Torrent files and playback">
            {!activeTorrent ? <div className="torrent-empty">
              <div className="upload-mark" aria-hidden="true">▷</div>
              <h2>Open a transfer to play its files</h2>
              <p className="hint">Torrents continue downloading and seeding on the gateway when you leave this page.</p>
            </div> : <>
              <div className="panel-head">
                <div className="torrent-title"><span className="pill ready">{status(stats)}</span><h2>{activeTorrent.name || activeTorrent.info_hash}</h2></div>
                <button type="button" className="torrent-picker" onClick={toggle} disabled={working || !stats || stats.state === "initializing"}>
                  {stats?.state === "paused" ? "Resume" : "Pause"}
                </button>
              </div>
              <dl className="metrics">
                <div><dt>Downloaded</dt><dd>{size(stats?.progress_bytes)} / {size(stats?.total_bytes)}</dd></div>
                <div><dt>Uploaded</dt><dd>{size(stats?.uploaded_bytes)}</dd></div>
                {stats?.live?.download_speed && <div><dt>Download rate</dt><dd>{stats.live.download_speed.human_readable || `${stats.live.download_speed.mbps.toFixed(2)} MiB/s`}</dd></div>}
              </dl>
              {stats?.error && <p className="error" role="alert">{stats.error}</p>}

              <ForeverSeed torrent={activeTorrent} config={config} />

              {media && <div className="torrent-player">
                <div className="panel-head">
                  <strong>{media.file.name}</strong>
                  <button type="button" className="torrent-picker" onClick={() => setMedia(null)}>Close player</button>
                </div>
                {media.file.compatible ? (
                  <video controls autoPlay playsInline preload="metadata" key={fileUrl(media.file, media.action)} src={fileUrl(media.file, media.action)}
                    onError={() => setPlaybackError(true)} />
                ) : (
                  <audio controls autoPlay preload="metadata" key={fileUrl(media.file, media.action)} src={fileUrl(media.file, media.action)}
                    onError={() => setPlaybackError(true)} />
                )}
                {playbackError && <p className="error" role="alert">{media.file.compatible && media.action === "stream"
                  ? "This stream could not be played. Try compatible playback or download the file."
                  : "This stream could not be played. You can still download the file."}</p>}
                {media.file.compatible && <div className="actions">
                  <button type="button" aria-pressed={media.action === "stream"} onClick={() => { setPlaybackError(false); setMedia({ ...media, action: "stream" }); }}>Direct playback</button>
                  <button type="button" aria-pressed={media.action === "compatible"} onClick={() => { setPlaybackError(false); setMedia({ ...media, action: "compatible" }); }}>Compatible playback</button>
                  {media.action === "compatible" && <span className="hint">Converted to MP4 as it plays. Direct playback supports seeking.</span>}
                </div>}
              </div>}

              <h3 className="files-heading">Files</h3>
              {!detail ? <p className="hint">Reading torrent files…</p> : <ul className="torrent-files">
                {detail.files.map((file) => (
                  <li key={file.index}>
                    <div><strong>{file.name}</strong><small>{size(file.bytes)}</small></div>
                    <div className="actions">
                      {file.stream && <button type="button" onClick={() => { setMedia({ file, action: "stream" }); setPlaybackError(false); }}>Play</button>}
                      <a href={fileUrl(file, "download")}>Download</a>
                    </div>
                  </li>
                ))}
              </ul>}
            </>}
          </section>
        </div>
      </main>
      <footer><span>Forever Seed</span><span>Local downloads · BitTorrent seeding</span></footer>
    </div>
  );
}
