import type { FormEvent } from "react";
import type { ChainArchive } from "./chain-archive.ts";
import type { ConnectedWallet } from "./publisher.ts";
import type { Copy, OpenArchive } from "./ui-types.ts";
import type { PendingWorkspace, Workspace, WorkspaceQuote } from "./workspaces.ts";
import { isRecord } from "./validation.ts";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  WORKSPACE_OWNER, WORKSPACE_ROOT, addWorkspaceArchive, createWorkspace,
  loadWorkspace, loadWorkspaceRows, quoteWorkspace, validWorkspaceSeed,
} from "./workspaces.ts";
import { RPC_URL, validSignature, WALLET_WRITES_ENABLED } from "./gateway.ts";
import { shareUrl } from "./navigation.ts";
import PendingStatus from "./pending-status.tsx";
import "./workspace-panel.css";

interface WorkspaceProps {
  wallet: ConnectedWallet | null;
  connect(): Promise<void>;
  connecting: boolean;
  archive: ChainArchive | null;
  openArchive: OpenArchive;
  copy: Copy;
  copied: string;
  walletError: string;
  onWriteBusy(writing: boolean): void;
  routeSeed: string | null;
  onWorkspaceOpen(seed: string): void;
  connectionRevision: number;
}

const CREATION_KEY = `forever-seed:workspace-creation:${WORKSPACE_ROOT}:${WORKSPACE_OWNER}`;

function seedFrom(value: string) {
  const input = value.trim();
  if (validWorkspaceSeed(input.toLowerCase())) return input.toLowerCase();
  try {
    const url = new URL(input);
    if (url.protocol === "https:" || url.protocol === "http:") {
      const seeds = url.searchParams.getAll("workspace");
      const seed = seeds[0]?.toLowerCase();
      if (seeds.length === 1 && validWorkspaceSeed(seed)) return seed;
    }
  } catch { /* The input can be a bare workspace ID. */ }
  throw new Error("Enter a workspace ID or share link.");
}

function readCreation(): PendingWorkspace | null {
  try {
    const receipt: unknown = JSON.parse(sessionStorage.getItem(CREATION_KEY) ?? "null");
    if (!isRecord(receipt) || !validWorkspaceSeed(receipt.seed) || typeof receipt.address !== "string") return null;
    const { seed, address } = receipt;
    if (receipt.pending === true) return { seed, address, pending: true };
    if (validSignature(receipt.signature)) return { seed, address, signature: receipt.signature };
    return null;
  } catch { return null; }
}

function saveCreation(receipt: PendingWorkspace | null) {
  try {
    if (receipt) sessionStorage.setItem(CREATION_KEY, JSON.stringify(receipt));
    else sessionStorage.removeItem(CREATION_KEY);
  } catch { /* The tab can still display the receipt with storage disabled. */ }
}

function amount(lamports: number) {
  const sol = (lamports / 1_000_000_000).toLocaleString("en-US", { maximumFractionDigits: 9 });
  return `${sol} SOL`;
}

