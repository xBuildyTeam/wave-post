// Full-screen views that are not the feed: settings and network (SPEC 4, 7).
import type { State } from "../state";
import { authorName, selfPubkey } from "../state";
import { escapeHtml } from "../lib/text";
import { npubOf } from "../lib/keys";
import { relayLabel } from "../lib/relayLabel";
import { WAVE_BLOCKLIST_PUBKEY, WAVE_NEWS_PUBKEY } from "../config";

function row(label: string, value: string, action = ""): string {
  const button = action ? `<button class="btn small ghost" data-action="${action}">edit</button>` : "";
  return `<div class="row"><span class="lbl">${escapeHtml(label)}</span><span class="mut">${escapeHtml(value)}</span>${button}</div>`;
}

export function renderSettings(state: State): string {
  const me = selfPubkey(state);
  const npub = me ? npubOf(me) : "no key";
  const relays = state.settings.relays
    .map(
      (url) => `
      <div class="list-row">
        <span>${escapeHtml(relayLabel(url))}</span>
        <span>
          <button class="btn small ghost" data-action="modal" data-modal="relay-edit" data-url="${escapeHtml(url)}">edit</button>
          <button class="btn small ghost" data-action="remove-relay" data-url="${escapeHtml(url)}">remove</button>
        </span>
      </div>`,
    )
    .join("");
  const accounts = state.settings.accounts
    .map((a) => {
      const active = a.pubkey === me;
      const label = a.name || authorName(state, a.pubkey) || npubOf(a.pubkey).slice(0, 14) + "…";
      return `
      <div class="list-row">
        <span>${escapeHtml(label)}${a.pubkey === WAVE_NEWS_PUBKEY && WAVE_NEWS_PUBKEY ? ' <span class="tag news">wave news</span>' : ""}</span>
        <span class="mut">${escapeHtml(npubOf(a.pubkey).slice(0, 16))}…</span>
        <span>${active ? '<span class="mut">active</span>' : `<button class="btn small ghost" data-action="switch-account" data-pubkey="${a.pubkey}">switch</button> <button class="btn small ghost" data-action="remove-account" data-pubkey="${a.pubkey}">remove</button>`}</span>
      </div>`;
    })
    .join("");
  const feeds = state.settings.feeds
    .map(
      (f) => `
      <div class="list-row">
        <span>${escapeHtml(f.title)}</span>
        <span class="mut">${escapeHtml(f.url)}</span>
        <button class="btn small ghost" data-action="remove-feed" data-url="${escapeHtml(f.url)}">remove</button>
      </div>`,
    )
    .join("");
  const blocklists = state.settings.blocklists
    .map(
      (k) => `
      <div class="list-row">
        <span>${escapeHtml(npubOf(k).slice(0, 16))}…</span>
        <button class="btn small ghost" data-action="remove-blocklist" data-pubkey="${escapeHtml(k)}">remove</button>
      </div>`,
    )
    .join("");

  return `
    <div class="box">
      <h4>account</h4>
      ${row("npub", npub)}
      ${row("name", me ? authorName(state, me) : "—")}
      <div class="row"><span class="lbl">key</span><span class="mut">${state.host.accounts ? "kept by wave in your system keychain" : state.settings.passphraseLock ? "locked with a passphrase (ncryptsec)" : "nsec in the host secret store"}</span></div>
      <div class="row" style="margin-top:6px;gap:8px">
        <button class="btn small ghost" data-action="modal" data-modal="profile-edit">edit profile</button>
        <button class="btn small ghost" data-action="show-backup">back up key</button>
        ${state.host.accounts ? "" : `<button class="btn small ghost" data-action="toggle-lock">${state.settings.passphraseLock ? "remove passphrase lock" : "add passphrase lock"}</button>`}
        ${state.host.kind === "wave-dapp" ? "" : '<button class="btn small ghost" data-action="modal" data-modal="mint-badge">theta badge</button>'}
      </div>
    </div>

    <div class="box">
      <h4>accounts on this computer</h4>
      ${accounts || '<div class="row"><span class="mut">just this one</span></div>'}
      <div class="row" style="margin-top:6px"><button class="btn small ghost" data-action="add-account">add account</button></div>
    </div>

    ${renderPostTo(state)}

    <div class="box">
      <h4>relays</h4>
      ${relays || '<div class="row"><span class="mut">no relays</span></div>'}
      <div class="row" style="margin-top:6px;gap:8px">
        <button class="btn small ghost" data-action="modal" data-modal="relay-add">add relay</button>
        <button class="btn small ghost" data-action="reset-relays">reset to defaults</button>
      </div>
    </div>

    <div class="box">
      <h4>spam</h4>
      <div class="row"><span class="lbl">minimum proof of work for strangers</span>
        <input type="text" id="set-pow" value="${state.settings.minDifficulty}" style="width:60px;border:1px solid var(--border);background:var(--bg-dark);padding:2px 6px" />
        <button class="btn small ghost" data-action="save-pow">save</button>
      </div>
      <div class="row"><span class="lbl">for you learns from your likes and replies, on this computer only</span>
        <button class="btn small ghost" data-action="reset-foryou">reset my feed</button>
      </div>
      <div class="row" style="display:none"><span class="lbl">everyone tab</span>
        <button class="btn small ghost" data-action="toggle-everyone">${state.settings.showEveryone ? "on" : "off"}</button>
      </div>
      <div class="row"><span class="lbl">my posts are mined to difficulty 16</span><span class="mut">nip-13</span></div>
    </div>

    <div class="box">
      <h4>block lists</h4>
      <p class="hint">kind 10000 lists from other keys. ${WAVE_BLOCKLIST_PUBKEY ? "the wave list is included by default." : "wave has no list key yet, so this is empty by default."}</p>
      ${blocklists || '<div class="row"><span class="mut">none</span></div>'}
      <div class="field" style="margin-top:8px"><input type="text" id="blocklist-key" placeholder="npub or hex key of a block list" /></div>
      <button class="btn small ghost" data-action="add-blocklist">add block list</button>
    </div>

    <div class="box">
      <h4>feeds · rss</h4>
      ${feeds || '<div class="row"><span class="mut">none yet</span></div>'}
      <div class="row" style="margin-top:6px;gap:8px;flex-wrap:wrap">
        <button class="btn small ghost" data-action="modal" data-modal="feed-add">add feed</button>
        <button class="btn small ghost" data-action="modal" data-modal="opml-import">import opml</button>
        <button class="btn small ghost" data-action="opml-export">export opml</button>
        <button class="btn small ghost" data-action="export-rss">my posts as rss</button>
      </div>
    </div>

    <div class="box">
      <h4>network</h4>
      <div class="row"><span class="lbl">mode</span><span class="${state.network.mode === "private" ? "ok" : "warn"}">${state.network.mode}</span></div>
      <div class="row"><span class="lbl">private route</span><span class="mut">${escapeHtml(state.network.detail)}</span></div>
      <div class="row" style="margin-top:6px"><button class="btn small ghost" data-action="view" data-view="network">open network</button></div>
    </div>

    <div class="box">
      <h4>about</h4>
      <div class="row"><span class="lbl">wave | post</span><span class="mut">v1 · ui 0.1.0</span></div>
      <div class="row"><span class="lbl">host</span><span class="mut">${escapeHtml(state.host.kind)}</span></div>
      <div class="row"><span class="lbl">minting</span><span class="mut">${state.host.chain.canMint ? "available" : "mint inside wave desktop"}</span></div>
      <div class="row"><span class="lbl">spec</span><span class="mut">SPEC.md</span></div>
    </div>`;
}

