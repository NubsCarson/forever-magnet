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

export interface ArchiveCodec {
  pack(file: Blob, signal: AbortSignal, onProgress?: (percent: number) => void): Promise<Blob>;
  openDecoder(signal: AbortSignal): ArchiveDecoder;
}

export type CodecRequest = { file: Blob } | { decode: DecodeBlock };
export type CodecResponse = { packed: Blob } | { decoded: Uint8Array<ArrayBuffer> }
  | { progress: number } | { error: string };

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

async function pack({ memory, fm_alloc, fm_free, fm_block_size, fm_pack }: WasmCodec,
  file: Blob, signal: AbortSignal, onProgress?: (percent: number) => void): Promise<Blob> {
  const block = fm_block_size();
  const header = new Uint8Array(12);
  header.set([70, 77, 66, 49]); // FMB1
  new DataView(header.buffer).setBigUint64(4, BigInt(file.size), true);
  const parts = [header];
  const input = fm_alloc(block);
  const output = fm_alloc(block + 5);
  try {
    let reported = -1;
    for (let offset = 0; offset < file.size; offset += block) {
      signal.throwIfAborted();
      const chunk = await file.slice(offset, offset + block).arrayBuffer();
      new Uint8Array(memory.buffer, input, chunk.byteLength).set(new Uint8Array(chunk));
      const length = fm_pack(input, chunk.byteLength, output);
      if (length <= 5 || length > chunk.byteLength + 5) throw new Error("Could not compress a file block.");
      parts.push(new Uint8Array(memory.buffer, output, length).slice());
      const progress = Math.floor(100 * (offset + chunk.byteLength) / file.size);
      if (progress !== reported) {
        onProgress?.(progress);
        reported = progress;
      }
    }
  } finally {
    fm_free(input, block);
    fm_free(output, block + 5);
  }
  return new Blob(parts, { type: "application/octet-stream" });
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
    async pack(file, signal, onProgress) {
      signal.throwIfAborted();
      return pack(await codec(), file, signal, onProgress);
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
