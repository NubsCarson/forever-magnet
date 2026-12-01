import { appEnvironment, GENESIS_HASH } from "./gateway.ts";
import type { ConnectedWallet } from "./publisher.ts";

export const DEFAULT_SERVICE_FEE_RECIPIENT = "USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7";
export const SERVICE_FEE_LAMPORTS_PER_MIB = 5_000_000n;
export const BYTES_PER_MIB = 1024n * 1024n;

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
} = {}): DirectUploadFee | null {
  const env = options.env ?? {};
  if (options.noFee || isNoFeeEnv(env.FM_NO_FEE)) return null;
  const recipient = options.recipient?.trim()
    || env.FM_SERVICE_FEE_RECIPIENT?.trim()
    || env.VITE_FM_SERVICE_FEE_RECIPIENT?.trim()
    || DEFAULT_SERVICE_FEE_RECIPIENT;
  return { recipient, lamports: calculateUploadFeeLamports(originalBytes) };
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
