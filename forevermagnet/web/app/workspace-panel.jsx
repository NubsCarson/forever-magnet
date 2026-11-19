import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  WORKSPACE_OWNER, WORKSPACE_ROOT, addWorkspaceArchive, createWorkspace,
  loadWorkspace, loadWorkspaceRows, quoteWorkspace, validWorkspaceSeed,
} from "./workspaces.js";

function seedFrom(value) {
  const input = value.trim();
  if (validWorkspaceSeed(input)) return input;
  try {
    const url = new URL(input);
    if (url.protocol === "https:" || url.protocol === "http:") {
      const seed = url.searchParams.get("workspace");
      if (validWorkspaceSeed(seed)) return seed;
    }
  } catch { /* The input can be a bare workspace ID. */ }
  throw new Error("Enter a workspace ID or share link.");
}

function workspaceUrl(seed) {
  const url = new URL(window.location.href);
  url.searchParams.set("workspace", seed);
  url.searchParams.delete("id");
  return url;
}

function amount(lamports) {
  const sol = (lamports / 1_000_000_000).toLocaleString("en-US", { maximumFractionDigits: 9 });
  return `${sol} SOL`;
}

export default function WorkspacePanel({
  wallet, connect, connecting, archive, openArchive, copy, copied, walletError,
}) {
  const active = useRef(null);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lookup, setLookup] = useState("");
  const [name, setName] = useState("");
  const [editor, setEditor] = useState("");
  const [quote, setQuote] = useState(null);
  const [workspace, setWorkspace] = useState(null);
  const [creation, setCreation] = useState(null);
  const configured = Boolean(WORKSPACE_ROOT && WORKSPACE_OWNER);
  const busy = Boolean(operation);
  const payer = wallet?.address;
  const canWrite = Boolean(payer && workspace?.writers.includes(payer));
  const alreadyAdded = workspace?.archives.some(({ signature }) => signature === archive?.signature);

  const run = useCallback(async (label, task) => {
    if (active.current) return;
    const control = new AbortController();
    active.current = control;
    setOperation(label);
    setError("");
    setNotice("");
    try {
      await task(control.signal);
    } catch (failure) {
      if (!control.signal.aborted) {
        if (validWorkspaceSeed(failure?.workspaceSeed)) {
          setCreation({ seed: failure.workspaceSeed, address: failure.workspaceAddress, pending: true });
          setLookup(failure.workspaceSeed);
        }
        setError(failure instanceof Error ? failure.message : String(failure));
      }
    } finally {
      if (active.current === control) {
        active.current = null;
        setOperation("");
      }
    }
  }, []);

  const showWorkspace = useCallback(async (seed, signal) => {
    const opened = await loadWorkspace(seed, signal);
    signal.throwIfAborted();
    setWorkspace(opened);
    setLookup(opened.seed);
    setCreation((current) => current?.seed === opened.seed ? null : current);
    window.history.replaceState(window.history.state, "", workspaceUrl(opened.seed));
  }, []);

  useEffect(() => {
    const seed = new URLSearchParams(window.location.search).get("workspace");
    if (configured && seed) {
      setLookup(seed);
      void run("Opening workspace…", (signal) => showWorkspace(seedFrom(seed), signal));
    }
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [configured, run, showWorkspace]);

  function open(event) {
    event.preventDefault();
    void run("Opening workspace…", (signal) => showWorkspace(seedFrom(lookup), signal));
  }

  function reviewFee(event) {
    event.preventDefault();
    setQuote(null);
    void run("Checking the table fee…", async (signal) => {
      const terms = await quoteWorkspace(signal);
      signal.throwIfAborted();
      setQuote(terms);
    });
  }

  function create() {
    if (!wallet || !quote || creation?.pending) return;
    void run("Waiting for workspace confirmation…", async (signal) => {
      setQuote(null);
      const result = await createWorkspace({ name, editor: editor.trim(), quote }, wallet, signal);
      signal.throwIfAborted();
      setName("");
      setEditor("");
      setCreation(result);
      setLookup(result.seed);
      setWorkspace(null);
      window.history.replaceState(window.history.state, "", workspaceUrl(result.seed));
      await showWorkspace(result.seed, signal);
      setNotice("Workspace created.");
    });
  }

  function add() {
    if (!canWrite || !archive || alreadyAdded) return;
    void run("Waiting for archive link confirmation…", async (signal) => {
      await addWorkspaceArchive(workspace.seed, archive.signature, wallet, signal);
      signal.throwIfAborted();
      setWorkspace((current) => ({
        ...current,
        archives: [{ signature: archive.signature }, ...current.archives.filter((entry) => entry.signature !== archive.signature)],
      }));
      setNotice("Archive linked.");
    });
  }

  function loadMore() {
    if (!workspace?.nextCursor) return;
    void run("Loading older links…", async (signal) => {
      const result = await loadWorkspaceRows(workspace.seed, workspace.nextCursor, signal);
      signal.throwIfAborted();
      setWorkspace((current) => {
        const entries = new Map(current.archives.map((entry) => [entry.signature, entry]));
        for (const entry of result.archives) if (!entries.has(entry.signature)) entries.set(entry.signature, entry);
        return {
          ...current,
          archives: [...entries.values()],
          nextCursor: result.nextCursor,
        };
      });
    });
  }

  return <section className="workspace-panel" aria-labelledby="workspace-heading">
    <div className="list-bar"><h1 id="workspace-heading">Shared archive workspaces</h1></div>
    {(operation || notice) && <p className="workspace-status" role="status">{operation || notice}</p>}
    <div className="workspace-body" aria-busy={busy}>
      {!configured ? <p className="muted">Workspaces require a configured app database root and owner.</p> : <>
        <p>Anyone with the link can browse a workspace. Only its listed editors can add archives.</p>
        <div className="workspace-forms">
          <form className="workspace-form" onSubmit={open}>
            <h2>Open workspace</h2>
            <label htmlFor="workspace-lookup">Share link or workspace ID</label>
            <div className="open-row">
              <input id="workspace-lookup" value={lookup} disabled={busy}
                onChange={(event) => setLookup(event.target.value)} spellCheck={false} required />
              <button type="submit" className="default-button" disabled={busy || !lookup.trim()}>Open workspace</button>
            </div>
          </form>
          <form className="workspace-form" onSubmit={reviewFee}>
            <h2>Create workspace</h2>
            <label htmlFor="workspace-name">Workspace name</label>
            <input id="workspace-name" value={name} disabled={busy} required maxLength={64}
              onChange={(event) => { setName(event.target.value); setQuote(null); }} />
            <label htmlFor="workspace-editor">Collaborator wallet (optional)</label>
            <input id="workspace-editor" value={editor} disabled={busy} maxLength={44} spellCheck={false}
              onChange={(event) => { setEditor(event.target.value); setQuote(null); }} />
            <button type="submit" disabled={busy || creation?.pending || !name.trim()}>Review workspace fee</button>
            {walletError && !wallet && <p className="error" role="alert">{walletError}</p>}
            {quote && <div className="workspace-quote">
              <dl className="properties">
                <dt>Table fee</dt><dd>{amount(quote.feeLamports)}</dd>
                <dt>App owner share</dt><dd>{amount(quote.ownerShareLamports)}</dd>
                <dt>IQ share</dt><dd>{amount(quote.feeLamports - quote.ownerShareLamports)}</dd>
                <dt>App owner wallet</dt><dd className="digest">{quote.owner}</dd>
              </dl>
              <p className="muted">Account rent and network fees are separate. Review the transaction in your wallet before approving.</p>
              {wallet ? <button type="button" className="default-button" onClick={create} disabled={busy || creation?.pending}>
                Create and pay
              </button> : <button type="button" onClick={connect} disabled={connecting || busy}>
                {connecting ? "Connecting…" : "Connect wallet"}
              </button>}
            </div>}
          </form>
        </div>
        {creation && workspace?.seed !== creation.seed && <div className="workspace-record">
          <h2>{creation.pending ? "Workspace status unknown" : "Workspace transaction confirmed"}</h2>
          <p>Workspace ID <code>{creation.seed}</code></p>
          {creation.signature && <p>Transaction <code>{creation.signature}</code></p>}
          <div className="workspace-actions">
            <button type="button" disabled={busy}
              onClick={() => run("Checking workspace…", (signal) => showWorkspace(creation.seed, signal))}>
              Check workspace
            </button>
            {creation.pending ? <button type="button" disabled={busy} onClick={() => setCreation(null)}>
              Dismiss pending attempt
            </button> : <button type="button" disabled={busy}
              onClick={() => copy(workspaceUrl(creation.seed).href, "workspace")}>
              {copied === "workspace" ? "Copied" : "Copy workspace link"}
            </button>}
          </div>
        </div>}
        {workspace && <div className="workspace-record">
          <div className="workspace-record-head">
            <h2>{workspace.name}</h2>
            <div className="workspace-actions">
              <button type="button" disabled={busy} onClick={() => copy(workspaceUrl(workspace.seed).href, "workspace")}>
                {copied === "workspace" ? "Copied" : "Copy workspace link"}
              </button>
              <button type="button" disabled={busy}
                onClick={() => run("Refreshing workspace…", (signal) => showWorkspace(workspace.seed, signal))}>Refresh</button>
            </div>
          </div>
          <dl className="properties workspace-properties">
            <dt>Workspace ID</dt><dd className="digest">{workspace.seed}</dd>
            <dt>Editors</dt><dd className="digest">{workspace.writers.map((writer) => <div key={writer}>{writer}</div>)}</dd>
          </dl>
          {canWrite ? <button type="button" className="default-button" disabled={busy || !archive || alreadyAdded}
            onClick={add}>{alreadyAdded ? "Selected archive is linked" : "Add selected archive"}</button>
            : <p className="muted">{wallet ? "This wallet can view the workspace." : "Connect an editor wallet to add archives."}</p>}
          {!wallet && <button type="button" disabled={busy || connecting} onClick={connect}>Connect editor wallet</button>}
          {canWrite && !archive && <p className="muted">Open an archive first, then return to this workspace.</p>}
          <table className="content-table workspace-archives">
            <thead><tr><th scope="col">Archive inscription</th>
              <th scope="col"><span className="visually-hidden">Action</span></th></tr></thead>
            <tbody>{workspace.archives.length ? workspace.archives.map(({ signature }) => (
              <tr key={signature}>
                <th scope="row" className="digest">{signature}</th>
                <td><button type="button" disabled={busy} onClick={() => openArchive(signature)}>Open archive</button></td>
              </tr>
            )) : <tr><td colSpan={2}>No archives linked yet.</td></tr>}</tbody>
          </table>
          {workspace.nextCursor && <button type="button" disabled={busy} onClick={loadMore}>Load more</button>}
        </div>}
      </>}
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  </section>;
}
