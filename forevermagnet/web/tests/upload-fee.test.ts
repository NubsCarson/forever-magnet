import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { utils } from "@coral-xyz/anchor";
import { FEATURE_PROGRAM_ID } from "@iqlabs-official/solana-sdk/constants";
import { IQ_IDL, PROGRAM_ID } from "@iqlabs-official/solana-sdk/contract";
import type { WalletSigner } from "@iqlabs-official/solana-sdk/utils";
import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { Buffer } from "buffer";
import type { ArchiveCodec } from "../app/archive-codec.ts";
import type { ArchivePublishSession, ConnectedWallet } from "../app/publisher.ts";
import { directInfo, torrentWithWebSeed } from "../app/metainfo.ts";

delete process.env.IQ_TX_PROFILE;
process.env.VITE_FM_STREAMED_WEB_SEEDS = "1";
process.env.VITE_FM_SERVICE_FEE_RECIPIENT = Keypair.generate().publicKey.toBase58();
process.env.VITE_FM_GENESIS_HASH = Keypair.generate().publicKey.toBase58();
process.env.VITE_FM_GATEWAY_URL = "http://127.0.0.1:4173";

const { catalogReference, catalogSigner, indexReference } = await import("../app/catalog.ts");
const { archiveObjects, BLOCK_SIZE, directFeeFinalizer, planForFeeReview, prepareArchive, writeArchiveObjects } =
  await import("../app/publisher.ts");
const { downloadChainFile, isSolanaSignature, readArchiveManifest } = await import("../app/chain-archive.ts");
const { completeArchiveUpload, fundAndPublish, pendingArchive, quoteUpload, recoverUpload } = await import("../app/upload-fee.ts");
const {
  calculateUploadFeeLamports,
  DEFAULT_SERVICE_FEE_RECIPIENT,
  paidUploadKey,
  resolveCliUploadFee,
  uploadFeeRecipient,
} = await import("../app/upload-fee-config.ts");

function makeLocalSigner(keypair: Keypair): WalletSigner {
  return {
    publicKey: keypair.publicKey,
    async signTransaction(transaction) {
      if (transaction instanceof Transaction) transaction.partialSign(keypair);
      else transaction.sign([keypair]);
      return transaction;
    },
    async signAllTransactions(transactions) {
      return Promise.all(transactions.map((tx) => this.signTransaction(tx)));
    },
  };
}

function makeFinalizerTx(payer: PublicKey) {
  const finalizer = IQ_IDL.instructions.find(({ name }) => name === "user_inventory_code_in");
  assert.ok(finalizer, "Expected user_inventory_code_in in IQ IDL");
  const tx = new Transaction({
    feePayer: payer,
    recentBlockhash: Keypair.generate().publicKey.toBase58(),
  });
  tx.add(new TransactionInstruction({
    programId: PROGRAM_ID,
    keys: [{ pubkey: payer, isSigner: true, isWritable: true }],
    data: Buffer.from(finalizer.discriminator),
  }));
  return tx;
}

test("calculateUploadFeeLamports matches 0.005 SOL / MiB rounded up", () => {
  assert.equal(calculateUploadFeeLamports(1), 5);
  assert.equal(calculateUploadFeeLamports(512 * 1024 + 1), 2_500_005);
  assert.equal(calculateUploadFeeLamports(1024 * 1024), 5_000_000);
  assert.equal(calculateUploadFeeLamports(1024 * 1024 * 1024), 5_120_000_000);
  assert.throws(() => calculateUploadFeeLamports(0), /positive/);
  assert.throws(() => calculateUploadFeeLamports(-1), /positive/);
  assert.throws(() => calculateUploadFeeLamports(1.5), /positive/);
});

