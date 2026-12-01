import type { ChainArchive } from "../app/chain-archive.ts";
import type { ArchiveInput } from "../app/gateway.ts";
import type { ConnectedWallet, WalletTransaction } from "../app/publisher.ts";
import { errorMessage, isByte, isUnknownArray } from "../app/validation.ts";
import { openAsBlob } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { openArchiveCodec } from "../app/archive-codec.ts";

const help = `Forever Magnet over Solana RPC

  find INFOHASH_OR_LINK                   Find a verified archive summary
  find --torrent FILE                      Search with a local v1 .torrent
  download INFOHASH_OR_LINK --out FILE     Verify and write one file
  publish FILE [--torrent FILE]            Prepare, quote fee, and check for an existing archive
  list ARCHIVE_SIGNATURE                   Check or list a legacy archive by infohash

  --rpc URL         Live RPC, default http://127.0.0.1:19109
  --ws URL          Optional confirmation socket, default local Surfpool socket
  --archive-rpc URL Optional indexed archive RPC on the same network
  --genesis HASH    Expected network genesis hash, required for writes
  --wallet PATH     Local Solana keypair JSON, required with --send
  --send            Submit the requested write
  --another-copy    Allow publishing a second verified copy
  --no-fee          Opt out of the 0.005 SOL / MiB Forever Magnet service fee (or set FM_NO_FEE=1)
  --streamed-web-seed  Add a web seed for files over 512 KiB with a compatible gateway
  --entry NAME      Select a file from a multi-file archive
  --codec PATH      Override the generated WASM codec file

By default, publish --send includes the 0.005 SOL / MiB (5,000,000 lamports/MiB) atomic Forever Magnet fee
to USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7 on finalization. Pass --no-fee or set FM_NO_FEE=1 for local dev.
By default, files over 512 KiB are published for browser and CLI downloads.
The commands also read their VITE_FM_* connection settings from the environment.`;

function show(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

function summary({ signature, info_hash, name, bytes, sha256, files }: ChainArchive) {
  return { signature, infoHash: info_hash, name, bytes, sha256, files: files.map(({ name, bytes }) => ({ name, bytes })) };
}

function openLocalCodec(path?: string) {
  const codec = path ? pathToFileURL(resolve(path)) : new URL("../public/forevermagnet-codec.wasm.gz", import.meta.url);
  return openArchiveCodec(async () => Uint8Array.from(await readFile(codec)));
}

async function openWallet(path: string | undefined, genesis: string): Promise<ConnectedWallet> {
  if (!genesis || !path) throw new Error("Give --genesis and --wallet to authorize a write on the selected network.");
  const { Keypair, Transaction } = await import("@solana/web3.js");
  let key;
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isUnknownArray(raw) || raw.length !== 64 || !raw.every(isByte)) {
      throw new Error();
    }
    key = Keypair.fromSecretKey(Uint8Array.from(raw));
  } catch {
    throw new Error("Could not open a valid local Solana keypair file.");
  }
  return {
    address: key.publicKey.toBase58(),
    localKeypair: key,
    provider: {
      publicKey: key.publicKey,
      async signTransaction<T extends WalletTransaction>(tx: T) {
        if (tx instanceof Transaction) tx.partialSign(key);
        else tx.sign([key]);
        return tx;
      },
    },
  };
}

