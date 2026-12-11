import { describe, expect, it } from "vitest";
import { createState, ingestEvent, isWavePost, postRelays, cacheSnapshot, visiblePosts } from "../src/state";
import { createWebHost } from "../src/host/web";
import { bundledWaveyCards } from "../src/ui/wavey";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";

describe("release prep", () => {
  const sk = generateSecretKey();
  const me = getPublicKey(sk);
  it("wave posts are told apart by the client tag, and the global switch uses it", () => {
    const state = createState(createWebHost());
    const now = Math.floor(Date.now() / 1000);
    const a = finalizeEvent({ kind: 1, content: "made with wave", tags: [["client", "wave-post"], ["nonce", "1", "0"]], created_at: now }, sk);
    const b = finalizeEvent({ kind: 1, content: "elsewhere", tags: [], created_at: now }, generateSecretKey());
    ingestEvent(state, a);
    ingestEvent(state, b);
    expect(isWavePost(a)).toBe(true);
    expect(isWavePost(b)).toBe(false);
    state.view = "global";
    state.settings.minDifficulty = 0;
    state.settings.globalScope = "wave";
    expect(visiblePosts(state).map((p) => p.id)).toEqual([a.id]);
  });
  it("post-to picks relays per account", () => {
    const state = createState(createWebHost());
    expect(postRelays(state, me, "ws://wave.onion")).toBeUndefined();
    state.settings.postTo = { [me]: { mode: "wave" } };
    expect(postRelays(state, me, "ws://wave.onion")).toEqual(["ws://wave.onion"]);
    state.settings.postTo = { [me]: { mode: "some", relays: ["wss://a", "wss://b"] } };
    expect(postRelays(state, me, "ws://wave.onion")).toEqual(["wss://a", "wss://b"]);
  });
  it("the cache round-trips without re-verifying", () => {
    const state = createState(createWebHost());
    const ev = finalizeEvent({ kind: 1, content: "cached", tags: [], created_at: 1_800_000_000 }, sk);
    ingestEvent(state, ev);
    const snap = cacheSnapshot(state);
    const fresh = createState(createWebHost());
    for (const e of snap) ingestEvent(fresh, e, true);
    expect(fresh.posts.get(ev.id)?.content).toBe("cached");
  });
  it("ships wavey's verified cards", () => {
    expect(bundledWaveyCards().length).toBeGreaterThan(50);
  });
});
