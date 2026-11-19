import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import anchor from "@coral-xyz/anchor";
import { Keypair, PublicKey, sendAndConfirmTransaction, Transaction } from "@solana/web3.js";
import iq from "@iqlabs-official/solana-sdk";
import { DEFAULT_WRITE_FEE_RECEIVER } from "@iqlabs-official/solana-sdk/constants";
import { RPC, connection, surfpoolRpc } from "../../../demo/surfpool/escrow-client.mjs";

const tableFee = 3_000_000;
const { BN, BorshAccountsCoder } = anchor;
const expectedCreatorShare = tableFee * 69 / 100;
const expectedIqShare = tableFee - expectedCreatorShare;
const inscription = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;

async function fund(key) {
  const signature = await connection.requestAirdrop(key, 500_000_000);
  for (let attempt = 0; attempt < 60; attempt++) {
    const { value: [status] } = await connection.getSignatureStatuses([signature]);
    assert(!status?.err, "Surfpool airdrop failed");
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    await sleep(250);
  }
  throw new Error("Surfpool airdrop confirmation timed out");
}

async function transaction(signature) {
  const data = await surfpoolRpc("getTransaction", [signature, {
    encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 1,
  }]);
  assert(data?.meta && !data.meta.err, "The signed transaction did not succeed");
  return data;
}

async function gatewayRead(gateway, path) {
  const response = await fetch(gateway + path, {
    signal: AbortSignal.timeout(15_000), redirect: "error",
  });
  if (!response.ok) throw new Error(`IQ Gateway returned HTTP ${response.status} for ${path}: ${(await response.text()).slice(0, 300)}`);
  return response.json();
}

function verifyFee(data, payer, creator, rentAccounts) {
  const { meta, transaction: { message } } = data;
  const { preBalances, postBalances, fee, innerInstructions } = meta;
  const keys = message.accountKeys.map((key) => key.pubkey);
  assert.equal(keys[0], payer);
  assert.notEqual(payer, creator);
  const deltas = new Map(keys.map((key, index) => [key, postBalances[index] - preBalances[index]]));
  assert.equal(deltas.get(creator), expectedCreatorShare, "The app wallet did not receive 69%");
  assert.equal(deltas.get(DEFAULT_WRITE_FEE_RECEIVER), expectedIqShare, "IQ did not receive 31%");
  for (const [destination, lamports] of [[creator, expectedCreatorShare], [DEFAULT_WRITE_FEE_RECEIVER, expectedIqShare]]) {
    const transfers = innerInstructions.flatMap(({ instructions }) => instructions).filter(({ program, parsed }) =>
      program === "system" && parsed?.type === "transfer" && parsed.info.source === payer &&
      parsed.info.destination === destination);
    assert.deepEqual(transfers.map(({ parsed }) => parsed.info.lamports), [lamports],
      `Expected program transfer of ${lamports} to ${destination}`);
  }
  const rents = Object.fromEntries(rentAccounts.map((account) => [account, deltas.get(account) ?? 0]));
  const rent = Object.values(rents).reduce((sum, value) => sum + value, 0);
  assert(rent > 0 && Object.values(rents).every((value) => value >= 0));
  const payerDebit = -deltas.get(payer);
  assert.equal(payerDebit, tableFee + fee + rent, "The payer debit includes an unexplained charge");
  return { tableFee, creatorCredit: expectedCreatorShare, iqCredit: expectedIqShare, networkFee: fee,
    rent, rentAccounts: rents, payerDebit };
}

const { values } = parseArgs({ options: {
  help: { type: "boolean" }, archive: { type: "string" }, report: { type: "string" },
  "gateway-port": { type: "string", default: "19112" },
} });
if (values.help) {
  console.log("Usage: node scripts/test-local-workspace.mjs --archive SIGNATURE [--gateway-port 19112] [--report PATH]");
  process.exit(0);
}
assert(typeof values.archive === "string" && inscription.test(values.archive), "Pass an existing archive inscription with --archive");
const port = Number(values["gateway-port"]);
assert(Number.isInteger(port) && port > 0 && port <= 65_535, "Invalid gateway port");
const gateway = `http://127.0.0.1:${port}`;
await surfpoolRpc("surfnet_getSurfnetInfo");
const genesisHash = await connection.getGenesisHash();
process.env.FRESH_RPC_URL = RPC;
process.env.RECENT_RPC_URL = RPC;
iq.setRpcUrl(RPC);
const config = await gatewayRead(gateway, "/api/config");
assert.equal(config.cluster, "localnet", "Expected the local IQ Gateway");
if (config.genesisHash) assert.equal(config.genesisHash, genesisHash);
const asset = await gatewayRead(gateway, "/api/seed/" + values.archive);
assert.equal(asset.signature, values.archive);

const app = Keypair.generate();
const payer = Keypair.generate();
const editor = Keypair.generate();
const outsider = Keypair.generate();
await Promise.all([app, payer, editor, outsider].map(({ publicKey }) => fund(publicKey)));
const appAddress = app.publicKey.toBase58();
const payerAddress = payer.publicKey.toBase58();
const rootId = "fs-local-" + randomBytes(8).toString("hex");
const workspaceId = randomBytes(16).toString("hex");
const rootSeed = iq.utils.toSeedBytes(rootId);
const tableSeed = iq.utils.toSeedBytes(workspaceId);
const { createInstructionBuilder, IQ_IDL, PROGRAM_ID, getDbRootPda, getTablePda, getInstructionTablePda,
  initializeDbRootInstruction, setRootTableCreationFeeInstruction, userInitializeInstruction,
  dbCodeInInstruction, getCodeAccountPda, getUserPda, getUserInventoryPda } = iq.contract;
