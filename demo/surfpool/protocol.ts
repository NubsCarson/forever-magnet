import assert from "node:assert/strict";
import { isRecord, isUnknownArray } from "../../forevermagnet/web/app/validation.ts";

export const CONTROL_URL = "http://127.0.0.1:19111";
export const SCHEMA = "torrent-seed-availability/v1";

export interface CampaignManifest {
  schema: typeof SCHEMA;
  genesis: string;
  program: string;
  campaign: string;
  name: string;
  infoHashV1: string;
  archiveInscription?: string;
  torrentSha256?: string;
  torrentBase64?: string;
  seed: { host: string; port: number; recipient: string };
  verifierKeys: string[];
  quorum: number;
  lamportsPerUtcDay: number;
}

export interface ProbeInput {
  rpc: string;
  inscription: string;
  manifestSha256: string;
  program: string;
  campaign: string;
  day: number;
  full?: boolean;
  torrentBase64?: string;
}
export type ProbeRequest = ProbeInput & { type: "attest"; id: string };
export interface Attestation { key: string; signature: string; pieces: number[]; bytes: number }
export type ProbeResponse = { type: "ready"; key: string }
  | ({ type: "attestation"; id: string } & Attestation)
  | { type: "probe-error"; id: string; error: string };

export interface Payout { day: number; signature: string; lamports: number; signers: string[] }
interface ProbeReport {
  pid: number | undefined;
  key: string;
}
type Report = ProbeReport & ({ pieces: number[]; bytes: number } | { error: string });
export interface ProbeAttempt { day: number; probes: Report[] }

function isStringList(value: unknown): value is string[] {
  return isUnknownArray(value) && value.every((item: unknown) => typeof item === "string");
}

function isPieceList(value: unknown): value is number[] {
  return isUnknownArray(value) && value.every((item): item is number => typeof item === "number" && Number.isSafeInteger(item));
}

export function decodeCampaign(value: unknown): CampaignManifest {
  assert(isRecord(value), "Invalid campaign manifest");
  const { schema, genesis, program, campaign, name, infoHashV1, archiveInscription,
    torrentSha256, torrentBase64, seed, verifierKeys, quorum, lamportsPerUtcDay } = value;
  assert(schema === SCHEMA && typeof genesis === "string" && typeof program === "string" &&
    typeof campaign === "string" && typeof name === "string" && typeof infoHashV1 === "string" &&
    isStringList(verifierKeys) && typeof quorum === "number" && typeof lamportsPerUtcDay === "number",
  "Invalid campaign manifest fields");
  assert(isRecord(seed) && typeof seed.host === "string" && typeof seed.port === "number" &&
    typeof seed.recipient === "string", "Invalid campaign seed");
  assert((archiveInscription === undefined || typeof archiveInscription === "string") &&
    (torrentSha256 === undefined || typeof torrentSha256 === "string") &&
    (torrentBase64 === undefined || typeof torrentBase64 === "string"), "Invalid campaign archive fields");
  return { schema, genesis, program, campaign, name, infoHashV1,
    ...(archiveInscription === undefined ? {} : { archiveInscription }),
    ...(torrentSha256 === undefined ? {} : { torrentSha256 }),
    ...(torrentBase64 === undefined ? {} : { torrentBase64 }),
    seed: { host: seed.host, port: seed.port, recipient: seed.recipient }, verifierKeys, quorum, lamportsPerUtcDay };
}

export function isProbeRequest(value: unknown): value is ProbeRequest {
  return isRecord(value) && value.type === "attest" && typeof value.id === "string"
    && typeof value.rpc === "string" && typeof value.inscription === "string" && typeof value.manifestSha256 === "string"
    && typeof value.program === "string" && typeof value.campaign === "string" && typeof value.day === "number"
    && (value.full === undefined || typeof value.full === "boolean")
    && (value.torrentBase64 === undefined || typeof value.torrentBase64 === "string");
}

export function isProbeResponse(value: unknown): value is ProbeResponse {
  if (!isRecord(value)) return false;
  if (value.type === "ready") return typeof value.key === "string";
  if (typeof value.id !== "string") return false;
  if (value.type === "probe-error") return typeof value.error === "string";
  return value.type === "attestation" && typeof value.key === "string" && typeof value.signature === "string"
    && isPieceList(value.pieces) && typeof value.bytes === "number";
}

export function decodeControl(value: unknown) {
  assert(isRecord(value) && value.endpoint === CONTROL_URL && typeof value.token === "string"
    && /^[0-9a-f]{64}$/.test(value.token), "Invalid live demo credentials");
  return { endpoint: value.endpoint, token: value.token };
}

function isPayout(value: unknown): value is Payout {
  return isRecord(value) && typeof value.day === "number" && typeof value.signature === "string"
    && typeof value.lamports === "number" && isStringList(value.signers);
}

function isProbeAttempt(value: unknown): value is ProbeAttempt {
  return isRecord(value) && typeof value.day === "number" && isUnknownArray(value.probes)
    && value.probes.every((probe: unknown) => isRecord(probe) && typeof probe.pid === "number"
      && typeof probe.key === "string" && (typeof probe.error === "string"
        || (typeof probe.bytes === "number" && isPieceList(probe.pieces))));
}

interface RunningProbe { pid: number; key: string; running: boolean }

function isRunningProbe(value: unknown): value is RunningProbe {
  return isRecord(value) && typeof value.pid === "number" && typeof value.key === "string" &&
    typeof value.running === "boolean";
}

function decodeStatusCampaign(campaign: unknown) {
  assert(isRecord(campaign), "Missing live campaign");
  const { archiveInscription, infoHashV1, endpoint, address, recipient, payouts, lastProbeAttempt,
    lamportsPerUtcDay, inscription } = campaign;
  assert((archiveInscription === null || typeof archiveInscription === "string") && typeof infoHashV1 === "string" &&
    typeof endpoint === "string" && typeof address === "string" && typeof recipient === "string" &&
    typeof lamportsPerUtcDay === "number" && typeof inscription === "string" &&
    isUnknownArray(payouts) && payouts.every(isPayout), "Invalid live campaign");
  assert(lastProbeAttempt === undefined || isProbeAttempt(lastProbeAttempt), "Invalid probe reports");
  const receipts: Payout[] = payouts;
  return { archiveInscription, infoHashV1, endpoint, address, recipient, payouts: receipts,
    lastProbeAttempt, lamportsPerUtcDay, inscription };
}

export function decodeStatus(value: unknown) {
  assert(isRecord(value), "Invalid live status");
  const { rpc, busy, probes, campaign } = value;
  assert(typeof rpc === "string" && (busy === null || typeof busy === "string")
    && isUnknownArray(probes) && probes.every(isRunningProbe), "Invalid live status fields");
  return { rpc, busy, probes, campaign: campaign === null ? null : decodeStatusCampaign(campaign) };
}
