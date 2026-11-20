import { sha1 } from "@noble/hashes/legacy";
import { sha256 } from "@noble/hashes/sha256";
import { bytesToHex } from "@noble/hashes/utils";
import { Buffer } from "buffer";
import { connectionSettings, connectArchiveRpc, connectHistoryRpc, validSignature } from "./gateway.js";
import { BLOCK_SIZE, directInfoHash, readMetainfo, safeName, torrentLayout } from "./metainfo.js";

const OBJECT_LIMIT = 512 * 1024;
const ENCODED_LIMIT = Math.ceil(OBJECT_LIMIT / 3) * 4;
const GATEWAY_RESPONSE_LIMIT = ENCODED_LIMIT + 16 * 1024;
const MAX_INFO = 4 * 1024 * 1024;
const MAX_BLOCKS = 4096;
const MAX_CHUNKS = 1024;
export const ARCHIVE_CODE_IN_FINALIZERS = new Set(["user_inventory_code_in", "user_inventory_code_in_for_free"]);
const utf8 = new TextDecoder("utf-8", { fatal: true });

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

function decodeObject(encoded) {
  requireValid(typeof encoded === "string" && encoded.length <= ENCODED_LIMIT, "Invalid IQ object length.");
  const bytes = Buffer.from(encoded, "base64");
  requireValid(bytes.length <= OBJECT_LIMIT && bytes.toString("base64") === encoded, "Invalid IQ object encoding.");
  return bytes;
}

