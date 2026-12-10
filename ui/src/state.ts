// App state and the pure parts of the feed pipeline (ingest, web of trust, spam application).
// No DOM here: everything in this file is testable and reusable.
import type { Host, NetworkStatus, NostrEvent } from "./host/types";
import { defaultSettings, type Settings } from "./config";
import { NOSTR_KINDS } from "./config";
import type { Identity } from "./lib/keys";
import {
  followListOf,
  isVerifiedEvent,
  muteListOf,
  parseProfile,
  pinAnnouncementsOf,
  replyTarget,
  type PinAnnouncement,
  type Profile,
} from "./lib/events";
import { difficultyOf } from "./lib/pow";
import { filterPosts, type SpamContext } from "./lib/spam";
import { homeFeed, followingFeed, mentionFeed, authorFeed, sortByNewest, buildWebOfTrust } from "./lib/wot";
import type { VerifiedBadge } from "./lib/badge";
import type { FeedItem } from "./lib/rss";

export type View = "home" | "following" | "mentions" | "everyone" | "feeds" | "profile" | "network" | "settings" | "wavey";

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
    relayStatus: new Map(settings.relays.map((r) => [r, false] as [string, boolean])),
    waveyChat: [],
    waveyCards: null,
    waveyCardsNote: "",
    waveyBusy: false,
    waveyTopic: null,
    feeds: new Map(settings.feeds.map((f) => [f.url, { url: f.url, title: f.title, items: [], fetchedAt: 0 }])),
    read: new Set(),
    hidden: new Map(),
    view: "home",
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
export function ingestEvent(state: State, raw: unknown): boolean {
  if (!isVerifiedEvent(raw)) return false;
  const ev = raw;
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
    case "home":
      return sortByNewest(homeFeed(all, ctx));
    case "following":
      return sortByNewest(followingFeed(all, ctx));
    case "mentions":
      return sortByNewest(mentionFeed(all, me));
    case "everyone":
      return sortByNewest(all.filter((p) => !state.muted.has(p.pubkey) && !state.blocked.has(p.pubkey)));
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
  const everyone = state.view === "everyone";
  const { visible, hidden } = filterPosts(posts, spamContext(state, everyone, posts));
  state.hidden = new Map(hidden.map((h) => [h.post.id, h.reasons] as [string, string[]]));
  return visible;
}

export function authorName(state: State, pubkey: string): string {
  const profile = state.profiles.get(pubkey);
  if (profile?.name) return profile.name;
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