export function renderNetwork(state: State): string {
  const relays = state.settings.relays
    .map((url) => {
      const up = state.relayStatus.get(url);
      return `<div class="row"><span class="lbl">${escapeHtml(relayLabel(url))}</span><span class="${up ? "ok" : "bad"}">${up ? "● up" : "● down"}</span></div>`;
    })
    .join("");
  const privateOn = state.network.mode === "private" && state.network.privateReady;
  const banner = privateOn
    ? `<p class="ok">private route on. relays and feeds see the route, not you.</p>`
    : `<p class="warn">Private route is off. Start it, or connect directly (relays will see your IP).</p>`;
  return `
    <div class="box">
      <h4>private route</h4>
      ${banner}
      <div class="row"><span class="lbl">mode</span><span class="${privateOn ? "ok" : "warn"}">${state.settings.mode}</span></div>
      <div class="row"><span class="lbl">tor</span><span class="mut">${escapeHtml(state.network.detail)}</span></div>
      <div class="row" style="margin-top:8px;gap:8px">
        <button class="btn small ghost" data-action="start-private">start private route</button>
        <button class="btn small ghost" data-action="set-mode" data-mode="private">use private</button>
        <button class="btn small ghost" data-action="set-mode" data-mode="direct">connect directly</button>
      </div>
      <p class="hint">direct mode is remembered. every relay you connect to will see your ip address.</p>
    </div>
    <div class="box">
      <h4>relays</h4>
      ${relays || '<div class="row"><span class="mut">no relays</span></div>'}
      <p class="hint">relays are shown by host name. full urls are only in settings &gt; relays &gt; edit.</p>
    </div>
    <div class="box">
      <h4>what leaves this computer</h4>
      <ul class="hint" style="margin-left:16px">
        <li>signed posts, follows, mutes and reports you publish</li>
        <li>subscription filters for the feeds you open</li>
        <li>rss fetches through the same route</li>
      </ul>
      <p class="hint">no analytics, no images, no previews, no ip addresses shown anywhere.</p>
    </div>`;
}

/** Where the signed-in account posts. */
function renderPostTo(state: State): string {
  const me = selfPubkey(state);
  if (!me) return "";
  const pref = state.settings.postTo?.[me] ?? { mode: "all" as const };
  const opt = (mode: string, label: string) => `<button class="btn small${pref.mode === mode ? "" : " ghost"}" data-action="post-to" data-mode="${mode}">${label}</button>`;
  const picked = new Set(pref.relays ?? []);
  const list =
    pref.mode === "some"
      ? state.settings.relays
          .map((url) => `<div class="row"><span>${escapeHtml(relayLabel(url))}</span><button class="btn small ghost" data-action="post-to-relay" data-url="${escapeHtml(url)}">${picked.has(url) ? "✓ on" : "off"}</button></div>`)
          .join("")
      : "";
  const note =
    pref.mode === "wave"
      ? "only the wave relay. people need the private route and the A7 online to see these posts."
      : pref.mode === "some"
        ? "only the relays switched on below."
        : "every relay in your list.";
  return `
    <div class="box">
      <h4>${escapeHtml(authorName(state, me))} posts to</h4>
      <div class="row" style="gap:8px">${opt("all", "all relays")}${opt("some", "picked relays")}${opt("wave", "wave relay only")}</div>
      <div class="row"><span class="mut">${note}</span></div>
      ${list}
    </div>`;
}
