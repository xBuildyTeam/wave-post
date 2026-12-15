# Minting wave | post as a Wave dApp (post.dapps.theta)

This packet is the whole app as it runs inside Wave: 16 files, about 130 KB, each file one public card
(16 KB max). Keys and relays stay in Wave (WDP 0.4 "nostr" permission); private chats are not in the dApp yet.

## What you need
- Wave desktop **0.1.0-dev.60 or newer** (WDP 0.4 + Mint code).
- The **treasury wallet** (0xcb20…1894) unlocked in Wave desktop. dapps.theta names are owned by the treasury,
  and Wave only runs code minted by the name's owner or Wave's signer.
- About **55 TFUEL** (the plan in step 4 shows the real number before anything is sent).
- **Dry run off** in the wallet when you mint for real.

## 1. Test it before minting
dApps sidebar › **Run a dApp folder** › pick the `post` folder from this packet.
Check: sign in (Wave creates or picks the account; the key never enters the dApp), Global loads, post a note,
like (l), open a thread (Enter), Wavey (w). Nothing here is minted.

## 2. Start the listing
dApps › Create a listing. **Info:** name `wave | post`, pitch, category Social, name on Theta `post`
(if `post` is taken, use another label; the code follows the label you choose).

## 3. App step
App link (https, required), e.g. `https://oswave.io`. Source link: `https://github.com/xBuildyTeam/wave-post`.

## 4. Code on Theta (App step)
**Pick the tested folder** › the `post` folder. Review the plan: 16 files to mint (or fewer on an update),
bytes, fee and approvals. **Mint code**: one wallet approval per file, then one for the manifest
(17 for the first mint). If anything stops, press Mint code again: cards already minted are kept.
When it's done the step shows `On Theta: v3:N#…`.

## 5. Design, Listing, Checks, Publish
Fill the rest, run Checks, then Publish: name, listing card, name record (3 approvals).

## 6. Confirm
dApps store › wave | post shows its level and **Runs on Theta (every file checked)**. Open it: Wave reads
every card back from Theta and refuses to run if any file doesn't match its sha256.

## Updates
Rebuild the packet (`npm run dapp:packet` in ui/), test with Run a dApp folder, then on the App step
**Mint an update from a folder**: unchanged files keep their cards, only changed sections are minted,
plus a new manifest. Publish again to point the listing at it.

## Files
- `post/` the dApp folder (wave.dapp.json + 16 files) for Run a dApp folder and Mint code.
- `PACKET.json` every file's sha256, size and tags, plus the manifest and listing tags.
