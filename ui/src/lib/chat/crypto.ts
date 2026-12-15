// Private chat crypto (SPEC: docs/nodes-and-private-chats.md). Pure functions, no I/O.
//
// Chat keys: every account has a hybrid key pair, ML-KEM-1024 + P-384 (the Wave Vault PV2 pairing), derived
// from the account's Nostr secret key, so the account backup also restores chats. The public half is published
// as a signed replaceable event so others can invite you.
//
// Joining: the chat creator makes a random 32-byte chat key and wraps it for each member: ML-KEM encapsulation
// to their KEM key + an ephemeral P-384 ECDH with their ECDH key, both secrets through HKDF into a wrapping key
// (XChaCha20-Poly1305). A member needs both halves to unwrap, so breaking either one alone isn't enough.
//
// Messages: XChaCha20-Poly1305 under a key derived from the chat key. Each plaintext is signed by the sender's
// Nostr key inside the ciphertext, so a node never sees who wrote it.
import { ml_kem1024 } from "@noble/post-quantum/ml-kem";
import { p384 } from "@noble/curves/nist.js";
import { schnorr } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { randomBytes, bytesToHex, hexToBytes, utf8ToBytes, concatBytes } from "@noble/hashes/utils.js";
import type { NostrEvent } from "../../host/types";

export const CHAT_KEY_D = "wave.post.chatkey";
export const PV = "wpchat1";
const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64 = (b: Uint8Array): string => {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};
export const unb64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export { bytesToHex, hexToBytes, randomBytes };

export interface ChatKeys {
  kemPublic: Uint8Array;
  kemSecret: Uint8Array;
  ecdhPublic: Uint8Array;
  ecdhSecret: Uint8Array;
}

/** How long the chat seed is: 64 bytes for ML-KEM-1024, 48 for the P-384 scalar (WDP 0.5 CHAT_SEED). */
export const CHAT_SEED_BYTES = 112;

/**
 * The chat seed from a Nostr secret key (32 bytes). Wave derives the same 112 bytes for a dApp (WDP 0.5
 * nostr.chatSeed), so chats made in the app open in the dApp and the other way round.
 */
export function chatSeedFrom(nostrSecret: Uint8Array): Uint8Array {
  return hkdf(sha256, nostrSecret, utf8ToBytes("wave-post chat keys v1"), utf8ToBytes("kem+ecdh"), CHAT_SEED_BYTES);
}

/** Chat keys from a 112-byte seed: ML-KEM-1024 from the first 64 bytes, the P-384 scalar from the rest. */
export function keysFromSeed(seed: Uint8Array): ChatKeys {
  if (seed.length !== CHAT_SEED_BYTES) throw new Error(`a chat seed is ${CHAT_SEED_BYTES} bytes`);
  const kem = ml_kem1024.keygen(seed.slice(0, 64));
  // A 48-byte value reduced into a valid P-384 scalar.
  const n = p384.Point.Fn.ORDER;
  let x = BigInt("0x" + bytesToHex(seed.slice(64)));
  x = (x % (n - 1n)) + 1n;
  const ecdhSecret = hexToBytes(x.toString(16).padStart(96, "0"));
  return { kemPublic: kem.publicKey, kemSecret: kem.secretKey, ecdhPublic: p384.getPublicKey(ecdhSecret, true), ecdhSecret };
}

/** Deterministic chat keys from a Nostr secret key (32 bytes). */
export function chatKeysFrom(nostrSecret: Uint8Array): ChatKeys {
  return keysFromSeed(chatSeedFrom(nostrSecret));
}

export interface PublicChatKey {
  kem: Uint8Array;
  ecdh: Uint8Array;
}

/** The content of the published chat key event. */
export function chatKeyContent(k: ChatKeys): string {
  return JSON.stringify({ v: PV, kem: b64(k.kemPublic), ecdh: b64(k.ecdhPublic) });
}

export function parseChatKeyContent(content: string): PublicChatKey | null {
  try {
    const j = JSON.parse(content) as { v?: string; kem?: string; ecdh?: string };
    if (j.v !== PV || !j.kem || !j.ecdh) return null;
    const kem = unb64(j.kem);
    const ecdh = unb64(j.ecdh);
    if (kem.length !== 1568 || ecdh.length !== 49) return null;
    p384.Point.fromHex(bytesToHex(ecdh)); // throws on a bad point
    return { kem, ecdh };
  } catch {
    return null;
  }
}

function wrapKey(kemShared: Uint8Array, ecdhShared: Uint8Array, chatId: string, member: string): Uint8Array {
  return hkdf(sha256, concatBytes(kemShared, ecdhShared), utf8ToBytes(chatId), utf8ToBytes(`wave-post chat wrap v1 ${member}`), 32);
}