export default function WorkspacePanel({
  wallet, connect, connecting, archive, openArchive, copy, copied, walletError, onWriteBusy, routeSeed, onWorkspaceOpen,
  connectionRevision,
}: WorkspaceProps) {
  const active = useRef<{ control: AbortController; writing: boolean }>(null);
  const loadedSeed = useRef<string>(null);
  const loadedRevision = useRef(connectionRevision);
  const [operation, setOperation] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [lookup, setLookup] = useState("");
  const [name, setName] = useState("");
  const [editor, setEditor] = useState("");
  const [quote, setQuote] = useState<WorkspaceQuote | null>(null);
  const [workspace, setWorkspace] = useState<Workspace | null>(null);
  const [creation, setCreation] = useState(readCreation);
  const configured = Boolean(RPC_URL && WORKSPACE_ROOT && WORKSPACE_OWNER);
  const busy = Boolean(operation);
  const payer = wallet?.address;
  const canWrite = Boolean(WALLET_WRITES_ENABLED && payer && workspace?.writers.includes(payer));
  const alreadyAdded = workspace?.archives.some(({ signature }) => signature === archive?.signature);

  const run = useCallback(async (label: string, task: (signal: AbortSignal) => Promise<void>, writing = false) => {
    if (active.current) return;
    const control = new AbortController();
    const request = { control, writing };
    active.current = request;
    setOperation(label);
    setError("");
    setNotice("");
    if (writing) onWriteBusy(true);
    try {
      await task(control.signal);
    } catch (failure) {
      if (!control.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (active.current === request) {
        active.current = null;
        setOperation("");
        if (writing) onWriteBusy(false);
      }
    }
  }, [onWriteBusy]);

  const showWorkspace = useCallback(async (seed: string, signal: AbortSignal) => {
    const opened = await loadWorkspace(seed, signal);
    signal.throwIfAborted();
    loadedSeed.current = opened.seed;
    setWorkspace(opened);
    setLookup(opened.seed);
    setCreation((current) => current?.seed === opened.seed ? null : current);
    onWorkspaceOpen(opened.seed);
  }, [onWorkspaceOpen]);

  useEffect(() => {
    const rpcChanged = loadedRevision.current !== connectionRevision;
    loadedRevision.current = connectionRevision;
    if (rpcChanged) setQuote(null);
    if (!configured || active.current?.writing || (!rpcChanged && routeSeed && routeSeed === loadedSeed.current)) return;
    active.current?.control.abort();
    active.current = null;
    if (!routeSeed) {
      loadedSeed.current = null;
      setWorkspace(null);
      setLookup("");
      setOperation("");
      setNotice("");
      setError("");
      return;
    }
    setLookup(routeSeed);
    void run("Opening workspace…", (signal) => showWorkspace(seedFrom(routeSeed), signal));
  }, [configured, connectionRevision, routeSeed, run, showWorkspace]);

  useEffect(() => () => {
    const request = active.current;
    request?.control.abort();
    active.current = null;
    if (request?.writing) onWriteBusy(false);
  }, [onWriteBusy]);

  useEffect(() => { saveCreation(creation); }, [creation]);

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run("Opening workspace…", (signal) => showWorkspace(seedFrom(lookup), signal));
  }

  function reviewFee(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setQuote(null);
    void run("Checking the table fee…", async (signal) => {
      const terms = await quoteWorkspace({ name, editor }, signal);
      signal.throwIfAborted();
      setQuote(terms);
    });
  }

  function create() {
    if (!WALLET_WRITES_ENABLED || !wallet || !quote || creation?.pending) return;
    void run("Waiting for workspace confirmation…", async (signal) => {
      setQuote(null);
      const result = await createWorkspace({ name, editor, quote, onSubmission(receipt) {
        saveCreation(receipt);
        setCreation(receipt);
        setLookup(receipt.seed);
      } }, wallet, signal);
      signal.throwIfAborted();
      setName("");
      setEditor("");
      saveCreation(result);
      setCreation(result);
      setLookup(result.seed);
      setWorkspace(null);
      onWorkspaceOpen(result.seed);
      await showWorkspace(result.seed, signal);
      setNotice("Workspace created.");
    }, true);
  }

  function add() {
    if (!canWrite || !workspace || !wallet || !archive || alreadyAdded) return;
    void run("Waiting for archive link confirmation…", async (signal) => {
      const added = await addWorkspaceArchive(workspace.seed, archive.signature, wallet, signal);
      signal.throwIfAborted();
      setWorkspace((current) => current && ({
        ...current,
        archives: [{ signature: archive.signature }, ...current.archives.filter((entry) => entry.signature !== archive.signature)],
      }));
      setNotice(added ? "Archive linked." : "This archive is already linked.");
    }, true);
  }

  function loadMore() {
    if (!workspace?.nextCursor) return;
    void run("Loading older links…", async (signal) => {
      const result = await loadWorkspaceRows(workspace.seed, workspace.nextCursor, signal);
      signal.throwIfAborted();
      setWorkspace((current) => {
        if (!current) return current;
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
    <div className="workspace-titlebar">
      <h1 id="workspace-heading">Shared archive workspaces</h1>
      {workspace && <span>Solana table · {canWrite ? "Editor" : "Read-only"}</span>}
    </div>
    {operation ? <PendingStatus>{operation}</PendingStatus> : notice && <p className="workspace-status" role="status">{notice}</p>}
    {(error || (walletError && !wallet)) && <p className="workspace-status workspace-error" role="alert">{error || walletError}</p>}
    <div className="workspace-body" aria-busy={busy}>
      {!configured ? <p className="workspace-status">Workspaces require a Solana RPC, IQ database root, and owner.</p> : <>
        <form className="workspace-open" onSubmit={open}>
          <label htmlFor="workspace-lookup">Share link or workspace ID</label>
          <div className="workspace-open-controls">
            <input id="workspace-lookup" value={lookup} disabled={busy} autoComplete="off"
              onChange={(event) => setLookup(event.target.value)} spellCheck={false} required />
            <button type="submit" className="default-button" disabled={busy || !lookup.trim()}>Open workspace</button>
          </div>
        </form>
        {creation && workspace?.seed !== creation.seed && <div className="workspace-confirmation">
          <h2>{creation.pending ? "Workspace confirmation pending" : "Workspace transaction confirmed"}</h2>
          <p>Workspace ID <code>{creation.seed}</code></p>
          {creation.address && <p>Table account <code>{creation.address}</code></p>}
          {creation.signature && <p>Transaction <code>{creation.signature}</code></p>}
          {creation.pending && <p>Check this workspace before paying to create another. You can save its link and check again later.</p>}
          <div className="workspace-actions">
            <button type="button" disabled={busy}
              onClick={() => run("Checking workspace…", (signal) => showWorkspace(creation.seed, signal))}>
              Check workspace
            </button>
            <button type="button" disabled={busy} onClick={() => copy(String(shareUrl("workspace", creation.seed)), "workspace")}>
              {copied === "workspace" ? "Copied" : "Copy workspace link"}
            </button>
            {creation.pending && <button type="button" disabled={busy} onClick={() => setCreation(null)}>
              Dismiss pending attempt
            </button>}
          </div>
        </div>}
        <section className="workspace-list" aria-labelledby="workspace-list-heading">
          <div className="workspace-list-head">
            <h2 id="workspace-list-heading">{workspace?.name ?? "Workspace archives"}</h2>
            {workspace && <div className="workspace-actions">
              {canWrite && <button type="button" className="default-button" disabled={busy || !archive || alreadyAdded}
                onClick={add}>{alreadyAdded ? "Selected archive is linked" : "Add selected archive"}</button>}
              <button type="button" disabled={busy} onClick={() => copy(String(shareUrl("workspace", workspace.seed)), "workspace")}>
                {copied === "workspace" ? "Copied" : "Copy workspace link"}
              </button>
              <button type="button" disabled={busy}
                onClick={() => run("Refreshing workspace…", (signal) => showWorkspace(workspace.seed, signal))}>Refresh</button>
            </div>}
          </div>
          {canWrite && archive && <p className="workspace-selected">Selected archive <strong>{archive.name}</strong></p>}
          <div className="workspace-list-scroll">
            <table className="workspace-archives">
              <thead><tr><th scope="col">Archive inscription</th>
                <th scope="col"><span className="visually-hidden">Action</span></th></tr></thead>
              <tbody>{workspace?.archives.length ? workspace.archives.map(({ signature }) => (
                <tr key={signature}>
                  <th scope="row" className="digest">{signature}</th>
                  <td><button type="button" disabled={busy} onClick={() => openArchive(signature)}>Open archive</button></td>
                </tr>
              )) : !operation && <tr><td colSpan={2}>{workspace?.nextCursor ? "No archive links in this part of the history."
                : workspace ? "No archives linked yet." : "Open a workspace to see its archives."}</td></tr>}</tbody>
            </table>
          </div>
          {workspace?.nextCursor && <div className="workspace-list-foot">
            <button type="button" disabled={busy} onClick={loadMore}>Load more</button>
          </div>}
        </section>
        <div className="workspace-inspector">
          {workspace && <fieldset className="workspace-properties-box">
            <legend>Workspace properties</legend>
            <dl className="workspace-properties">
              <dt>Workspace ID</dt><dd className="digest">{workspace.seed}</dd>
              <dt>Table account</dt><dd className="digest">{workspace.address}</dd>
              <dt>Editors</dt><dd className="digest">{workspace.writers.map((writer) => <div key={writer}>{writer}</div>)}</dd>
            </dl>
            <p>Anyone with the share link can browse these archives.</p>
            {copied === "failure" && <input aria-label="Workspace share link" readOnly value={String(shareUrl("workspace", workspace.seed))}
              onFocus={(event) => event.target.select()} />}
            {WALLET_WRITES_ENABLED && !wallet && <button type="button" disabled={busy || connecting} onClick={connect}>Connect editor wallet</button>}
            {canWrite && !archive && <p>Open an archive first, then return to this workspace to add it.</p>}
            {wallet && !canWrite && <p>This wallet can browse the workspace. Linked archives can be edited by the wallets above.</p>}
          </fieldset>}
          <form onSubmit={reviewFee}>
            <fieldset className="workspace-create" disabled={!WALLET_WRITES_ENABLED}>
              <legend>Create workspace</legend>
              {!WALLET_WRITES_ENABLED && <p>Creating or editing a workspace requires a pinned Solana network genesis hash.</p>}
              <label htmlFor="workspace-name">Workspace name</label>
              <input id="workspace-name" value={name} disabled={busy} required maxLength={64}
                onChange={(event) => { setName(event.target.value); setQuote(null); }} />
              <label htmlFor="workspace-editor">Collaborator wallet (optional)</label>
              <input id="workspace-editor" value={editor} disabled={busy} autoComplete="off" spellCheck={false}
                onChange={(event) => { setEditor(event.target.value); setQuote(null); }} />
              <button type="submit" disabled={busy || creation?.pending || !name.trim()}>Review workspace fee</button>
              {quote && <div className="workspace-quote">
                <dl className="workspace-properties">
                  <dt>Table fee</dt><dd><strong>{amount(quote.feeLamports)}</strong></dd>
                  <dt>App owner share</dt><dd>{amount(quote.ownerShareLamports)}</dd>
                  <dt>IQ share</dt><dd>{amount(quote.feeLamports - quote.ownerShareLamports)}</dd>
                  <dt>App owner wallet</dt><dd className="digest">{quote.owner}</dd>
                </dl>
                <p>Account rent and network fees also appear in your wallet approval.</p>
                {wallet ? <button type="button" className="default-button" onClick={create} disabled={busy || creation?.pending}>
                  Create and pay
                </button> : <button type="button" onClick={connect} disabled={connecting || busy}>
                  {connecting ? "Connecting…" : "Connect wallet"}
                </button>}
              </div>}
            </fieldset>
          </form>
        </div>
      </>}
    </div>
  </section>;
}
