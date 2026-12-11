import { BN, BorshAccountsCoder, utils } from "@coral-xyz/anchor";
import {
  CODE_ACCOUNT_SPACE,
  DEFAULT_WRITE_FEE_RECEIVER,
  USER_INVENTORY_SPACE,
} from "@iqlabs-official/solana-sdk/constants";
import {
  IQ_IDL,
  PROGRAM_ID,
  createInstructionBuilder,
  createSessionInstruction,
  getCodeAccountPda,
  getSessionPda,
  getUserInventoryPda,
  getUserPda,
  postChunkInstruction,
  reallocAccountInstruction,
  userInitializeInstruction,
  userInventoryCodeInInstruction,
} from "@iqlabs-official/solana-sdk/contract";
import {
  canSignV1,
  resolveSessionConfig,
  resolveTxProfile,
  runWithConcurrency,
} from "@iqlabs-official/solana-sdk/utils";
import type { SessionSpeedOption, SignerInput, WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type Connection,
  type TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
import { isRecord } from "./validation.ts";

// SIMD-0296 / SIMD-0385 Solana v1 transaction constants.
export const POST_CHUNK_COMPUTE_UNIT_LIMIT = 15_000;
export const DEFAULT_TXV1_COMPUTE_UNIT_LIMIT = 200_000;
const LOADED_ACCOUNTS_DATA_SIZE_LIMIT = 32 * 1024 * 1024;
const V1_VERSION_BYTE = 129;
const CONFIG_MASK = (1 << 2) | (1 << 3);
export const TPU_BLAST_BATCH_SIZE = 50;
export const DEFAULT_TPU_RELAY_GATEWAY = "https://gateway.solanainternet.com";

export interface TpuBlastResult {
  readonly ok: boolean;
  readonly acceptedIndices?: ReadonlySet<number>;
  readonly error?: string;
}

export interface BlastSummary {
  readonly tpuSent: number;
  readonly rpcSent: number;
}

export interface CodeInTxV1Options {
  readonly onProgress?: ((percent: number) => void) | undefined;
  readonly speed?: SessionSpeedOption | undefined;
  readonly tpuRelayUrl?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly computeUnitLimit?: number | undefined;
  readonly finalSigner?: WalletSigner | undefined;
  readonly extraFinalizeKeys?: readonly PublicKey[] | undefined;
  readonly extraFinalizeInstructions?: readonly TransactionInstruction[] | undefined;
}

function u32le(value: number) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value, 0);
  return buf;
}

export function resolveDefaultTpuRelayUrl(gateway: string, explicit?: string): string {
  if (explicit !== undefined) {
    const trimmed = explicit.trim();
    if (!trimmed || /^(?:off|none|false|0)$/i.test(trimmed)) return "";
    return trimmed.replace(/\/+$/, "");
  }
  const normalized = gateway.trim().replace(/\/+$/, "");
  if (normalized === DEFAULT_TPU_RELAY_GATEWAY) {
    return `${DEFAULT_TPU_RELAY_GATEWAY}/tpu/blast`;
  }
  return "";
}

/**
 * Serialize instructions into a signed Solana v1 transaction (SIMD-0296/0385)
 * with an explicit compute unit limit (15,000 CU for txv1 post_chunk writes).
 */
