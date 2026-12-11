// dApp build: NIP-19 names (npub, note, nsec, nprofile) with a small bech32, instead of nostr-tools.
import { bech32 } from "@scure/base";
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const bytes = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));
const enc = (p: string, h: string) => bech32.encode(p, bech32.toWords(bytes(h)), 5000);
export const npubEncode = (h: string) => enc("npub", h);
export const noteEncode = (h: string) => enc("note", h);
export const nsecEncode = (k: Uint8Array) => bech32.encode("nsec", bech32.toWords(k), 5000);
export function decode(s: string): { type: string; data: any } {
  const { prefix, words } = bech32.decode(s as `${string}1${string}`, 5000);
  const data = new Uint8Array(bech32.fromWords(words));
  if (prefix === "npub" || prefix === "note") return { type: prefix, data: hex(data) };
  if (prefix === "nsec") return { type: prefix, data };
  if (prefix === "nprofile" || prefix === "nevent") {
    for (let i = 0; i + 1 < data.length; ) {
      const t = data[i], l = data[i + 1], v = data.slice(i + 2, i + 2 + l);
      if (t === 0 && l === 32) return prefix === "nprofile" ? { type: prefix, data: { pubkey: hex(v), relays: [] } } : { type: prefix, data: { id: hex(v), relays: [] } };
      i += 2 + l;
    }
  }
  throw new Error("unsupported nostr name");
}
