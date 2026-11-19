import { Buffer } from "buffer";
import { loadChainArchive } from "./chain-archive.js";
import { API, validSignature } from "./gateway.js";
import { connectIqRpc, connectSdk } from "./publisher.js";

export const WORKSPACE_ROOT = (import.meta.env?.VITE_FM_WORKSPACE_ROOT || "").trim();
export const WORKSPACE_OWNER = (import.meta.env?.VITE_FM_WORKSPACE_OWNER || "").trim();
const COLUMN = "signature";
const PAGE_SIZE = 50;

export function validWorkspaceSeed(seed) {
  return typeof seed === "string" && /^[a-f0-9]{32}$/.test(seed);
}

async function workspaceAccounts(seed) {
  if (!WORKSPACE_ROOT || !WORKSPACE_OWNER) {
    throw new Error("Configure the app’s IQ database root and owner to use workspaces.");
  }
  if (seed !== undefined && !validWorkspaceSeed(seed)) throw new Error("Enter a valid workspace ID.");
  globalThis.Buffer ??= Buffer;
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
    table: seed === undefined ? null : getTablePda(root, toSeedBytes(seed)),
  };
}

async function confirmedRoot(connection, accounts, signal) {
  const [{ BorshAccountsCoder }, info] = await Promise.all([
    import("@coral-xyz/anchor"), connection.getAccountInfo(accounts.root, "confirmed"),
  ]);
  signal.throwIfAborted();
  if (!info?.owner.equals(accounts.program)) throw new Error("The app’s IQ database root is missing.");
  const root = new BorshAccountsCoder(accounts.idl).decode("DbRoot", info.data);
  if (!accounts.owner.equals(root.creator)) {
    throw new Error("The app’s IQ database root no longer belongs to the configured owner.");
  }
  return root;
}

async function currentQuote(connection, accounts, signal) {
  const root = await confirmedRoot(connection, accounts, signal);
  // This SDK does not expose the deployed program's default table fee.
  if (root.table_creation_fee_is_set !== true) {
    throw new Error("Workspace creation requires an explicit table fee on the app’s IQ database root.");
  }
  const fee = BigInt(root.table_creation_fee_override.toString());
  if (fee < 0n || fee > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("The app’s IQ table fee cannot be quoted safely.");
  }
  return {
    feeLamports: Number(fee),
    owner: accounts.owner.toBase58(),
    ownerShareLamports: Number(fee * 69n / 100n),
  };
}

async function workspaceDraft({ name, editor }) {
  const title = name.trim();
  if (!title || new TextEncoder().encode(title).length > 64 || /[\x00-\x1f\x7f]/.test(title)) {
    throw new Error("Enter a workspace name between 1 and 64 UTF-8 bytes.");
  }
  const address = editor?.trim();
  if (!address) return { title, invited: null };
  if (address.length < 32 || address.length > 44) throw new Error("Enter a valid collaborator wallet address.");
  const { PublicKey } = await import("@solana/web3.js");
  let invited;
  try { invited = new PublicKey(address); }
  catch { throw new Error("Enter a valid collaborator wallet address."); }
  if (invited.equals(PublicKey.default) || invited.toBase58() !== address) {
    throw new Error("Enter a valid collaborator wallet address.");
  }
  return { title, invited };
}

export async function quoteWorkspace(draft, signal) {
  await workspaceDraft(draft);
  const [connection, accounts] = await Promise.all([connectIqRpc(signal), workspaceAccounts()]);
  return currentQuote(connection, accounts, signal);
}

async function workspaceTable(connection, accounts, signal) {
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
  return { name: meta.name, writers: meta.writers.map((writer) => writer.toBase58()) };
}

async function archiveRows(address, cursor, signal) {
  if (cursor && !validSignature(cursor)) throw new Error("Invalid workspace page cursor.");
  const parameters = new URLSearchParams({ limit: String(PAGE_SIZE), fresh: "true" });
  if (cursor) parameters.set("before", cursor);
  const response = await fetch(`${API}/table/${address}/rows?${parameters}`, {
    cache: "no-store", redirect: "error", signal,
  });
  if (!response.ok) throw new Error("IQ Gateway could not read this workspace. Try refreshing.");
  const page = await response.json();
  if (page?.tablePda !== address || !Array.isArray(page.rows) || page.rows.length > PAGE_SIZE
      || (page.nextCursor !== null && (!validSignature(page.nextCursor) || page.nextCursor === cursor))) {
    throw new Error("IQ Gateway returned an invalid workspace page.");
  }
  // The gateway marks decoded row payloads with __txSignature. Skip raw
  // transaction records so their signatures cannot be mistaken for archives.
  const ids = new Set(page.rows.filter((row) => validSignature(row?.__txSignature)
    && validSignature(row.signature)).map((row) => row.signature));
  return { archives: Array.from(ids, (signature) => ({ signature })), nextCursor: page.nextCursor };
}

