import { npubOf } from "../lib/keys";
// Modal markup. Handlers live in main.ts and are keyed by `state.modal`.
import type { Post, State } from "../state";
import { authorName } from "../state";
import { CONSENT_POINTS } from "../config";
import { escapeHtml, relativeTime } from "../lib/text";
import { relayFullUrl } from "../lib/relayLabel";

function shell(title: string, body: string, actions: string, hint = ""): string {
  return `
  <div class="overlay" data-action="overlay">
    <div class="modal" role="dialog" aria-label="${escapeHtml(title)}">
      <h2>${escapeHtml(title)}</h2>
      ${body}
      ${hint ? `<div class="hint">${hint}</div>` : ""}
      <div class="actions">${actions}</div>
    </div>
  </div>`;
}

const cancel = `<button class="btn ghost" data-action="close-modal">cancel</button>`;

function selfNpub(state: State): string {
  const me = state.identity?.pubkey ?? state.settings.pubkey;
  return me ? npubOf(me) : "";
}

export function renderModal(state: State): string {
  const data = state.modalData;
  switch (state.modal) {
    case "consent": {
      const points = CONSENT_POINTS.map((p) => `<li>${escapeHtml(p)}</li>`).join("");
      return shell(
        "wave | post",
        `<p>a public, text-only feed on nostr. it keeps working when the big clouds go down, and you need no wave account: your key is your account.</p>
         <p>before you start, these four things are true:</p>
         <ul>${points}</ul>
         <label class="check"><input type="checkbox" id="consent-ok" /> <span>I understand</span></label>
         <div class="err" id="modal-err"></div>`,
        `<button class="btn" data-action="consent-continue">continue</button>`,
      );
    }

    case "key-new": {
      const adding = !!data.adding;
      if (state.host.accounts) {
        // Wave dApp: Wave makes and keeps the key in its own window; this app never sees it.
        return shell(
          adding ? "add an account" : "sign in",
          `<p>on nostr your key is your account. wave keeps it (your system keychain in wave desktop, encrypted in this browser on wave web) and signs for wave | post, so this app never sees it.</p>
           <div class="err" id="modal-err"></div>`,
          `${cancel}<button class="btn ghost" data-action="import-key">use my key</button><button class="btn" data-action="create-key">create an account</button>`,
        );
      }
      return shell(
        adding ? "add an account" : "sign in",
        `<p>${adding ? "add another account to this computer, like a news or project account. you can switch between accounts in settings." : "on nostr your key is your account. there's no password and no server account. sign in with a key you already have, or create one here: it's made on this computer and never leaves it."}</p>
         <div class="field"><span>name</span><input type="text" id="key-name" maxlength="40" placeholder="your name" /></div>
         <div class="field"><span>short bio (optional)</span><textarea id="key-bio" maxlength="200" placeholder="public notes, no servers"></textarea></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn ghost" data-action="modal" data-modal="import">sign in with my key</button><button class="btn" data-action="create-key">create key</button>`,
      );
    }

    case "import": {
      return shell(
        "import a key",
        `<p>paste an <b>nsec</b>, an encrypted <b>ncryptsec</b> (with its passphrase) or a 64 character hex key.</p>
         <div class="field"><span>key</span><input type="password" id="import-key" autocomplete="off" spellcheck="false" /></div>
         <div class="field"><span>passphrase (ncryptsec only)</span><input type="password" id="import-pass" autocomplete="off" /></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="import-key">import</button>`,
      );
    }

    case "backup": {
      const nsec = String(data.nsec ?? "");
      return shell(
        "back up your key",
        `<p>this is the only copy you will see. write it down or save it now.</p>
         <div class="mono-box" id="nsec-box">${escapeHtml(nsec)}</div>
         <div class="field" style="margin-top:10px"><span>passphrase for an encrypted backup file (nip-49)</span><input type="password" id="backup-pass" autocomplete="off" /></div>
         <label class="check"><input type="checkbox" id="backup-lock" /> <span>lock this app with the passphrase (keep the key as ncryptsec)</span></label>
         <div class="err" id="modal-err"></div>`,
        `<button class="btn ghost" data-action="copy-nsec">copy</button><button class="btn ghost" data-action="save-backup">save encrypted backup</button><button class="btn" data-action="backup-done">done, i've saved it</button>`,
        "losing your key means losing the account. nobody can recover it.",
      );
    }

    case "unlock": {
      return shell(
        "unlock",
        `<p>your key is locked with a passphrase.</p>
         <div class="field"><span>passphrase</span><input type="password" id="unlock-pass" autocomplete="off" /></div>
         <div class="err" id="modal-err"></div>`,
        `<button class="btn" data-action="unlock">unlock</button>`,
      );
    }

    case "opml-import": {
      return shell(
        "import opml",
        `<p>paste an opml file from another reader. feeds are added, nothing is uploaded.</p>
         <div class="field"><span>opml</span><textarea id="opml-text" spellcheck="false"></textarea></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="opml-import">import</button>`,
      );
    }

    case "search": {
      return shell(
        "search loaded posts",
        `<div class="field"><span>text or name (only what is already loaded)</span><input type="text" id="search-text" value="${escapeHtml(state.search)}" autocomplete="off" /></div>`,
        `${cancel}<button class="btn" data-action="run-search">search</button>`,
      );
    }

    case "help": {
      const rows: Array<[string, string]> = [
        ["j / k", "move down / up the list"],
        ["g g", "global"],
        ["g h", "for you"],
        ["l", "like / unlike"],
        ["enter", "open thread"],
        ["g f", "following"],
        ["g m", "mentions"],
        ["g r", "feeds (rss)"],
        ["g p", "profile"],
        ["g n", "network"],
        ["g e", "everyone (when enabled)"],
        [",", "settings"],
        ["n", "new post"],
        ["r", "reply to the selected post"],
        ["m", "mute the selected author"],
        ["/", "search loaded posts"],
        ["enter", "post (ctrl+enter also posts)"],
        ["esc", "close this, clear search"],
        ["?", "this help"],
      ];
      return shell(
        "keys",
        `<div>${rows.map(([k, d]) => `<div class="row"><span><kbd>${k}</kbd></span><span class="mut">${d}</span></div>`).join("")}</div>`,
        `<button class="btn" data-action="close-modal">close</button>`,
      );
    }

    case "why": {
      const entries = [...state.hidden.entries()];
      const rows = entries
        .map(([id, reasons]) => {
          const post = state.posts.get(id);
          const who = post ? authorName(state, post.pubkey) : id.slice(0, 10);
          const text = post ? post.content.slice(0, 90) : "";
          return `<div class="list-row"><span>${escapeHtml(who)}: ${escapeHtml(text)}${text.length >= 90 ? "…" : ""}</span><span class="bad">${escapeHtml(reasons.join(", "))}</span></div>`;
        })
        .join("");
      return shell(
        "why hidden?",
        `<p>filtering is local. nothing is deleted from the network.</p>${rows || '<div class="mut">nothing hidden here.</div>'}`,
        `<button class="btn" data-action="close-modal">close</button>`,
      );
    }

    case "relay-add":
    case "relay-edit": {
      const url = state.modal === "relay-edit" ? relayFullUrl(String(data.url ?? "")) : "";
      return shell(
        state.modal === "relay-edit" ? "edit relay" : "add relay",
        `<div class="field"><span>relay url (full url, only shown here)</span><input type="url" id="relay-url" value="${escapeHtml(url)}" placeholder="wss://relay.example" spellcheck="false" /></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="save-relay">save</button>`,
      );
    }

    case "feed-add": {
      return shell(
        "add a feed",
        `<p>rss 2.0, rss 1.0/rdf, atom and json feed all work. feeds are fetched through the host, never by the page.</p>
         <div class="field"><span>feed url</span><input type="url" id="feed-url" placeholder="https://example.com/feed.xml" spellcheck="false" /></div>
         <div class="field"><span>name (optional)</span><input type="text" id="feed-title" maxlength="60" /></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="add-feed">add</button>`,
      );
    }

    case "reply": {
      const parent = state.posts.get(String(data.id ?? ""));
      if (!parent) return shell("reply", "<p>that post is gone.</p>", cancel);
      return shell(
        "reply",
        `<div class="hint" style="margin-bottom:8px">to ${escapeHtml(authorName(state, parent.pubkey))} · ${relativeTime(parent.created_at)}</div>
         <div class="mono-box">${escapeHtml(parent.content.slice(0, 400))}</div>
         <div class="field" style="margin-top:10px"><span>your reply (280 graphemes, proof of work 16)</span><textarea id="reply-text" maxlength="2000">${escapeHtml(String(data.text ?? ""))}</textarea></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="send-reply" data-id="${parent.id}">reply</button>`,
      );
    }

    case "profile-edit": {
      const me = state.identity?.pubkey ?? "";
      const profile = me ? state.profiles.get(me) : null;
      return shell(
        "edit profile",
        `<div class="field"><span>name</span><input type="text" id="profile-name" maxlength="40" value="${escapeHtml(profile?.name ?? state.settings.profile.name)}" /></div>
         <div class="field"><span>bio</span><textarea id="profile-bio" maxlength="200">${escapeHtml(profile?.about ?? state.settings.profile.about)}</textarea></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="save-profile">publish kind 0</button>`,
      );
    }

    case "chat-new": {
      return shell(
        "new private chat",
        `<p>only the people in the chat can read it, up to 8 including you. each person needs to have opened wave | post once (that publishes their chat key).</p>
         <div class="field"><span>chat name (optional)</span><input type="text" id="chat-name" maxlength="60" placeholder="wave team" /></div>
         <div class="field"><span>you</span><input type="text" id="chat-me" value="${escapeHtml(selfNpub(state))}" readonly /></div>
         ${Array.from({ length: Math.min(7, Math.max(1, Number(data.count ?? 1))) }, (_, i) => `<div class="field"><span>person ${i + 2} (npub)</span><input type="text" id="chat-m${i + 1}" spellcheck="false" autocomplete="off" placeholder="npub1…" /></div>`).join("")}
         ${Number(data.count ?? 1) < 7 ? `<button class="btn small ghost" data-action="chat-add-person">+ add person</button>` : `<p class="mut">that's the most: 8 people including you.</p>`}
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="create-chat" ${data.creating ? "disabled" : ""}>${data.creating ? "starting…" : "start chat"}</button>`,
      );
    }

    case "mint-explain": {
      return shell(
        "wave badges",
        `<p>wave badges are proofs minted on theta. this app verifies them, and can pin a post or badge a profile only where minting is allowed.</p>
         <p>Mint badges from Wave Post inside Wave desktop.</p>`,
        `<button class="btn" data-action="close-modal">close</button>`,
      );
    }

    case "mint-pin": {
      const post = state.posts.get(String(data.id ?? ""));
      return shell(
        "pin this post on theta",
        `<p>a public brainvault v3 card will be minted with this post inside it. anyone can pin any valid post; your address is shown as “pinned by 0x…”.</p>
         <div class="mono-box">${escapeHtml(post?.content.slice(0, 300) ?? "")}</div>
         <div class="row" style="margin-top:10px"><span>fee from dry run</span><span class="acc">${escapeHtml(String(data.fee ?? "?"))} tfuel</span></div>
         <p class="hint">wave desktop opens its approval window, runs the dry run and verifies the mint on chain. nothing is sent from this window.</p>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="confirm-pin" data-id="${escapeHtml(String(data.id ?? ""))}">mint</button>`,
      );
    }

    case "mint-badge": {
      return shell(
        "theta badge for this profile",
        `<p>sign a kind 30078 proof with your key, then mint the card. the card creator must be the wallet address in the proof.</p>
         <div class="field"><span>theta wallet address (0x…)</span><input type="text" id="badge-address" placeholder="0x…" spellcheck="false" /></div>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="dry-run-badge">check fee</button>`,
      );
    }

    case "mint-badge-confirm": {
      return shell(
        "mint theta badge",
        `<div class="row"><span>fee from dry run</span><span class="acc">${escapeHtml(String(data.fee ?? "?"))} tfuel</span></div>
         <p class="hint">wave desktop opens its approval window and verifies the mint on chain.</p>
         <div class="err" id="modal-err"></div>`,
        `${cancel}<button class="btn" data-action="confirm-badge">mint</button>`,
      );
    }

    default:
      return "";
  }
}

/** Small confirmation used for openExternal and destructive actions. */
export function confirmModal(title: string, text: string, action: string, label: string, data = ""): string {
  return shell(
    title,
    `<p>${escapeHtml(text)}</p>`,
    `${cancel}<button class="btn" data-action="${action}" ${data}>${escapeHtml(label)}</button>`,
  );
}

export type { Post };
