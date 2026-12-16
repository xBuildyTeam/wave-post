# Wave Post design

Wave Post is a public, text-only feed on Nostr that keeps working when big clouds (Cloudflare and friends) go down. It needs no Wave account. Your key is your account. Wave badges are optional proofs minted on Theta.

This is the design the code follows; source comments point at its sections ("SPEC sec 7"). v1 ships as (1) a pop-out window in Wave desktop and (2) a standalone app packaged for Omarchy. Windows, Mac and Android standalone builds come later from the same code (Tauri 2). Wave badge minting is built in. `docs/mockup.png` / `docs/mockup.html` is the design reference.

## 1. Repo layout

```
ui/                 shared web app (TypeScript + Vite, no UI framework, deps: nostr-tools and the @noble crypto libraries)
  src/host/types.ts the Host interface below (the only way the UI reaches the OS)
  src/host/tauri.ts Tauri host (invoke)
  src/host/web.ts   dev/test host (localStorage, direct network) used by tests and `npm run dev`
src-tauri/          Tauri 2 shell for the standalone app (Linux first)
docs/               mockup and design notes
packaging/arch/     PKGBUILD for Arch and Omarchy
omarchy/plugin/     read-only Omarchy bar widget
.github/workflows/ci.yml   ui tests + ui build + `cargo tauri build --no-bundle` on ubuntu; uploads ui/dist and the linux binary
```

The built UI (`ui/dist`: index.html + one JS + one CSS, relative paths) is what Wave desktop vendors. It must run from `file://` and inside a strict CSP: `default-src 'self'; connect-src wss: ws://*.onion ws://127.0.0.1:*; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; worker-src 'self' blob:`.

## 2. Host interface (ui/src/host/types.ts)

```ts
export interface Host {
  kind: "tauri" | "wave-desktop" | "web";
  secrets: { get(k: string): Promise<string | null>; set(k: string, v: string | null): Promise<void> }; // OS keyring / safeStorage
  store: { get<T>(k: string): Promise<T | null>; set(k: string, v: unknown): Promise<void> };           // plain prefs, follows cache, read state
  network: {
    status(): Promise<{ mode: "private" | "direct"; privateReady: boolean; detail: string }>; // detail never contains an IP
    setMode(m: "private" | "direct"): Promise<void>;      // may reload the window
    startPrivate(): Promise<boolean>;                      // start arti/tor if available
  };
  fetchText(url: string): Promise<{ status: number; text: string; contentType: string }>; // RSS; host enforces http(s) only, 1 MB cap, 15 s timeout, max 3 redirects, refuses private/loopback IP targets, same route as relays
  saveFile(name: string, text: string): Promise<boolean>;
  openExternal(url: string): Promise<void>;                // http(s) only, host asks the user to confirm
  theme(): Promise<Record<string, string> | null>;        // Omarchy colors.toml keys, or null
  onTheme(cb: (c: Record<string, string>) => void): void;
  chain: {
    readCard(ref: string): Promise<{ ref: string; creator: string; text: string; tags: string[]; shaOk: boolean } | null>; // Theta RPC read
    canMint: boolean;
    mintBadge?(req: { kind: "pin" | "profile"; event: NostrEvent; dryRun?: boolean }): Promise<{ ref?: string; dryRun: boolean; feeTfuel: string; hash?: string }>;
  };
}
```

## 3. Protocol

Nostr NIP-01. Kinds: 0 profile, 1 post, 3 follows, 5 delete request, 10000 mute list (public `p` tags), 1984 report, 1985 label (badge announcements), 30078 badge proof (NIP-78). NIP-10 reply tags, NIP-13 proof of work, NIP-19 npub/nsec/note, NIP-49 ncryptsec. Use `nostr-tools` (pure, nip19, nip49, nip13, nip10) and verify every incoming event's signature before showing it.

Posts: plain text, max 280 characters (count graphemes with Intl.Segmenter). Nothing loads remote images or link previews. Links render as text; clicking asks the host to open them externally.

## 4. Screens (match the mockup)

Left rail: global, for you, following, mentions, chats, feeds (rss), profile, network, settings, wavey (offline help), with `g g`-style shortcuts. Center: composer (280 counter, "to N relays", post with Enter/Ctrl+Enter) and the list. Right panel: network (private route status), relays (name + dot), feeds. Footer: key hints (j/k move, n new post, r reply, s repost-as-quote not needed in v1, m mute, / search loaded posts, ? help). Selected post gets an accent left border.

First run:
1. Consent screen, one checkbox "I understand" required: posts are public and copies can't be recalled; the private route hides your IP from relays (on by default), turning it off shows your IP to every relay; deletes are only requests; losing your key means losing the account and nobody can recover it.
2. Create a key or import (nsec, ncryptsec, or hex). Name + short bio (kind 0).
3. Backup: show the nsec once with copy, offer an encrypted backup file (ncryptsec, NIP-49) via saveFile, and an optional passphrase lock (key kept in host secrets as ncryptsec when locked; as nsec otherwise).

## 5. Feeds

- **global** (default): every post from your relays after the spam filters, with a switch between posts made with Wave Post and all of Nostr.
- **for you**: ranked on this computer from your own likes and replies (people you follow, people they follow, Wave News); see `ui/src/lib/foryou.ts` for the scoring. Nothing about what you like leaves the device except the public likes themselves.
- **following**: only people you follow.
- **mentions**: posts with your `p` tag.
- **feeds (rss)**: RSS 2.0, RSS 1.0/RDF, Atom and JSON Feed fetched through `host.fetchText`, parsed with DOMParser, shown as plain text items tagged `rss`, refreshed every 15 min while open. OPML import and export. Items can be "shared" into the composer as title + link.
- **profile**: your posts and anyone's profile; follow/unfollow, mute, report.
- "Export my posts as RSS": builds an Atom file of your own kind 1 posts and saves it via `saveFile`.

