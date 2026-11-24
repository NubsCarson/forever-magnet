import { Buffer } from "buffer";
import { Connection, Keypair, LAMPORTS_PER_SOL } from "@solana/web3.js";
import nacl from "tweetnacl";
import { burnerUnlockMessage } from "./upload-fee-config.ts";
import { connectionSettings, GENESIS_HASH, surfpoolWalletEnabled } from "./gateway.ts";
import type { ConnectedWallet, WalletProvider } from "./publisher.ts";

const rpc = "http://127.0.0.1:19109";
const websocket = "ws://127.0.0.1:19110";

export async function connectSurfpoolWallet(): Promise<ConnectedWallet> {
  const connection = new Connection(rpc, { commitment: "confirmed", wsEndpoint: websocket });
  async function checkSimulator() {
    if (!surfpoolWalletEnabled || connectionSettings.rpc !== rpc || !GENESIS_HASH ||
      GENESIS_HASH === "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d") {
      throw new Error("The Surfpool test wallet requires the local demo RPC. Restore defaults in Settings.");
    }
    const response = await fetch(rpc, { method: "POST", credentials: "omit", redirect: "error",
      headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "surfnet_getSurfnetInfo", params: [] }) });
    if (!response.ok || !(await response.json()).result?.value?.startup || await connection.getGenesisHash() !== GENESIS_HASH) {
      throw new Error("The local RPC is not the expected Surfpool instance.");
    }
  }
  await checkSimulator();
  const storageKey = "forever-magnet:surfpool-test-wallet:" + GENESIS_HASH;
  const saved = sessionStorage.getItem(storageKey);
  const account = saved ? Keypair.fromSecretKey(Buffer.from(saved, "base64")) : Keypair.generate();
  const address = account.publicKey.toBase58();
  if (!saved) sessionStorage.setItem(storageKey, Buffer.from(account.secretKey).toString("base64"));
  if (await connection.getBalance(account.publicKey) < LAMPORTS_PER_SOL) {
    const signature = await connection.requestAirdrop(account.publicKey, 10 * LAMPORTS_PER_SOL);
    const expiry = AbortSignal.timeout(20000);
    for (;;) {
      expiry.throwIfAborted();
      const status = (await connection.getSignatureStatus(signature)).value;
      if (status?.err) throw new Error("Surfpool could not fund the test wallet.");
      if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") break;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  const provider: WalletProvider = {
    publicKey: account.publicKey,
    async signMessage(message) {
      await checkSimulator();
      if (!nacl.verify(message, burnerUnlockMessage(address))) throw new Error("Unexpected Surfpool upload-wallet message.");
      return { signature: nacl.sign.detached(message, account.secretKey) };
    },
    async signTransaction(tx) {
      await checkSimulator();
      const hash = "message" in tx ? tx.message.recentBlockhash : tx.recentBlockhash;
      if (!hash || !(await connection.isBlockhashValid(hash)).value) throw new Error("The transaction has no current Surfpool blockhash.");
      if (!window.confirm("Approve this transaction on local Surfpool using test SOL?")) throw new Error("Test transaction declined.");
      if ("partialSign" in tx) tx.partialSign(account);
      else tx.sign([account]);
      return tx;
    },
  };
  return { provider, address };
}
