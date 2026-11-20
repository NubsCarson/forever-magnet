import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Keypair } from "@solana/web3.js";
import { isByte, isUnknownArray } from "../../forevermagnet/web/app/validation.ts";

export async function readKeypair(path: string): Promise<Keypair> {
  const bytes: unknown = JSON.parse(await readFile(path, "utf8"));
  assert(isUnknownArray(bytes) && bytes.length === 64 &&
    bytes.every(isByte),
  "Expected a Solana keypair JSON file");
  return Keypair.fromSecretKey(Uint8Array.from(bytes));
}