test("resolveCliUploadFee defaults to USA treasury at 0.005 SOL/MiB and honors --no-fee / FM_NO_FEE", () => {
  assert.deepEqual(resolveCliUploadFee(1024 * 1024, { env: {} }), {
    recipient: DEFAULT_SERVICE_FEE_RECIPIENT,
    lamports: 5_000_000,
  });
  // Blank env entries must not silently bypass the default fee.
  assert.deepEqual(resolveCliUploadFee(512 * 1024 + 1, {
    env: { VITE_FM_SERVICE_FEE_RECIPIENT: "", FM_SERVICE_FEE_RECIPIENT: "   " },
  }), {
    recipient: DEFAULT_SERVICE_FEE_RECIPIENT,
    lamports: 2_500_005,
  });
  // Custom recipient override still uses 0.005 SOL / MiB.
  const custom = Keypair.generate().publicKey.toBase58();
  assert.deepEqual(resolveCliUploadFee(1024 * 1024, {
    env: { FM_SERVICE_FEE_RECIPIENT: custom },
  }), {
    recipient: custom,
    lamports: 5_000_000,
  });
  // Explicit --no-fee opt-out disables the fee.
  assert.equal(resolveCliUploadFee(1024 * 1024, { noFee: true, env: {} }), null);
  assert.equal(resolveCliUploadFee(1024 * 1024, { noFee: true, env: { FM_SERVICE_FEE_RECIPIENT: custom } }), null);
  // Explicit FM_NO_FEE=1 / true env opt-out disables the fee.
  assert.equal(resolveCliUploadFee(1024 * 1024, { env: { FM_NO_FEE: "1" } }), null);
  assert.equal(resolveCliUploadFee(1024 * 1024, { env: { FM_NO_FEE: "true" } }), null);
  assert.equal(resolveCliUploadFee(1024 * 1024, { env: { FM_NO_FEE: "YES" } }), null);
  assert.notEqual(resolveCliUploadFee(1024 * 1024, { env: { FM_NO_FEE: "0" } }), null);
});

test("CLI finalization attaches atomic SystemProgram.transfer when charged and omits it with --no-fee", async () => {
  const payer = Keypair.generate();
  const signer = makeLocalSigner(payer);
  const infoHash = "a".repeat(40);
  const expectedCatalog = await catalogReference(infoHash);
  const expectedBoard = await indexReference("forever-magnet:board:v1");

  // Charged path (default)
  const fee = resolveCliUploadFee(512 * 1024 + 1, { env: {} });
  assert.ok(fee);
  const chargedWriter = await catalogSigner(signer, infoHash, await directFeeFinalizer(signer, fee));
  const chargedTx = await chargedWriter.signTransaction(makeFinalizerTx(payer.publicKey));
  assert.ok(chargedTx instanceof Transaction);
  assert.equal(chargedTx.instructions.length, 2);
  const [finalizeIx, feeIx] = chargedTx.instructions;
  assert.ok(finalizeIx && feeIx);
  assert.ok(finalizeIx.keys.some(({ pubkey }) => pubkey.equals(expectedCatalog)));
  assert.ok(finalizeIx.keys.some(({ pubkey }) => pubkey.equals(expectedBoard)));
  assert.ok(feeIx.programId.equals(SystemProgram.programId));
  assert.equal(feeIx.keys[0]?.pubkey.toBase58(), payer.publicKey.toBase58());
  assert.equal(feeIx.keys[1]?.pubkey.toBase58(), DEFAULT_SERVICE_FEE_RECIPIENT);
  assert.equal(feeIx.data.readUInt32LE(0), 2); // SystemProgram transfer discriminator
  assert.equal(feeIx.data.readBigUInt64LE(4), 2_500_005n);
  assert.ok(chargedTx.signature, "Charged finalization transaction must be signed");

  // --no-fee path
  const noFee = resolveCliUploadFee(512 * 1024 + 1, { noFee: true, env: {} });
  assert.equal(noFee, null);
  const freeWriter = await catalogSigner(signer, infoHash);
  const freeTx = await freeWriter.signTransaction(makeFinalizerTx(payer.publicKey));
  assert.ok(freeTx instanceof Transaction);
  assert.equal(freeTx.instructions.length, 1);
  assert.ok(freeTx.instructions.every(({ programId }) => !programId.equals(SystemProgram.programId)));
  assert.ok(freeTx.instructions[0]?.keys.some(({ pubkey }) => pubkey.equals(expectedCatalog)));
  assert.ok(freeTx.instructions[0]?.keys.some(({ pubkey }) => pubkey.equals(expectedBoard)));
  assert.ok(freeTx.signature, "No-fee finalization transaction must still be signed");
});

