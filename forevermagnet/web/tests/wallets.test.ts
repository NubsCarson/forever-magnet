import assert from "node:assert/strict";
import { test } from "node:test";
import { Keypair, SystemProgram, Transaction, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { connectDiscoveredWallet, createWalletRegistry } from "../app/wallets.ts";
import type { LegacyWalletProvider, WalletStandardAccount, WalletStandardHost, WalletStandardWallet } from "../app/wallets.ts";

class MockWindow extends EventTarget implements WalletStandardHost {
  phantom?: { solana?: LegacyWalletProvider };
  solflare?: LegacyWalletProvider;
  backpack?: { solana?: LegacyWalletProvider };
  solana?: LegacyWalletProvider;
}

function makeStandardWallet(name: string, keypair: Keypair) {
  let changeListener: ((properties: { readonly accounts?: readonly WalletStandardAccount[] }) => void) | undefined;
  let disconnected = false;
  const account: WalletStandardAccount = {
    address: keypair.publicKey.toBase58(),
    publicKey: keypair.publicKey.toBytes(),
    chains: ["solana:mainnet", "solana:devnet"],
    features: ["solana:signTransaction", "solana:signMessage"],
  };
  const wallet: WalletStandardWallet = {
    version: "1.0.0",
    name,
    icon: "data:image/png;base64,AAAA",
    chains: ["solana:mainnet", "solana:devnet"],
    accounts: [account],
    features: {
      "standard:connect": {
        async connect() {
          return { accounts: [account] };
        },
      },
      "standard:disconnect": {
        async disconnect() {
          disconnected = true;
        },
      },
      "standard:events": {
        on(event: "change", listener: (properties: { readonly accounts?: readonly WalletStandardAccount[] }) => void) {
          if (event === "change") changeListener = listener;
          return () => {
            if (changeListener === listener) changeListener = undefined;
          };
        },
      },
      "solana:signTransaction": {
        async signTransaction(...inputs: readonly { readonly account: WalletStandardAccount; readonly transaction: Uint8Array }[]) {
          return inputs.map(({ transaction }) => {
            try {
              const legacy = Transaction.from(transaction);
              legacy.partialSign(keypair);
              return { signedTransaction: Uint8Array.from(legacy.serialize()) };
            } catch {
              const versioned = VersionedTransaction.deserialize(transaction);
              versioned.sign([keypair]);
              return { signedTransaction: versioned.serialize() };
            }
          });
        },
      },
      "solana:signMessage": {
        async signMessage(...inputs: readonly { readonly account: WalletStandardAccount; readonly message: Uint8Array }[]) {
          return inputs.map(({ message }) => ({
            signature: nacl.sign.detached(message, keypair.secretKey),
          }));
        },
      },
    },
  };
  return {
    wallet,
    emitChange: (accounts: readonly WalletStandardAccount[]) => changeListener?.({ accounts }),
    wasDisconnected: () => disconnected,
  };
}

function makeLegacyProvider(keypair: Keypair, flags: Partial<LegacyWalletProvider> = {}): LegacyWalletProvider {
  return {
    ...flags,
    publicKey: keypair.publicKey,
    async connect() {
      return { publicKey: keypair.publicKey };
    },
    async signTransaction(tx) {
      if (tx instanceof Transaction) tx.partialSign(keypair);
      else tx.sign([keypair]);
      return tx;
    },
  };
}

test("Wallet Standard discovers Solflare/Backpack alongside legacy Phantom and deduplicates", async () => {
  const host = new MockWindow();
  const solflareKey = Keypair.generate();
  const backpackKey = Keypair.generate();
  const phantomKey = Keypair.generate();
  const solflare = makeStandardWallet("Solflare", solflareKey);
  const backpack = makeStandardWallet("Backpack", backpackKey);

  // Solflare registers via app-ready; Backpack registers late via register-wallet.
  host.addEventListener("wallet-standard:app-ready", (event) => {
    const api = (event as CustomEvent<{ register(...wallets: readonly unknown[]): () => void }>).detail;
    api.register(solflare.wallet);
  });
  host.phantom = { solana: makeLegacyProvider(phantomKey, { isPhantom: true }) };
  // Duplicate legacy Solflare should be deduplicated in favor of Wallet Standard Solflare.
  host.solflare = makeLegacyProvider(solflareKey, { isSolflare: true });

  const registry = createWalletRegistry(host);
  let notifications = 0;
  const unsubscribe = registry.subscribe(() => { notifications++; });

  host.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", {
    detail: (api: { register(...wallets: readonly unknown[]): () => void }) => {
      api.register(backpack.wallet);
    },
  }));
  assert.equal(notifications, 1);

  const discovered = registry.discover();
  assert.deepEqual(
    discovered.map(({ id, name, standard }) => ({ id, name, standard })),
    [
      { id: "standard:solflare", name: "Solflare", standard: true },
      { id: "standard:backpack", name: "Backpack", standard: true },
      { id: "legacy:phantom", name: "Phantom", standard: false },
    ],
  );

  // Connect Solflare via Wallet Standard and verify legacy tx, v0 tx, signAll, signMessage, events, disconnect.
  const connected = await connectDiscoveredWallet("standard:solflare", registry);
  assert.ok(connected);
  assert.equal(connected.address, solflareKey.publicKey.toBase58());
  assert.equal(connected.name, "Solflare");

  const blockhash = Keypair.generate().publicKey.toBase58();
  const legacyTx = new Transaction({ feePayer: solflareKey.publicKey, recentBlockhash: blockhash })
    .add(SystemProgram.transfer({ fromPubkey: solflareKey.publicKey, toPubkey: backpackKey.publicKey, lamports: 100 }));
  const signedLegacy = await connected.provider.signTransaction(legacyTx);
  assert.ok(signedLegacy instanceof Transaction);
  assert.ok(signedLegacy.verifySignatures());

  const v0Message = new TransactionMessage({
    payerKey: solflareKey.publicKey,
    recentBlockhash: blockhash,
    instructions: [SystemProgram.transfer({ fromPubkey: solflareKey.publicKey, toPubkey: backpackKey.publicKey, lamports: 200 })],
  }).compileToV0Message();
  const signedV0 = await connected.provider.signTransaction(new VersionedTransaction(v0Message));
  assert.ok(signedV0 instanceof VersionedTransaction);
  assert.equal(signedV0.signatures.length, 1);
  assert.ok(signedV0.signatures[0]?.some((byte) => byte !== 0));

  const batch = await connected.provider.signAllTransactions?.([legacyTx, new VersionedTransaction(v0Message)]);
  assert.equal(batch?.length, 2);

  const message = new TextEncoder().encode("unlock-test");
  const signedMsg = await connected.provider.signMessage?.(message);
  assert.ok(signedMsg);
  assert.equal(signedMsg.signature.length, 64);
  assert.ok(nacl.sign.detached.verify(message, signedMsg.signature, solflareKey.publicKey.toBytes()));

  // Account change and disconnect events bridge cleanly.
  const switchedKey = Keypair.generate().publicKey;
  let observedAccount: string | undefined;
  let observedDisconnect = false;
  connected.provider.on?.("accountChanged", (key) => { observedAccount = key?.toBase58(); });
  connected.provider.on?.("disconnect", () => { observedDisconnect = true; });
  solflare.emitChange([{
    address: switchedKey.toBase58(),
    publicKey: switchedKey.toBytes(),
    chains: ["solana:mainnet"],
    features: ["solana:signTransaction"],
  }]);
  assert.equal(observedAccount, switchedKey.toBase58());
  solflare.emitChange([]);
  assert.equal(observedDisconnect, true);

  await connected.provider.disconnect?.();
  assert.equal(solflare.wasDisconnected(), true);

  // Legacy Phantom fallback still connects cleanly when explicitly chosen.
  const legacyConnected = await connectDiscoveredWallet("legacy:phantom", registry);
  assert.ok(legacyConnected);
  assert.equal(legacyConnected.address, phantomKey.publicKey.toBase58());
  assert.equal(legacyConnected.name, "Phantom");

  unsubscribe();
  registry.dispose();
});

test("Falls back to window.solana when no Wallet Standard wallet is registered", async () => {
  const host = new MockWindow();
  const key = Keypair.generate();
  host.solana = makeLegacyProvider(key);
  const registry = createWalletRegistry(host);

  const connected = await connectDiscoveredWallet(undefined, registry);
  assert.ok(connected);
  assert.equal(connected.address, key.publicKey.toBase58());
  assert.equal(connected.name, "Solana Wallet");
  registry.dispose();
});
