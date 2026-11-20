import type { ChainArchive } from "./chain-archive.ts";
import { errorMessage } from "./validation.ts";
import { useEffect, useRef, useState } from "react";
import { seedPeerOrigin } from "./gateway.ts";
import { loadSeedLinks } from "./magnet.ts";
import PendingStatus from "./pending-status.tsx";

export default function MagnetShare({ archive, busy }: { archive: ChainArchive; busy: boolean }) {
  const [links, setLinks] = useState<Awaited<ReturnType<typeof loadSeedLinks>> | null>(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController>(null);
  useEffect(() => () => pending.current?.abort(), []);

  async function getMagnet() {
    if (pending.current) return;
    const control = new AbortController();
    pending.current = control;
    setLoading(true);
    setStatus("");
    setError("");
    try {
      const current = links ?? await loadSeedLinks(archive, control.signal);
      if (control.signal.aborted) return;
      setLinks(current);
      try {
        await navigator.clipboard.writeText(current.magnet);
        setStatus("Forever Magnet copied");
      } catch {
        setStatus("Select the magnet below to copy it.");
      }
    } catch (failure) {
      if (!control.signal.aborted) setError(errorMessage(failure));
    } finally {
      setLoading(false);
      pending.current = null;
    }
  }

  if (!seedPeerOrigin()) return null;
  return <section className="link-pane" aria-label="Forever Magnet link">
    <div className="dialog-actions"><button type="button" className="default-button"
      disabled={busy || loading} onClick={getMagnet}>Copy Forever Magnet</button></div>
    {loading && <PendingStatus>Checking BitTorrent peer…</PendingStatus>}
    {status && <p className="muted" role="status">{status}</p>}
    {links && <>
      <input aria-label="BitTorrent magnet" value={links.magnet} readOnly onFocus={(event) => event.target.select()} />
      <a href={links.torrent} download>Save peer-backed .torrent</a>
    </>}
    {error && <p className="error" role="alert">{error}</p>}
  </section>;
}
