import type { CampaignManifest, Attestation } from './protocol.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import iq, { setRpcUrl } from '@iqlabs-official/solana-sdk';
import {
  Connection, Ed25519Program, Keypair, PublicKey, SystemProgram,
  SYSVAR_CLOCK_PUBKEY, SYSVAR_INSTRUCTIONS_PUBKEY, Transaction, TransactionInstruction,
} from '@solana/web3.js';
import { RPC, surfpoolRpc } from "./rpc.ts";
import { SCHEMA } from "./protocol.ts";

export interface Seeder {
  name: string;
  infoHash: string;
  host: string;
  port: number;
  close?(): Promise<void>;
}
interface CampaignInput {
  genesis: string;
  programId: PublicKey;
  torrent: Buffer;
  archiveInscription?: string;
  seeder: Seeder;
  verifierKeys: string[];
  fundedDays: number;
}
export type PublishedCampaign = Awaited<ReturnType<typeof publishCampaign>>;

export { RPC, surfpoolRpc } from "./rpc.ts";
export { SCHEMA } from "./protocol.ts";
export const STATE_LEN = 209;
export const PAYOUT = 1_000_000;
export const DAY = 86_400;
export const connection = new Connection(RPC, {
  commitment: 'confirmed', wsEndpoint: 'ws://127.0.0.1:19110',
});

export const sha256 = (...fields: Uint8Array[]) => createHash('sha256').update(Buffer.concat(fields)).digest();
const keyBytes = (key: string) => new PublicKey(key).toBuffer();
const meta = (pubkey: PublicKey, isWritable = false, isSigner = false) => ({ pubkey, isWritable, isSigner });

function int64(value: number) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(BigInt(value));
  return bytes;
}

export async function currentDay() {
  const clock = await connection.getAccountInfo(SYSVAR_CLOCK_PUBKEY);
  assert(clock && clock.data.length >= 40, 'Surfpool clock is unavailable');
  return Math.floor(Number(clock.data.readBigInt64LE(32)) / DAY);
}

export function reportDigest(manifest: CampaignManifest, hash: Uint8Array, day: number) {
  return sha256(
    Buffer.from(SCHEMA), keyBytes(manifest.program), keyBytes(manifest.campaign),
    keyBytes(manifest.genesis), hash, keyBytes(manifest.seed.recipient), int64(day),
  );
}

export function escrowConfig(manifest: CampaignManifest, manifestHash: Uint8Array) {
  const reward = Buffer.alloc(8);
  reward.writeBigUInt64LE(BigInt(manifest.lamportsPerUtcDay));
  return Buffer.concat([
    manifestHash, keyBytes(manifest.genesis), keyBytes(manifest.seed.recipient),
    ...manifest.verifierKeys.map(keyBytes), reward,
  ]);
}

export function pinCodeInRpc() {
  // Code-In's freshness-specific history reads must use the local ledger too.
  process.env.FRESH_RPC_URL = RPC;
  process.env.RECENT_RPC_URL = RPC;
  setRpcUrl(RPC);
}

export async function configureLocalRpc() {
  await surfpoolRpc('surfnet_getSurfnetInfo');
  const genesis = await connection.getGenesisHash();
  assert(![
    '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
    'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG',
    '4uhcVJyU9pJkvQyS88uRDiswHXSCkY3zQawwpjk2NsNY',
  ].includes(genesis), 'The demo requires a local ledger');
  pinCodeInRpc();
  return genesis;
}

export async function configureEscrow(programId: PublicKey) {
  const genesis = await configureLocalRpc();
  assert((await connection.getAccountInfo(programId))?.executable, 'Escrow program is unavailable');
  return genesis;
}

