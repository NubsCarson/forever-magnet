import type { Idl } from "@coral-xyz/anchor";
import type { ConfirmedSignatureInfo, Connection, PublicKey } from "@solana/web3.js";
import { isRecord } from "./validation.ts";
import { openCodeInReader } from "./chain-archive.ts";
import { appEnvironment, installBuffer } from "./gateway.ts";
import { connectIqRpc } from "./publisher.ts";

interface WorkspaceAccounts { program: PublicKey; idl: Idl; root: PublicKey; owner: PublicKey; table: PublicKey }
export interface WorkspaceCursor { signature: string; slot: number; archival: boolean }
export type Workspace = Awaited<ReturnType<typeof loadWorkspace>>;

export const WORKSPACE_ROOT = (appEnvironment.VITE_FM_WORKSPACE_ROOT || "").trim();
export const WORKSPACE_OWNER = (appEnvironment.VITE_FM_WORKSPACE_OWNER || "").trim();
const COLUMN = "signature";
const PAGE_SIZE = 50;
const READ_CONCURRENCY = 4;
const OVERLAP_PAGES = 3;

export function validWorkspaceSeed(seed: unknown): seed is string {
  return typeof seed === "string" && /^[a-f0-9]{32}$/.test(seed);
}

async function workspaceAccounts(seed: string): Promise<WorkspaceAccounts> {
  if (!WORKSPACE_ROOT || !WORKSPACE_OWNER) {
    throw new Error("Configure the app’s IQ database root and owner to use workspaces.");
  }
  installBuffer();
  const [{ PROGRAM_ID, IQ_IDL, getDbRootPda, getTablePda }, { toSeedBytes }, { PublicKey }] =
    await Promise.all([
      import("@iqlabs-official/solana-sdk/contract"),
      import("@iqlabs-official/solana-sdk/utils"),
      import("@solana/web3.js"),
    ]);
  const owner = new PublicKey(WORKSPACE_OWNER);
  if (owner.equals(PublicKey.default) || owner.toBase58() !== WORKSPACE_OWNER) {
    throw new Error("Configure a valid IQ database root owner.");
  }
  const root = getDbRootPda(toSeedBytes(WORKSPACE_ROOT));
  return {
    program: PROGRAM_ID, idl: IQ_IDL, root, owner,
    table: getTablePda(root, toSeedBytes(seed)),
  };
}

async function confirmedRoot(connection: Connection, accounts: WorkspaceAccounts, signal: AbortSignal) {
  const [{ BorshAccountsCoder }, info] = await Promise.all([
    import("@coral-xyz/anchor"), connection.getAccountInfo(accounts.root, "confirmed"),
  ]);
  signal.throwIfAborted();
  if (!info?.owner.equals(accounts.program)) throw new Error("The app’s IQ database root is missing.");
  const root: unknown = new BorshAccountsCoder(accounts.idl).decode("DbRoot", info.data);
  const { PublicKey } = await import("@solana/web3.js");
  if (!isRecord(root) || !(root.creator instanceof PublicKey) || !accounts.owner.equals(root.creator)) {
    throw new Error("The app’s IQ database root no longer belongs to the configured owner.");
  }
}

async function workspaceTable(connection: Connection, accounts: WorkspaceAccounts, signal: AbortSignal) {
  const [{ decodeTableMeta }, info] = await Promise.all([
    import("@iqlabs-official/solana-sdk/reader"), connection.getAccountInfo(accounts.table, "confirmed"),
  ]);
  signal.throwIfAborted();
  if (!info?.owner.equals(accounts.program)) throw new Error("This workspace could not be found.");
  const meta = decodeTableMeta(info.data);
  if (meta.columns.length !== 1 || meta.columns[0] !== COLUMN || meta.idCol !== COLUMN
      || !meta.writers.length || meta.gate.mint.toBase58() !== "11111111111111111111111111111111") {
    throw new Error("This IQ table is not a shared archive workspace.");
  }
  return { name: meta.name, writers: meta.writers.map((writer) => writer.toBase58()), lastTimestamp: meta.lastTimestamp };
}

