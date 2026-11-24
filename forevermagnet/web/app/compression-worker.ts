import { openArchiveCodec } from "./archive-codec.ts";
import type { CodecRequest, CodecResponse } from "./archive-codec.ts";
import { errorMessage } from "./validation.ts";

const scope = self as DedicatedWorkerGlobalScope;
const codec = openArchiveCodec(async () => {
  const response = await fetch(new URL(import.meta.env.DEV ? "../forevermagnet-codec.wasm.gz" : "./forevermagnet-codec.wasm.gz", scope.location.href));
  if (!response.ok) throw new Error("Could not load the WebAssembly archive codec.");
  return new Uint8Array(await response.arrayBuffer());
});
const signal = new AbortController().signal;
const decoder = codec.openDecoder(signal);
const encoder = codec.openEncoder(signal);

function send(message: CodecResponse, transfer: Transferable[] = []) {
  scope.postMessage(message, transfer);
}

scope.onmessage = async ({ data }: MessageEvent<CodecRequest>) => {
  try {
    if ("decode" in data) {
      const decoded = await decoder.decode(data.decode);
      send({ decoded }, [decoded.buffer]);
    } else {
      const encoded = await encoder.encode(data.encode);
      send({ encoded }, [encoded.bytes.buffer]);
    }
  } catch (error) {
    send({ error: errorMessage(error, "Browser archive codec failed.") });
  }
};
