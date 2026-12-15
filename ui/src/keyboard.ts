// Keyboard shortcuts, selection and Wavey questions (its own minted section; reads shared app pieces through appctx).



import { handleAction } from "./actions";
import { app } from "./appctx";
import { CHATS_AVAILABLE } from "./chats";



import { NOSTR_KINDS } from "./config";
import {
  ingestEvent,
  visiblePosts,
  markRead,
  type State,
  } from "./state";
















import { bundledWaveyCards } from "./ui/wavey";
import { answerFromSources, contextFor, loadWaveyCards, allSources } from "./ui/wavey";


import type * as Main from "./main";
const A = () => app as unknown as typeof Main;
import { threadReturn, openThread, toggleLike } from "./engage";

export async function askWavey(question?: string): Promise<void> {
  const { render, state } = A();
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

export function scrollWavey(): void {
  const el = document.querySelector(".wv-chat");
  if (el) el.scrollTop = el.scrollHeight;
  (document.getElementById("wavey-q") as HTMLInputElement | null)?.focus();
}

export let waveyLoading = false;
export let waveyFresh = false;
export async function ensureWaveyCards(): Promise<void> {
  const { render, state } = A();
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
export function moveSelection(delta: number): void {
  const { render, state } = A();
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

export let gPressed = false;

export function onKeyDown(ev: KeyboardEvent): void {
  const { connectAndLoad, modalIsSticky, refreshFeeds, render, state } = A();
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
    if (target?.id === "A().getComposer()-text") {
      if (ev.key === "Enter" && !ev.shiftKey) {
        ev.preventDefault();
        void A().post(A().getComposer());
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

  if (gPressed) {
    gPressed = false;
    const map: Record<string, State["view"]> = { g: "global", e: "global", h: "foryou", f: "following", m: "mentions", c: "chats", r: "feeds", p: "profile", n: "network" };
    const view = map[ev.key];
    if (view && (view !== "chats" || CHATS_AVAILABLE)) {
      state.view = view;
      render();
      if (view === "feeds") void refreshFeeds();
      return;
    }
  }
  if (ev.key === "g") {
    gPressed = true;
    window.setTimeout(() => (gPressed = false), 900);
    return;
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
      const ta = document.getElementById("A().getComposer()-text") as HTMLTextAreaElement | null;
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

export async function muteAuthor(pubkey: string): Promise<void> {
  const { publish, render, saveSettings, setStatus, signTemplate, state } = A();
  state.settings.muted = [...new Set([...state.settings.muted, pubkey])];
  state.muted.add(pubkey);
  saveSettings();
  const me = state.identity;
  if (me) {
    const tags = [...state.muted].map((p) => ["p", p]);
    const template = { kind: NOSTR_KINDS.mute, created_at: Math.floor(Date.now() / 1000), tags, content: "" };
    const ev = await signTemplate(template);
    ingestEvent(state, ev);
    await publish(ev);
  }
  setStatus("muted");
  render();
}


/** Shares what actions.ts needs (see appctx.ts). state, pool and threadReturn change, so they're getters. */
