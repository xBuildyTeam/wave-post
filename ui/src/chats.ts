// Private chats: the glue between the chat ledger (lib/chat) and the app. Chats live only on members' devices;
// sealed drop-offs travel through Wave nodes (onion relays). New messages arrive on the live subscription and a
// 45-second check, so a chat never waits for a restart or a page change to show what came in.
import type { NostrEvent } from "./host/types";
import type { State } from "./state";
import { selfPubkey, authorName } from "./state";
import { NOSTR_KINDS } from "./config";
import { isVerifiedEvent } from "./lib/events";
import { chatKeyContent, chatSeedFrom, keysFromSeed, signHash, CHAT_KEY_D, CHAT_SEED_BYTES, hexToBytes, bytesToHex, newChatId, newChatKey, parseChatKeyContent, watchMailboxes, type ChatKeys, type PublicChatKey } from "./lib/chat/crypto";
import { addMsg, heads, makeMsg, missing, notBehind, MAX_MEMBERS, MAX_TEXT, unreadCount, ordered, type Chat, type ChatMsg, type MsgSign } from "./lib/chat/ledger";
import { DROP_KIND, deleteDrop, inviteDrop, msgDrop, openInviteDrop, openMsgDrop, watchInviteMailboxes, type MetaSign } from "./lib/chat/drops";

type Filter = Record<string, unknown>;
interface PoolLike {
  fetch(filters: Filter[], opts?: { timeoutMs?: number; quorum?: number; only?: readonly string[]; onEvent?: (e: NostrEvent) => void }): Promise<NostrEvent[]>;
  publish(event: NostrEvent, only?: readonly string[]): Promise<Array<{ ok: boolean }>>;
}
/** Where a chat message or invite gets signed. On this computer that's the account key in the app; in the dApp
 *  Wave holds the key and signs the chat text it builds itself (WDP 0.5 nostr.chatSign), so the app never has it. */
export interface ChatSigner {
  /** The 112-byte chat seed for the current account (null when there is no account). */
  seed(): Promise<Uint8Array | null>;
  /** Signature over a message (the host builds the text from these fields; the app signs the id). */
  msg: MsgSign;
  /** Signature over an invite's details. */
  meta: MetaSign;
}

/** Signs with the account key on this computer. */
export function localSigner(secret: Uint8Array): ChatSigner {
  return {
    seed: async () => chatSeedFrom(secret),
    msg: (_m, id) => signHash(id, secret),
    meta: (_meta, hash) => signHash(hash, secret),
  };
}

export interface ChatCtx {
  state(): State;
  pool(): PoolLike;
  /** null when there is no account to sign chats with */
  signer(): ChatSigner | null;
  sign(t: { kind: number; content: string; tags: string[][]; created_at: number }): Promise<NostrEvent>;
  repaint(): void;
  status(text: string): void;
  /** live subscription changed (new chat, new day): restart it */
  relive(): void;
  resolve(input: string): string | null;
}

export const CHATS_AVAILABLE = true;
export { DROP_KIND };

let ctx: ChatCtx | null = null;
let owner = "";
let myKeys: ChatKeys | null = null;
const chats = new Map<string, Chat>();
const keys = new Map<string, Uint8Array>();
const boxes = new Map<string, string>(); // mailbox -> chat id ("" = my invites)
const handled = new Set<string>();
const waiting = new Map<string, NostrEvent>(); // drop-offs for mailboxes not known yet
let boxDay = 0;
let pollTimer: number | null = null;
let lastPoll = 0;
export let openChat: string | null = null;