## 6. Spam

All filtering is local; nothing is deleted from the network.
1. Proof of work: your own posts are mined to NIP-13 difficulty 16 by default (Web Worker, show "stamping…", cancelable). In **everyone** and for replies from strangers, posts below the minimum difficulty (setting, default 16) are hidden unless the author is in your web of trust.
2. Mute list: kind 10000, public `p` tags, synced to relays.
3. Shared block lists: subscribe to other keys' kind 10000 lists (Settings > Block lists). Default list key is a config constant `WAVE_BLOCKLIST_PUBKEY` (empty until Wave creates its key); users can remove it or add others.
4. Local heuristics (each with a reason shown on "why hidden?"): the same text from 3+ authors within 10 minutes; more than 2 links; an author posting more than 10 times a minute; a post that is only links.
5. Report: kind 1984 with type `spam` (or `impersonation`, `illegal`), and the author is muted locally.

## 7. Network and IP privacy

- Never display an IP address anywhere. Relays are shown by host name without `wss://` and path (e.g. `nos.lol`). A relay whose host is an IP literal shows as "custom relay". Full URLs only appear in Settings > Relays > Edit.
- Private route: relays and RSS go through a local SOCKS5 proxy (remote DNS). Tauri: spawn `arti proxy -p <port>` if `arti` is on PATH, else use a running Tor at 127.0.0.1:9050 or 9150; the webview is created with `proxy_url("socks5://127.0.0.1:<port>")`; reqwest uses the same proxy for fetchText. Wave desktop: session partition `persist:wavepost` with `setProxy({ proxyRules: "socks5://127.0.0.1:<port>" })`.
- If the private route isn't ready, the app connects to nothing and shows: "Private route is off. Start it, or connect directly (relays will see your IP)." Direct mode is a remembered choice with that warning.
- Default relays (not behind Cloudflare as of 2026-12-09): nos.lol, relay.snort.social, offchain.pub, nostr.oxtr.dev, nostr.bitcoiner.social, nostr.einundzwanzig.space. Users add/remove relays; "reset to defaults".

## 8. Wave badges (Theta)

Two kinds, both public BrainVault v3 cards (contract 0xdb8230f5a2859fca29e0ae6c8521784c1a34dc90), minted only where `host.chain.canMint` (Wave desktop). The standalone app verifies badges and, for minting, explains: "Mint badges from Wave Post inside Wave desktop."

- **Pin a post** ("pinned on theta"): card text = `{"schema":"wave.post.pin/1","event":<the full signed kind 1 event>}`, tags `["wavepost","wavepost:pin","wp:" + event.id.slice(0,40)]`. Anyone may pin any valid post; the card creator is shown as "pinned by 0x…".
- **Profile badge** ("Theta badge"): the user signs a kind 30078 event, tags `[["d","wave.post.badge"]]`, content = the wallet address (lowercase 0x…). Card text = `{"schema":"wave.post.badge/1","proof":<that signed event>}`, tags `["wavepost","wavepost:badge"]`. Valid only if the card creator equals the address in the proof.
- After a verified mint the app announces it on relays: profile badge → kind 0 gets field `"wave_badge":"v3:N"`; pin → kind 1985 with `["L","wave.post"],["l","pinned","wave.post"],["e",<id>],["r","v3:N"]`.
- Verification (on display, cached forever per ref): `readCard(ref)`, `shaOk`, schema matches, embedded event signature and id valid, for pins the event id matches the post, for badges creator == proof wallet and proof pubkey == profile pubkey. Anything else shows no badge.
- Wave desktop's main process rebuilds and re-verifies the card itself from the event (the window can't mint arbitrary text) and calls the existing `mintCards` flow, so the separate approval window, dry run setting and on-chain verification all apply. Show the fee from the dry run first.

## 9. Theme

Omarchy look: monospace UI (`"JetBrainsMono Nerd Font", "JetBrains Mono", ui-monospace, monospace`), square corners, 1px borders, 2px accent window border feel, lowercase section titles. Colors come from CSS variables mapped from Omarchy's `colors.toml` keys (background, foreground, accent, muted, selection, red, green, yellow, cyan, magenta, blue, dark_background, lighter_background, bright_foreground, dark_foreground). Tauri reads `~/.config/omarchy/current/theme/colors.toml` and re-reads on change, so theme switches apply live. Fallback is Tokyo Night (Omarchy's default).

## 10. Tests (vitest, run in CI)

Signing/verify against nostr-tools; fake or tampered events rejected; NIP-13 mining reaches the target and the counter checks it; grapheme counting; relay labels never show an IP (including IPv6 and URLs with userinfo); every spam rule; RSS/Atom/JSON Feed parsing and Atom export; badge verification (valid, wrong creator, tampered event, bad schema, shaOk false).

## 11. Private chats

One-to-one and groups up to 8, built on the design in `docs/nodes-and-private-chats.md`: post-quantum chat keys (ML-KEM-1024 + P-384) derived from the account key, a signed hash-chained message ledger with the same order for every member, sealed drop-offs that expire after 7 days, rotating mailbox tags and resync on return. Group members are fixed and there is no forward secrecy yet.

## 12. Local agents (Omarchy)

`wave-post mcp` is an MCP server over stdio for agents on the same computer (Claude Code, opencode). It reads the feed the app saved on disk and offers five tools: feed, search, thread, status and draft. It opens no ports, holds no keys, never sees private chats, and its only write is a draft the user posts or discards in the app.

## 13. Not in v1

Images, push notifications, search beyond loaded posts, Windows/Mac/Android standalone installers, chats with other Nostr apps, forward secrecy for chats.
