import { describe, expect, it } from "vitest";
import { rankForYou, tokens, isLike } from "../src/lib/foryou";
import { createState, ingestEvent, threadOf, myLikedPosts, myLikeOf } from "../src/state";
import { createWebHost } from "../src/host/web";
import { finalizeEvent, generateSecretKey, getPublicKey } from "nostr-tools/pure";

const ev = (id: string, pubkey: string, content: string, created_at: number) => ({ id, pubkey, content, created_at, kind: 1, tags: [] as string[][], sig: "" });

describe("for you ranking", () => {
  const now = 1_800_000_000;
  it("ranks authors and topics you liked above others", () => {
    const liked = [ev("l1", "alice", "theta edgecloud gpu compute", now - 5000)];
    const cands = [ev("a", "bob", "lunch photos today", now - 600), ev("b", "alice", "new post", now - 600), ev("c", "carol", "edgecloud compute pricing", now - 600)];
    const r = rankForYou({ candidates: cands, liked, likes: new Map(), follows: new Set(), now });
    expect(r[0].post.id).toBe("b");
    expect(r[1].post.id).toBe("c");
    expect(r[0].why).toContain("you liked 1 post");
    expect(r[1].why).toContain("edgecloud");
  });
  it("uses likes from people you follow and fades old posts", () => {
    const cands = [ev("old", "x", "hello there friends", now - 72 * 3600), ev("new", "y", "hello there friends", now - 60)];
    const likes = new Map([["old", new Set(["f1"])]]);
    const r = rankForYou({ candidates: cands, liked: [], likes, follows: new Set(["f1"]), now });
    expect(r[0].post.id).toBe("new");
  });
  it("tokens skip short and stop words; '-' is not a like", () => {
    expect(tokens("the #Theta and it is great")).toEqual(["#theta", "great"]);
    expect(isLike("-")).toBe(false);
    expect(isLike("+")).toBe(true);
  });
});

describe("likes and threads in state", () => {
  const sk = generateSecretKey();
  const me = getPublicKey(sk);
  const other = generateSecretKey();
  const mk = (sec: Uint8Array, kind: number, content: string, tags: string[][] = [], at = 1_800_000_000) => finalizeEvent({ kind, content, tags, created_at: at }, sec);
  it("counts likes, unlikes, and builds a reply tree", () => {
    const state = createState(createWebHost());
    state.identity = { pubkey: me, secretKey: sk, nsec: "", npub: "" } as never;
    state.settings.pubkey = me;
    const root = mk(other, 1, "root post");
    ingestEvent(state, root);
    const r1 = mk(sk, 1, "first reply", [["e", root.id, "", "root"], ["p", root.pubkey]]);
    ingestEvent(state, r1);
    const r2 = mk(other, 1, "reply to reply", [["e", root.id, "", "root"], ["e", r1.id, "", "reply"]]);
    ingestEvent(state, r2);
    const like = mk(sk, 7, "+", [["e", root.id], ["p", root.pubkey]]);
    ingestEvent(state, like);
    expect(state.likes.get(root.id)?.size).toBe(1);
    expect(myLikeOf(state, root.id)).toBe(like.id);
    expect(myLikedPosts(state).map((p) => p.id)).toContain(root.id);
    const t = threadOf(state, root.id);
    expect(t.replies.map((x) => [x.post.content, x.depth])).toEqual([["first reply", 1], ["reply to reply", 2]]);
    expect(threadOf(state, r2.id).ancestors.map((p) => p.id)).toEqual([root.id, r1.id]);
    ingestEvent(state, mk(sk, 5, "", [["e", like.id], ["k", "7"]]));
    expect(state.likes.get(root.id)?.size).toBe(0);
    expect(myLikeOf(state, root.id)).toBeNull();
  });
});