export async function openCodeInReader(connection, signal, useHistory = false) {
  const [{ BorshAccountsCoder, BorshInstructionCoder, utils }, { IQ_IDL, PROGRAM_ID }, { PublicKey }] =
    await Promise.all([
      import("@coral-xyz/anchor"),
      import("@iqlabs-official/solana-sdk/contract"), import("@solana/web3.js"),
    ]);
  const instructionCoder = new BorshInstructionCoder(IQ_IDL);
  const transactionOptions = { maxSupportedTransactionVersion: 1 };
  let history;

  function isSignature(value) {
    return validSignature(value) && utils.bytes.bs58.decode(value).length === 64;
  }

  async function historyConnection() {
    return useHistory ? (history ??= connectHistoryRpc(connection, signal)) : null;
  }

  async function signaturePage(source, address, limit, before) {
    signal.throwIfAborted();
    const page = await source.getSignaturesForAddress(address, { limit, before });
    signal.throwIfAborted();
    requireValid(Array.isArray(page) && page.length <= limit, "Solana RPC returned an invalid signature page.");
    const seen = new Set();
    let lastSlot = Infinity;
    for (const { signature, slot, err } of page) {
      requireValid(isSignature(signature) && signature !== before && !seen.has(signature) &&
        Number.isSafeInteger(slot) && slot >= 0 && slot <= lastSlot && err !== undefined,
      "Solana RPC returned an invalid signature page.");
      seen.add(signature);
      lastSlot = slot;
    }
    return page;
  }

  async function transaction(signature) {
    let tx;
    let failed;
    for (const delay of [0, 200, 450]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      signal.throwIfAborted();
      let primaryFailed = false;
      try {
        tx = await connection.getTransaction(signature, transactionOptions);
      } catch (failure) {
        signal.throwIfAborted();
        failed = failure;
        primaryFailed = true;
      }
      if (!tx && delay === 0 && useHistory) {
        const archive = await historyConnection();
        if (archive) {
          try {
            tx = await archive.getTransaction(signature, transactionOptions);
          } catch (failure) {
            signal.throwIfAborted();
            failed = failure;
          }
        }
      }
      if (tx || primaryFailed) break;
    }
    signal.throwIfAborted();
    if (!tx && failed) throw new Error("Could not read Solana transaction history. Try again.", { cause: failed });
    requireValid(tx, "The IQ transaction is unavailable on this Solana network.");
    requireValid(tx.meta?.err === null && tx.transaction.signatures[0] === signature,
      "The IQ transaction failed on Solana or returned an unexpected signature.");
    return tx;
  }

  function instructions(tx, accepts) {
    const { message } = tx.transaction;
    const keys = message.getAccountKeys({ accountKeysFromLookups: tx.meta.loadedAddresses ?? undefined });
    const results = [];
    for (const instruction of message.compiledInstructions) {
      if (!keys.get(instruction.programIdIndex)?.equals(PROGRAM_ID)) continue;
      const decoded = instructionCoder.decode(Buffer.from(instruction.data));
      if (!decoded || !accepts(decoded.name)) continue;
      const [writer, account] = instruction.accountKeyIndexes;
      results.push({
        name: decoded.name,
        data: decoded.data,
        writer: writer < message.header.numRequiredSignatures ? keys.get(writer)?.toBase58() : undefined,
        account: keys.get(account),
        keyAt: (position) => keys.get(instruction.accountKeyIndexes[position]),
        signsAt: (position) => instruction.accountKeyIndexes[position] < message.header.numRequiredSignatures,
      });
    }
    return results;
  }

  async function readLinked(tail, count, writer) {
    const visited = new Set();
    const chunks = [];
    let cursor = tail;
    let length = 0;
    while (cursor !== "Genesis") {
      requireValid(chunks.length < count && !visited.has(cursor) && isSignature(cursor),
        "The IQ linked history has an invalid length or link.");
      visited.add(cursor);
      const links = instructions(await transaction(cursor), (name) => name === "send_code");
      const link = links[0];
      requireValid(links.length === 1 && link.writer === writer, "The IQ linked history has an invalid writer or chunk.");
      const { code, before_tx: previous } = link.data;
      length += code.length;
      requireValid(length <= ENCODED_LIMIT, "The IQ object exceeds the size limit.");
      chunks.push(code);
      cursor = previous;
    }
    requireValid(chunks.length === count, "The IQ linked history is incomplete.");
    return chunks.reverse().join("");
  }

  async function readSession(path, count, writer, finalSignature) {
    const address = new PublicKey(path);
    const info = await connection.getAccountInfo(address);
    signal.throwIfAborted();
    requireValid(info?.owner.equals(PROGRAM_ID), "The IQ session account is unavailable.");
    const session = new BorshAccountsCoder(IQ_IDL).decode("SessionAccount", info.data);
    requireValid(session.status === 1 && session.total_chunks === count, "The IQ session is incomplete.");
    const chunks = Array(count).fill(null);
    let remaining = count;
    let length = 0;
    const scanned = new Set();
    async function collect(source) {
      let before;
      let records = 0;
      do {
        let page;
        try { page = await signaturePage(source, address, 1000, before); }
        catch (failure) {
          signal.throwIfAborted();
          return failure;
        }
        records += page.length;
        const signatures = [];
        for (const { signature, err } of page) {
          if (!scanned.has(signature) && err === null && signature !== finalSignature) signatures.push(signature);
          scanned.add(signature);
        }
        requireValid(records <= count + MAX_CHUNKS && scanned.size <= count + MAX_CHUNKS,
          "The IQ session history exceeds its declared size.");
        for (let start = 0; start < signatures.length && remaining > 0; start += 8) {
          const transactions = await Promise.all(signatures.slice(start, start + 8).map(transaction));
          for (const tx of transactions) {
            for (const entry of instructions(tx, (name) => name === "post_chunk")) {
              const { index, chunk } = entry.data;
              if (entry.writer !== writer || !entry.account?.equals(address) || chunks[index] !== null) continue;
              length += chunk.length;
              requireValid(length <= ENCODED_LIMIT, "The IQ object exceeds the size limit.");
              chunks[index] = chunk;
              remaining--;
            }
          }
        }
        if (page.length < 1000) break;
        before = page.at(-1).signature;
      } while (remaining > 0);
      return null;
    }
    const failure = await collect(connection);
    if (remaining > 0) {
      const archive = await historyConnection();
      const indexFailure = archive ? await collect(archive) : failure;
      if (indexFailure) throw new Error("Could not read the IQ session signature history.", { cause: indexFailure });
    }
    requireValid(remaining === 0, "The IQ session history is missing a chunk.");
    return chunks.join("");
  }

  function describe(finalize) {
    const { on_chain_path: path, metadata } = finalize.data;
    let meta;
    try { meta = JSON.parse(metadata); }
    catch { return { error: "This Code-In inscription has invalid metadata." }; }
    if (path === "") return { path, data: meta?.data };
    const count = meta?.total_chunks;
    if (!Number.isInteger(count) || count < 1 || count > MAX_CHUNKS) return { error: "Invalid IQ chunk count." };
    const linked = isSignature(path);
    if (!linked && (typeof path !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(path))) {
      return { error: "Invalid IQ history path." };
    }
    return { path, count, linked, writer: finalize.writer };
  }

  async function contents({ path, data, count, linked, writer }, signature) {
    if (path === "") return data;
    return linked ? readLinked(path, count, writer) : readSession(path, count, writer, signature);
  }

  const workspaceInstructions = new Map([["db_code_in", "user"], ["create_table", "signer"]]
    .map(([instruction, signer]) => {
      const definition = IQ_IDL.instructions.find(({ name }) => name === instruction);
      const positions = ["db_root", "table", signer].map((account) =>
        definition?.accounts.findIndex(({ name }) => name === account) ?? -1);
      return [instruction, positions];
    }));

  async function readWorkspaceRows(signature, root, table) {
    requireValid(isSignature(signature), "Invalid workspace transaction signature.");
    const rows = [];
    let created = false;
    for (const record of instructions(await transaction(signature), (name) => workspaceInstructions.has(name))) {
      const [rootIndex, tableIndex, signerIndex] = workspaceInstructions.get(record.name);
      requireValid(rootIndex >= 0 && tableIndex >= 0 && signerIndex >= 0,
        "The installed IQ SDK cannot verify workspace transaction accounts.");
      if (!record.keyAt(rootIndex)?.equals(root) || !record.keyAt(tableIndex)?.equals(table) || !record.signsAt(signerIndex)) {
        continue;
      }
      if (record.name === "create_table") {
        created = true;
        continue;
      }
      const reference = describe({ data: record.data, writer: record.keyAt(signerIndex)?.toBase58() });
      if (reference.error) continue;
      let row = await contents(reference, signature);
      if (typeof row === "string") {
        try { row = JSON.parse(row); }
        catch { continue; }
      }
      if (row && typeof row === "object" && !Array.isArray(row) && isSignature(row.signature)) rows.push(row.signature);
    }
    return { rows, created };
  }

  return {
    isSignature, historyConnection, signaturePage, readWorkspaceRows,
    async read(signature) {
      requireValid(isSignature(signature), "Enter a valid IQ inscription signature.");
      const finalize = instructions(await transaction(signature), (name) => ARCHIVE_CODE_IN_FINALIZERS.has(name))[0];
      requireValid(finalize?.writer, "The transaction is missing a signed IQ Code-In inscription.");
      const reference = describe(finalize);
      requireValid(!reference.error, reference.error);
      return decodeObject(await contents(reference, signature));
    },
  };
}