assert((await connection.getAccountInfo(PROGRAM_ID))?.executable, "The local IQ program is unavailable");
const builder = createInstructionBuilder();
const root = getDbRootPda(rootSeed);
const table = getTablePda(root, tableSeed);
const instructionTable = getInstructionTablePda(root, tableSeed);

const setup = await sendAndConfirmTransaction(connection, new Transaction().add(
  initializeDbRootInstruction(builder, { db_root: root, signer: app.publicKey }, { db_root_id: rootSeed }),
  setRootTableCreationFeeInstruction(builder, { db_root: root, signer: app.publicKey }, {
    db_root_id: rootSeed, new_fee: new BN(tableFee),
  }),
), [app], { commitment: "confirmed" });
await transaction(setup);
const account = await connection.getAccountInfo(root);
assert(account?.owner.equals(PROGRAM_ID));
const decoded = new BorshAccountsCoder(IQ_IDL).decode("DbRoot", account.data);
assert.equal(decoded.creator.toBase58(), appAddress);
assert.equal(decoded.table_creation_fee_is_set, true);
assert.equal(decoded.table_creation_fee_override.toNumber(), tableFee);
console.error("Verified app root", rootId, "creator", appAddress);

const creatorBefore = await connection.getBalance(app.publicKey);
const creation = await iq.writer.createTable(connection, payer, rootId, workspaceId,
  "Surfpool archive workspace", ["signature"], "signature", [], undefined, [payer.publicKey, editor.publicKey]);
const fee = verifyFee(await transaction(creation), payerAddress, appAddress,
  [root, table, instructionTable].map((address) => address.toBase58()));
const creatorAfter = await connection.getBalance(app.publicKey);
assert.equal(creatorAfter - creatorBefore, expectedCreatorShare);
console.error("Verified 69% app-wallet balance credit:", creatorAfter - creatorBefore, "lamports");

const payload = JSON.stringify({ signature: asset.signature });
await assert.rejects(iq.writer.writeRow(connection, outsider, rootId, workspaceId, payload),
  /signer not in writers/);
// Exercise the program's writer policy even when a client has not run the SDK's guard.
// The outsider's inventory initialization and the write are simulated, never submitted.
const user = outsider.publicKey;
const userInventory = getUserInventoryPda(user);
const trial = new Transaction({
  feePayer: user, recentBlockhash: (await connection.getLatestBlockhash()).blockhash,
}).add(
  userInitializeInstruction(builder, {
    user, user_inventory: userInventory, user_state: getUserPda(user), code_account: getCodeAccountPda(user),
  }),
  dbCodeInInstruction(builder, {
    user, user_inventory: userInventory, db_root: root, table,
    receiver: new PublicKey(DEFAULT_WRITE_FEE_RECEIVER),
  }, {
    db_root_id: rootSeed, table_seed: tableSeed, on_chain_path: "", session: null,
    metadata: JSON.stringify({
      filetype: "application/json", method: 0, filename: "workspace-proof.json", total_chunks: 1, data: payload,
    }),
  }),
);
trial.sign(outsider);
const rejected = await surfpoolRpc("simulateTransaction", [
  trial.serialize().toString("base64"), { encoding: "base64", sigVerify: true, commitment: "confirmed" },
]);
const notAuthorized = IQ_IDL.errors.find(({ name }) => name === "NotAuthorized").code;
assert.deepEqual(rejected.value.err, { InstructionError: [1, { Custom: notAuthorized }] },
  "Expected on-chain writer authorization to reject the outsider");

const reference = await iq.writer.writeRow(connection, editor, rootId, workspaceId, payload);
await transaction(reference);
const route = `/table/${table.toBase58()}/rows?fresh=true`;
const tableRows = await gatewayRead(gateway, route);
assert(tableRows.rows?.some((row) => row.signature === asset.signature),
  "The public gateway did not return the confirmed archive reference");
assert.equal(await connection.getBalance(app.publicKey), creatorAfter,
  "An ordinary archive reference must not pay the app creator a table-creation fee");

const evidence = {
  environment: "offline Surfpool",
  rpc: RPC,
  gateway,
  genesisHash,
  root: { id: rootId, address: root.toBase58(), creator: appAddress, setup },
  workspace: { id: workspaceId, address: table.toBase58(), payer: payerAddress, editor: editor.publicKey.toBase58(),
    creation, archive: asset.signature, reference, publicRead: route, nonWriterDeniedBySdk: true,
    simulatedUnauthorizedWrite: rejected.value.err },
  fee: { ...fee, creatorBalanceBefore: creatorBefore, creatorBalanceAfter: creatorAfter },
};
if (values.report) {
  const report = resolve(values.report);
  await mkdir(dirname(report), { recursive: true });
  await writeFile(report, JSON.stringify(evidence, null, 2) + "\n");
}
console.log(JSON.stringify(evidence, null, 2));
