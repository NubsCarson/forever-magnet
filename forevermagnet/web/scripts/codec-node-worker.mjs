import { readFile } from "node:fs/promises";
import { parentPort, workerData } from "node:worker_threads";

const workerUrl = new URL("../public/compression-worker.js", import.meta.url);
const codecUrl = new URL(workerData);
globalThis.self = {
  location: workerUrl,
  postMessage(message, transfer) { parentPort.postMessage(message, transfer); },
};
globalThis.fetch = async (url) => {
  if (url.href !== new URL("forevermagnet-codec.wasm.gz", workerUrl).href) {
    throw new Error("Unexpected archive codec URL.");
  }
  return new Response(await readFile(codecUrl));
};
await import(workerUrl.href);
parentPort.on("message", (data) => self.onmessage({ data }));
