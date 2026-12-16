// App state and the pure parts of the feed pipeline (ingest, web of trust, spam application).
// No DOM here: everything in this file is testable and reusable.
import type { Host, NetworkStatus, NostrEvent } from "./host/types";
import { defaultSettings, type Settings } from "./config";
import { NOSTR_KINDS } from "./config";
import type { Identity } from "./lib/keys";
import {
  followListOf,
  isVerifiedEvent,
  isEventShape,
  muteListOf,
  parseProfile,
  pinAnnouncementsOf,
  replyTarget,
  type PinAnnouncement,
  type Profile,
} from "./lib/events";
import { difficultyOf } from "./lib/pow";
import { filterPosts, type SpamContext } from "./lib/spam";
import { rankForYou, isLike } from "./lib/foryou";
import { WAVE_NEWS_PUBKEY } from "./config";
import { homeFeed, followingFeed, mentionFeed, authorFeed, sortByNewest, buildWebOfTrust } from "./lib/wot";
import type { VerifiedBadge } from "./lib/badge";
import type { FeedItem } from "./lib/rss";

export type View = "global" | "foryou" | "following" | "thread" | "mentions" | "feeds" | "profile" | "network" | "settings" | "wavey" | "about" | "chats";

export interface Post extends NostrEvent {
  pow: number;
  badge?: VerifiedBadge | null;
  isReply?: boolean;
  replyTo?: string | null;
}

export interface FeedState {
  url: string;
  title: string;
  items: FeedItem[];
  fetchedAt: number;
  error?: string;
}

export interface State {
  host: Host;
  settings: Settings;
  identity: Identity | null;
  /** True while the key is locked behind a passphrase. */
  locked: boolean;
  posts: Map<string, Post>;
  profiles: Map<string, Profile>;
  profileEvents: Map<string, NostrEvent>;
  followEvents: Map<string, NostrEvent>;
  muteEvents: Map<string, NostrEvent>;
  follows: Set<string>;
  second: Set<string>;
  muted: Set<string>;
  blocked: Set<string>;
  pins: Map<string, PinAnnouncement[]>;
  replies: Map<string, number>;
  /** Likes per post: post id -> pubkeys that liked it. */
  likes: Map<string, Set<string>>;
  /** Every like seen: reaction id -> what it liked, who, when. */
  reactions: Map<string, { post: string; author: string; pubkey: string; at: number }>;
  /** Thread view: the post it is opened on. */
  thread: string | null;
  /** Drafts left by an agent on this computer (wave-post mcp), waiting for the user. */
  agentDrafts: Array<{ id: string; text: string; reply_to: string | null; at: number }>;
  /** "why am I seeing this" for For You posts. */
  why: Map<string, string>;
  relayStatus: Map<string, boolean>;
  waveyChat: Array<{ role: "user" | "assistant"; content: string; from?: string }>;
  /** Wavey's minted knowledge cards, read from Theta (null until loaded). */
  waveyCards: Array<{ title: string; text: string; from: string }> | null;
  waveyCardsNote: string;
  waveyBusy: boolean;
  waveyTopic: string | null;
  feeds: Map<string, FeedState>;
  read: Set<string>;
  hidden: Map<string, string[]>;
  view: View;
  /** Narrow windows show one column; the bottom bar switches it between the feed, the menu and the network panel. */
  pane: "main" | "menu" | "network";
  profilePubkey: string | null;
  selected: string | null;
  search: string;
  network: NetworkStatus;
  loading: boolean;
  status: string;
  /** Modal id currently open, or null. */
  modal: string | null;
  modalData: Record<string, unknown>;
}

export function createState(host: Host, settings: Settings = defaultSettings()): State {
  return {
    host,
    settings,
    identity: null,
    locked: false,
    posts: new Map(),
    profiles: new Map(),
    profileEvents: new Map(),
    followEvents: new Map(),
    muteEvents: new Map(),
    follows: new Set(),
    second: new Set(),
    muted: new Set(settings.muted),
    blocked: new Set(),
    pins: new Map(),
    replies: new Map(),
    likes: new Map(),
    reactions: new Map(),
    thread: null,
    why: new Map(),
    agentDrafts: [],
    relayStatus: new Map(settings.relays.map((r) => [r, false] as [string, boolean])),
    waveyChat: [],
    waveyCards: null,
    waveyCardsNote: "",
    waveyBusy: false,
    waveyTopic: null,
    feeds: new Map(settings.feeds.map((f) => [f.url, { url: f.url, title: f.title, items: [], fetchedAt: 0 }])),
    read: new Set(),
    hidden: new Map(),
    view: "foryou",
    pane: "main",
    profilePubkey: null,
    selected: null,
    search: "",
    network: { mode: settings.mode, privateReady: false, detail: "" },
    loading: false,
    status: "",
    modal: null,
    modalData: {},
  };
}

