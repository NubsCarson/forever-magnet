import { sha256 } from "@noble/hashes/sha256";
import { Buffer } from "buffer";
import { ARCHIVE_CODE_IN_FINALIZERS, openCodeInReader, readArchiveManifest } from "./chain-archive.js";
import { GENESIS_HASH, connectArchiveRpc } from "./gateway.js";

export const CATALOG_REFERENCE_PREFIX = "forever-magnet:archive:v1:";
const CANDIDATE_LIMIT = 24;

export async function catalogReference(infoHash) {
  if (!/^[a-f0-9]{40}$/.test(infoHash)) throw new Error("Enter a v1 torrent infohash.");
  const { PublicKey } = await import("@solana/web3.js");
  return new PublicKey(sha256(new TextEncoder().encode(CATALOG_REFERENCE_PREFIX + infoHash)));
}

export async function catalogSigner(signer, infoHash) {
  const [reference, { IQ_IDL, PROGRAM_ID }] = await Promise.all([
    catalogReference(infoHash), import("@iqlabs-official/solana-sdk/contract"),
  ]);
  const finalizers = IQ_IDL.instructions.filter(({ name }) => ARCHIVE_CODE_IN_FINALIZERS.has(name))
    .map(({ discriminator }) => Buffer.from(discriminator));
  if (finalizers.length !== ARCHIVE_CODE_IN_FINALIZERS.size) {
    throw new Error("The installed IQ SDK cannot tag an archive manifest.");
  }
  return {
    ...signer,
    signTransaction(transaction) {
      const finalize = transaction.instructions.find(({ programId, data }) =>
        programId.equals(PROGRAM_ID) && finalizers.some((tag) => data.subarray(0, tag.length).equals(tag)));
      if (finalize && !finalize.keys.some(({ pubkey }) => pubkey.equals(reference))) {
        // The address index includes read-only keys even when no account exists at the reference.
        finalize.keys.push({ pubkey: reference, isSigner: false, isWritable: false });
        transaction.serialize({ requireAllSignatures: false, verifySignatures: false });
      }
      return signer.signTransaction(transaction);
    },
  };
}

export async function findCatalogArchive(infoHash, signal, prepared) {
  const [reference, connection] = await Promise.all([catalogReference(infoHash), connectArchiveRpc(signal)]);
  if (GENESIS_HASH && await connection.getGenesisHash() !== GENESIS_HASH) {
    throw new Error("The catalog RPC returned the wrong Solana network.");
  }
  const reader = await openCodeInReader(connection, signal, true);
  const seen = new Set();
  let incomplete = false;

  async function search(source) {
    let page;
    try { page = await reader.signaturePage(source, reference, CANDIDATE_LIMIT); }
    catch {
      signal.throwIfAborted();
      incomplete = true;
      return null;
    }
    if (page.length === CANDIDATE_LIMIT) incomplete = true;
    for (const { signature, err } of page) {
      if (err !== null || seen.has(signature)) continue;
      seen.add(signature);
      try {
        let id = signature;
        let bytes = await reader.read(signature);
        if (bytes.subarray(0, CATALOG_REFERENCE_PREFIX.length).toString("utf8") === CATALOG_REFERENCE_PREFIX) {
          id = bytes.subarray(CATALOG_REFERENCE_PREFIX.length).toString("utf8");
          if (!reader.isSignature(id)) continue;
          bytes = await reader.read(id);
        }
        const archive = await readArchiveManifest(reader, id, bytes, signal);
        if (archive.info_hash === infoHash &&
            (!prepared || (archive.bytes === prepared.bytes && archive.sha256 === prepared.sha256))) {
          return archive;
        }
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
    return null;
  }

  const live = await search(connection);
  if (live) return { archive: live, incomplete: false };
  let historical;
  try { historical = await reader.historyConnection(); }
  catch {
    signal.throwIfAborted();
    incomplete = true;
  }
  const archive = historical ? await search(historical) : null;
  return { archive, incomplete: !archive && incomplete };
}
