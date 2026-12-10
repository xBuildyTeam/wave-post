// Wave badges (SPEC 8). Two kinds, both public BrainVault v3 cards on Theta:
//   pin:     card text {"schema":"wave.post.pin/1","event":<full signed kind 1 event>}
//            tags ["wavepost","wavepost:pin","wp:"+event.id.slice(0,40)]
//   profile: card text {"schema":"wave.post.badge/1","proof":<signed kind 30078>}
//            tags ["wavepost","wavepost:badge"]
// Verification is done here on display and cached forever per ref. The standalone app can
// verify but not mint; Wave desktop mints through its own approval flow.

import type { EventTemplate } from "nostr-tools/pure";
import type { CardInfo, NostrEvent } from "../host/types";
import { BADGE_D_TAG, BADGE_SCHEMA_BADGE, BADGE_SCHEMA_PIN, NOSTR_KINDS } from "../config";
import { isVerifiedEvent } from "./events";

export type CheckResult = { ok: true } | { ok: false; reason: string };

export interface PinPayload {
  schema: string;
  event: NostrEvent;
}

export interface BadgePayload {
  schema: string;
  proof: NostrEvent;
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** Card text and tags for a pin card (used by Wave desktop's mint flow and by tests). */
export function pinCardText(post: NostrEvent): string {
  return JSON.stringify({ schema: BADGE_SCHEMA_PIN, event: post });
}

export function pinCardTags(post: NostrEvent): string[] {
  return ["wavepost", "wavepost:pin", `wp:${post.id.slice(0, 40)}`];
}

/** The kind 30078 proof a user signs before a profile badge can be minted. */
export function badgeProofTemplate(address: string): EventTemplate {
  return {
    kind: NOSTR_KINDS.badgeProof,
    created_at: Math.floor(Date.now() / 1000),
    tags: [["d", BADGE_D_TAG]],
    content: address.toLowerCase(),
  };
}

export function badgeCardText(proof: NostrEvent): string {
  return JSON.stringify({ schema: BADGE_SCHEMA_BADGE, proof });
}

export function badgeCardTags(): string[] {
  return ["wavepost", "wavepost:badge"];
}

/**
 * A pin card is valid when it is a genuine v3 card (shaOk), carries the pin schema, the embedded
 * event is a valid signed event, and that event is the post being displayed.
 */
export function verifyPinCard(card: CardInfo, post: NostrEvent): CheckResult {
  if (!card.shaOk) return { ok: false, reason: "card hash does not match" };
  if (!card.tags.includes("wavepost") || !card.tags.includes("wavepost:pin")) {
    return { ok: false, reason: "not a wave post pin card" };
  }
  const payload = parseJson<PinPayload>(card.text);
  if (!payload || payload.schema !== BADGE_SCHEMA_PIN) return { ok: false, reason: "wrong schema" };
  const inner = payload.event;
  if (!isVerifiedEvent(inner)) return { ok: false, reason: "embedded event is not validly signed" };
  if (inner.kind !== NOSTR_KINDS.post) return { ok: false, reason: "embedded event is not a post" };
  if (inner.id !== post.id) return { ok: false, reason: "embedded event is a different post" };
  if (card.tags.includes("wavepost:pin") && !card.tags.includes(`wp:${inner.id.slice(0, 40)}`)) {
    return { ok: false, reason: "card tag does not match the post" };
  }
  return { ok: true };
}

/**
 * A profile badge is valid when the card is genuine, carries the badge schema, the proof is a
 * valid kind 30078 event with the wave.post.badge d tag, the proof wallet is the card creator,
 * and the proof was signed by the profile's own key.
 */
export function verifyBadgeCard(card: CardInfo, profilePubkey: string): CheckResult {
  if (!card.shaOk) return { ok: false, reason: "card hash does not match" };
  if (!card.tags.includes("wavepost") || !card.tags.includes("wavepost:badge")) {
    return { ok: false, reason: "not a wave post badge card" };
  }
  const payload = parseJson<BadgePayload>(card.text);
  if (!payload || payload.schema !== BADGE_SCHEMA_BADGE) return { ok: false, reason: "wrong schema" };
  const proof = payload.proof;
  if (!isVerifiedEvent(proof)) return { ok: false, reason: "proof is not validly signed" };
  if (proof.kind !== NOSTR_KINDS.badgeProof) return { ok: false, reason: "proof is not a 30078 event" };
  if (!proof.tags.some((t) => t[0] === "d" && t[1] === BADGE_D_TAG)) return { ok: false, reason: "proof has no d tag" };
  const wallet = proof.content.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(wallet)) return { ok: false, reason: "proof wallet is not an address" };
  if (wallet !== card.creator.toLowerCase()) return { ok: false, reason: "card creator is not the proof wallet" };
  if (proof.pubkey !== profilePubkey) return { ok: false, reason: "proof was signed by another key" };
  return { ok: true };
}

export type VerifiedBadge =
  | { kind: "pin"; ref: string; creator: string }
  | { kind: "badge"; ref: string; creator: string };

/**
 * Reads cards through the host and verifies them, caching the result forever per ref
 * (cards never change once minted).
 */
export class BadgeVerifier {
  private readonly cache = new Map<string, CardInfo | null>();

  constructor(private readonly readCard: (ref: string) => Promise<CardInfo | null>) {}

  async card(ref: string): Promise<CardInfo | null> {
    if (this.cache.has(ref)) return this.cache.get(ref) ?? null;
    let card: CardInfo | null = null;
    try {
      card = await this.readCard(ref);
    } catch {
      card = null;
    }
    // Only cache real answers, not transport failures.
    if (card) this.cache.set(ref, card);
    return card;
  }

  async pin(ref: string, post: NostrEvent): Promise<VerifiedBadge | null> {
    const card = await this.card(ref);
    if (!card) return null;
    return verifyPinCard(card, post).ok ? { kind: "pin", ref, creator: card.creator } : null;
  }

  async badge(ref: string, profilePubkey: string): Promise<VerifiedBadge | null> {
    const card = await this.card(ref);
    if (!card) return null;
    return verifyBadgeCard(card, profilePubkey).ok ? { kind: "badge", ref, creator: card.creator } : null;
  }
}
