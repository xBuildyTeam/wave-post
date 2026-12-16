// HTML rendering. Everything is escaped; posts render as plain text with clickable links
// that go through host.openExternal (SPEC 3). No remote images or previews anywhere.
import { CHATS_AVAILABLE, unreadTotal } from "../chats";
import { WAVE_NEWS_PUBKEY } from "../config";
import type { Post, State } from "../state";
import { authorName, isFollowing, selfPubkey, myLikeOf, threadOf } from "../state";
import { relayLabel } from "../lib/relayLabel";
import { escapeHtml, findLinks, relativeTime, countGraphemes } from "../lib/text";
import { npubOf } from "../lib/keys";

/** Escape the text, then turn http(s) links into anchors that ask the host to open them. */
export function contentHtml(text: string): string {
  const links = findLinks(text);
  if (links.length === 0) return escapeHtml(text);
  let out = "";
  let cursor = 0;
  for (const link of links) {
    out += escapeHtml(text.slice(cursor, link.start));
    out += `<a data-action="open-link" data-url="${escapeHtml(link.url)}" title="open in browser">${escapeHtml(link.url)}</a>`;
    cursor = link.end;
  }
  out += escapeHtml(text.slice(cursor));
  return out;
}

const NAV: Array<{ view: State["view"]; label: string; keys: string }> = [
  { view: "global", label: "global", keys: "g g" },
  { view: "foryou", label: "for you", keys: "g h" },
  { view: "following", label: "following", keys: "g f" },
  { view: "mentions", label: "mentions", keys: "g m" },
  { view: "chats", label: "chats", keys: "g c" },
  { view: "feeds", label: "feeds (rss)", keys: "g r" },
  { view: "profile", label: "profile", keys: "g p" },
  { view: "network", label: "network", keys: "g n" },
  { view: "settings", label: "settings", keys: "," },
  { view: "wavey", label: "wavey · help", keys: "w" },
  { view: "about", label: "about wave", keys: "" },
];

export function renderRail(state: State): string {
  const me = selfPubkey(state);
  const chatsUnread = unreadTotal(me);
  const items = NAV.filter((item) => item.view !== "chats" || CHATS_AVAILABLE).map((item) => {
    const on = state.view === item.view ? " on" : "";
    const badge = item.view === "chats" && chatsUnread ? `<span class="badge">${chatsUnread}</span>` : "";
    return `<button class="nav-item${on}" data-action="view" data-view="${item.view}">${item.label}${badge}${item.keys ? ` <kbd>${item.keys}</kbd>` : ""}</button>`;
  }).join("");
  const name = me
    ? state.profiles.get(me)?.name || (state.settings.pubkey === me ? state.settings.profile?.name : "") || state.settings.accounts.find((a) => a.pubkey === me)?.name || authorName(state, me)
    : "not signed in";
  const npub = me ? npubOf(me) : "";
  const route =
    state.network.mode === "private"
      ? `<b>● private route ${state.network.privateReady ? "on" : "off"}</b>`
      : `<span class="warn">● direct, relays see you</span>`;
  return `
    <div class="logo">wave <span class="pipe">|</span> post<small>public notes, no servers</small></div>
    <div class="nav">${items}</div>
    <div class="me">
      signed in as<br />
      <span class="name">${escapeHtml(name)}</span><br />
      ${npub ? `${escapeHtml(npub.slice(0, 10))}…${escapeHtml(npub.slice(-6))} <button class="btn tiny ghost" data-action="copy-npub" title="copy your npub to share it">copy npub</button><br />` : `<button class="btn signin" data-action="modal" data-modal="key-new">sign in or create a key</button><br />`}
      ${route}
    </div>`;
}