export async function submit(transaction: Transaction, sponsor: Keypair, ...signers: Keypair[]) {
  // Get a fresh blockhash even after the local clock is moved forward for testing.
  const latest = await connection.getLatestBlockhash();
  transaction.feePayer = sponsor.publicKey;
  transaction.recentBlockhash = latest.blockhash;
  transaction.sign(sponsor, ...signers);
  const signature = await connection.sendRawTransaction(transaction.serialize(), {
    preflightCommitment: 'confirmed',
  });
  const { value } = await connection.confirmTransaction({ signature, ...latest }, 'confirmed');
  if (value.err) throw new Error(`Transaction ${signature} failed: ${JSON.stringify(value.err)}`);
  return signature;
}

export async function publishCampaign(sponsor: Keypair, {
  genesis, programId, torrent, archiveInscription, seeder, verifierKeys, fundedDays,
}: CampaignInput) {
  const campaign = Keypair.generate();
  const recipient = Keypair.generate().publicKey;
  const manifest: CampaignManifest = {
    schema: SCHEMA,
    genesis,
    program: programId.toBase58(),
    campaign: campaign.publicKey.toBase58(),
    name: seeder.name,
    infoHashV1: seeder.infoHash,
    ...(archiveInscription ? { archiveInscription } : {}),
    torrentSha256: sha256(torrent).toString('hex'),
    // Large piece tables travel to the probes over IPC. Their hash stays in Code-In.
    ...(torrent.length <= 8 * 1024 ? { torrentBase64: torrent.toString('base64') } : {}),
    seed: { host: seeder.host, port: seeder.port, recipient: recipient.toBase58() },
    verifierKeys,
    quorum: 2,
    lamportsPerUtcDay: PAYOUT,
  };
  const text = JSON.stringify(manifest);
  const manifestHash = sha256(Buffer.from(text));
  const config = escrowConfig(manifest, manifestHash);
  const inscription = await iq.writer.codeIn(
    { connection, signer: sponsor }, text, 'torrent-manifest.json', 0, 'text/plain',
  );
  assert.equal((await iq.reader.readCodeIn(inscription)).data, text, 'Code-In readback differs');

  const rent = await connection.getMinimumBalanceForRentExemption(STATE_LEN);
  const initialization = new Transaction().add(
    SystemProgram.createAccount({
      fromPubkey: sponsor.publicKey, newAccountPubkey: campaign.publicKey,
      space: STATE_LEN, lamports: rent + PAYOUT * fundedDays, programId,
    }),
    new TransactionInstruction({
      programId,
      keys: [meta(campaign.publicKey, true, true)],
      data: Buffer.concat([Buffer.of(0), config]),
    }),
  );
  const initTx = await submit(initialization, sponsor, campaign);
  const stored = await connection.getAccountInfo(campaign.publicKey);
  assert.deepEqual(stored?.data.subarray(0, STATE_LEN - 8),
    Buffer.concat([Buffer.of(1), config]), 'Escrow configuration differs');
  return { manifest, manifestHash, inscription, initTx, rent };
}

export function claimInstruction(manifest: CampaignManifest, day: number) {
  return new TransactionInstruction({
    programId: new PublicKey(manifest.program),
    keys: [
      meta(new PublicKey(manifest.campaign), true),
      meta(new PublicKey(manifest.seed.recipient), true),
      meta(SYSVAR_INSTRUCTIONS_PUBKEY),
    ],
    data: Buffer.concat([Buffer.of(1), int64(day)]),
  });
}

export async function settleClaim(sponsor: Keypair, { manifest, manifestHash }: Pick<PublishedCampaign, "manifest" | "manifestHash">,
  day: number, attestations: readonly Attestation[]) {
  const message = reportDigest(manifest, manifestHash, day);
  const signatures = attestations.slice(0, manifest.quorum).map(({ key, signature }) =>
    Ed25519Program.createInstructionWithPublicKey({
      publicKey: keyBytes(key), message, signature: Buffer.from(signature, 'base64'),
    }));
  return submit(new Transaction().add(...signatures, claimInstruction(manifest, day)), sponsor);
}