test("directFeeFinalizer rejects invalid, self, or system recipients", async () => {
  const payer = Keypair.generate();
  const signer = makeLocalSigner(payer);
  await assert.rejects(directFeeFinalizer(signer, { recipient: "bad-key", lamports: 5_000_000 }), /valid Solana public key/);
  await assert.rejects(directFeeFinalizer(signer, { recipient: payer.publicKey.toBase58(), lamports: 5_000_000 }), /differ/);
  await assert.rejects(
    directFeeFinalizer(signer, { recipient: SystemProgram.programId.toBase58(), lamports: 5_000_000 }),
    /differ/,
  );
  await assert.rejects(directFeeFinalizer(signer, { recipient: DEFAULT_SERVICE_FEE_RECIPIENT, lamports: 0 }), /positive/);
});

test("CLI --help documents --no-fee and omits removed workspace commands", () => {
  const scriptPath = fileURLToPath(new URL("../scripts/forever-magnet.ts", import.meta.url));
  const output = execFileSync(process.execPath, ["--import", "tsx", scriptPath, "--help"], { encoding: "utf8" });
  assert.match(output, /--no-fee/);
  assert.match(output, /FM_NO_FEE=1/);
  assert.match(output, /USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7/);
  assert.doesNotMatch(output, /\bworkspace\b/i);
});

test('Upload and download a converted torrent (spec/archive/index.md, "A web seed preserves the info dictionary and serves the verified original bytes")', async () => {
  const block = new Uint8Array(BLOCK_SIZE).fill(43);
  const tail = Uint8Array.of(5, 4, 3);
  const file = new File([block, block, tail], "payload.bin");
  const info = directInfo("original.bin", file.size,
    [Buffer.concat([block, block]), tail].map(piece => ({ sha1: bytesToHex(sha1(piece)) })), 2 * BLOCK_SIZE);
  const metainfo = new Blob([torrentWithWebSeed(info, [])]);
  const signal = new AbortController().signal;
  const plan = await prepareArchive(file, { signal, metainfo });
  const objects = new Map<string, Buffer>();
  const written: { bytes: number; filename: string; filetype: string }[] = [];
  const id = await writeArchiveObjects(plan, async (bytes, index, metadata) => {
    assert.equal(index, written.length);
    const receipt = utils.bytes.bs58.encode(Buffer.alloc(64, 128 + index));
    objects.set(receipt, bytes);
    written.push({ bytes: bytes.length, ...metadata });
    return receipt;
  }, signal);
  assert.equal(plan.objectCount, 6);
  assert.deepEqual(written, archiveObjects(plan));
  assert.deepEqual(written.map(object => object.filename), [
    "forever-magnet-block-0", "forever-magnet-block-2", "forever-magnet-torrent-info",
    "forever-magnet-index.json", "forever-magnet-index.json", "iqgit-blob:forever-magnet-manifest.json",
  ]);
  assert.equal(written.at(-1)?.filetype, "application/octet-stream");
  const previous = globalThis.fetch;
  try {
    globalThis.fetch = async input => {
      const url = new URL(String(input));
      assert.equal(url.origin, "http://127.0.0.1:4173");
      const signature = url.pathname.slice("/data/".length);
      const data = objects.get(signature);
      assert.ok(data);
      return Response.json({ signature, data: data.toString("base64") });
    };
    const archive = await readArchiveManifest({ isSignature: isSolanaSignature, read: async () => null },
      id, objects.get(id)!, signal);
    assert.equal(archive.info_hash, bytesToHex(sha1(info)));
    assert.deepEqual(archive.infoBytes, info);
    const payload = await downloadChainFile(archive, archive.files[0]!, { signal });
    assert.deepEqual(await payload.arrayBuffer(), await file.arrayBuffer());
  } finally {
    globalThis.fetch = previous;
  }
  const stop = new AbortController();
  const saved: number[] = [];
  await assert.rejects(writeArchiveObjects(plan, async (_bytes, index) => {
    saved.push(index);
    stop.abort();
    return id;
  }, stop.signal), { name: "AbortError" });
  assert.deepEqual(saved, [0]);
});

