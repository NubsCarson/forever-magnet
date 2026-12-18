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
  publish FILE --single-session            Inscribe as ONE txv1 session (15k CU + /tpu/blast) and publish v7 catalog manifest
  link-existing --sig SIG [--file FILE]    Catalog an existing IQ Code-In inscription as a v7 archive (1 TX, 0 re-upload)
  list ARCHIVE_SIGNATURE                   Check or list a legacy archive by infohash

  --rpc URL         Live RPC, default http://127.0.0.1:19109
  --ws URL          Optional confirmation socket, default local Surfpool socket
  --archive-rpc URL Optional indexed archive RPC on the same network
  --gateway URL     IQ Gateway URL (Mainnet default https://gateway.solanainternet.com)
  --tpu-relay URL   Opt-in /tpu/blast URL (defaults to <gateway>/tpu/blast on gateway.solanainternet.com; pass "off" to disable)
  --genesis HASH    Expected network genesis hash, required for writes
  --wallet PATH     Local Solana keypair JSON, required with --send
  --send            Submit the requested write
  --another-copy    Allow publishing a second verified copy
  --no-fee          Opt out of the 0.005 SOL / MiB Forever Magnet service fee (or set FM_NO_FEE=1)
  --streamed-web-seed  Add a web seed for files over 512 KiB with a compatible gateway
  --single-session  Inscribe payload as one txv1 session and reference it from a v7 manifest
  --sig SIG         Existing IQ Code-In transaction signature (for link-existing)
  --file PATH       Local payload file (for link-existing; if omitted, fetched from gateway /media/<sig>)
  --name NAME       Display filename for v7 manifest
  --mime TYPE       MIME type for v7 manifest (default application/octet-stream)
  --category CAT    Optional category metadata for v7 manifest
  --description TXT Optional summary/description metadata for v7 manifest
  --url URL         Optional reference URL for v7 manifest
  --soltube ID      Optional soltube reference for v7 manifest
  --encoding ENC    Optional encoding hint for v7 manifest
  --entry NAME      Select a file from a multi-file archive
  --codec PATH      Override the generated WASM codec file

By default, publish --send includes the 0.005 SOL / MiB (5,000,000 lamports/MiB) atomic Forever Magnet fee
to USA8NNstrV9SpjqhGXpnPJNhEJsRF835LbFCZtbb5u7 on finalization. Pass --no-fee or set FM_NO_FEE=1 for local dev.
Holders of $WEIGHTS (9vv3fTog9tHyUV14QyxoRf1zT8WaerH7pLfCbYj6pump) receive 50% off at 100k+ and 0 SOL at 1M+.
By default, files over 512 KiB are published for browser and CLI downloads.
The commands also read their VITE_FM_* connection settings from the environment.`;

function show(value: unknown) {
  console.log(JSON.stringify(value, null, 2));
}

function summary({ signature, info_hash, name, bytes, sha256, files, singleSession }: ChainArchive) {
  return {
    signature,
    infoHash: info_hash,
    name,
    bytes,
    sha256,
    ...(singleSession ? { sourceSig: singleSession.sourceSig, ...(singleSession.category ? { category: singleSession.category } : {}), ...(singleSession.summary ? { summary: singleSession.summary } : {}) } : {}),
    files: files.map(({ name, bytes }) => ({ name, bytes })),
  };
}

function openLocalCodec(path?: string) {
  const codec = path ? pathToFileURL(resolve(path)) : new URL("../public/forevermagnet-codec.wasm.gz", import.meta.url);
  return openArchiveCodec(async () => Uint8Array.from(await readFile(codec)));
}

async function loadWalletKeypair(path: string) {
  const { Keypair } = await import("@solana/web3.js");
  try {
    const raw: unknown = JSON.parse(await readFile(path, "utf8"));
    if (!isUnknownArray(raw) || raw.length !== 64 || !raw.every(isByte)) {
      throw new Error();
    }
    return Keypair.fromSecretKey(Uint8Array.from(raw));
  } catch {
    throw new Error("Could not open a valid local Solana keypair file.");
  }
}

async function openWallet(path: string | undefined, genesis: string): Promise<ConnectedWallet> {
  if (!genesis || !path) throw new Error("Give --genesis and --wallet to authorize a write on the selected network.");
  const { Transaction } = await import("@solana/web3.js");
  const key = await loadWalletKeypair(path);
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
      "archive-rpc": { type: "string" }, gateway: { type: "string" }, "tpu-relay": { type: "string" },
      genesis: { type: "string" },
      wallet: { type: "string" }, send: { type: "boolean" }, "another-copy": { type: "boolean" },
      "no-fee": { type: "boolean" }, "streamed-web-seed": { type: "boolean" },
      "single-session": { type: "boolean" },
      sig: { type: "string" }, file: { type: "string" }, name: { type: "string" }, mime: { type: "string" },
      category: { type: "string" }, description: { type: "string" }, url: { type: "string" },
      soltube: { type: "string" }, encoding: { type: "string" },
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
    ["archive-rpc", "VITE_FM_HISTORY_RPC_URL"],
    ["genesis", "VITE_FM_GENESIS_HASH"],
    ["gateway", "VITE_FM_GATEWAY_URL"],
    ["tpu-relay", "VITE_FM_TPU_RELAY_URL"],
  ] as const) {
    const value = values[option];
    if (value !== undefined) process.env[key] = value;
  }
  const cancel = new AbortController();
  process.once("SIGINT", () => cancel.abort(new Error("Canceled. Check any submitted transaction before retrying.")));
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(600_000)]);
  const codec = openLocalCodec(values.codec);
  const [{ findCatalogArchive }, { loadChainArchive, downloadChainFile, OBJECT_LIMIT },
    { connectArchiveRpc, connectionSettings, DEFAULT_MAINNET_FALLBACK_GATEWAY, DEFAULT_MAINNET_GATEWAY, gatewayOrigin, isStockMediaMime, parseArchiveInput, supportsBinaryMediaGateway, validSignature, GENESIS_HASH },
    { torrentFileInfoHash }] = await Promise.all([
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

  if (command === "link-existing") {
    const sourceSig = values.sig ?? args[0];
    if (!validSignature(sourceSig)) {
      throw new Error("Provide a valid existing IQ Code-In signature with --sig.");
    }
    const { prepareV7MetadataFromBlob, publishV7Manifest } = await import("../app/publisher.ts");
    const { singleSessionMediaUrl } = await import("../app/web-seed.ts");
    let payload: Blob;
    let detectedName = values.name;
    let detectedMime = values.mime;
    if (values.file) {
      payload = await openAsBlob(values.file);
      detectedName ??= basename(values.file);
    } else {
      const gateways = [...new Set([
        connectionSettings.gateway,
        ...connectionSettings.fallbacks,
        DEFAULT_MAINNET_GATEWAY,
        DEFAULT_MAINNET_FALLBACK_GATEWAY,
      ].filter(Boolean))];
      const requiresBinaryMedia = Boolean(detectedMime && !isStockMediaMime(detectedMime));
      let fetched: Blob | null = null;
      let lastFetchError: unknown;
      for (const gw of gateways) {
        let origin: string;
        try { origin = gatewayOrigin(gw); }
        catch { continue; }
        if (requiresBinaryMedia && !supportsBinaryMediaGateway(origin)) continue;
        try {
          const response = await fetch(singleSessionMediaUrl(origin, sourceSig), {
            credentials: "omit",
            redirect: "error",
            signal,
          });
          if (!response.ok) {
            if (response.status === 415 && !supportsBinaryMediaGateway(origin)) {
              lastFetchError ??= new Error(`Gateway ${origin} returned HTTP 415 (does not serve binary /media/ payloads)`);
              continue;
            }
            lastFetchError = new Error(`Gateway ${origin} returned HTTP ${response.status}`);
            continue;
          }
          const contentType = response.headers.get("content-type")?.split(";")[0]?.trim();
          if (contentType && !detectedMime) detectedMime = contentType;
          const disposition = response.headers.get("content-disposition") ?? "";
          const filenameMatch = /filename="?([^";]+)"?/i.exec(disposition);
          if (filenameMatch?.[1] && !detectedName) detectedName = filenameMatch[1];
          fetched = await response.blob();
          break;
        } catch (err) {
          signal.throwIfAborted();
          lastFetchError = err;
        }
      }
      if (!fetched) {
        throw lastFetchError instanceof Error
          ? lastFetchError
          : new Error("Could not fetch existing inscription bytes from any configured gateway. Pass --file PATH instead.");
      }
      payload = fetched;
    }
    const torrent = values.torrent ? await openAsBlob(values.torrent) : undefined;
    const prepared = await prepareV7MetadataFromBlob(payload, {
      name: detectedName ?? `${sourceSig.slice(0, 12)}.bin`,
      ...(detectedMime ? { mime: detectedMime } : {}),
      sourceSig,
      ...(values.category ? { category: values.category } : {}),
      ...(values.description ? { summary: values.description } : {}),
      ...(values.url ? { url: values.url } : {}),
      ...(values.soltube ? { soltube: values.soltube } : {}),
      ...(values.encoding ? { encoding: values.encoding } : {}),
      ...(torrent ? { metainfo: torrent } : {}),
      signal,
    });
    const match = await findCatalogArchive(prepared.infoHash, signal, {
      prepared: { bytes: prepared.input.bytes, sha256: prepared.input.sha256 },
      codec,
    });
    const primaryGw = connectionSettings.gateway || DEFAULT_MAINNET_GATEWAY;
    const webSeedUrl = singleSessionMediaUrl(primaryGw, sourceSig);
    if (!values.send || (match.archive && !values["another-copy"])) {
      show({
        mode: "v7-link-existing",
        sourceSig,
        name: prepared.input.name,
        bytes: prepared.input.bytes,
        sha256: prepared.input.sha256,
        infoHash: prepared.infoHash,
        pieceLength: prepared.pieceLength,
        pieceCount: prepared.pieceCount,
        manifestBytes: prepared.manifestBytes.byteLength,
        webSeedUrl,
        existing: match.archive ? summary(match.archive) : null,
        incomplete: match.incomplete,
        sent: false,
      });
      return;
    }
    if (match.incomplete) throw new Error("The catalog could not be checked before linking.");
    const manifestSig = await publishV7Manifest(prepared, await openWallet(values.wallet, GENESIS_HASH), signal, null);
    const archive = await loadChainArchive(manifestSig, signal, codec);
    if (archive.sha256 !== prepared.input.sha256 || archive.bytes !== prepared.input.bytes) {
      throw new Error("The published v7 archive differs from the prepared metadata.");
    }
    show({
      mode: "v7-link-existing",
      archive: summary(archive),
      sourceSig,
      manifestBytes: prepared.manifestBytes.byteLength,
      webSeedUrl,
      sent: true,
    });
    return;
  }

  if (command === "publish" || command === "list") {
    const [{ MAX_FILE_BYTES, prepareArchive, prepareV7MetadataFromBlob, publishArchive, publishCatalogPointer, publishSingleSessionArchive },
      { isNoFeeEnv, resolveCliUploadFee }, { readWeightsFeeDiscount }, { CHUNK_SIZE_V1 }] = await Promise.all([
      import("../app/publisher.ts"), import("../app/upload-fee-config.ts"), import("../app/upload-fee.ts"), import("@iqlabs-official/solana-sdk/constants"),
    ]);
    async function resolveDirectFeeWithWeights(originalBytes: number) {
      const noFee = Boolean(values["no-fee"]);
      if (noFee || isNoFeeEnv(process.env.FM_NO_FEE)) {
        return { directFee: null, feeDiscountPercent: 0 as const };
      }
      let feeDiscountPercent: 0 | 50 | 100 = 0;
      if (values.wallet) {
        const key = await loadWalletKeypair(values.wallet);
        const connection = await connectArchiveRpc(signal);
        const discount = await readWeightsFeeDiscount(connection, key.publicKey);
        feeDiscountPercent = discount.discountPercent;
      }
      return {
        directFee: resolveCliUploadFee(originalBytes, { noFee, env: process.env, discountPercent: feeDiscountPercent }),
        feeDiscountPercent,
      };
    }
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
    if (values["single-session"]) {
      const torrent = values.torrent ? await openAsBlob(values.torrent) : undefined;
      const { directFee, feeDiscountPercent } = await resolveDirectFeeWithWeights(payload.size);
      const placeholderSig = "1".repeat(88);
      const preview = await prepareV7MetadataFromBlob(payload, {
        name: values.name ?? basename(args[0]),
        ...(values.mime ? { mime: values.mime } : {}),
        sourceSig: placeholderSig,
        ...(values.category ? { category: values.category } : {}),
        ...(values.description ? { summary: values.description } : {}),
        ...(values.url ? { url: values.url } : {}),
        ...(values.soltube ? { soltube: values.soltube } : {}),
        ...(values.encoding ? { encoding: values.encoding } : {}),
        ...(torrent ? { metainfo: torrent } : {}),
        signal,
      });
      const match = await findCatalogArchive(preview.infoHash, signal, {
        prepared: { bytes: preview.input.bytes, sha256: preview.input.sha256 },
        codec,
      });
      const encodedBytes = Math.ceil(payload.size / 3) * 4;
      const txv1Chunks = Math.ceil(encodedBytes / CHUNK_SIZE_V1);
      if (!values.send || (match.archive && !values["another-copy"])) {
        show({
          mode: "v7-single-session",
          name: preview.input.name,
          bytes: preview.input.bytes,
          sha256: preview.input.sha256,
          infoHash: preview.infoHash,
          pieceLength: preview.pieceLength,
          pieceCount: preview.pieceCount,
          manifestBytes: preview.manifestBytes.byteLength,
          txv1Chunks,
          tpuRelayUrl: connectionSettings.tpuRelayUrl || null,
          appFeeLamports: directFee?.lamports ?? 0,
          feeDiscountPercent,
          feeRecipient: directFee?.recipient ?? null,
          existing: match.archive ? summary(match.archive) : null,
          incomplete: match.incomplete,
          sent: false,
        });
        return;
      }
      if (match.incomplete) throw new Error("The catalog could not be checked before publishing.");
      const { singleSessionMediaUrl } = await import("../app/web-seed.ts");
      const { manifestSig, sourceSig, prepared } = await publishSingleSessionArchive(payload, {
        name: values.name ?? basename(args[0]),
        ...(values.mime ? { mime: values.mime } : {}),
        ...(values.category ? { category: values.category } : {}),
        ...(values.description ? { summary: values.description } : {}),
        ...(values.url ? { url: values.url } : {}),
        ...(values.soltube ? { soltube: values.soltube } : {}),
        ...(values.encoding ? { encoding: values.encoding } : {}),
        ...(torrent ? { metainfo: torrent } : {}),
        wallet: await openWallet(values.wallet, GENESIS_HASH),
        signal,
        directFee,
      });
      const archive = await loadChainArchive(manifestSig, signal, codec);
      if (archive.sha256 !== prepared.input.sha256 || archive.bytes !== prepared.input.bytes) {
        throw new Error("The published v7 archive differs from the prepared file.");
      }
      const primaryGw = connectionSettings.gateway || DEFAULT_MAINNET_GATEWAY;
      show({
        mode: "v7-single-session",
        archive: summary(archive),
        sourceSig,
        webSeedUrl: singleSessionMediaUrl(primaryGw, sourceSig),
        tpuRelayUrl: connectionSettings.tpuRelayUrl || null,
        appFeeLamports: directFee?.lamports ?? 0,
        feeDiscountPercent,
        feeRecipient: directFee?.recipient ?? null,
        sent: true,
      });
      return;
    }
    if (payload.size > MAX_FILE_BYTES) throw new Error("This file exceeds the archive block limit.");
    // Snapshot the input once so packing and verification read exactly the same bytes.
    const file = new File([await payload.arrayBuffer()], basename(args[0]), { type: "application/octet-stream" });
    const torrent = values.torrent ? await openAsBlob(values.torrent) : undefined;
    const plan = await prepareArchive(file, { signal, codec, ...(torrent ? { metainfo: torrent } : {}) });
    const { directFee, feeDiscountPercent } = await resolveDirectFeeWithWeights(plan.bytes);
    const match = await findCatalogArchive(plan.infoHash, signal, { prepared: plan, codec });
    const webSeed = plan.streamSeed ? "streamed" : plan.bytes <= OBJECT_LIMIT ? "single-object" : null;
    if (!values.send || (match.archive && !values["another-copy"])) {
      show({ name: plan.name, bytes: plan.bytes, infoHash: plan.infoHash, objects: plan.objectCount, webSeed,
        appFeeLamports: directFee?.lamports ?? 0, feeDiscountPercent, feeRecipient: directFee?.recipient ?? null,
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
    show({ archive: summary(archive), webSeed, appFeeLamports: directFee?.lamports ?? 0, feeDiscountPercent,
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