function isHex(value, length) {
  return typeof value === "string" && value.length === length && !/[^a-f0-9]/.test(value);
}

function parseManifest(bytes, isSignature) {
  let manifest;
  try { manifest = JSON.parse(utf8.decode(bytes)); }
  catch { throw new Error("This inscription does not contain a Forever Magnet archive manifest."); }
  requireValid(manifest && typeof manifest.name === "string" && manifest.name === safeName(manifest.name)
    && Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0
    && typeof manifest.mime === "string" && /^[\x20-\x7e]+\/[\x20-\x7e]+$/.test(manifest.mime)
    && isHex(manifest.sha256, 64) && Array.isArray(manifest.pieces), "Invalid Forever Magnet archive manifest.");
  const torrent = manifest.torrent;
  if (torrent == null) {
    requireValid(manifest.version === 1 || manifest.version === 3, "Unsupported Forever Magnet archive version.");
  } else {
    requireValid((manifest.version === 2 || manifest.version === 3)
      && Number.isInteger(torrent.info_bytes) && torrent.info_bytes >= 1 && torrent.info_bytes <= MAX_INFO
      && isHex(torrent.info_hash, 40), "Invalid archived torrent reference.");
  }
  const archiveBytes = manifest.bytes + (torrent?.info_bytes ?? 0);
  requireValid(Math.ceil(archiveBytes / BLOCK_SIZE) === manifest.pieces.length && manifest.pieces.length <= MAX_BLOCKS,
    "The archive manifest has an invalid storage block count.");
  const blocks = manifest.pieces.map((piece) => {
    const codec = piece && Object.hasOwn(piece, "codec") ? piece.codec : 0;
    const deflate = piece && Object.hasOwn(piece, "deflate") ? piece.deflate : false;
    requireValid(isSignature(piece?.signature) && isHex(piece.sha1, 40) && isHex(piece.sha256, 64)
      && Number.isInteger(codec) && codec >= 0 && codec <= 3 && typeof deflate === "boolean"
      && (!deflate || codec === 0), "The archive manifest has an invalid storage block.");
    return { signature: piece.signature, sha1: piece.sha1, sha256: piece.sha256, codec: deflate ? 1 : codec };
  });
  return { name: manifest.name, bytes: manifest.bytes, mime: manifest.mime, sha256: manifest.sha256,
    archiveBytes, blocks, torrent };
}

