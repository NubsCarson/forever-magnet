import { isRecord } from '../../forevermagnet/web/app/validation.ts';

export const RPC = 'http://127.0.0.1:19109';

export async function surfpoolRpc(method: string, params: readonly unknown[] = []): Promise<unknown> {
  const response = await fetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`${method} returned HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!isRecord(body)) throw new Error(`${method} returned invalid JSON-RPC data`);
  if (isRecord(body.error)) throw new Error(`${method} failed: ${String(body.error.message)}`);
  if (!Object.hasOwn(body, 'result')) throw new Error(`${method} did not return a result`);
  return body.result;
}
