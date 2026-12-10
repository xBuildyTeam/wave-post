// Relay labels. SPEC 7: never show an IP address anywhere; relays are shown by host name
// without `wss://` and without path. A relay whose host is an IP literal shows as "custom relay".
// Full URLs only appear in Settings > Relays > Edit.

import { WAVE_RELAY } from "../config";

const WAVE_RELAY_HOST = new URL(WAVE_RELAY).hostname;
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const IPV6_RE = /^[0-9a-f:]+$/i;

export function isIpLiteralHost(hostname: string): boolean {
  const host = hostname.replace(/^\[/, "").replace(/\]$/, "");
  if (!host) return false;
  if (IPV4_RE.test(host)) return host.split(".").every((p) => Number(p) <= 255);
  // IPv6 (URL.hostname keeps the brackets). Require a colon so hostnames like "beef.cafe" don't match.
  if (host.includes(":") && IPV6_RE.test(host)) return true;
  // IPv4-mapped IPv6, e.g. ::ffff:192.0.2.1
  if (host.includes(":") && /^[0-9a-f:.]+$/i.test(host) && host.includes(".")) return true;
  return false;
}

/** "custom relay" when the host is an IP literal or the URL can't be parsed, otherwise the host name. */
export function relayLabel(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "custom relay";
  }
  const host = parsed.hostname;
  if (!host || isIpLiteralHost(host)) return "custom relay";
  // URL strips userinfo from hostname already; be explicit about it anyway.
  if (host.includes("@")) return "custom relay";
  // Onion addresses are 56 random characters; show a short, recognisable form.
  if (host === WAVE_RELAY_HOST) return "wave relay";
  if (host.endsWith(".onion")) return `onion relay ${host.slice(0, 6)}…`;
  const bare = host.replace(/^\[/, "").replace(/\]$/, "");
  const port = parsed.port && parsed.port !== "443" && parsed.port !== "80" ? `:${parsed.port}` : "";
  return `${bare}${port}`;
}

/** The URL as stored, for Settings > Relays > Edit. Never used in the feed or the side panel. */
export function relayFullUrl(url: string): string {
  return url;
}

/** Normalise user input into a relay URL, or null when it isn't a ws(s) URL. */
export function normalizeRelayUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;
  const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `wss://${raw}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol === "https:") url.protocol = "wss:";
  else if (url.protocol === "http:") url.protocol = "ws:";
  if (url.protocol !== "wss:" && url.protocol !== "ws:") return null;
  if (!url.hostname) return null;
  // Keep the relay URL canonical: no trailing slash on an empty path.
  url.hash = "";
  const out = url.toString();
  return out.endsWith("/") && url.pathname === "/" ? out.slice(0, -1) : out;
}

/** Stable key for a relay in status maps. */
export function relayKey(url: string): string {
  return url.replace(/\/+$/, "");
}
