# Minting wave | post as a Wave dApp (post.dapps.theta)

The packet is the whole app as it runs inside Wave: 22 code files plus wave.dapp.json, about 219 KB (224,532
B in all, the largest file 16,038 B), each file one public card (16 KB max). Keys and relays stay in the
host app (WDP 0.5 "nostr" permission), and private chats work in the dApp through Wave's "chat" permission:
Wave derives the chat keys from your account key and signs each message, so the dApp never sees the account
key. Wave's assistant can use the app's five tools through the "agent" permission, after you allow it once,
and the only thing a tool can write is a draft you post or discard.

Minting runs in **Wave OS** with Wave's official signer (the wallet Wave OS already holds), the same way
Wave Trainer was minted. Nothing is signed in Wave desktop.

## 1. Test it before minting (Wave desktop dev.61+, or Wave Web)
dApps sidebar › **Run a dApp folder** › pick the `post` folder. Check: the relays panel comes up
(the Wave relay takes up to ~30 s over Tor), Global loads, post a note, like (l), open a thread (Enter),
Wavey (w), chats (g c: Wave asks once for the chat keys), and the assistant tools (allow them in Wave's bar,
then ask for a feed or a draft and see it under agent drafts on the network page). Nothing here is minted.

## 2. Wave OS: publish once so it has the 0.5 rules
waveos-app @a13915c raises the bundle signer to WDP 0.5 (24 code files, 256 KB, plus the chat and agent
permissions). Publish Wave OS once so the live app has it.

## 3. Wave OS: create the name
Bots › Admin › Names › Create names: `post` under dapps.theta (treasury-owned; the signer must be approved
on its resolver, same as swap and trainer).

## 4. Wave OS: Sign official dApp › Bundle
Bots › Admin › Sign dApp (or /admin/sign-dapp) › **Bundle** tab.
1. Pick the `post` folder (drop the folder or pick its files, including wave.dapp.json).
2. Checks must all be green. Dry run shows the cost per card and the total.
3. Approve the batch, then mint: one card per file (23: 22 code files and wave.dapp.json), each read back
from Theta and checked.
4. Manifest, then the listing, then point post.dapps.theta at the listing. Each step shows what it signs.
If it stops, the run can be resumed from the banner: cards already minted are reused, never minted twice.

## 5. Confirm
Wave desktop › dApps: wave | post shows **Runs on Theta (every file checked)**. Opening it reads every card
back and refuses to run if any file doesn't match its sha256. Wave Web (/d/post) needs the same 0.5 rules
update before it can run it.

## Updates
Rebuild (`npm run dapp:packet` in ui/), test with Run a dApp folder, then run the Bundle signer again:
unchanged files match their existing cards by content and are reused, only changed sections are minted,
plus a new manifest and listing.
