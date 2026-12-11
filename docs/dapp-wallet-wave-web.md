# Wave | Post as a dApp, with a wallet, on Wave Web

Status: draft spec (2026-12-10). Not approved for build. Nothing minted.

## 1. What this adds

1. **Wave | Post as a minted dApp.** The app's screens and logic (ui/dist) are minted to Theta as
   dApp file cards, so anyone can check that the app they run is the one Wave published.
2. **A wallet inside Wave | Post.** Your Wave wallet becomes your Wave | Post identity, and posts
   can carry tips and badges.
3. **Wave | Post on Wave Web.** The minted dApp opens at web.oswave.io/d/post with no install.

The native parts are not minted: the Tor route (arti) and the onion relay stay in the Omarchy app
and in Wave desktop. A minted dApp can't route over Tor by itself.

## 2. The minted dApp

**What gets minted.** The built UI (about 267 KB today: app.js, index.css, index.html) plus the
built-in Wavey cards and the how-to guide, as a WDP bundle: file cards, a manifest card, a listing
card, and a name, post.dapps.theta.

**Cost.** By Wave Command's numbers (219 KB = 15 cards, ~79 TFUEL): about 18 to 20 cards,
**~90 to 100 TFUEL** for the first mint. Updates re-mint only the files that changed (usually
app.js, ~70 to 80 TFUEL, since it is one large file). Splitting app.js into stable chunks (libraries,
Wavey cards, app code) would make most updates mint only the app code (~25 to 35 TFUEL).

**Runtime needs (WDP 0.4).** The dApp runtime gets one new permission:

- `nostr`: open WebSocket connections to Nostr relays chosen by the user. The runtime shows the
  permission as "talks to public relays; relays can see your connection" on Wave Web, and
  "talks to public relays over your private route" in Wave desktop and Omarchy.
- Storage (existing) holds settings, the feed cache and keys.
- Keys stay in the runtime's encrypted storage. On Wave Web, the passphrase lock is required.

**Who runs the minted copy.**

| Where | Network | Notes |
| --- | --- | --- |
| Wave desktop | private route (Tor), as today | the desktop checks the bundle against Theta, then runs it in the pop-out |
| Omarchy app | private route (arti), as today | can load the minted bundle instead of its built-in copy, after checking it |
| Wave Web | direct | labeled plainly: relays can see your IP. The Wave relay (onion) isn't reachable |

**Trust.** Every file is checked against its content hash on Theta before it runs (same as
Trainer). The listing names Wave's official signer. If Theta is unreachable, the last checked
copy runs from the device.

**Updates.** GitHub stays the source; a release is minted only after it runs on the A7. The app
shows "new version on Theta" and the runtime switches after checking it.

## 3. The wallet

**One identity.** The Nostr posting key is derived from the Wave wallet's recovery phrase
(NIP-06 path m/44'/1237'/0'/0/0), so one phrase restores both. Existing accounts keep their
own key and can link it to the wallet with a signed proof (the Wave badge already does this).

**Signing rule (unchanged).** Every mint, send, tip and signature that spends or moves value
goes through Wave's wallet approval window and needs the user's own click. Posting a note does
not touch the wallet.

**Features.**

- **Tips.** A tip button on posts sends TFUEL or WAVE to the author's linked wallet (shown only
  when the author has a Wave badge). The approval window shows amount and recipient. After the
  transaction, a small public note (kind 9735-style receipt, Wave tag) shows "tipped" on the post.
- **Badges from the post.** "pin to theta" and the profile badge mint right from the post menu,
  through the approval window.
- **Made by this wallet.** Names with a verified badge show a small wallet mark; click shows the
  .theta name if there is one.
- **Balances.** The sidebar shows TFUEL and WAVE balance, read from Theta (direct read is allowed
  for chain data only when the user turns it on; otherwise over the private route).

**Where it works.** Wave desktop: full (existing wallet). Wave Web: the browser wallet (Wave
Wallet Mint) handles approvals. Omarchy standalone: tips and badges open Wave desktop or the
browser wallet; Omarchy doesn't hold wallet keys.

## 4. Wave Web

- Opens at web.oswave.io/d/post, listed in the dApps store under social.
- First screen says plainly: "on the web, relays can see your connection. use wave desktop or
  omarchy for the private route."
- Same accounts, feeds, Wavey and settings as the app. Wavey uses the built-in cards.
- Wave Web's runtime copy (src/lib/wdp.js and base44/shared/wdp-verify.js) must be on WDP 0.4
  (it is still behind on 0.3; Trainer's backup permission is the open example).

## 5. Build order

1. Wallet identity (NIP-06 from the wallet phrase, link existing keys) and tips in Wave desktop.
2. WDP 0.4 `nostr` permission in wave-dapps, Wave desktop and Wave Web (bring Wave Web to 0.3 first).
3. Dry run: load ui/dist as an unminted dApp in Wave desktop and Wave Web; fix anything the
   sandbox breaks.
4. Split app.js into stable chunks to cut update cost.
5. Test on the A7, then mint (~90 to 100 TFUEL; top up the official signer first).
6. Omarchy app: option to run the minted copy after checking it.

## 6. Open questions

- Tips: TFUEL only at first, or WAVE too?
- Should Wave Web show Wave | Post to signed-out visitors (read-only Global), or only after a
  wallet connects?
- Mint before or after the public X release? (Suggest after: release from GitHub/AUR first,
  mint once the app stops changing daily.)
