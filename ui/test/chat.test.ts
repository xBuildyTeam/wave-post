import { describe, it, expect } from "vitest";
import { generateSecretKey, getPublicKey, verifyEvent } from "nostr-tools/pure";
import { chatKeysFrom, chatKeyContent, parseChatKeyContent, newChatKey, newChatId, mailbox, dayOf, watchMailboxes, signHash, chatSeedFrom, keysFromSeed, CHAT_SEED_BYTES } from "../src/lib/chat/crypto";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { utf8ToBytes } from "@noble/hashes/utils.js";
import { makeMsg, checkMsg, ordered, heads, missing, addMsg, notBehind, unreadCount, type Chat } from "../src/lib/chat/ledger";
import { msgDrop, openMsgDrop, inviteDrop, openInviteDrop, deleteDrop, DROP_KIND } from "../src/lib/chat/drops";

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
const person = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk), keys: chatKeysFrom(sk) }; };
const alice = person(), bob = person(), carol = person(), eve = person();
// The app signs chat texts with the account key on this computer; the dApp asks Wave to (same results).
const msgSign = (sk: Uint8Array) => (_m: unknown, id: string) => signHash(id, sk);
const metaSign = (sk: Uint8Array) => (_m: unknown, hash: string) => signHash(hash, sk);

