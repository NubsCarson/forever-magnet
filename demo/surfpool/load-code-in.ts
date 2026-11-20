import { isRecord } from "../../forevermagnet/web/app/validation.ts";
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import iq from '@iqlabs-official/solana-sdk';

const path = process.argv[2];
assert(path, 'Pass a local IQLabs Code-In SBF binary');
const elf = await readFile(path);
assert.equal(elf.subarray(0, 4).toString('hex'), '7f454c46', 'Expected an ELF program');
const response = await fetch('http://127.0.0.1:19109', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0', id: 1, method: 'surfnet_writeProgram',
    params: [iq.contract.PROGRAM_ID.toBase58(), elf.toString('hex'), 0],
  }),
  signal: AbortSignal.timeout(30_000),
});
if (!response.ok) throw new Error(`Loading Code-In: HTTP ${response.status}`);
const body: unknown = await response.json();
assert(isRecord(body), "Invalid Code-In RPC response");
if (body.error) throw new Error(`Loading Code-In: ${JSON.stringify(body.error)}`);
