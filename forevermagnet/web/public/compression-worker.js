// Modified for Forever Magnet to load the gzip-compressed codec from the site manifest.
let codec;

async function loadCodec() {
  const response = await fetch(new URL("forevermagnet-codec.wasm.gz", self.location.href));
  if (!response.ok) throw new Error("Could not load the WebAssembly archive codec.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Some static hosts mark the asset as HTTP gzip and the browser decodes it.
  const wasm = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
    : bytes;
  const { instance } = await WebAssembly.instantiate(wasm);
  return instance.exports;
}

async function pack({ memory, fm_alloc, fm_free, fm_block_size, fm_pack }, file) {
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
      const chunk = await file.slice(offset, offset + block).arrayBuffer();
      new Uint8Array(memory.buffer, input, chunk.byteLength).set(new Uint8Array(chunk));
      const length = fm_pack(input, chunk.byteLength, output);
      if (length <= 5 || length > chunk.byteLength + 5) throw new Error("Could not compress a file block.");
      parts.push(new Uint8Array(memory.buffer, output, length).slice());
      const progress = Math.floor(100 * (offset + chunk.byteLength) / file.size);
      if (progress !== reported) {
        self.postMessage({ progress });
        reported = progress;
      }
    }
  } finally {
    fm_free(input, block);
    fm_free(output, block + 5);
  }
  return new Blob(parts, { type: "application/octet-stream" });
}

function unpack({ memory, fm_alloc, fm_free, fm_block_size, fm_unpack }, { bytes, codec, expected }) {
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

self.onmessage = async ({ data }) => {
  try {
    const exports = await (codec ??= loadCodec());
    if (data.decode) {
      const decoded = unpack(exports, data.decode);
      self.postMessage({ decoded }, [decoded.buffer]);
    } else {
      self.postMessage({ packed: await pack(exports, data) });
    }
  } catch (error) {
    self.postMessage({ error: error.message || "Browser archive codec failed." });
  }
};
