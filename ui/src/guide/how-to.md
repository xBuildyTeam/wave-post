# Wave | Post how-to

Draft for Wavey's knowledge cards. Each `##` section becomes one card when minted.

## What Wave | Post is
Wave | Post is a public, text-only feed that keeps working when the big clouds go down. It runs on Nostr, an open network of independent relays, so no single company can switch it off. You don't need a Wave account: your key is your account. Posts are plain text, up to 280 characters, with no images and no tracking.

## Signing in
On Nostr your key is your account. There's no password and no server account. Click "sign in or create a key" under the sidebar. To use a key you already have from another Nostr app, choose "sign in with my key" and paste your nsec (or an encrypted ncryptsec with its passphrase). To start fresh, type a name and choose "create key". The key is made on your computer and never leaves it.

## Backing up your key
Losing your key means losing the account, and nobody can recover it. Right after creating a key, Wave | Post shows it once: copy it somewhere safe, or save an encrypted backup file with a passphrase from Settings > backup key. You can also lock the app with a passphrase so the key is stored encrypted.

## Reading without signing in
You can read Global and RSS feeds without a key. Signing in is only needed to post, reply, follow, mute or edit your profile.

## Posting and replying
Press n (or click the box at the top) to write a post, then press Enter or click post. Before sending, Wave | Post spends a couple of seconds stamping the post with proof of work, which makes spam expensive. Select a post with j and k and press r to reply. Posts are public and copies can't be recalled; a delete is only a request that relays may ignore.

## More than one account
You can keep several accounts on one computer, for example your own and a news or project account. Open Settings, find accounts on this computer and choose add account to create or import one. Switch shows that account's feed and posts as it; the composer shows which account you're posting as. The passphrase lock works with one account only.

## Set or change your name (profile)
Your name comes from your Nostr profile. To set it, open Settings (comma) or profile (g p), choose edit profile, type your name and bio, and press publish. That publishes your profile to the relays, so your name shows on your posts for everyone, here and in other Nostr apps. It can take a minute to reach every relay.

## Why does my name show as a short code?
If a name like 5e9406…78d8 shows instead of yours, your profile isn't on the relays yet: a new account, or an account made in Wave or another app that never published one. Your own screens show your account name in the meantime, but other people see the short code until you publish. Fix it with Settings > edit profile > publish. Changing a name later works the same way: edit profile and publish again.

## The feeds
Global is every public post the relays send, with spam filtered on your computer (g g). The switch at the top of Global picks all nostr (everything) or wave (only posts made with Wave | Post). For You ranks posts from the people you follow, the people they follow and Wave News by what you like: authors you've liked or replied to, topics in posts you liked, and likes from people you follow, with newer posts first (g h). Each post shows why it's there. The ranking runs only on your computer; reset it in Settings with reset my feed. Following shows only people you follow, newest first (g f). Mentions shows replies and mentions of you. Feeds (RSS) shows RSS, Atom and JSON feeds you add.

## Likes and threads
Click 👍 under a post (or select it and press l) to like it; click again to take the like back. Likes are public Nostr reactions, so other Nostr apps count them too, and counts can differ slightly between relays. Click 💬 (or press Enter) to open the thread: the posts above it, the post, then replies indented underneath. Reply to any post or reply with reply (or r). Press Esc or ← back to return.

## Private chats

Open chats in the sidebar (g c). In the dApp, chats open the first time you allow Wave to use them: Wave makes the chat keys from your account key and signs each message, so the app never sees your key. If you say no, the chats page says chats need permission in Wave and offers try again. Each person clicks publish chat key once; it then checks the relays and shows how many hold your key (including the wave relay). Then one of you clicks new chat and adds the others' npubs, one per field, up to 8 people including you (your own npub is filled in). To share your npub, use copy npub under signed in as. Your own messages show sending, sent, or not delivered yet (it retries on its own). You can resend invites or delete a chat from this computer in the chat's header. Only the people in a chat can read it: drop-offs go to every relay you use (Wave nodes and public relays) so they reach the other person whatever relays they can reach. Messages are sealed with post-quantum encryption (ML-KEM-1024 with P-384, like Wave Vault), signed, and chained, so everyone sees the same order and any change or gap shows. New messages appear on their own while the app is open; there's nothing to refresh. Chats live only on members' computers. Your key backup also restores your chat keys, but not old messages.

