import { appEnvironment, GENESIS_HASH } from "./gateway.ts";
import type { ConnectedWallet } from "./publisher.ts";

export const uploadFeeRecipient = (appEnvironment.VITE_FM_SERVICE_FEE_RECIPIENT ?? "").trim();
export const ARCHIVE_UPLOAD_FEE_ENABLED = typeof window !== "undefined" && Boolean(uploadFeeRecipient);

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
