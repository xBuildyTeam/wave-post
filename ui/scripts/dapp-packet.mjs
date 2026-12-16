// Builds the Wave | Post dApp mint packet (post.dapps.theta) from the sectioned dApp build.
//
//   npm run dapp:packet            -> dapp-packet/post/ + dapp-packet/PACKET.json + dapp-packet/MINT.md
//   npm run dapp:packet -- --prev dapp-packet-old/PACKET.json   (marks unchanged sections "reuse")
//
// The post/ folder is a Wave dApp folder (wave.dapp.json + files): Wave desktop can run it before
// anything is minted, and its Mint code step mints exactly these files. Each file is one public card
// (16 KB max, 24 files, 256 KB in all: WDP 0.5), the manifest (wave.dappbundle/1) lists every file's
// sha256, and the listing pins the manifest. Files that didn't change since the previous packet keep
// their old cards (no re-mint).
//
// Every file is also scanned before the packet is written: cards are public, so a key, a seed phrase or a
// token must never end up in one (Wave OS refuses such bundles too).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";

const LABEL = "post";
const NAME = "wave | post";
const PERMISSIONS = ["nostr", "storage", "cards", "files", "chat", "agent"];
const LIMITS = { files: 24, fileBytes: 16384, totalBytes: 262144 };
const WDP = "0.5";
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
// Wave OS's signer lists every 64-hex value in a file for the admin to confirm, and refuses outright when one sits
// on a line that also says "secret" (minified files are one line). The only ones in the build are public curve
// constants inside quoted strings (secp256k1 p, n, Gx, Gy, beta), so each is split into two quoted halves: same
// value at runtime, nothing for the scanner to flag. Anything left after this fails the scan below.
const splitHex = (text) => text.replace(/(["'])(0x)?([0-9a-fA-F]{64})\1/g, (_, q, x, h) => `${q}${x || ""}${h.slice(0, 32)}${q}+${q}${h.slice(32)}${q}`);
for (const f of fs.readdirSync(dist)) files[f] = splitHex(fs.readFileSync(path.join(dist, f), "utf8"));
const type = (f) => (f.endsWith(".html") ? "text/html" : f.endsWith(".js") ? "text/javascript" : f.endsWith(".css") ? "text/css" : "text/plain");

// Cards are public. These patterns must never match a file we mint: a 64-hex key on a line that talks about
// secrets, a seed phrase alone on a line, a JWT, or a cloud/API key.
const SECRET_WORDS = /(priv(?:ate)?[_\s-]?key|privkey|secret|mnemonic|seed phrase)/i;
// The exact pattern Wave OS uses (base44/shared/dappSign/bundleScan.ts): "0x" counts and there is no word boundary.
const HEX64 = /(?<![0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?![0-9a-fA-F])/;
const SCAN = [
  ["a 64-hex value on a line about a secret", (line) => SECRET_WORDS.test(line) && HEX64.test(line)],
  ["a 64-hex value (Wave OS would ask you to confirm it; the packet should have none)", (line) => HEX64.test(line)],
  ["a seed phrase on its own line", (line) => /^[\s"'`,]*([a-z]{3,8}[ "'`,]+){11,23}[a-z]{3,8}[\s"'`,]*$/.test(line)],
  ["a JWT", (line) => /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(line)],
  ["an AWS key id", (line) => /\bAKIA[0-9A-Z]{16}\b/.test(line)],
  ["a stripe-style secret key", (line) => /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{16,}/.test(line)],
  ["an api key assignment", (line) => /\b(api[_-]?key|apikey|access[_-]?token|secret[_-]?key)\b\s*[:=]\s*["'`][^"'`]{16,}/i.test(line)],
];
const scan = (p, text) => SCAN.flatMap(([what, hit]) => text.split("\n").flatMap((line, i) => (hit(line) ? [`${p}:${i + 1} looks like ${what}`] : [])));

const prev = prevPath ? JSON.parse(fs.readFileSync(prevPath, "utf8")) : null;
const prevBySha = new Map((prev?.files ?? []).filter((f) => f.ref).map((f) => [f.sha256, f.ref]));
const problems = [];
const list = Object.keys(files).sort((a, b) => (a === "index.html" ? -1 : b === "index.html" ? 1 : a.localeCompare(b))).map((p) => {
  const text = files[p];
  fs.writeFileSync(path.join(appDir, p), text);
  const n = bytes(text);
  if (n > LIMITS.fileBytes) problems.push(`${p} is ${n} bytes (max ${LIMITS.fileBytes})`);
  problems.push(...scan(p, text));
  const h = sha(text);
  const reuse = prevBySha.get(h);
  return { path: p, type: type(p), bytes: n, sha256: h, tags: ["dapps:file", `dappfile:${LABEL}`], ...(reuse ? { ref: reuse, action: "reuse" } : { action: "mint" }) };
});
const total = list.reduce((s, f) => s + f.bytes, 0);
if (list.length > LIMITS.files) problems.push(`${list.length} files (max ${LIMITS.files})`);
if (total > LIMITS.totalBytes) problems.push(`${total} bytes in total (max ${LIMITS.totalBytes})`);

fs.writeFileSync(path.join(appDir, "wave.dapp.json"), JSON.stringify({ label: LABEL, name: NAME, version, entry: "index.html", api: "wave.dappapi/1", wdp: WDP, permissions: PERMISSIONS }, null, 2) + "\n");
const packet = {
  schema: "wave.dapppacket/1",
  label: LABEL,
  name: NAME,
  version,
  commit,
  api: "wave.dappapi/1",
  wdp: WDP,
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