export function renderHead(state: State): string {
  const titles: Record<State["view"], string> = {
    global: "global",
    foryou: "for you",
    following: "following",
    thread: "thread",
    mentions: "mentions",
    feeds: "feeds (rss)",
    profile: state.profilePubkey ? authorName(state, state.profilePubkey) : "profile",
    network: "network",
    settings: "settings",
    wavey: "wavey",
    about: "about wave",
    chats: "private chats",
  };
  const parts: string[] = [];
  if (state.view === "foryou") {
    parts.push("ranked on this computer from what you like");
  } else if (state.view === "following") {
    parts.push(`${state.follows.size} people, newest first`);
  } else if (state.view === "global") {
    const scope = state.settings.globalScope === "wave" ? "wave" : "all";
    const sw = `<span class="scope"><button class="btn small${scope === "wave" ? "" : " ghost"}" data-action="global-scope" data-scope="wave">wave</button><button class="btn small${scope === "all" ? "" : " ghost"}" data-action="global-scope" data-scope="all">all nostr</button></span>`;
    parts.push(scope === "wave" ? "posts made with wave | post" : "every public post on nostr, spam filtered locally");
    if (state.search) parts.push(`search “${state.search}”`);
    if (state.loading) parts.push(loadingText(state));
    return `<b>global</b>${sw}<span>${escapeHtml(parts.join(" · "))}</span>${refreshBtn(state)}`;
  } else if (state.view === "thread") {
    parts.push("esc to go back");
  } else if (state.view === "feeds") {
    parts.push(`${state.settings.feeds.length} feeds`);
  } else if (state.view === "profile" && state.profilePubkey) {
    const profile = state.profiles.get(state.profilePubkey);
    parts.push(isFollowing(state, state.profilePubkey) ? "following" : "not following");
    if (profile?.waveBadge) parts.push("theta badge");
  } else if (state.view === "network") {
    parts.push(state.network.mode === "private" ? "private route" : "direct");
  }
  if (state.search) parts.push(`search “${state.search}”`);
  if (state.loading) parts.push(loadingText(state));
  const feedView = ["foryou", "following", "mentions", "profile", "thread"].includes(state.view);
  return `<b>${escapeHtml(titles[state.view])}</b><span>${escapeHtml(parts.join(" · "))}</span>${feedView ? refreshBtn(state) : ""}`;
}

function loadingText(state: State): string {
  const up = state.settings.relays.filter((u) => state.relayStatus.get(u)).length;
  return up ? `loading · ${up} of ${state.settings.relays.length} relays` : "connecting…";
}

function refreshBtn(state: State): string {
  return `<button class="btn small ghost refresh" data-action="refresh" title="refresh (.)"${state.loading ? " disabled" : ""}>↻ refresh</button>`;
}

function badgeTags(state: State, post: Post): string {
  const tags: string[] = [];
  if (post.badge?.kind === "pin") {
    tags.push(`<span class="tag chain" title="${escapeHtml(post.badge.ref)}">pinned on theta</span>`);
  }
  const profile = state.profiles.get(post.pubkey);
  if (profile?.waveBadge) tags.push(`<span class="tag chain" title="${escapeHtml(profile.waveBadge)}">theta badge</span>`);
  return tags.join("");
}

export function renderPost(state: State, post: Post, selected: boolean, depth = 0): string {
  const name = authorName(state, post.pubkey);
  const npub = npubOf(post.pubkey);
  const replies = state.replies.get(post.id) ?? 0;
  const unread = !state.read.has(post.id);
  const pin = state.pins.get(post.id)?.[0];
  const pinnedBy = pin ? `<span>pinned by ${escapeHtml(pin.ref)}</span>` : "";
  const likes = state.likes.get(post.id)?.size ?? 0;
  const liked = !!myLikeOf(state, post.id);
  const why = state.view === "foryou" ? state.why.get(post.id) : undefined;
  const parent = post.replyTo && state.view !== "thread" ? state.posts.get(post.replyTo) : undefined;
  return `
    <article class="post${selected ? " sel" : ""}${depth ? " reply-d" : ""}" data-action="select" data-id="${post.id}"${depth ? ` style="margin-left:${Math.min(depth, 5) * 18}px"` : ""}>
      ${why ? `<div class="why mut">${escapeHtml(why)}</div>` : ""}
      ${post.replyTo && state.view !== "thread" ? `<div class="why mut">replying to ${escapeHtml(parent ? authorName(state, parent.pubkey) : "a post")}</div>` : ""}
      <div class="a">${escapeHtml(name)}${WAVE_NEWS_PUBKEY && post.pubkey === WAVE_NEWS_PUBKEY ? ' <span class="tag news">wave news</span>' : ""} <i>@${escapeHtml(npub.slice(5, 11))} · ${relativeTime(post.created_at)}</i>${badgeTags(state, post)}${unread ? ' <span class="mut">•</span>' : ""}</div>
      <div class="x">${contentHtml(post.content)}</div>
      <div class="f">
        <button class="act${liked ? " on" : ""}" data-action="like" data-id="${post.id}" title="like (l)">👍 ${likes || ""}</button>
        <button class="act" data-action="thread" data-id="${post.id}" title="open thread (enter)">💬 ${replies || ""}</button>
        <button class="act" data-action="reply-to" data-id="${post.id}" title="reply (r)">reply</button>
        <span>mute <b>m</b></span>
        <span>pow ${post.pow}</span>
        ${pinnedBy}
      </div>
    </article>`;
}

