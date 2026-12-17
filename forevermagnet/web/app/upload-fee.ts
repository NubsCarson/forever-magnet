import { utils } from "@coral-xyz/anchor";
import { CODE_ACCOUNT_SPACE, USER_INVENTORY_SPACE } from "@iqlabs-official/solana-sdk/constants";
import { LEGACY_TX_PROFILE, resolveTxProfile, V1_TX_PROFILE } from "@iqlabs-official/solana-sdk/utils";
import type { SignerInput, TxProfile, WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import type { BlockhashWithExpiryBlockHeight, Connection } from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha256";
import { Buffer } from "buffer";
import { appEnvironment, isLoopback } from "./gateway.ts";
import { isRecord, isUnknownArray } from "./validation.ts";
import type { ConnectedWallet, WalletTransaction } from "./publisher.ts";
import {
  applyWeightsFeeDiscount,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  burnerUnlockMessage,
  calculateUploadFeeLamports,
  paidUploadKey,
  resolveWeightsFeeDiscount,
  uploadFeeRecipient,
  WEIGHTS_TOKEN_MINT,
  WEIGHTS_TOKEN_PROGRAM_ID,
  type WeightsFeeDiscount,
  type WeightsFeeDiscountPercent,
} from "./upload-fee-config.ts";

const USER_STATE_SPACE = 1_146;
const SESSION_RENT_BUDGET_SPACE = 94;
// Solana keeps recent statuses for 300 rooted slots. Leave room for RPC lag.
const RECENT_STATUS_WINDOW = 256;
const unlocks = new WeakMap<ConnectedWallet, Keypair>();
type TrackedBlockhash = BlockhashWithExpiryBlockHeight & { observedSlot: number };

interface UploadCosts {
  appFeeLamports: number;
  baseAppFeeLamports?: number;
  feeDiscountPercent?: WeightsFeeDiscountPercent;
  weightsBalance?: number;
  fundingLamports: number;
  retainedRentLamports: number;
  recipient: string;
  payloadTxVersion?: "v1";
}

export interface ArchivePublishQuote extends UploadCosts {
  owner: string;
  burner: string;
  archive: string;
  journalId?: string;
  resume: boolean;
}

export interface ArchivePublishSession { started?: boolean; receipt?: string; review?: ArchivePublishQuote }

interface PendingTransaction extends BlockhashWithExpiryBlockHeight {
  signature: string;
  raw: string;
  observedSlot?: number;
}

interface UploadState extends UploadCosts {
  journalId?: string;
  seededManifest?: boolean;
  siteManifest?: boolean;
  archive: string;
  burner: string;
  funded: boolean;
  funding?: PendingTransaction;
  final?: PendingTransaction;
  receipt?: string;
  refund?: PendingTransaction;
  receipts: (string | null)[];
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function validTransaction(value: unknown): value is PendingTransaction | undefined {
  return value === undefined || (isRecord(value) && typeof value.signature === "string" && !!value.signature
    && typeof value.raw === "string" && typeof value.blockhash === "string" && nonnegativeInteger(value.lastValidBlockHeight)
    && (value.observedSlot === undefined || nonnegativeInteger(value.observedSlot)));
}

function validDiscountPercent(value: unknown): value is WeightsFeeDiscountPercent | undefined {
  return value === undefined || value === 0 || value === 50 || value === 100;
}

function isUploadState(state: unknown): state is UploadState {
  return isRecord(state) && typeof state.archive === "string" && !!state.archive && typeof state.burner === "string"
    && typeof state.recipient === "string" && typeof state.funded === "boolean"
    && nonnegativeInteger(state.appFeeLamports) && nonnegativeInteger(state.fundingLamports)
    && (state.baseAppFeeLamports === undefined || nonnegativeInteger(state.baseAppFeeLamports))
    && validDiscountPercent(state.feeDiscountPercent)
    && (state.weightsBalance === undefined || (typeof state.weightsBalance === "number" && Number.isFinite(state.weightsBalance) && state.weightsBalance >= 0))
    && nonnegativeInteger(state.retainedRentLamports) && (state.journalId === undefined || typeof state.journalId === "string")
    && (state.payloadTxVersion === undefined || state.payloadTxVersion === "v1")
    && (state.seededManifest === undefined || typeof state.seededManifest === "boolean")
    && (state.siteManifest === undefined || typeof state.siteManifest === "boolean")
    && (state.receipt === undefined || (typeof state.receipt === "string" && !!state.receipt))
    && isUnknownArray(state.receipts) && state.receipts.every(id => id === null || typeof id === "string")
    && validTransaction(state.funding) && validTransaction(state.final) && validTransaction(state.refund);
}

export function deriveWeightsTokenAta(owner: PublicKey): PublicKey {
  const mint = new PublicKey(WEIGHTS_TOKEN_MINT);
  const tokenProgram = new PublicKey(WEIGHTS_TOKEN_PROGRAM_ID);
  const associatedProgram = new PublicKey(ASSOCIATED_TOKEN_PROGRAM_ID);
  return PublicKey.findProgramAddressSync(
    [owner.toBuffer(), tokenProgram.toBuffer(), mint.toBuffer()],
    associatedProgram,
  )[0];
}

export function parseWeightsAtaAccount(
  account: { readonly owner: PublicKey; readonly data: Uint8Array } | null | undefined,
  owner: PublicKey,
): bigint {
  if (!account) return 0n;
  const tokenProgram = new PublicKey(WEIGHTS_TOKEN_PROGRAM_ID);
  if (!account.owner.equals(tokenProgram)) return 0n;
  const data = account.data;
  if (!data || data.byteLength < 165 || data[108] === 0) return 0n;
  const mintBytes = new PublicKey(WEIGHTS_TOKEN_MINT).toBytes();
  const ownerBytes = owner.toBytes();
  for (let i = 0; i < 32; i++) {
    if (data[i] !== mintBytes[i] || data[32 + i] !== ownerBytes[i]) return 0n;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  return view.getBigUint64(64, true);
}

export async function readWeightsFeeDiscount(
  connection: Pick<Connection, "getAccountInfo">,
  owner: PublicKey,
): Promise<WeightsFeeDiscount> {
  if (typeof connection.getAccountInfo !== "function") {
    return resolveWeightsFeeDiscount(0n, false);
  }
  try {
    const ata = deriveWeightsTokenAta(owner);
    const info = await connection.getAccountInfo(ata, "confirmed");
    return resolveWeightsFeeDiscount(parseWeightsAtaAccount(info, owner), true);
  } catch {
    return resolveWeightsFeeDiscount(0n, false);
  }
}

function readUpload(wallet: ConnectedWallet): UploadState | null {
  const value = localStorage.getItem(paidUploadKey(wallet));
  if (value === null) return null;
  const state: unknown = JSON.parse(value);
  if (!isUploadState(state)) throw new Error("The saved upload journal is invalid. Its contents have been preserved.");
  return state;
}

type PendingArchive = Pick<UploadState, "archive" | "burner" | "journalId">;

export function pendingArchive(wallet: ConnectedWallet): PendingArchive | null {
  const state = readUpload(wallet);
  return state && { archive: state.archive, burner: state.burner, ...(state.journalId ? { journalId: state.journalId } : {}) };
}

function sameJournal(current: PendingArchive | null, expected: PendingArchive | null) {
  return current?.archive === expected?.archive && current?.burner === expected?.burner && current?.journalId === expected?.journalId;
}

function resetSession(session: ArchivePublishSession) {
  session.started = false;
  delete session.review;
  delete session.receipt;
}

function checkWallet(wallet: ConnectedWallet) {
  if (wallet.provider.publicKey !== undefined && wallet.provider.publicKey?.toBase58() !== wallet.address) {
    throw new Error("The wallet account changed. Reconnect before publishing.");
  }
}

async function unlockBurner(wallet: ConnectedWallet, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!isLoopback(location.hostname) && (location.protocol !== "https:" || location.origin !== appEnvironment.VITE_FM_UPLOAD_FEE_ORIGIN?.trim())) {
    throw new Error("Paid uploads require this site's configured HTTPS origin.");
  }
  checkWallet(wallet);
  const cached = unlocks.get(wallet);
  if (cached) return cached;
  if (!wallet.provider.signMessage) throw new Error("This wallet cannot unlock an upload burner. Use a Solana wallet with message signing.");
  const message = burnerUnlockMessage(wallet.address);
  const result = await wallet.provider.signMessage(message);
  signal.throwIfAborted();
  checkWallet(wallet);
  if (!(result.signature instanceof Uint8Array) || result.signature.length !== 64) {
    throw new Error("The connected wallet did not return a valid unlock signature.");
  }
  const burner = Keypair.fromSeed(sha256(result.signature));
  unlocks.set(wallet, burner);
  return burner;
}

export async function quoteUpload(connection: Connection, wallet: ConnectedWallet, archive: string, originalBytes: number,
  objects: { bytes: number; filename: string; filetype: string }[], signal: AbortSignal,
  pending: PendingArchive | null): Promise<ArchivePublishQuote> {
  signal.throwIfAborted();
  if (!navigator.locks) throw new Error("Paid uploads require a browser that can lock the upload wallet across tabs.");
  const recipient = new PublicKey(uploadFeeRecipient);
  const burner = await unlockBurner(wallet, signal);
  const stored = readUpload(wallet);
  if (!sameJournal(stored, pending)) throw new Error("The pending upload changed. Review the fee again.");
  if (stored?.refund && !stored.receipt) throw new Error("Finish returning the unused balance before starting another upload.");
  const identity = { archive, owner: wallet.address, burner: burner.publicKey.toBase58() };
  if (stored) {
    if (stored.archive !== archive || stored.burner !== burner.publicKey.toBase58()) {
      throw new Error("Finish the existing paid upload or return its unused funds before starting another.");
    }
    return { ...identity, resume: true, ...(stored.journalId ? { journalId: stored.journalId } : {}),
      appFeeLamports: stored.appFeeLamports, fundingLamports: stored.fundingLamports,
      ...(stored.baseAppFeeLamports !== undefined ? { baseAppFeeLamports: stored.baseAppFeeLamports } : {}),
      ...(stored.feeDiscountPercent !== undefined ? { feeDiscountPercent: stored.feeDiscountPercent } : {}),
      ...(stored.weightsBalance !== undefined ? { weightsBalance: stored.weightsBalance } : {}),
      retainedRentLamports: stored.retainedRentLamports, recipient: stored.recipient,
      ...(stored.payloadTxVersion === "v1" ? { payloadTxVersion: "v1" } : {}) };
  }

  const payloadProfile = await resolveTxProfile(connection, burner);
  const baseAppFeeLamports = calculateUploadFeeLamports(originalBytes);
  const owner = new PublicKey(wallet.address);
  const weightsAta = deriveWeightsTokenAta(owner);
  const { getCodeAccountPda, getUserInventoryPda, getUserPda, PROGRAM_ID } = await import("@iqlabs-official/solana-sdk/contract");
  const accounts = [getCodeAccountPda(burner.publicKey), getUserInventoryPda(burner.publicKey), getUserPda(burner.publicKey)];
  const [existing, systemRent, sessionRent, networkFee, available] = await Promise.all([
    connection.getMultipleAccountsInfo([...accounts, recipient, weightsAta]),
    connection.getMinimumBalanceForRentExemption(0),
    connection.getMinimumBalanceForRentExemption(SESSION_RENT_BUDGET_SPACE),
    transferFee(connection, burner.publicKey, owner),
    connection.getBalance(burner.publicKey, "finalized"),
  ]);
  signal.throwIfAborted();
  const weightsDiscount = resolveWeightsFeeDiscount(parseWeightsAtaAccount(existing[4], owner), existing.length >= 5);
  const appFeeLamports = owner.equals(recipient)
    ? 0
    : applyWeightsFeeDiscount(baseAppFeeLamports, weightsDiscount.discountPercent);
  const payee = existing[3];
  if (appFeeLamports > 0 && (recipient.equals(burner.publicKey) || (payee && (!payee.owner.equals(SystemProgram.programId) || payee.data.length))
      || (payee?.lamports ?? 0) + appFeeLamports < systemRent)) {
    throw new Error("The configured app fee wallet must be a funded Solana wallet before it can receive this fee.");
  }
  if (existing.slice(0, 3).some((account) => account && !account.owner.equals(PROGRAM_ID))) {
    throw new Error("The upload wallet has invalid IQ accounts.");
  }
  const setup = !existing[1];
  const setupRent = setup ? (await Promise.all([CODE_ACCOUNT_SPACE, USER_INVENTORY_SPACE, USER_STATE_SPACE]
    .map((space) => connection.getMinimumBalanceForRentExemption(space)))).reduce((total, rent) => total + rent, 0) : 0;
  let resizeRent = 0;
  let needsResize = false;
  if (!setup && payloadProfile.version === "v1") {
    for (const [index, space] of [CODE_ACCOUNT_SPACE, USER_INVENTORY_SPACE].entries()) {
      const account = existing[index];
      if (account && account.data.length < space) {
        needsResize = true;
        const rent = await connection.getMinimumBalanceForRentExemption(space);
        resizeRent += Math.max(0, rent - account.lamports);
      }
    }
  }
  let transactions = Number(setup) + Number(needsResize);
  let protocolCosts = setupRent + resizeRent;
  for (const [index, { bytes, filename, filetype }] of objects.entries()) {
    const profile = index === objects.length - 1 ? LEGACY_TX_PROFILE : payloadProfile;
    const encodedBytes = 4 * Math.ceil(bytes / 3);
    const chunks = Math.ceil(encodedBytes / profile.chunkSize);
    if (fitsInlineCodeIn(bytes, filename, filetype, profile)) {
      protocolCosts += 1_000_000;
      transactions++;
    } else {
      protocolCosts += chunks >= profile.linkedListThreshold ? 5_000_000 + sessionRent : 3_000_000;
      transactions += chunks + 1;
    }
  }
  const target = protocolCosts + appFeeLamports + systemRent + (transactions + Math.ceil(transactions / 10) + 2) * networkFee;
  if (!Number.isSafeInteger(target)) throw new Error("The total funding quote exceeds the supported lamport amount.");
  signal.throwIfAborted();
  checkWallet(wallet);
  return { ...identity, resume: false, journalId: crypto.randomUUID(),
    appFeeLamports, baseAppFeeLamports,
    feeDiscountPercent: weightsDiscount.discountPercent,
    ...(weightsDiscount.checked ? { weightsBalance: weightsDiscount.uiBalance } : {}),
    fundingLamports: Math.max(0, target - available), retainedRentLamports: setupRent + resizeRent,
    recipient: recipient.toBase58(), ...(payloadProfile.version === "v1" ? { payloadTxVersion: "v1" } : {}) };
}

export function fitsInlineCodeIn(bytes: number, filename: string, filetype: string, profile: TxProfile) {
  const encodedBytes = 4 * Math.ceil(bytes / 3);
  const metadataLength = new TextEncoder()
    .encode(JSON.stringify({ filetype, method: 0, filename, total_chunks: 1, data: "" })).length;
  return encodedBytes <= profile.chunkSize && metadataLength + encodedBytes <= profile.inlineMaxBytes;
}

function transfer(from: PublicKey, to: PublicKey, lamports: number, block: BlockhashWithExpiryBlockHeight) {
  return new Transaction({ feePayer: from, ...block }).add(SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports }));
}

