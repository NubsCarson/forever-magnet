import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const help = `Usage:
  node live-cli.mjs status
  node live-cli.mjs load --torrent FILE.torrent --data FILE_OR_FOLDER
  node live-cli.mjs load-gateway --inscription SIGNATURE
  node live-cli.mjs claim
  node live-cli.mjs next-day
  node live-cli.mjs fixture

Use a payload file for a single-file torrent or its top-level data folder for a multi-file torrent.`;

async function main() {
  const [command = 'help', ...args] = process.argv.slice(2);
  if (['help', '--help', '-h'].includes(command)) {
    console.log(help);
    return;
  }
  if (!['status', 'load', 'load-gateway', 'claim', 'next-day', 'fixture'].includes(command)) {
    throw new Error(`Unknown command "${command}". Run node live-cli.mjs help.`);
  }
  let payload = {};
  if (command === 'load') {
    const { values } = parseArgs({ args, options: { torrent: { type: 'string' }, data: { type: 'string' } } });
    if (!values.torrent || !values.data) throw new Error('Use load --torrent FILE.torrent --data FILE_OR_FOLDER');
    const toAbsolutePath = (path) => path.startsWith('/') ? path : resolve(path);
    payload = { torrentPath: toAbsolutePath(values.torrent), dataPath: toAbsolutePath(values.data) };
  } else if (command === 'load-gateway') {
    const { values } = parseArgs({ args, options: { inscription: { type: 'string' } } });
    if (!values.inscription) throw new Error('Use load-gateway --inscription SIGNATURE');
    payload = { inscription: values.inscription };
  } else {
    parseArgs({ args });
  }

  let control;
  try {
    control = JSON.parse(await readFile(new URL('./run/live/control.json', import.meta.url), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    throw new Error('The live demo has not finished starting. Run bash start-live.sh and check its log.');
  }
  if (control.endpoint !== 'http://127.0.0.1:19111' || !/^[0-9a-f]{64}$/.test(control.token)) {
    throw new Error('Invalid local demo credentials');
  }
  let response;
  try {
    response = await fetch(`${control.endpoint}/${command}`, {
      headers: { Authorization: `Bearer ${control.token}`, 'Content-Type': 'application/json' },
      ...(command === 'status' ? {} : { method: 'POST', body: JSON.stringify(payload) }),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    if (error.name === 'TimeoutError') throw new Error('The demo is still processing. Check status before retrying.');
    throw new Error(`The local demo is unreachable at ${control.endpoint}`, { cause: error });
  }
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(result.error ?? `HTTP ${response.status}`);
  console.log(JSON.stringify(result, null, 2));
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
