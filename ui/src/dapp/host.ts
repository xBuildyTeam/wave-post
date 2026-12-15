// The Host when Wave | Post runs as a Wave dApp (post.dapps.theta). Everything goes through window.wave:
// storage is the dApp's own (1 MB), Wavey cards are read from Theta, and keys + relays stay in Wave
// (accounts / signer below). No RSS (dApps can't fetch pages), no badge minting yet.
import type { CardInfo, Host } from "../host/types";
import { wave } from "./wave";

const keyOf = (k: string) => k.replace(/[^\w.:-]/g, "_").slice(0, 60);

export function createWdpHost(): Host {
  const w = wave();
  return {
    kind: "wave-dapp",
    // Account keys live in Wave, never here. The only things kept in this dApp's own storage are the 32-byte
    // chat keys for the chats on this device (they can also be derived again from Wave's chat seed).
    secrets: {
      get: async (k: string) => (await w.storage.get<string>(`sec.${keyOf(k)}`).catch(() => null)) ?? null,
      set: async (k: string, v: string | null) => {
        if (v == null) await w.storage.remove(`sec.${keyOf(k)}`).catch(() => undefined);
        else await w.storage.set(`sec.${keyOf(k)}`, v).catch(() => undefined);
      },
    },
    store: {
      get: async <T,>(k: string) => (await w.storage.get<T>(keyOf(k)).catch(() => null)) ?? null,
      set: async (k: string, v: unknown) => { await w.storage.set(keyOf(k), v).catch(() => undefined); },
    },
    network: {
      status: async () => {
        const r = await w.nostr.route().catch(() => ({ private: false, ready: false, label: "not connected" }));
        return { mode: r.private ? "private" : "direct", privateReady: !!r.private && r.ready !== false, detail: r.label };
      },
      setMode: async () => undefined,
      startPrivate: async () => { const r = await w.nostr.route().catch(() => null); return !!r?.private; },
    },
    fetchText: async () => { throw new Error("feeds (RSS) need the Wave | Post app; dApps can't fetch pages"); },
    saveFile: (name, text) => w.files.save(name, text, "text/plain").catch(() => false),
    openExternal: async () => { await w.ui.toast("links open in the Wave | Post app").catch(() => undefined); },
    theme: async () => null,
    onTheme: () => undefined,
    chain: {
      readCard: async (ref): Promise<CardInfo | null> => {
        const c = await w.cards.read(ref).catch(() => null);
        return c ? { ref: c.ref, creator: c.creator, text: c.text, tags: c.tags, shaOk: c.sha256_ok } : null;
      },
      canMint: false,
    },
    accounts: {
      current: () => w.nostr.account(),
      list: () => w.nostr.accounts(),
      manage: async (action) => (await w.nostr.manage(action).catch(() => null)) !== null,
    },
    signer: { sign: (t, pow) => w.nostr.sign(t, pow).catch(() => null) },
  };
}