/** Wraps the chat key for one member. Output is base64 text. */
export function wrapChatKey(chatKey: Uint8Array, to: PublicChatKey, chatId: string, member: string): string {
  const { cipherText, sharedSecret } = ml_kem1024.encapsulate(to.kem);
  const eph = p384.utils.randomSecretKey();
  const ephPub = p384.getPublicKey(eph, true);
  const ecdhShared = p384.getSharedSecret(eph, to.ecdh, true).slice(1);
  const key = wrapKey(sharedSecret, ecdhShared, chatId, member);
  const nonce = randomBytes(24);
  const sealed = xchacha20poly1305(key, nonce).encrypt(chatKey);
  return b64(concatBytes(cipherText, ephPub, nonce, sealed));
}

export function unwrapChatKey(wrapped: string, mine: ChatKeys, chatId: string, member: string): Uint8Array | null {
  try {
    const raw = unb64(wrapped);
    const ct = raw.slice(0, 1568);
    const ephPub = raw.slice(1568, 1568 + 49);
    const nonce = raw.slice(1617, 1641);
    const sealed = raw.slice(1641);
    const kemShared = ml_kem1024.decapsulate(ct, mine.kemSecret);
    const ecdhShared = p384.getSharedSecret(mine.ecdhSecret, ephPub, true).slice(1);
    const key = wrapKey(kemShared, ecdhShared, chatId, member);
    const out = xchacha20poly1305(key, nonce).decrypt(sealed);
    return out.length === 32 ? out : null;
  } catch {
    return null;
  }
}

const msgKey = (chatKey: Uint8Array) => hkdf(sha256, chatKey, undefined, utf8ToBytes("wave-post chat messages v1"), 32);

export function seal(chatKey: Uint8Array, plaintext: string): string {
  const nonce = randomBytes(24);
  return b64(concatBytes(nonce, xchacha20poly1305(msgKey(chatKey), nonce).encrypt(enc.encode(plaintext))));
}

export function open(chatKey: Uint8Array, sealed: string): string | null {
  try {
    const raw = unb64(sealed);
    return dec.decode(xchacha20poly1305(msgKey(chatKey), raw.slice(0, 24)).decrypt(raw.slice(24)));
  } catch {
    return null;
  }
}

/** Today's mailbox for a chat: unlinkable across chats and days without the chat key. */
export function mailbox(chatKey: Uint8Array, day: number): string {
  return bytesToHex(hmac(sha256, chatKey, utf8ToBytes(`wave-post mailbox ${day}`))).slice(0, 32);
}
export const dayOf = (unixSeconds: number): number => Math.floor(unixSeconds / 86400);

/** Mailboxes to watch: today and the 7 days drop-offs live, plus tomorrow (clock skew). */
export function watchMailboxes(chatKey: Uint8Array, nowSeconds: number): string[] {
  const d = dayOf(nowSeconds);
  return Array.from({ length: 9 }, (_, i) => mailbox(chatKey, d + 1 - i));
}

export const hashHex = (s: string): string => bytesToHex(sha256(enc.encode(s)));

export function signHash(hash: string, nostrSecret: Uint8Array): string {
  return bytesToHex(schnorr.sign(hexToBytes(hash), nostrSecret));
}

/** A fresh throwaway key for a drop-off: never the account key, so a relay can't see who sent it. */
export function throwawayKey(): Uint8Array {
  for (;;) {
    const sk = randomBytes(32);
    try {
      schnorr.getPublicKey(sk);
      return sk;
    } catch {
      /* not a valid scalar (once in a very long while): take another */
    }
  }
}

/**
 * A signed Nostr event from any 32-byte key. The app makes its drop-off events here instead of pulling in a
 * Nostr client: the dApp build has no signing library for account keys, and this only ever signs with a
 * throwaway. Same id and signature format as any other Nostr event.
 */
export function signedEvent(sk: Uint8Array, kind: number, tags: string[][], content: string, at = Math.floor(Date.now() / 1000)): NostrEvent {
  const pubkey = bytesToHex(schnorr.getPublicKey(sk));
  const id = bytesToHex(sha256(utf8ToBytes(JSON.stringify([0, pubkey, at, kind, tags, content]))));
  return { id, pubkey, created_at: at, kind, tags, content, sig: bytesToHex(schnorr.sign(hexToBytes(id), sk)) };
}

export function verifyHash(hash: string, sig: string, pubkey: string): boolean {
  try {
    return schnorr.verify(hexToBytes(sig), hexToBytes(hash), hexToBytes(pubkey));
  } catch {
    return false;
  }
}

export const newChatKey = (): Uint8Array => randomBytes(32);
export const newChatId = (): string => bytesToHex(randomBytes(16));
