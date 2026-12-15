// Wave Post entry point. Wires the Host to the state machine and the screens.
// All OS access goes through the Host interface (SPEC 2); this file never touches
// localStorage, the network or the chain directly.
import "./styles.css";
import type { Host, NostrEvent } from "./host/types";
import { createWebHost } from "./host/web";
import { createWdpHost } from "./dapp/host";
import { handleAction } from "./actions";
import { app } from "./appctx";
import { loadEngagement, openThread, toggleLike, verifyBadges, threadReturn, rootOf } from "./engage";
export { openThread, toggleLike, threadReturn, askWavey, scrollWavey, ensureWaveyCards };
import { onKeyDown, askWavey, scrollWavey, ensureWaveyCards } from "./keyboard";
import { openChat, initChats, loadChats, chatFilters, handleDrop, publishChatKey, afterLoad, startChatPoll, chatOwner, needsReload, unreadTotal, chatsReady, DROP_KIND, CHATS_AVAILABLE, localSigner } from "./chats";
import { waveChatSigner } from "./dapp/chat-signer";
import { renderChats } from "./ui/chats";
import { createTauriHost, isTauri } from "./host/tauri";
import { defaultSettings, type Settings, FEED_LIMIT, FEED_WINDOW_SECONDS, NOSTR_KINDS, RSS_REFRESH_MS, WAVE_RELAY, WAVE_NEWS_PUBKEY } from "./config";
import {
  createState,
  ingestEvent,
  recompute,
  visiblePosts,
  selfPubkey,
  setFeed,
  authorName,
  type State,
  postRelays,
  cacheSnapshot,
  } from "./state";
import { RelayPool } from "./lib/relays";
import { followListOf, muteListOf } from "./lib/events";
import type { Identity } from "./lib/keys";
import type { Filter } from "nostr-tools/filter";
import { relayKey } from "./lib/relayLabel";
import { BadgeVerifier } from "./lib/badge";
import { identityFromSecretKey, importSecretKey, npubOf } from "./lib/keys";
import { stamp } from "./lib/pow";
import { replyTags } from "./lib/events";
import { countGraphemes, limitGraphemes, escapeHtml } from "./lib/text";
import { parseFeed } from "./lib/rss";
import { applyTheme } from "./lib/theme";
import { renderRail, renderHead, renderPost, renderRssList, renderRight, renderFooter, emptyText, composerHtml } from "./ui/render";
import { renderSettings, renderNetwork } from "./ui/views";
import { renderModal } from "./ui/modals";
import { renderThread, renderAbout } from "./ui/render";

import { renderWavey } from "./ui/wavey";
import { finalizeEvent } from "nostr-tools/pure";
import { decode } from "nostr-tools/nip19";

const APP_KEY = "settings";
export const SECRET_NSEC = "nsec";
export const SECRET_NCRYPTSEC = "ncryptsec";

/** The minted dApp build (vite --mode dapp): Omarchy-only parts (status file, agent drafts, RSS, local keys) drop out. */
const DAPP = import.meta.env.MODE === "dapp";
export let state: State;
export let pool: RelayPool;
export let badges: BadgeVerifier;
let composer = "";
let busy = false;
let root: HTMLElement;

/** Wave desktop's preload exposes window.wavePost (SPEC sec 2); Tauri and the dev web host otherwise. */
function mountHost(): Host {
  if (import.meta.env.MODE === "dapp") return createWdpHost();
  const desktop = (window as unknown as { wavePost?: Host }).wavePost;
  if (desktop && desktop.kind === "wave-desktop") return desktop;
  return isTauri() ? createTauriHost() : createWebHost();
}

export function saveSettings(): void {
  void state.host.store.set(APP_KEY, state.settings);
}

async function loadSettings(host: Host): Promise<Settings> {
  const stored = await host.store.get<Partial<Settings>>(APP_KEY).catch(() => null);
  const base = defaultSettings();
  if (!stored) return base;
  const merged: Settings = { ...base, ...stored };
  merged.relays = Array.isArray(stored.relays) && stored.relays.length > 0 ? stored.relays : base.relays;
  merged.feeds = Array.isArray(stored.feeds) ? stored.feeds : [];
  merged.muted = Array.isArray(stored.muted) ? stored.muted : [];
  merged.blocklists = Array.isArray(stored.blocklists) ? stored.blocklists : base.blocklists;
  merged.profile = { ...base.profile, ...(stored.profile ?? {}) };
  merged.accounts = Array.isArray(stored.accounts) ? stored.accounts.filter((a) => a && typeof a.pubkey === "string") : [];
  // Add the Wave relay once for people who installed before it existed. Removing it later sticks.
  if (!stored.waveRelayAdded) {
    if (!merged.relays.includes(WAVE_RELAY)) merged.relays = [WAVE_RELAY, ...merged.relays];
    merged.waveRelayAdded = true;
  }
  return merged;
}

/* ---------- rendering ---------- */

let pointerHeld = false;

/* Long feeds draw 40 posts at a time; more are added as you scroll. Each view remembers its
   scroll spot and how far you'd scrolled, so switching back is instant. */