const now = () => Math.floor(Date.now() / 1000);
// Store keys stay short: Wave desktop only accepts keys up to 64 characters (a full pubkey made them longer,
// so saving failed there and new chats never got their mailboxes).
export const storeKey = (pk: string) => `chats-v2-${pk.slice(0, 32)}`;
const oldStoreKey = (pk: string) => `chats-v1-${pk}`;
export const keyFlag = (pk: string) => `chatkey-pub-${pk.slice(0, 32)}`;
export const chatSecretKey = (id: string) => `chat-${id}`;
const secretKey = (id: string) => `chat-${id}`;
const nodes = (s: State) => {
  const onion = s.settings.relays.filter((r) => /\.onion(:\d+)?(\/|$)/.test(r));
  return onion.length ? onion : s.settings.relays; // no node configured yet: any relay (still sealed, sender hidden)
};

export function initChats(c: ChatCtx): void {
  ctx = c;
}

function rebuildBoxes(): void {
  boxes.clear();
  const t = now();
  boxDay = Math.floor(t / 86400);
  if (myKeys) for (const b of watchInviteMailboxes(myKeys.ecdhPublic, t)) boxes.set(b, "");
  for (const [id, k] of keys) for (const b of watchMailboxes(k, t)) boxes.set(b, id);
}

async function save(): Promise<void> {
  if (!ctx || !owner) return;
  const list = [...chats.values()];
  try {
    await ctx.state().host.store.set(storeKey(owner), { v: 1, chats: list });
  } catch (e) {
    ctx.status(`couldn't save chats on this computer: ${String(e).slice(0, 80)}`);
  }
}

/** Loads this account's chats (call after sign-in or an account switch). */
export async function loadChats(): Promise<void> {
  if (!ctx) return;
  const s = ctx.state();
  const me = selfPubkey(s);
  const sg = ctx.signer();
  chats.clear();
  keys.clear();
  handled.clear();
  openChat = null;
  owner = me ?? "";
  myKeys = null;
  seedError = null;
  if (sg) {
    try {
      const seed = await sg.seed();
      if (seed && seed.length === CHAT_SEED_BYTES) myKeys = keysFromSeed(seed);
      else seedError = "private chats need your account key";
    } catch (e) {
      // In the dApp this is Wave's refusal: chats stay off until the person allows them.
      seedError = String((e as Error)?.message ?? e).slice(0, 160) || "private chats aren't allowed here";
    }
  } else if (me) seedError = "private chats need your account key";
  if (!me) return rebuildBoxes();
  const stored =
    (await s.host.store.get<{ v: 1; chats: Chat[] }>(storeKey(me)).catch(() => null)) ??
    (await s.host.store.get<{ v: 1; chats: Chat[] }>(oldStoreKey(me)).catch(() => null));
  for (const c of stored?.chats ?? []) {
    const k = await s.host.secrets.get(secretKey(c.id)).catch(() => null);
    if (!k || !/^[0-9a-f]{64}$/.test(k)) continue;
    chats.set(c.id, c);
    keys.set(c.id, hexToBytes(k));
  }
  rebuildBoxes();
}

/** Filters for drop-offs addressed to this device's chats and invites. */
export function chatFilters(since: number): Filter[] {
  if (Math.floor(now() / 86400) !== boxDay) rebuildBoxes();
  const list = [...boxes.keys()];
  return list.length ? [{ kinds: [DROP_KIND], "#m": list, since }] : [];
}

/** Publishes this account's chat key once, so people can start chats with you. */
let keyPublished = false;
export const chatKeyPublished = (): boolean => keyPublished;
/** Publishes this account's chat key so people can start chats with you. force: publish again now.
 *  Returns how many relays took it (-1 when skipped because it's already out). */
