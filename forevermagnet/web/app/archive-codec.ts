export type BlockCodec = 0 | 1 | 2 | 3;

export function isBlockCodec(value: unknown): value is BlockCodec {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export interface DecodeBlock {
  bytes: Uint8Array<ArrayBuffer>;
  codec: BlockCodec;
  expected: number;
}

export interface ArchiveDecoder {
  decode(block: DecodeBlock): Promise<Uint8Array<ArrayBuffer>>;
  close(): void;
}

export interface EncodedBlock {
  bytes: Uint8Array<ArrayBuffer>;
  codec: BlockCodec;
}

export interface ArchiveEncoder {
  encode(bytes: Uint8Array<ArrayBuffer>): Promise<EncodedBlock>;
  close(): void;
}

export interface ArchiveCodec {
  openEncoder(signal: AbortSignal): ArchiveEncoder;
  openDecoder(signal: AbortSignal): ArchiveDecoder;
}

export type CodecRequest = { encode: Uint8Array<ArrayBuffer> } | { decode: DecodeBlock };
export type CodecResponse = { encoded: EncodedBlock } | { decoded: Uint8Array<ArrayBuffer> } | { error: string };

interface WasmCodec {
  memory: WebAssembly.Memory;
  fm_alloc(length: number): number;
  fm_free(pointer: number, length: number): void;
  fm_block_size(): number;
  fm_pack(input: number, length: number, output: number): number;
  fm_unpack(codec: number, input: number, length: number, output: number, expected: number): number;
}

async function instantiateCodec(bytes: Uint8Array<ArrayBuffer>): Promise<WasmCodec> {
  // Some hosts apply HTTP gzip, so the bytes can arrive already decoded.
  const wasm = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    : bytes;
  const { instance } = await WebAssembly.instantiate(wasm);
  if (!hasCodecExports(instance.exports)) throw new Error("Invalid WebAssembly archive codec exports.");
  return instance.exports;
}

function hasCodecExports(exports: WebAssembly.Exports): exports is WebAssembly.Exports & WasmCodec {
  return exports.memory instanceof WebAssembly.Memory
    && typeof exports.fm_alloc === "function" && typeof exports.fm_free === "function"
    && typeof exports.fm_block_size === "function" && typeof exports.fm_pack === "function"
    && typeof exports.fm_unpack === "function";
}

function encode({ memory, fm_alloc, fm_free, fm_block_size, fm_pack }: WasmCodec,
  bytes: Uint8Array<ArrayBuffer>): EncodedBlock {
  if (!bytes.length || bytes.length > fm_block_size()) throw new Error("Invalid archive block length.");
  const input = fm_alloc(bytes.length);
  const capacity = bytes.length + 5;
  const output = fm_alloc(capacity);
  try {
    new Uint8Array(memory.buffer, input, bytes.length).set(bytes);
    const length = fm_pack(input, bytes.length, output);
    if (length <= 5 || length > capacity) throw new Error("Could not compress a file block.");
    const frame = new DataView(memory.buffer, output, length);
    const kind = frame.getUint8(0);
    const stored = frame.getUint32(1, true);
    if (!isBlockCodec(kind) || stored !== length - 5 || (kind === 0 && stored !== bytes.length)) {
      throw new Error("The compressor returned an invalid block.");
    }
    return { codec: kind, bytes: new Uint8Array(memory.buffer, output + 5, stored).slice() };
  } finally {
    fm_free(input, bytes.length);
    fm_free(output, capacity);
  }
}

function unpack({ memory, fm_alloc, fm_free, fm_block_size, fm_unpack }: WasmCodec,
  { bytes, codec, expected }: DecodeBlock): Uint8Array<ArrayBuffer> {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > 512 * 1024 ||
      !Number.isInteger(expected) || expected < 1 || expected > fm_block_size()) {
    throw new Error("Invalid archive block length.");
  }
  const input = fm_alloc(bytes.byteLength);
  const output = fm_alloc(expected);
  try {
    new Uint8Array(memory.buffer, input, bytes.byteLength).set(bytes);
    if (fm_unpack(codec, input, bytes.byteLength, output, expected) !== expected) {
      throw new Error("Could not decode an archive block.");
    }
    return new Uint8Array(memory.buffer, output, expected).slice();
  } finally {
    fm_free(input, bytes.byteLength);
    fm_free(output, expected);
  }
}

export function openArchiveCodec(load: () => Promise<Uint8Array<ArrayBuffer>>): ArchiveCodec {
  let wasm: Promise<WasmCodec> | undefined;
  function codec() {
    return wasm ??= load().then(instantiateCodec);
  }
  return {
    openEncoder(signal) {
      return {
        async encode(bytes) {
          signal.throwIfAborted();
          const exports = await codec();
          signal.throwIfAborted();
          return encode(exports, bytes);
        },
        close() {},
      };
    },
    openDecoder(signal) {
      return {
        async decode(block) {
          signal.throwIfAborted();
          if (block.codec === 0) return block.bytes;
          const exports = await codec();
          signal.throwIfAborted();
          return unpack(exports, block);
        },
        close() {},
      };
    },
  };
}