export function renderRssList(state: State): string {
  const feeds = [...state.feeds.values()];
  if (feeds.length === 0) {
    return `<div class="empty">no feeds yet. add an rss, atom or json feed in settings, or import an opml file.<br /><button class="btn small" data-action="modal" data-modal="feed-add">add a feed</button></div>`;
  }
  const blocks = feeds.map((feed) => {
    const items = feed.items
      .slice(0, 30)
      .map(
        (item) => `
        <article class="post">
          <div class="a">${escapeHtml(feed.title)} <i>· feed${item.published ? ` · ${relativeTime(item.published)}` : ""}</i><span class="tag rss">rss</span></div>
          <div class="x"><b>${escapeHtml(item.title || item.link)}</b>${item.summary ? `<br />${contentHtml(item.summary)}` : ""}</div>
          <div class="f">
            ${item.link ? `<button class="btn small ghost" data-action="rss-open" data-url="${escapeHtml(item.link)}">open <b>o</b></button>` : ""}
            ${item.link ? `<button class="btn small ghost" data-action="rss-share" data-url="${escapeHtml(item.link)}" data-title="${escapeHtml(item.title)}">share <b>s</b></button>` : ""}
          </div>
        </article>`,
      )
      .join("");
    const err = feed.error ? `<div class="err">${escapeHtml(feed.error)}</div>` : "";
    return `
      <div class="main-head" style="padding-left:0"><b>${escapeHtml(feed.title)}</b><span>${feed.fetchedAt ? `updated ${relativeTime(Math.floor(feed.fetchedAt / 1000))}` : "not loaded"}</span></div>
      ${err}
      ${items || '<div class="empty">no items yet</div>'}`;
  });
  return blocks.join("");
}

export function renderRight(state: State): string {
  const status = state.network;
  const routeLine =
    status.mode === "private"
      ? status.privateReady
        ? `<span class="ok">on</span>`
        : `<span class="warn">starting</span>`
      : `<span class="bad">off</span>`;
  const relays = state.settings.relays
    .map((url) => {
      const up = state.relayStatus.get(url);
      const dot = up ? `<span class="ok">●</span>` : `<span class="bad">●</span>`;
      return `<div class="row"><span class="lbl">${escapeHtml(relayLabel(url))}</span>${dot}</div>`;
    })
    .join("");
  const upCount = state.settings.relays.filter((u) => state.relayStatus.get(u)).length;
  const feeds = [...state.feeds.values()]
    .map(
      (f) =>
        `<div class="row"><span class="lbl">${escapeHtml(f.title)}</span><span class="mut">${f.fetchedAt ? relativeTime(Math.floor(f.fetchedAt / 1000)) : "—"}</span></div>`,
    )
    .join("");
  const hiddenCount = state.hidden.size;
  const drafts = state.agentDrafts
    .map((d) => {
      const parent = d.reply_to ? state.posts.get(d.reply_to) : undefined;
      return `<div class="draft"><div class="mut">${d.reply_to ? `reply to ${escapeHtml(parent ? authorName(state, parent.pubkey) : "a post")}` : "new post"}</div><div>${escapeHtml(d.text)}</div>
        <div class="row" style="gap:6px;justify-content:flex-start"><button class="btn small" data-action="draft-post" data-id="${escapeHtml(d.id)}">post</button><button class="btn small ghost" data-action="draft-edit" data-id="${escapeHtml(d.id)}">edit</button><button class="btn small ghost" data-action="draft-discard" data-id="${escapeHtml(d.id)}">discard</button></div></div>`;
    })
    .join("");
  return `
    ${drafts ? `<div class="box"><h4>agent drafts · ${state.agentDrafts.length}</h4>${drafts}<div class="row"><span class="mut">your agent wrote these. nothing posts without your ok.</span></div></div>` : ""}
    <div class="box">
      <h4>network</h4>
      <div class="row"><span>private route</span>${routeLine}</div>
      <div class="row"><span class="mut">${escapeHtml(status.mode === "private" ? "relays see the route, not you" : "relays see your ip")}</span></div>
    </div>
    <div class="box">
      <h4>relays · ${upCount} of ${state.settings.relays.length} up</h4>
      ${relays || '<div class="row"><span class="mut">no relays</span></div>'}
      <div class="row" style="margin-top:6px"><button class="btn small ghost" data-action="modal" data-modal="relay-add">+ add relay <b>a</b></button></div>
    </div>
    <div class="box">
      <h4>feeds · rss</h4>
      ${feeds || '<div class="row"><span class="mut">none yet</span></div>'}
      <div class="row" style="margin-top:6px"><button class="btn small ghost" data-action="export-rss">your posts as rss</button></div>
    </div>
    ${hiddenCount > 0 ? `<div class="box"><h4>hidden</h4><div class="row"><span class="mut">${hiddenCount} by spam rules</span><button class="btn small ghost" data-action="why">why?</button></div></div>` : ""}`;
}

