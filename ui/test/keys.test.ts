import { describe, expect, it } from "vitest";
import { generateSecretKey } from "nostr-tools/pure";
import {
  bytesToHex,
  decryptSecretKey,
  encryptSecretKey,
  identityFromSecretKey,
  importSecretKey,
  isNcryptsec,
  newSecretKey,
  npubOf,
} from "../src/lib/keys";

describe("keys", () => {
  it("derives npub and nsec from a secret key", () => {
    const identity = identityFromSecretKey(generateSecretKey());
    expect(identity.npub.startsWith("npub1")).toBe(true);
    expect(identity.nsec.startsWith("nsec1")).toBe(true);
    expect(identity.pubkey).toHaveLength(64);
    expect(npubOf(identity.pubkey)).toBe(identity.npub);
  });

  it("imports nsec, hex and ncryptsec", () => {
    const identity = identityFromSecretKey(newSecretKey());
    expect(bytesToHex(importSecretKey(identity.nsec)!)).toBe(bytesToHex(identity.secretKey));
    expect(bytesToHex(importSecretKey(bytesToHex(identity.secretKey))!)).toBe(bytesToHex(identity.secretKey));
    const ncryptsec = encryptSecretKey(identity.secretKey, "correct horse", 10);
    expect(isNcryptsec(ncryptsec)).toBe(true);
    expect(bytesToHex(importSecretKey(ncryptsec, "correct horse")!)).toBe(bytesToHex(identity.secretKey));
  });

  it("rejects junk and wrong passphrases", () => {
    expect(importSecretKey("not a key")).toBeNull();
    expect(importSecretKey("")).toBeNull();
    const ncryptsec = encryptSecretKey(newSecretKey(), "right", 10);
    expect(() => decryptSecretKey(ncryptsec, "wrong")).toThrow();
  });
});