describe("private chats", () => {
  it("chat keys come from the account key (the backup restores them) and publish/parse cleanly", () => {
    const again = chatKeysFrom(alice.sk);
    expect(same(again.kemPublic, alice.keys.kemPublic)).toBe(true);
    expect(same(again.ecdhPublic, alice.keys.ecdhPublic)).toBe(true);
    const pub = parseChatKeyContent(chatKeyContent(alice.keys));
    expect(pub?.kem.length).toBe(1568);
    expect(parseChatKeyContent('{"v":"wpchat1","kem":"AAAA","ecdh":"AAAA"}')).toBeNull();
  });

  it("an invite opens only for the invited member, and its details are signed by the creator", async () => {
    const key = newChatKey();
    const meta = { id: newChatId(), name: "wave team", members: [alice.pk, bob.pk, carol.pk], creator: alice.pk, createdAt: 1765400000 };
    const ev = await inviteDrop(meta, key, bob.pk, parseChatKeyContent(chatKeyContent(bob.keys))!, metaSign(alice.sk));
    expect(ev.kind).toBe(DROP_KIND);
    expect(ev.pubkey).not.toBe(alice.pk); // the node can't see who sent it
    expect(verifyEvent(ev)).toBe(true);
    expect(ev.tags.find((t) => t[0] === "expiration")).toBeTruthy();
    const got = openInviteDrop(ev, bob.keys, bob.pk);
    expect(got?.meta.name).toBe("wave team");
    expect(same(got!.chatKey, key)).toBe(true);
    expect(openInviteDrop(ev, eve.keys, eve.pk)).toBeNull();
    expect(openInviteDrop(ev, carol.keys, carol.pk)).toBeNull(); // wrapped for bob only
    const forged = await inviteDrop({ ...meta, creator: eve.pk, members: [eve.pk, bob.pk] }, key, bob.pk, parseChatKeyContent(chatKeyContent(bob.keys))!, metaSign(alice.sk));
    expect(openInviteDrop(forged, bob.keys, bob.pk)).toBeNull(); // signature doesn't match the claimed creator
  });

  it("messages are sealed, signed, chained, and only members' messages count", async () => {
    const key = newChatKey();
    const chat: Chat = { id: newChatId(), name: "", members: [alice.pk, bob.pk], creator: alice.pk, createdAt: 1, msgs: {}, readAt: 0 };
    const m1 = await makeMsg({ t: "msg", chat: chat.id, from: alice.pk, body: "hi bob", at: 100, prev: [] }, msgSign(alice.sk));
    const drop = msgDrop(key, m1, true);
    expect(drop.content).not.toContain("hi bob");
    expect(drop.pubkey).not.toBe(alice.pk);
    const got = openMsgDrop(key, chat, drop)!;
    expect(got.msg.body).toBe("hi bob");
    expect(got.deleteKey).toMatch(/^[0-9a-f]{64}$/);
    const del = deleteDrop(drop.id, got.deleteKey!);
    expect(del.pubkey).toBe(drop.pubkey); // a valid NIP-09 delete for that drop
    expect(openMsgDrop(newChatKey(), chat, drop)).toBeNull();
    expect(checkMsg({ ...m1, body: "edited" }, chat)).toBe(false);
    const evil = await makeMsg({ t: "msg", chat: chat.id, from: eve.pk, body: "x", prev: [] }, msgSign(eve.sk));
    expect(checkMsg(evil, chat)).toBe(false);
  });

  it("every member sees the same order, gaps are found, and returning members get what they missed", async () => {
    const chat: Chat = { id: newChatId(), name: "g", members: [alice.pk, bob.pk, carol.pk], creator: alice.pk, createdAt: 1, msgs: {}, readAt: 0 };
    const a1 = await makeMsg({ t: "msg", chat: chat.id, from: alice.pk, body: "a1", at: 100, prev: [] }, msgSign(alice.sk));
    const b1 = await makeMsg({ t: "msg", chat: chat.id, from: bob.pk, body: "b1 (same moment)", at: 105, prev: [a1.id] }, msgSign(bob.sk));
    const c1 = await makeMsg({ t: "msg", chat: chat.id, from: carol.pk, body: "c1 (same moment)", at: 105, prev: [a1.id] }, msgSign(carol.sk));
    const a2 = await makeMsg({ t: "msg", chat: chat.id, from: alice.pk, body: "a2", at: 90, prev: [b1.id, c1.id] }, msgSign(alice.sk)); // clock behind, still after
    const one = structuredClone(chat), two = structuredClone(chat);
    for (const m of [a1, b1, c1, a2]) addMsg(one, m);
    for (const m of [a2, c1, a1, b1]) addMsg(two, m);
    const o1 = ordered(one).map((m) => m.body), o2 = ordered(two).map((m) => m.body);
    expect(o1).toEqual(o2);
    expect(o1[0]).toBe("a1"); expect(o1[3]).toBe("a2");
    expect(heads(one)).toEqual([a2.id]);
    const gap = structuredClone(chat); addMsg(gap, a1); addMsg(gap, a2);
    expect(missing(gap)).toEqual([b1.id, c1.id].sort());
    const away = notBehind(one, [a1.id]).map((m) => m.body);
    expect(away).toEqual(o1.slice(1));
    expect(unreadCount(one, alice.pk)).toBe(2);
  });

  it("chat keys come from a 112-byte seed (the same bytes Wave derives for a dApp)", async () => {
    const seed = chatSeedFrom(alice.sk);
    expect(seed.length).toBe(CHAT_SEED_BYTES);
    // Wave's WDP 0.5 chatSeed: hkdf-sha256(secret, "wave-post chat keys v1", "kem+ecdh", 112)
    expect(same(seed, hkdf(sha256, alice.sk, utf8ToBytes("wave-post chat keys v1"), utf8ToBytes("kem+ecdh"), 112))).toBe(true);
    const fromSeed = keysFromSeed(seed);
    const direct = chatKeysFrom(alice.sk);
    expect(same(fromSeed.kemPublic, direct.kemPublic)).toBe(true);
    expect(same(fromSeed.kemSecret, direct.kemSecret)).toBe(true);
    expect(same(fromSeed.ecdhPublic, direct.ecdhPublic)).toBe(true);
    expect(same(fromSeed.ecdhSecret, direct.ecdhSecret)).toBe(true);
    expect(() => keysFromSeed(seed.slice(0, 64))).toThrow();
  });

  it("a message is accepted only when the signer holds the member's key (the sign-function path)", async () => {
    const chat: Chat = { id: newChatId(), name: "", members: [alice.pk, bob.pk], creator: alice.pk, createdAt: 1, msgs: {}, readAt: 0 };
    // An async signer, like the dApp's (Wave signs the fields it builds itself).
    const good = await makeMsg({ t: "msg", chat: chat.id, from: alice.pk, body: "hi", at: 100, prev: [] }, async (_m, id) => signHash(id, alice.sk));
    expect(checkMsg(good, chat)).toBe(true);
    // Signed by someone else's key: the id is the same, the signature doesn't hold.
    const bad = await makeMsg({ t: "msg", chat: chat.id, from: alice.pk, body: "hi", at: 100, prev: [] }, msgSign(bob.sk));
    expect(bad.id).toBe(good.id);
    expect(checkMsg(bad, chat)).toBe(false);
  });

  it("mailboxes rotate daily and differ per chat", () => {
    const k1 = newChatKey(), k2 = newChatKey(), d = dayOf(1765400000);
    expect(mailbox(k1, d)).not.toBe(mailbox(k1, d + 1));
    expect(mailbox(k1, d)).not.toBe(mailbox(k2, d));
    expect(watchMailboxes(k1, 1765400000)).toContain(mailbox(k1, d - 7));
  });
});

import { storeKey, keyFlag, chatSecretKey } from "../src/chats";
describe("chat storage keys", () => {
  it("fit Wave desktop's store key rule (max 64 chars)", () => {
    const re = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
    const pk = "f".repeat(64);
    for (const k of [storeKey(pk), keyFlag(pk), chatSecretKey("a".repeat(32))]) expect(re.test(k)).toBe(true);
  });
});