async function transferFee(connection: Connection, from: PublicKey, to: PublicKey) {
  const block = await connection.getLatestBlockhash("confirmed");
  const { value } = await connection.getFeeForMessage(transfer(from, to, 1, block).compileMessage(), "confirmed");
  if (value === null) throw new Error("The Solana RPC could not quote the funding transaction.");
  return value;
}

async function trackedBlockhash(connection: Connection): Promise<TrackedBlockhash> {
  const { context, value } = await connection.getLatestBlockhashAndContext("confirmed");
  return { ...value, observedSlot: context.slot };
}

function pendingTransaction(signed: Transaction, block: TrackedBlockhash): PendingTransaction {
  if (!signed.signature || signed.recentBlockhash !== block.blockhash) throw new Error("The upload transaction signature is missing.");
  return { ...block, signature: utils.bytes.bs58.encode(signed.signature), raw: signed.serialize().toString("base64") };
}

async function submitPending(connection: Connection, pending: PendingTransaction, signal: AbortSignal, resend = true) {
  signal.throwIfAborted();
  const readStatus = async () => (await connection.getSignatureStatuses([pending.signature], { searchTransactionHistory: true })).value[0];
  const finalizedResult = async () => {
    const transaction = await connection.getTransaction(pending.signature, { commitment: "finalized", maxSupportedTransactionVersion: 1 });
    return transaction?.meta ? !transaction.meta.err : undefined;
  };
  const status = await readStatus();
  if (status?.confirmationStatus === "finalized") return !status.err;
  if (await connection.getBlockHeight("finalized") > pending.lastValidBlockHeight) {
    const settled = await readStatus();
    if (settled) {
      if (settled.confirmationStatus === "finalized") return !settled.err;
      throw new Error("The upload transaction is still settling. Retry to check its signature again.");
    }
    const result = await finalizedResult();
    if (result !== undefined) return result;
    const [{ absoluteSlot, blockHeight }, { context, value: [recent] }] = await Promise.all([
      connection.getEpochInfo("finalized"), connection.getSignatureStatuses([pending.signature]),
    ]);
    if (recent?.confirmationStatus === "finalized") return !recent.err;
    if (!recent && pending.observedSlot !== undefined && blockHeight !== undefined && blockHeight > pending.lastValidBlockHeight
        && context.slot >= Math.max(pending.observedSlot, absoluteSlot)
        && context.slot - pending.observedSlot < RECENT_STATUS_WINDOW) return false;
    throw new Error(`The RPC cannot establish the status of upload transaction ${pending.signature}. Use a Solana RPC with the transaction's history and retry.`);
  }
  signal.throwIfAborted();
  let sendFailure: unknown;
  if (!status) {
    if (resend) {
      try { await connection.sendRawTransaction(Buffer.from(pending.raw, "base64")); }
      catch (failure) { sendFailure = failure; }
    }
    if (!resend || sendFailure) {
      const result = await finalizedResult();
      if (result !== undefined) return result;
    }
  }
  try {
    const result = await connection.confirmTransaction({
      signature: pending.signature, blockhash: pending.blockhash, lastValidBlockHeight: pending.lastValidBlockHeight,
      abortSignal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    }, "finalized");
    return !result.value.err;
  } catch (failure) {
    signal.throwIfAborted();
    const result = await finalizedResult();
    if (result !== undefined) return result;
    throw sendFailure ?? failure;
  }
}

