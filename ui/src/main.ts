// Wave Post entry point. Wires the Host to the state machine and the screens.
// All OS access goes through the Host interface (SPEC 2); this file never touches
// localStorage, the network or the chain directly.
import "./styles.css";
import type { Host, NostrEvent } from "./host/types";
import { createWebHost } from "./host/web";
import { setOpenChat, sendChat, createChat, deleteChat, reinvite, openChat, initChats, loadChats, chatFilters, handleDrop, publishChatKey, afterLoad, startChatPoll, chatOwner, needsReload, publishAndCheckKey, unreadTotal, DROP_KIND, CHATS_AVAILABLE } from "./chats";
import { renderChats } from "./ui/chats";
import { createTauriHost, isTauri } from "./host/tauri";
import { defaultSettings, type Settings, FEED_LIMIT, FEED_WINDOW_SECONDS, NOSTR_KINDS, RSS_REFRESH_MS, WAVE_RELAY, WAVE_NEWS_PUBKEY } from "./config";
import {
  createState,
  ingestEvent,
  recompute,
  visiblePosts,
  selfPubkey,
  addFeed,
  removeFeed,
  setFeed,
  markRead,
  authorName,
  type State,
  myLikeOf,
  postRelays,
  cacheSnapshot,
  threadOf,
} from "./state";
import { RelayPool } from "./lib/relays";
import { followListOf, muteListOf } from "./lib/events";
import type { Identity } from "./lib/keys";
import type { Filter } from "nostr-tools/filter";
import { relayKey, normalizeRelayUrl } from "./lib/relayLabel";
import { BadgeVerifier } from "./lib/badge";
import { identityFromSecretKey, importSecretKey, encryptSecretKey, newSecretKey, npubOf } from "./lib/keys";
import { stamp } from "./lib/pow";
import { replyTags, badgeRefOf } from "./lib/events";
import { countGraphemes, limitGraphemes, escapeHtml } from "./lib/text";
import { parseFeed, exportPostsAtom, buildOpml, parseOpml } from "./lib/rss";
import { applyTheme } from "./lib/theme";
import { renderRail, renderHead, renderPost, renderRssList, renderRight, renderFooter } from "./ui/render";
import { renderSettings, renderNetwork } from "./ui/views";
import { renderModal } from "./ui/modals";
import { renderThread, renderAbout } from "./ui/render";
import { bundledWaveyCards } from "./ui/wavey";
import { renderWavey, answerFromSources, contextFor, loadWaveyCards, allSources } from "./ui/wavey";
import { finalizeEvent } from "nostr-tools/pure";
import { decode } from "nostr-tools/nip19";

const APP_KEY = "settings";
const SECRET_NSEC = "nsec";
const SECRET_NCRYPTSEC = "ncryptsec";

let state: State;
let pool: RelayPool;
let badges: BadgeVerifier;
let composer = "";
let busy = false;
let root: HTMLElement;

/** Wave desktop's preload exposes window.wavePost (SPEC sec 2); Tauri and the dev web host otherwise. */
function mountHost(): Host {
  const desktop = (window as unknown as { wavePost?: Host }).wavePost;
  if (desktop && desktop.kind === "wave-desktop") return desktop;
  return isTauri() ? createTauriHost() : createWebHost();
}

