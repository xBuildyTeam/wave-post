// Fixed Wave Post constants. Everything here is part of the v1 spec (SPEC.md sections 3, 5, 6, 7, 8).
// Anything a user can change lives in Settings, not here.

/** Default relays. Not behind Cloudflare as of 2026-12-09 (SPEC 7). */
export const DEFAULT_RELAYS = [
  "wss://nos.lol",
  "wss://relay.snort.social",
  "wss://offchain.pub",
  "wss://nostr.oxtr.dev",
  "wss://nostr.bitcoiner.social",
  "wss://nostr.einundzwanzig.space",
];

/** Wave's shared block list (kind 10000). Empty until Wave creates the key (SPEC 6.3). */
export const WAVE_BLOCKLIST_PUBKEY = "";

/** The Wave Post starter list shown to new accounts with no follows (SPEC 5). May be empty. */
export const STARTER_PUBKEYS: string[] = [];

/** NIP-13 difficulty for our own posts and the default minimum for strangers (SPEC 6.1). */
export const POW_DIFFICULTY = 16;

/** Posts are plain text, counted in graphemes (SPEC 3). */
export const MAX_GRAPHEMES = 280;

/** BrainVault v3 on Theta mainnet (SPEC 8). */
export const BADGE_CONTRACT = "0xdb8230f5a2859fca29e0ae6c8521784c1a34dc90";
export const THETA_RPC = "https://eth-rpc-api.thetatoken.org/rpc";

/** Relay query window and page size. */
export const FEED_LIMIT = 200;
export const FEED_WINDOW_SECONDS = 60 * 60 * 24 * 7;

/** RSS refresh interval while the feeds screen is open (SPEC 5). */
export const RSS_REFRESH_MS = 15 * 60 * 1000;

/** First-run consent (SPEC 4, first run step 1). One checkbox, these four statements. */
export const CONSENT_POINTS = [
  "posts are public and copies can't be recalled",
  "the private route hides your IP from relays (on by default), turning it off shows your IP to every relay",
  "deletes are only requests",
  "losing your key means losing the account and nobody can recover it",
] as const;

export const NOSTR_KINDS = {
  profile: 0,
  post: 1,
  follows: 3,
  delete: 5,
  mute: 10000,
  report: 1984,
  label: 1985,
  badgeProof: 30078,
} as const;

export const BADGE_SCHEMA_PIN = "wave.post.pin/1";
export const BADGE_SCHEMA_BADGE = "wave.post.badge/1";
export const BADGE_D_TAG = "wave.post.badge";

/** Settings defaults. */
export interface Settings {
  consent: boolean;
  pubkey: string | null;
  profile: { name: string; about: string };
  relays: string[];
  mode: "private" | "direct";
  minDifficulty: number;
  showEveryone: boolean;
  passphraseLock: boolean;
  blocklists: string[];
  feeds: RssFeedConfig[];
  muted: string[];
}

export interface RssFeedConfig {
  id: string;
  url: string;
  title: string;
}

export function defaultSettings(): Settings {
  return {
    consent: false,
    pubkey: null,
    profile: { name: "", about: "" },
    relays: [...DEFAULT_RELAYS],
    mode: "private",
    minDifficulty: POW_DIFFICULTY,
    showEveryone: false,
    passphraseLock: false,
    blocklists: WAVE_BLOCKLIST_PUBKEY ? [WAVE_BLOCKLIST_PUBKEY] : [],
    feeds: [],
    muted: [],
  };
}
