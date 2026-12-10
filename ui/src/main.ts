// Wave Post entry point. Wires the Host to the state machine and the screens.
// All OS access goes through the Host interface (SPEC 2); this file never touches
// localStorage, the network or the chain directly.
import "./styles.css";
import type { Host, NostrEvent } from "./host/types";
import { createWebHost } from "./host/web";
import { createTauriHost, isTauri } from "./host/tauri";
import { defaultSettings, type Settings, FEED_LIMIT, FEED_WINDOW_SECONDS, NOSTR_KINDS, RSS_REFRESH_MS } from "./config";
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
} from "./state";
import { RelayPool } from "./lib/relays";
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
import { GUIDE_TEXT, renderWavey, searchGuide } from "./ui/wavey";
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
  return merged;
}

/* ---------- rendering ---------- */

function render(): void {
  const view = state.view;
  const listViews = view === "home" || view === "following" || view === "mentions" || view === "everyone" || view === "profile";
  let body: string;
  if (view === "feeds") body = renderRssList(state);
  else if (view === "settings") body = renderSettings(state);
  else if (view === "network") body = renderNetwork(state);
  else if (view === "wavey") body = renderWavey(state);
  else {
    const posts = visiblePosts(state);
    body = posts.length
      ? posts.map((p) => renderPost(state, p, p.id === state.selected)).join("")
      : `<div class="empty">${emptyText(view)}</div>`;
  }
  const canCompose = listViews && !!selfPubkey(state);
  const kept = keepFields();
  root.innerHTML = `
    <div class="win">
      <aside class="rail">${renderRail(state)}</aside>
      <section class="main">
        <div class="main-head">${renderHead(state)}</div>
        ${canCompose ? composerHtml() : ""}
        <div class="main-body" id="list">${body}</div>
      </section>
      <aside class="right">${renderRight(state)}</aside>
      <footer class="foot">${renderFooter(state)}</footer>
    </div>
    <div id="modal-root">${renderModal(state)}</div>`;
  const ta = document.getElementById("composer-text") as HTMLTextAreaElement | null;
  if (ta) {
    ta.value = composer;
    if (!kept.focusId || kept.focusId === "composer-text") {
      ta.focus();
      ta.setSelectionRange(composer.length, composer.length);
    }
  }
  restoreFields(kept);
}

/* The whole screen is re-rendered on every update (relay status, the 15 s watchdog, new posts).
   Without this, whatever someone was typing in a dialog or field vanished on the next repaint. */
type KeptFields = { values: Map<string, string | boolean>; focusId: string | null; sel: [number, number] | null };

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
  return { values, focusId, sel };
}

