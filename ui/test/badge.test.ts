import { describe, expect, it } from "vitest";
import { finalizeEvent } from "nostr-tools/pure";
import {
  badgeCardTags,
  badgeCardText,
  badgeProofTemplate,
  pinCardTags,
  pinCardText,
  verifyBadgeCard,
  verifyPinCard,
  BadgeVerifier,
} from "../src/lib/badge";
import type { CardInfo, NostrEvent } from "../src/host/types";
import { keys, sign } from "./helpers";

const WALLET = "0x" + "ab".repeat(20);

function card(text: string, tags: string[], creator = WALLET, shaOk = true): CardInfo {
  return { ref: "v3:1", creator, text, tags, shaOk };
}

function pinCard(post: NostrEvent, over: Partial<CardInfo> = {}): CardInfo {
  return { ...card(pinCardText(post), pinCardTags(post)), ...over };
}

describe("pin cards", () => {
  const { secret } = keys();
  const post = sign(secret, { content: "pin me", created_at: 1_700_000_000 });

  it("accepts a valid pin card", () => {
    expect(verifyPinCard(pinCard(post), post)).toEqual({ ok: true });
  });

  it("rejects a card whose hash does not match", () => {
    expect(verifyPinCard(pinCard(post, { shaOk: false }), post)).toEqual({ ok: false, reason: "card hash does not match" });
  });

  it("rejects the wrong schema", () => {
    const bad = card(JSON.stringify({ schema: "wave.post.badge/1", event: post }), pinCardTags(post));
    expect(verifyPinCard(bad, post)).toEqual({ ok: false, reason: "wrong schema" });
  });

  it("rejects a tampered embedded event", () => {
    const tampered = { ...post, content: "changed after signing" };
    const bad = card(JSON.stringify({ schema: "wave.post.pin/1", event: tampered }), pinCardTags(tampered));
    expect(verifyPinCard(bad, post).ok).toBe(false);
  });

  it("rejects a pin of a different post", () => {
    const other = sign(secret, { content: "other", created_at: 1_700_000_001 });
    expect(verifyPinCard(pinCard(other), post).ok).toBe(false);
  });

  it("rejects a card with the wrong tag", () => {
    const bad = card(pinCardText(post), ["wavepost", "wavepost:pin", "wp:deadbeef"]);
    expect(verifyPinCard(bad, post).ok).toBe(false);
  });
});

describe("profile badges", () => {
  const { secret, pubkey } = keys();

  function proof(over: Partial<NostrEvent> = {}): NostrEvent {
    const signed = finalizeEvent(badgeProofTemplate(WALLET), secret) as NostrEvent;
    return { ...signed, ...over };
  }

  it("accepts a valid badge card", () => {
    const p = proof();
    const c = card(badgeCardText(p), badgeCardTags());
    expect(verifyBadgeCard(c, pubkey)).toEqual({ ok: true });
  });

  it("rejects a card minted by a different wallet", () => {
    const p = proof();
    const c = card(badgeCardText(p), badgeCardTags(), "0x" + "cd".repeat(20));
    expect(verifyBadgeCard(c, pubkey)).toEqual({ ok: false, reason: "card creator is not the proof wallet" });
  });

  it("rejects a proof signed by another key", () => {
    const p = proof();
    const c = card(badgeCardText(p), badgeCardTags());
    expect(verifyBadgeCard(c, "f".repeat(64)).ok).toBe(false);
  });

  it("rejects a tampered proof and a bad schema", () => {
    const p = proof();
    const tampered = { ...p, content: "0x" + "ee".repeat(20) };
    expect(verifyBadgeCard(card(badgeCardText(tampered), badgeCardTags()), pubkey).ok).toBe(false);
    const badSchema = card(JSON.stringify({ schema: "wave.post.pin/1", proof: p }), badgeCardTags());
    expect(verifyBadgeCard(badSchema, pubkey)).toEqual({ ok: false, reason: "wrong schema" });
  });

  it("rejects a proof without the d tag", () => {
    const p = finalizeEvent(
      { kind: 30078, created_at: 1_700_000_000, tags: [["d", "something.else"]], content: WALLET },
      secret,
    ) as NostrEvent;
    const c = card(badgeCardText(p as NostrEvent), badgeCardTags());
    expect(verifyBadgeCard(c, pubkey)).toEqual({ ok: false, reason: "proof has no d tag" });
  });

  it("rejects shaOk false", () => {
    const p = proof();
    expect(verifyBadgeCard(card(badgeCardText(p), badgeCardTags(), WALLET, false), pubkey)).toEqual({
      ok: false,
      reason: "card hash does not match",
    });
  });

  it("caches card reads forever per ref", async () => {
    let reads = 0;
    const verifier = new BadgeVerifier(async () => {
      reads++;
      return card(pinCardText(sign(secret, { content: "x", created_at: 1 })), pinCardTags(sign(secret, { content: "x", created_at: 1 })), WALLET, true);
    });
    await verifier.card("v3:1");
    await verifier.card("v3:1");
    expect(reads).toBe(1);
  });
});
