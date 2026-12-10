// Dev/test host: localStorage for prefs and secrets, direct network, no chain reads.
// Used by `npm run dev`, by the screenshot check and by tests. It is never used in the
// standalone app (that one gets host/tauri.ts) and never in Wave desktop (its preload
// supplies a `wave-desktop` host).
import type { CardInfo, FetchTextResult, Host, NetworkStatus } from "./types";

const SECRET_PREFIX = "wavepost.secret.";
const STORE_PREFIX = "wavepost.store.";

const MAX_BYTES = 1024 * 1024;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 3;

/** Literal private/loopback hosts. The browser cannot resolve DNS, so this is best effort here;
 *  the Tauri host resolves every address and refuses private targets (SPEC 2, 7). */
export function isPrivateHost(hostname: string): boolean {
  const host = hostname.replace(/^\[/, "").replace(/\]$/, "").toLowerCase();
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    return (
      a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
    );
  }
  if (host.includes(":")) {
    if (host === "::1" || host === "::") return true;
    if (/^f[cd][0-9a-f]{2}:/.test(host)) return true;
    if (/^fe[89ab][0-9a-f]:/.test(host)) return true;
    if (host.startsWith("::ffff:")) return isPrivateHost(host.slice(7));
  }
  return false;
}

function checkUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("not a url");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("http(s) only");
  if (isPrivateHost(url.hostname)) throw new Error("private address refused");
  return url;
}

export function createWebHost(): Host {
  let mode: "private" | "direct" = "direct";

  const host: Host = {
    kind: "web",
    secrets: {
      async get(key) {
        try {
          return localStorage.getItem(SECRET_PREFIX + key);
        } catch {
          return null;
        }
      },
      async set(key, value) {
        try {
          if (value === null) localStorage.removeItem(SECRET_PREFIX + key);
          else localStorage.setItem(SECRET_PREFIX + key, value);
        } catch {
          /* storage unavailable */
        }
      },
    },
    store: {
      async get<T>(key: string) {
        try {
          const raw = localStorage.getItem(STORE_PREFIX + key);
          return raw ? (JSON.parse(raw) as T) : null;
        } catch {
          return null;
        }
      },
      async set(key, value) {
        try {
          localStorage.setItem(STORE_PREFIX + key, JSON.stringify(value));
        } catch {
          /* storage unavailable */
        }
      },
    },
    network: {
      async status(): Promise<NetworkStatus> {
        return { mode, privateReady: false, detail: "dev host: direct, no tor" };
      },
      async setMode(m) {
        mode = m;
      },
      async startPrivate() {
        return false;
      },
    },
    async fetchText(raw: string): Promise<FetchTextResult> {
      let url = checkUrl(raw);
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
        try {
          const res = await fetch(url.toString(), {
            redirect: "follow",
            signal: ctl.signal,
            headers: { accept: "application/rss+xml, application/atom+xml, application/feed+json, application/json, text/xml, */*" },
          });
          // The dev host cannot count redirect hops (browsers hide the chain); the Tauri
          // host enforces the 3-hop limit. Still refuse a redirect into a private target.
          if (res.url) checkUrl(res.url);
          const text = await res.text();
          if (new TextEncoder().encode(text).length > MAX_BYTES) throw new Error("feed is larger than 1 MB");
          return { status: res.status, text, contentType: res.headers.get("content-type") ?? "" };
        } finally {
          clearTimeout(timer);
        }
      }
      throw new Error("too many redirects");
    },
    async saveFile(name, text) {
      const blob = new Blob([text], { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      return true;
    },
    async openExternal(raw) {
      const url = checkUrl(raw);
      const ok = typeof window.confirm === "function" ? window.confirm(`open this link in your browser?\n\n${url.toString()}`) : true;
      if (!ok) return;
      window.open(url.toString(), "_blank", "noopener,noreferrer");
    },
    async theme() {
      return null;
    },
    onTheme() {
      /* no Omarchy theme in the dev host */
    },
    chain: {
      // No keccak256 in the shared UI bundle (nostr-tools only), so the dev host does not
      // verify cards. The standalone app reads and verifies them in Rust.
      async readCard(_ref: string): Promise<CardInfo | null> {
        return null;
      },
      canMint: false,
    },
  };
  return host;
}