const PAGE = 40;
let listLimit = PAGE;
const viewMemory = new Map<string, { top: number; limit: number }>();
let dataVersion = 0;
let memoKey = "";
let memoPosts: ReturnType<typeof visiblePosts> = [];

export function bumpData(): void {
  dataVersion++;
}

function memoVisiblePosts(): ReturnType<typeof visiblePosts> {
  const s = state.settings;
  const key = [state.view, state.search, s.globalScope, state.profilePubkey, state.selected && state.view === "thread" ? state.selected : "", s.minDifficulty, state.muted.size, state.blocked.size, state.follows.size, dataVersion].join("|");
  if (key !== memoKey) {
    memoPosts = visiblePosts(state);
    memoKey = key;
  }
  return memoPosts;
}


/** Switch views with a short "loading" bar first, so a big feed never looks frozen. */
export async function switchView(next: State["view"]): Promise<void> {
  state.view = next;
  const list = root.querySelector("#list");
  list?.classList.add("switching");
  await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  render();
  root.querySelector("#list")?.classList.remove("switching");
}
let renderPending = false;
let lastParts: Record<string, string> = {};
let lastShape = "";

/* The screen is split into regions (rail, head, composer, list, right, footer, dialog). Each
   repaint only replaces regions whose markup changed, so a streaming feed never rebuilds an open
   dialog or the sidebar under the pointer. */
let limitView = "";

/* ---------- chats ----------
   Chats open when the chats page is opened: in the dApp that is the moment Wave asks whether the app may use the
   account's chat keys, so nothing asks at start. Loading them publishes this account's chat key, tells the others
   where this device is, and starts the checks. */
let chatsLoading = false;
export async function ensureChats(force = false): Promise<void> {
  if (!CHATS_AVAILABLE || chatsLoading) return;
  const me = selfPubkey(state);
  if (!me) return;
  if (!force && chatsReady() && chatOwner() === me) return;
  chatsLoading = true;
  try {
    await loadChats();
    if (chatsReady()) {
      void publishChatKey().catch(() => undefined);
      void afterLoad().catch(() => undefined);
      startChatPoll();
      // The first load had no chat mailboxes to watch: load again now that the chats are here.
      if (state.settings.consent && !state.locked && !state.loading) void connectAndLoad();
    }
  } finally {
    chatsLoading = false;
  }
  render();
}

export function render(): void {
  const view = state.view;
  if (view !== limitView) {
    // Leaving a view: remember its scroll spot before the list is replaced.
    if (limitView) {
      const list = root.querySelector("#list");
      viewMemory.set(limitView, { top: list?.scrollTop ?? 0, limit: listLimit });
    }
    listLimit = viewMemory.get(view)?.limit ?? PAGE;
    limitView = view;
  }
  const listViews = view === "global" || view === "foryou" || view === "following" || view === "mentions" || view === "profile";
  let body: string;
  if (view === "feeds") body = renderRssList(state);
  else if (view === "settings") body = renderSettings(state);
  else if (view === "network") body = renderNetwork(state);
  else if (view === "wavey") body = renderWavey(state);
  else if (view === "chats") {
    // Chats open on this page. In the dApp Wave asks for the chat keys here, the first time only.
    if (CHATS_AVAILABLE && needsReload() && !chatsLoading) void ensureChats();
    body = renderChats(state);
  }
  else if (view === "thread") body = renderThread(state);
  else if (view === "about") body = renderAbout();
  else {
    const posts = memoVisiblePosts();
    const shown = posts.slice(0, listLimit);
    body = posts.length
      ? shown.map((p) => renderPost(state, p, p.id === state.selected)).join("") +
        (posts.length > shown.length ? `<button class="btn ghost more" data-action="more">show more (${posts.length - shown.length})</button>` : "")
      : `<div class="empty">${emptyText(state, view)}</div>`;
  }
  const canCompose = listViews && !!selfPubkey(state);
  const parts: Record<string, string> = {
    ".rail": renderRail(state),
    ".main-head": renderHead(state),
    "#compose-slot": canCompose ? composerHtml(state, composer, busy) : "",
    "#list": body,
    ".right": renderRight(state),
    ".foot": renderFooter(state),
    "#modal-root": renderModal(state),
  };
  const changed = Object.keys(parts).filter((k) => parts[k] !== lastParts[k]);
  if (changed.length === 0 && lastShape === "win") return;
  // A button is being pressed: replacing it now would swallow the click. Paint right after release.
  if (pointerHeld) {
    renderPending = true;
    return;
  }
  const kept = keepFields();
  if (lastShape !== "win" || !root.querySelector(".win")) {
    root.innerHTML = `
    <div class="win">
      <aside class="rail"></aside>
      <section class="main">
        <div class="main-head"></div>
        <div id="compose-slot"></div>
        <div class="main-body" id="list"></div>
      </section>
      <aside class="right"></aside>
      <footer class="foot"></footer>
    </div>
    <div id="modal-root"></div>`;
    lastShape = "win";
    lastParts = {};
  }
  for (const k of Object.keys(parts)) {
    if (parts[k] === lastParts[k]) continue;
    const el = root.querySelector(k);
    if (el) el.innerHTML = parts[k];
  }
  // A new view returns to where you left it (or the top the first time).
  if (lastParts.view !== view) {
    const list = root.querySelector("#list");
    if (list) list.scrollTop = viewMemory.get(view)?.top ?? 0;
    kept.scroll.delete("#list");
  }
  const listChanged = parts["#list"] !== lastParts["#list"];
  lastParts = { ...parts, view };
  // An open chat follows new messages as they arrive (unless you've scrolled up to read).
  if (view === "chats" && openChat && listChanged) requestAnimationFrame(() => scrollChatToEnd(false));
  const ta = document.getElementById("composer-text") as HTMLTextAreaElement | null;
  if (ta && ta.value !== composer) ta.value = composer;
  if (ta && kept.focusId === "composer-text" && document.activeElement !== ta) {
    ta.focus();
    const [a, b] = kept.sel ?? [composer.length, composer.length];
    ta.setSelectionRange(Math.min(a, composer.length), Math.min(b, composer.length));
  }
  restoreFields(kept, changed);
}

