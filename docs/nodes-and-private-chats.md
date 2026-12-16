# Wave Post nodes and private chats

Design note from 2026-12-10. Private chats are built (SPEC sec 11). Public-post nodes, beyond the single Wave relay, are not built yet.

## Public posts: every install can be a node

- Opt-in only, never on by default. The user sets storage and bandwidth limits; on phones it runs only while charging on Wi-Fi.
- Each node is a small relay reachable as a Tor onion service through arti, so no IP is exposed and no port forwarding is needed. The six public relays become a fallback.
- Posts are encrypted and split across several nodes, so no node holds a whole item or can read what it stores.
- Posts are already signed by their authors. Nodes keep an add-only, hash-linked record of what they hold, and a small fingerprint of the set is minted on Theta (later the Wave subchain), so anyone can prove a post existed unchanged without trusting a node.
- Rewards (TFUEL or WAVE) come later, with Wave Nodes (goal 6).

## Private chats: a ledger between the people in the chat only

- The chat lives only on the participants' devices. No other node keeps a copy.
- Every message is signed and carries the hash of the message before it, so both sides hold the same chain and any edit, gap or reordering shows.
- End to end encryption uses Wave Vault PV2 (ML-KEM-1024 with P-384), not a second scheme.
- Delivery is device to device over Tor onion services when both are online. Observers can't see who talks to whom.
- **Offline delivery: sealed drop-off (decided).** When the other person is offline, a node holds the sealed message, which it can't read, until it's delivered, then deletes it. Undelivered drops expire after 7 days (decided). Drop-offs are addressed so the holding node doesn't learn who sent the message.
- A user's own devices sync the chat over Wave Sync (encrypted transfer between devices), so losing one device doesn't lose the history.
- Optional proof: either person can mint only a fingerprint of the chat state on Theta. Nothing readable goes on chain.
- Deletes remove your own copy only. The app says plainly that the other person keeps theirs.

## Group chats (decided)

- Up to 8 people. Every member holds the full chain.
- A member who was offline resyncs on return: their app compares chain heads with the other members and fetches what's missing, sealed drop-offs first. Gaps and forks show in the chat.

## Other Nostr apps (decided: the user's choice, per chat)

- Default: Wave-only. Full guarantees: the ledger, post-quantum PV2 encryption and sealed drop-off.
- Option: "also reachable from other Nostr apps". Uses the Nostr private message standard (NIP-17 gift wrap), so people on Damus, Primal or Amethyst can talk to you. The app says plainly what that chat gives up: no post-quantum encryption, no shared ledger, and other apps may store messages on their relays.

## Order

1. Node relay over a Tor onion service.
2. Private chats with sealed drop-off.
3. Encrypted split storage for public posts and the on-chain fingerprint.
4. Rewards with Wave Nodes.

## Open decisions

- How a group chain orders messages sent at the same moment by different members.