export interface KeyCheck { at: number; relays: number; total: number; node: boolean; error?: string }
let keyCheck: KeyCheck | null = null;
export const lastKeyCheck = (): KeyCheck | null => keyCheck;
/** Publishes the chat key now and reads it back from the relays to prove it's there. */
export async function publishAndCheckKey(): Promise<KeyCheck> {
  const s = ctx?.state();
  const me = s ? selfPubkey(s) : null;
  if (!ctx || !s || !me || !myKeys) return (keyCheck = { at: now(), relays: 0, total: 0, node: false, error: "sign in with your key on this computer first" });
  await publishChatKey(true);
  const evs = await ctx.pool().fetch([{ kinds: [NOSTR_KINDS.badgeProof], authors: [me], "#d": [CHAT_KEY_D] }], { timeoutMs: 15000, quorum: 99 }).catch(() => []);
  const ok = evs.some((e) => parseChatKeyContent(e.content) && e.pubkey === me);
  // How many relays hold it: ask each one separately.
  let relays = 0, node = false;
  await Promise.all(s.settings.relays.map(async (url) => {
    const one = await (ctx as ChatCtx).pool().fetch([{ kinds: [NOSTR_KINDS.badgeProof], authors: [me], "#d": [CHAT_KEY_D], limit: 1 }], { timeoutMs: 15000, only: [url] }).catch(() => []);
    if (one.some((e) => e.pubkey === me)) { relays++; if (/\.onion(:\d+)?(\/|$)/.test(url)) node = true; }
  }));
  keyCheck = { at: now(), relays: ok ? Math.max(relays, 1) : 0, total: s.settings.relays.length, node };
  if (keyCheck.relays > 0) keyPublished = true;
  ctx.repaint();
  return keyCheck;
}

/** Chats couldn't be opened here (no key yet, or Wave didn't allow them): the reason, once. */
let seedError: string | null = null;
export const chatsError = (): string | null => seedError;
/** True when this device has an account but chats were loaded without its seed (load them again). */
export const needsReload = (): boolean => !myKeys && !!ctx?.signer() && !seedError;

export async function publishChatKey(force = false): Promise<number> {
  if (!ctx || !myKeys) return 0;
  const s = ctx.state();
  const me = selfPubkey(s);
  if (!me) return 0;
  const flag = keyFlag(me);
  if (!force && (await s.host.store.get<boolean>(flag).catch(() => false))) {
    keyPublished = true;
    return -1;
  }
  const ev = await ctx.sign({ kind: NOSTR_KINDS.badgeProof, created_at: now(), tags: [["d", CHAT_KEY_D], ["client", "wave-post"]], content: chatKeyContent(myKeys) });
  const ok = (await ctx.pool().publish(ev)).filter((r) => r.ok).length;
  if (ok > 0) {
    await s.host.store.set(flag, true);
    keyPublished = true;
  }
  return ok;
}

async function fetchChatKeys(pubkeys: string[]): Promise<Map<string, PublicChatKey>> {
  const out = new Map<string, PublicChatKey>();
  if (!ctx) return out;
  const evs = await ctx.pool().fetch([{ kinds: [NOSTR_KINDS.badgeProof], authors: pubkeys, "#d": [CHAT_KEY_D] }], { timeoutMs: 9000 }).catch(() => []);
  const newest = new Map<string, NostrEvent>();
  for (const e of evs) if (isVerifiedEvent(e) && (!newest.has(e.pubkey) || (newest.get(e.pubkey) as NostrEvent).created_at < e.created_at)) newest.set(e.pubkey, e);
  for (const [pk, e] of newest) {
    const k = parseChatKeyContent(e.content);
    if (k) out.set(pk, k);
  }
  return out;
}

/** Sends a drop-off to every relay you use: the Wave nodes and the public ones, so it reaches the other
 *  person whichever relays they can reach. Drop-offs are sealed and the sender is hidden either way. */
async function drop(ev: NostrEvent): Promise<boolean> {
  if (!ctx) return false;
  return (await ctx.pool().publish(ev)).some((r) => r.ok);
}

/** Starts a chat. members: npubs or hex keys (not including you). Returns the chat id or an error text. */
let creating = false;
export const creatingChat = (): boolean => creating;
export async function createChat(name: string, memberInputs: string[]): Promise<{ id?: string; error?: string }> {
  if (creating) return { error: "already starting a chat…" };
  creating = true;
  try {
    return await createChatNow(name, memberInputs);
  } finally {
    creating = false;
  }
}

