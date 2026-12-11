// Local spam filtering (SPEC 6). Nothing is deleted from the network; a hidden post is only
// hidden here, and every reason is available to "why hidden?".

import { countLinks, isOnlyLinks, normalizeText } from "./text";
import { difficultyOf } from "./pow";

export interface SpamInput {
  id: string;
  pubkey: string;
  created_at: number;
  content: string;
  tags: string[][];
}

export interface SpamContext {
  /** Web of trust: people you follow plus people they follow (SPEC 5, home). */
  trusted: ReadonlySet<string>;
  /** Your own mute list (kind 10000) plus local mutes. */
  muted: ReadonlySet<string>;
  /** Keys from shared block lists you follow. */
  blocked: ReadonlySet<string>;
  minDifficulty: number;
  /** True on the "everyone" tab: strangers need proof of work there. */
  everyone: boolean;
  /** Other loaded posts, for the duplicate-text and posting-rate heuristics. */
  corpus: readonly SpamInput[];
  index?: SpamIndex;
  selfPubkey?: string | null;
}

export interface SpamVerdict {
  hidden: boolean;
  reasons: string[];
}

const DUP_WINDOW_S = 10 * 60;
const DUP_AUTHORS = 3;
const MAX_LINKS = 2;
const RATE_WINDOW_S = 60;
const RATE_MAX = 10;

function isReply(post: SpamInput): boolean {
  return post.tags.some((t) => t[0] === "e");
}

/** Evaluate one post against every rule. Reasons are shown in the UI. */
export function checkSpam(post: SpamInput, ctx: SpamContext): SpamVerdict {
  if (ctx.selfPubkey && post.pubkey === ctx.selfPubkey) return { hidden: false, reasons: [] };

  const reasons: string[] = [];

  if (ctx.muted.has(post.pubkey)) reasons.push("you muted this author");
  if (ctx.blocked.has(post.pubkey)) reasons.push("author is on a block list you follow");

  const trusted = ctx.trusted.has(post.pubkey);
  if (!trusted && (ctx.everyone || isReply(post))) {
    const pow = difficultyOf(post);
    if (pow < ctx.minDifficulty) {
      reasons.push(`low proof of work (${pow} of ${ctx.minDifficulty})`);
    }
  }

  const idx = ctx.index;
  const text = idx?.text.get(post.id) ?? normalizeText(post.content);
  if (text.length > 0) {
    const authors = new Set<string>([post.pubkey]);
    for (const other of idx ? (idx.byText.get(text) ?? []) : ctx.corpus) {
      if (other.id === post.id) continue;
      if (Math.abs(other.created_at - post.created_at) > DUP_WINDOW_S) continue;
      if (!idx && normalizeText(other.content) !== text) continue;
      authors.add(other.pubkey);
    }
    if (authors.size >= DUP_AUTHORS) {
      reasons.push(`same text from ${authors.size} authors in 10 minutes`);
    }
  }

  const links = countLinks(post.content);
  if (links > MAX_LINKS) reasons.push(`more than ${MAX_LINKS} links (${links})`);
  if (isOnlyLinks(post.content)) reasons.push("post is only links");

  let recent = 0;
  for (const other of idx ? (idx.byAuthor.get(post.pubkey) ?? []) : ctx.corpus) {
    if (other.pubkey !== post.pubkey) continue;
    if (other.created_at > post.created_at || other.created_at < post.created_at - RATE_WINDOW_S) continue;
    recent++;
  }
  if (recent > RATE_MAX) reasons.push(`author posted ${recent} times in a minute`);

  return { hidden: reasons.length > 0, reasons };
}

/** Apply the filter to a list, keeping verdicts for "why hidden?". */
export type SpamIndex = { text: Map<string, string>; byText: Map<string, SpamInput[]>; byAuthor: Map<string, SpamInput[]> };

export function filterPosts<T extends SpamInput>(
  posts: readonly T[],
  ctx: Omit<SpamContext, "corpus">,
): { visible: T[]; hidden: Array<{ post: T; reasons: string[] }> } {
  const visible: T[] = [];
  const hidden: Array<{ post: T; reasons: string[] }> = [];
  const corpus = posts;
  // Index once so each post compares only with same-text and same-author posts (not all of them).
  const index: SpamIndex = { text: new Map(), byText: new Map(), byAuthor: new Map() };
  for (const p of posts) {
    const t = normalizeText(p.content);
    index.text.set(p.id, t);
    if (t) (index.byText.get(t) ?? index.byText.set(t, []).get(t)!).push(p);
    (index.byAuthor.get(p.pubkey) ?? index.byAuthor.set(p.pubkey, []).get(p.pubkey)!).push(p);
  }
  for (const post of posts) {
    const verdict = checkSpam(post, { ...ctx, corpus, index });
    if (verdict.hidden) hidden.push({ post, reasons: verdict.reasons });
    else visible.push(post);
  }
  return { visible, hidden };
}
