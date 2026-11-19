// Forever Seed loads a gzip-compressed codec asset from the site manifest.
self.onmessage = async ({ data: file }) => {
  try {
    const response = await fetch(new URL("forevermagnet-codec.wasm.gz", self.location.href));
    if (!response.ok) throw new Error("Could not load the WebAssembly compressor.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    // Some static hosts mark the asset as HTTP gzip and the browser decodes it.
    const wasm = bytes[0] === 0x1f && bytes[1] === 0x8b
      ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer()
      : bytes;
    const { instance } = await WebAssembly.instantiate(wasm);
    const { memory, fm_alloc, fm_free, fm_block_size, fm_pack } = instance.exports;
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
    self.postMessage({ packed: new Blob(parts, { type: "application/octet-stream" }) });
  } catch (error) {
    self.postMessage({ error: error.message || "Browser compression failed." });
  }
};