function openDecoder(signal) {
  let worker;
  return {
    decode(bytes, codec, expected) {
      signal.throwIfAborted();
      if (codec === 0) return bytes;
      worker ??= new Worker(new URL("./compression-worker.js", document.baseURI));
      return new Promise((resolve, reject) => {
        function finish(error, decoded) {
          signal.removeEventListener("abort", abort);
          if (error) reject(error);
          else resolve(decoded);
        }
        function abort() { finish(signal.reason); }
        signal.addEventListener("abort", abort, { once: true });
        worker.onmessage = ({ data }) => finish(data.error ? new Error(data.error) : null, data.decoded);
        worker.onerror = () => finish(new Error("Could not start browser decompression."));
        worker.onmessageerror = () => finish(new Error("Could not read browser decompression output."));
        const input = Uint8Array.from(bytes);
        worker.postMessage({ decode: { bytes: input, codec, expected } }, [input.buffer]);
      });
    },
    close() { worker?.terminate(); },
  };
}

async function readGatewayBlock(base, signature, signal) {
  const response = await fetch(`${base}/data/${signature}`, {
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
  });
  if (!response.body) return null;
  const stream = response.body.getReader();
  try {
    if (!response.ok || Number(response.headers.get("content-length")) > GATEWAY_RESPONSE_LIMIT) return null;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let length = 0;
    let json = "";
    while (true) {
      const { done, value } = await stream.read();
      if (done) break;
      length += value.byteLength;
      if (length > GATEWAY_RESPONSE_LIMIT) return null;
      json += decoder.decode(value, { stream: true });
    }
    const object = JSON.parse(json + decoder.decode());
    return object?.signature === signature ? decodeObject(object.data) : null;
  } finally {
    void stream.cancel().catch(() => {});
  }
}

async function readBlock(reader, decoder, archive, index, signal) {
  const { signature, codec, sha1: expectedSha1, sha256: expectedSha256 } = archive.blocks[index];
  const expected = Math.min(BLOCK_SIZE, archive.archiveBytes - index * BLOCK_SIZE);

  async function verify(stored) {
    const bytes = await decoder.decode(stored, codec, expected);
    requireValid(bytes?.length === expected && bytesToHex(sha1(bytes)) === expectedSha1
      && bytesToHex(sha256(bytes)) === expectedSha256, `Storage block ${index + 1} failed verification.`);
    return bytes;
  }

  const gateway = connectionSettings.gateway;
  if (gateway) {
    try {
      const cached = await readGatewayBlock(gateway, signature, signal);
      if (cached) return await verify(cached);
    } catch {
      signal.throwIfAborted();
    }
  }
  return verify(await reader.read(signature));
}