test('Recover a paid browser upload and check finalized txv1 history (spec/archive/index.md, "The browser collects one disclosed archive fee")', async () => {
  const owner = Keypair.generate();
  const unlockSignature = new Uint8Array(64).fill(7);
  const burner = Keypair.fromSeed(sha256(unlockSignature));
  const wallet: ConnectedWallet = {
    name: "Test Wallet",
    address: owner.publicKey.toBase58(),
    provider: {
      publicKey: owner.publicKey,
      signTransaction: async (tx) => tx,
      signMessage: async () => ({ signature: unlockSignature }),
    },
  };

  const store = new Map<string, string>();
  const storage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
    removeItem: (key: string) => { store.delete(key); },
  };
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, "location", {
    value: { hostname: "127.0.0.1", origin: "http://127.0.0.1:4173", protocol: "http:" },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, "navigator", {
    value: { locks: { request: async (_name: string, _opts: unknown, cb: () => Promise<unknown>) => cb() } },
    configurable: true,
    writable: true,
  });

  try {
    const signal = new AbortController().signal;
    const codec: ArchiveCodec = {
      openEncoder: () => ({ encode: async bytes => ({ codec: 1, bytes: Uint8Array.from(deflateRawSync(bytes)) }), close() {} }),
      openDecoder: () => ({ decode: async block => Uint8Array.from(inflateRawSync(block.bytes)), close() {} }),
    };
    const block = new Uint8Array(BLOCK_SIZE).fill(55);
    const file = new File([block, block, Uint8Array.of(1, 2, 3)], "draft.bin");
    const prepared = await prepareArchive(file, { signal, codec });
    assert.ok(prepared.streamSeed);
    const streamId = `${prepared.infoHash}:${prepared.sha256}:site-chunks-v1`;
    const rpc = {
      rpcEndpoint: "http://127.0.0.1:4173",
      getAccountInfo: async () => ({ owner: new PublicKey(FEATURE_PROGRAM_ID), data: Buffer.from([1]) }),
      getMultipleAccountsInfo: async () => [null, null, null, null],
      getMinimumBalanceForRentExemption: async () => 1_000,
      getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 120 }),
      getFeeForMessage: async () => ({ value: 5_000 }),
      getBalance: async () => 0,
    } as unknown as Connection;
    const fresh = await quoteUpload(rpc, wallet, streamId, file.size, archiveObjects(prepared), signal, null);
    assert.equal(fresh.payloadTxVersion, "v1");
    assert.equal(fresh.fundingLamports, calculateUploadFeeLamports(file.size) + 12_605_000);
    const legacyManifest = JSON.stringify({
      version: 3, name: file.name, mime: "application/octet-stream", bytes: file.size, sha256: prepared.sha256,
      pieces: prepared.blocks.map(({ sha1, sha256 }) => ({ sha1, sha256, codec: 1 })),
    });
    const archive = `${prepared.infoHash}:${bytesToHex(sha256(Buffer.from(legacyManifest)))}:browser-only`;
    const key = paidUploadKey(wallet);
    const saved = {
      archive, appFeeLamports: calculateUploadFeeLamports(file.size), fundingLamports: 18_765_000,
      retainedRentLamports: 8_000, recipient: uploadFeeRecipient, burner: burner.publicKey.toBase58(),
      funded: true, seededManifest: true, receipts: ["4".repeat(88)],
    };
    store.set(key, JSON.stringify(saved));
    const pending = pendingArchive(wallet);
    assert.equal(pendingArchive({ ...wallet, address: Keypair.generate().publicKey.toBase58() }), null);
    const resumed = await planForFeeReview(prepared, file, null, pending?.archive, signal);
    assert.equal(resumed.streamSeed, undefined);
    assert.equal(resumed.objectCount, 4);
    const quote = await quoteUpload(rpc, wallet, archive, file.size, archiveObjects(resumed), signal, pending);
    assert.equal(quote.fundingLamports, saved.fundingLamports);
    assert.equal(quote.payloadTxVersion, undefined);
    const session: ArchivePublishSession = {};
    const resume = () => fundAndPublish(rpc, wallet, makeLocalSigner(owner), archive, quote, session, signal, async upload => {
      assert.equal(upload.payloadProfile.version, "legacy");
      assert.deepEqual(upload.receipts, saved.receipts);
      const written: string[] = [];
      await writeArchiveObjects(resumed, async (_bytes, index, { filename }) => {
        written.push(filename);
        return upload.receipts[index] ?? "5".repeat(88);
      }, signal, upload);
      assert.deepEqual(written, ["forever-magnet-block-0", "forever-magnet-block-1", "forever-magnet-block-2", "forever-magnet-manifest.json"]);
      throw new Error("Verification interrupted");
    });
    await assert.rejects(resume(), /Verification interrupted/);
    await completeArchiveUpload(wallet, session, signal);
    assert.deepEqual(JSON.parse(store.get(key)!), saved);
    wallet.provider.publicKey = Keypair.generate().publicKey;
    await assert.rejects(resume(), /account changed/);
    wallet.provider.publicKey = owner.publicKey;
    store.delete(key);
    await assert.rejects(resume(), /no longer matches/);
    assert.equal(store.has(key), false);
    await assert.rejects(quoteUpload(rpc, wallet, archive, file.size, archiveObjects(resumed), signal, pending), /pending upload changed/);
    const replacement = { ...saved, journalId: crypto.randomUUID() };
    store.set(key, JSON.stringify(replacement));
    await assert.rejects(recoverUpload(rpc, wallet, session, signal, pending), /pending upload changed/);
    assert.deepEqual(JSON.parse(store.get(key)!), replacement);
    store.set(key, JSON.stringify({ ...saved, funded: "false" }));
    assert.throws(() => pendingArchive(wallet), /invalid/);
    assert.equal(JSON.parse(store.get(key)!).funded, "false");
    await assert.rejects(planForFeeReview(prepared, file, null, archive.replace(/^[^:]+/, "f".repeat(40)), signal), /original file/);
    assert.ok((await planForFeeReview(resumed, file, null, undefined, signal)).streamSeed);
    const seen: Array<{ sig: string; opts: unknown }> = [];
    const runRecovery = async (sig: string, reply: { meta: { err: unknown } | null } | null, cancel = false) => {
      const control = new AbortController();
      const key = paidUploadKey(wallet);
      store.set(key, JSON.stringify({
        appFeeLamports: 5_000_000,
        fundingLamports: 0,
        retainedRentLamports: 0,
        recipient: DEFAULT_SERVICE_FEE_RECIPIENT,
        archive: "test-archive",
        burner: burner.publicKey.toBase58(),
        funded: true,
        final: {
          signature: sig,
          raw: "",
          blockhash: Keypair.generate().publicKey.toBase58(),
          lastValidBlockHeight: 10,
        },
        receipts: [],
      }));
      const connection = {
        getSignatureStatuses: async () => ({ value: [null] }),
        getBlockHeight: async () => 11,
        getTransaction: async (signature: string, opts?: unknown) => {
          seen.push({ sig: signature, opts });
          if (cancel) control.abort();
          return reply;
        },
        getBalance: async () => 0,
        getLatestBlockhashAndContext: async () => ({
          context: { slot: 100 },
          value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 200 },
        }),
        getFeeForMessage: async () => ({ value: 5_000 }),
      } as unknown as Connection;
      return recoverUpload(connection, wallet, { started: true }, control.signal);
    };

    assert.equal(await runRecovery("sig-txv1-ok", { meta: { err: null } }), "sig-txv1-ok");
    assert.equal(await runRecovery("sig-txv1-err", { meta: { err: { InstructionError: [0, "Custom"] } } }), undefined);
    assert.deepEqual(seen, [
      { sig: "sig-txv1-ok", opts: { commitment: "finalized", maxSupportedTransactionVersion: 1 } },
      { sig: "sig-txv1-err", opts: { commitment: "finalized", maxSupportedTransactionVersion: 1 } },
    ]);
    await assert.rejects(runRecovery("sig-aborted", { meta: { err: null } }, true), { name: "AbortError" });
    assert.equal(JSON.parse(store.get(key)!).final.signature, "sig-aborted");
  } finally {
    if (prevStorage) Object.defineProperty(globalThis, "localStorage", prevStorage);
    else delete (globalThis as Record<string, unknown>).localStorage;
    if (prevLocation) Object.defineProperty(globalThis, "location", prevLocation);
    else delete (globalThis as Record<string, unknown>).location;
    if (prevNavigator) Object.defineProperty(globalThis, "navigator", prevNavigator);
    else delete (globalThis as Record<string, unknown>).navigator;
  }
});

test("no web app source files hardcode maxSupportedTransactionVersion: 0", async () => {
  const appDir = fileURLToPath(new URL("../app", import.meta.url));
  const entries = await readdir(appDir);
  const tsFiles = entries.filter((f) => f.endsWith(".ts") || f.endsWith(".tsx"));
  assert.ok(tsFiles.length > 0);
  for (const file of tsFiles) {
    const text = await readFile(path.join(appDir, file), "utf8");
    assert.doesNotMatch(text, /maxSupportedTransactionVersion\s*:\s*0\b/, `Found txv0 hardcode in ${file}`);
  }
});