async function createChatNow(name: string, memberInputs: string[]): Promise<{ id?: string; error?: string }> {
  if (!ctx) return { error: "not ready" };
  const s = ctx.state();
  const me = selfPubkey(s);
  const sg = ctx.signer();
  if (!me || !sg || !myKeys) return { error: seedError ?? "sign in first" };
  const others = [...new Set(memberInputs.map((x) => ctx!.resolve(x.trim())).filter((x): x is string => !!x && x !== me))];
  if (!others.length) return { error: "add at least one person (npub)" };
  if (others.length + 1 > MAX_MEMBERS) return { error: `chats are up to ${MAX_MEMBERS} people` };
  ctx.status("looking up chat keys…");
  const found = await fetchChatKeys(others);
  const missingKeys = others.filter((o) => !found.has(o));
  if (missingKeys.length) return { error: `${missingKeys.map((p) => authorName(s, p)).join(", ")} can't get private chats yet (they need to open wave | post once)` };
  const id = newChatId();
  const key = newChatKey();
  const meta = { id, name: name.trim().slice(0, 60), members: [me, ...others].sort(), creator: me, createdAt: now() };
  const chat: Chat = { ...meta, msgs: {}, readAt: now() };
  chats.set(id, chat);
  keys.set(id, key);
  await s.host.secrets.set(secretKey(id), bytesToHex(key));
  await save();
  rebuildBoxes();
  ctx.relive();
  // Invites go out in the background, so the window closes right away.
  const c = ctx;
  c.status("chat started: sending invites…");
  void (async () => {
    let sent = 0;
    for (const o of others) if (await drop(await inviteDrop(meta, key, o, found.get(o) as PublicChatKey, sg.meta))) sent++;
    c.status(sent === others.length ? "chat started: invites sent" : `chat started; ${others.length - sent} invite(s) didn't reach a relay, try again from the chat`);
  })();
  return { id };
}

export async function sendChat(id: string, text: string): Promise<boolean> {
  if (!ctx) return false;
  const chat = chats.get(id);
  const key = keys.get(id);
  const sg = ctx.signer();
  const me = selfPubkey(ctx.state());
  const body = text.trim().slice(0, MAX_TEXT);
  if (!chat || !key || !sg || !me || !body) return false;
  const m = await makeMsg({ t: "msg", chat: id, from: me, body, prev: heads(chat) }, sg.msg);
  addMsg(chat, m);
  sending.add(m.id);
  chat.readAt = Math.max(chat.readAt, m.at);
  await save();
  ctx.repaint();
  const ok = await drop(msgDrop(key, m, chat.members.length === 2));
  sending.delete(m.id);
  ctx.repaint();
  if (!ok) {
    chat.unsent = [...new Set([...(chat.unsent ?? []), m.id])];
    await save();
    ctx.status("message saved here; no wave node took it yet. it resends automatically");
  } else ctx.status("");
  return ok;
}

async function sendControl(chat: Chat, t: "need" | "heads", body: string): Promise<void> {
  if (!ctx) return;
  const key = keys.get(chat.id);
  const sg = ctx.signer();
  const me = selfPubkey(ctx.state());
  if (!key || !sg || !me) return;
  // Control messages aren't part of the text chain (prev = []), so they never show as gaps.
  await drop(msgDrop(key, await makeMsg({ t, chat: chat.id, from: me, body, prev: [] }, sg.msg), false));
}

/** Drop-offs that arrived before their chat was known: try them again now. */
async function retryWaiting(): Promise<void> {
  const list = [...waiting.values()];
  waiting.clear();
  for (const ev of list) await handleDrop(ev);
}