/* The whole screen is re-rendered on every update (relay status, the 15 s watchdog, new posts).
   Without this, whatever someone was typing in a dialog or field vanished on the next repaint. */
type KeptFields = { values: Map<string, string | boolean>; focusId: string | null; sel: [number, number] | null; scroll: Map<string, number> };
const SCROLLERS = ["#list", ".right", ".modal", ".rail", ".wv-chat"];

function keepFields(): KeptFields {
  const values = new Map<string, string | boolean>();
  root?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input[id], textarea[id], select[id]").forEach((el) => {
    if (el.id === "composer-text") return;
    values.set(el.id, el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio") ? el.checked : el.value);
  });
  const active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
  const focusId = active && root?.contains(active) && active.id ? active.id : null;
  let sel: [number, number] | null = null;
  try {
    if (active && "selectionStart" in active && active.selectionStart !== null) sel = [active.selectionStart, active.selectionEnd ?? active.selectionStart];
  } catch {
    sel = null; // some input types (checkbox, number) don't support selection
  }
  const scroll = new Map<string, number>();
  for (const sel of SCROLLERS) {
    const el = root?.querySelector(sel);
    if (el && el.scrollTop > 0) scroll.set(sel, el.scrollTop);
  }
  return { values, focusId, sel, scroll };
}

function restoreFields(kept: KeptFields, changed: string[] = []): void {
  // Only regions that were replaced lost their state; untouched regions keep theirs as they are.
  const replaced = (el: Element) => changed.some((k) => el.closest(k));
  for (const [sel, top] of kept.scroll) {
    const el = root?.querySelector(sel);
    if (el && replaced(el)) el.scrollTop = top;
  }
  for (const [id, v] of kept.values) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (!el || !replaced(el)) continue;
    if (typeof v === "boolean" && el instanceof HTMLInputElement) el.checked = v;
    else if (typeof v === "string") el.value = v;
  }
  if (kept.focusId && kept.focusId !== "composer-text") {
    const el = document.getElementById(kept.focusId) as HTMLInputElement | HTMLTextAreaElement | null;
    if (el && document.activeElement !== el) {
      el.focus();
      try {
        if (kept.sel) el.setSelectionRange(kept.sel[0], kept.sel[1]);
      } catch {
        /* not a text field */
      }
    }
  }
}



export function setStatus(text: string): void {
  state.status = text;
}

/* ---------- accounts ----------
   Each account's key sits in the secret store under its own name; the active one is also in
   SECRET_NSEC. Several accounts can't be combined with the passphrase lock (it covers one key). */
export const acctSecret = (pubkey: string) => `acct-${pubkey.slice(0, 32)}`;

export async function rememberAccount(nsec: string, pubkey: string, name: string): Promise<void> {
  if (DAPP) return;
  await state.host.secrets.set(acctSecret(pubkey), nsec);
  const list = state.settings.accounts.filter((a) => a.pubkey !== pubkey);
  const old = state.settings.accounts.find((a) => a.pubkey === pubkey);
  list.push({ pubkey, name: name || old?.name || "" });
  state.settings.accounts = list;
  saveSettings();
}

export async function switchAccount(pubkey: string): Promise<void> {
  const nsec = await state.host.secrets.get(acctSecret(pubkey));
  const key = nsec ? importSecretKey(nsec) : null;
  if (!nsec || !key) {
    setStatus("that account's key is missing on this computer");
    render();
    return;
  }
  await state.host.secrets.set(SECRET_NSEC, nsec);
  state.settings.pubkey = pubkey;
  const acct = state.settings.accounts.find((a) => a.pubkey === pubkey);
  state.settings.profile = { name: acct?.name ?? "", about: "" };
  await state.host.store.set(APP_KEY, state.settings);
  activateAccount(identityFromSecretKey(key));
}