function burnerSigner(burner: Keypair, signal: AbortSignal): WalletSigner {
  return {
    publicKey: burner.publicKey,
    async signTransaction<T extends WalletTransaction>(transaction: T) {
      signal.throwIfAborted();
      if (!(transaction instanceof Transaction)) throw new Error("Unexpected IQ upload transaction format.");
      transaction.partialSign(burner);
      return transaction;
    },
    signAllTransactions<T extends WalletTransaction>(transactions: T[]) {
      return Promise.all(transactions.map((transaction) => this.signTransaction(transaction)));
    },
  };
}

async function returnBalance(connection: Connection, signer: WalletSigner, owner: PublicKey,
  state: UploadState, save: () => void, signal: AbortSignal) {
  signal.throwIfAborted();
  if (state.refund) {
    const returned = await submitPending(connection, state.refund, signal);
    if (returned) return;
    delete state.refund;
    save();
  }
  const [balance, block] = await Promise.all([
    connection.getBalance(signer.publicKey, "finalized"), trackedBlockhash(connection),
  ]);
  const refund = transfer(signer.publicKey, owner, 1, block);
  const { value: fee } = await connection.getFeeForMessage(refund.compileMessage(), "confirmed");
  if (fee === null) throw new Error("The Solana RPC could not quote the return transaction.");
  if (balance <= fee) return;
  state.refund = pendingTransaction(await signer.signTransaction(transfer(signer.publicKey, owner, balance - fee, block)), block);
  save();
  if (!await submitPending(connection, state.refund, signal)) throw new Error("The return expired. Retry to return unused funds.");
}

