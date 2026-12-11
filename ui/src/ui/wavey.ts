// Wavey, the Wave guide, inside Wave | Post: a chat that answers from two sources.
//   1. the bundled Wave | Post how-to (ui/src/guide/how-to.md, one topic per `##` section), and
//   2. Wavey's minted knowledge cards, read from Theta (the listing names them; only cards from
//      Wave's official signer with a matching fingerprint are used), cached for a week.
// In Wave desktop Wavey answers with the user's own AI, given the best-matching sources. Elsewhere
// it answers with the best-matching source itself, and says where the answer came from.
import howTo from "../guide/how-to.md?raw";
import type { State } from "../state";
import type { CardInfo } from "../host/types";
import { escapeHtml } from "../lib/text";
import { WAVEY_LISTING_REF, WAVE_OFFICIAL_SIGNER } from "../config";
import bundled from "../guide/wavey-cards.json";

export interface Source {
  title: string;
  text: string;
  from: string;
}
export type GuideTopic = Source;

export const GUIDE_TEXT: string = howTo;
const GUIDE_FROM = "wave | post guide";

export function parseGuide(md: string): Source[] {
  const topics: Source[] = [];
  for (const block of md.split(/\n(?=## )/)) {
    const m = /^## (.+)\n([\s\S]*)$/.exec(block.trim());
    if (m) topics.push({ title: m[1].trim(), text: m[2].trim(), from: GUIDE_FROM });
  }
  return topics;
}

export const GUIDE: Source[] = parseGuide(GUIDE_TEXT);

/* ---------- minted cards ---------- */

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** A knowledge card's text as a source. Cards are JSON ({title,text} and friends) or plain text. */
export function parseCardText(text: string, ref: string): Source | null {
  let title = "";
  let body = "";
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    if (j && typeof j === "object") {
      title = str(j.title) || str(j.name) || str(j.question) || str(j.q);
      body = str(j.text) || str(j.body) || str(j.content) || str(j.answer) || str(j.a) || str(j.description);
    }
  } catch {
    const lines = text.trim().split("\n");
    title = (lines[0] ?? "").replace(/^#+\s*/, "").trim();
    body = lines.slice(1).join("\n").trim() || title;
  }
  if (!body) return null;
  return { title: (title || body.split(/[.\n]/)[0] || ref).slice(0, 120), text: body.slice(0, 4000), from: `wavey card ${ref}` };
}

type Reader = (ref: string) => Promise<CardInfo | null>;
type Store = { get<T>(k: string): Promise<T | null>; set(k: string, v: unknown): Promise<void> };
const CACHE_KEY = "wavey-cards";
const WEEK = 7 * 24 * 3600 * 1000;

/** Reads Wavey's listing and knowledge cards from Theta, keeping only verified official cards. */
/** Wavey's cards as checked against Theta when this build was made (scripts/snapshot-wavey.mjs). */
export function bundledWaveyCards(): Source[] {
  const data = bundled as { cards: Array<{ ref: string; text: string }> };
  return data.cards.map((c) => parseCardText(c.text, c.ref)).filter((s): s is Source => !!s);
}

export async function loadWaveyCards(read: Reader, store: Store, force = false): Promise<Source[]> {
  if (!force) {
    const cached = await store.get<{ listing: string; at: number; cards: Source[] }>(CACHE_KEY).catch(() => null);
    if (cached && cached.listing === WAVEY_LISTING_REF && Date.now() - cached.at < WEEK && Array.isArray(cached.cards)) return cached.cards;
  }
  const listing = await read(WAVEY_LISTING_REF);
  if (!listing || !listing.shaOk || listing.creator.toLowerCase() !== WAVE_OFFICIAL_SIGNER) throw new Error("wavey's listing didn't check out");
  const parsed = JSON.parse(listing.text) as { knowledge?: unknown };
  const refs = (Array.isArray(parsed.knowledge) ? parsed.knowledge : []).filter((r): r is string => typeof r === "string" && /^v3:\d+$/.test(r)).slice(0, 120);
  const cards: Source[] = [];
  for (let i = 0; i < refs.length; i += 4) {
    const batch = await Promise.all(refs.slice(i, i + 4).map((r) => read(r).catch(() => null)));
    for (const c of batch) {
      if (!c || !c.shaOk || c.creator.toLowerCase() !== WAVE_OFFICIAL_SIGNER) continue;
      const s = parseCardText(c.text, c.ref);
      if (s) cards.push(s);
    }
  }
  if (cards.length) await store.set(CACHE_KEY, { listing: WAVEY_LISTING_REF, at: Date.now(), cards }).catch(() => undefined);
  return cards;
}

/* ---------- search and answers ---------- */

// Words people use that the sources say differently.
const SYNONYMS: Record<string, string> = { log: "sign", login: "sign", logged: "sign", signup: "create", register: "create", red: "connected", down: "connected", offline: "connected", tor: "private", vpn: "private", block: "mute", ban: "mute", password: "passphrase" };
const STOP = new Set(["the", "and", "how", "what", "why", "are", "can", "does", "with", "for", "you", "your", "this", "that", "into", "from", "there", "isn", "wave", "post", "wavey", "about", "tell", "have", "use"]);

function words(q: string): string[] {
  return (q.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => SYNONYMS[w] ?? w).filter((w) => w.length > 2 && !STOP.has(w));
}

/** Word overlap with title hits weighted 3x. The guide wins ties (it's about this app). */
export function searchSources(query: string, sources: Source[], limit = 3): Source[] {
  const ws = words(query);
  if (!ws.length) return [];
  return sources
    .map((t, i) => {
      const title = t.title.toLowerCase();
      const body = t.text.toLowerCase();
      const score = ws.reduce((n, w) => n + (title.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0), 0);
      return { t, score: score + (t.from === GUIDE_FROM && score > 0 ? 0.5 : 0), i };
    })
    .filter((x) => x.score >= 1)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.t);
}

/** Kept for older callers and tests: search the guide only. */
export function searchGuide(query: string, topics: Source[] = GUIDE, limit = 3): Source[] {
  return searchSources(query, topics, limit);
}

export function allSources(state: Pick<State, "waveyCards">): Source[] {
  return [...GUIDE, ...(state.waveyCards ?? [])];
}

/** An answer without an AI: the best-matching source, trimmed, with where it came from. */
export function answerFromSources(query: string, sources: Source[]): { content: string; from?: string } {
  const hits = searchSources(query, sources, 3);
  const best = hits[0];
  if (!best) return { content: "i don't have that in my cards yet. try other words, or pick a topic below." };
  let text = best.text.length > 900 ? `${best.text.slice(0, 900).replace(/\s+\S*$/, "")}…` : best.text;
  if (best.title && !text.toLowerCase().startsWith(best.title.toLowerCase())) text = `${best.title}\n\n${text}`;
  const more = hits.slice(1).map((h) => h.title.toLowerCase());
  if (more.length) text += `\n\nalso: ${more.join(" · ")}`;
  return { content: text, from: best.from };
}

/** Sources for the AI in Wave desktop: the whole guide plus the best-matching cards (20,000 characters max). */
export function contextFor(query: string, sources: Source[]): string {
  const cards = searchSources(query, sources.filter((s) => s.from !== GUIDE_FROM), 6);
  let out = GUIDE_TEXT;
  for (const c of cards) {
    const add = `\n\n## ${c.title} (${c.from})\n${c.text}`;
    if (out.length + add.length > 20000) break;
    out += add;
  }
  return out;
}

/* ---------- screen ---------- */

export function renderWavey(state: State): string {
  const ai = !!state.host.wavey;
  const chat = state.waveyChat
    .map(
      (m) =>
        `<div class="wv-msg ${m.role}"><b>${m.role === "user" ? "you" : "wavey"}</b><p>${escapeHtml(m.content).replace(/\n/g, "<br />")}</p>${m.from ? `<div class="mut wv-from">from ${escapeHtml(m.from)}</div>` : ""}</div>`,
    )
    .join("");
  const hello = `<div class="wv-msg assistant"><b>wavey</b><p>hi, i'm wavey. ask me anything about wave | post: signing in, the private route, relays, spam, badges. ${ai ? "i answer with your ai, from the wave | post guide and my cards." : "i answer from the wave | post guide and my cards on theta."}</p></div>`;
  const topics = GUIDE.slice(0, 15)
    .map((t) => `<button class="btn small ghost wv-topic" data-action="wavey-topic" data-topic="${escapeHtml(t.title)}">${escapeHtml(t.title.toLowerCase())}</button>`)
    .join("");
  const cards = state.waveyCards ? `${state.waveyCards.length} wavey cards loaded` : state.waveyCardsNote || "loading wavey's cards…";
  return `
    <div class="panel wavey">
      <div class="ttl">wavey · help <span class="mut" style="float:right">${escapeHtml(cards)}</span></div>
      <div class="wv-chat">${hello}${chat}${state.waveyBusy ? '<div class="wv-msg assistant"><b>wavey</b><p class="mut">thinking…</p></div>' : ""}</div>
      <div class="wv-ask">
        <input type="text" id="wavey-q" maxlength="500" placeholder="ask wavey" autocomplete="off" />
        <button class="btn" data-action="wavey-ask" ${state.waveyBusy ? "disabled" : ""}>ask</button>
      </div>
      <div class="wv-topics">${topics}</div>
    </div>`;
}