/** Makes an account the active one in place (no window reload, which some hosts block). */
export function activateAccount(identity: Identity): void {
  const pk = identity.pubkey;
  state.identity = identity;
  state.locked = false;
  state.settings.pubkey = pk;
  const acct = state.settings.accounts.find((a) => a.pubkey === pk);
  state.settings.profile = { name: acct?.name ?? state.profiles.get(pk)?.name ?? "", about: state.profiles.get(pk)?.about ?? "" };
  state.follows = new Set(followListOf(state.followEvents.get(pk)));
  state.muted = new Set([...state.settings.muted, ...muteListOf(state.muteEvents.get(pk))]);
  state.selected = null;
  state.thread = null;
  if (state.view === "thread") state.view = "foryou";
  recompute(state);
  bumpData();
  saveSettings();
  setStatus(`switched to ${authorName(state, pk)}`);
  render();
  void connectAndLoad();
}

/* ---------- first run ---------- */

async function loadIdentity(): Promise<void> {
  if (DAPP || state.host.accounts) return syncHostAccounts(true);
  const ncrypt = await state.host.secrets.get(SECRET_NCRYPTSEC);
  if (ncrypt) {
    state.locked = true;
    state.settings.passphraseLock = true;
    state.modal = "unlock";
    return;
  }
  const nsec = await state.host.secrets.get(SECRET_NSEC);
  if (nsec) {
    const key = importSecretKey(nsec);
    if (key) {
      state.identity = identityFromSecretKey(key);
      const me = state.identity;
      if (!state.settings.accounts.some((a) => a.pubkey === me.pubkey)) await rememberAccount(nsec, me.pubkey, state.settings.profile.name);
    }
  }
}

function firstRun(): void {
  if (!state.settings.consent) state.modal = "consent";
  else if (!selfPubkey(state) && !state.locked) state.modal = "key-new";
}

/* ---------- relay pipeline ---------- */

export function currentRelays(): string[] {
  return state.settings.relays;
}

function relayStatusRefresh(): void {
  const status = pool.status();
  for (const url of state.settings.relays) state.relayStatus.set(url, status.get(relayKey(url)) ?? false);
}

export async function connectAndLoad(): Promise<void> {
  // Chats load from this computer even while the route is off (they just can't send or receive yet). In the
  // dApp they open from the chats page (ensureChats), where Wave asks first.
  if (CHATS_AVAILABLE && !DAPP && (chatOwner() !== (selfPubkey(state) ?? "") || needsReload())) await loadChats();
  const mode = state.network.mode;
  if (mode === "private" && !state.network.privateReady) {
    // Never keep or open relay connections while the private route is down.
    pool.close();
    pool.setRelays([]);
    for (const url of state.settings.relays) state.relayStatus.set(url, false);
    state.loading = false;
    setStatus("private route is off");
    render();
    return;
  }
  state.loading = true;
  render();
  pool.setRelays(currentRelays());
  // No connect-first step: each relay is queried the moment it connects.
  const statusTicker = window.setInterval(() => {
    relayStatusRefresh();
    scheduleRepaint();
  }, 700);

  const me = selfPubkey(state);
  const filters: Filter[] = [
    { kinds: [NOSTR_KINDS.post], limit: FEED_LIMIT, since: Math.floor(Date.now() / 1000) - FEED_WINDOW_SECONDS },
    { kinds: [NOSTR_KINDS.profile], limit: 300 },
    { kinds: [NOSTR_KINDS.follows], limit: 100 },
    { kinds: [NOSTR_KINDS.mute], limit: 100 },
    { kinds: [NOSTR_KINDS.label], limit: 200, "#L": ["wave.post"] },
  ];
  if (me) filters.push({ kinds: [NOSTR_KINDS.post], authors: [me], limit: 100 });
  // Your own profiles, so your name shows (and the account switcher has names).
  const mine = [...new Set([me, ...state.settings.accounts.map((a) => a.pubkey)].filter(Boolean))] as string[];
  if (mine.length) filters.push({ kinds: [NOSTR_KINDS.profile], authors: mine, limit: mine.length * 2 });
  if (WAVE_NEWS_PUBKEY) filters.push({ kinds: [NOSTR_KINDS.post, NOSTR_KINDS.profile], authors: [WAVE_NEWS_PUBKEY], limit: 50 });
  filters.push(...(chatFilters(Math.floor(Date.now() / 1000) - 7 * 86400) as Filter[]));
  const events = await pool.fetch(filters, {
    timeoutMs: 7000,
    onEvent: (ev) => {
      if (take(ev)) scheduleRepaint();
    },
  });
  window.clearInterval(statusTicker);
  for (const ev of events) take(ev);
  recompute(state);
  bumpData();
  scheduleCacheSave();
  state.loading = false;
  relayStatusRefresh();
  render();
  void verifyBadges();
  void loadEngagement();
  startLive();
  if (CHATS_AVAILABLE && chatsReady()) {
    void publishChatKey().catch(() => undefined);
    void afterLoad().catch(() => undefined);
    startChatPoll();
  }
}

