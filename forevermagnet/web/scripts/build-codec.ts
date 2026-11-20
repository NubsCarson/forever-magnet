// Modified for Forever Magnet. See the repository NOTICE.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const project = fileURLToPath(new URL("../../", import.meta.url));
const target = join(project, "target");
const env = { ...process.env };
if (!env.AR_wasm32_unknown_unknown) {
  const host = execFileSync("rustc", ["-vV"], { cwd: project, encoding: "utf8" }).match(/^host: (.+)$/m)?.[1];
  if (!host) throw new Error("Could not determine the Rust host target.");
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], { cwd: project, encoding: "utf8" }).trim();
  const archiver = join(sysroot, "lib", "rustlib", host, "bin", process.platform === "win32" ? "llvm-ar.exe" : "llvm-ar");
  if (existsSync(archiver)) {
    env.AR_wasm32_unknown_unknown = archiver;
  } else {
    try {
      execFileSync("llvm-ar", ["--version"], { cwd: project, stdio: "ignore" });
      env.AR_wasm32_unknown_unknown = "llvm-ar";
    } catch {
      throw new Error("Install LLVM or run `rustup component add llvm-tools` to build the browser codec.");
    }
  }
}
execFileSync("cargo", ["build", "--locked", "-p", "forevermagnet-codec", "--profile", "wasm", "--target",
  "wasm32-unknown-unknown", "--target-dir", target], { cwd: project, env, stdio: "inherit" });
const codec = readFileSync(join(target, "wasm32-unknown-unknown", "wasm", "forevermagnet_codec.wasm"));
writeFileSync(new URL("../public/forevermagnet-codec.wasm.gz", import.meta.url), gzipSync(codec, { level: 9 }));
rmSync(new URL("../public/forevermagnet-codec.wasm", import.meta.url), { force: true });