export function selfPubkey(state: State): string | null {
  return state.identity?.pubkey ?? state.settings.pubkey;
}

/** Add one event. Returns true when it was new and accepted (signature checked first). */
export function ingestEvent(state: State, raw: unknown, alreadyVerified = false): boolean {
  if (!(alreadyVerified ? isEventShape(raw) : isVerifiedEvent(raw))) return false;
  const ev = raw as NostrEvent;
  const me = selfPubkey(state);

  switch (ev.kind) {
    case NOSTR_KINDS.post: {
      if (state.posts.has(ev.id)) return false;
      const target = replyTarget(ev);
      const post: Post = { ...ev, pow: difficultyOf(ev), isReply: target !== null, replyTo: target };
      state.posts.set(ev.id, post);
      if (target) state.replies.set(target, (state.replies.get(target) ?? 0) + 1);
      return true;
    }
    case NOSTR_KINDS.profile: {
      const prev = state.profileEvents.get(ev.pubkey);
      if (prev && prev.created_at >= ev.created_at) return false;
      state.profileEvents.set(ev.pubkey, ev);
      const profile = parseProfile(ev);
      if (profile) state.profiles.set(ev.pubkey, profile);
      return true;
    }
    case NOSTR_KINDS.follows: {
      const prev = state.followEvents.get(ev.pubkey);
      if (prev && prev.created_at >= ev.created_at) return false;
      state.followEvents.set(ev.pubkey, ev);
      if (ev.pubkey === me) state.follows = new Set(followListOf(ev));
      return true;
    }
    case NOSTR_KINDS.mute: {
      const prev = state.muteEvents.get(ev.pubkey);
      if (prev && prev.created_at >= ev.created_at) return false;
      state.muteEvents.set(ev.pubkey, ev);
      if (ev.pubkey === me) state.muted = new Set([...state.settings.muted, ...muteListOf(ev)]);
      return true;
    }
    case NOSTR_KINDS.reaction: {
      if (state.reactions.has(ev.id) || !isLike(ev.content)) return false;
      const es = ev.tags.filter((t) => t[0] === "e" && typeof t[1] === "string");
      const target = es[es.length - 1]?.[1];
      if (!target) return false;
      const ps = ev.tags.filter((t) => t[0] === "p" && typeof t[1] === "string");
      state.reactions.set(ev.id, { post: target, author: ps[ps.length - 1]?.[1] ?? "", pubkey: ev.pubkey, at: ev.created_at });
      const set = state.likes.get(target) ?? new Set<string>();
      set.add(ev.pubkey);
      state.likes.set(target, set);
      return true;
    }
    case NOSTR_KINDS.delete: {
      // Unlike: a delete request from the same person for their own reaction.
      let changed = false;
      for (const t of ev.tags) {
        if (t[0] !== "e") continue;
        const r = state.reactions.get(t[1]);
        if (!r || r.pubkey !== ev.pubkey) continue;
        state.reactions.delete(t[1]);
        const still = [...state.reactions.values()].some((x) => x.post === r.post && x.pubkey === r.pubkey);
        if (!still) state.likes.get(r.post)?.delete(r.pubkey);
        changed = true;
      }
      return changed;
    }
    case NOSTR_KINDS.label: {
      const pin = pinAnnouncementsOf(ev);
      if (!pin) return false;
      const list = state.pins.get(pin.eventId) ?? [];
      if (!list.some((p) => p.ref === pin.ref && p.by === pin.by)) list.push(pin);
      state.pins.set(pin.eventId, list);
      return true;
    }
    default:
      return false;
  }
}

/** Recompute the derived sets after new follows / mute / block lists arrived. */
export function recompute(state: State): void {
  const me = selfPubkey(state);
  const second: string[] = [];
  for (const followee of state.follows) {
    const list = state.followEvents.get(followee);
    if (list) second.push(...followListOf(list));
  }
  state.second = buildWebOfTrust(state.follows, second);

  const blocked = new Set<string>();
  for (const key of state.settings.blocklists) {
    const ev = state.muteEvents.get(key);
    if (ev) for (const p of muteListOf(ev)) blocked.add(p);
  }
  state.blocked = blocked;

  const mine = me ? state.muteEvents.get(me) : undefined;
  state.muted = new Set([...state.settings.muted, ...(mine ? muteListOf(mine) : [])]);
}

