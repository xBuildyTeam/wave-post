// Small text helpers: grapheme counting (SPEC 3: 280 graphemes, not code units),
// link detection for the spam rules, and display formatting.

const segmenter: Intl.Segmenter | null =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/** Split into user-perceived characters. Falls back to code points where Intl.Segmenter is missing. */
export function graphemes(text: string): string[] {
  if (!segmenter) return Array.from(text);
  const out: string[] = [];
  for (const part of segmenter.segment(text)) out.push(part.segment);
  return out;
}

export function countGraphemes(text: string): number {
  if (!segmenter) return Array.from(text).length;
  let n = 0;
  for (const _ of segmenter.segment(text)) n++;
  return n;
}

/** Cut to at most `max` graphemes without splitting a family emoji or a flag. */
export function limitGraphemes(text: string, max: number): string {
  const parts = graphemes(text);
  return parts.length <= max ? text : parts.slice(0, max).join("");
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/gi;

export interface TextLink {
  start: number;
  end: number;
  url: string;
}

/** http(s) links only. Nothing is ever fetched or previewed (SPEC 3). */
export function findLinks(text: string): TextLink[] {
  const out: TextLink[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const raw = m[0];
    const start = m.index ?? 0;
    // Trailing punctuation belongs to the sentence, not the link.
    const trimmed = raw.replace(/[.,;:!?)\]}"']+$/, "");
    if (!trimmed) continue;
    out.push({ start, end: start + trimmed.length, url: trimmed });
  }
  return out;
}

export function countLinks(text: string): number {
  return findLinks(text).length;
}

/** True when the post is nothing but links and whitespace (SPEC 6.4). */
export function isOnlyLinks(text: string): boolean {
  const links = findLinks(text);
  if (links.length === 0) return false;
  let rest = "";
  let cursor = 0;
  for (const l of links) {
    rest += text.slice(cursor, l.start);
    cursor = l.end;
  }
  rest += text.slice(cursor);
  // Anything left that is a letter or digit means it is not only links.
  return !/[\p{L}\p{N}]/u.test(rest);
}

/** Normalised text for the duplicate-text heuristic. */
export function normalizeText(text: string): string {
  return text
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function relativeTime(tsSeconds: number, nowMs = Date.now()): string {
  const diff = Math.max(0, Math.floor(nowMs / 1000) - tsSeconds);
  if (diff < 45) return "now";
  if (diff < 3600) return `${Math.round(diff / 60)}m`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h`;
  if (diff < 86400 * 30) return `${Math.round(diff / 86400)}d`;
  return new Date(tsSeconds * 1000).toISOString().slice(0, 10);
}

/** Short form of a hex key for display: first 6, last 4. */
export function shortKey(hex: string): string {
  if (!hex) return "?";
  if (hex.length <= 12) return hex;
  return `${hex.slice(0, 6)}…${hex.slice(-4)}`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
