import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../../", import.meta.url));
const target = join(project, "target");
const env = { ...process.env };
if (!env.AR_wasm32_unknown_unknown) {
  const host = execFileSync("rustc", ["-vV"], { cwd: project, encoding: "utf8" }).match(/^host: (.+)$/m)[1];
  const sysroot = execFileSync("rustc", ["--print", "sysroot"], { cwd: project, encoding: "utf8" }).trim();
  const archiver = join(sysroot, "lib", "rustlib", host, "bin", process.platform === "win32" ? "llvm-ar.exe" : "llvm-ar");
  if (!existsSync(archiver)) {
    throw new Error("Install the Rust LLVM tools with `rustup component add llvm-tools` to build the browser codec.");
  }
  env.AR_wasm32_unknown_unknown = archiver;
}
execFileSync("cargo", ["build", "--locked", "-p", "forevermagnet-codec", "--profile", "wasm", "--target",
  "wasm32-unknown-unknown", "--target-dir", target], { cwd: project, env, stdio: "inherit" });
copyFileSync(join(target, "wasm32-unknown-unknown", "wasm", "forevermagnet_codec.wasm"),
  new URL("../public/forevermagnet-codec.wasm", import.meta.url));
