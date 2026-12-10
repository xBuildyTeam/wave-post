// Keys: your key is your account (SPEC 4). nsec / hex import, NIP-49 ncryptsec backups,
// and the optional passphrase lock (key kept in host secrets as ncryptsec when locked).
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { decode, nsecEncode, npubEncode } from "nostr-tools/nip19";
import { decrypt as nip49Decrypt, encrypt as nip49Encrypt } from "nostr-tools/nip49";

export interface Identity {
  secretKey: Uint8Array;
  pubkey: string;
  npub: string;
  nsec: string;
}

const HEX64 = /^[0-9a-f]{64}$/i;

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/, "");
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(clean)) throw new Error("not hex");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function newSecretKey(): Uint8Array {
  return generateSecretKey();
}

export function identityFromSecretKey(secretKey: Uint8Array): Identity {
  const pubkey = getPublicKey(secretKey);
  return { secretKey, pubkey, npub: npubEncode(pubkey), nsec: nsecEncode(secretKey) };
}

export function isNcryptsec(input: string): boolean {
  return input.trim().startsWith("ncryptsec1");
}

/**
 * Import from nsec, hex, or an ncryptsec with its passphrase.
 * Returns null when the input is not a usable key.
 */
export function importSecretKey(input: string, passphrase?: string): Uint8Array | null {
  const raw = input.trim();
  if (!raw) return null;
  try {
    if (isNcryptsec(raw)) {
      if (!passphrase) return null;
      return nip49Decrypt(raw, passphrase);
    }
    if (HEX64.test(raw)) return hexToBytes(raw);
    if (raw.startsWith("nsec1")) {
      const decoded = decode(raw);
      if (decoded.type !== "nsec") return null;
      return decoded.data as Uint8Array;
    }
    return null;
  } catch {
    return null;
  }
}

/** NIP-49 encrypted backup. Default logn is 16 in nostr-tools; 18 is a better desktop default. */
export function encryptSecretKey(secretKey: Uint8Array, passphrase: string, logn = 18): string {
  return nip49Encrypt(secretKey, passphrase, logn);
}

export function decryptSecretKey(ncryptsec: string, passphrase: string): Uint8Array {
  return nip49Decrypt(ncryptsec, passphrase);
}

export function npubOf(pubkeyHex: string): string {
  return npubEncode(pubkeyHex);
}