async function settleManifest(connection: Connection, state: UploadState, save: () => void, signal: AbortSignal, resend = true) {
  if (!state.final || state.receipt) return;
  const finalized = await submitPending(connection, state.final, signal, resend);
  signal.throwIfAborted();
  if (finalized) state.receipt = state.final.signature;
  delete state.final;
  save();
}

export async function recoverUpload(connection: Connection, wallet: ConnectedWallet, session: ArchivePublishSession,
  signal: AbortSignal, pending = pendingArchive(wallet)) {
  const key = paidUploadKey(wallet);
  return navigator.locks.request(key, { signal }, async () => {
    signal.throwIfAborted();
    const state = readUpload(wallet);
    const review = session.review;
    if (review && review.owner !== wallet.address) throw new Error("Reconnect the wallet that started this upload.");
    if (!sameJournal(state, pending) || (state && review && !sameJournal(state, review))) {
      resetSession(session);
      throw new Error("The pending upload changed. Review it before returning unused funds.");
    }
    if (!state) { resetSession(session); return; }
    const burner = await unlockBurner(wallet, signal);
    if (state.burner !== burner.publicKey.toBase58()) throw new Error("The wallet could not unlock this upload.");
    const save = () => localStorage.setItem(key, JSON.stringify(state));
    if (state.funding && !state.funded) {
      await submitPending(connection, state.funding, signal, false);
    }
    await settleManifest(connection, state, save, signal, false);
    signal.throwIfAborted();
    checkWallet(wallet);
    await returnBalance(connection, burnerSigner(burner, signal), new PublicKey(wallet.address), state, save, signal);
    signal.throwIfAborted();
    localStorage.removeItem(key);
    resetSession(session);
    return state.receipt;
  });
}