/** Handles a drop-off from a relay. Returns true when something new showed up. */
export async function handleDrop(ev: NostrEvent): Promise<boolean> {
  if (!ctx || handled.has(ev.id) || ev.kind !== DROP_KIND || !isVerifiedEvent(ev)) return false;
  const box = ev.tags.find((t) => t[0] === "m")?.[1] ?? "";
  if (!boxes.has(box)) {
    // Not for a chat this device knows yet. It may be for a chat whose invite hasn't been read yet
    // (both can arrive in the same batch, in any order), so keep it to try again after a new chat.
    if (waiting.size < 500) waiting.set(ev.id, ev);
    return false;
  }
  handled.add(ev.id);
  waiting.delete(ev.id);
  const s = ctx.state();
  const me = selfPubkey(s);
  if (!me) return false;
  const chatId = boxes.get(box) as string;
  if (chatId === "") {
    if (!myKeys) return false;
    const inv = openInviteDrop(ev, myKeys, me);
    if (!inv || chats.has(inv.meta.id)) return false;
    chats.set(inv.meta.id, { ...inv.meta, msgs: {}, readAt: 0 });
    keys.set(inv.meta.id, inv.chatKey);
    rebuildBoxes();
    await s.host.secrets.set(secretKey(inv.meta.id), bytesToHex(inv.chatKey)).catch((e) => ctx?.status(`couldn't keep the chat key: ${String(e).slice(0, 60)}`));
    await save();
    ctx.relive();
    void retryWaiting();
    ctx.status(`${authorName(s, inv.meta.creator)} added you to a private chat`);
    ctx.repaint();
    // Pull anything already sent in it.
    void pollChats(7 * 86400);
    return true;
  }
  const chat = chats.get(chatId);
  const key = keys.get(chatId);
  if (!chat || !key) return false;
  const got = openMsgDrop(key, chat, ev);
  if (!got) return false;
  const m = got.msg;
  if (m.t === "need") {
    // Someone is missing messages: resend the ones I wrote (each member covers their own).
    let ids: string[] = [];
    try { ids = (JSON.parse(m.body) as string[]).filter((x) => typeof x === "string").slice(0, 200); } catch { /* bad body */ }
    for (const id of ids) {
      const mine = chat.msgs[id];
      if (mine && mine.from === me) await drop(msgDrop(key, mine, false));
    }
    return false;
  }
  if (m.t === "heads") {
    if (m.from === me) return false;
    let theirs: string[] = [];
    try { theirs = (JSON.parse(m.body) as string[]).filter((x) => /^[0-9a-f]{64}$/.test(x)).slice(0, 16); } catch { /* bad body */ }
    for (const mine of notBehind(chat, theirs).filter((x) => x.from === me)) await drop(msgDrop(key, mine, false));
    return false;
  }
  const isNew = addMsg(chat, m);
  if (got.deleteKey && m.from !== me) void ctx.pool().publish(deleteDrop(ev.id, got.deleteKey), nodes(s)); // delivered: remove it from the node
  if (!isNew) return false;
  if (openChat === chatId && document.visibilityState === "visible") chat.readAt = Math.max(chat.readAt, m.at);
  await save();
  ctx.repaint();
  return true;
}

/** Messages that didn't reach a node: try again (each check, and after loading). */
async function resendUnsent(): Promise<void> {
  for (const chat of chats.values()) {
    if (!chat.unsent?.length) continue;
    const key = keys.get(chat.id);
    if (!key) continue;
    const left: string[] = [];
    for (const id of chat.unsent) {
      const m = chat.msgs[id];
      if (m && !(await drop(msgDrop(key, m, chat.members.length === 2)))) left.push(id);
    }
    chat.unsent = left;
    await save();
  }
}

/** After loading: tell the others where this device is (once a day per chat) and ask for gaps. */
export async function afterLoad(): Promise<void> {
  for (const chat of chats.values()) {
    const gaps = missing(chat);
    if (gaps.length) await sendControl(chat, "need", JSON.stringify(gaps.slice(0, 200)));
    if (!chat.lastHeadsAt || now() - chat.lastHeadsAt > 86400) {
      await sendControl(chat, "heads", JSON.stringify(heads(chat)));
      chat.lastHeadsAt = now();
    }
  }
  await save();
}