/** Every event from a relay goes through here: chat drop-offs to the chat ledger, the rest to the feed. */
function take(ev: NostrEvent): boolean {
  if (ev && ev.kind === DROP_KIND) {
    void handleDrop(ev).then((fresh) => { if (fresh) { scheduleStatusWrite(); scheduleRepaint(); } });
    return false;
  }
  return ingestEvent(state, ev);
}

/** New posts, likes and profile changes stream in while the app is open. */
function startLive(): void {
  const since = Math.floor(Date.now() / 1000) - 60;
  const me = selfPubkey(state);
  const filters: Filter[] = [
    { kinds: [NOSTR_KINDS.post, NOSTR_KINDS.reaction, NOSTR_KINDS.profile], since },
  ];
  if (me) filters.push({ kinds: [NOSTR_KINDS.follows, NOSTR_KINDS.mute], authors: [me], since });
  filters.push(...(chatFilters(since) as Filter[]));
  let pendingRecompute: number | null = null;
  pool.live(filters, (ev) => {
    if (!take(ev)) return;
    if (pendingRecompute === null) {
      pendingRecompute = window.setTimeout(() => {
        pendingRecompute = null;
        recompute(state);
  bumpData();
        relayStatusRefresh();
        scheduleRepaint();
        scheduleCacheSave();
      }, 800);
    }
  });
}

function releasePointer(): void {
  pointerHeld = false;
  if (renderPending) {
    renderPending = false;
    render();
  }
}

/** Keeps an open chat scrolled to the newest message when you're already near the bottom. */
let chatStick = true;
function scrollChatToEnd(force = true): void {
  const list = root?.querySelector("#list");
  if (!list) return;
  if (force || chatStick) list.scrollTop = list.scrollHeight;
}

/* ---------- local cache: the last feed shows instantly on the next start ---------- */

const CACHE_KEY = "cache-v1";
type CacheBlob = { v: 1; events: NostrEvent[]; reactions: Array<[string, { post: string; author: string; pubkey: string; at: number }]> };

async function restoreCache(): Promise<void> {
  const blob = await state.host.store.get<CacheBlob>(CACHE_KEY).catch(() => null);
  if (!blob || blob.v !== 1 || !Array.isArray(blob.events)) return;
  for (const ev of blob.events) ingestEvent(state, ev, true);
  for (const [id, r] of blob.reactions ?? []) {
    if (state.reactions.has(id)) continue;
    state.reactions.set(id, r);
    const set = state.likes.get(r.post) ?? new Set<string>();
    set.add(r.pubkey);
    state.likes.set(r.post, set);
  }
  const me = selfPubkey(state);
  if (me) {
    state.follows = new Set(followListOf(state.followEvents.get(me)));
    state.muted = new Set([...state.settings.muted, ...muteListOf(state.muteEvents.get(me))]);
  }
  recompute(state);
  bumpData();
}

let cacheTimer: number | null = null;
export function scheduleCacheSave(): void {
  if (cacheTimer !== null) return;
  cacheTimer = window.setTimeout(() => {
    cacheTimer = null;
    void saveCache();
  }, 15_000);
}

async function saveCache(): Promise<void> {
  const keep = new Set([...state.posts.keys()]);
  const reactions = [...state.reactions.entries()].filter(([, r]) => keep.has(r.post) || r.pubkey === selfPubkey(state)).slice(-2500);
  const blob: CacheBlob = { v: 1, events: cacheSnapshot(state), reactions };
  await state.host.store.set(CACHE_KEY, blob).catch(() => undefined);
}

/* ---------- agent drafts (wave-post mcp) and the status file for the bar widget ---------- */

const DRAFTS_KEY = "cache-agent-drafts";
type AgentDraft = State["agentDrafts"][number];

async function checkAgentDrafts(): Promise<void> {
  if (DAPP) return;
  const list = await state.host.store.get<AgentDraft[]>(DRAFTS_KEY).catch(() => null);
  const clean = (Array.isArray(list) ? list : []).filter((d) => d && typeof d.id === "string" && typeof d.text === "string").slice(0, 20);
  const before = state.agentDrafts.map((d) => d.id).join();
  if (clean.map((d) => d.id).join() === before) return;
  state.agentDrafts = clean;
  render();
}

export async function dropAgentDraft(id: string): Promise<void> {
  if (DAPP) return;
  const list = (await state.host.store.get<AgentDraft[]>(DRAFTS_KEY).catch(() => null)) ?? [];
  const rest = (Array.isArray(list) ? list : []).filter((d) => d.id !== id);
  await state.host.store.set(DRAFTS_KEY, rest.length ? rest : null).catch(() => undefined);
  state.agentDrafts = state.agentDrafts.filter((d) => d.id !== id);
  render();
}

