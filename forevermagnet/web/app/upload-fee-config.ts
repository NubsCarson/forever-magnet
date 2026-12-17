import { appEnvironment, GENESIS_HASH } from "./gateway.ts";
import type { ConnectedWallet } from "./publisher.ts";

export const DEFAULT_SERVICE_FEE_RECIPIENT = "USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7";
export const SERVICE_FEE_LAMPORTS_PER_MIB = 5_000_000n;
export const BYTES_PER_MIB = 1024n * 1024n;

export const WEIGHTS_TOKEN_MINT = "9vv3fTog9tHyUV14QyxoRf1zT8WaerH7pLfCbYj6pump";
export const WEIGHTS_TOKEN_PROGRAM_ID = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ASSOCIATED_TOKEN_PROGRAM_ID = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const WEIGHTS_TOKEN_DECIMALS = 6;
export const WEIGHTS_TIER_HALF_TOKENS = 100_000;
export const WEIGHTS_TIER_FREE_TOKENS = 1_000_000;
export const WEIGHTS_TIER_HALF_RAW = BigInt(WEIGHTS_TIER_HALF_TOKENS) * 1_000_000n;
export const WEIGHTS_TIER_FREE_RAW = BigInt(WEIGHTS_TIER_FREE_TOKENS) * 1_000_000n;

export type WeightsFeeDiscountPercent = 0 | 50 | 100;

export interface WeightsFeeDiscount {
  readonly checked: boolean;
  readonly rawBalance: bigint;
  readonly uiBalance: number;
  readonly discountPercent: WeightsFeeDiscountPercent;
}

export function resolveWeightsFeeDiscount(rawBalance: bigint, checked = true): WeightsFeeDiscount {
  const safeRaw = rawBalance > 0n ? rawBalance : 0n;
  const discountPercent: WeightsFeeDiscountPercent = safeRaw >= WEIGHTS_TIER_FREE_RAW
    ? 100
    : safeRaw >= WEIGHTS_TIER_HALF_RAW
      ? 50
      : 0;
  return {
    checked,
    rawBalance: safeRaw,
    uiBalance: Number(safeRaw) / 10 ** WEIGHTS_TOKEN_DECIMALS,
    discountPercent,
  };
}

export function applyWeightsFeeDiscount(baseLamports: number, discountPercent: WeightsFeeDiscountPercent): number {
  if (!Number.isSafeInteger(baseLamports) || baseLamports < 0) {
    throw new Error("Base fee lamports must be a nonnegative whole number.");
  }
  if (discountPercent === 100) return 0;
  if (discountPercent === 50) return Math.floor(baseLamports / 2);
  return baseLamports;
}

export interface DirectUploadFee {
  readonly recipient: string;
  readonly lamports: number;
}

export const uploadFeeRecipient = (appEnvironment.VITE_FM_SERVICE_FEE_RECIPIENT ?? "").trim();
export const ARCHIVE_UPLOAD_FEE_ENABLED = typeof window !== "undefined" && Boolean(uploadFeeRecipient);

export function calculateUploadFeeLamports(originalBytes: number) {
  if (!Number.isSafeInteger(originalBytes) || originalBytes <= 0) {
    throw new Error("Original file size must be a positive whole number of bytes.");
  }
  const lamports = (BigInt(originalBytes) * SERVICE_FEE_LAMPORTS_PER_MIB + BYTES_PER_MIB - 1n) / BYTES_PER_MIB;
  if (lamports > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("The upload fee exceeds the supported lamport amount.");
  }
  return Number(lamports);
}

export function isNoFeeEnv(value: string | undefined) {
  return /^(?:1|true|yes)$/i.test((value ?? "").trim());
}

export function resolveCliUploadFee(originalBytes: number, options: {
  noFee?: boolean;
  env?: Readonly<Record<string, string | undefined>>;
  recipient?: string;
  discountPercent?: WeightsFeeDiscountPercent;
} = {}): DirectUploadFee | null {
  const env = options.env ?? {};
  if (options.noFee || isNoFeeEnv(env.FM_NO_FEE)) return null;
  const lamports = applyWeightsFeeDiscount(
    calculateUploadFeeLamports(originalBytes),
    options.discountPercent ?? 0,
  );
  if (lamports <= 0) return null;
  const recipient = options.recipient?.trim()
    || env.FM_SERVICE_FEE_RECIPIENT?.trim()
    || env.VITE_FM_SERVICE_FEE_RECIPIENT?.trim()
    || DEFAULT_SERVICE_FEE_RECIPIENT;
  return { recipient, lamports };
}

export function paidUploadKey(wallet: ConnectedWallet) {
  return `forever-magnet:paid-upload:v1:${GENESIS_HASH}:${wallet.address}`;
}

export function hasPendingUpload(wallet: ConnectedWallet) {
  try { return localStorage.getItem(paidUploadKey(wallet)) !== null; }
  catch { return false; }
}

export function burnerUnlockMessage(address: string) {
  return new TextEncoder().encode(["Forever Magnet upload wallet v1. This unlocks your upload wallet and does not move SOL.",
    location.origin, GENESIS_HASH, address].join("\n"));
}
