// Chats in the dApp: Wave holds the account key, so it derives the chat seed and signs chat texts for us
// (WDP 0.5 "chat"). The app never sees the account key; the host builds the signed text itself from the fields
// below, so this can only ever sign a chat message or an invite, never a hash of its choosing.
import { wave } from "./wave";
import { unb64 } from "../lib/chat/crypto";
import type { ChatSigner } from "../chats";

export function waveChatSigner(): ChatSigner {
  return {
    seed: async () => {
      try {
        return unb64(await wave().nostr.chatSeed());
      } catch {
        // Wave asks once per dApp; a refusal (or an older Wave) lands here.
        throw new Error("chats need permission in Wave");
      }
    },
    msg: async (m) => (await wave().nostr.chatSign("msg", { chat: m.chat, from: m.from, at: m.at, prev: m.prev, t: m.t, body: m.body })).sig,
    meta: async (m) => (await wave().nostr.chatSign("meta", { id: m.id, name: m.name, members: m.members, creator: m.creator, createdAt: m.createdAt })).sig,
  };
}