export function buildV1Transaction(
  signer: Keypair,
  instructions: readonly TransactionInstruction[],
  recentBlockhash: string,
  computeUnitLimit = DEFAULT_TXV1_COMPUTE_UNIT_LIMIT,
): { raw: Buffer; signature: string } {
  if (!Number.isInteger(computeUnitLimit) || computeUnitLimit < 1) {
    throw new Error("Compute unit limit must be a positive integer.");
  }
  const legacy = new Transaction();
  legacy.add(...instructions);
  legacy.recentBlockhash = recentBlockhash;
  legacy.feePayer = signer.publicKey;
  const msg = legacy.compileMessage();
  if (msg.header.numRequiredSignatures !== 1) {
    throw new Error("v1 send path supports a single keypair signer.");
  }
  if (msg.accountKeys.length > 64 || msg.instructions.length > 64) {
    throw new Error("v1 transactions allow at most 64 accounts and 64 instructions.");
  }
  const bs58 = utils.bytes.bs58;
  const headers: Buffer[] = [];
  const payloads: Buffer[] = [];
  for (const ix of msg.instructions) {
    const data = Buffer.from(bs58.decode(ix.data));
    const header = Buffer.alloc(4);
    header.writeUInt8(ix.programIdIndex, 0);
    header.writeUInt8(ix.accounts.length, 1);
    header.writeUInt16LE(data.length, 2);
    headers.push(header);
    payloads.push(Buffer.from(ix.accounts), data);
  }
  const message = Buffer.concat([
    Buffer.from([
      V1_VERSION_BYTE,
      msg.header.numRequiredSignatures,
      msg.header.numReadonlySignedAccounts,
      msg.header.numReadonlyUnsignedAccounts,
    ]),
    u32le(CONFIG_MASK),
    Buffer.from(bs58.decode(msg.recentBlockhash)),
    Buffer.from([msg.instructions.length, msg.accountKeys.length]),
    ...msg.accountKeys.map((key) => key.toBuffer()),
    u32le(computeUnitLimit),
    u32le(LOADED_ACCOUNTS_DATA_SIZE_LIMIT),
    ...headers,
    ...payloads,
  ]);
  const signature = ed25519.sign(message, signer.secretKey.slice(0, 32));
  return {
    raw: Buffer.concat([message, Buffer.from(signature)]),
    signature: bs58.encode(signature),
  };
}

/**
 * Extract the primary base58 signature from a serialized legacy or v1 transaction.
 */
export function extractRawTxSignature(raw: Uint8Array): string {
  const bytes = Buffer.from(raw);
  if (bytes.length < 65) throw new Error("Serialized transaction is too short.");
  if (bytes[0] === V1_VERSION_BYTE) {
    return utils.bytes.bs58.encode(bytes.subarray(bytes.length - 64));
  }
  return utils.bytes.bs58.encode(bytes.subarray(1, 65));
}

/**
 * POST a batch of signed base64 transactions to a gateway /tpu/blast endpoint.
 * Returns { ok: false } or partial acceptedIndices on any non-2xx, network error,
 * or partial rejection so callers automatically fall back to standard RPC.
 */
