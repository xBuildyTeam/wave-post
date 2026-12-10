// Feed selection: home is a web of trust (people you follow plus people they follow),
// following is only people you follow, everyone is the opt-in firehose (SPEC 5).
import type { NostrEvent } from "../host/types";
import { STARTER_PUBKEYS, WAVE_NEWS_PUBKEY } from "../config";

export interface FeedContext {
  follows: ReadonlySet<string>;
  followsOfFollows: ReadonlySet<string>;
  muted: ReadonlySet<string>;
  blocked: ReadonlySet<string>;
  selfPubkey: string | null;
}

export function buildWebOfTrust(follows: Iterable<string>, secondDegree: Iterable<string>): Set<string> {
  const wot = new Set<string>();
  for (const k of follows) wot.add(k);
  for (const k of secondDegree) wot.add(k);
  return wot;
}

/** Second degree: the follow lists of the people you follow, flattened. */
export function secondDegree(followLists: Iterable<string[]>): Set<string> {
  const out = new Set<string>();
  for (const list of followLists) for (const k of list) out.add(k);
  return out;
}

export function homeFeed<T extends NostrEvent>(posts: readonly T[], ctx: FeedContext): T[] {
  const wot = buildWebOfTrust(ctx.follows, ctx.followsOfFollows);
  return posts.filter(
    (p) =>
      (ctx.selfPubkey === p.pubkey || wot.has(p.pubkey) || (!!WAVE_NEWS_PUBKEY && p.pubkey === WAVE_NEWS_PUBKEY)) &&
      !ctx.muted.has(p.pubkey) &&
      !ctx.blocked.has(p.pubkey),
  );
}

export function followingFeed<T extends NostrEvent>(posts: readonly T[], ctx: FeedContext): T[] {
  return posts.filter(
    (p) => (ctx.selfPubkey === p.pubkey || ctx.follows.has(p.pubkey)) && !ctx.muted.has(p.pubkey) && !ctx.blocked.has(p.pubkey),
  );
}

export function mentionFeed<T extends NostrEvent>(posts: readonly T[], selfPubkey: string | null): T[] {
  if (!selfPubkey) return [];
  return posts.filter((p) => p.tags.some((t) => t[0] === "p" && t[1] === selfPubkey));
}

export function authorFeed<T extends NostrEvent>(posts: readonly T[], pubkey: string): T[] {
  return posts.filter((p) => p.pubkey === pubkey);
}

/**
 * Suggested accounts for a brand new key: the Wave Post starter list plus anyone the loaded
 * posts mention a lot. Never includes you or people you already follow.
 */
export function suggestedAuthors(
  posts: readonly NostrEvent[],
  follows: ReadonlySet<string>,
  selfPubkey: string | null,
  limit = 8,
): string[] {
  const counts = new Map<string, number>();
  for (const p of posts) {
    if (p.pubkey === selfPubkey || follows.has(p.pubkey)) continue;
    counts.set(p.pubkey, (counts.get(p.pubkey) ?? 0) + 1);
  }
  const out: string[] = [];
  for (const k of STARTER_PUBKEYS) {
    if (k !== selfPubkey && !follows.has(k) && !out.includes(k)) out.push(k);
  }
  for (const [k] of [...counts.entries()].sort((a, b) => b[1] - a[1])) {
    if (out.length >= limit) break;
    if (!out.includes(k)) out.push(k);
  }
  return out.slice(0, limit);
}

export function sortByNewest<T extends NostrEvent>(posts: readonly T[]): T[] {
  return [...posts].sort((a, b) => b.created_at - a.created_at);
}
