// Chats in the dApp: Wave holds the account key, so it derives the chat seed and signs chat texts for us
// (WDP 0.5 "chat"). The app never sees the account key; the host builds the signed text itself from the fields
// below, so this can only ever sign a chat message or an invite, never a hash of its choosing.
import { wave } from "./wave";
import { unb64 } from "../lib/chat/crypto";
import type { ChatSigner } from "../chats";

// The runtime's error codes (wave.dappapi/1): a person saying no, and a Wave too old to have chat keys.
const REFUSED = 4001;
const UNSUPPORTED = 4200;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const codeOf = (e: unknown): number => Number((e as { code?: number } | null)?.code) || 0;

/** Wave allows a dApp 10 bridge calls a second, and wave | post makes a burst of them while it loads, so the first
 *  chat call right after the consent screen can come back 4290 ("Too many calls. Slow down."). That is not a
 *  refusal: wait a moment and ask again, and only give up after a few tries. A refusal or an old Wave is final. */
export async function whileWaveIsBusy<T>(call: () => Promise<T>, tries = 5, pause = 400): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await call();
    } catch (e) {
      const code = codeOf(e);
      if (code === REFUSED || code === UNSUPPORTED || i >= tries - 1) throw e;
      await wait(pause * (i + 1));
    }
  }
}

/** What to tell the person when the chat keys don't come: never "no permission" for a busy Wave. */
function whyNoSeed(e: unknown): Error {
  const code = codeOf(e);
  if (code === UNSUPPORTED) return new Error("this Wave doesn't keep chat keys for dApps yet");
  if (code === REFUSED) return new Error("chats need permission in Wave");
  return new Error("Wave is busy right now, so chats can't open yet. try again");
}

export function waveChatSigner(): ChatSigner {
  return {
    seed: async () => {
      try {
        return unb64(await whileWaveIsBusy(() => wave().nostr.chatSeed()));
      } catch (e) {
        // Wave asks once per dApp; a refusal (or an older Wave) lands here.
        throw whyNoSeed(e);
      }
    },
    msg: async (m) => (await whileWaveIsBusy(() => wave().nostr.chatSign("msg", { chat: m.chat, from: m.from, at: m.at, prev: m.prev, t: m.t, body: m.body }), 3, 300)).sig,
    meta: async (m) => (await whileWaveIsBusy(() => wave().nostr.chatSign("meta", { id: m.id, name: m.name, members: m.members, creator: m.creator, createdAt: m.createdAt }), 3, 300)).sig,
  };
}