export async function postTpuBlast(
  tpuRelayUrl: string,
  rawTransactions: readonly Uint8Array[],
  signal?: AbortSignal,
): Promise<TpuBlastResult> {
  if (!tpuRelayUrl || rawTransactions.length === 0) {
    return { ok: false, error: "TPU relay URL or transaction list is empty." };
  }
  signal?.throwIfAborted();
  const payload = JSON.stringify({
    txs: rawTransactions.map((tx) => Buffer.from(tx).toString("base64")),
  });
  try {
    const timeout = AbortSignal.timeout(10_000);
    const response = await fetch(tpuRelayUrl, {
      method: "POST",
      credentials: "omit",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: payload,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      return { ok: false, error: `TPU relay returned HTTP ${response.status}` };
    }
    if (!text.trim()) {
      return { ok: true };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: true };
    }
    if (!isRecord(parsed)) {
      return { ok: true };
    }
    if (parsed.ok === false || parsed.error) {
      return { ok: false, error: typeof parsed.error === "string" ? parsed.error : "TPU relay rejected batch." };
    }
    if (parsed.mode === "mainnet-dry-run" || parsed.mode === "local-mock") {
      return { ok: false, error: `TPU relay is in ${parsed.mode} mode; falling back to RPC.` };
    }
    if (typeof parsed.txs_blasted === "number") {
      if (parsed.txs_blasted === 0) {
        return { ok: false, error: "TPU relay dispatched 0 transactions; falling back to RPC." };
      }
      if (typeof parsed.streams_ok === "number" && parsed.streams_ok === 0) {
        return { ok: false, error: "TPU relay delivered 0 QUIC streams; falling back to RPC." };
      }
      const deduped = typeof parsed.txs_deduped === "number" ? parsed.txs_deduped : 0;
      if (parsed.txs_blasted + deduped < rawTransactions.length) {
        return { ok: false, error: "TPU relay blasted fewer transactions than submitted." };
      }
    }
    const rejectedCount = typeof parsed.rejected === "number" ? parsed.rejected
      : typeof parsed.failed === "number" ? parsed.failed : 0;
    const acceptedCount = typeof parsed.accepted === "number" ? parsed.accepted : undefined;
    if (Array.isArray(parsed.results) && parsed.results.length === rawTransactions.length) {
      const acceptedIndices = new Set<number>();
      for (let i = 0; i < parsed.results.length; i++) {
        const entry: unknown = parsed.results[i];
        const entryOk = isRecord(entry)
          ? entry.ok !== false && entry.accepted !== false && entry.status !== "rejected" && entry.status !== "error" && !entry.error
          : Boolean(entry);
        if (entryOk) acceptedIndices.add(i);
      }
      if (acceptedIndices.size === rawTransactions.length) return { ok: true };
      return { ok: false, acceptedIndices, error: "TPU relay partially rejected batch." };
    }
    if (rejectedCount > 0 || (acceptedCount !== undefined && acceptedCount < rawTransactions.length)
        || (Array.isArray(parsed.errors) && parsed.errors.length > 0)) {
      return { ok: false, error: "TPU relay reported partial rejection." };
    }
    return { ok: true };
  } catch (error) {
    signal?.throwIfAborted();
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * Blast signed transactions via opt-in /tpu/blast in batches, automatically falling
 * back to connection.sendRawTransaction on any non-2xx, network error, or partial rejection.
 */
export async function blastOrRpcFallback(
  connection: Connection,
  tpuRelayUrl: string,
  items: readonly { raw: Buffer | Uint8Array }[],
  signal?: AbortSignal,
  options?: { skipPreflight?: boolean; maxConcurrency?: number; onRpcError?: (error: unknown) => void },
): Promise<BlastSummary> {
  const skipPreflight = options?.skipPreflight ?? true;
  const maxConcurrency = options?.maxConcurrency ?? 8;
  let tpuSent = 0;
  let rpcSent = 0;
  const rpcFallbackItems: { raw: Buffer | Uint8Array }[] = [];

  if (tpuRelayUrl && items.length > 0) {
    for (let start = 0; start < items.length; start += TPU_BLAST_BATCH_SIZE) {
      signal?.throwIfAborted();
      const slice = items.slice(start, start + TPU_BLAST_BATCH_SIZE);
      const result = await postTpuBlast(tpuRelayUrl, slice.map((item) => item.raw), signal);
      if (result.ok) {
        tpuSent += slice.length;
      } else if (result.acceptedIndices && result.acceptedIndices.size > 0) {
        tpuSent += result.acceptedIndices.size;
        for (let i = 0; i < slice.length; i++) {
          if (!result.acceptedIndices.has(i)) {
            rpcFallbackItems.push(slice[i]!);
          }
        }
      } else {
        rpcFallbackItems.push(...slice);
      }
    }
  } else {
    rpcFallbackItems.push(...items);
  }

  if (rpcFallbackItems.length > 0) {
    await runWithConcurrency(rpcFallbackItems, maxConcurrency, async (item) => {
      signal?.throwIfAborted();
      try {
        await connection.sendRawTransaction(item.raw, { skipPreflight });
        rpcSent++;
      } catch (error) {
        options?.onRpcError?.(error);
      }
    });
  }

  return { tpuSent, rpcSent };
}

/**
 * Wrap a Solana Connection so sendRawTransaction tries opt-in /tpu/blast first
 * and transparently falls back to standard RPC sendRawTransaction on any error.
 */
export function withTpuRelay(connection: Connection, tpuRelayUrl: string, signal?: AbortSignal): Connection {
  if (!tpuRelayUrl) return connection;
  return new Proxy(connection, {
    get(target, property) {
      if (property === "sendRawTransaction") {
        return async (raw: Buffer | Uint8Array | Array<number>, options?: Parameters<Connection["sendRawTransaction"]>[1]) => {
          const bytes = Buffer.from(raw);
          const blast = await postTpuBlast(tpuRelayUrl, [bytes], signal);
          if (blast.ok) {
            return extractRawTxSignature(bytes);
          }
          return target.sendRawTransaction(bytes, options);
        };
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

function splitUtf8Chunks(data: string, chunkSize: number): string[] {
  if (Buffer.byteLength(data, "utf8") <= chunkSize) return [data];
  const chunks: string[] = [];
  // Fast path for ASCII / base64 strings (all 1-byte UTF-8 chars).
  if (/^[\x00-\x7f]*$/.test(data)) {
    for (let offset = 0; offset < data.length; offset += chunkSize) {
      chunks.push(data.slice(offset, offset + chunkSize));
    }
    return chunks;
  }
  let chunk = "";
  let chunkBytes = 0;
  for (const char of data) {
    const charBytes = Buffer.byteLength(char, "utf8");
    if (chunkBytes + charBytes > chunkSize) {
      chunks.push(chunk);
      chunk = char;
      chunkBytes = charBytes;
    } else {
      chunk += char;
      chunkBytes += charBytes;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

async function confirmConfirmed(
  connection: Connection,
  signature: string,
  blockhash: string,
  lastValidBlockHeight: number,
  signal?: AbortSignal,
) {
  try {
    await connection.confirmTransaction(
      { signature, blockhash, lastValidBlockHeight, ...(signal ? { abortSignal: signal } : {}) },
      "confirmed",
    );
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof Error) || error.name !== "TransactionExpiredBlockheightExceededError") {
      throw error;
    }
    for (const delay of [300, 500, 800, 1200, 1600, 2000, 2500, 2500]) {
      signal?.throwIfAborted();
      const status = (await connection.getSignatureStatuses([signature])).value[0];
      if (status && !status.err && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    throw error;
  }
}

async function sendV1AndConfirm(
  connection: Connection,
  signer: Keypair,
  instructions: readonly TransactionInstruction[],
  computeUnitLimit: number,
  tpuRelayUrl: string,
  signal?: AbortSignal,
) {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  const { raw, signature } = buildV1Transaction(signer, instructions, blockhash, computeUnitLimit);
  const blast = tpuRelayUrl ? await postTpuBlast(tpuRelayUrl, [raw], signal) : { ok: false };
  if (!blast.ok) {
    await connection.sendRawTransaction(raw);
  }
  await confirmConfirmed(connection, signature, blockhash, lastValidBlockHeight, signal);
  return signature;
}

async function ensureUserAccountsV1(
  connection: Connection,
  signer: Keypair,
  builder: ReturnType<typeof createInstructionBuilder>,
  accounts: {
    user: PublicKey;
    code_account: PublicKey;
    user_state: PublicKey;
    user_inventory: PublicKey;
    system_program: PublicKey;
  },
  tpuRelayUrl: string,
  signal?: AbortSignal,
) {
  let [codeInfo, inventoryInfo] = await connection.getMultipleAccountsInfo([
    accounts.code_account,
    accounts.user_inventory,
  ]);
  if (!inventoryInfo) {
    const ix = userInitializeInstruction(builder, accounts);
    await sendV1AndConfirm(connection, signer, [ix], DEFAULT_TXV1_COMPUTE_UNIT_LIMIT, tpuRelayUrl, signal);
    [codeInfo, inventoryInfo] = await connection.getMultipleAccountsInfo([
      accounts.code_account,
      accounts.user_inventory,
    ]);
  }
  const reallocs: TransactionInstruction[] = [];
  if (codeInfo && codeInfo.data.length < CODE_ACCOUNT_SPACE) {
    reallocs.push(reallocAccountInstruction(
      builder,
      { payer: accounts.user, target: accounts.code_account, system_program: accounts.system_program },
      { new_size: new BN(CODE_ACCOUNT_SPACE) },
    ));
  }
  if (inventoryInfo && inventoryInfo.data.length < USER_INVENTORY_SPACE) {
    reallocs.push(reallocAccountInstruction(
      builder,
      { payer: accounts.user, target: accounts.user_inventory, system_program: accounts.system_program },
      { new_size: new BN(USER_INVENTORY_SPACE) },
    ));
  }
  if (reallocs.length > 0) {
    await sendV1AndConfirm(connection, signer, reallocs, DEFAULT_TXV1_COMPUTE_UNIT_LIMIT, tpuRelayUrl, signal);
  }
}

/**
 * Clean, reusable Code-In publisher supporting 15,000 CU on txv1 post_chunk
 * transactions and opt-in /tpu/blast with automatic RPC fallback.
 * Falls back to stock @iqlabs-official/solana-sdk codeIn for inline, linked-list,
 * or non-Keypair wallet signers.
 */
export async function codeInTxV1(
  input: { connection: Connection; signer: SignerInput },
  data: string,
  filename: string,
  method = 0,
  filetype = "",
  options: CodeInTxV1Options = {},
): Promise<string> {
  const { connection, signer } = input;
  const {
    onProgress,
    speed,
    tpuRelayUrl = "",
    signal,
    computeUnitLimit = POST_CHUNK_COMPUTE_UNIT_LIMIT,
    finalSigner,
    extraFinalizeKeys,
    extraFinalizeInstructions,
  } = options;
  const profile = await resolveTxProfile(connection, signer);
  const chunks = splitUtf8Chunks(data, profile.chunkSize);
  if (chunks.length === 0) throw new Error("Code-In payload is empty.");

  const inlineMetadata = chunks.length === 1
    ? JSON.stringify({
      filetype: filetype || "application/octet-stream",
      method,
      filename,
      total_chunks: 1,
      data: chunks[0],
    })
    : "";
  const useV1Inline = profile.version === "v1"
    && canSignV1(signer)
    && !finalSigner
    && inlineMetadata.length > 0
    && Buffer.byteLength(inlineMetadata, "utf8") <= profile.inlineMaxBytes;

  if (useV1Inline) {
    const keypair = signer as Keypair;
    const builder = createInstructionBuilder(IQ_IDL, PROGRAM_ID);
    const user = keypair.publicKey;
    const userState = getUserPda(user, PROGRAM_ID);
    const codeAccount = getCodeAccountPda(user, PROGRAM_ID);
    const userInventory = getUserInventoryPda(user, PROGRAM_ID);

    await ensureUserAccountsV1(connection, keypair, builder, {
      user,
      code_account: codeAccount,
      user_state: userState,
      user_inventory: userInventory,
      system_program: SystemProgram.programId,
    }, tpuRelayUrl, signal);

    const finalizeIx = userInventoryCodeInInstruction(builder, {
      user,
      user_inventory: userInventory,
      system_program: SystemProgram.programId,
      receiver: new PublicKey(DEFAULT_WRITE_FEE_RECEIVER),
    }, {
      on_chain_path: "",
      metadata: inlineMetadata,
      session: null,
    });
    if (extraFinalizeKeys?.length) {
      for (const tag of extraFinalizeKeys) {
        if (!finalizeIx.keys.some(({ pubkey }) => pubkey.equals(tag))) {
          finalizeIx.keys.push({ pubkey: tag, isSigner: false, isWritable: false });
        }
      }
    }
    const instructions = [finalizeIx, ...(extraFinalizeInstructions ?? [])];
    const sig = await sendV1AndConfirm(
      connection,
      keypair,
      instructions,
      DEFAULT_TXV1_COMPUTE_UNIT_LIMIT,
      tpuRelayUrl,
      signal,
    );
    onProgress?.(100);
    return sig;
  }

  const useV1Session = profile.version === "v1"
    && canSignV1(signer)
    && chunks.length >= profile.linkedListThreshold;

  if (!useV1Session) {
    const { codeIn } = await import("@iqlabs-official/solana-sdk/writer");
    const relayed = withTpuRelay(connection, tpuRelayUrl, signal);
    return codeIn(
      { connection: relayed, signer: finalSigner ?? signer },
      data,
      filename,
      method,
      filetype,
      onProgress,
      speed,
    );
  }

  const keypair = signer as Keypair;
  const builder = createInstructionBuilder(IQ_IDL, PROGRAM_ID);
  const user = keypair.publicKey;
  const userState = getUserPda(user, PROGRAM_ID);
  const codeAccount = getCodeAccountPda(user, PROGRAM_ID);
  const userInventory = getUserInventoryPda(user, PROGRAM_ID);

  await ensureUserAccountsV1(connection, keypair, builder, {
    user,
    code_account: codeAccount,
    user_state: userState,
    user_inventory: userInventory,
    system_program: SystemProgram.programId,
  }, tpuRelayUrl, signal);

  let seq = 0n;
  const stateInfo = await connection.getAccountInfo(userState);
  if (stateInfo) {
    const decoded = new BorshAccountsCoder(IQ_IDL).decode("UserState", stateInfo.data) as {
      total_session_files: { toString(): string };
    };
    seq = BigInt(decoded.total_session_files.toString());
  }

  const session = getSessionPda(user, seq, PROGRAM_ID);
  const sessionInfo = await connection.getAccountInfo(session);
  const config = resolveSessionConfig(speed);
  const totalChunks = chunks.length;
  let lastPercent = -1;
  const reportProgress = (done: number) => {
    if (!onProgress) return;
    const percent = Math.min(99, Math.floor((done / totalChunks) * 100));
    if (percent !== lastPercent) {
      lastPercent = percent;
      onProgress(percent);
    }
  };
  reportProgress(0);

  if (!sessionInfo) {
    const createIx = createSessionInstruction(builder, {
      user,
      user_state: userState,
      session,
      system_program: SystemProgram.programId,
    }, { seq: new BN(seq.toString()) });
    const firstIx = postChunkInstruction(builder, { user, session }, {
      index: 0,
      chunk: chunks[0]!,
      method,
      decode_break: 0,
    });
    let created = false;
    let createError: unknown;
    for (let attempt = 0; attempt < 3 && !created; attempt++) {
      try {
        await sendV1AndConfirm(connection, keypair, [createIx, firstIx], DEFAULT_TXV1_COMPUTE_UNIT_LIMIT, tpuRelayUrl, signal);
        created = true;
      } catch (error) {
        signal?.throwIfAborted();
        createError = error;
        await new Promise((resolve) => setTimeout(resolve, 1_500 * (attempt + 1)));
      }
    }
    if (!created) throw createError;
  }

  const pending: Array<{ chunk: string; index: number; raw: Buffer; signature: string }> = chunks
    .map((chunk, index) => ({ chunk, index, raw: Buffer.alloc(0) as Buffer, signature: "" }))
    .filter((item) => (sessionInfo ? true : item.index > 0));
  const baseCompleted = totalChunks - pending.length;
  reportProgress(baseCompleted);

  const landed = new Set<number>();
  let lastSendError: unknown;
  const windowSize = Math.max(TPU_BLAST_BATCH_SIZE, Math.floor(config.maxRps * 30));
  const maxWindows = Math.ceil(pending.length / windowSize) * 3 + 5;
  let dryStreak = 0;

  const markLanded = async (items: typeof pending) => {
    for (let i = 0; i < items.length; i += 256) {
      signal?.throwIfAborted();
      const batch = items.slice(i, i + 256);
      const { value } = await connection.getSignatureStatuses(
        batch.map((item) => item.signature),
        { searchTransactionHistory: true },
      );
      value.forEach((status, j) => {
        if (status && !status.err && (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized")) {
          landed.add(batch[j]!.index);
        }
      });
    }
  };

  for (let w = 0; w < maxWindows && landed.size < pending.length; w++) {
    signal?.throwIfAborted();
    const batch = pending.filter((item) => !landed.has(item.index)).slice(0, windowSize);
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    for (const item of batch) {
      const ix = postChunkInstruction(builder, { user, session }, {
        index: item.index,
        chunk: item.chunk,
        method,
        decode_break: 0,
      });
      const built = buildV1Transaction(keypair, [ix], blockhash, computeUnitLimit);
      item.raw = built.raw;
      item.signature = built.signature;
    }

    await blastOrRpcFallback(connection, tpuRelayUrl, batch, signal, {
      skipPreflight: true,
      maxConcurrency: config.maxConcurrencyUpload,
      onRpcError: (error) => { lastSendError = error; },
    });

    const landedBefore = landed.size;
    for (;;) {
      signal?.throwIfAborted();
      await new Promise((resolve) => setTimeout(resolve, 800));
      const missing = batch.filter((item) => !landed.has(item.index));
      await markLanded(missing);
      reportProgress(baseCompleted + landed.size);
      const stillMissing = batch.filter((item) => !landed.has(item.index));
      if (stillMissing.length === 0) break;
      if ((await connection.getBlockHeight("confirmed")) > lastValidBlockHeight) break;
      await blastOrRpcFallback(connection, tpuRelayUrl, stillMissing, signal, {
        skipPreflight: true,
        maxConcurrency: config.maxConcurrencyUpload,
        onRpcError: (error) => { lastSendError = error; },
      });
    }

    dryStreak = landed.size > landedBefore ? 0 : dryStreak + 1;
    if (dryStreak >= 3) break;
  }

  if (landed.size < pending.length) {
    const cause = lastSendError instanceof Error ? ` (last send error: ${lastSendError.message})` : "";
    throw new Error(`Session upload incomplete: ${pending.length - landed.size}/${pending.length} chunks did not land${cause}`);
  }

  const metadata = JSON.stringify({
    filetype: filetype || "application/octet-stream",
    method,
    filename,
    total_chunks: totalChunks,
  });
  const finalizeIx = userInventoryCodeInInstruction(builder, {
    user,
    user_inventory: userInventory,
    system_program: SystemProgram.programId,
    receiver: new PublicKey(DEFAULT_WRITE_FEE_RECEIVER),
    session,
  }, {
    on_chain_path: session.toBase58(),
    metadata,
    session: { seq: new BN(seq.toString()), total_chunks: totalChunks },
  });

  let finalSignature: string;
  if (finalSigner) {
    const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({ recentBlockhash: blockhash, feePayer: finalSigner.publicKey }).add(finalizeIx);
    const signed = await finalSigner.signTransaction(tx);
    const raw = signed.serialize();
    const blast = tpuRelayUrl ? await postTpuBlast(tpuRelayUrl, [raw], signal) : { ok: false };
    finalSignature = blast.ok ? extractRawTxSignature(raw) : await connection.sendRawTransaction(raw);
    await confirmConfirmed(connection, finalSignature, blockhash, lastValidBlockHeight, signal);
  } else {
    finalSignature = await sendV1AndConfirm(connection, keypair, [finalizeIx], DEFAULT_TXV1_COMPUTE_UNIT_LIMIT, tpuRelayUrl, signal);
  }

  onProgress?.(100);
  return finalSignature;
}