let statusTimer: number | null = null;
function scheduleStatusWrite(): void {
  if (DAPP) return;
  if (statusTimer !== null) return;
  statusTimer = window.setTimeout(() => {
    statusTimer = null;
    const me = selfPubkey(state);
    const posts = [...state.posts.values()];
    const mentions = me ? posts.filter((p) => p.pubkey !== me && p.tags.some((t) => t[0] === "p" && t[1] === me) && !state.read.has(p.id)).length : 0;
    const following = posts.filter((p) => state.follows.has(p.pubkey) && !state.read.has(p.id)).sort((a, b) => b.created_at - a.created_at);
    const status = {
      unread_mentions: mentions,
      unread_chats: unreadTotal(selfPubkey(state)),
      new_following: following.length,
      latest: following.slice(0, 5).map((p) => ({ author: authorName(state, p.pubkey), text: p.content.slice(0, 140), at: p.created_at })),
      drafts: state.agentDrafts.length,
      route: state.network.mode === "private" ? (state.network.privateReady ? "on" : "off") : "direct",
      updated: Math.floor(Date.now() / 1000),
    };
    void state.host.store.set("cache-status", status).catch(() => undefined);
  }, 4000);
}

let repaintTimer: number | null = null;
export function scheduleRepaint(): void {
  if (repaintTimer !== null) return;
  repaintTimer = window.setTimeout(() => {
    repaintTimer = null;
    scheduleStatusWrite();
    recompute(state);
    bumpData();
    render();
  }, 120);
}

export async function signTemplate(template: { kind: number; content: string; tags: string[][]; created_at: number }, pow = 0): Promise<NostrEvent> {
  const me = state.identity;
  if (!me) throw new Error("sign in first");
  if (state.host.signer) {
    const ev = await state.host.signer.sign(template, pow);
    if (!ev) throw new Error("wave didn't sign it");
    return ev;
  }
  if (pow > 0) {
    const ev = await stamp(template, me.secretKey, pow);
    if (!ev) throw new Error("cancelled");
    return ev as NostrEvent;
  }
  return finalizeEvent(template, me.secretKey) as NostrEvent;
}

export async function publish(event: NostrEvent): Promise<number> {
  const results = await pool.publish(event, postRelays(state, event.pubkey, WAVE_RELAY));
  const ok = results.filter((r) => r.ok).length;
  relayStatusRefresh();
  return ok;
}

export async function post(text: string, parent?: NostrEvent): Promise<void> {
  const me = state.identity;
  if (!me) return;
  const trimmed = limitGraphemes(text.trim(), 280);
  if (!trimmed) return;
  busy = true;
  render();
  try {
    const template = {
      kind: NOSTR_KINDS.post,
      created_at: Math.floor(Date.now() / 1000),
      tags: [...(parent ? replyTags(parent, rootOf(parent)) : []), ["client", "wave-post"]],
      content: trimmed,
    };
    const ev = await signTemplate(template, state.settings.minDifficulty);
    if (!ev) return;
    ingestEvent(state, ev);
    const ok = await publish(ev as NostrEvent);
    setStatus(ok > 0 ? `posted to ${ok} ${ok === 1 ? "relay" : "relays"}` : "no relay accepted the post");
    if (parent) state.modal = null;
    composer = "";
    render();
  } catch (err) {
    setStatus(`could not post: ${String(err)}`);
  } finally {
    busy = false;
    render();
  }
}

export async function publishProfile(name: string, about: string): Promise<void> {
  const me = state.identity;
  if (!me) return;
  const profile = { ...(state.profiles.get(me.pubkey) ?? {}), name, about, wave_badge: state.profiles.get(me.pubkey)?.waveBadge };
  const template = {
    kind: NOSTR_KINDS.profile,
    created_at: Math.floor(Date.now() / 1000),
    tags: [] as string[][],
    content: JSON.stringify(profile),
  };
  const ev = await signTemplate(template);
  ingestEvent(state, ev);
  state.settings.profile = { name, about };
  saveSettings();
  await publish(ev);
}

/* ---------- actions (handleAction lives in actions.ts) ---------- */

export function getComposer(): string {
  return composer;
}
export function setComposer(text: string): void {
  composer = text;
}
export function growList(): void {
  listLimit += PAGE;
}

/** Dialogs that only close through their own buttons: setup steps, keys, and anything with typed text. */
const STICKY_MODALS = new Set(["consent", "key-new", "import", "backup", "unlock", "mint-pin", "mint-badge-confirm"]);
export function modalIsSticky(): boolean {
  if (!state.modal) return false;
  if (STICKY_MODALS.has(state.modal)) return true;
  // Any dialog someone has typed into stays open on a stray click or Escape.
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("#modal-root input[type=text], #modal-root input[type=url], #modal-root input[type=password], #modal-root textarea");
  return [...fields].some((f) => f.value.trim() !== "" && f.defaultValue !== f.value);
}

export function modalError(text: string): void {
  const el = document.getElementById("modal-err");
  if (el) el.textContent = text;
}

export function value(id: string): string {
  const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  return el?.value.trim() ?? "";
}

// In the Wave dApp, Wave keeps the keys: these buttons open Wave's own account windows instead.
export const HOST_ACCOUNT_ACTIONS: Record<string, "create" | "import" | "backup" | "switch" | "remove"> = {
  "create-key": "create", "import-key": "import", "show-backup": "backup", "switch-account": "switch", "remove-account": "remove",
};

