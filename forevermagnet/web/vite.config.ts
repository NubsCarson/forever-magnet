import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { defineConfig, loadEnv } from "vite";
import type { Plugin } from "vite";

const guide = new URL("../../.agents/skills/forever-magnet/SKILL.md", import.meta.url);
const siteDocuments: Plugin = {
  name: "forever-magnet-site-documents",
  configureServer(server) {
    server.middlewares.use((request, response, next) => {
      const pathname = request.url?.split("?")[0];
      if ((pathname !== "/skill.md" && pathname !== "/skill.txt") || !["GET", "HEAD"].includes(request.method ?? "")) return next();
      response.setHeader("Content-Type", pathname === "/skill.txt" ? "text/plain; charset=utf-8" : "text/markdown; charset=utf-8");
      response.end(request.method === "HEAD" ? undefined : readFileSync(guide));
    });
  },
  generateBundle() {
    const guideBytes = readFileSync(guide);
    this.emitFile({ type: "asset", fileName: "skill.md", source: guideBytes });
    this.emitFile({ type: "asset", fileName: "skill.txt", source: guideBytes });
    for (const name of ["LICENSE", "NOTICE"]) {
      this.emitFile({ type: "asset", fileName: `${name}.txt`, source: readFileSync(new URL(`../../${name}`, import.meta.url)) });
    }
  },
};

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd());
  for (const setting of ["VITE_FM_DONATION_ADDRESS", "VITE_FM_SERVICE_FEE_RECIPIENT"]) {
    const address = env[setting]?.trim();
    if (!address) continue;
    try {
      if (new PublicKey(address).toBase58() !== address) throw new Error("Noncanonical public key");
    } catch {
      throw new Error(`${setting} must be a Solana public key.`);
    }
  }
  return {
    base: "./",
    // The IQ site export serves the worker beside the gzip-compressed codec.
    worker: { rolldownOptions: { output: { entryFileNames: "compression-worker.js" } } },
    plugins: [siteDocuments],
    oxc: { jsx: { runtime: "automatic" } },
    define: { global: "globalThis", "process.env": {}, __FM_SURFPOOL_WALLET__: env.VITE_FM_SURFPOOL_WALLET === "1" },
  };
});
