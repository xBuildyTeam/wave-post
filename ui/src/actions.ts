// Button and form actions (data-action="…"). Split out of main.ts so each minted section stays under one card (16 KB).
import type { NostrEvent } from "./host/types";
import { defaultSettings, NOSTR_KINDS } from "./config";
import { recompute, selfPubkey, addFeed, removeFeed, markRead, authorName, type State } from "./state";
import { normalizeRelayUrl } from "./lib/relayLabel";
import { identityFromSecretKey, importSecretKey, encryptSecretKey, newSecretKey, npubOf } from "./lib/keys";
import { limitGraphemes } from "./lib/text";
import { exportPostsAtom, buildOpml, parseOpml } from "./lib/rss";
import type * as Main from "./main";
import { app } from "./appctx";
import { setOpenChat, sendChat, createChat, deleteChat, reinvite, publishAndCheckKey } from "./chats";

export async function handleAction(action: string, el: HTMLElement): Promise<void> {
  // Shared app pieces come from main.ts through appctx (no import of main here, so no circular sections).
  const {
    HOST_ACCOUNT_ACTIONS,
    SECRET_NCRYPTSEC,
    SECRET_NSEC,
    acctSecret,
    activateAccount,
    askWavey,
    bumpData,
    connectAndLoad,
    currentRelays,
    dropAgentDraft,
    ensureChats,
    ensureWaveyCards,
    modalError,
    openThread,
    pool,
    post,
    publishProfile,
    refreshFeeds,
    rememberAccount,
    render,
    resolvePubkey,
    saveSettings,
    scrollWavey,
    setStatus,
    signTemplate,
    state,
    switchAccount,
    switchView,
    syncHostAccounts,
    threadReturn,
    toggleLike,
    value,
    setComposer,
    getComposer,
    growList,
  } = app as unknown as typeof Main;
  const data = el.dataset;
  if (state.host.accounts && action in HOST_ACCOUNT_ACTIONS) {
    const done = await state.host.accounts.manage(HOST_ACCOUNT_ACTIONS[action]);
    if (done) {
      const fresh = action === "create-key" || action === "import-key";
      state.modal = null;
      await syncHostAccounts();
      if (fresh && action === "create-key") {
        const name = state.settings.accounts.find((x) => x.pubkey === state.identity?.pubkey)?.name ?? "";
        if (name) void publishProfile(name, "");
      }
    }
    render();
    return;
  }
  switch (action) {
    case "pane": {
      // Narrow windows: menu and network take over the one column; feed and chats bring it back.
      const p = data.pane;
      state.modal = null;
      if (p === "menu" || p === "network") {
        state.pane = state.pane === p ? "main" : p;
        render();
      } else {
        state.pane = "main";
        const feeds: State["view"][] = ["global", "foryou", "following", "mentions"];
        await switchView(p === "chats" ? "chats" : feeds.includes(state.view) ? state.view : "foryou");
      }
      return;
    }
    case "view":
      state.selected = null;
      state.modal = null;
      await switchView((data.view as State["view"]) ?? "foryou");
      if (state.view === "feeds") void refreshFeeds();
      if (state.view === "wavey") {
        void ensureWaveyCards();
        scrollWavey();
      }
      return;

    case "select": {
      const id = data.id ?? "";
      state.selected = id;
      markRead(state, id);
      render();
      return;
    }

    case "like":
      if (data.id) await toggleLike(data.id);
      return;

    case "thread":
      if (data.id) await openThread(data.id);
      return;

    case "thread-back":
      state.view = threadReturn;
      state.thread = null;
      render();
      return;

    case "reply-to":
      if (!state.identity) {
        state.modal = "key-new";
        state.modalData = {};
      } else {
        state.modal = "reply";
        state.modalData = { id: data.id ?? "" };
      }
      render();
      return;

    case "draft-post": {
      const d = state.agentDrafts.find((x) => x.id === data.id);
      if (!d) return;
      if (!state.identity) {
        state.modal = "key-new";
        state.modalData = {};
        render();
        return;
      }
      const parent = d.reply_to ? state.posts.get(d.reply_to) : undefined;
      await post(d.text, parent);
      await dropAgentDraft(d.id);
      return;
    }

    case "draft-edit": {
      const d = state.agentDrafts.find((x) => x.id === data.id);
      if (!d) return;
      if (d.reply_to && state.posts.has(d.reply_to)) {
        state.modal = "reply";
        state.modalData = { id: d.reply_to, text: d.text };
      } else {
        setComposer(d.text);
        if (!["global", "foryou", "following"].includes(state.view)) state.view = "foryou";
      }
      await dropAgentDraft(d.id);
      return;
    }

    case "draft-discard":
      if (data.id) await dropAgentDraft(data.id);
      return;

    case "more":
      growList();
      render();
      return;

    case "refresh":
      if (!state.loading) void connectAndLoad();
      return;

    case "open-chat":
      setOpenChat(data.id ?? null);
      render();
      (app.scrollChatToEnd as () => void)();
      (app.scheduleStatusWrite as () => void)();
      return;

    case "close-chat":
      setOpenChat(null);
      render();
      return;

    case "send-chat": {
      const text = value("chat-text");
      if (!text || !data.id) return;
      const ta = document.getElementById("chat-text") as HTMLTextAreaElement | null;
      if (ta) ta.value = "";
      await sendChat(data.id, text);
      render();
      (app.scrollChatToEnd as () => void)();
      return;
    }

    case "chat-add-person":
      state.modalData = { ...state.modalData, count: String(Math.min(7, Number(state.modalData.count ?? 1) + 1)) };
      render();
      return;

    case "chats-retry": {
      // After a refusal (Wave) or a missing key: try opening chats again.
      await ensureChats(true);
      return;
    }

    case "publish-chat-key": {
      if (state.modalData.keyBusy) return;
      state.modalData = { ...state.modalData, keyBusy: "1" };
      setStatus("publishing your chat key and checking the relays…");
      render();
      const r = await publishAndCheckKey();
      state.modalData = { ...state.modalData, keyBusy: "" };
      setStatus(r.error ? r.error : r.relays > 0 ? `chat key is on ${r.relays} of ${r.total} relays${r.node ? ", including the wave relay" : ""}` : "no relay has your chat key: check the network page (relays must be up)");
      render();
      return;
    }

    case "chat-delete": {
      if (!data.id) return;
      if (state.modalData.confirmDelete !== data.id) {
        state.modalData = { ...state.modalData, confirmDelete: data.id };
        render();
        return;
      }
      state.modalData = {};
      await deleteChat(data.id);
      setStatus("chat deleted from this computer");
      render();
      return;
    }

    case "chat-reinvite": {
      if (!data.id) return;
      setStatus("resending invites…");
      render();
      setStatus(await reinvite(data.id));
      render();
      return;
    }

    case "copy-npub": {
      const me = selfPubkey(state);
      if (!me) return;
      const text = npubOf(me);
      let ok = false;
      try {
        await navigator.clipboard.writeText(text);
        ok = true;
      } catch {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        try { ok = document.execCommand("copy"); } catch { ok = false; }
        ta.remove();
      }
      setStatus(ok ? "your npub is copied. paste it to the person you want to chat with." : `your npub: ${text}`);
      render();
      return;
    }

    case "create-chat": {
      if (state.modalData.creating) return;
      const members = Array.from({ length: 7 }, (_, i) => value(`chat-m${i + 1}`)).filter(Boolean);
      state.modalData = { ...state.modalData, creating: "1" };
      render();
      const r = await createChat(value("chat-name"), members);
      state.modalData = { ...state.modalData, creating: "" };
      if (r.error) {
        render();
        return modalError(r.error);
      }
      state.modal = null;
      state.modalData = {};
      state.view = "chats";
      setOpenChat(r.id ?? null);
      render();
      return;
    }

    case "global-scope":
      state.settings.globalScope = data.scope === "wave" ? "wave" : "all";
      saveSettings();
      render();
      return;

    case "post-to": {
      const me = selfPubkey(state);
      if (!me) return;
      const mode = (data.mode as "all" | "wave" | "some") ?? "all";
      const cur = state.settings.postTo?.[me];
      state.settings.postTo = { ...(state.settings.postTo ?? {}), [me]: { mode, relays: mode === "some" ? cur?.relays ?? [...state.settings.relays] : undefined } };
      saveSettings();
      render();
      return;
    }

    case "post-to-relay": {
      const me = selfPubkey(state);
      const url = data.url ?? "";
      if (!me || !url) return;
      const cur = state.settings.postTo?.[me] ?? { mode: "some" as const, relays: [...state.settings.relays] };
      const set = new Set(cur.relays ?? []);
      if (set.has(url)) set.delete(url);
      else set.add(url);
      state.settings.postTo = { ...(state.settings.postTo ?? {}), [me]: { mode: "some", relays: state.settings.relays.filter((r) => set.has(r)) } };
      saveSettings();
      render();
      return;
    }

    case "reset-foryou":
      state.settings.forYouSince = Math.floor(Date.now() / 1000);
      saveSettings();
      setStatus("for you starts fresh from your next likes");
      render();
      return;

    case "open-link":
      if (data.url) await state.host.openExternal(data.url).catch(() => undefined);
      return;

    case "modal":
      state.modal = data.modal ?? null;
      state.modalData = { ...data };
      render();
      return;

    case "wavey-topic":
      if (data.topic) await askWavey(data.topic);
      return;

    case "wavey-ask":
      await askWavey();
      return;

    case "close-modal":
    case "overlay":
      state.modal = null;
      state.modalData = {};
      render();
      return;

    case "consent-continue": {
      const box = document.getElementById("consent-ok") as HTMLInputElement | null;
      if (!box?.checked) return modalError("tick “I understand” to continue.");
      state.settings.consent = true;
      saveSettings();
      state.modal = selfPubkey(state) ? null : "key-new";
      void connectAndLoad();
      render();
      return;
    }

    case "create-key": {
      const name = value("key-name");
      const bio = value("key-bio");
      if (state.identity && state.settings.passphraseLock) return modalError("remove the passphrase lock (settings) to use more than one account.");
      const secret = newSecretKey();
      const identity = identityFromSecretKey(secret);
      await state.host.secrets.set(SECRET_NSEC, identity.nsec);
      await rememberAccount(identity.nsec, identity.pubkey, name);
      state.identity = identity;
      state.settings.pubkey = identity.pubkey;
      state.settings.profile = { name, about: bio };
      saveSettings();
      state.modal = "backup";
      state.modalData = { nsec: identity.nsec, fresh: "1" };
      render();
      if (name || bio) void publishProfile(name, bio);
      return;
    }

    case "import-key": {
      const input = value("import-key");
      const pass = value("import-pass");
      const secret = importSecretKey(input, pass || undefined);
      if (!secret) return modalError("that is not an nsec, ncryptsec or 64 character hex key.");
      if (state.identity && state.settings.passphraseLock) return modalError("remove the passphrase lock (settings) to use more than one account.");
      const identity = identityFromSecretKey(secret);
      await state.host.secrets.set(SECRET_NSEC, identity.nsec);
      await state.host.secrets.set(SECRET_NCRYPTSEC, null);
      await rememberAccount(identity.nsec, identity.pubkey, "");
      if (state.settings.accounts.length > 1) {
        state.modal = null;
        activateAccount(identity);
        return;
      }
      state.identity = identity;
      state.locked = false;
      state.settings.pubkey = identity.pubkey;
      state.settings.passphraseLock = false;
      saveSettings();
      state.modal = null;
      render();
      void connectAndLoad();
      return;
    }

    case "copy-nsec": {
      const nsec = String(state.modalData.nsec ?? state.identity?.nsec ?? "");
      try {
        await navigator.clipboard.writeText(nsec);
        setStatus("key copied");
      } catch {
        setStatus("could not copy; select the text instead");
      }
      return;
    }

    case "save-backup": {
      const nsec = String(state.modalData.nsec ?? "");
      const pass = value("backup-pass");
      if (!pass) return modalError("enter a passphrase for the encrypted backup.");
      try {
        const key = importSecretKey(nsec);
        if (!key) throw new Error("bad key");
        const ncryptsec = encryptSecretKey(key, pass);
        const saved = await state.host.saveFile("wave-post-backup.ncryptsec.txt", ncryptsec);
        if (saved === false) return modalError("not saved. try again, or copy the key instead.");
        setStatus("encrypted backup saved");
        const el = document.getElementById("modal-err");
        if (el) {
          el.textContent = "encrypted backup saved. press done when you're ready.";
          el.classList.add("ok");
        }
      } catch (err) {
        modalError(String(err));
      }
      return;
    }

    case "backup-done": {
      const lock = document.getElementById("backup-lock") as HTMLInputElement | null;
      const pass = value("backup-pass");
      if (lock?.checked) {
        if (!pass) return modalError("a passphrase is needed to lock the app.");
        if (state.settings.accounts.length > 1) return modalError("the passphrase lock works with one account. remove the other accounts first, or untick the lock.");
        const key = state.identity?.secretKey;
        if (key) {
          const ncryptsec = encryptSecretKey(key, pass);
          await state.host.secrets.set(SECRET_NCRYPTSEC, ncryptsec);
          await state.host.secrets.set(SECRET_NSEC, null);
          if (state.identity) await state.host.secrets.set(acctSecret(state.identity.pubkey), null);
          state.settings.passphraseLock = true;
          saveSettings();
        }
      }
      state.modal = null;
      if (state.settings.accounts.length > 1 && state.modalData.fresh !== undefined && state.identity) {
        activateAccount(state.identity);
        return;
      }
      setStatus("you're all set");
      render();
      void connectAndLoad();
      return;
    }

    case "unlock": {
      const pass = value("unlock-pass");
      const ncryptsec = await state.host.secrets.get(SECRET_NCRYPTSEC);
      if (!ncryptsec) return modalError("no locked key found.");
      try {
        const key = importSecretKey(ncryptsec, pass);
        if (!key) throw new Error("wrong passphrase");
        const identity = identityFromSecretKey(key);
        state.identity = identity;
        state.settings.pubkey = identity.pubkey;
        state.locked = false;
        state.modal = null;
        render();
        void connectAndLoad();
      } catch {
        modalError("wrong passphrase.");
      }
      return;
    }

    case "save-relay": {
      const url = normalizeRelayUrl(value("relay-url"));
      if (!url) return modalError("that is not a wss:// or ws:// relay url.");
      const old = data.url;
      if (old) {
        state.settings.relays = state.settings.relays.map((r) => (r === old ? url : r));
      } else if (!state.settings.relays.includes(url)) {
        state.settings.relays.push(url);
      }
      state.relayStatus.set(url, false);
      saveSettings();
      pool.setRelays(currentRelays());
      state.modal = null;
      render();
      return;
    }

    case "add-account":
      if (state.settings.passphraseLock && !state.host.accounts) {
        setStatus("remove the passphrase lock to use more than one account");
        render();
        return;
      }
      state.modal = "key-new";
      state.modalData = { adding: "1" };
      render();
      return;

    case "switch-account":
      if (data.pubkey && data.pubkey !== selfPubkey(state)) await switchAccount(data.pubkey);
      return;

    case "remove-account": {
      const pk = data.pubkey;
      if (!pk || pk === selfPubkey(state)) return;
      await state.host.secrets.set(acctSecret(pk), null);
      state.settings.accounts = state.settings.accounts.filter((a) => a.pubkey !== pk);
      saveSettings();
      setStatus("account removed from this computer");
      render();
      return;
    }

    case "remove-relay":
      if (data.url) state.settings.relays = state.settings.relays.filter((r) => r !== data.url);
      saveSettings();
      pool.setRelays(currentRelays());
      render();
      return;

    case "reset-relays":
      state.settings.relays = [...defaultSettings().relays];
      saveSettings();
      pool.setRelays(currentRelays());
      render();
      return;

    case "save-pow": {
      const n = Number(value("set-pow"));
      if (!Number.isFinite(n) || n < 0 || n > 32) return modalError("difficulty must be 0 to 32.");
      state.settings.minDifficulty = Math.floor(n);
      saveSettings();
      render();
      return;
    }

    case "toggle-everyone":
      state.settings.showEveryone = !state.settings.showEveryone;
      saveSettings();
      render();
      return;

    case "show-backup":
      state.modalData = { nsec: state.identity?.nsec ?? "" };
      state.modal = "backup";
      render();
      return;

    case "toggle-lock": {
      if (state.settings.passphraseLock) {
        state.settings.passphraseLock = false;
        await state.host.secrets.set(SECRET_NCRYPTSEC, null);
        if (state.identity) await state.host.secrets.set(SECRET_NSEC, state.identity.nsec);
        saveSettings();
        setStatus("passphrase lock removed");
      } else {
        state.modalData = { nsec: state.identity?.nsec ?? "" };
        state.modal = "backup";
      }
      render();
      return;
    }

    case "export-rss": {
      const me = selfPubkey(state);
      if (!me) return;
      const mine = [...state.posts.values()].filter((p) => p.pubkey === me).sort((a, b) => a.created_at - b.created_at);
      const atom = exportPostsAtom(mine, { title: authorName(state, me), npub: npubOf(me) });
      await state.host.saveFile("wave-post.xml", atom);
      setStatus("exported your posts as atom");
      render();
      return;
    }

    case "opml-import": {
      const text = value("opml-text");
      if (!text) return modalError("paste an opml file first.");
      const feeds = parseOpml(text);
      if (feeds.length === 0) return modalError("no feeds found in that opml.");
      for (const f of feeds) addFeed(state, f.url, f.title);
      saveSettings();
      state.modal = null;
      render();
      void refreshFeeds();
      return;
    }

    case "opml-export": {
      const opml = buildOpml(state.settings.feeds);
      await state.host.saveFile("wave-post-feeds.opml", opml);
      setStatus("exported opml");
      return;
    }

    case "add-blocklist": {
      // Accept an npub or hex pubkey.
      const pubkey = resolvePubkey(value("blocklist-key"));
      if (!pubkey) return modalError("paste an npub or a 64 character hex pubkey.");
      if (!state.settings.blocklists.includes(pubkey)) state.settings.blocklists.push(pubkey);
      saveSettings();
      state.modal = null;
      render();
      void connectAndLoad();
      return;
    }

    case "remove-blocklist":
      if (data.pubkey) state.settings.blocklists = state.settings.blocklists.filter((k) => k !== data.pubkey);
      saveSettings();
      recompute(state);
  bumpData();
      render();
      return;

    case "add-feed": {
      const url = value("feed-url");
      if (!/^https?:\/\//.test(url)) return modalError("feeds must be http(s) urls.");
      const title = value("feed-title") || new URL(url).hostname;
      addFeed(state, url, title);
      saveSettings();
      state.modal = null;
      render();
      void refreshFeeds();
      return;
    }

    case "remove-feed":
      if (data.url) removeFeed(state, data.url);
      saveSettings();
      render();
      return;

    case "refresh-feeds":
      void refreshFeeds();
      return;

    case "rss-open":
      if (data.url) await state.host.openExternal(data.url).catch(() => undefined);
      return;

    case "rss-share": {
      const title = data.title ?? "";
      const url = data.url ?? "";
      setComposer(limitGraphemes(`${title}${title ? " " : ""}${url}`.trim(), 280));
      state.view = "foryou";
      render();
      return;
    }

    case "save-profile": {
      const name = value("profile-name");
      const about = value("profile-bio");
      await publishProfile(name, about);
      state.modal = null;
      render();
      return;
    }

    case "send-reply": {
      const text = value("reply-text");
      const parent = state.posts.get(data.id ?? "");
      if (!parent) return modalError("that post is gone.");
      if (!text) return modalError("write a reply first.");
      await post(text, parent);
      return;
    }

    case "post":
      await post(getComposer());
      return;

    case "start-private": {
      const ok = await state.host.network.startPrivate();
      const status = await state.host.network.status();
      state.network = status;
      setStatus(ok ? "private route started" : "no tor or arti found on this computer");
      render();
      if (ok) void connectAndLoad();
      return;
    }

    case "set-mode": {
      const mode = data.mode === "direct" ? "direct" : "private";
      state.settings.mode = mode;
      saveSettings();
      await state.host.network.setMode(mode);
      state.network = await state.host.network.status();
      render();
      void connectAndLoad();
      return;
    }

    case "run-search": {
      state.search = value("search-text");
      state.modal = null;
      render();
      return;
    }

    case "why":
      state.modal = "why";
      render();
      return;

    case "help":
      state.modal = "help";
      render();
      return;

    case "mint-explain":
      state.modal = "mint-explain";
      render();
      return;

    case "mint-pin": {
      if (!state.host.chain.canMint || !state.host.chain.mintBadge) {
        state.modal = "mint-explain";
        render();
        return;
      }
      const post = state.posts.get(data.id ?? "");
      if (!post) return;
      const dry = await state.host.chain.mintBadge({ kind: "pin", event: post, dryRun: true });
      state.modalData = { id: post.id, fee: dry.feeTfuel };
      state.modal = "mint-pin";
      render();
      return;
    }

    case "confirm-pin": {
      const post = state.posts.get(data.id ?? "");
      if (!post || !state.host.chain.mintBadge) return;
      const res = await state.host.chain.mintBadge({ kind: "pin", event: post });
      setStatus(res.ref ? `pinned on theta: ${res.ref}` : "mint was not completed");
      state.modal = null;
      render();
      return;
    }

    case "dry-run-badge": {
      const address = value("badge-address");
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return modalError("that is not a theta wallet address.");
      const me = state.identity;
      if (!me || !state.host.chain.mintBadge) {
        state.modal = "mint-explain";
        render();
        return;
      }
      const template = { kind: NOSTR_KINDS.badgeProof, created_at: Math.floor(Date.now() / 1000), tags: [["d", "wave.post.badge"]], content: address.toLowerCase() };
      const proof = await signTemplate(template);
      const dry = await state.host.chain.mintBadge({ kind: "profile", event: proof, dryRun: true });
      state.modalData = { fee: dry.feeTfuel, proof };
      state.modal = "mint-badge-confirm";
      render();
      return;
    }

    case "confirm-badge": {
      const proof = state.modalData.proof as NostrEvent | undefined;
      if (!proof || !state.host.chain.mintBadge) return;
      const res = await state.host.chain.mintBadge({ kind: "profile", event: proof });
      setStatus(res.ref ? `theta badge minted: ${res.ref}` : "mint was not completed");
      state.modal = null;
      render();
      return;
    }

    default:
      return;
  }
}

/** Accept an npub or 64-char hex pubkey and return hex. */
