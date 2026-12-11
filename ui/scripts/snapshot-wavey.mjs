// Builds src/guide/wavey-cards.json: Wavey's knowledge cards read from Theta and checked
// (content hash matches the chain, signed by Wave's official signer). Run before a release:
//   node scripts/snapshot-wavey.mjs
import { keccak_256 } from "@noble/hashes/sha3.js";
import { writeFileSync, readFileSync } from "node:fs";
const cfg = readFileSync(new URL("../src/config.ts", import.meta.url), "utf8");
const LISTING = cfg.match(/WAVEY_LISTING_REF = "(v3:\d+)"/)[1];
const SIGNER = cfg.match(/WAVE_OFFICIAL_SIGNER = "(0x[0-9a-f]+)"/)[1];
const RPC = "https://eth-rpc-api.thetatoken.org/rpc";
const V3 = "0xdb8230f5a2859fca29e0ae6c8521784c1a34dc90";
const hex = (b) => "0x" + Buffer.from(b).toString("hex");
const unhex = (s) => Uint8Array.from(Buffer.from(s.replace(/^0x/, ""), "hex"));
const enc = (s) => new TextEncoder().encode(s);
const u256 = (n) => { const w = new Uint8Array(32); new DataView(w.buffer).setBigUint64(24, BigInt(n)); return w; };
const word = (d, i) => d.slice(32 * i, 32 * i + 32);
const uint = (b) => Number(BigInt(hex(b)));
async function rpc(batch) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(batch.map((b, id) => ({ jsonrpc: "2.0", id, ...b }))) });
  const out = await r.json();
  return batch.map((_, id) => out.find((x) => x.id === id)?.result);
}
const SEL = keccak_256(enc("cards(uint256)")).slice(0, 4);
const TOPIC0 = hex(keccak_256(enc("CardMinted(uint256,address,bytes32,bytes32,uint256,bool,bytes32,string[],bytes)")));
async function readCards(refs) {
  const ids = refs.map((r) => Number(r.slice(3)));
  const calls = await rpc(ids.map((id) => ({ method: "eth_call", params: [{ to: V3, data: hex([...SEL, ...u256(id)]) }, "latest"] })));
  const logsReq = calls.map((c, i) => { const d = unhex(c || "0x"); return d.length < 160 ? null : { id: ids[i], block: uint(word(d, 2)), hash: hex(word(d, 4)) }; });
  const logs = await rpc(logsReq.filter(Boolean).map((x) => ({ method: "eth_getLogs", params: [{ address: V3, fromBlock: "0x" + x.block.toString(16), toBlock: "0x" + x.block.toString(16), topics: [TOPIC0, hex(u256(x.id))] }] })));
  const out = [];
  logsReq.filter(Boolean).forEach((x, i) => {
    const log = logs[i]?.[0]; if (!log) return;
    const d = unhex(log.data);
    const contentHash = hex(word(d, 0));
    const co = uint(word(d, 5)); const cl = uint(d.slice(co, co + 32));
    const content = d.slice(co + 32, co + 32 + cl);
    const creator = "0x" + log.topics[2].slice(-40).toLowerCase();
    const ok = hex(keccak_256(content)) === contentHash && contentHash === x.hash;
    out.push({ ref: `v3:${x.id}`, creator, text: new TextDecoder().decode(content), shaOk: ok });
  });
  return out;
}
const [listing] = await readCards([LISTING]);
if (!listing?.shaOk || listing.creator !== SIGNER) throw new Error("listing didn't check out");
const refs = JSON.parse(listing.text).knowledge.filter((r) => /^v3:\d+$/.test(r)).slice(0, 120);
const cards = [];
for (let i = 0; i < refs.length; i += 30) cards.push(...(await readCards(refs.slice(i, i + 30))));
const good = cards.filter((c) => c.shaOk && c.creator === SIGNER).map(({ ref, text }) => ({ ref, text }));
writeFileSync(new URL("../src/guide/wavey-cards.json", import.meta.url), JSON.stringify({ listing: LISTING, at: new Date().toISOString().slice(0, 10), cards: good }, null, 0));
console.log(`listing ${LISTING}: ${good.length}/${refs.length} cards verified`);
