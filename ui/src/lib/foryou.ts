// For You: a ranked feed computed on this computer only. Nothing about what you like leaves the
// device except your public likes themselves (Nostr reactions, like every Nostr app).
//
// Score for each candidate post (top-level posts by people you follow, people they follow, and
// Wave News):
//   author affinity   3.0 x log(1 + your likes/replies to this author)
//   word affinity     up to 3.0: words and hashtags shared with posts you liked
//   social proof      1.5 x log(1 + likes from people you follow)
//   popularity        0.5 x log(1 + all likes)
//   follow bonus      1.0 if you follow the author, Wave News 1.0
// multiplied by recency: half the score every 18 hours.
import type { NostrEvent } from "../host/types";

export interface ForYouInput<T extends NostrEvent> {
  candidates: readonly T[];
  /** Posts you liked (or replied to), newest first. */
  liked: readonly NostrEvent[];
  likes: ReadonlyMap<string, ReadonlySet<string>>;
  follows: ReadonlySet<string>;
  newsPubkey?: string;
  now?: number;
}

export interface Ranked<T> {
  post: T;
  score: number;
  why: string;
}

const STOP = new Set("this that with from have just what about there they them their your you're will would been were when then than into over also like some more only very much here dont it's i'm the and for are but not you all can was one our out get has his her she him how its who why".split(" "));

export function tokens(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/#?[a-z0-9][a-z0-9_]{3,}/g)) {
    const w = m[0];
    if (!STOP.has(w.replace(/^#/, "")) && !/^https?/.test(w)) out.add(w);
  }
  return [...out];
}

const HALF_LIFE_H = 18;

export function rankForYou<T extends NostrEvent>(input: ForYouInput<T>): Ranked<T>[] {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const authorAff = new Map<string, number>();
  const wordAff = new Map<string, number>();
  for (const p of input.liked.slice(0, 300)) {
    authorAff.set(p.pubkey, (authorAff.get(p.pubkey) ?? 0) + 1);
    for (const w of tokens(p.content)) wordAff.set(w, (wordAff.get(w) ?? 0) + 1);
  }
  const ranked = input.candidates.map((post) => {
    const aff = authorAff.get(post.pubkey) ?? 0;
    const shared = tokens(post.content).filter((w) => (wordAff.get(w) ?? 0) > 0);
    const likers = input.likes.get(post.id) ?? new Set<string>();
    let fromFollows = 0;
    for (const k of likers) if (input.follows.has(k)) fromFollows++;
    const parts: Array<[number, string]> = [
      [3 * Math.log1p(aff), aff ? `you liked ${aff} ${aff === 1 ? "post" : "posts"} by them` : ""],
      [Math.min(3, shared.length), shared.length ? `about ${shared.slice(0, 3).join(", ")}` : ""],
      [1.5 * Math.log1p(fromFollows), fromFollows ? `${fromFollows} ${fromFollows === 1 ? "person" : "people"} you follow liked it` : ""],
      [0.5 * Math.log1p(likers.size), ""],
      [input.follows.has(post.pubkey) ? 1 : 0, "you follow them"],
      [input.newsPubkey && post.pubkey === input.newsPubkey ? 1 : 0, "wave news"],
    ];
    const base = 0.2 + parts.reduce((n, [s]) => n + s, 0);
    const ageH = Math.max(0, now - post.created_at) / 3600;
    const score = base * Math.pow(0.5, ageH / HALF_LIFE_H);
    const top = parts.filter(([s, w]) => s > 0 && w).sort((a, b) => b[0] - a[0])[0];
    return { post, score, why: top ? top[1] : "new from your circle" };
  });
  return ranked.sort((a, b) => b.score - a.score || b.post.created_at - a.post.created_at);
}

/** A like is any reaction except "-" (NIP-25). */
export function isLike(content: string): boolean {
  return content.trim() !== "-";
}
