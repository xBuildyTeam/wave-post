// Private chat ledger: each message is signed and points at the message(s) it follows, so every member ends up
// with the same chain and any edit, gap or reordering shows. Pure functions, no I/O.
import { hashHex, verifyHash } from "./crypto";

export const MAX_MEMBERS = 8;
export const MAX_TEXT = 2000;

/** What's inside a sealed message (only members can read it). */
export interface ChatMsg {
  t: "msg" | "need" | "heads";
  chat: string;
  from: string;
  at: number;
  prev: string[];
  body: string;
  id: string;
  sig: string;
}

export interface Chat {
  id: string;
  name: string;
  members: string[];
  creator: string;
  createdAt: number;
  msgs: Record<string, ChatMsg>;
  /** newest message time this device has shown */
  readAt: number;
  lastHeadsAt?: number;
  /** my messages no node has taken yet */
  unsent?: string[];
}

export function msgId(m: Pick<ChatMsg, "t" | "chat" | "from" | "at" | "prev" | "body">): string {
  return hashHex(JSON.stringify([m.chat, m.from, m.at, m.prev, m.t, m.body]));
}

/** What a message is signed over, and its id: the signer gets both. The app signs the id with the account key
 *  on this computer; the dApp asks Wave to sign the fields (the host builds the text itself, WDP 0.5). */
export type MsgSign = (m: Omit<ChatMsg, "id" | "sig">, id: string) => string | Promise<string>;

export async function makeMsg(
  base: Pick<ChatMsg, "t" | "chat" | "from" | "body"> & { at?: number; prev: string[] },
  sign: MsgSign,
): Promise<ChatMsg> {
  const at = base.at ?? Math.floor(Date.now() / 1000);
  const m = { t: base.t, chat: base.chat, from: base.from, at, prev: [...base.prev].sort(), body: base.body };
  const id = msgId(m);
  return { ...m, id, sig: await sign(m, id) };
}

/** A message is accepted only if it's well formed, from a member of this chat, and its id and signature hold. */
export function checkMsg(m: unknown, chat: Pick<Chat, "id" | "members">): m is ChatMsg {
  if (!m || typeof m !== "object") return false;
  const x = m as ChatMsg;
  if (!["msg", "need", "heads"].includes(x.t) || x.chat !== chat.id || !chat.members.includes(x.from)) return false;
  if (!Number.isInteger(x.at) || !Array.isArray(x.prev) || x.prev.length > 16 || !x.prev.every((p) => /^[0-9a-f]{64}$/.test(p))) return false;
  if (typeof x.body !== "string" || x.body.length > 20000 || (x.t === "msg" && x.body.length > MAX_TEXT)) return false;
  if (!/^[0-9a-f]{64}$/.test(x.id) || !/^[0-9a-f]{128}$/.test(x.sig)) return false;
  if (msgId(x) !== x.id) return false;
  return verifyHash(x.id, x.sig, x.from);
}

/** Text messages only (control messages stay in the ledger but aren't shown). */
const texts = (chat: Chat) => Object.values(chat.msgs).filter((m) => m.t === "msg");

/** Messages nothing else points to yet: what a new message should follow. */
export function heads(chat: Chat): string[] {
  const all = texts(chat);
  const pointed = new Set(all.flatMap((m) => m.prev));
  return all.filter((m) => !pointed.has(m.id)).map((m) => m.id).sort();
}

/** Ids that messages point to but this device doesn't have (gaps to ask the others for). */
export function missing(chat: Chat): string[] {
  const have = chat.msgs;
  return [...new Set(texts(chat).flatMap((m) => m.prev).filter((p) => !have[p]))].sort();
}

/**
 * The order every member shows: a message always comes after the ones it follows; among messages that could go
 * either way (sent at the same moment), earlier time first, then the smaller id. Same input, same order, on
 * every device.
 */
export function ordered(chat: Chat): ChatMsg[] {
  const all = texts(chat);
  const byId = new Map(all.map((m) => [m.id, m]));
  const waiting = new Map<string, number>();
  const next = new Map<string, string[]>();
  for (const m of all) {
    const known = m.prev.filter((p) => byId.has(p));
    waiting.set(m.id, known.length);
    for (const p of known) next.set(p, [...(next.get(p) ?? []), m.id]);
  }
  const cmp = (a: ChatMsg, b: ChatMsg) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ready = all.filter((m) => waiting.get(m.id) === 0).sort(cmp);
  const out: ChatMsg[] = [];
  while (ready.length) {
    const m = ready.shift() as ChatMsg;
    out.push(m);
    for (const n of next.get(m.id) ?? []) {
      const left = (waiting.get(n) ?? 1) - 1;
      waiting.set(n, left);
      if (left === 0) {
        const nm = byId.get(n) as ChatMsg;
        let i = 0;
        while (i < ready.length && cmp(ready[i], nm) <= 0) i++;
        ready.splice(i, 0, nm);
      }
    }
  }
  return out;
}

/** Adds a checked message; returns true if it was new. */
export function addMsg(chat: Chat, m: ChatMsg): boolean {
  if (chat.msgs[m.id]) return false;
  chat.msgs[m.id] = m;
  return true;
}

/** Messages a member who announced these heads is missing: ours that aren't behind any of their heads. */
export function notBehind(chat: Chat, theirHeads: string[], limit = 200): ChatMsg[] {
  const seen = new Set<string>();
  const stack = theirHeads.filter((h) => chat.msgs[h]);
  while (stack.length) {
    const id = stack.pop() as string;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const p of chat.msgs[id]?.prev ?? []) if (chat.msgs[p]) stack.push(p);
  }
  return ordered(chat).filter((m) => !seen.has(m.id)).slice(-limit);
}

export function unreadCount(chat: Chat, me: string): number {
  return texts(chat).filter((m) => m.from !== me && m.at > chat.readAt).length;
}
