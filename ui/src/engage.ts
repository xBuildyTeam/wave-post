// Likes, threads, engagement and badge checks (its own minted section; reads shared app pieces through appctx).
import type { NostrEvent } from "./host/types";



import { app } from "./appctx";



import { NOSTR_KINDS } from "./config";
import {
  ingestEvent,
  recompute,
  selfPubkey,
  markRead,
  type State,
  myLikeOf,
  threadOf,
} from "./state";



import type { Filter } from "nostr-tools/filter";




import { badgeRefOf } from "./lib/events";











import type * as Main from "./main";
const A = () => app as unknown as typeof Main;

/* ---------- likes, threads ---------- */

/** Likes and replies for the posts we have, plus my own likes (For You's signals). */
export async function loadEngagement(): Promise<void> {
  const { bumpData, pool, render, scheduleCacheSave, scheduleRepaint, state } = A();
  const ids = [...state.posts.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 600).map((p) => p.id);
  const filters: Filter[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    filters.push({ kinds: [NOSTR_KINDS.reaction], "#e": ids.slice(i, i + 150), limit: 2000 });
    filters.push({ kinds: [NOSTR_KINDS.post], "#e": ids.slice(i, i + 150), limit: 1000 });
  }
  const me = selfPubkey(state);
  if (me) filters.push({ kinds: [NOSTR_KINDS.reaction, NOSTR_KINDS.delete], authors: [me], limit: 500 });
  if (!filters.length) return;
  const events = await pool.fetch(filters, { timeoutMs: 8000, onEvent: (ev) => { if (ingestEvent(state, ev)) scheduleRepaint(); } }).catch(() => []);
  for (const ev of events) ingestEvent(state, ev);
  scheduleCacheSave();
  // Posts I liked that aren't loaded yet, so For You can learn from them.
  const missing = [...state.reactions.values()].filter((r) => r.pubkey === me && !state.posts.has(r.post)).map((r) => r.post).slice(0, 200);
  if (missing.length) {
    const more = await pool.fetch([{ ids: missing }], { timeoutMs: 6000 }).catch(() => []);
    for (const ev of more) ingestEvent(state, ev);
  }
  recompute(state);
  bumpData();
  render();
}

export function rootOf(ev: NostrEvent): string | undefined {
  const root = ev.tags.find((t) => t[0] === "e" && t[3] === "root");
  return root?.[1] ?? (ev.tags.find((t) => t[0] === "e")?.[1] || undefined);
}

export let threadReturn: State["view"] = "foryou";
export async function openThread(id: string): Promise<void> {
  const { bumpData, pool, render, scheduleRepaint, state } = A();
  if (state.view !== "thread") threadReturn = state.view;
  state.view = "thread";
  state.thread = id;
  state.selected = id;
  markRead(state, id);
  render();
  const focus = state.posts.get(id);
  const ids = new Set<string>([id]);
  const root = focus ? rootOf(focus) : undefined;
  if (root) ids.add(root);
  if (focus?.replyTo) ids.add(focus.replyTo);
  const filters: Filter[] = [
    { ids: [...ids] },
    { kinds: [NOSTR_KINDS.post], "#e": [...ids], limit: 500 },
    { kinds: [NOSTR_KINDS.reaction], "#e": [...ids], limit: 1000 },
  ];
  const events = await pool.fetch(filters, { timeoutMs: 7000, onEvent: (ev) => { if (ingestEvent(state, ev)) scheduleRepaint(); } }).catch(() => []);
  for (const ev of events) ingestEvent(state, ev);
  // Walk up any ancestors still missing (a few hops).
  for (let hop = 0; hop < 4; hop++) {
    const t = threadOf(state, id);
    const top = t.ancestors[0] ?? t.focus;
    const up = top?.replyTo;
    if (!up || state.posts.has(up)) break;
    const got = await pool.fetch([{ ids: [up] }], { timeoutMs: 5000 }).catch(() => []);
    for (const ev of got) ingestEvent(state, ev);
    if (!got.length) break;
  }
  // Replies to replies.
  const replyIds = threadOf(state, id).replies.map((r) => r.post.id).slice(0, 150);
  if (replyIds.length) {
    const deeper = await pool.fetch([{ kinds: [NOSTR_KINDS.post, NOSTR_KINDS.reaction], "#e": replyIds, limit: 1000 }], { timeoutMs: 6000 }).catch(() => []);
    for (const ev of deeper) ingestEvent(state, ev);
  }
  recompute(state);
  bumpData();
  render();
}

export async function toggleLike(id: string): Promise<void> {
  const { publish, render, setStatus, signTemplate, state } = A();
  const me = state.identity;
  if (!me) {
    state.modal = "key-new";
    state.modalData = {};
    render();
    return;
  }
  const post = state.posts.get(id);
  if (!post) return;
  const existing = myLikeOf(state, id);
  const ev = await signTemplate(
    existing
      ? { kind: NOSTR_KINDS.delete, created_at: Math.floor(Date.now() / 1000), tags: [["e", existing], ["k", "7"]], content: "" }
      : { kind: NOSTR_KINDS.reaction, created_at: Math.floor(Date.now() / 1000), tags: [["e", post.id], ["p", post.pubkey], ["k", "1"]], content: "+" },
  ) as NostrEvent;
  ingestEvent(state, ev);
  render();
  const ok = await publish(ev);
  if (ok === 0) setStatus(existing ? "unlike didn't reach a relay" : "like didn't reach a relay");
  render();
}

/** Verify every pin announcement and profile badge we have seen (cached forever per ref). */
export async function verifyBadges(): Promise<void> {
  const { badges, render, state } = A();
  const jobs: Promise<void>[] = [];
  for (const [eventId, list] of state.pins) {
    const post = state.posts.get(eventId);
    if (!post) continue;
    for (const pin of list) {
      jobs.push(
        badges.pin(pin.ref, post).then((ok) => {
          if (ok) {
            post.badge = ok;
          }
        }),
      );
    }
  }
  const me = selfPubkey(state);
  if (me) {
    const ref = badgeRefOf(state.profileEvents.get(me));
    if (ref) {
      jobs.push(
        badges.badge(ref, me).then((ok) => {
          const profile = state.profiles.get(me);
          if (ok && profile) profile.waveBadge = ref;
        }),
      );
    }
  }
  if (jobs.length === 0) return;
  await Promise.allSettled(jobs);
  render();
}

/* ---------- publishing ---------- */

/** Signs as the current account. Hosts that keep the keys (the Wave dApp) sign for us; otherwise the
 *  key in memory signs, with proof of work when asked. */
