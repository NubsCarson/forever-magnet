import type { OpenArchive } from "./ui-types.ts";
import type { Workspace } from "./workspaces.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import { RPC_URL } from "./gateway.ts";
import { shareUrl } from "./navigation.ts";
import PendingStatus from "./pending-status.tsx";
import { errorMessage } from "./validation.ts";
import { loadWorkspace, loadWorkspaceRows, WORKSPACE_OWNER, WORKSPACE_ROOT } from "./workspaces.ts";
import "./workspace-panel.css";

interface WorkspaceProps {
  openArchive: OpenArchive;
  copy(value: string): Promise<void>;
  copied: string;
  routeSeed: string;
  connectionRevision: number;
}

export default function WorkspacePanel({ openArchive, copy, copied, routeSeed, connectionRevision }: WorkspaceProps) {
  const active = useRef<AbortController>(null);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const configured = Boolean(RPC_URL && WORKSPACE_ROOT && WORKSPACE_OWNER);
  const busy = Boolean(operation);

  const run = useCallback(async (label: string, task: (signal: AbortSignal) => Promise<void>) => {
    if (active.current) return;
    const control = new AbortController();
    active.current = control;
    setOperation(label);
    setError("");
    try {
      await task(control.signal);
    } catch (failure) {
      if (!control.signal.aborted) setError(errorMessage(failure));
    } finally {
      if (active.current === control) {
        active.current = null;
        setOperation("");
      }
    }
  }, []);

  const showWorkspace = useCallback(async (seed: string, signal: AbortSignal) => {
    const opened = await loadWorkspace(seed, signal);
    signal.throwIfAborted();
    setWorkspace(opened);
  }, []);

  useEffect(() => {
    setWorkspace(null);
    setError("");
    setOperation("");
    if (configured) void run("Opening workspace…", (signal) => showWorkspace(routeSeed.trim().toLowerCase(), signal));
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [configured, connectionRevision, routeSeed, run, showWorkspace]);

  function loadMore() {
    if (!workspace?.nextCursor) return;
    void run("Loading older links…", async (signal) => {
      const result = await loadWorkspaceRows(workspace.seed, workspace.nextCursor, signal);
      signal.throwIfAborted();
      setWorkspace((current) => {
        if (!current) return current;
        const entries = new Map(current.archives.map((entry) => [entry.signature, entry]));
        for (const entry of result.archives) if (!entries.has(entry.signature)) entries.set(entry.signature, entry);
        return { ...current, archives: [...entries.values()], nextCursor: result.nextCursor };
      });
    });
  }

  const link = workspace ? shareUrl("workspace", workspace.seed).href : "";
  return <section className="workspace-panel" aria-labelledby="workspace-heading">
    <header className="workspace-titlebar">
      <h1 id="workspace-heading">{workspace?.name ?? "Shared archive collection"}</h1>
      <span>Read-only</span>
    </header>
    <div className="pane-body workspace-body" aria-busy={busy}>
      {!configured && <p>Configure a Solana RPC and the original IQ database root and owner to read this collection.</p>}
      {operation && <PendingStatus>{operation}</PendingStatus>}
      {error && <p className="error" role="alert">{error}</p>}
      {workspace && <>
        <div className="workspace-actions">
          <button type="button" data-icon={copied === "workspace" ? "tick" : "page_white_copy"}
            onClick={() => void copy(link)}>{copied === "workspace" ? "Copied" : "Copy workspace link"}</button>
          <button type="button" data-icon="arrow_refresh" disabled={busy}
            onClick={() => void run("Refreshing workspace…", (signal) => showWorkspace(workspace.seed, signal))}>Refresh</button>
        </div>
        {copied === "failure" && <input aria-label="Workspace share link" readOnly value={link}
          onFocus={(event) => event.currentTarget.select()} />}
        <div className="workspace-list-scroll">
          <table className="content-table workspace-archives">
            <thead><tr><th scope="col">Archive inscription</th>
              <th scope="col"><span className="visually-hidden">Action</span></th></tr></thead>
            <tbody>{workspace.archives.length ? workspace.archives.map(({ signature }) => (
              <tr key={signature}>
                <th scope="row" className="digest">{signature}</th>
                <td><button type="button" data-icon="folder_go" onClick={() => void openArchive(signature)}>Open archive</button></td>
              </tr>
            )) : <tr><td colSpan={2}>{workspace.nextCursor ? "No archive links in this part of the history." : "No archives linked."}</td></tr>}</tbody>
          </table>
        </div>
        {workspace.nextCursor && <div className="workspace-actions">
          <button type="button" data-icon="arrow_right" disabled={busy} onClick={loadMore}>Load more</button>
        </div>}
      </>}
    </div>
  </section>;
}
