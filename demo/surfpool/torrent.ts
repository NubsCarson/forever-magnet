import type { Socket } from 'node:net';
import { isBencodeDictionary, readMetainfo } from '../../forevermagnet/web/app/bencode.ts';
import type { Bencode } from '../../forevermagnet/web/app/bencode.ts';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { open, realpath, stat } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import bencode from 'bencode';
import Wire from 'bittorrent-protocol';

export interface SeedInput { torrent: Uint8Array; bytes?: Uint8Array; dataPath?: string; port?: number }
interface ProbeInput {
  torrent: Uint8Array;
  host: string;
  port: number;
  expectedInfoHash: string;
  full?: boolean;
  timeoutMs?: number;
  onBlock?(block: { index: number; offset: number; bytes: Uint8Array }): void;
}

type TorrentMetadata = ReturnType<typeof readTorrent>;

const BLOCK_SIZE = 16 * 1024;
const HASH_SIZE = 20;
const HOST = '127.0.0.1';
export const MAX_METAINFO_BYTES = 4 * 1024 * 1024;
const sha1 = (bytes: Uint8Array) => createHash('sha1').update(bytes).digest();
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function createFixture() {
  const name = 'surfpool-seeding-fixture.bin';
  const blocks = Array.from({ length: 4 }, (_, index) =>
    Buffer.alloc(BLOCK_SIZE, `Surfpool seeding fixture, piece ${index}\n`));
  const bytes = Buffer.concat(blocks);
  return {
    bytes,
    name,
    torrent: Buffer.from(bencode.encode({
      info: {
        name, length: bytes.length, 'piece length': BLOCK_SIZE,
        pieces: Buffer.concat(blocks.map(sha1)),
      },
    })),
  };
}

export function readTorrent(torrent: Uint8Array) {
  assert(torrent.byteLength > 0 && torrent.byteLength <= MAX_METAINFO_BYTES, 'Provide a .torrent file up to 4 MiB');
  const { info, infoBytes } = readMetainfo(Buffer.from(torrent));
  const pieceHashes = info.pieces;
  assert(Buffer.isBuffer(pieceHashes), 'This .torrent needs BitTorrent v1 metadata. Hybrid v1/v2 is supported.');
  const pieceLength = info['piece length'];
  assert(typeof pieceLength === "number" && Number.isSafeInteger(pieceLength) && pieceLength > 0 && pieceLength <= 0xffffffff,
    'Invalid torrent piece length');
  const multiFile = Object.hasOwn(info, 'files');
  assert(multiFile !== Object.hasOwn(info, 'length'), 'Expected one torrent file layout');
  const filename = info['name.utf-8'] ?? info.name;
  assert(Buffer.isBuffer(filename), 'Missing torrent name');
  const name = utf8.decode(filename);
  assert(name.length > 0, 'Missing torrent name');
  const entries = multiFile ? info.files : [info];
  assert(Array.isArray(entries) && entries.length > 0, 'Missing torrent file list');
  let length = 0;
  const files = entries.map((file: Bencode) => {
    assert(isBencodeDictionary(file) && typeof file.length === "number" && Number.isSafeInteger(file.length) && file.length >= 0, 'Invalid torrent file length');
    let path: string[] = [];
    if (multiFile) {
      const components = file['path.utf-8'] ?? file.path;
      assert(Array.isArray(components) && components.length > 0, 'Missing torrent file path');
      path = components.map((component: Bencode) => {
        assert(Buffer.isBuffer(component), "Invalid torrent file path");
        return utf8.decode(component);
      });
    }
    const start = length;
    length += file.length;
    assert(Number.isSafeInteger(length), 'Torrent content is too large');
    const padding = multiFile && Buffer.isBuffer(file.attr) && file.attr.includes(0x70);
    return { length: file.length, start, end: length, path, padding };
  });
  const pieceCount = Math.ceil(length / pieceLength);
  assert(pieceCount > 0 && pieceHashes.length === pieceCount * HASH_SIZE, 'Torrent piece hashes do not match its size');
  return {
    infoHash: sha1(infoBytes).toString('hex'), name, length, multiFile,
    pieceLength, pieceCount, pieceHashes, files,
  };
}

function sizeOfPiece({ pieceLength, length }: TorrentMetadata, index: number) {
  return Math.min(pieceLength, length - index * pieceLength);
}

async function fileBlockReader({ files, multiFile }: TorrentMetadata, dataPath?: string) {
  assert(typeof dataPath === 'string' && dataPath.length > 0, 'Provide the torrent data path');
  const root = await realpath(dataPath);
  if (multiFile) assert((await stat(root)).isDirectory(), 'Multi-file torrent data must be a directory');

  const sources: (TorrentMetadata["files"][number] & { filename: string | undefined })[] = [];
  for (const file of files) {
    if (file.length === 0) continue;
    let filename;
    if (!file.padding) {
      assert(file.path.every((part) => part.length > 0 && part !== '.' && part !== '..' && !/[\\/:\x00]/.test(part)),
        'Unsafe path in torrent');
      filename = multiFile ? await realpath(resolve(root, ...file.path)) : root;
      if (multiFile) {
        const child = relative(root, filename);
        assert(child && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child),
          'Torrent file resolves outside its data directory');
      }
      const status = await stat(filename);
      assert(status.isFile() && status.size === file.length, `Unexpected file size or type for ${filename}`);
    }
    sources.push({ ...file, filename });
  }

  return async (start: number, length: number) => {
    const bytes = Buffer.alloc(length);
    let index = sources.findIndex((file) => file.end > start);
    for (let written = 0; written < length; index++) {
      const file = sources[index];
      assert(file, "Torrent block exceeds its file layout");
      const offset = start + written - file.start;
      const count = Math.min(length - written, file.length - offset);
      if (!file.padding) {
        assert(file.filename, "Missing torrent source file");
        const handle = await open(file.filename, 'r');
        try {
          for (let read = 0; read < count;) {
            const { bytesRead } = await handle.read(bytes, written + read, count - read, offset + read);
            assert(bytesRead > 0, `Torrent payload changed while serving ${file.filename}`);
            read += bytesRead;
          }
        } finally {
          await handle.close();
        }
      }
      written += count;
    }
    return bytes;
  };
}