export function spamContext(state: State, everyone: boolean, corpus: readonly Post[]): Omit<SpamContext, "corpus"> & { corpus: readonly Post[] } {
  const me = selfPubkey(state);
  return {
    trusted: state.second,
    muted: state.muted,
    blocked: state.blocked,
    minDifficulty: state.settings.minDifficulty,
    everyone,
    corpus,
    selfPubkey: me,
  };
}

/** Posts for the current view, newest first, before spam filtering. */
export function viewPosts(state: State): Post[] {
  const me = selfPubkey(state);
  const ctx = {
    follows: state.follows,
    followsOfFollows: state.second,
    muted: state.muted,
    blocked: state.blocked,
    selfPubkey: me,
  };
  const all = [...state.posts.values()];
  switch (state.view) {
    case "foryou": {
      const liked = myLikedPosts(state);
      // Until you've liked something, start from your circle plus posts other people liked.
      const circle = homeFeed(all, ctx);
      // (strangers' posts still have to pass the spam rules, like in Global).
      const pool = liked.length ? circle : [...new Set([...circle, ...all.filter((p) => !state.muted.has(p.pubkey) && !state.blocked.has(p.pubkey))])];
      const ranked = rankForYou({
        candidates: pool.filter((p) => !p.isReply && p.pubkey !== me),
        liked,
        likes: state.likes,
        follows: state.follows,
        newsPubkey: WAVE_NEWS_PUBKEY || undefined,
      });
      state.why = new Map(ranked.map((r) => [r.post.id, r.why] as [string, string]));
      return ranked.map((r) => r.post);
    }
    case "following":
      return sortByNewest(followingFeed(all, ctx));
    case "mentions":
      return sortByNewest(mentionFeed(all, me));
    case "global": {
      const waveOnly = state.settings.globalScope === "wave";
      return sortByNewest(
        all.filter(
          (p) =>
            !state.muted.has(p.pubkey) &&
            !state.blocked.has(p.pubkey) &&
            (!waveOnly || isWavePost(p) || (!!WAVE_NEWS_PUBKEY && p.pubkey === WAVE_NEWS_PUBKEY)),
        ),
      );
    }
    case "profile":
      return sortByNewest(authorFeed(all, state.profilePubkey ?? me ?? ""));
    default:
      return [];
  }
}

/** Apply the search box, then the spam rules, and record the reasons. */
export function visiblePosts(state: State): Post[] {
  let posts = viewPosts(state);
  const q = state.search.trim().toLowerCase();
  if (q) {
    posts = posts.filter(
      (p) =>
        p.content.toLowerCase().includes(q) ||
        (state.profiles.get(p.pubkey)?.name ?? "").toLowerCase().includes(q),
    );
  }
  const everyone = state.view === "global" || (state.view === "foryou" && myLikedPosts(state).length === 0);
  const { visible, hidden } = filterPosts(posts, spamContext(state, everyone, posts));
  state.hidden = new Map(hidden.map((h) => [h.post.id, h.reasons] as [string, string[]]));
  return visible;
}

export function authorName(state: State, pubkey: string): string {
  const profile = state.profiles.get(pubkey);
  if (profile?.name) return profile.name;
  // Your own accounts keep their name even before a profile reaches the relays (in Wave it's the account name).
  const own = state.settings.accounts.find((a) => a.pubkey === pubkey);
  if (own?.name) return own.name;
  return `${pubkey.slice(0, 6)}…${pubkey.slice(-4)}`;
}

export function isFollowing(state: State, pubkey: string): boolean {
  return state.follows.has(pubkey);
}

export function addFeed(state: State, url: string, title: string): void {
  if (state.settings.feeds.some((f) => f.url === url)) return;
  state.settings.feeds.push({ id: `feed-${Date.now()}`, url, title });
  state.feeds.set(url, { url, title, items: [], fetchedAt: 0 });
}

export function removeFeed(state: State, url: string): void {
  state.settings.feeds = state.settings.feeds.filter((f) => f.url !== url);
  state.feeds.delete(url);
}