export async function completeArchiveUpload(wallet: ConnectedWallet, session: ArchivePublishSession, signal: AbortSignal) {
  if (!session.started || !session.receipt) return;
  const key = paidUploadKey(wallet);
  await navigator.locks.request(key, { signal }, async () => {
    signal.throwIfAborted();
    const state = readUpload(wallet);
    if (session.review && session.review.owner !== wallet.address) throw new Error("Reconnect the wallet that started this upload.");
    if (state && (state.receipt !== session.receipt || (session.review && !sameJournal(state, session.review)))) {
      resetSession(session);
      throw new Error("The pending upload changed before verification finished.");
    }
    if (state) localStorage.removeItem(key);
    resetSession(session);
  });
}

export interface FundedUpload {
  legacyManifest: boolean;
  siteManifest: boolean;
  payloadProfile: TxProfile;
  receipts: (string | null)[];
  recordBlock(index: number, signature: string): void;
  writeObject(send: (connection: Connection, signer: SignerInput) => Promise<string>): Promise<string>;
  writeFinal(send: (connection: Connection, signer: WalletSigner, signFinal: (transaction: Transaction) => Promise<void>) => Promise<string>): Promise<string>;
}

export async function fundAndPublish(connection: Connection, wallet: ConnectedWallet, fundingSigner: WalletSigner,
  archive: string, quote: ArchivePublishQuote, session: ArchivePublishSession, signal: AbortSignal,
  publish: (upload: FundedUpload) => Promise<string>) {
  const key = paidUploadKey(wallet);
  return navigator.locks.request(key, { signal }, async () => {
    const { owner, resume, ...reviewed } = quote;
    if (owner !== wallet.address || fundingSigner.publicKey.toBase58() !== owner || reviewed.archive !== archive) {
      throw new Error("The fee was reviewed for another wallet or archive.");
    }
    const burner = await unlockBurner(wallet, signal);
    const stored = readUpload(wallet);
    const state: UploadState = stored ?? {
      ...reviewed, funded: false, receipts: [], seededManifest: true, siteManifest: true,
    };
    if (!!stored !== (resume || !!session.started) || !sameJournal(state, quote) || state.burner !== burner.publicKey.toBase58()
        || state.recipient !== uploadFeeRecipient || state.recipient !== quote.recipient || state.appFeeLamports !== quote.appFeeLamports
        || state.fundingLamports !== quote.fundingLamports || state.payloadTxVersion !== quote.payloadTxVersion) {
      resetSession(session);
      throw new Error("This fee review no longer matches the upload. Review the fee again or return unused funds.");
    }
    if (state.refund && !state.receipt) throw new Error("Finish returning the unused balance before starting another upload.");
    // Existing saved quotes predate the v1 payload opt-in and resume on legacy.
    const payloadProfile = state.payloadTxVersion === "v1" ? V1_TX_PROFILE : LEGACY_TX_PROFILE;
    if (!state.receipt && payloadProfile.version === "v1" && (await resolveTxProfile(connection, burner)).version !== "v1") {
      throw new Error("The reviewed upload requires Solana v1 transactions. Restore a compatible RPC or return unused funds.");
    }
    signal.throwIfAborted();
    const save = () => localStorage.setItem(key, JSON.stringify(state));
    save();
    session.started = true;
    session.review = quote;
    if (!state.funded) {
      if (!state.funding && state.fundingLamports) {
        const block = await trackedBlockhash(connection);
        const deposit = transfer(fundingSigner.publicKey, burner.publicKey, state.fundingLamports, block);
        const message = deposit.serializeMessage();
        const signed = await fundingSigner.signTransaction(deposit);
        if (!signed.serializeMessage().equals(message)) throw new Error("The wallet changed the reviewed upload transfer.");
        state.funding = pendingTransaction(signed, block);
        save();
      }
      checkWallet(wallet);
      if (state.funding && !await submitPending(connection, state.funding, signal)) {
        delete state.funding;
        save();
        throw new Error("The deposit failed or expired. Resume the upload to approve it again.");
      }
      state.funded = true;
      save();
    }
    const signer = burnerSigner(burner, signal);
    await settleManifest(connection, state, save, signal);
    const upload: FundedUpload = {
      legacyManifest: !state.seededManifest,
      siteManifest: !!state.siteManifest,
      payloadProfile,
      receipts: state.receipts,
      recordBlock(index, signature) { state.receipts[index] = signature; save(); },
      writeObject(send) {
        return write((rpc) => send(rpc, payloadProfile.version === "v1" ? burner : signer));
      },
      writeFinal(send) {
        return write((rpc, signFinal) => send(rpc, signer, signFinal));
      },
    };
    signal.throwIfAborted();
    checkWallet(wallet);
    const signature = state.receipt ?? await publish(upload);
    if (state.receipt !== signature) throw new Error("The SDK did not return the approved archive finalization.");
    await returnBalance(connection, signer, fundingSigner.publicKey, state, save, signal);
    signal.throwIfAborted();
    session.receipt = signature;
    return signature;

    async function write(send: (rpc: Connection, signFinal: (transaction: Transaction) => Promise<void>) => Promise<string>) {
      signal.throwIfAborted();
      checkWallet(wallet);
      let writing = true;
      const blocks = new Map<string, TrackedBlockhash>();
      const tracked = new Proxy(connection, {
        get(target, property) {
          if (property === "getLatestBlockhash") return async () => {
            const block = await trackedBlockhash(target);
            blocks.set(block.blockhash, block);
            return block;
          };
          if (property === "sendRawTransaction") return (...args: Parameters<Connection["sendRawTransaction"]>) => {
            if (!writing) throw new Error("The previous upload task has stopped.");
            signal.throwIfAborted();
            return target.sendRawTransaction(...args);
          };
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      try {
        const signature = await send(tracked, async (transaction) => {
          checkWallet(wallet);
          if (!transaction.recentBlockhash) throw new Error("The final upload transaction is missing a blockhash.");
          const block = blocks.get(transaction.recentBlockhash);
          if (!block || state.final || state.receipt) throw new Error("An earlier upload fee still needs confirmation.");
          if (state.appFeeLamports > 0) {
            transaction.add(SystemProgram.transfer({ fromPubkey: burner.publicKey, toPubkey: new PublicKey(state.recipient),
              lamports: state.appFeeLamports }));
          }
          const signed = await signer.signTransaction(transaction);
          state.final = pendingTransaction(signed, block);
          save();
        });
        if (state.final) {
          await settleManifest(connection, state, save, signal);
          if (state.receipt !== signature) throw new Error("The archive finalization failed. Resume to retry it.");
        }
        return signature;
      } finally { writing = false; }
    }
  });
}