function restoreFields(kept: KeptFields): void {
  for (const [id, v] of kept.values) {
    const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
    if (!el) continue;
    if (typeof v === "boolean" && el instanceof HTMLInputElement) el.checked = v;
    else if (typeof v === "string") el.value = v;
  }
  if (kept.focusId && kept.focusId !== "composer-text") {
    const el = document.getElementById(kept.focusId) as HTMLInputElement | HTMLTextAreaElement | null;
    if (el) {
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
  if (view === "following") return "no posts yet. follow people from a profile, or open home.";
  if (view === "mentions") return "no mentions yet.";
  if (view === "everyone") return "nothing yet. the firehose only shows what the relays return.";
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
    if (key) state.identity = identityFromSecretKey(key);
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
  const mode = state.network.mode;
  if (mode === "private" && !state.network.privateReady) {
    state.loading = false;
    setStatus("private route is off");
    render();
    return;
  }
  state.loading = true;
  render();
  pool.setRelays(currentRelays());
  await pool.warmup(6000);
  relayStatusRefresh();
  render();

  const me = selfPubkey(state);
  const filters: Filter[] = [
    { kinds: [NOSTR_KINDS.post], limit: FEED_LIMIT, since: Math.floor(Date.now() / 1000) - FEED_WINDOW_SECONDS },
    { kinds: [NOSTR_KINDS.profile], limit: 300 },
    { kinds: [NOSTR_KINDS.follows], limit: 100 },
    { kinds: [NOSTR_KINDS.mute], limit: 100 },
    { kinds: [NOSTR_KINDS.label], limit: 200, "#L": ["wave.post"] },
  ];
  if (me) filters.push({ kinds: [NOSTR_KINDS.post], authors: [me], limit: 100 });
  const events = await pool.fetch(filters, {
    timeoutMs: 8000,
    onEvent: (ev) => {
      if (ingestEvent(state, ev)) scheduleRepaint();
    },
  });
  for (const ev of events) ingestEvent(state, ev);
  recompute(state);
  state.loading = false;
  relayStatusRefresh();
  render();
  void verifyBadges();
}

let repaintTimer: number | null = null;
function scheduleRepaint(): void {
  if (repaintTimer !== null) return;
  repaintTimer = window.setTimeout(() => {
    repaintTimer = null;
    recompute(state);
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
  const results = await pool.publish(event);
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
      tags: parent ? replyTags(parent) : [],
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
      state.view = (data.view as State["view"]) ?? "home";
      state.selected = null;
      state.modal = null;
      render();
      if (state.view === "feeds") void refreshFeeds();
      return;

    case "select": {
      const id = data.id ?? "";
      state.selected = id;
      markRead(state, id);
      render();
      return;
    }

    case "open-link":
      if (data.url) await state.host.openExternal(data.url).catch(() => undefined);
      return;

    case "modal":
      state.modal = data.modal ?? null;
      state.modalData = { ...data };
      render();
      return;

    case "wavey-topic":
      state.waveyTopic = data.topic ?? null;
      render();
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
      const secret = newSecretKey();
      const identity = identityFromSecretKey(secret);
      await state.host.secrets.set(SECRET_NSEC, identity.nsec);
      state.identity = identity;
      state.settings.pubkey = identity.pubkey;
      state.settings.profile = { name, about: bio };
      saveSettings();
      state.modal = "backup";
      state.modalData = { nsec: identity.nsec };
      render();
      if (name || bio) void publishProfile(name, bio);
      return;
    }

    case "import-key": {
      const input = value("import-key");
      const pass = value("import-pass");
      const secret = importSecretKey(input, pass || undefined);
      if (!secret) return modalError("that is not an nsec, ncryptsec or 64 character hex key.");
      const identity = identityFromSecretKey(secret);
      await state.host.secrets.set(SECRET_NSEC, identity.nsec);
      await state.host.secrets.set(SECRET_NCRYPTSEC, null);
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
        await state.host.saveFile("wave-post-backup.ncryptsec.txt", ncryptsec);
        setStatus("encrypted backup saved");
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
        const key = state.identity?.secretKey;
        if (key) {
          const ncryptsec = encryptSecretKey(key, pass);
          await state.host.secrets.set(SECRET_NCRYPTSEC, ncryptsec);
          await state.host.secrets.set(SECRET_NSEC, null);
          state.settings.passphraseLock = true;
          saveSettings();
        }
      }
      state.modal = null;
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
      if (!state.settings.showEveryone && state.view === "everyone") state.view = "home";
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
      state.view = "home";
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

async function askWavey(): Promise<void> {
  const input = document.getElementById("wavey-q") as HTMLInputElement | null;
  const q = (input?.value ?? "").trim();
  if (!q || state.waveyBusy) return;
  const wavey = state.host.wavey;
  if (!wavey) {
    const hits = searchGuide(q);
    state.waveyTopic = hits[0]?.title ?? null;
    if (!hits.length) setStatus("nothing in the guide matches that. try other words or pick a topic.");
    render();
    return;
  }
  state.waveyChat.push({ role: "user", content: q });
  state.waveyBusy = true;
  render();
  try {
    const r = await wavey.ask(state.waveyChat.slice(-12), GUIDE_TEXT);
    state.waveyChat.push({ role: "assistant", content: r.text?.trim() || r.error || "wavey couldn't answer that right now." });
  } catch {
    state.waveyChat.push({ role: "assistant", content: "wavey couldn't answer that right now." });
  } finally {
    state.waveyBusy = false;
    render();
  }
}

/* ---------- relay watchdog ----------
   Tor/arti can take a minute to bootstrap on first run, and relays drop. Every 15 s: refresh the
   route status, and if the route is usable but no relay is connected, connect and load again. */
let watchdogTimer: number | null = null;
let watchdogBusy = false;
function startRelayWatchdog(): void {
  if (watchdogTimer !== null) return;
  watchdogTimer = window.setInterval(async () => {
    if (watchdogBusy || !state.settings.consent || state.locked) return;
    watchdogBusy = true;
    try {
      const before = state.network.privateReady;
      state.network = await state.host.network.status().catch(() => state.network);
      relayStatusRefresh();
      const anyUp = [...state.relayStatus.values()].some(Boolean);
      const usable = state.network.mode === "direct" || state.network.privateReady;
      if (usable && (!anyUp || !before)) await connectAndLoad();
      else render();
    } finally {
      watchdogBusy = false;
    }
  }, 15_000);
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
    if (state.modal) {
      state.modal = null;
      state.modalData = {};
    } else if (state.search) {
      state.search = "";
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
    const map: Record<string, State["view"]> = { h: "home", f: "following", m: "mentions", r: "feeds", p: "profile", n: "network", e: "everyone" };
    const view = map[ev.key];
    if (view && (view !== "everyone" || state.settings.showEveryone)) {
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
      (document.getElementById("wavey-q") as HTMLInputElement | null)?.focus();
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
        state.view = "home";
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
    case "m": {
      const post = state.selected ? state.posts.get(state.selected) : null;
      if (post) void muteAuthor(post.pubkey);
      return;
    }
    case "/": {
      state.search = "";
      state.modal = "search";
      render();
      return;
    }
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
  pool = new RelayPool(settings.relays);
  badges = new BadgeVerifier((ref) => host.chain.readCard(ref));
  state.network = await host.network.status().catch(() => ({ mode: settings.mode, privateReady: false, detail: "" }));

  root = document.getElementById("app") as HTMLElement;
  root.innerHTML = '<div class="win"><section class="main"><div class="main-body"><div class="empty">starting…</div></div></section></div>';

  applyTheme(null, document.documentElement);
  host.onTheme((colors) => applyTheme(colors, document.documentElement));
  const theme = await host.theme().catch(() => null);
  if (theme) applyTheme(theme, document.documentElement);

  await loadIdentity();
  const read = await host.store.get<string[]>("read").catch(() => null);
  if (read) state.read = new Set(read);

  document.addEventListener("keydown", onKeyDown);
  root.addEventListener("click", (ev) => {
    const target = (ev.target as HTMLElement).closest("[data-action]") as HTMLElement | null;
    if (!target) return;
    const action = target.dataset.action;
    if (!action) return;
    // The overlay only closes on a click on the dimmed backdrop itself. Clicks inside the dialog
    // (into a field, on text) bubble up to it and must not close it.
    if (action === "overlay" && ev.target !== target) return;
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

