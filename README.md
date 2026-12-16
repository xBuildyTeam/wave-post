# Wave Post

A public, text-only feed on [Nostr](https://nostr.com) that keeps working when the big clouds go down.
Your key is your account: there is no server account and nothing to sign up for. By default every
connection goes through Tor, so relays see the route and not your IP address.

Wave Post is built for [Omarchy](https://omarchy.org) first. The same UI also runs inside Wave desktop
and as a dApp on Wave Web.

![Wave Post](docs/ui-screenshot.png)

## Features

- Global, For You and Following feeds, mentions, threaded replies and likes. For You is ranked on your
  own computer from what you like and reply to.
- Private route over arti (Tor). If it is off, Wave Post connects to nothing until you choose to connect
  directly. IP addresses and raw relay addresses are never shown on screen.
- Private chats, one-to-one or in groups of up to 8, with post-quantum chat keys (ML-KEM-1024 + P-384),
  signed hash-chained messages and sealed drop-offs that expire after 7 days.
- Local spam filtering: proof of work (NIP-13), mute lists, shared block lists and simple heuristics.
  Nothing is deleted from the network.
- RSS, Atom and JSON Feed reading, OPML import and export, and your own posts as an Atom file.
- No remote images or link previews. Links open in your browser after a confirmation.
- The Omarchy theme, read from your current `colors.toml`, and keyboard shortcuts throughout (`?` lists them).
- Wavey, an offline help guide built into the app.
- An MCP server for agents on your computer, which can read and leave drafts but never post.

## Install on Omarchy or Arch

```sh
git clone https://github.com/xBuildyTeam/wave-post.git
cd wave-post/packaging/arch
makepkg -si
```

This builds the app from the tagged release and pulls in `arti`, `webkit2gtk-4.1` and `gnome-keyring`.
Your key is stored in the system keyring through the Secret Service. Start it from the app launcher or
with `wave-post`.

### Bar widget

`omarchy/plugin` is a read-only bar widget that shows unread chats, mentions and drafts, and the latest
posts on hover. It reads the status file Wave Post writes and never writes anything.

```sh
cp -r omarchy/plugin ~/.config/omarchy/plugins/xbuildy.wave-post
omarchy bar put xbuildy.wave-post --section right
```

## Local agents

`wave-post mcp` is an MCP server over stdio. It reads the feed Wave Post has saved on this computer and
offers five tools: feed, search, thread, status and draft. It opens no ports, holds no keys and never
sees private chats. A draft shows up under agent drafts in the app, where you post, edit or discard it.

```sh
claude mcp add wave-post -- wave-post mcp
```

## Build from source

You need Node 22 or newer, Rust, and the Tauri 2 system libraries (`webkit2gtk-4.1`, `libsecret`).

```sh
npm ci                 # also installs ui/
npm test               # UI tests, then cargo check and cargo test
npm run build          # builds ui/dist
cargo build --release --locked --manifest-path src-tauri/Cargo.toml
```

`npm --prefix ui run dev` runs the UI in a browser with a development host that stores everything in
local storage and connects directly.

## Layout

```
ui/              the app: TypeScript and Vite, no UI framework
  src/host/      the Host interface, the only way the UI reaches the OS
  src/lib/       protocol, feeds, spam, chats, RSS and badges, each with tests in ui/test
src-tauri/       the Tauri 2 shell: keyring, private route, guarded fetch, theme, MCP server
packaging/arch/  PKGBUILD
omarchy/plugin/  bar widget
docs/            design notes and mockup
```

[SPEC.md](SPEC.md) is the design the code follows. [docs/nodes-and-private-chats.md](docs/nodes-and-private-chats.md)
covers the chat design, and [docs/dapp-mint.md](docs/dapp-mint.md) the Wave dApp build.

## Security

Please report security issues privately through GitHub's
[Report a vulnerability](https://github.com/xBuildyTeam/wave-post/security/advisories/new) form rather
than in a public issue.

## License

@LICENSE_LINE@
