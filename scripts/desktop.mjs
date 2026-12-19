import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { loadProduct, root } from "./product.mjs";

const action = process.argv[2];
if (!["dev", "build"].includes(action)) throw Error("Expected dev or build");
const env = { ...process.env };
const product = loadProduct();
if (product.id !== "momo-music") {
  env.CARGO_TARGET_DIR = path.join(product.output, "target");
}
const local = path.join(root, ".build");
// Prefer the normal system toolchain. Also support a workspace-local GNU installation.
const systemCargo = spawnSync("cargo", ["--version"], {
  stdio: "ignore",
  windowsHide: true,
});
if (
  process.platform === "win32" &&
  systemCargo.error &&
  existsSync(path.join(local, "cargo/bin/cargo.exe")) &&
  existsSync(path.join(local, "mingw/bin/clang.exe"))
) {
  const key =
    Object.keys(env).find((key) => key.toLowerCase() === "path") || "PATH";
  env[key] = [
    path.join(local, "cargo/bin"),
    path.join(local, "mingw/bin"),
    env[key],
  ].join(path.delimiter);
  Object.assign(env, {
    CARGO_HOME: path.join(local, "cargo"),
    RUSTUP_HOME: path.join(local, "rustup"),
    CC: "clang",
    AR: "llvm-ar",
    CARGO_TARGET_X86_64_PC_WINDOWS_GNU_LINKER: "x86_64-w64-mingw32-gcc",
  });
}
mkdirSync(product.output, { recursive: true });
const stage = mkdtempSync(path.join(product.output, "tauri-"));
try {
  const config = path.join(stage, "product.conf.json");
  writeFileSync(config, JSON.stringify(product.nativeConfig));
  const child = spawnSync(
    process.execPath,
    [env.npm_execpath, "--filter", "@momo/desktop", "tauri", action, "--config", config, ...process.argv.slice(3)],
    { env, cwd: root, stdio: "inherit" },
  );
  if (child.error) throw child.error;
  process.exitCode = child.status ?? 1;
} finally {
  rmSync(stage, { recursive: true, force: true });
}