const hostIdentity = (pubkey: string): Identity => ({ pubkey, npub: npubOf(pubkey), nsec: "", secretKey: new Uint8Array(0) });

/** Reads the accounts Wave holds for us (dApp host) and makes the current one active. */
export async function syncHostAccounts(boot = false): Promise<void> {
  const a = state.host.accounts;
  if (!a) return;
  const [cur, list] = await Promise.all([a.current(), a.list()]).catch(() => [null, []] as const);
  state.settings.accounts = list.map((x) => ({ pubkey: x.pubkey, name: x.name }));
  if (!cur) {
    state.identity = null;
    saveSettings();
    render();
    return;
  }
  if (boot) {
    state.identity = hostIdentity(cur.pubkey);
    state.settings.pubkey = cur.pubkey;
    return;
  }
  if (state.identity?.pubkey !== cur.pubkey) activateAccount(hostIdentity(cur.pubkey));
  else { saveSettings(); render(); }
}

export function resolvePubkey(input: string): string | null {
  if (/^[0-9a-f]{64}$/i.test(input)) return input.toLowerCase();
  try {
    const decoded = decode(input.trim());
    if (decoded.type === "npub") return decoded.data;
    if (decoded.type === "nprofile") return decoded.data.pubkey;
    return null;
  } catch {
    return null;
  }
}

/* ---------- rss ---------- */

let rssTimer: number | null = null;

export async function refreshFeeds(): Promise<void> {
  if (DAPP) return;
  const feeds = [...state.feeds.values()];
  if (feeds.length === 0) return;
  await Promise.allSettled(
    feeds.map(async (feed) => {
      try {
        const res = await state.host.fetchText(feed.url);
        if (res.status >= 400) throw new Error(`http ${res.status}`);
        const parsed = parseFeed(res.text, res.contentType);
        setFeed(state, feed.url, {
          title: feed.title || parsed.title || feed.url,
          items: parsed.items,
          fetchedAt: Date.now(),
          error: undefined,
        });
      } catch (err) {
        setFeed(state, feed.url, { error: `could not load feed: ${String(err)}` });
      }
    }),
  );
  saveSettings();
  if (state.view === "feeds") render();
}

/* ---------- wavey ---------- */

let watchdogTimer: number | null = null;
let watchdogBusy = false;
let lastRouteTry = 0;
let lastUsable = true;
function startRelayWatchdog(): void {
  if (watchdogTimer !== null) return;
  let tick = 0;
  watchdogTimer = window.setInterval(async () => {
    if (watchdogBusy || !state.settings.consent || state.locked) return;
    // Every 3 s while nothing is connected (so loading starts right when Tor comes up), else every 15 s.
    tick += 1;
    void checkAgentDrafts();
    const nothingUp = ![...state.relayStatus.values()].some(Boolean);
    if (!nothingUp && tick % 5 !== 0) return;
    watchdogBusy = true;
    try {
      const before = lastUsable;
      state.network = await state.host.network.status().catch(() => state.network);
      relayStatusRefresh();
      const anyUp = [...state.relayStatus.values()].some(Boolean);
      const usable = state.network.mode === "direct" || state.network.privateReady;
      lastUsable = usable;
      if (!usable && !modalIsSticky() && Date.now() - lastRouteTry > 45_000) {
        lastRouteTry = Date.now();
        void state.host.network.startPrivate().catch(() => false);
      }
      // Load when the route just came up, or nothing is connected and no load is running.
      if (usable && ((!anyUp && !state.loading) || !before)) await connectAndLoad();
      else if (!usable && anyUp) await connectAndLoad(); // drops connections while the route is down
      else render();
    } finally {
      watchdogBusy = false;
    }
  }, 3_000);
}

function startFeedTimer(): void {
  startRelayWatchdog();
  if (rssTimer !== null) return;
  rssTimer = window.setInterval(() => {
    if (state.view === "feeds") void refreshFeeds();
  }, RSS_REFRESH_MS);
}

/* ---------- input ---------- */

function registerApp(): void {
  Object.assign(app, { HOST_ACCOUNT_ACTIONS, SECRET_NCRYPTSEC, SECRET_NSEC, acctSecret, activateAccount, askWavey, bumpData, connectAndLoad, currentRelays, dropAgentDraft, ensureChats, ensureWaveyCards, modalError, openThread, post, publishProfile, refreshFeeds, rememberAccount, render, resolvePubkey, saveSettings, scrollWavey, setStatus, signTemplate, switchAccount, switchView, syncHostAccounts, toggleLike, value, setComposer, getComposer, growList, scrollChatToEnd, scheduleStatusWrite, scheduleCacheSave, scheduleRepaint, publish, modalIsSticky });
  Object.defineProperties(app, {
    state: { get: () => state },
    pool: { get: () => pool },
    threadReturn: { get: () => threadReturn },
    badges: { get: () => badges },
  });
}

/* ---------- boot ---------- */

