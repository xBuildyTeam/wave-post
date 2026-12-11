// Event helpers: every incoming event is signature-checked before it is shown (SPEC 3).
import { getEventHash, verifyEvent } from "nostr-tools/pure";
import type { NostrEvent } from "../host/types";
import { NOSTR_KINDS } from "../config";

/** Structural check plus a real signature check. Anything else is dropped. */
/** Shape check only, for events this app already verified before saving them locally. */
export function isEventShape(ev: unknown): ev is NostrEvent {
  if (!ev || typeof ev !== "object") return false;
  const e = ev as Partial<NostrEvent>;
  return typeof e.id === "string" && typeof e.pubkey === "string" && typeof e.sig === "string" && typeof e.kind === "number" && typeof e.created_at === "number" && typeof e.content === "string" && Array.isArray(e.tags);
}

export function isVerifiedEvent(ev: unknown): ev is NostrEvent {
  if (!ev || typeof ev !== "object") return false;
  const e = ev as Partial<NostrEvent>;
  if (typeof e.id !== "string" || typeof e.pubkey !== "string" || typeof e.sig !== "string") return false;
  if (typeof e.kind !== "number" || typeof e.created_at !== "number" || typeof e.content !== "string") return false;
  if (!Array.isArray(e.tags)) return false;
  try {
    // nostr-tools caches verified ids, so a tampered body that keeps the old id would
    // otherwise pass. Recompute the id first, then check the signature.
    if (getEventHash(e as NostrEvent) !== e.id) return false;
    return verifyEvent(e as NostrEvent);
  } catch {
    return false;
  }
}

export interface Profile {
  name: string;
  about: string;
  /** "v3:N" when the profile announces a verified Wave badge (SPEC 8). */
  waveBadge: string | null;
}

export function parseProfile(ev: NostrEvent | undefined): Profile | null {
  if (!ev || ev.kind !== NOSTR_KINDS.profile) return null;
  try {
    const data = JSON.parse(ev.content) as Record<string, unknown>;
    const name = typeof data.name === "string" ? data.name : typeof data.display_name === "string" ? data.display_name : "";
    const about = typeof data.about === "string" ? data.about : "";
    const waveBadge = typeof data.wave_badge === "string" && /^v3:\d{1,9}$/.test(data.wave_badge) ? data.wave_badge : null;
    return { name, about, waveBadge };
  } catch {
    return null;
  }
}

/** Newest event per pubkey wins; used for kind 0, 3 and 10000. */
export function latestByPubkey(events: NostrEvent[]): Map<string, NostrEvent> {
  const out = new Map<string, NostrEvent>();
  for (const ev of events) {
    const prev = out.get(ev.pubkey);
    if (!prev || prev.created_at < ev.created_at) out.set(ev.pubkey, ev);
  }
  return out;
}

export function followListOf(ev: NostrEvent | undefined): string[] {
  if (!ev || ev.kind !== NOSTR_KINDS.follows) return [];
  return ev.tags.filter((t) => t[0] === "p" && typeof t[1] === "string").map((t) => t[1]);
}

export function muteListOf(ev: NostrEvent | undefined): string[] {
  if (!ev || ev.kind !== NOSTR_KINDS.mute) return [];
  return ev.tags.filter((t) => t[0] === "p" && typeof t[1] === "string").map((t) => t[1]);
}

/** NIP-10 reply tags: root, reply, and the parent author's p tag. */
export function replyTags(parent: NostrEvent, rootId?: string): string[][] {
  const root = rootId ?? parent.id;
  if (root === parent.id) {
    return [
      ["e", parent.id, "", "root"],
      ["p", parent.pubkey],
    ];
  }
  return [
    ["e", root, "", "root"],
    ["e", parent.id, "", "reply"],
    ["p", parent.pubkey],
  ];
}

/** True when the event is a reply (has a NIP-10 e tag or an e tag at all). */
export function isReply(ev: NostrEvent): boolean {
  return ev.tags.some((t) => t[0] === "e");
}

/** The id this event replies to, if any. */
export function replyTarget(ev: NostrEvent): string | null {
  const tagged = ev.tags.filter((t) => t[0] === "e" && typeof t[1] === "string");
  const reply = tagged.find((t) => t[3] === "reply") ?? tagged[0];
  return reply ? reply[1] : null;
}

/** Wave pin announcements: kind 1985 with ["L","wave.post"], ["l","pinned","wave.post"], ["e",id], ["r","v3:N"]. */
export interface PinAnnouncement {
  eventId: string;
  ref: string;
  by: string;
  at: number;
}

export function pinAnnouncementsOf(ev: NostrEvent): PinAnnouncement | null {
  if (ev.kind !== NOSTR_KINDS.label) return null;
  const hasL = ev.tags.some((t) => t[0] === "L" && t[1] === "wave.post");
  const hasl = ev.tags.some((t) => t[0] === "l" && t[1] === "pinned" && t[2] === "wave.post");
  const e = ev.tags.find((t) => t[0] === "e");
  const r = ev.tags.find((t) => t[0] === "r" && /^v3:\d{1,9}$/.test(t[1] ?? ""));
  if (!hasL || !hasl || !e || !r) return null;
  return { eventId: e[1], ref: r[1], by: ev.pubkey, at: ev.created_at };
}

/** Profile badge ref announced in kind 0 (`"wave_badge":"v3:N"`). */
export function badgeRefOf(profileEvent: NostrEvent | undefined): string | null {
  return parseProfile(profileEvent)?.waveBadge ?? null;
}
