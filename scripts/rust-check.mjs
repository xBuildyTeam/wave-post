// Runs `cargo check` on the Tauri shell when it exists and cargo is installed, so `npm test`
// covers the Rust side in CI and in Wave Expert runs. Skips quietly elsewhere (for example the
// UI-only sandbox), and says so.
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

if (!existsSync("src-tauri/Cargo.toml")) { console.log("rust-check: no src-tauri yet, skipped"); process.exit(0); }
if (spawnSync("cargo", ["--version"]).status !== 0) { console.log("rust-check: cargo not installed, skipped"); process.exit(0); }
if (!existsSync("ui/dist/index.html")) {
  const b = spawnSync("npm", ["--prefix", "ui", "run", "build"], { stdio: "inherit" });
  if (b.status !== 0) process.exit(b.status ?? 1);
}
const r = spawnSync("cargo", ["check", "--manifest-path", "src-tauri/Cargo.toml", "--all-targets"], { stdio: "inherit" });
if (r.status === 0) spawnSync("cargo", ["test", "--manifest-path", "src-tauri/Cargo.toml"], { stdio: "inherit" }).status === 0 || process.exit(1);
process.exit(r.status ?? 1);
