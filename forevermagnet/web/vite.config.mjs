import { PublicKey } from "@solana/web3.js";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  const address = loadEnv(mode, process.cwd()).VITE_FM_DONATION_ADDRESS?.trim();
  if (address) {
    try {
      if (new PublicKey(address).toBase58() !== address) throw new Error("Noncanonical public key");
    } catch {
      throw new Error("VITE_FM_DONATION_ADDRESS must be a Solana public key.");
    }
  }
  return {
    base: "./",
    oxc: { jsx: { runtime: "automatic" } },
    define: { global: "globalThis", "process.env": {} },
  };
});
