import type { PublicKey } from "@solana/web3.js";
import { GENESIS_HASH } from "./gateway.ts";
import { MAINNET_GENESIS } from "./mainnet-rpc.ts";
import type { ConnectedWallet, WalletProvider, WalletTransaction } from "./publisher.ts";
import { isRecord, isUnknownArray } from "./validation.ts";

export interface WalletStandardAccount {
  readonly address: string;
  readonly publicKey: Uint8Array;
  readonly chains: readonly string[];
  readonly features: readonly string[];
  readonly label?: string;
  readonly icon?: string;
}

export interface WalletStandardWallet {
  readonly version?: string;
  readonly name: string;
  readonly icon?: string;
  readonly chains: readonly string[];
  readonly accounts: readonly WalletStandardAccount[];
  readonly features: Readonly<Record<string, unknown>>;
}

interface StandardConnectFeature {
  connect(input?: { silent?: boolean }): Promise<{ readonly accounts: readonly WalletStandardAccount[] }>;
}

interface StandardDisconnectFeature {
  disconnect(): Promise<void>;
}

interface StandardEventsFeature {
  on(event: "change", listener: (properties: { readonly accounts?: readonly WalletStandardAccount[] }) => void): () => void;
}

interface SolanaSignTransactionFeature {
  signTransaction(
    ...inputs: readonly { readonly account: WalletStandardAccount; readonly transaction: Uint8Array; readonly chain?: string }[]
  ): Promise<readonly { readonly signedTransaction: Uint8Array }[]>;
}

interface SolanaSignMessageFeature {
  signMessage(
    ...inputs: readonly { readonly account: WalletStandardAccount; readonly message: Uint8Array }[]
  ): Promise<readonly { readonly signature: Uint8Array }[]>;
}

export interface LegacyWalletProvider extends WalletProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  isBackpack?: boolean;
}

export interface WalletStandardHost {
  addEventListener?(type: string, listener: (event: Event) => void): void;
  removeEventListener?(type: string, listener: (event: Event) => void): void;
  dispatchEvent?(event: Event): boolean;
  phantom?: { solana?: LegacyWalletProvider };
  solflare?: LegacyWalletProvider;
  backpack?: { solana?: LegacyWalletProvider };
  solana?: LegacyWalletProvider;
}

export interface WalletOption {
  readonly id: string;
  readonly name: string;
  readonly icon?: string;
  readonly standard: boolean;
}

interface DiscoveredWallet extends WalletOption {
  connect(): Promise<ConnectedWallet>;
}

