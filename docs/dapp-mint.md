# wave | post as a Wave dApp

The same UI also runs as a Wave dApp at `post.dapps.theta`, inside Wave desktop and Wave Web. The dApp
build (`npm run dapp:packet` in `ui/`) writes a packet to `ui/dapp-packet/post/`: the app split into
code files of at most 16 KB each plus a `wave.dapp.json` manifest. Every file is minted as a public card
on Theta, and Wave reads each card back and checks its sha256 before the app runs.

The dApp never holds keys or talks to relays itself. It asks the host through these permissions:

- `nostr`: the host keeps the account key and the relay connections, and signs, publishes and
  subscribes for the app. Wave desktop sends this over Tor; Wave Web goes through its relay gateway.
- `chat`: the host gives the app a one-way chat seed derived from the account key and signs chat
  messages and invites itself. Wave asks once per dApp before allowing it.
- `agent`: the app offers its five tools (feed, search, thread, status, draft) to Wave's assistant.
  Wave asks once per dApp, the user can turn it off, and the only write is a draft the user posts or
  discards.

## Testing a build

In Wave, dApps › **Run a dApp folder** › pick `ui/dapp-packet/post`. Check that relays come up, Global
loads, posting, likes, threads, Wavey (`w`), chats (`g c`) and the assistant tools all work. Nothing is
minted when running a folder.

## Minting

Official builds are minted by Wave's bundle signer in Wave OS (Admin › Sign dApp › Bundle). It checks the
packet (file count, sizes, permissions and a secret scan), mints one card per file and reads each back,
then mints the manifest and listing and points `post.dapps.theta` at the listing. An interrupted run
resumes without minting a card twice.

For an update, rebuild the packet and run the bundle signer again: files that did not change match their
existing cards and are reused, so only changed files are minted, plus a new manifest and listing.