export async function seedTorrent({ torrent, bytes, dataPath, port = 0 }: SeedInput) {
  const metadata = readTorrent(torrent);
  const { infoHash, length, pieceCount, pieceLength } = metadata;
  let readBlock: (start: number, count: number) => Uint8Array | Promise<Uint8Array>;
  if (bytes !== undefined) {
    assert(dataPath === undefined && bytes.length === length, 'In-memory bytes must match the torrent length');
    readBlock = (start, count) => bytes.subarray(start, start + count);
  } else {
    readBlock = await fileBlockReader(metadata, dataPath);
  }
  const bitfield = Buffer.alloc(Math.ceil(pieceCount / 8), 0xff);
  if (pieceCount % 8) bitfield[bitfield.length - 1] = (0xff << (8 - pieceCount % 8)) & 0xff;
  const peerId = randomBytes(20).toString('hex');
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    const wire = new Wire();
    socket.setTimeout(30_000, () => socket.destroy());
    socket.on('error', () => wire.destroy());
    socket.on('close', () => {
      sockets.delete(socket);
      wire.destroy();
    });
    wire.on('error', () => socket.destroy());
    wire.once('handshake', (requestedHash) => {
      if (requestedHash !== infoHash) {
        socket.destroy();
        return;
      }
      wire.handshake(infoHash, peerId);
      wire.bitfield(bitfield);
    });
    wire.on('interested', () => wire.unchoke());
    wire.on('request', async (index, offset, length, reply) => {
      if (index >= pieceCount || length > BLOCK_SIZE || length === 0 || offset + length > sizeOfPiece(metadata, index)) {
        reply(new Error('Invalid piece request'));
        return;
      }
      try {
        const block = await readBlock(index * pieceLength + offset, length);
        reply(null, block);
      } catch (error) {
        reply(error instanceof Error ? error : new Error(String(error)));
        socket.destroy();
      }
    });
    socket.pipe(wire).pipe(socket);
  });
  server.listen(port, HOST);
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== "string", "The torrent seeder has no TCP address");
  return {
    infoHash,
    name: metadata.name,
    host: HOST,
    port: address.port,
    async close() {
      if (!server.listening) return;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

function requestBlock(wire: Wire, signal: AbortSignal, index: number, offset: number, length: number) {
  return new Promise<Uint8Array>((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    wire.request(index, offset, length, (error, block) => {
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else if (block) resolve(block);
      else reject(new Error("Seeder returned an empty response."));
    });
  });
}

export async function probeTorrent({ torrent, host, port, expectedInfoHash, full = false, timeoutMs = 5_000, onBlock }: ProbeInput) {
  const metadata = readTorrent(torrent);
  const { infoHash, pieceHashes, pieceCount } = metadata;
  assert.equal(infoHash, expectedInfoHash);
  const socket = createConnection({ host, port });
  const wire = new Wire();
  const deadline = AbortSignal.timeout(timeoutMs);
  const disconnected = new AbortController();
  const signal = AbortSignal.any([deadline, disconnected.signal]);
  socket.on('error', (error) => disconnected.abort(error));
  socket.on('close', () => disconnected.abort(new Error('Seeder disconnected')));
  wire.on('error', (error) => disconnected.abort(error));

  try {
    await once(socket, 'connect', { signal });
    const handshake = once(wire, 'handshake', { signal });
    socket.pipe(wire).pipe(socket);
    wire.handshake(infoHash, randomBytes(20).toString('hex'));
    assert.equal((await handshake)[0], infoHash);
    const unchoke = once(wire, 'unchoke', { signal });
    wire.interested();
    await unchoke;

    const sampled = full ? Array.from({ length: pieceCount }, (_, index) => index) : [randomInt(pieceCount)];
    if (!full && pieceCount > 1) {
      const other = randomInt(pieceCount - 1);
      const [first] = sampled;
      assert(first !== undefined);
      sampled.push(other < first ? other : other + 1);
    }
    let bytes = 0;
    for (const index of sampled) {
      const length = sizeOfPiece(metadata, index);
      const hash = createHash('sha1');
      for (let offset = 0; offset < length; offset += BLOCK_SIZE) {
        const size = Math.min(length - offset, BLOCK_SIZE);
        const block = await requestBlock(wire, signal, index, offset, size);
        assert.equal(block.length, size, `Unexpected block length for torrent piece ${index}`);
        hash.update(block);
        onBlock?.({ index, offset, bytes: block });
      }
      const expected = pieceHashes.subarray(index * HASH_SIZE, (index + 1) * HASH_SIZE);
      assert(hash.digest().equals(expected), `Hash check failed for torrent piece ${index}`);
      bytes += length;
    }
    return { pieces: sampled, bytes };
  } finally {
    socket.destroy();
    wire.destroy();
  }
}