function saveSettings(): void {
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

function bumpData(): void {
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
async function switchView(next: State["view"]): Promise<void> {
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

function render(): void {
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
    // The key can arrive after chats first loaded (unlock, slow keychain): load them again then.
    if (CHATS_AVAILABLE && needsReload() && !chatReloading) {
      chatReloading = true;
      void loadChats().then(() => { chatReloading = false; render(); });
    }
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
      : `<div class="empty">${emptyText(view)}</div>`;
  }
  const canCompose = listViews && !!selfPubkey(state);
  const parts: Record<string, string> = {
    ".rail": renderRail(state),
    ".main-head": renderHead(state),
    "#compose-slot": canCompose ? composerHtml() : "",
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

function emptyText(view: State["view"]): string {
  if (state.loading) return "loading…";
  if (view === "following") return "no posts yet. follow people from a profile, or open global.";
  if (view === "foryou") return "nothing ranked yet. like a few posts in global or following (👍 or l) and for you learns what you like.";
  if (view === "mentions") return "no mentions yet.";
  if (view === "global" && state.settings.globalScope === "wave") return "no posts made with wave | post yet. switch to all nostr to see everything.";
  if (view === "global") return "nothing yet. global only shows what the relays return.";
  if (view === "profile") return "no posts here yet.";
  return "no posts yet. this is a web of trust: follow a few people and their posts appear here.<br />press <b>n</b> to write the first one.";
}

function composerHtml(): string {
  const count = countGraphemes(composer);
  const over = count > 280;
  const relays = state.settings.relays.length;
  return `
    <div class="compose">
      <textarea id="composer-text" placeholder="what's happening? plain text, 280 characters, no servers." maxlength="2000"></textarea>
      <div class="row">
        <div class="left">
          <span class="counter${over ? " over" : ""}" id="counter">${count}/280</span>
          ${state.settings.accounts.length > 1 && state.identity ? `<span>as ${escapeHtml(authorName(state, state.identity.pubkey))}</span>` : ""}
          <span>to ${relays} ${relays === 1 ? "relay" : "relays"}</span>
          <span class="mut">pow ${state.settings.minDifficulty}</span>
          ${busy ? '<span class="stamp">stamping…</span>' : ""}
        </div>
        <div class="left">
          <span class="mut">enter to post</span>
          <button class="btn" data-action="post" ${busy || over || count === 0 ? "disabled" : ""}>post</button>
        </div>
      </div>
    </div>`;
}

function setStatus(text: string): void {
  state.status = text;
}

/* ---------- accounts ----------
   Each account's key sits in the secret store under its own name; the active one is also in
   SECRET_NSEC. Several accounts can't be combined with the passphrase lock (it covers one key). */
const acctSecret = (pubkey: string) => `acct-${pubkey.slice(0, 32)}`;

async function rememberAccount(nsec: string, pubkey: string, name: string): Promise<void> {
  await state.host.secrets.set(acctSecret(pubkey), nsec);
  const list = state.settings.accounts.filter((a) => a.pubkey !== pubkey);
  const old = state.settings.accounts.find((a) => a.pubkey === pubkey);
  list.push({ pubkey, name: name || old?.name || "" });
  state.settings.accounts = list;
  saveSettings();
}

async function switchAccount(pubkey: string): Promise<void> {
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
function activateAccount(identity: Identity): void {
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

function currentRelays(): string[] {
  return state.settings.relays;
}

function relayStatusRefresh(): void {
  const status = pool.status();
  for (const url of state.settings.relays) state.relayStatus.set(url, status.get(relayKey(url)) ?? false);
}

async function connectAndLoad(): Promise<void> {
  // Chats load from this computer even while the route is off (they just can't send or receive yet).
  if (CHATS_AVAILABLE && (chatOwner() !== (selfPubkey(state) ?? "") || needsReload())) await loadChats();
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
  if (CHATS_AVAILABLE) {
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
let chatReloading = false;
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
function scheduleCacheSave(): void {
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
  const list = await state.host.store.get<AgentDraft[]>(DRAFTS_KEY).catch(() => null);
  const clean = (Array.isArray(list) ? list : []).filter((d) => d && typeof d.id === "string" && typeof d.text === "string").slice(0, 20);
  const before = state.agentDrafts.map((d) => d.id).join();
  if (clean.map((d) => d.id).join() === before) return;
  state.agentDrafts = clean;
  render();
}

async function dropAgentDraft(id: string): Promise<void> {
  const list = (await state.host.store.get<AgentDraft[]>(DRAFTS_KEY).catch(() => null)) ?? [];
  const rest = (Array.isArray(list) ? list : []).filter((d) => d.id !== id);
  await state.host.store.set(DRAFTS_KEY, rest.length ? rest : null).catch(() => undefined);
  state.agentDrafts = state.agentDrafts.filter((d) => d.id !== id);
  render();
}

let statusTimer: number | null = null;
function scheduleStatusWrite(): void {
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

/* ---------- likes, threads ---------- */

/** Likes and replies for the posts we have, plus my own likes (For You's signals). */
async function loadEngagement(): Promise<void> {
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

function rootOf(ev: NostrEvent): string | undefined {
  const root = ev.tags.find((t) => t[0] === "e" && t[3] === "root");
  return root?.[1] ?? (ev.tags.find((t) => t[0] === "e")?.[1] || undefined);
}

let threadReturn: State["view"] = "foryou";
async function openThread(id: string): Promise<void> {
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

async function toggleLike(id: string): Promise<void> {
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
  const ev = finalizeEvent(
    existing
      ? { kind: NOSTR_KINDS.delete, created_at: Math.floor(Date.now() / 1000), tags: [["e", existing], ["k", "7"]], content: "" }
      : { kind: NOSTR_KINDS.reaction, created_at: Math.floor(Date.now() / 1000), tags: [["e", post.id], ["p", post.pubkey], ["k", "1"]], content: "+" },
    me.secretKey,
  ) as NostrEvent;
  ingestEvent(state, ev);
  render();
  const ok = await publish(ev);
  if (ok === 0) setStatus(existing ? "unlike didn't reach a relay" : "like didn't reach a relay");
  render();
}

let repaintTimer: number | null = null;
function scheduleRepaint(): void {
  if (repaintTimer !== null) return;
  repaintTimer = window.setTimeout(() => {
    repaintTimer = null;
    scheduleStatusWrite();
    recompute(state);
    bumpData();
    render();
  }, 120);
}

/** Verify every pin announcement and profile badge we have seen (cached forever per ref). */
async function verifyBadges(): Promise<void> {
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

async function publish(event: NostrEvent): Promise<number> {
  const results = await pool.publish(event, postRelays(state, event.pubkey, WAVE_RELAY));
  const ok = results.filter((r) => r.ok).length;
  relayStatusRefresh();
  return ok;
}

async function post(text: string, parent?: NostrEvent): Promise<void> {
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
    const ev = await stamp(template, me.secretKey, state.settings.minDifficulty);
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

async function publishProfile(name: string, about: string): Promise<void> {
  const me = state.identity;
  if (!me) return;
  const profile = { ...(state.profiles.get(me.pubkey) ?? {}), name, about, wave_badge: state.profiles.get(me.pubkey)?.waveBadge };
  const template = {
    kind: NOSTR_KINDS.profile,
    created_at: Math.floor(Date.now() / 1000),
    tags: [] as string[][],
    content: JSON.stringify(profile),
  };
  const ev = finalizeEvent(template, me.secretKey) as NostrEvent;
  ingestEvent(state, ev);
  state.settings.profile = { name, about };
  saveSettings();
  await publish(ev);
}

/* ---------- actions ---------- */

/** Dialogs that only close through their own buttons: setup steps, keys, and anything with typed text. */
const STICKY_MODALS = new Set(["consent", "key-new", "import", "backup", "unlock", "mint-pin", "mint-badge-confirm"]);
function modalIsSticky(): boolean {
  if (!state.modal) return false;
  if (STICKY_MODALS.has(state.modal)) return true;
  // Any dialog someone has typed into stays open on a stray click or Escape.
  const fields = document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("#modal-root input[type=text], #modal-root input[type=url], #modal-root input[type=password], #modal-root textarea");
  return [...fields].some((f) => f.value.trim() !== "" && f.defaultValue !== f.value);
}

function modalError(text: string): void {
  const el = document.getElementById("modal-err");
  if (el) el.textContent = text;
}

function value(id: string): string {
  const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  return el?.value.trim() ?? "";
}

async function handleAction(action: string, el: HTMLElement): Promise<void> {
  const data = el.dataset;
  switch (action) {
    case "view":
      state.selected = null;
      state.modal = null;
      await switchView((data.view as State["view"]) ?? "foryou");
      if (state.view === "feeds") void refreshFeeds();
      if (state.view === "wavey") {
        void ensureWaveyCards();
        scrollWavey();
      }
      return;

    case "select": {
      const id = data.id ?? "";
      state.selected = id;
      markRead(state, id);
      render();
      return;
    }

    case "like":
      if (data.id) await toggleLike(data.id);
      return;

    case "thread":
      if (data.id) await openThread(data.id);
      return;

    case "thread-back":
      state.view = threadReturn;
      state.thread = null;
      render();
      return;

    case "reply-to":
      if (!state.identity) {
        state.modal = "key-new";
        state.modalData = {};
      } else {
        state.modal = "reply";
        state.modalData = { id: data.id ?? "" };
      }
      render();
      return;

    case "draft-post": {
      const d = state.agentDrafts.find((x) => x.id === data.id);
      if (!d) return;
      if (!state.identity) {
        state.modal = "key-new";
        state.modalData = {};
        render();
        return;
      }
      const parent = d.reply_to ? state.posts.get(d.reply_to) : undefined;
      await post(d.text, parent);
      await dropAgentDraft(d.id);
      return;
    }

    case "draft-edit": {
      const d = state.agentDrafts.find((x) => x.id === data.id);
      if (!d) return;
      if (d.reply_to && state.posts.has(d.reply_to)) {
        state.modal = "reply";
        state.modalData = { id: d.reply_to, text: d.text };
      } else {
        composer = d.text;
        if (!["global", "foryou", "following"].includes(state.view)) state.view = "foryou";
      }
      await dropAgentDraft(d.id);
      return;
    }

    case "draft-discard":
      if (data.id) await dropAgentDraft(data.id);
      return;

    case "more":
      listLimit += PAGE;
      render();
      return;

    case "refresh":
      if (!state.loading) void connectAndLoad();
      return;

    case "open-chat":
      setOpenChat(data.id ?? null);
      render();
      scrollChatToEnd();
      scheduleStatusWrite();
      return;

    case "close-chat":
      setOpenChat(null);
      render();
      return;

    case "send-chat": {
      const text = value("chat-text");
      if (!text || !data.id) return;
      const ta = document.getElementById("chat-text") as HTMLTextAreaElement | null;
      if (ta) ta.value = "";
      await sendChat(data.id, text);
      render();
      scrollChatToEnd();
      return;
    }

    case "chat-add-person":
      state.modalData = { ...state.modalData, count: String(Math.min(7, Number(state.modalData.count ?? 1) + 1)) };
      render();
      return;

    case "publish-chat-key": {
      if (state.modalData.keyBusy) return;
      state.modalData = { ...state.modalData, keyBusy: "1" };
      setStatus("publishing your chat key and checking the relays…");
      render();
      const r = await publishAndCheckKey();
      state.modalData = { ...state.modalData, keyBusy: "" };
      setStatus(r.error ? r.error : r.relays > 0 ? `chat key is on ${r.relays} of ${r.total} relays${r.node ? ", including the wave relay" : ""}` : "no relay has your chat key: check the network page (relays must be up)");
      render();
      return;
    }

    case "chat-delete": {
      if (!data.id) return;
      if (state.modalData.confirmDelete !== data.id) {
        state.modalData = { ...state.modalData, confirmDelete: data.id };
        render();
        return;
      }
      state.modalData = {};
      await deleteChat(data.id);
      setStatus("chat deleted from this computer");
      render();
      return;
    }

    case "chat-reinvite": {
      if (!data.id) return;
      setStatus("resending invites…");
      render();
      setStatus(await reinvite(data.id));
      render();
      return;
    }

    case "copy-npub": {
      const me = selfPubkey(state);
      if (!me) return;
      const text = npubOf(me);
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { ok = document.execCommand("copy"); } catch { ok = false; }
        ta.remove();
      }
      setStatus(ok ? "your npub is copied. paste it to the person you want to chat with." : `your npub: ${text}`);
      render();
      return;
    }

    case "create-chat": {
      if (state.modalData.creating) return;
      const members = Array.from({ length: 7 }, (_, i) => value(`chat-m${i + 1}`)).filter(Boolean);
      state.modalData = { ...state.modalData, creating: "1" };
      render();
      const r = await createChat(value("chat-name"), members);
      state.modalData = { ...state.modalData, creating: "" };
      if (r.error) {
        render();
        return modalError(r.error);
      }
      state.modal = null;
      state.modalData = {};
      state.view = "chats";
      setOpenChat(r.id ?? null);
      render();
      return;
    }

    case "global-scope":
      state.settings.globalScope = data.scope === "wave" ? "wave" : "all";
      saveSettings();
      render();
      return;

    case "post-to": {
      const me = selfPubkey(state);
      if (!me) return;
      const mode = (data.mode as "all" | "wave" | "some") ?? "all";
      const cur = state.settings.postTo?.[me];
      state.settings.postTo = { ...(state.settings.postTo ?? {}), [me]: { mode, relays: mode === "some" ? cur?.relays ?? [...state.settings.relays] : undefined } };
      saveSettings();
      render();
      return;
    }

    case "post-to-relay": {
      const me = selfPubkey(state);
      const url = data.url ?? "";
      if (!me || !url) return;
      const cur = state.settings.postTo?.[me] ?? { mode: "some" as const, relays: [...state.settings.relays] };
      const set = new Set(cur.relays ?? []);
      if (set.has(url)) set.delete(url);
      else set.add(url);
      state.settings.postTo = { ...(state.settings.postTo ?? {}), [me]: { mode: "some", relays: state.settings.relays.filter((r) => set.has(r)) } };
      saveSettings();
      render();
      return;
    }

    case "reset-foryou":
      state.settings.forYouSince = Math.floor(Date.now() / 1000);
      saveSettings();
      setStatus("for you starts fresh from your next likes");
      render();
      return;

    case "open-link":
      if (data.url) await state.host.openExternal(data.url).catch(() => undefined);
      return;

    case "modal":
      state.modal = data.modal ?? null;
      state.modalData = { ...data };
      render();
      return;

    case "wavey-topic":
      if (data.topic) await askWavey(data.topic);
      return;

    case "wavey-ask":
      await askWavey();
      return;

    case "close-modal":
    case "overlay":
      state.modal = null;
      state.modalData = {};
      render();
      return;

    case "consent-continue": {
      const box = document.getElementById("consent-ok") as HTMLInputElement | null;
      if (!box?.checked) return modalError("tick “I understand” to continue.");
      state.settings.consent = true;
      saveSettings();
      state.modal = selfPubkey(state) ? null : "key-new";
      void connectAndLoad();
      render();
      return;
    }

    case "create-key": {
      const name = value("key-name");
      const bio = value("key-bio");
      if (state.identity && state.settings.passphraseLock) return modalError("remove the passphrase lock (settings) to use more than one account.");
      const secret = newSecretKey();
      const identity = identityFromSecretKey(secret);
      await state.host.secrets.set(SECRET_NSEC, identity.nsec);
      await rememberAccount(identity.nsec, identity.pubkey, name);
      state.identity = identity;
      state.settings.pubkey = identity.pubkey;
      state.settings.profile = { name, about: bio };
      saveSettings();
      state.modal = "backup";
      state.modalData = { nsec: identity.nsec, fresh: "1" };
      render();
      if (name || bio) void publishProfile(name, bio);
      return;
    }

    case "import-key": {
      const input = value("import-key");
      const pass = value("import-pass");
      const secret = importSecretKey(input, pass || undefined);
      if (!secret) return modalError("that is not an nsec, ncryptsec or 64 character hex key.");
      if (state.identity && state.settings.passphraseLock) return modalError("remove the passphrase lock (settings) to use more than one account.");
      const identity = identityFromSecretKey(secret);
      await state.host.secrets.set(SECRET_NSEC, identity.nsec);
      await state.host.secrets.set(SECRET_NCRYPTSEC, null);
      await rememberAccount(identity.nsec, identity.pubkey, "");
      if (state.settings.accounts.length > 1) {
        state.modal = null;
        activateAccount(identity);
        return;
      }
      state.identity = identity;
      state.locked = false;
      state.settings.pubkey = identity.pubkey;
      state.settings.passphraseLock = false;
      saveSettings();
      state.modal = null;
      render();
      void connectAndLoad();
      return;
    }

    case "copy-nsec": {
      const nsec = String(state.modalData.nsec ?? state.identity?.nsec ?? "");
      try {
        await navigator.clipboard.writeText(nsec);
        setStatus("key copied");
      } catch {
        setStatus("could not copy; select the text instead");
      }
      return;
    }

    case "save-backup": {
      const nsec = String(state.modalData.nsec ?? "");
      const pass = value("backup-pass");
      if (!pass) return modalError("enter a passphrase for the encrypted backup.");
      try {
        const key = importSecretKey(nsec);
        if (!key) throw new Error("bad key");
        const ncryptsec = encryptSecretKey(key, pass);
        const saved = await state.host.saveFile("wave-post-backup.ncryptsec.txt", ncryptsec);
        if (saved === false) return modalError("not saved. try again, or copy the key instead.");
        setStatus("encrypted backup saved");
        const el = document.getElementById("modal-err");
        if (el) {
          el.textContent = "encrypted backup saved. press done when you're ready.";
          el.classList.add("ok");
        }
      } catch (err) {
        modalError(String(err));
      }
      return;
    }

    case "backup-done": {
      const lock = document.getElementById("backup-lock") as HTMLInputElement | null;
      const pass = value("backup-pass");
      if (lock?.checked) {
        if (!pass) return modalError("a passphrase is needed to lock the app.");
        if (state.settings.accounts.length > 1) return modalError("the passphrase lock works with one account. remove the other accounts first, or untick the lock.");
        const key = state.identity?.secretKey;
        if (key) {
          const ncryptsec = encryptSecretKey(key, pass);
          await state.host.secrets.set(SECRET_NCRYPTSEC, ncryptsec);
          await state.host.secrets.set(SECRET_NSEC, null);
          if (state.identity) await state.host.secrets.set(acctSecret(state.identity.pubkey), null);
          state.settings.passphraseLock = true;
          saveSettings();
        }
      }
      state.modal = null;
      if (state.settings.accounts.length > 1 && state.modalData.fresh !== undefined && state.identity) {
        activateAccount(state.identity);
        return;
      }
      setStatus("you're all set");
      render();
      void connectAndLoad();
      return;
    }

    case "unlock": {
      const pass = value("unlock-pass");
      const ncryptsec = await state.host.secrets.get(SECRET_NCRYPTSEC);
      if (!ncryptsec) return modalError("no locked key found.");
      try {
        const key = importSecretKey(ncryptsec, pass);
        if (!key) throw new Error("wrong passphrase");
        const identity = identityFromSecretKey(key);
        state.identity = identity;
        state.settings.pubkey = identity.pubkey;
        state.locked = false;
        state.modal = null;
        render();
        void connectAndLoad();
      } catch {
        modalError("wrong passphrase.");
      }
      return;
    }

    case "save-relay": {
      const url = normalizeRelayUrl(value("relay-url"));
      if (!url) return modalError("that is not a wss:// or ws:// relay url.");
      const old = data.url;
      if (old) {
        state.settings.relays = state.settings.relays.map((r) => (r === old ? url : r));
      } else if (!state.settings.relays.includes(url)) {
        state.settings.relays.push(url);
      }
      state.relayStatus.set(url, false);
      saveSettings();
      pool.setRelays(currentRelays());
      state.modal = null;
      render();
      return;
    }

    case "add-account":
      if (state.settings.passphraseLock) {
        setStatus("remove the passphrase lock to use more than one account");
        render();
        return;
      }
      state.modal = "key-new";
      state.modalData = { adding: "1" };
      render();
      return;

    case "switch-account":
      if (data.pubkey && data.pubkey !== selfPubkey(state)) await switchAccount(data.pubkey);
      return;

    case "remove-account": {
      const pk = data.pubkey;
      if (!pk || pk === selfPubkey(state)) return;
      await state.host.secrets.set(acctSecret(pk), null);
      state.settings.accounts = state.settings.accounts.filter((a) => a.pubkey !== pk);
      saveSettings();
      setStatus("account removed from this computer");
      render();
      return;
    }

    case "remove-relay":
      if (data.url) state.settings.relays = state.settings.relays.filter((r) => r !== data.url);
      saveSettings();
      pool.setRelays(currentRelays());
      render();
      return;

    case "reset-relays":
      state.settings.relays = [...defaultSettings().relays];
      saveSettings();
      pool.setRelays(currentRelays());
      render();
      return;

    case "save-pow": {
      const n = Number(value("set-pow"));
      if (!Number.isFinite(n) || n < 0 || n > 32) return modalError("difficulty must be 0 to 32.");
      state.settings.minDifficulty = Math.floor(n);
      saveSettings();
      render();
      return;
    }

    case "toggle-everyone":
      state.settings.showEveryone = !state.settings.showEveryone;
      saveSettings();
      render();
      return;

    case "show-backup":
      state.modalData = { nsec: state.identity?.nsec ?? "" };
      state.modal = "backup";
      render();
      return;

    case "toggle-lock": {
      if (state.settings.passphraseLock) {
        state.settings.passphraseLock = false;
        await state.host.secrets.set(SECRET_NCRYPTSEC, null);
        if (state.identity) await state.host.secrets.set(SECRET_NSEC, state.identity.nsec);
        saveSettings();
        setStatus("passphrase lock removed");
      } else {
        state.modalData = { nsec: state.identity?.nsec ?? "" };
        state.modal = "backup";
      }
      render();
      return;
    }

    case "export-rss": {
      const me = selfPubkey(state);
      if (!me) return;
      const mine = [...state.posts.values()].filter((p) => p.pubkey === me).sort((a, b) => a.created_at - b.created_at);
      const atom = exportPostsAtom(mine, { title: authorName(state, me), npub: npubOf(me) });
      await state.host.saveFile("wave-post.xml", atom);
      setStatus("exported your posts as atom");
      render();
      return;
    }

    case "opml-import": {
      const text = value("opml-text");
      if (!text) return modalError("paste an opml file first.");
      const feeds = parseOpml(text);
      if (feeds.length === 0) return modalError("no feeds found in that opml.");
      for (const f of feeds) addFeed(state, f.url, f.title);
      saveSettings();
      state.modal = null;
      render();
      void refreshFeeds();
      return;
    }

    case "opml-export": {
      const opml = buildOpml(state.settings.feeds);
      await state.host.saveFile("wave-post-feeds.opml", opml);
      setStatus("exported opml");
      return;
    }

    case "add-blocklist": {
      // Accept an npub or hex pubkey.
      const pubkey = resolvePubkey(value("blocklist-key"));
      if (!pubkey) return modalError("paste an npub or a 64 character hex pubkey.");
      if (!state.settings.blocklists.includes(pubkey)) state.settings.blocklists.push(pubkey);
      saveSettings();
      state.modal = null;
      render();
      void connectAndLoad();
      return;
    }

    case "remove-blocklist":
      if (data.pubkey) state.settings.blocklists = state.settings.blocklists.filter((k) => k !== data.pubkey);
      saveSettings();
      recompute(state);
  bumpData();
      render();
      return;

    case "add-feed": {
      const url = value("feed-url");
      if (!/^https?:\/\//.test(url)) return modalError("feeds must be http(s) urls.");
      const title = value("feed-title") || new URL(url).hostname;
      addFeed(state, url, title);
      saveSettings();
      state.modal = null;
      render();
      void refreshFeeds();
      return;
    }

    case "remove-feed":
      if (data.url) removeFeed(state, data.url);
      saveSettings();
      render();
      return;

    case "refresh-feeds":
      void refreshFeeds();
      return;

    case "rss-open":
      if (data.url) await state.host.openExternal(data.url).catch(() => undefined);
      return;

    case "rss-share": {
      const title = data.title ?? "";
      const url = data.url ?? "";
      composer = limitGraphemes(`${title}${title ? " " : ""}${url}`.trim(), 280);
      state.view = "foryou";
      render();
      return;
    }

    case "save-profile": {
      const name = value("profile-name");
      const about = value("profile-bio");
      await publishProfile(name, about);
      state.modal = null;
      render();
      return;
    }

    case "send-reply": {
      const text = value("reply-text");
      const parent = state.posts.get(data.id ?? "");
      if (!parent) return modalError("that post is gone.");
      if (!text) return modalError("write a reply first.");
      await post(text, parent);
      return;
    }

    case "post":
      await post(composer);
      return;

    case "start-private": {
      const ok = await state.host.network.startPrivate();
      const status = await state.host.network.status();
      state.network = status;
      setStatus(ok ? "private route started" : "no tor or arti found on this computer");
      render();
      if (ok) void connectAndLoad();
      return;
    }

    case "set-mode": {
      const mode = data.mode === "direct" ? "direct" : "private";
      state.settings.mode = mode;
      saveSettings();
      await state.host.network.setMode(mode);
      state.network = await state.host.network.status();
      render();
      void connectAndLoad();
      return;
    }

    case "run-search": {
      state.search = value("search-text");
      state.modal = null;
      render();
      return;
    }

    case "why":
      state.modal = "why";
      render();
      return;

    case "help":
      state.modal = "help";
      render();
      return;

    case "mint-explain":
      state.modal = "mint-explain";
      render();
      return;

    case "mint-pin": {
      if (!state.host.chain.canMint || !state.host.chain.mintBadge) {
        state.modal = "mint-explain";
        render();
        return;
      }
      const post = state.posts.get(data.id ?? "");
      if (!post) return;
      const dry = await state.host.chain.mintBadge({ kind: "pin", event: post, dryRun: true });
      state.modalData = { id: post.id, fee: dry.feeTfuel };
      state.modal = "mint-pin";
      render();
      return;
    }

    case "confirm-pin": {
      const post = state.posts.get(data.id ?? "");
      if (!post || !state.host.chain.mintBadge) return;
      const res = await state.host.chain.mintBadge({ kind: "pin", event: post });
      setStatus(res.ref ? `pinned on theta: ${res.ref}` : "mint was not completed");
      state.modal = null;
      render();
      return;
    }

    case "dry-run-badge": {
      const address = value("badge-address");
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return modalError("that is not a theta wallet address.");
      const me = state.identity;
      if (!me || !state.host.chain.mintBadge) {
        state.modal = "mint-explain";
        render();
        return;
      }
      const template = { kind: NOSTR_KINDS.badgeProof, created_at: Math.floor(Date.now() / 1000), tags: [["d", "wave.post.badge"]], content: address.toLowerCase() };
      const proof = finalizeEvent(template, me.secretKey) as NostrEvent;
      const dry = await state.host.chain.mintBadge({ kind: "profile", event: proof, dryRun: true });
      state.modalData = { fee: dry.feeTfuel, proof };
      state.modal = "mint-badge-confirm";
      render();
      return;
    }

    case "confirm-badge": {
      const proof = state.modalData.proof as NostrEvent | undefined;
      if (!proof || !state.host.chain.mintBadge) return;
      const res = await state.host.chain.mintBadge({ kind: "profile", event: proof });
      setStatus(res.ref ? `theta badge minted: ${res.ref}` : "mint was not completed");
      state.modal = null;
      render();
      return;
    }

    default:
      return;
  }
}

/** Accept an npub or 64-char hex pubkey and return hex. */
function resolvePubkey(input: string): string | null {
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

async function refreshFeeds(): Promise<void> {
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

async function askWavey(question?: string): Promise<void> {
  const input = document.getElementById("wavey-q") as HTMLInputElement | null;
  const q = (question ?? input?.value ?? "").trim();
  if (!q || state.waveyBusy) return;
  if (input) input.value = "";
  state.waveyChat.push({ role: "user", content: q });
  const wavey = state.host.wavey;
  if (!wavey) {
    state.waveyChat.push({ role: "assistant", ...answerFromSources(q, allSources(state)) });
    render();
    scrollWavey();
    return;
  }
  state.waveyBusy = true;
  render();
  scrollWavey();
  try {
    const r = await wavey.ask(
      state.waveyChat.slice(-12).map((m) => ({ role: m.role, content: m.content })),
      contextFor(q, allSources(state)),
    );
    const text = r.text?.trim();
    // No AI set up in Wave desktop: answer from the sources instead of failing.
    state.waveyChat.push(text ? { role: "assistant", content: text } : { role: "assistant", ...answerFromSources(q, allSources(state)) });
  } catch {
    state.waveyChat.push({ role: "assistant", ...answerFromSources(q, allSources(state)) });
  } finally {
    state.waveyBusy = false;
    render();
    scrollWavey();
  }
}

function scrollWavey(): void {
  const el = document.querySelector(".wv-chat");
  if (el) el.scrollTop = el.scrollHeight;
  (document.getElementById("wavey-q") as HTMLInputElement | null)?.focus();
}

let waveyLoading = false;
let waveyFresh = false;
async function ensureWaveyCards(): Promise<void> {
  if (waveyLoading || waveyFresh) return;
  // Built-in copy first (checked against Theta at build time), so Wavey works instantly and offline.
  if (!state.waveyCards) state.waveyCards = bundledWaveyCards();
  waveyLoading = true;
  try {
    const cards = await loadWaveyCards((ref) => state.host.chain.readCard(ref), state.host.store);
    if (cards.length) state.waveyCards = cards;
    waveyFresh = true;
    state.waveyCardsNote = "";
  } catch {
    state.waveyCardsNote = "using wavey's built-in cards; newer ones load when theta is reachable";
  } finally {
    waveyLoading = false;
    if (state.view === "wavey") render();
  }
}

/* ---------- relay watchdog ----------
   Tor/arti can take a minute to bootstrap on first run, and relays drop. Every 15 s: refresh the
   route status, and if the route is usable but no relay is connected, connect and load again. */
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

function moveSelection(delta: number): void {
  const posts = visiblePosts(state);
  if (posts.length === 0) return;
  const index = posts.findIndex((p) => p.id === state.selected);
  const next = Math.min(posts.length - 1, Math.max(0, (index === -1 ? 0 : index + delta)));
  const post = posts[next];
  if (!post) return;
  state.selected = post.id;
  markRead(state, post.id);
  render();
  const el = document.querySelector(`[data-id="${post.id}"]`);
  if (el instanceof HTMLElement) el.scrollIntoView({ block: "nearest" });
}

let gPressed = false;

function onKeyDown(ev: KeyboardEvent): void {
  const target = ev.target as HTMLElement | null;
  const typing = !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);

  if (ev.key === "Escape") {
    if (state.modal && modalIsSticky()) return;
    if (state.modal) {
      state.modal = null;
      state.modalData = {};
    } else if (state.search) {
      state.search = "";
    } else if (state.view === "thread" && !typing) {
      state.view = threadReturn;
      state.thread = null;
    } else if (typing) {
      (target as HTMLElement).blur();
    }
    render();
    return;
  }

  if (typing) {
    if (target?.id === "composer-text") {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void post(composer);
      }
    }
    if (target?.id === "chat-text" && ev.key === "Enter" && !ev.shiftKey) {
      ev.preventDefault();
      const button = document.querySelector('[data-action="send-chat"]');
      if (button instanceof HTMLElement) void handleAction("send-chat", button);
    }
    if (target?.id === "wavey-q" && ev.key === "Enter") {
      ev.preventDefault();
      void askWavey();
    }
    if (target?.id === "reply-text" && ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      const button = document.querySelector('[data-action="send-reply"]');
      if (button instanceof HTMLElement) void handleAction("send-reply", button);
    }
    return;
  }

  if (ev.key === "g") {
    gPressed = true;
    window.setTimeout(() => (gPressed = false), 900);
    return;
  }

  if (gPressed) {
    gPressed = false;
    const map: Record<string, State["view"]> = { g: "global", e: "global", h: "foryou", f: "following", m: "mentions", c: "chats", r: "feeds", p: "profile", n: "network" };
    const view = map[ev.key];
    if (view) {
      state.view = view;
      render();
      if (view === "feeds") void refreshFeeds();
      return;
    }
  }

  switch (ev.key) {
    case "w":
      state.view = "wavey";
      state.modal = null;
      render();
      void ensureWaveyCards();
      scrollWavey();
      return;
    case "j":
      ev.preventDefault();
      moveSelection(1);
      return;
    case "k":
      ev.preventDefault();
      moveSelection(-1);
      return;
    case "n": {
      ev.preventDefault();
      const ta = document.getElementById("composer-text") as HTMLTextAreaElement | null;
      if (ta) ta.focus();
      else {
        state.view = "foryou";
        render();
      }
      return;
    }
    case "r": {
      if (!state.selected) return;
      state.modal = "reply";
      state.modalData = { id: state.selected };
      render();
      return;
    }
    case "l":
      if (state.selected) void toggleLike(state.selected);
      return;
    case "Enter":
      if (state.selected) void openThread(state.selected);
      return;
    case "m": {
      const post = state.selected ? state.posts.get(state.selected) : null;
      if (post) void muteAuthor(post.pubkey);
      return;
    }
    case ".":
      if (!state.loading) void connectAndLoad();
      return;
    case "/": {
      state.search = "";
      state.modal = "search";
      render();
      return;
    }
    case "a":
      state.modal = "relay-add";
      state.modalData = {};
      render();
      return;
    case "?":
      state.modal = "help";
      render();
      return;
    case ",":
      state.view = "settings";
      render();
      return;
    default:
      return;
  }
}

async function muteAuthor(pubkey: string): Promise<void> {
  state.settings.muted = [...new Set([...state.settings.muted, pubkey])];
  state.muted.add(pubkey);
  saveSettings();
  const me = state.identity;
  if (me) {
    const tags = [...state.muted].map((p) => ["p", p]);
    const template = { kind: NOSTR_KINDS.mute, created_at: Math.floor(Date.now() / 1000), tags, content: "" };
    const ev = finalizeEvent(template, me.secretKey) as NostrEvent;
    ingestEvent(state, ev);
    await publish(ev);
  }
  setStatus("muted");
  render();
}

/* ---------- boot ---------- */

async function boot(): Promise<void> {
  const host = mountHost();
  const settings = await loadSettings(host);
  state = createState(host, settings);
  initChats({
    state: () => state,
    pool: () => pool,
    secret: () => (state.identity?.secretKey?.length === 32 ? state.identity.secretKey : null),
    sign: async (t) => {
      const me = state.identity;
      if (!me) throw new Error("sign in first");
      return finalizeEvent(t, me.secretKey) as NostrEvent;
    },
    repaint: () => { scheduleStatusWrite(); scheduleRepaint(); },
    status: (t) => { setStatus(t); render(); },
    relive: () => startLive(),
    resolve: (x) => resolvePubkey(x),
  });
  pool = new RelayPool(settings.relays);
  badges = new BadgeVerifier((ref) => host.chain.readCard(ref));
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
  root.addEventListener(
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

