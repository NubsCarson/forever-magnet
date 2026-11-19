import React, { useId, useLayoutEffect, useRef, useState } from "react";
import { connectionSettings } from "./gateway.js";
import "./connection-settings.css";

const fields = [
  { key: "rpc", label: "Solana RPC", placeholder: "https://rpc.example.org", required: true },
  { key: "websocket", label: "WebSocket URL", placeholder: "wss://rpc.example.org" },
  { key: "archive", label: "Archive RPC", placeholder: "https://archive.example.org" },
  { key: "gateway", label: "IQ Gateway cache", placeholder: "https://gateway.example.org" },
];

export default function ConnectionSettings({ busy, onSaveConnections, onResetConnections, onClose }) {
  const id = useId();
  const dialog = useRef(null);
  const active = useRef(null);
  const [values, setValues] = useState(() => ({ ...connectionSettings }));
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState(null);

  useLayoutEffect(() => {
    if (!dialog.current.open) dialog.current.showModal();
    return () => active.current?.abort();
  }, []);

  async function apply(reset) {
    if (busy || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setFeedback(null);
    try {
      const saved = reset ? await onResetConnections() : await onSaveConnections(values, controller.signal);
      if (controller.signal.aborted) return;
      setValues({ ...connectionSettings });
      if (!reset && saved) dialog.current.close();
      else setFeedback({
        text: saved ? "Default connections restored." : "Connections applied for this tab. Browser storage is unavailable.",
      });
    } catch (error) {
      if (!controller.signal.aborted) setFeedback({ text: error.message || "Could not apply the connection settings.", error: true });
    } finally {
      if (active.current === controller && !controller.signal.aborted) {
        active.current = null;
        setPending(false);
      }
    }
  }

  return <dialog className="commandbar-dialog connection-settings" ref={dialog} aria-labelledby={`${id}-title`}
    onClose={() => { active.current?.abort(); onClose(); }}>
    <div className="commandbar-dialog-title"><h2 id={`${id}-title`}>Connection settings</h2></div>
    <form className="commandbar-dialog-body" aria-busy={pending} onSubmit={(event) => {
      event.preventDefault();
      void apply(false);
    }}>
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
      <p className="connection-settings-note">The archive RPC supplies older Solana history. The IQ Gateway can speed up reads.</p>
      {pending && <p role="status">Applying connections…</p>}
      {feedback && <p role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
      <div className="connection-settings-actions">
        <button type="button" disabled={busy || pending} onClick={() => void apply(true)}>Restore defaults</button>
        <button type="button" onClick={() => dialog.current.close()}>Close</button>
        <button type="submit" disabled={busy || pending}>Save</button>
      </div>
    </form>
  </dialog>;
}
