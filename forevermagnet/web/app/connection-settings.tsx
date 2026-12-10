import type { ConnectionActions } from "./ui-types.ts";
import { errorMessage } from "./validation.ts";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { connectionSettings, DEFAULT_WEB_SEED_GATEWAY, gatewayOrigin } from "./gateway.ts";
import PendingStatus from "./pending-status.tsx";
import "./connection-settings.css";

interface ConnectionSettingsProps extends ConnectionActions { busy: boolean; onClose(): void }

const fields: ReadonlyArray<{ key: "rpc" | "websocket" | "archive"; label: string; placeholder: string; required?: boolean }> = [
  { key: "rpc", label: "Solana RPC", placeholder: "https://rpc.example.org", required: true },
  { key: "websocket", label: "WebSocket URL", placeholder: "wss://rpc.example.org" },
  { key: "archive", label: "Archive RPC", placeholder: "https://archive.example.org" },
];

export default function ConnectionSettings({ busy, onSaveConnections, onResetConnections, onClose }: ConnectionSettingsProps) {
  const id = useId();
  const gatewayField = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController>(null);
  const [values, setValues] = useState(() => ({ ...connectionSettings }));
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const [fallback, setFallback] = useState("");

  useLayoutEffect(() => {
    gatewayField.current?.focus();
    return () => active.current?.abort();
  }, []);

  async function apply(reset: boolean) {
    if (busy || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFeedback(null);
    try {
      const saved = reset ? await onResetConnections() : await onSaveConnections(values, controller.signal);
      if (controller.signal.aborted) return;
      setValues({ ...connectionSettings });
      setFallback("");
      if (!reset && saved) onClose();
      else setFeedback({
        text: saved ? "Default connections restored." : "Connections applied for this tab. Browser storage is unavailable.",
      });
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ text: errorMessage(error, "Could not apply the connection settings."), error: true });
    } finally {
      if (active.current === controller && !controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }

  function addFallback() {
    try {
      const endpoint = gatewayOrigin(fallback.trim());
      if (endpoint === values.gateway.replace(/\/+$/, "") || values.fallbacks.includes(endpoint)) {
        setFeedback({ text: "That gateway is already in the list.", error: true });
        return;
      }
      setValues({ ...values, fallbacks: [...values.fallbacks, endpoint] });
      setFallback("");
      setFeedback(null);
    } catch (error) { setFeedback({ text: errorMessage(error), error: true }); }
  }

  return <section id="connection-settings" className="connection-settings" aria-labelledby={`${id}-title`}
    onKeyDown={(event) => { if (event.key === "Escape") onClose(); }}>
    <h2 id={`${id}-title`}>Connection settings</h2>
    <form aria-busy={pending} onSubmit={(event) => {
      event.preventDefault();
      void apply(false);
    }}>
      <fieldset className="connection-settings-fields" disabled={busy || pending}>
        <legend>IQ Gateway</legend>
        <div className="connection-settings-field">
          <label htmlFor={`${id}-gateway`}>Primary gateway</label>
          <input id={`${id}-gateway`} ref={gatewayField} type="url" value={values.gateway}
            placeholder="https://gateway.solanainternet.com" spellCheck={false} autoComplete="off"
            onChange={(event) => {
              setValues({ ...values, gateway: event.target.value, customGateway: true });
              setFeedback(null);
            }} />
        </div>
        {values.gateway.trim() && (
          <label className="connection-web-seed-toggle">
            <input type="checkbox" checked={Boolean(values.tpuRelayUrl)}
              onChange={(event) => {
                const base = values.gateway.trim().replace(/\/+$/, "");
                setValues({ ...values, tpuRelayUrl: event.target.checked && base ? `${base}/tpu/blast` : "" });
                setFeedback(null);
              }} />
            <span>Use gateway <code>/tpu/blast</code> relay for txv1 uploads (auto-falls back to RPC)</span>
          </label>
        )}
        {DEFAULT_WEB_SEED_GATEWAY && values.gateway.trim().replace(/\/+$/, "") !== DEFAULT_WEB_SEED_GATEWAY && (
          <label className="connection-web-seed-toggle">
            <input type="checkbox" checked={Boolean(values.customGateway)}
              onChange={(event) => {
                setValues({ ...values, customGateway: event.target.checked });
                setFeedback(null);
              }} />
            <span>Use primary gateway for BitTorrent web seeds (overrides default <code>{DEFAULT_WEB_SEED_GATEWAY}</code>)</span>
          </label>
        )}
        {values.fallbacks.length > 0 && <ol className="connection-fallbacks" aria-label="Fallback gateways">
          {values.fallbacks.map((endpoint) => <li key={endpoint}><code>{endpoint}</code>
            <button type="button" aria-label={`Remove fallback ${endpoint}`} onClick={() => {
              setValues({ ...values, fallbacks: values.fallbacks.filter((value) => value !== endpoint) });
            }}>Remove</button></li>)}
        </ol>}
        <div className="connection-add-fallback">
          <label htmlFor={`${id}-fallback`}>Fallback gateway</label>
          <input id={`${id}-fallback`} type="text" value={fallback} placeholder="https://gateway.example.org"
            spellCheck={false} autoComplete="off" onChange={(event) => setFallback(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addFallback(); } }} />
          <button type="button" disabled={!fallback.trim()} onClick={addFallback}>Add fallback</button>
        </div>
        <p className="connection-settings-note">The primary gateway hosts new web seeds. Reads try the gateways in order, then use Solana RPC when needed.</p>
      </fieldset>
      <details className="connection-rpc">
        <summary>Advanced Solana RPC</summary>
        <fieldset className="connection-settings-fields" disabled={busy || pending}>
          <legend className="visually-hidden">Solana endpoints</legend>
        {fields.map(({ key, label, placeholder, required }) => <div className="connection-settings-field" key={key}>
          <div><label htmlFor={`${id}-${key}`}>{label}</label>{!required && <small aria-hidden="true">Optional</small>}</div>
          <input id={`${id}-${key}`} type="url" value={values[key]} placeholder={placeholder} required={required}
            spellCheck={false} autoCapitalize="none" autoComplete="off"
            onChange={(event) => {
              setValues({ ...values, [key]: event.target.value });
              setFeedback(null);
            }} />
        </div>)}
        </fieldset>
        <p className="connection-settings-note">Wallet writes go to the live RPC. The archive RPC supplies older transaction history.</p>
      </details>
      {pending && <PendingStatus>Applying connections…</PendingStatus>}
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
      <div className="connection-settings-actions">
        <button type="button" disabled={busy || pending} onClick={() => void apply(true)}>Restore defaults</button>
        <button type="button" onClick={onClose}>Close</button>
        <button type="submit" disabled={busy || pending}>Save</button>
      </div>
    </form>
  </section>;
}