async function main() {
  const { positionals: [command, ...args], values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean" }, rpc: { type: "string" }, ws: { type: "string" },
      "archive-rpc": { type: "string" }, genesis: { type: "string" },
      wallet: { type: "string" }, send: { type: "boolean" }, "another-copy": { type: "boolean" },
      "no-fee": { type: "boolean" }, "streamed-web-seed": { type: "boolean" },
      torrent: { type: "string" }, out: { type: "string" }, entry: { type: "string" },
      codec: { type: "string" },
    },
  });
  if (!command || values.help) {
    console.log(help);
    return;
  }
  const rpc = values.rpc ?? process.env.VITE_FM_RPC_URL ?? "http://127.0.0.1:19109";
  process.env.VITE_FM_RPC_URL = rpc;
  process.env.VITE_FM_RPC_WS_URL = values.ws ?? process.env.VITE_FM_RPC_WS_URL ??
    (rpc === "http://127.0.0.1:19109" ? "ws://127.0.0.1:19110" : "");
  if (values["streamed-web-seed"]) process.env.VITE_FM_STREAMED_WEB_SEEDS = "1";
  for (const [option, key] of [
    ["archive-rpc", "VITE_FM_HISTORY_RPC_URL"], ["genesis", "VITE_FM_GENESIS_HASH"],
  ] as const) {
    const value = values[option];
    if (value !== undefined) process.env[key] = value;
  }
  const cancel = new AbortController();
  process.once("SIGINT", () => cancel.abort(new Error("Canceled. Check any submitted transaction before retrying.")));
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(600_000)]);
  const codec = openLocalCodec(values.codec);
  const [{ findCatalogArchive }, { loadChainArchive, downloadChainFile, OBJECT_LIMIT },
    { parseArchiveInput, GENESIS_HASH }, { torrentFileInfoHash }] = await Promise.all([
    import("../app/catalog.ts"), import("../app/chain-archive.ts"), import("../app/gateway.ts"), import("../app/metainfo.ts"),
  ]);
  async function find(input: string | undefined, torrent: string | undefined) {
    const parsed: ArchiveInput = torrent ? { kind: "catalog", infoHash: await torrentFileInfoHash(await openAsBlob(torrent), signal) }
      : parseArchiveInput(input);
    if (parsed.kind === "catalog") return findCatalogArchive(parsed.infoHash, signal, { codec });
    if (parsed.kind !== "archive") throw new Error("Supply a v1 magnet, local .torrent, or Forever Magnet archive link.");
    const archive = await loadChainArchive(parsed.id, signal, codec);
    if (parsed.expectedHash && parsed.expectedHash !== archive.info_hash) {
      throw new Error("The magnet does not match the archive’s infohash.");
    }
    return { archive, incomplete: false };
  }

  if (command === "find" || command === "download") {
    const { archive, incomplete } = await find(args[0], values.torrent);
    if (command === "find") {
      show({ archive: archive ? summary(archive) : null, incomplete });
      return;
    }
    if (!archive) throw new Error("No verified archive was found in the configured RPC history.");
    if (!values.out) throw new Error("Choose an output file with --out.");
    const entry = values.entry ? archive.files.find(({ name }) => name === values.entry)
      : archive.singleFile ? archive.files[0] : null;
    if (!entry) throw new Error("Choose a file name from the archive’s find output with --entry.");
    const blob = await downloadChainFile(archive, entry, { signal, codec });
    await writeFile(values.out, Buffer.from(await blob.arrayBuffer()), { flag: "wx" });
    show({ archive: archive.signature, file: entry.name, bytes: blob.size, output: resolve(values.out) });
    return;
  }

  if (command === "publish" || command === "list") {
    const [{ MAX_FILE_BYTES, prepareArchive, publishArchive, publishCatalogPointer }, { resolveCliUploadFee }] = await Promise.all([
      import("../app/publisher.ts"), import("../app/upload-fee-config.ts"),
    ]);
    if (command === "list") {
      const archive = await loadChainArchive(args[0], signal, codec);
      const match = await findCatalogArchive(archive.info_hash, signal, { prepared: archive, codec });
      if (values.send && match.incomplete) throw new Error("The catalog could not be checked before listing.");
      if (values.send && !match.archive) {
        await publishCatalogPointer(archive, await openWallet(values.wallet, GENESIS_HASH), signal);
      }
      show({ archive: summary(archive), existing: match.archive?.signature ?? null,
        incomplete: match.incomplete, listed: Boolean(values.send && !match.archive) });
      return;
    }
    if (!args[0]) throw new Error("Choose a local payload file to publish.");
    const payload = await openAsBlob(args[0]);
    if (!payload.size) throw new Error("Choose a nonempty file.");
    if (payload.size > MAX_FILE_BYTES) throw new Error("This file exceeds the archive block limit.");
    // Snapshot the input once so packing and verification read exactly the same bytes.
    const file = new File([await payload.arrayBuffer()], basename(args[0]), { type: "application/octet-stream" });
    const torrent = values.torrent ? await openAsBlob(values.torrent) : undefined;
    const plan = await prepareArchive(file, { signal, codec, ...(torrent ? { metainfo: torrent } : {}) });
    const directFee = resolveCliUploadFee(plan.bytes, { noFee: Boolean(values["no-fee"]), env: process.env });
    const match = await findCatalogArchive(plan.infoHash, signal, { prepared: plan, codec });
    const webSeed = plan.streamSeed ? "streamed" : plan.bytes <= OBJECT_LIMIT ? "single-object" : null;
    if (!values.send || (match.archive && !values["another-copy"])) {
      show({ name: plan.name, bytes: plan.bytes, infoHash: plan.infoHash, objects: plan.objectCount, webSeed,
        appFeeLamports: directFee?.lamports ?? 0, feeRecipient: directFee?.recipient ?? null,
        existing: match.archive ? summary(match.archive) : null, incomplete: match.incomplete, sent: false });
      return;
    }
    if (match.incomplete) throw new Error("The catalog could not be checked before publishing.");
    const id = await publishArchive(plan, await openWallet(values.wallet, GENESIS_HASH), [], signal, () => {},
      null, undefined, directFee);
    const archive = await loadChainArchive(id, signal, codec);
    if (archive.sha256 !== plan.sha256 || archive.bytes !== plan.bytes || archive.info_hash !== plan.infoHash) {
      throw new Error("The published archive differs from the prepared file.");
    }
    show({ archive: summary(archive), webSeed, appFeeLamports: directFee?.lamports ?? 0,
      feeRecipient: directFee?.recipient ?? null, sent: true });
    return;
  }

  throw new Error("Unknown command. Run with --help for usage.");
}

try { await main(); }
catch (error) {
  console.error(errorMessage(error));
  process.exitCode = 1;
}