/** The fallback check: catches anything the live subscription missed (relay reconnects, sleep). */
export async function pollChats(windowSeconds = 0): Promise<void> {
  if (!ctx || !boxes.size) return;
  await resendUnsent();
  const since = windowSeconds ? now() - windowSeconds : Math.max(now() - 7 * 86400, lastPoll - 120);
  lastPoll = now();
  const filters = chatFilters(since);
  if (!filters.length) return;
  const evs = await ctx.pool().fetch(filters, { timeoutMs: 8000 }).catch(() => []);
  for (const e of evs) await handleDrop(e);
}

export function startChatPoll(): void {
  if (pollTimer !== null) return;
  let tick = 0;
  pollTimer = window.setInterval(() => {
    if (Math.floor(now() / 86400) !== boxDay) {
      rebuildBoxes();
      ctx?.relive();
    }
    // Every 15 s while a chat is open, every 45 s otherwise.
    if (openChat || ++tick % 3 === 0) void pollChats();
  }, 15_000);
}

export function setOpenChat(id: string | null): void {
  openChat = id;
  const chat = id ? chats.get(id) : null;
  if (chat) {
    const newest = ordered(chat).at(-1);
    chat.readAt = Math.max(chat.readAt, newest?.at ?? 0, now());
    void save();
  }
}

export const listChats = (): Chat[] =>
  [...chats.values()].sort((a, b) => (ordered(b).at(-1)?.at ?? b.createdAt) - (ordered(a).at(-1)?.at ?? a.createdAt));
export const getChat = (id: string): Chat | undefined => chats.get(id);
export const chatMessages = (id: string): ChatMsg[] => (chats.has(id) ? ordered(chats.get(id) as Chat) : []);
export const chatUnread = (id: string, me: string): number => (chats.has(id) ? unreadCount(chats.get(id) as Chat, me) : 0);
export function unreadTotal(me: string | null): number {
  if (!me) return 0;
  let n = 0;
  for (const c of chats.values()) n += unreadCount(c, me);
  return n;
}
export const chatsReady = (): boolean => !!myKeys;
export const chatOwner = (): string => owner;

const sending = new Set<string>();
/** Delivery of one of my messages: on its way, or not taken by any relay yet (it retries on its own). */
export function deliveryOf(chatId: string, msgId: string): "sending" | "retrying" | "sent" {
  if (sending.has(msgId)) return "sending";
  return chats.get(chatId)?.unsent?.includes(msgId) ? "retrying" : "sent";
}

/** Removes a chat from this computer (the others keep theirs). */
export async function deleteChat(id: string): Promise<void> {
  if (!ctx || !chats.has(id)) return;
  chats.delete(id);
  keys.delete(id);
  if (openChat === id) openChat = null;
  await ctx.state().host.secrets.set(secretKey(id), null);
  await save();
  rebuildBoxes();
  ctx.relive();
}

/** Sends the invites again (for people who didn't get one). */
export async function reinvite(id: string): Promise<string> {
  if (!ctx) return "not ready";
  const chat = chats.get(id);
  const key = keys.get(id);
  const sg = ctx.signer();
  const me = selfPubkey(ctx.state());
  if (!chat || !key || !sg || !me) return "not ready";
  const others = chat.members.filter((m) => m !== me);
  const found = await fetchChatKeys(others);
  const meta = { id: chat.id, name: chat.name, members: chat.members, creator: chat.creator, createdAt: chat.createdAt };
  if (chat.creator !== me) return "only the person who started the chat can resend invites";
  let sent = 0;
  for (const o of others) if (found.has(o) && (await drop(await inviteDrop(meta, key, o, found.get(o) as PublicChatKey, sg.meta)))) sent++;
  return `invites sent to ${sent} of ${others.length}`;
}
