import assert from 'node:assert/strict';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { open, realpath, stat } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import bencode from 'bencode';
import Wire from 'bittorrent-protocol';

const BLOCK_SIZE = 16 * 1024;
const HASH_SIZE = 20;
const HOST = '127.0.0.1';
export const MAX_METAINFO_BYTES = 4 * 1024 * 1024;
const sha1 = (bytes) => createHash('sha1').update(bytes).digest();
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

function decodeMetainfo(torrent) {
  const bytes = Buffer.isBuffer(torrent) ? torrent : Buffer.from(torrent);
  let cursor = 0;
  let infoBytes;

  function readString() {
    const colon = bytes.indexOf(0x3a, cursor);
    const digits = colon < 0 ? '' : bytes.toString('latin1', cursor, colon);
    assert(/^(?:0|[1-9][0-9]*)$/.test(digits), 'Invalid bencoded string length');
    const end = colon + 1 + Number(digits);
    assert(end <= bytes.length, 'Truncated bencoded string');
    cursor = end;
    return bytes.subarray(colon + 1, end);
  }

  function readValue(depth) {
    assert(depth <= 64 && cursor < bytes.length, 'Invalid bencode nesting or unexpected end');
    const token = bytes[cursor];
    if (token === 0x69) {
      const end = bytes.indexOf(0x65, ++cursor);
      const digits = end < 0 ? '' : bytes.toString('latin1', cursor, end);
      assert(/^(?:0|-?[1-9][0-9]*)$/.test(digits), 'Invalid bencoded integer');
      cursor = end + 1;
      const number = Number(digits);
      assert(Number.isSafeInteger(number), 'Bencoded integer is out of range');
      return number;
    }
    if (token === 0x6c) {
      cursor++;
      const list = [];
      while (bytes[cursor] !== 0x65) list.push(readValue(depth + 1));
      cursor++;
      return list;
    }
    if (token === 0x64) {
      cursor++;
      const dictionary = Object.create(null);
      let previousKey;
      while (bytes[cursor] !== 0x65) {
        const key = readString();
        assert(!previousKey || previousKey.compare(key) < 0, 'Unsorted or duplicate bencode key');
        previousKey = key;
        const name = key.toString('latin1');
        const start = cursor;
        dictionary[name] = readValue(depth + 1);
        if (depth === 0 && name === 'info') infoBytes = bytes.subarray(start, cursor);
      }
      cursor++;
      return dictionary;
    }
    return readString();
  }

  const metainfo = readValue(0);
  assert(cursor === bytes.length && infoBytes?.[0] === 0x64, 'Missing or invalid torrent info dictionary');
  return { info: metainfo.info, infoBytes };
}

export function readTorrent(torrent) {
  assert(torrent.byteLength > 0 && torrent.byteLength <= MAX_METAINFO_BYTES, 'Provide a .torrent file up to 4 MiB');
  const { info, infoBytes } = decodeMetainfo(torrent);
  const pieceHashes = info.pieces;
  assert(Buffer.isBuffer(pieceHashes), 'This .torrent needs BitTorrent v1 metadata. Hybrid v1/v2 is supported.');
  const pieceLength = info['piece length'];
  assert(Number.isSafeInteger(pieceLength) && pieceLength > 0 && pieceLength <= 0xffffffff,
    'Invalid torrent piece length');
  const multiFile = Object.hasOwn(info, 'files');
  assert(multiFile !== Object.hasOwn(info, 'length'), 'Expected one torrent file layout');
  const name = utf8.decode(info['name.utf-8'] ?? info.name);
  assert(name.length > 0, 'Missing torrent name');
  const entries = multiFile ? info.files : [{ length: info.length }];
  assert(Array.isArray(entries) && entries.length > 0, 'Missing torrent file list');
  let length = 0;
  const files = entries.map((file) => {
    assert(file && Number.isSafeInteger(file.length) && file.length >= 0, 'Invalid torrent file length');
    let path = [];
    if (multiFile) {
      const components = file['path.utf-8'] ?? file.path;
      assert(Array.isArray(components) && components.length > 0, 'Missing torrent file path');
      path = components.map((component) => utf8.decode(component));
    }
    const start = length;
    length += file.length;
    assert(Number.isSafeInteger(length), 'Torrent content is too large');
    const padding = Buffer.isBuffer(file.attr) && file.attr.includes(0x70);
    return { length: file.length, start, end: length, path, padding };
  });
  const pieceCount = Math.ceil(length / pieceLength);
  assert(pieceCount > 0 && pieceHashes.length === pieceCount * HASH_SIZE, 'Torrent piece hashes do not match its size');
  return {
    infoHash: sha1(infoBytes).toString('hex'), name, length, multiFile,
    pieceLength, pieceCount, pieceHashes, files,
  };
}

function sizeOfPiece({ pieceLength, length }, index) {
  return Math.min(pieceLength, length - index * pieceLength);
}

async function fileBlockReader({ files, multiFile }, dataPath) {
  assert(typeof dataPath === 'string' && dataPath.length > 0, 'Provide the torrent data path');
  const root = await realpath(dataPath);
  if (multiFile) assert((await stat(root)).isDirectory(), 'Multi-file torrent data must be a directory');

  const sources = [];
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

  return async (start, length) => {
    const bytes = Buffer.alloc(length);
    let index = sources.findIndex((file) => file.end > start);
    for (let written = 0; written < length; index++) {
      const file = sources[index];
      const offset = start + written - file.start;
      const count = Math.min(length - written, file.length - offset);
      if (!file.padding) {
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

export async function seedTorrent({ torrent, bytes, dataPath, port = 0 }) {
  const metadata = readTorrent(torrent);
  const { infoHash, length, pieceCount, pieceLength } = metadata;
  let readBlock;
  if (bytes !== undefined) {
    assert(dataPath === undefined && bytes.length === length, 'In-memory bytes must match the torrent length');
    readBlock = (start, count) => bytes.subarray(start, start + count);
  } else {
    readBlock = await fileBlockReader(metadata, dataPath);
  }
  const bitfield = Buffer.alloc(Math.ceil(pieceCount / 8), 0xff);
  if (pieceCount % 8) bitfield[bitfield.length - 1] = (0xff << (8 - pieceCount % 8)) & 0xff;
  const peerId = randomBytes(20).toString('hex');
  const sockets = new Set();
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
        reply(error);
        socket.destroy();
      }
    });
    socket.pipe(wire).pipe(socket);
  });
  server.listen(port, HOST);
  await once(server, 'listening');
  return {
    infoHash,
    name: metadata.name,
    host: HOST,
    port: server.address().port,
    async close() {
      if (!server.listening) return;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

function requestBlock(wire, signal, index, offset, length) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    wire.request(index, offset, length, (error, block) => {
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve(block);
    });
  });
}

export async function probeTorrent({ torrent, host, port, expectedInfoHash, full = false, timeoutMs = 5_000, onBlock }) {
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
      sampled.push(other < sampled[0] ? other : other + 1);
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