export async function readWorkspaceRows(connection: Connection, root: PublicKey, table: PublicKey, cursor: unknown,
  signal: AbortSignal, lastTimestamp?: number) {
  const reader = await openCodeInReader(connection, signal, true);
  let anchor: { signature: string; archival: boolean; slot?: number } | undefined;
  if (reader.isSignature(cursor)) anchor = { signature: cursor, archival: false };
  else if (cursor != null) {
    if (!isRecord(cursor) || !reader.isSignature(cursor.signature) || typeof cursor.archival !== "boolean"
      || typeof cursor.slot !== "number" || !Number.isSafeInteger(cursor.slot) || cursor.slot < 0) {
      throw new Error("Invalid workspace page cursor.");
    }
    anchor = { signature: cursor.signature, slot: cursor.slot, archival: cursor.archival };
  }

  const archives = new Set<string>();
  const scanned = new Set(anchor ? [anchor.signature] : []);
  const output = (next: WorkspaceCursor | null) => ({ archives: Array.from(archives, (signature) => ({ signature })), nextCursor: next });

  async function scan(page: ConfirmedSignatureInfo[]) {
    const signatures = [];
    for (const { signature, err } of page) {
      if (!scanned.has(signature) && err === null) signatures.push(signature);
      scanned.add(signature);
    }
    for (let offset = 0; offset < signatures.length; offset += READ_CONCURRENCY) {
      signal.throwIfAborted();
      const batch = signatures.slice(offset, offset + READ_CONCURRENCY);
      // Process in scan order so records older than table creation cannot block the listing.
      const results = await Promise.allSettled(batch.map((signature) => reader.readWorkspaceRows(signature, root, table)));
      for (const result of results) {
        signal.throwIfAborted();
        if (result.status === "rejected") throw result.reason;
        for (const signature of result.value.rows) archives.add(signature);
        if (result.value.created) return true;
      }
    }
    return false;
  }

  function cursorFor(page: ConfirmedSignatureInfo[], archival: boolean): WorkspaceCursor {
    const last = page.at(-1);
    if (!last) throw new Error("The workspace page has no cursor.");
    const { signature, slot } = last;
    return { signature, slot, archival };
  }

  let live: ConfirmedSignatureInfo[] = [];
  let liveFailure;
  if (!anchor?.archival) {
    try {
      live = await reader.signaturePage(connection, table, PAGE_SIZE, anchor?.signature);
      if (live[0] && anchor?.slot !== undefined && live[0].slot > anchor.slot) throw new Error("Solana RPC returned a page newer than the workspace cursor.");
    } catch (failure) {
      signal.throwIfAborted();
      live = [];
      liveFailure = failure;
    }
    if (await scan(live)) return output(null);
    if (live.length === PAGE_SIZE) return output(cursorFor(live, false));
  }

  const history = await reader.historyConnection();
  if (!history) {
    if (liveFailure) throw new Error("Could not read the workspace signature index from Solana. Try refreshing.", { cause: liveFailure });
    throw new Error("This Solana RPC is missing the workspace's older history. Use an RPC with a complete signature index.");
  }

  const archiveConnection = history;
  async function archivePage(limit: number, before?: string) {
    try { return await reader.signaturePage(archiveConnection, table, limit, before); }
    catch (failure) {
      signal.throwIfAborted();
      throw new Error("The archive RPC could not read the workspace signature index. Use an archive RPC with address history.",
        { cause: failure });
    }
  }

  const boundary = live.length ? cursorFor(live, false) : anchor;
  if (boundary && !boundary.archival) {
    let before;
    let overlaps = false;
    for (let count = 0; count < OVERLAP_PAGES; count++) {
      const page = await archivePage(PAGE_SIZE, before);
      overlaps = page.some(({ signature, slot }) => signature === boundary.signature &&
        (boundary.slot === undefined || slot === boundary.slot));
      const last = page.at(-1);
      if (overlaps || !last || page.length < PAGE_SIZE || (boundary.slot !== undefined && last.slot < boundary.slot)) break;
      before = last.signature;
    }
    if (!overlaps) throw new Error("The archive RPC does not overlap the live workspace history. The listing would have a gap.");
  } else if (!boundary) {
    const slot = await history.getSlot("finalized");
    const time = await history.getBlockTime(slot);
    signal.throwIfAborted();
    if (lastTimestamp === undefined || !Number.isSafeInteger(lastTimestamp) || lastTimestamp <= 0 || time === null || !Number.isSafeInteger(time) || time <= lastTimestamp) {
      throw new Error("The archive RPC does not reach the workspace's latest recorded update.");
    }
  }

  const remaining = PAGE_SIZE - live.length;
  const older = await archivePage(remaining, boundary?.signature);
  if (older[0] && boundary?.slot !== undefined && older[0].slot > boundary.slot) throw new Error("The archive RPC returned a page newer than the workspace cursor.");
  if (await scan(older)) return output(null);
  if (older.length < remaining) {
    throw new Error("The archive RPC is missing older workspace history. Use an RPC with a complete signature index.");
  }
  return output(cursorFor(older, true));
}

export async function loadWorkspace(seed: unknown, signal: AbortSignal) {
  if (!validWorkspaceSeed(seed)) throw new Error("Enter a valid workspace ID.");
  const [connection, accounts] = await Promise.all([connectIqRpc(signal), workspaceAccounts(seed)]);
  const address = accounts.table.toBase58();
  const [, meta] = await Promise.all([
    confirmedRoot(connection, accounts, signal),
    workspaceTable(connection, accounts, signal),
  ]);
  return { seed, address, ...meta,
    ...await readWorkspaceRows(connection, accounts.root, accounts.table, null, signal, meta.lastTimestamp) };
}

export async function loadWorkspaceRows(seed: unknown, cursor: unknown, signal: AbortSignal) {
  if (!validWorkspaceSeed(seed)) throw new Error("Enter a valid workspace ID.");
  const [connection, accounts] = await Promise.all([connectIqRpc(signal), workspaceAccounts(seed)]);
  return readWorkspaceRows(connection, accounts.root, accounts.table, cursor, signal);
}
