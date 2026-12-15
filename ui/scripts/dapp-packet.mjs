// Builds the Wave | Post dApp mint packet (post.dapps.theta) from the sectioned dApp build.
//
//   npm run dapp:packet            -> dapp-packet/post/ + dapp-packet/PACKET.json + dapp-packet/MINT.md
//   npm run dapp:packet -- --prev dapp-packet-old/PACKET.json   (marks unchanged sections "reuse")
//
// The post/ folder is a Wave dApp folder (wave.dapp.json + files): Wave desktop can run it before
// anything is minted, and its Mint code step mints exactly these files. Each file is one public card
// (16 KB max), the manifest (wave.dappbundle/1) lists every file's sha256, and the listing pins the
// manifest. Files that didn't change since the previous packet keep their old cards (no re-mint).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";

const LABEL = "post";
const NAME = "wave | post";
const PERMISSIONS = ["nostr", "storage", "cards", "files"];
const LIMITS = { files: 16, fileBytes: 16384, totalBytes: 163840 };
const root = path.dirname(path.dirname(new URL(import.meta.url).pathname));
const args = process.argv.slice(2);
const prevPath = args.includes("--prev") ? args[args.indexOf("--prev") + 1] : null;
const outDir = path.join(root, "dapp-packet");
const appDir = path.join(outDir, LABEL);
const sha = (t) => crypto.createHash("sha256").update(t).digest("hex");
const bytes = (t) => Buffer.byteLength(t, "utf8");

execSync("npx vite build --mode dapp", { cwd: root, stdio: "inherit" });
const dist = path.join(root, "dist-dapp");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
let commit = "";
try { commit = execSync("git rev-parse --short HEAD", { cwd: root }).toString().trim(); } catch { /* not a git checkout */ }

// A tiny AMD loader: each section calls define(id, deps, factory); app.js is the entry. Exports objects
// are made up front, so sections can refer to each other (they only read exports when called).
const loader = `(function(){var M={},started=false;function load(id){var m=M[id];if(!m)throw new Error("wave | post: missing section "+id);if(m.s)return m.e;m.s=1;var a=m.d.map(function(d){return d==="exports"?m.e:d==="require"?function(){}:load(d.replace(/^\\.\\//,""))});var r=m.f.apply(null,a);if(r!==undefined&&r!==m.e)m.e=r;return m.e}window.define=function(id,deps,f){M[id]={d:deps,f:f,e:{},s:0};if(id==="app"&&!started){started=true;setTimeout(function(){load("app")},0)}};window.define.amd=true})();\n`;

const sections = fs.readdirSync(dist).filter((f) => f.endsWith(".js") && f !== "app.js").sort();
const index = `<!doctype html>
<html lang="en" dir="ltr">
<head><meta charset="utf-8" /><meta name="color-scheme" content="dark" /><title>${NAME}</title><link rel="stylesheet" href="style.css" /></head>
<body>
<div id="app" class="app" aria-live="polite"><div class="splash"><div class="splash-name">wave <span class="pipe">|</span> post</div><div class="splash-sub">loading…</div></div></div>
<script src="loader.js"></script>
${sections.map((f) => `<script src="${f}"></script>`).join("\n")}
<script src="app.js"></script>
</body>
</html>
`;

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });
const files = { "index.html": index, "loader.js": loader };
for (const f of fs.readdirSync(dist)) files[f] = fs.readFileSync(path.join(dist, f), "utf8");
const type = (f) => (f.endsWith(".html") ? "text/html" : f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/plain");

const prev = prevPath ? JSON.parse(fs.readFileSync(prevPath, "utf8")) : null;
const prevBySha = new Map((prev?.files ?? []).filter((f) => f.ref).map((f) => [f.sha256, f.ref]));
const problems = [];
const list = Object.keys(files).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b))).map((p) => {
  const text = files[p];
  fs.writeFileSync(path.join(appDir, p), text);
  const n = bytes(text);
  if (n > LIMITS.fileBytes) problems.push(`${p} is ${n} bytes (max ${LIMITS.fileBytes})`);
  const h = sha(text);
  const reuse = prevBySha.get(h);
  return { path: p, type: type(p), bytes: n, sha256: h, tags: ["dapps:file", `dappfile:${LABEL}`], ...(reuse ? { ref: reuse, action: "reuse" } : { action: "mint" }) };
});
const total = list.reduce((s, f) => s + f.bytes, 0);
if (list.length > LIMITS.files) problems.push(`${list.length} files (max ${LIMITS.files})`);
if (total > LIMITS.totalBytes) problems.push(`${total} bytes in total (max ${LIMITS.totalBytes})`);

fs.writeFileSync(path.join(appDir, "wave.dapp.json"), JSON.stringify({ label: LABEL, name: NAME, version, entry: "index.html", permissions: PERMISSIONS }, null, 2) + "\n");
const packet = {
  schema: "wave.dapppacket/1",
  label: LABEL,
  name: NAME,
  version,
  commit,
  api: "wave.dappapi/1",
  wdp: "0.4",
  entry: "index.html",
  permissions: PERMISSIONS,
  files: list,
  totals: { files: list.length, bytes: total, toMint: list.filter((f) => f.action === "mint").length, reused: list.filter((f) => f.action === "reuse").length },
  manifest: { schema: "wave.dappbundle/1", tags: ["dapps:bundle", `dapp:${LABEL}`], note: "made by Wave desktop's Mint code step from the file cards' refs" },
  listing: { tags: ["dapps:listing", `dapp:${LABEL}`], field: "bundle", value: "v3:<manifest>#<manifest sha256>" },
  problems,
};
fs.writeFileSync(path.join(outDir, "PACKET.json"), JSON.stringify(packet, null, 2) + "\n");
const guide = path.join(root, "..", "docs", "dapp-mint.md");
if (fs.existsSync(guide)) fs.copyFileSync(guide, path.join(outDir, "MINT.md"));
console.log(`\n${NAME} dApp packet ${version}${commit ? ` (${commit})` : ""}: ${list.length} files, ${total.toLocaleString()} bytes, ${packet.totals.toMint} to mint, ${packet.totals.reused} reused`);
for (const f of list) console.log(`  ${f.action === "mint" ? "mint " : "reuse"} ${f.path.padEnd(12)} ${String(f.bytes).padStart(6)} B  ${f.sha256.slice(0, 12)}`);
if (problems.length) { console.error("\nPROBLEMS:\n  " + problems.join("\n  ")); process.exit(1); }