export async function loadWorkspace(seed, signal) {
  if (!validWorkspaceSeed(seed)) throw new Error("Enter a valid workspace ID.");
  const [connection, accounts] = await Promise.all([connectIqRpc(signal), workspaceAccounts(seed)]);
  const address = accounts.table.toBase58();
  const [, meta] = await Promise.all([
    confirmedRoot(connection, accounts, signal),
    workspaceTable(connection, accounts, signal),
  ]);
  return { seed, address, ...meta, ...await archiveRows(address, null, signal) };
}

export async function loadWorkspaceRows(seed, cursor, signal) {
  if (!validWorkspaceSeed(seed)) throw new Error("Enter a valid workspace ID.");
  const accounts = await workspaceAccounts(seed);
  return archiveRows(accounts.table.toBase58(), cursor, signal);
}

export async function createWorkspace({ name, editor, quote, onSubmission }, wallet, signal) {
  const { title, invited } = await workspaceDraft({ name, editor });
  const seed = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
  const [{ connection, signer }, accounts, { createTable }] = await Promise.all([
    connectSdk(wallet, signal),
    workspaceAccounts(seed),
    import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const writers = [signer.publicKey];
  if (invited && !invited.equals(signer.publicKey)) writers.push(invited);
  if (!quote || quote.owner !== accounts.owner.toBase58() || !Number.isSafeInteger(quote.feeLamports)) {
    throw new Error("Get a current table fee quote before creating the workspace.");
  }
  const method = accounts.idl.instructions.find(({ name }) => name === "create_table");
  const ownerIndex = method?.accounts.findIndex(({ name }) => name === "db_root_creator") ?? -1;
  if (ownerIndex < 0) throw new Error("The installed IQ SDK cannot verify the table fee recipient.");
  const discriminator = Buffer.from(method.discriminator);
  const address = accounts.table.toBase58();
  async function verifyFee() {
    const latest = await currentQuote(connection, accounts, signal);
    if (latest.feeLamports !== quote.feeLamports) {
      throw new Error("The IQ table fee changed. Refresh the quote before creating the workspace.");
    }
  }
  let mayBeSubmitted = false;
  const checkedSigner = {
    publicKey: signer.publicKey,
    async signTransaction(transaction) {
      const instruction = transaction.instructions.find((instruction) =>
        instruction.programId.equals(accounts.program) && instruction.data.subarray(0, 8).equals(discriminator));
      if (!instruction?.keys[ownerIndex]?.pubkey.equals(accounts.owner)) {
        throw new Error("The workspace payment recipient changed. Nothing was signed.");
      }
      await verifyFee();
      const signed = await signer.signTransaction(transaction);
      await verifyFee();
      if (!mayBeSubmitted) onSubmission({ seed, address, pending: true });
      mayBeSubmitted = true;
      return signed;
    },
  };
  try {
    const signature = await createTable(connection, checkedSigner, WORKSPACE_ROOT, seed, title,
      [COLUMN], COLUMN, [], undefined, writers);
    return { seed, address, signature };
  } catch (failure) {
    if (!mayBeSubmitted) throw failure;
    throw new Error("Workspace creation could not be confirmed. Check its link before trying again.", { cause: failure });
  }
}

export async function addWorkspaceArchive(seed, archiveSignature, wallet, signal) {
  if (!validWorkspaceSeed(seed)) throw new Error("Enter a valid workspace ID.");
  const [{ connection, signer }, accounts, { writeRow }] = await Promise.all([
    connectSdk(wallet, signal), workspaceAccounts(seed), import("@iqlabs-official/solana-sdk/writer"),
  ]);
  const [, meta] = await Promise.all([
    confirmedRoot(connection, accounts, signal), workspaceTable(connection, accounts, signal),
  ]);
  if (!meta.writers.includes(signer.publicKey.toBase58())) {
    throw new Error("This wallet is not an editor of the workspace.");
  }
  await loadChainArchive(archiveSignature, signal);
  const address = accounts.table.toBase58();
  const linked = async () => (await archiveRows(address, null, signal)).archives
    .some(({ signature }) => signature === archiveSignature);
  if (await linked()) return false;
  let mayBeSubmitted = false;
  const checkedSigner = {
    ...signer,
    async signTransaction(transaction) {
      const signed = await signer.signTransaction(transaction);
      signal.throwIfAborted();
      mayBeSubmitted = true;
      return signed;
    },
  };
  try {
    await writeRow(connection, checkedSigner, WORKSPACE_ROOT, seed, JSON.stringify({ signature: archiveSignature }));
    return true;
  } catch (failure) {
    if (!mayBeSubmitted) throw failure;
    if (await linked().catch(() => false)) return true;
    throw new Error("The archive link could not be confirmed. Refresh the workspace before retrying.", { cause: failure });
  }
}
