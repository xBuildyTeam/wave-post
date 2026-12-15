// Private chats screens: the chat list and one chat. Text is escaped; nothing here shows relay or IP addresses.
import type { State } from "../state";
import { authorName, selfPubkey } from "../state";
import { escapeHtml } from "../lib/text";
import { chatKeyPublished, lastKeyCheck, chatMessages, chatUnread, chatsError, chatsReady, deliveryOf, getChat, listChats, openChat } from "../chats";

const ago = (at: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - at);
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86400)}d`;
};

function chatTitle(state: State, id: string): string {
  const c = getChat(id);
  if (!c) return "chat";
  if (c.name) return c.name;
  const me = selfPubkey(state);
  return c.members.filter((m) => m !== me).map((m) => authorName(state, m)).join(", ");
}

export function renderChats(state: State): string {
  const me = selfPubkey(state);
  if (!me) return `<div class="empty">sign in to use private chats.</div>`;
  if (!chatsReady()) {
    // No account key here, or Wave didn't allow the chat keys yet.
    const why = chatsError() ?? "private chats need your key on this computer (unlock your account first).";
    return `<div class="empty">${escapeHtml(why)}<div class="row" style="justify-content:center;margin-top:8px"><button class="btn small" data-action="chats-retry">try again</button></div></div>`;
  }
  const off = state.network.mode === "private" && !state.network.privateReady
    ? `<div class="chat-top"><span class="warn">private route is off, so chats can't send or receive yet. start it on the network page (Wave desktop on Windows starts its own Tor) or connect directly.</span></div>`
    : "";
  if (openChat && getChat(openChat)) return off + renderChat(state, openChat);
  const list = listChats();
  const busy = !!state.modalData?.keyBusy;
  const check = lastKeyCheck();
  const keyLine = busy
    ? "publishing and checking…"
    : check
      ? check.error
        ? check.error
        : check.relays > 0
          ? `✓ your chat key is on ${check.relays} of ${check.total} relays${check.node ? ", including the wave relay" : ""} (checked ${ago(check.at) === "now" ? "just now" : `${ago(check.at)} ago`})`
          : "✗ no relay has your chat key yet"
      : chatKeyPublished()
        ? "chat key published (press the button to check it's on the relays)"
        : "chat key not published yet";
  const keyBtn = `<button class="btn small" data-action="publish-chat-key" ${busy ? "disabled" : ""}>${busy ? "publishing…" : "publish chat key"}</button><span class="mut">${escapeHtml(keyLine)}</span>`;
  const up = state.settings.relays.filter((r) => state.relayStatus.get(r)).length;
  const nodeUp = state.settings.relays.some((r) => /\.onion(:\d+)?(\/|$)/.test(r) && state.relayStatus.get(r));
  const conn = `<div class="chat-help mut">connection: ${up} of ${state.settings.relays.length} relays up · wave relay ${nodeUp ? "up" : "down"}${state.network.mode === "private" ? (state.network.privateReady ? " · private route on" : " · private route off") : " · direct"}</div>`;
  const top = `<div class="chat-top">${keyBtn}<span class="spacer"></span><button class="btn small" data-action="modal" data-modal="chat-new">new chat</button></div>${conn}
    <div class="chat-help mut">to chat: each person publishes their chat key once (button above), then one of you starts a chat with the other's npub. only the people in a chat can read it; messages travel sealed through wave nodes and undelivered ones expire after 7 days.</div>`;
  if (!list.length) return off + top + `<div class="empty">no chats yet. start one with someone who uses wave | post (up to 8 people).</div>`;
  return (
    off +
    top +
    list
      .map((c) => {
        const last = chatMessages(c.id).at(-1);
        const n = chatUnread(c.id, me);
        return `<button class="chat-row${n ? " unread" : ""}" data-action="open-chat" data-id="${c.id}">
          <b>${escapeHtml(chatTitle(state, c.id))}</b>${n ? `<span class="badge">${n}</span>` : ""}
          <span class="mut">${last ? `${escapeHtml(authorName(state, last.from))}: ${escapeHtml(last.body.slice(0, 80))} · ${ago(last.at)}` : `${c.members.length} people · no messages yet`}</span>
        </button>`;
      })
      .join("")
  );
}

function renderChat(state: State, id: string): string {
  const me = selfPubkey(state);
  const c = getChat(id);
  if (!c) return "";
  const msgs = chatMessages(id);
  const who = c.members.map((m) => (m === me ? "you" : authorName(state, m))).join(", ");
  const sure = state.modalData?.confirmDelete === id;
  const tools = `${c.creator === me ? `<button class="btn small ghost" data-action="chat-reinvite" data-id="${id}">resend invites</button>` : ""}<button class="btn small ghost" data-action="chat-delete" data-id="${id}">${sure ? "click again to delete from this computer" : "delete chat"}</button>`;
  const head = `<div class="chat-top"><button class="btn small ghost" data-action="close-chat">← chats</button><b>${escapeHtml(chatTitle(state, id))}</b><span class="mut">${escapeHtml(who)} · private</span><span class="spacer"></span>${tools}</div>`;
  const body = msgs.length
    ? msgs
        .map(
          (m) => `<div class="chat-msg${m.from === me ? " mine" : ""}"><span class="who">${escapeHtml(m.from === me ? "you" : authorName(state, m.from))} · ${ago(m.at)}${m.from === me ? ` · ${{ sending: "sending…", retrying: "not delivered yet, retrying", sent: "sent" }[deliveryOf(id, m.id)]}` : ""}</span><div class="txt">${escapeHtml(m.body).replace(/\n/g, "<br />")}</div></div>`,
        )
        .join("")
    : `<div class="empty">no messages yet. say hi.</div>`;
  const box = `<div class="chat-compose"><textarea id="chat-text" maxlength="2000" rows="2" placeholder="message (enter to send, shift+enter for a new line)"></textarea><button class="btn" data-action="send-chat" data-id="${id}">send</button></div>`;
  return `${head}<div class="chat-msgs" id="chat-msgs">${body}</div>${box}`;
}