/** Merge a fetched feed into the store, keeping the previous items when the fetch failed. */
export function setFeed(state: State, url: string, update: Partial<FeedState>): void {
  const prev = state.feeds.get(url) ?? { url, title: url, items: [], fetchedAt: 0 };
  state.feeds.set(url, { ...prev, ...update });
  const cfg = state.settings.feeds.find((f) => f.url === url);
  if (cfg && update.title) cfg.title = update.title;
}

export function markRead(state: State, id: string): void {
  state.read.add(id);
  void state.host.store.set("read", [...state.read].slice(-2000));
}

/** My like (reaction id) on a post, if any. */
export function myLikeOf(state: State, postId: string): string | null {
  const me = selfPubkey(state);
  if (!me) return null;
  for (const [id, r] of state.reactions) if (r.post === postId && r.pubkey === me) return id;
  return null;
}

/** Posts I liked or replied to since the last "reset my feed", newest first: For You's signals. */
export function myLikedPosts(state: State): Post[] {
  const me = selfPubkey(state);
  if (!me) return [];
  const since = state.settings.forYouSince ?? 0;
  const out: Array<{ p: Post; at: number }> = [];
  for (const r of state.reactions.values()) {
    if (r.pubkey !== me || r.at < since) continue;
    const p = state.posts.get(r.post);
    if (p) out.push({ p, at: r.at });
  }
  for (const p of state.posts.values()) {
    if (p.pubkey !== me || !p.replyTo || p.created_at < since) continue;
    const parent = state.posts.get(p.replyTo);
    if (parent) out.push({ p: parent, at: p.created_at });
  }
  return out.sort((a, b) => b.at - a.at).map((x) => x.p);
}

/** The thread around a post: its ancestors (oldest first) and replies as a tree. */
export function threadOf(state: State, id: string): { ancestors: Post[]; focus: Post | null; replies: Array<{ post: Post; depth: number }> } {
  const focus = state.posts.get(id) ?? null;
  const ancestors: Post[] = [];
  let cur = focus?.replyTo ?? null;
  const seen = new Set<string>();
  while (cur && !seen.has(cur) && ancestors.length < 30) {
    seen.add(cur);
    const p = state.posts.get(cur);
    if (!p) break;
    ancestors.unshift(p);
    cur = p.replyTo ?? null;
  }
  const children = new Map<string, Post[]>();
  for (const p of state.posts.values()) {
    if (!p.replyTo || state.muted.has(p.pubkey) || state.blocked.has(p.pubkey)) continue;
    const list = children.get(p.replyTo) ?? [];
    list.push(p);
    children.set(p.replyTo, list);
  }
  const replies: Array<{ post: Post; depth: number }> = [];
  const walk = (pid: string, depth: number) => {
    const kids = (children.get(pid) ?? []).sort((a, b) => a.created_at - b.created_at);
    for (const k of kids) {
      if (replies.length >= 300) return;
      replies.push({ post: k, depth });
      walk(k.id, depth + 1);
    }
  };
  if (focus) walk(focus.id, 1);
  return { ancestors, focus, replies };
}

/** Posts made with Wave | Post carry ["client","wave-post"]. */
export function isWavePost(ev: NostrEvent): boolean {
  return ev.tags.some((t) => t[0] === "client" && t[1] === "wave-post");
}

/** Relays an account publishes to, or undefined for all of them. */
export function postRelays(state: State, pubkey: string, waveRelay: string): string[] | undefined {
  const pref = state.settings.postTo?.[pubkey];
  if (!pref || pref.mode === "all") return undefined;
  if (pref.mode === "wave") return [waveRelay];
  return pref.relays?.length ? pref.relays : undefined;
}

/** What gets saved on this computer so the next start shows posts instantly. */
export function cacheSnapshot(state: State): NostrEvent[] {
  const strip = (e: NostrEvent): NostrEvent => ({ id: e.id, pubkey: e.pubkey, created_at: e.created_at, kind: e.kind, tags: e.tags, content: e.content, sig: e.sig });
  const posts = [...state.posts.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 500);
  const keep = new Set(posts.map((p) => p.pubkey));
  const me = selfPubkey(state);
  if (me) keep.add(me);
  for (const k of state.follows) keep.add(k);
  const out: NostrEvent[] = posts.map(strip);
  for (const [k, e] of state.profileEvents) if (keep.has(k)) out.push(strip(e));
  for (const [k, e] of state.followEvents) if (k === me || state.follows.has(k)) out.push(strip(e));
  for (const [k, e] of state.muteEvents) if (k === me || state.settings.blocklists.includes(k)) out.push(strip(e));
  return out;
}
