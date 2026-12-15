// Sealed drop-offs: how chat messages travel through Wave nodes. Each drop is a Nostr event signed by a
// throwaway key (so the node can't see the sender), tagged with a rotating mailbox (so it can't link chats
// or days), with a 7-day expiration (NIP-40). In a one-to-one chat the recipient deletes it once delivered.
import type { NostrEvent } from "../../host/types";
import { b64, bytesToHex, dayOf, hashHex, hexToBytes, mailbox, open, randomBytes, seal, signedEvent, throwawayKey, unwrapChatKey, verifyHash, wrapChatKey, type ChatKeys, type PublicChatKey } from "./crypto";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { checkMsg, MAX_MEMBERS, type Chat, type ChatMsg } from "./ledger";

export const DROP_KIND = 4310;
export const DROP_TTL = 7 * 24 * 3600;

const now = () => Math.floor(Date.now() / 1000);

function signedDrop(content: string, box: string): { event: NostrEvent; throwaway: string } {
  const sk = throwawayKey();
  const event = signedEvent(sk, DROP_KIND, [["m", box], ["expiration", String(now() + DROP_TTL)]], content);
  return { event, throwaway: bytesToHex(sk) };
}

/** A sealed message drop. For one-to-one chats the drop carries its own delete key for the recipient. */
export function msgDrop(chatKey: Uint8Array, msg: ChatMsg, oneToOne: boolean): NostrEvent {
  const sk = throwawayKey();
  const inner = JSON.stringify({ m: msg, ...(oneToOne ? { d: bytesToHex(sk) } : {}) });
  return signedEvent(sk, DROP_KIND, [["m", mailbox(chatKey, dayOf(now()))], ["expiration", String(now() + DROP_TTL)]], seal(chatKey, inner));
}

export function openMsgDrop(chatKey: Uint8Array, chat: Pick<Chat, "id" | "members">, ev: NostrEvent): { msg: ChatMsg; deleteKey?: string } | null {
  const text = open(chatKey, ev.content);
  if (!text) return null;
  try {
    const j = JSON.parse(text) as { m?: unknown; d?: string };
    if (!checkMsg(j.m, chat)) return null;
    return { msg: j.m, deleteKey: typeof j.d === "string" && /^[0-9a-f]{64}$/.test(j.d) ? j.d : undefined };
  } catch {
    return null;
  }
}

/** NIP-09 delete for a delivered one-to-one drop, signed with the drop's own throwaway key. */
export function deleteDrop(dropId: string, deleteKey: string): NostrEvent {
  return signedEvent(hexToBytes(deleteKey), 5, [["e", dropId], ["k", String(DROP_KIND)]], "");
}

/** Invites go to a mailbox derived from the invitee's public chat key (it reveals nothing about the sender). */
export function inviteMailbox(ecdhPublic: Uint8Array, day: number): string {
  return bytesToHex(hmac(sha256, ecdhPublic, utf8ToBytes(`wave-post invites ${day}`))).slice(0, 32);
}
export function watchInviteMailboxes(ecdhPublic: Uint8Array, nowSeconds: number): string[] {
  const d = dayOf(nowSeconds);
  return Array.from({ length: 9 }, (_, i) => inviteMailbox(ecdhPublic, d + 1 - i));
}

export interface ChatMeta {
  id: string;
  name: string;
  members: string[];
  creator: string;
  createdAt: number;
}

const metaHash = (m: ChatMeta) => hashHex(JSON.stringify(["wave-post chat", m.id, m.name, [...m.members].sort(), m.creator, m.createdAt]));

/** Signs an invite's meta: the app signs its hash with the account key here; the dApp asks Wave (which builds
 *  the text from the fields and checks the creator is the account). */
export type MetaSign = (meta: ChatMeta, hash: string) => string | Promise<string>;

/** An invite for one member: the chat key wrapped for them, plus the chat details sealed with that key and
 *  signed by the creator. */
export async function inviteDrop(meta: ChatMeta, chatKey: Uint8Array, member: string, theirKey: PublicChatKey, sign: MetaSign): Promise<NostrEvent> {
  const salt = bytesToHex(randomBytes(16));
  const body = { meta, sig: await sign(meta, metaHash(meta)) };
  const content = JSON.stringify({ s: salt, w: wrapChatKey(chatKey, theirKey, salt, member), x: seal(chatKey, JSON.stringify(body)) });
  return signedDrop(content, inviteMailbox(theirKey.ecdh, dayOf(now()))).event;
}

export function openInviteDrop(ev: NostrEvent, mine: ChatKeys, me: string): { meta: ChatMeta; chatKey: Uint8Array } | null {
  try {
    const j = JSON.parse(ev.content) as { s?: string; w?: string; x?: string };
    if (!j.s || !j.w || !j.x) return null;
    const chatKey = unwrapChatKey(j.w, mine, j.s, me);
    if (!chatKey) return null;
    const text = open(chatKey, j.x);
    if (!text) return null;
    const { meta, sig } = JSON.parse(text) as { meta: ChatMeta; sig: string };
    if (!meta || typeof meta.id !== "string" || !/^[0-9a-f]{32}$/.test(meta.id)) return null;
    if (!Array.isArray(meta.members) || meta.members.length < 2 || meta.members.length > MAX_MEMBERS) return null;
    if (!meta.members.every((m) => /^[0-9a-f]{64}$/.test(m)) || !meta.members.includes(me) || !meta.members.includes(meta.creator)) return null;
    if (typeof meta.name !== "string" || meta.name.length > 60 || !Number.isInteger(meta.createdAt)) return null;
    if (!verifyHash(metaHash(meta), sig, meta.creator)) return null;
    return { meta, chatKey };
  } catch {
    return null;
  }
}

export { b64 };
