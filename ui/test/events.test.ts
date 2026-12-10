import { describe, expect, it } from "vitest";
import { ingestEvent, createState, viewPosts, recompute, visiblePosts } from "../src/state";
import { createWebHost } from "../src/host/web";
import { isVerifiedEvent, parseProfile, followListOf, pinAnnouncementsOf, replyTags } from "../src/lib/events";
import { sign, keys } from "./helpers";

describe("event verification (SPEC 3)", () => {
  it("accepts a real signature", () => {
    const { secret } = keys();
    expect(isVerifiedEvent(sign(secret, { content: "signed" }))).toBe(true);
  });

  it("rejects a tampered event and junk", () => {
    const { secret } = keys();
    const ev = sign(secret, { content: "signed" });
    expect(isVerifiedEvent({ ...ev, content: "changed" })).toBe(false);
    expect(isVerifiedEvent({ ...ev, id: "f".repeat(64) })).toBe(false);
    expect(isVerifiedEvent(null)).toBe(false);
    expect(isVerifiedEvent({ kind: 1 })).toBe(false);
  });

  it("ignores unverified events on ingest", () => {
    const state = createState(createWebHost());
    const { secret } = keys();
    const ev = sign(secret, { content: "real" });
    expect(ingestEvent(state, { ...ev, content: "fake" })).toBe(false);
    expect(ingestEvent(state, ev)).toBe(true);
    expect(ingestEvent(state, ev)).toBe(false);
  });
});

describe("feeds and lists", () => {
  it("parses profiles, follows and pin announcements", () => {
    const { secret, pubkey } = keys();
    const profile = sign(secret, { kind: 0, content: JSON.stringify({ name: "eddie", about: "hi" }) });
    expect(parseProfile(profile)?.name).toBe("eddie");

    const follow = sign(secret, { kind: 3, tags: [["p", "a".repeat(64)]] });
    expect(followListOf(follow)).toEqual(["a".repeat(64)]);

    const post = sign(secret, { content: "pinned" });
    const label = sign(secret, {
      kind: 1985,
      tags: [["L", "wave.post"], ["l", "pinned", "wave.post"], ["e", post.id], ["r", "v3:9"]],
    });
    const pin = pinAnnouncementsOf(label);
    expect(pin).toMatchObject({ eventId: post.id, ref: "v3:9" });
    expect(pin?.by).toBe(pubkey);
  });

  it("builds a web of trust home feed", () => {
    const state = createState(createWebHost());
    const me = keys();
    const friend = keys();
    const stranger = keys();
    state.identity = { secretKey: me.secret, pubkey: me.pubkey, npub: "", nsec: "" };
    ingestEvent(state, sign(me.secret, { kind: 3, tags: [["p", friend.pubkey]] }));
    ingestEvent(state, sign(friend.secret, { content: "from a friend" }));
    ingestEvent(state, sign(stranger.secret, { content: "from a stranger" }));
    recompute(state);
    state.view = "foryou";
    const posts = visiblePosts(state);
    expect(posts.map((p) => p.content)).toEqual(["from a friend"]);
    state.view = "following";
    expect(viewPosts(state)).toHaveLength(1);
  });

  it("builds NIP-10 reply tags", () => {
    const parent = sign(keys().secret, { content: "parent" });
    expect(replyTags(parent)).toEqual([
      ["e", parent.id, "", "root"],
      ["p", parent.pubkey],
    ]);
  });
});