## Wave nodes

Chat messages travel as sealed drop-offs through Wave nodes: Tor onion relays. A node can't read a drop-off, can't see who sent it, and can't link chats or days together (mailbox addresses change daily). Undelivered drop-offs expire after 7 days; in a one-to-one chat the drop-off is deleted as soon as it's delivered. If someone was away longer, the others resend what they missed when they're back. Any Omarchy computer can be a node: run wave-relay-install from Wave for Omarchy and add its onion address under relays. The Wave relay is the first node.

## Where your posts go
Settings › posts to picks, for each account: all relays, picked relays (switch each one on or off), or wave relay only. Wave relay only means people need the private route, and the Wave relay online, to see those posts.

## Using Wave | Post with your agent
In Wave (desktop dev.61 or Wave Web), Wave's assistant can use Wave | Post: read Global, Following and your own posts, search, open a thread, check what's new, and leave a draft. The first time, Wave asks once whether to let it; you can take it back from the bar above the app (Assistant tools on · turn off). It can't post, and it never sees your chats, your keys or your wallet.
On Omarchy, an agent on your computer (Claude Code, opencode) can read your feeds and write drafts. Add it once, for example: claude mcp add wave-post -- wave-post mcp. The agent can read Global, Following and your own posts, search, open threads, and leave drafts. It can't post: drafts appear under agent drafts in the right panel, where you post, edit or discard them. Nothing goes online and no key is shared.

## Faster starts
Wave | Post saves your last feed on this computer, so it shows right away on the next start while new posts load. Relays that refuse the private route are skipped for ten minutes and then tried again. Wavey's cards are built into the app and refresh from Theta in the background.

## The about wave page
About wave in the sidebar links to oswave.io (what Wave is) and web.oswave.io (Wave in your browser).

## Blocking spam
Press m on a post to mute its author. Reporting a post as spam also mutes it. Wave | Post subscribes to shared block lists you can turn off in Settings, hides posts without enough proof of work from people outside your network, and filters repeated text and link floods.

## The private route
By default Wave | Post connects through Tor (arti on Omarchy), so relays and feeds see the route, not your IP address. On first start the route can take about a minute to come up; the relay dots turn green on their own. If you choose "connect directly", every relay can see your IP address. Wave | Post never shows IP addresses or raw relay addresses on screen.

## Relays
Relays are the servers that carry Nostr posts. Wave | Post connects to the Wave relay plus six public relays by default and shows them by name in Network. The Wave relay is Wave's own, reachable only through the private route, so it shows as down if you connect directly. Add a relay with the + add relay button or by pressing a, and remove relays in Settings. A red dot means that relay isn't connected right now; the app retries every 15 seconds.

## RSS feeds
Add any RSS, Atom or JSON feed in Feeds, or import an OPML file. Feeds are read through the same private route. You can also export your own posts as an RSS feed so anyone can follow you without Nostr.

## Wave badges
Wave badges are proofs minted on Theta. A profile badge links your Nostr key to your Wave wallet, signed by both, so it can't be faked. "Pinned on Theta" keeps a permanent copy of a post. Anyone can check a badge without a wallet. Minting happens in Wave | Post inside Wave desktop and always goes through your wallet's approval window, with a dry run first.

## Where to find Wave | Post
On Omarchy, open Wave | Post from the app launcher or run wave-post in a terminal. In Wave desktop, open the dApps app, go to Official Wave apps and choose Wave | Post. It opens in its own window.

## Keyboard shortcuts
j and k move, n writes a post, r replies, m mutes, / searches, g g global, g h for you, g f following, g m mentions, g c chats, g r feeds, g p profile, g n network, comma opens settings, w opens Wavey, and ? shows all shortcuts.

## Getting help from Wavey
Click wavey · help in the sidebar or press w, then ask in your own words. Wavey answers from this guide and from its knowledge cards on Theta, and says where each answer came from. In Wave desktop Wavey writes the answer with your own AI, using the same sources. The topic buttons under the chat ask a topic for you.
