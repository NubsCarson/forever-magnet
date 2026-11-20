import type { ArchiveCodec, CodecRequest, CodecResponse } from "./archive-codec.ts";

function openWorker(): Worker {
  return new Worker(new URL("./compression-worker.ts", import.meta.url), { type: "module" });
}

function request<T>(
  worker: Worker, input: CodecRequest, signal: AbortSignal,
  receive: (output: Exclude<CodecResponse, { error: string }>) => T | undefined,
  transfer: Transferable[] = [],
): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener("abort", abort);
      worker.onmessage = worker.onerror = worker.onmessageerror = null;
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    function abort() { fail(signal.reason); }

    signal.addEventListener("abort", abort, { once: true });
    worker.onmessage = ({ data }: MessageEvent<CodecResponse>) => {
      if ("error" in data) { fail(new Error(data.error)); return; }
      const result = receive(data);
      if (result !== undefined) {
        cleanup();
        resolve(result);
      }
    };
    worker.onerror = () => fail(new Error("Could not start the browser archive codec."));
    worker.onmessageerror = () => fail(new Error("Could not read the browser archive codec response."));
    try { worker.postMessage(input, transfer); }
    catch (error) { fail(error); }
  });
}

export const browserCodec: ArchiveCodec = {
  async pack(file, signal, onProgress) {
    signal.throwIfAborted();
    const worker = openWorker();
    try {
      return await request(worker, { file }, signal, (message) => {
        if ("progress" in message) onProgress?.(message.progress);
        return "packed" in message ? message.packed : undefined;
      });
    } finally {
      worker.terminate();
    }
  },
  openDecoder(signal) {
    let worker: Worker | undefined;
    return {
      async decode(block) {
        signal.throwIfAborted();
        if (block.codec === 0) return block.bytes;
        const bytes = Uint8Array.from(block.bytes);
        worker ??= openWorker();
        return request(worker, { decode: { ...block, bytes } }, signal,
          (message) => "decoded" in message ? message.decoded : undefined, [bytes.buffer]);
      },
      close() { worker?.terminate(); },
    };
  },
};
