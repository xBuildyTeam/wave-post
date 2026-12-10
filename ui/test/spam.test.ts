import { describe, expect, it } from "vitest";
import { checkSpam, filterPosts, type SpamContext } from "../src/lib/spam";
import { mineSync } from "../src/lib/pow";
import { finalizeEvent, getPublicKey } from "nostr-tools/pure";
import { fakePost, keys } from "./helpers";

const now = 1_700_000_000;

function ctx(over: Partial<SpamContext> = {}): Omit<SpamContext, "corpus"> {
  return {
    trusted: new Set<string>(),
    muted: new Set<string>(),
    blocked: new Set<string>(),
    minDifficulty: 16,
    everyone: false,
    selfPubkey: null,
    ...over,
  };
}

/** A real mined post so difficultyOf() sees actual proof of work. */
function minedPost(content: string, difficulty: number, secret: Uint8Array) {
  const template = { kind: 1, created_at: now, tags: [] as string[][], content };
  const mined = mineSync(template, difficulty, {}, getPublicKey(secret))!;
  const ev = finalizeEvent(mined, secret);
  return { id: ev.id, pubkey: ev.pubkey, created_at: ev.created_at, content, tags: ev.tags };
}

describe("spam rules (SPEC 6)", () => {
  it("shows a plain post from a trusted author without mining", () => {
    const post = fakePost({ pubkey: "b".repeat(64) });
    expect(checkSpam(post, { ...ctx({ trusted: new Set([post.pubkey]) }), corpus: [] })).toEqual({ hidden: false, reasons: [] });
  });

  it("hides low proof of work on everyone and in replies from strangers", () => {
    const post = fakePost({ id: "c".repeat(64), pubkey: "c".repeat(64), content: "gm" });
    const verdict = checkSpam(post, { ...ctx({ everyone: true }), corpus: [] });
    expect(verdict.hidden).toBe(true);
    expect(verdict.reasons.join()).toContain("low proof of work");

    const reply = fakePost({ pubkey: "c".repeat(64), tags: [["e", "a".repeat(64)]] });
    expect(checkSpam(reply, { ...ctx(), corpus: [] }).hidden).toBe(true);
  });

  it("accepts a mined post above the minimum", () => {
    const { secret } = keys();
    const post = minedPost("mined and fine", 6, secret);
    expect(checkSpam(post, { ...ctx({ everyone: true, minDifficulty: 6 }), corpus: [] }).hidden).toBe(false);
  });

  it("never hides your own posts", () => {
    const me = "d".repeat(64);
    const post = fakePost({ pubkey: me, content: "https://a.test https://b.test https://c.test" });
    expect(checkSpam(post, { ...ctx({ selfPubkey: me, everyone: true }), corpus: [] }).hidden).toBe(false);
  });

  it("hides muted and block-listed authors with a reason", () => {
    const post = fakePost({ pubkey: "e".repeat(64) });
    const muted = checkSpam(post, { ...ctx({ muted: new Set([post.pubkey]) }), corpus: [] });
    expect(muted.hidden).toBe(true);
    expect(muted.reasons).toContain("you muted this author");
    const blocked = checkSpam(post, { ...ctx({ blocked: new Set([post.pubkey]) }), corpus: [] });
    expect(blocked.reasons).toContain("author is on a block list you follow");
  });

  it("hides the same text from 3 authors within 10 minutes", () => {
    const posts = ["f", "1", "2", "3"].map((c, i) =>
      fakePost({ pubkey: (c + "0").repeat(32), content: "buy my coin", created_at: now + i }),
    );
    const verdict = checkSpam(posts[0], { ...ctx({ trusted: new Set(["f0".repeat(32)]) }), corpus: posts });
    expect(verdict.hidden).toBe(true);
    expect(verdict.reasons.join()).toContain("same text from");
  });

  it("does not flag two copies or copies spread over time", () => {
    const a = fakePost({ pubkey: "a1".repeat(32), content: "same", created_at: now });
    const b = fakePost({ pubkey: "a2".repeat(32), content: "same", created_at: now + 60 });
    expect(checkSpam(a, { ...ctx(), corpus: [a, b] }).hidden).toBe(false);
    const old = fakePost({ pubkey: "a3".repeat(32), content: "same", created_at: now + 3600 });
    expect(checkSpam(a, { ...ctx(), corpus: [a, b, old] }).hidden).toBe(false);
  });

  it("hides more than 2 links and link-only posts", () => {
    const many = fakePost({ content: "https://a.test https://b.test https://c.test" });
    expect(checkSpam(many, { ...ctx(), corpus: [] }).reasons.join()).toContain("more than 2 links");
    const only = fakePost({ content: "https://a.test" });
    expect(checkSpam(only, { ...ctx(), corpus: [] }).reasons).toContain("post is only links");
  });

  it("hides an author posting more than 10 times a minute", () => {
    const pubkey = "aa".repeat(32);
    const posts = Array.from({ length: 12 }, (_, i) => fakePost({ pubkey, content: `post ${i}`, created_at: now + i }));
    const verdict = checkSpam(posts[11], { ...ctx(), corpus: posts });
    expect(verdict.hidden).toBe(true);
    expect(verdict.reasons.join()).toContain("times in a minute");
  });

  it("returns visible and hidden with reasons from filterPosts", () => {
    const good = fakePost({ pubkey: "11".repeat(32), content: "hello there" });
    const bad = fakePost({ pubkey: "22".repeat(32), content: "https://a.test https://b.test https://c.test" });
    const { visible, hidden } = filterPosts([good, bad], ctx());
    expect(visible.map((p) => p.id)).toEqual([good.id]);
    expect(hidden).toHaveLength(1);
    expect(hidden[0].reasons.length).toBeGreaterThan(0);
  });
});
