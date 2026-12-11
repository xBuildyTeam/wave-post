// The Host interface: the only way the UI reaches the OS (SPEC 2).
// Two implementations: `tauri.ts` (the standalone app, through Tauri commands) and
// `web.ts` (dev/tests: localStorage, direct network). Wave desktop supplies its own
// implementation in its preload script; it is the same shape.

export interface NostrEvent {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export interface NetworkStatus {
  mode: "private" | "direct";
  privateReady: boolean;
  /** Human readable, never contains an IP address (SPEC 7). */
  detail: string;
}

export interface FetchTextResult {
  status: number;
  text: string;
  contentType: string;
}

export interface CardInfo {
  ref: string;
  creator: string;
  text: string;
  tags: string[];
  shaOk: boolean;
}

export interface MintRequest {
  kind: "pin" | "profile";
  event: NostrEvent;
  dryRun?: boolean;
}

export interface MintResult {
  ref?: string;
  dryRun: boolean;
  feeTfuel: string;
  hash?: string;
}

export interface WaveyMessage {
  role: "user" | "assistant";
  content: string;
}

export interface Host {
  kind: "tauri" | "wave-desktop" | "web" | "wave-dapp";
  /** Hosts that keep the keys themselves (the Wave dApp host). When set, the app never holds a secret key:
   *  account windows are the host's and every event is signed by `signer`. */
  accounts?: {
    current(): Promise<{ pubkey: string; name: string } | null>;
    list(): Promise<{ pubkey: string; name: string }[]>;
    manage(action: "create" | "import" | "backup" | "switch" | "remove"): Promise<boolean>;
  };
  signer?: { sign(t: { kind: number; content: string; tags: string[][]; created_at: number }, pow: number): Promise<NostrEvent | null> };
  /** Wavey, the Wave guide. Only Wave desktop answers with an AI (the user's own); the
   *  standalone app shows the bundled how-to topics instead. `guide` is the Wave | Post how-to. */
  wavey?: { ask(messages: WaveyMessage[], guide: string): Promise<{ text?: string; error?: string }> };
  secrets: {
    get(k: string): Promise<string | null>;
    set(k: string, v: string | null): Promise<void>;
  };
  store: {
    get<T>(k: string): Promise<T | null>;
    set(k: string, v: unknown): Promise<void>;
  };
  network: {
    status(): Promise<NetworkStatus>;
    setMode(m: "private" | "direct"): Promise<void>;
    startPrivate(): Promise<boolean>;
  };
  /** RSS fetch. Host enforces http(s) only, 1 MB cap, 15 s timeout, max 3 redirects,
   *  refuses private/loopback targets, same route as relays (SPEC 2, 7). */
  fetchText(url: string): Promise<FetchTextResult>;
  saveFile(name: string, text: string): Promise<boolean>;
  /** http(s) only; the host asks the user to confirm. */
  openExternal(url: string): Promise<void>;
  /** Omarchy colors.toml keys, or null when there is no Omarchy theme. */
  theme(): Promise<Record<string, string> | null>;
  onTheme(cb: (c: Record<string, string>) => void): void;
  chain: {
    readCard(ref: string): Promise<CardInfo | null>;
    canMint: boolean;
    mintBadge?(req: MintRequest): Promise<MintResult>;
  };
}