export function renderFooter(state: State): string {
  const theme = state.settings.passphraseLock ? "locked" : "unlocked";
  return `
    <span class="kh"><span><b>j/k</b> move</span><span><b>n</b> new post</span><span><b>r</b> reply</span><span><b>/</b> search</span><span><b>m</b> mute</span><span><b>?</b> help</span></span>
    ${state.status ? `<span class="status-msg">${escapeHtml(state.status)}</span>` : ""}
    <span class="spacer kh"></span>
    <span class="kh">key ${theme}</span>
    <span class="kh">theme: ${escapeHtml(state.host.kind === "tauri" ? "omarchy (live)" : "tokyo night (fallback)")}</span>
    ${mobileBar(state)}`;
}

/** The bottom bar narrow windows show instead of the key hints (styles.css hides it on wide ones). */
function mobileBar(state: State): string {
  const open = state.pane;
  const now = open !== "main" ? open : state.view === "chats" ? "chats" : "feed";
  const unread = CHATS_AVAILABLE ? unreadTotal(selfPubkey(state)) : 0;
  const tab = (id: string, label: string) =>
    `<button class="mb-${id}${now === id ? " on" : ""}" data-action="pane" data-pane="${id}">${label}</button>`;
  return `<nav class="mbar" data-open="${open}">${tab("menu", "menu")}${tab("feed", "feed")}${
    CHATS_AVAILABLE ? tab("chats", `chats${unread ? ` <span class="badge">${unread}</span>` : ""}`) : ""
  }${tab("network", "network")}</nav>`;
}

export function renderThread(state: State): string {
  const id = state.thread;
  if (!id) return '<div class="empty">no thread open</div>';
  const t = threadOf(state, id);
  if (!t.focus) return '<div class="empty">loading the thread…</div>';
  const up = t.ancestors.map((p) => renderPost(state, p, p.id === state.selected)).join("");
  const focus = `<div class="thread-focus">${renderPost(state, t.focus, t.focus.id === state.selected)}</div>`;
  const down = t.replies.map((r) => renderPost(state, r.post, r.post.id === state.selected, r.depth)).join("");
  return `
    <div class="thread-bar"><button class="btn small ghost" data-action="thread-back">← back</button> <span class="mut">${t.replies.length} ${t.replies.length === 1 ? "reply" : "replies"}</span></div>
    ${up}${focus}${down || '<div class="empty">no replies yet. press r to reply.</div>'}`;
}

export function renderAbout(): string {
  return `
    <div class="box about">
      <h4>wave | post</h4>
      <p>public notes on nostr, routed privately, with no servers to sign up for. part of wave, a decentralized cloud os powered by theta edgecloud.</p>
      <div class="row" style="gap:8px;margin-top:8px">
        <button class="btn small" data-action="open-link" data-url="https://oswave.io">oswave.io</button>
        <button class="btn small ghost" data-action="open-link" data-url="https://web.oswave.io">web.oswave.io</button>
      </div>
      <p class="mut" style="margin-top:10px">oswave.io: what wave is and how to join. web.oswave.io: wave in your browser, with bots, dapps and your wallet.</p>
    </div>`;
}

/** What an empty feed says. */
export function emptyText(state: State, view: State["view"]): string {
  if (state.loading) return "loading…";
  if (view === "following") return "no posts yet. follow people from a profile, or open global.";
  if (view === "foryou") return "nothing ranked yet. like a few posts in global or following (👍 or l) and for you learns what you like.";
  if (view === "mentions") return "no mentions yet.";
  if (view === "global" && state.settings.globalScope === "wave") return "no posts made with wave | post yet. switch to all nostr to see everything.";
  if (view === "global") return "nothing yet. global only shows what the relays return.";
  if (view === "profile") return "no posts here yet.";
  return "no posts yet. this is a web of trust: follow a few people and their posts appear here.<br />press <b>n</b> to write the first one.";
}

/** The post box above the feed. */
export function composerHtml(state: State, composer: string, busy: boolean): string {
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
