import { describe, expect, it } from "vitest";
import { finalizeEvent } from "nostr-tools/pure";
import { difficultyOf, idWithNonce, mineSync, stamp, withNonceTag } from "../src/lib/pow";
import { keys } from "./helpers";

describe("NIP-13 proof of work", () => {
  it("mines until the id meets the target", () => {
    const { secret, pubkey } = keys();
    const template = { kind: 1, created_at: 1_700_000_000, tags: [], content: "mined" };
    const mined = mineSync(template, 8, {}, pubkey)!;
    const event = finalizeEvent(mined, secret);
    expect(difficultyOf(event)).toBeGreaterThanOrEqual(8);
  });

  it("writes the nonce tag with the target", () => {
    const tags = withNonceTag([["p", "x"]], 42, 16);
    expect(tags).toContainEqual(["nonce", "42", "16"]);
    expect(tags).toContainEqual(["p", "x"]);
  });

  it("idWithNonce matches the mined id", () => {
    const { secret, pubkey } = keys();
    const template = { kind: 1, created_at: 1_700_000_001, tags: [], content: "counter check" };
    const mined = mineSync(template, 6, {}, pubkey)!;
    const nonce = mined.tags.find((t) => t[0] === "nonce")![1];
    expect(idWithNonce(template, pubkey, Number(nonce), 6)).toBe(finalizeEvent(mined, secret).id);
  });

  it("stamp signs a mined event and skips mining at difficulty 0", async () => {
    const { secret } = keys();
    const template = { kind: 1, created_at: 1_700_000_002, tags: [], content: "stamped" };
    const mined = await stamp(template, secret, 6);
    expect(mined).not.toBeNull();
    expect(difficultyOf(mined!)).toBeGreaterThanOrEqual(6);
    const plain = await stamp(template, secret, 0);
    expect(plain!.tags.some((t) => t[0] === "nonce")).toBe(false);
  });

  it("does not mine when already aborted", async () => {
    const { secret } = keys();
    const ctl = new AbortController();
    ctl.abort();
    const result = await stamp({ kind: 1, created_at: 1, tags: [], content: "x" }, secret, 16, { signal: ctl.signal });
    expect(result).toBeNull();
  });
});
