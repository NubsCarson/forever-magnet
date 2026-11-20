import { appEnvironment, GENESIS_HASH } from "./gateway.ts";
import type { ConnectedWallet } from "./publisher.ts";

export const uploadFeeRecipient = (appEnvironment.VITE_FM_SERVICE_FEE_RECIPIENT ?? "").trim();
export const ARCHIVE_UPLOAD_FEE_ENABLED = typeof window !== "undefined" && Boolean(uploadFeeRecipient);

export function paidUploadKey(wallet: ConnectedWallet) {
  return `forever-magnet:paid-upload:v1:${GENESIS_HASH}:${wallet.address}`;
}

export function hasPendingUpload(wallet: ConnectedWallet) {
  return localStorage.getItem(paidUploadKey(wallet)) !== null;
}
