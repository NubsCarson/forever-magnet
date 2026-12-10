import { useEffect, useId, useRef, useState } from "react";
import { errorMessage } from "./validation.ts";

interface UploadGatewayProps {
  gateway: string;
  disabled: boolean;
  onApply(value: string, signal: AbortSignal): Promise<boolean>;
}

export default function UploadGateway({ gateway, disabled, onApply }: UploadGatewayProps) {
  const id = useId();
  const request = useRef<AbortController>(null);
  const [value, setValue] = useState(gateway);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  useEffect(() => setValue(gateway), [gateway]);
  useEffect(() => () => request.current?.abort(), []);

  async function apply() {
    if (disabled || request.current || !value.trim()) return;
    const control = new AbortController();
    request.current = control;
    setPending(true);
    setFeedback(null);
    try {
      const saved = await onApply(value, control.signal);
      if (!control.signal.aborted) setFeedback({
        text: saved ? "Primary gateway saved." : "Primary gateway applied for this tab.",
      });
    } catch (error) {
      if (!control.signal.aborted) setFeedback({ text: errorMessage(error), error: true });
    } finally {
      request.current = null;
      if (!control.signal.aborted) setPending(false);
    }
  }

  return <details className="upload-gateway">
    <summary>Advanced</summary>
    <label htmlFor={id}>Primary IQ Gateway</label>
    <div className="upload-gateway-field">
      <input id={id} type="text" inputMode="url" value={value} disabled={disabled || pending}
        placeholder="https://gateway.solanainternet.com" spellCheck={false} autoCapitalize="none" autoComplete="off"
        onChange={(event) => { setValue(event.target.value); setFeedback(null); }}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void apply(); } }} />
      <button type="button" disabled={disabled || pending || !value.trim()} onClick={() => void apply()}>
        {pending ? "Checking gateway…" : "Apply gateway"}
      </button>
    </div>
    <p className="muted">Also updates Settings. Use a gateway connected to the same Solana network as your upload.</p>
    {feedback && <p className={feedback.error ? "error" : undefined} role={feedback.error ? "alert" : "status"}>{feedback.text}</p>}
  </details>;
}