export async function loadChainArchive(signature, signal) {
  requireValid(validSignature(signature), "Enter a valid IQ inscription signature.");
  const reader = await openCodeInReader(await connectArchiveRpc(signal), signal, true);
  return readArchiveManifest(reader, signature, await reader.read(signature), signal);
}

export async function readArchiveManifest(reader, signature, bytes, signal) {
  const archive = parseManifest(bytes, reader.isSignature);
  if (!archive.torrent) {
    return { ...archive, signature, pieces: archive.blocks.length,
      info_hash: directInfoHash(archive.name, archive.bytes, archive.blocks),
      files: [{ name: archive.name, bytes: archive.bytes, offset: 0 }], singleFile: true };
  }
  const decoder = openDecoder(signal);
  try {
    const info = new Uint8Array(archive.torrent.info_bytes);
    const first = Math.floor(archive.bytes / BLOCK_SIZE);
    let offset = 0;
    for (let index = first; index < archive.blocks.length; index++) {
      const block = await readBlock(reader, decoder, archive, index, signal);
      const start = index === first ? archive.bytes % BLOCK_SIZE : 0;
      info.set(block.subarray(start), offset);
      offset += block.length - start;
    }
    const infoHash = bytesToHex(sha1(info));
    requireValid(offset === info.length && infoHash === archive.torrent.info_hash,
      "The original torrent infohash failed verification.");
    const { info: torrentInfo } = readMetainfo(Buffer.concat([Buffer.from("d4:info"), info, Buffer.from("e")]));
    const layout = torrentLayout(torrentInfo, archive.bytes);
    return { ...archive, ...layout, signature, pieces: archive.blocks.length, info_hash: infoHash };
  } finally {
    decoder.close();
  }
}

export async function downloadChainFile(archive, file, { signal, onProgress }) {
  requireValid(archive.files.includes(file), "Select a file from the open archive.");
  const reader = await openCodeInReader(await connectArchiveRpc(signal), signal, true);
  const decoder = openDecoder(signal);
  const digest = sha256.create();
  const parts = [];
  const total = Math.ceil(archive.bytes / BLOCK_SIZE);
  const end = file.offset + file.bytes;
  let torrentPiece = 0;
  let torrentDigest = sha1.create();
  let torrentRemaining = Math.min(archive.pieceLength, archive.bytes);
  try {
    onProgress?.({ done: 0, total });
    for (let index = 0; index < total; index++) {
      const offset = index * BLOCK_SIZE;
      const block = await readBlock(reader, decoder, archive, index, signal);
      const payload = block.subarray(0, archive.bytes - offset);
      digest.update(payload);
      if (archive.pieceHashes) {
        for (let cursor = 0; cursor < payload.length;) {
          const count = Math.min(payload.length - cursor, torrentRemaining);
          torrentDigest.update(payload.subarray(cursor, cursor + count));
          cursor += count;
          torrentRemaining -= count;
          if (torrentRemaining === 0) {
            const expected = archive.pieceHashes.subarray(torrentPiece * 20, (torrentPiece + 1) * 20);
            requireValid(Buffer.from(torrentDigest.digest()).equals(expected),
              `Original torrent piece ${torrentPiece + 1} failed verification.`);
            torrentPiece++;
            torrentDigest = sha1.create();
            torrentRemaining = Math.min(archive.pieceLength, archive.bytes - offset - cursor);
          }
        }
      }
      const start = Math.max(file.offset - offset, 0);
      const stop = Math.min(end - offset, payload.length);
      if (start < stop) parts.push(payload.subarray(start, stop));
      onProgress?.({ done: index + 1, total });
    }
    signal.throwIfAborted();
    requireValid(bytesToHex(digest.digest()) === archive.sha256, "The full archive payload hash failed verification.");
    const blob = new Blob(parts, { type: archive.singleFile ? archive.mime : "application/octet-stream" });
    requireValid(blob.size === file.bytes, "The reconstructed file has an unexpected length.");
    return blob;
  } finally {
    decoder.close();
  }
}