interface WalletRegistry {
  discover(): DiscoveredWallet[];
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function normalizeWalletName(name: string) {
  return name.trim().toLowerCase().replace(/\s+wallet$/i, "");
}

function isSolanaChain(chain: unknown): chain is string {
  return typeof chain === "string" && chain.startsWith("solana:");
}

function readFeature<T>(features: Readonly<Record<string, unknown>>, key: string, method: string): T | null {
  const value = features[key];
  return isRecord(value) && typeof value[method] === "function" ? value as T : null;
}

function isSolanaStandardWallet(candidate: unknown): candidate is WalletStandardWallet {
  if (!isRecord(candidate) || typeof candidate.name !== "string" || !candidate.name.trim()) return false;
  if (!isUnknownArray(candidate.chains) || !candidate.chains.some(isSolanaChain)) return false;
  if (!isRecord(candidate.features)) return false;
  return Boolean(
    readFeature<StandardConnectFeature>(candidate.features, "standard:connect", "connect")
    && readFeature<SolanaSignTransactionFeature>(candidate.features, "solana:signTransaction", "signTransaction"),
  );
}

function pickSolanaAccount(accounts: readonly WalletStandardAccount[]) {
  return accounts.find((account) => account.chains.some(isSolanaChain)) ?? accounts[0] ?? null;
}

function preferredSolanaChain(wallet: WalletStandardWallet, account: WalletStandardAccount) {
  const chains = account.chains.length ? account.chains : wallet.chains;
  if (GENESIS_HASH === MAINNET_GENESIS && chains.includes("solana:mainnet")) return "solana:mainnet";
  return undefined;
}

async function connectStandardWallet(wallet: WalletStandardWallet): Promise<ConnectedWallet> {
  const connectFeature = readFeature<StandardConnectFeature>(wallet.features, "standard:connect", "connect");
  const signTransactionFeature = readFeature<SolanaSignTransactionFeature>(
    wallet.features, "solana:signTransaction", "signTransaction",
  );
  if (!connectFeature || !signTransactionFeature) {
    throw new Error(`${wallet.name} does not support Solana transaction signing.`);
  }
  const disconnectFeature = readFeature<StandardDisconnectFeature>(wallet.features, "standard:disconnect", "disconnect");
  const eventsFeature = readFeature<StandardEventsFeature>(wallet.features, "standard:events", "on");
  const signMessageFeature = readFeature<SolanaSignMessageFeature>(wallet.features, "solana:signMessage", "signMessage");

  const [{ accounts }, { PublicKey, Transaction, VersionedTransaction }] = await Promise.all([
    connectFeature.connect(),
    import("@solana/web3.js"),
  ]);
  let currentAccount = pickSolanaAccount(accounts.length ? accounts : wallet.accounts);
  if (!currentAccount?.address) throw new Error(`${wallet.name} did not return a Solana address.`);
  const initialKey = new PublicKey(currentAccount.address);
  const address = initialKey.toBase58();

  const disconnectListeners = new Set<() => void>();
  const accountListeners = new Set<(key?: PublicKey | null) => void>();
  let unsubscribeEvents: (() => void) | undefined;

  function ensureEvents() {
    if (unsubscribeEvents || !eventsFeature) return;
    unsubscribeEvents = eventsFeature.on("change", ({ accounts: nextAccounts }) => {
      if (!nextAccounts) return;
      const next = pickSolanaAccount(nextAccounts);
      if (!next?.address) {
        currentAccount = null;
        provider.publicKey = null;
        for (const listener of disconnectListeners) listener();
        return;
      }
      if (next.address !== currentAccount?.address) {
        currentAccount = next;
        let nextKey: PublicKey | null = null;
        try { nextKey = new PublicKey(next.address); }
        catch { nextKey = null; }
        provider.publicKey = nextKey;
        for (const listener of accountListeners) listener(nextKey);
      }
    });
  }

  function serializeTransaction(transaction: WalletTransaction) {
    if (transaction instanceof Transaction) {
      return Uint8Array.from(transaction.serialize({ requireAllSignatures: false, verifySignatures: false }));
    }
    return transaction.serialize();
  }

  function deserializeTransaction<T extends WalletTransaction>(original: T, signed: Uint8Array): T {
    if (original instanceof Transaction) return Transaction.from(signed) as T;
    return VersionedTransaction.deserialize(signed) as T;
  }

  const provider: WalletProvider = {
    publicKey: initialKey,
    on(event, listener) {
      ensureEvents();
      if (event === "disconnect") disconnectListeners.add(listener as () => void);
      else accountListeners.add(listener as (key?: PublicKey | null) => void);
    },
    removeListener(event, listener) {
      if (event === "disconnect") disconnectListeners.delete(listener as () => void);
      else accountListeners.delete(listener as (key?: PublicKey | null) => void);
      if (!disconnectListeners.size && !accountListeners.size) {
        unsubscribeEvents?.();
        unsubscribeEvents = undefined;
      }
    },
    async disconnect() {
      unsubscribeEvents?.();
      unsubscribeEvents = undefined;
      currentAccount = null;
      provider.publicKey = null;
      await disconnectFeature?.disconnect();
    },
    async signTransaction<T extends WalletTransaction>(transaction: T): Promise<T> {
      if (!currentAccount) throw new Error("The wallet is disconnected. Reconnect before signing.");
      const chain = preferredSolanaChain(wallet, currentAccount);
      const outputs = await signTransactionFeature.signTransaction({
        account: currentAccount,
        transaction: serializeTransaction(transaction),
        ...(chain ? { chain } : {}),
      });
      const signed = outputs[0]?.signedTransaction;
      if (!(signed instanceof Uint8Array)) throw new Error(`${wallet.name} did not return a signed transaction.`);
      return deserializeTransaction(transaction, signed);
    },
    async signAllTransactions<T extends WalletTransaction>(transactions: T[]): Promise<T[]> {
      if (!currentAccount) throw new Error("The wallet is disconnected. Reconnect before signing.");
      if (!transactions.length) return [];
      const account = currentAccount;
      const chain = preferredSolanaChain(wallet, account);
      const outputs = await signTransactionFeature.signTransaction(
        ...transactions.map((transaction) => ({
          account,
          transaction: serializeTransaction(transaction),
          ...(chain ? { chain } : {}),
        })),
      );
      if (outputs.length !== transactions.length) {
        throw new Error(`${wallet.name} returned an unexpected number of signed transactions.`);
      }
      return transactions.map((transaction, index) => {
        const signed = outputs[index]?.signedTransaction;
        if (!(signed instanceof Uint8Array)) throw new Error(`${wallet.name} did not return a signed transaction.`);
        return deserializeTransaction(transaction, signed);
      });
    },
    ...(signMessageFeature ? {
      async signMessage(message: Uint8Array) {
        if (!currentAccount) throw new Error("The wallet is disconnected. Reconnect before signing.");
        const outputs = await signMessageFeature.signMessage({ account: currentAccount, message });
        const signature = outputs[0]?.signature;
        if (!(signature instanceof Uint8Array)) throw new Error(`${wallet.name} did not return a valid message signature.`);
        return { signature: Uint8Array.from(signature) };
      },
    } : {}),
  };

  return { provider, address, name: wallet.name };
}

function legacyWalletName(provider: LegacyWalletProvider, fallback: string) {
  if (provider.isPhantom) return "Phantom";
  if (provider.isSolflare) return "Solflare";
  if (provider.isBackpack) return "Backpack";
  return fallback;
}

async function connectLegacyProvider(provider: LegacyWalletProvider, name: string): Promise<ConnectedWallet> {
  if (!provider.connect || typeof provider.signTransaction !== "function") {
    throw new Error(`${name} does not support Solana wallet connections.`);
  }
  const result = await provider.connect();
  const address = result?.publicKey?.toString() ?? provider.publicKey?.toString();
  if (!address) throw new Error("Your wallet did not return a Solana address.");
  return { provider, address, name };
}

export function createWalletRegistry(host: WalletStandardHost): WalletRegistry {
  const registered = new Set<WalletStandardWallet>();
  const listeners = new Set<() => void>();

  function notify() {
    for (const listener of listeners) listener();
  }

  function register(...wallets: readonly unknown[]) {
    const added: WalletStandardWallet[] = [];
    for (const wallet of wallets) {
      if (!isSolanaStandardWallet(wallet) || registered.has(wallet)) continue;
      registered.add(wallet);
      added.push(wallet);
    }
    if (added.length) notify();
    return () => {
      let removed = false;
      for (const wallet of added) {
        if (registered.delete(wallet)) removed = true;
      }
      if (removed) notify();
    };
  }

  const registerApi = Object.freeze({ register });
  function onRegisterWallet(event: Event) {
    const callback = (event as CustomEvent<unknown>).detail;
    if (typeof callback !== "function") return;
    try { (callback as (api: typeof registerApi) => void)(registerApi); }
    catch { /* Ignore broken third-party wallet registration callbacks. */ }
  }

  host.addEventListener?.("wallet-standard:register-wallet", onRegisterWallet);
  try {
    if (typeof CustomEvent === "function") {
      host.dispatchEvent?.(new CustomEvent("wallet-standard:app-ready", {
        detail: registerApi,
        bubbles: false,
        cancelable: false,
        composed: false,
      }));
    }
  } catch { /* Non-DOM test hosts may omit CustomEvent dispatch. */ }

  function discover(): DiscoveredWallet[] {
    const options: DiscoveredWallet[] = [];
    const seenNames = new Set<string>();
    const seenIds = new Set<string>();

    for (const wallet of registered) {
      const normalized = normalizeWalletName(wallet.name);
      if (seenNames.has(normalized)) continue;
      seenNames.add(normalized);
      const id = `standard:${normalized}`;
      seenIds.add(id);
      options.push({
        id,
        name: wallet.name.trim(),
        ...(typeof wallet.icon === "string" && wallet.icon ? { icon: wallet.icon } : {}),
        standard: true,
        connect: () => connectStandardWallet(wallet),
      });
    }

    const legacyCandidates: readonly (readonly [LegacyWalletProvider | undefined, string])[] = [
      [host.phantom?.solana, "Phantom"],
      [host.solflare, "Solflare"],
      [host.backpack?.solana, "Backpack"],
      [host.solana, "Solana Wallet"],
    ];
    const seenProviders = new Set<LegacyWalletProvider>();
    for (const [provider, fallbackName] of legacyCandidates) {
      if (!provider || seenProviders.has(provider)) continue;
      if (typeof provider.connect !== "function" || typeof provider.signTransaction !== "function") continue;
      seenProviders.add(provider);
      const name = legacyWalletName(provider, fallbackName);
      const normalized = normalizeWalletName(name);
      if (seenNames.has(normalized)) continue;
      seenNames.add(normalized);
      const id = `legacy:${normalized}`;
      if (seenIds.has(id)) continue;
      seenIds.add(id);
      options.push({
        id,
        name,
        standard: false,
        connect: () => connectLegacyProvider(provider, name),
      });
    }

    return options;
  }

  return {
    discover,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      host.removeEventListener?.("wallet-standard:register-wallet", onRegisterWallet);
      listeners.clear();
      registered.clear();
    },
  };
}

let browserRegistry: WalletRegistry | undefined;

function getBrowserRegistry(): WalletRegistry | null {
  if (typeof window === "undefined") return null;
  browserRegistry ??= createWalletRegistry(window);
  return browserRegistry;
}

export function discoverWallets(): WalletOption[] {
  const registry = getBrowserRegistry();
  if (!registry) return [];
  return registry.discover().map(({ id, name, icon, standard }) => ({
    id, name, standard, ...(icon ? { icon } : {}),
  }));
}

export function subscribeWallets(listener: () => void): () => void {
  const registry = getBrowserRegistry();
  return registry ? registry.subscribe(listener) : () => {};
}

export async function connectDiscoveredWallet(walletId?: string, registry = getBrowserRegistry()): Promise<ConnectedWallet | null> {
  if (!registry) return null;
  const available = registry.discover();
  if (!available.length) return null;
  const chosen = walletId ? available.find((wallet) => wallet.id === walletId) : available[0];
  if (!chosen) throw new Error("The selected Solana wallet is no longer available.");
  return chosen.connect();
}