async function boot(): Promise<void> {
  const host = mountHost();
  const settings = await loadSettings(host);
  state = createState(host, settings);
  registerApp();
  initChats({
    state: () => state,
    pool: () => pool,
    // This computer's key in the app; in the dApp Wave keeps the key and signs the chat text (WDP 0.5).
    signer: () => {
      if (DAPP) return waveChatSigner();
      const sk = state.identity?.secretKey;
      return sk && sk.length === 32 ? localSigner(sk) : null;
    },
    sign: (t) => signTemplate(t),
    repaint: () => { scheduleStatusWrite(); scheduleRepaint(); },
    status: (t) => { setStatus(t); render(); },
    relive: () => startLive(),
    resolve: (x) => resolvePubkey(x),
  });
  pool = new RelayPool(settings.relays);
  // In the dApp, events come pre-checked by Wave and the app has no verifier of its own, so it doesn't
  // vouch for badges (an embedded event inside a card isn't something Wave checked).
  badges = new BadgeVerifier((ref) => (host.kind === "wave-dapp" ? Promise.resolve(null) : host.chain.readCard(ref)));
  // Don't wait on the route check (it can take seconds over Tor); the watchdog fills it in.
  void host.network.status().then((n) => {
    const was = state.network.privateReady;
    state.network = n;
    if (n.privateReady && !was && state.settings.consent && !state.locked) void connectAndLoad();
    else render();
  }).catch(() => undefined);

  root = document.getElementById("app") as HTMLElement;
  root.innerHTML = '<div class="win"><section class="main"><div class="main-body"><div class="empty">starting…</div></div></section></div>';

  applyTheme(null, document.documentElement);
  host.onTheme((colors) => applyTheme(colors, document.documentElement));
  const theme = await host.theme().catch(() => null);
  if (theme) applyTheme(theme, document.documentElement);

  await loadIdentity();
  const read = await host.store.get<string[]>("read").catch(() => null);
  if (read) state.read = new Set(read);
  await restoreCache();
  void checkAgentDrafts();
  window.addEventListener("beforeunload", () => void saveCache());

  document.addEventListener("keydown", onKeyDown);
  // A drag that starts inside a dialog (selecting text) and ends on the backdrop is not a backdrop click.
  let downTarget: EventTarget | null = null;
  root.addEventListener("mousedown", (ev) => {
    downTarget = ev.target;
    pointerHeld = true;
    // A press that never reports its release (window drag, release outside) must not freeze the screen.
    window.setTimeout(releasePointer, 1500);
  });
  window.addEventListener("mouseup", () => {
    pointerHeld = false;
    // Let the click handler run first, then paint whatever was held back.
    window.setTimeout(() => {
      if (renderPending) {
        renderPending = false;
        render();
      }
    }, 0);
  });
  window.addEventListener("blur", releasePointer);
  if (!DAPP) root.addEventListener(
    "scroll",
    (ev) => {
      const el = ev.target as HTMLElement;
      if (el.id === "list" && state.view === "chats") chatStick = el.scrollTop + el.clientHeight > el.scrollHeight - 120;
    },
    true,
  );
  root.addEventListener(
    "scroll",
    (ev) => {
      const el = ev.target as HTMLElement;
      if (el.id !== "list") return;
      if (el.scrollTop + el.clientHeight > el.scrollHeight - 600 && memoPosts.length > listLimit) {
        listLimit += PAGE;
        scheduleRepaint();
      }
    },
    true,
  );
  document.addEventListener("visibilitychange", releasePointer);
  root.addEventListener("click", (ev) => {
    const target = (ev.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
    if (!target) return;
    const action = target.dataset.action;
    if (!action) return;
    // The overlay only closes on a click on the dimmed backdrop itself. Clicks inside the dialog
    // (into a field, on text) bubble up to it and must not close it.
    if (action === "overlay" && (ev.target !== target || downTarget !== target || modalIsSticky())) return;
    ev.preventDefault();
    void handleAction(action, target);
  });
  root.addEventListener("input", (ev) => {
    const target = ev.target as HTMLTextAreaElement | null;
    if (!target || target.id !== "composer-text") return;
    composer = target.value;
    const counter = document.getElementById("counter");
    if (counter) {
      const n = countGraphemes(composer);
      counter.textContent = `${n}/280`;
      counter.classList.toggle("over", n > 280);
    }
    const button = document.querySelector('[data-action="post"]') as HTMLButtonElement | null;
    if (button) button.disabled = busy || countGraphemes(composer) > 280 || countGraphemeSafe(composer) === 0;
  });

  render();
  firstRun();
  render();

  // Reading needs no key: connect as soon as consent is given. Posting asks for a key.
  if (state.settings.consent && !state.locked) void connectAndLoad();
  startFeedTimer();
}

function countGraphemeSafe(text: string): number {
  try {
    return countGraphemes(text);
  } catch {
    return text.length;
  }
}

void boot().catch((err) => {
  const el = document.getElementById("app");
  if (el) el.innerHTML = `<div class="win"><section class="main"><div class="main-body"><div class="empty">wave post could not start: ${escapeHtml(String(err))}</div></div></section></div>`;
});

