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
    // Wave card text: "WAVE BOT CARD\nBOT: wavey\nTITLE: ...\n\nbody", or markdown.
    const lines = text.trim().split("\n");
    const head: string[] = [];
    while (lines.length && /^(WAVE [A-Z ]*CARD|[A-Z]{2,12}:\s)/.test(lines[0] ?? "")) head.push(lines.shift() ?? "");
    const t = head.find((l) => l.startsWith("TITLE:"));
    if (t) {
      title = t.slice(6).trim();
      body = lines.join("\n").trim();
    } else {
      title = (lines[0] ?? "").replace(/^#+\s*/, "").trim();
      body = lines.slice(1).join("\n").trim() || title;
    }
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
const SYNONYMS: Record<string, string> = { log: "sign", login: "sign", logged: "sign", signup: "create", register: "create", red: "connected", down: "connected", offline: "connected", tor: "private", vpn: "private", block: "mute", ban: "mute", password: "passphrase", price: "cost", fee: "cost", fees: "cost", pay: "cost", nft: "card", nfts: "card", memories: "memory" };
const STOP = new Set(["the", "and", "how", "what", "why", "are", "can", "does", "with", "for", "you", "your", "this", "that", "into", "from", "there", "isn", "about", "tell", "have", "use", "is", "a", "an", "of", "to", "in", "on", "it", "do", "i", "me", "my", "who", "where", "when", "much", "many", "get", "be", "or", "if", "so", "any", "some", "please", "explain"]);

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9$]+/g, " ").trim();

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

// Product names are one word to Wavey: "wave os" is not "wave" + "os".
const NAMES: Array<[RegExp, string]> = [
  [/\bwave\s*\|?\s*post\b/g, " wavepost "],
  [/\bwave\s*\|?\s*os\b/g, " waveos "],
  [/\bwave\s*\|?\s*web\b/g, " waveweb "],
  [/\bwave\s*\|?\s*desktop\b/g, " wavedesktop "],
  [/\bwave\s*\|?\s*vault\b/g, " wavevault "],
  [/\bwave\s*\|?\s*bots?\b/g, " wavebot "],
  [/\bwave\s*\|?\s*pocket\b/g, " wavepocket "],
  [/\bwave\s+relay\b/g, " waverelay "],
  [/\bwave\s+news\b/g, " wavenews "],
  [/\b\.?theta\s+names?\b/g, " thetaname "],
  [/\$wave\b/g, " wavetoken "],
];
function names(t: string): string {
  let out = t.toLowerCase();
  for (const [re, w] of NAMES) out = out.replace(re, w);
  return out;
}

function words(q: string): string[] {
  return (names(q).match(/[a-z0-9]+/g) ?? [])
    .map((w) => SYNONYMS[w] ?? w)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

type Indexed = { title: Set<string>; titleText: string; body: Map<string, number>; len: number };
const indexCache = new WeakMap<Source[], { docs: Indexed[]; df: Map<string, number>; avg: number }>();

function indexOf(sources: Source[]) {
  const hit = indexCache.get(sources);
  if (hit) return hit;
  const df = new Map<string, number>();
  const docs = sources.map((s) => {
    const tw = words(s.title);
    const bw = words(s.text);
    const body = new Map<string, number>();
    for (const w of bw) body.set(w, (body.get(w) ?? 0) + 1);
    for (const w of new Set([...tw, ...bw])) df.set(w, (df.get(w) ?? 0) + 1);
    return { title: new Set(tw), titleText: tw.join(" "), body, len: bw.length };
  });
  const avg = docs.reduce((n, d) => n + d.len, 0) / Math.max(1, docs.length);
  const out = { docs, df, avg };
  indexCache.set(sources, out);
  return out;
}

/** BM25 over title and body (title counts 3x, a phrase in the title gets a bonus). The guide wins ties. */
export function searchSources(query: string, sources: Source[], limit = 3): Source[] {
  const ws = [...new Set(words(query))];
  if (!ws.length || !sources.length) return [];
  const { docs, df, avg } = indexOf(sources);
  const N = docs.length;
  const phrase = ws.length > 1 ? ws.join(" ") : "";
  const qn = norm(query);
  const qlow = query.toLowerCase();
  const askWhat = /^\s*(what\s+(is|are)|what's|whats|define|explain)\b/i.test(query);
  return docs
    .map((d, i) => {
      let score = 0;
      let matched = 0;
      for (const w of ws) {
        const n = df.get(w) ?? 0;
        if (!n) continue;
        const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
        const tf = d.body.get(w) ?? 0;
        const inTitle = d.title.has(w);
        if (tf || inTitle) matched++;
        score += idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * (d.len / avg))) + (inTitle ? 3 : 0));
      }
      if (phrase && d.titleText.includes(phrase)) score += 4;
      // Every word of the question is in the title: this card is about exactly that.
      if (norm(sources[i].title) === qn) score += 3;
      // "what is X" goes to the card that defines X.
      if (askWhat && /^(what (is|are)|what's)\b/i.test(sources[i].title) && ws.every((w) => d.title.has(w))) score += 5;
      // Cards about other apps (Hermes plugins, developer setup) only win when asked about.
      if (askWhat && words(sources[i].title)[0] === ws[0]) score += 3;
      if (!/hermes|plugin|developer|api|sdk/.test(qlow)) {
        if (/hermes|plugin/i.test(sources[i].title)) score *= 0.2;
        else if (/hermes|plugin/i.test(sources[i].text.slice(0, 600))) score *= 0.5;
      }
      const inTitle = ws.filter((w) => d.title.has(w)).length;
      score += (3 * inTitle) / ws.length;
      if (inTitle === ws.length) score += 2 + (d.title.size === ws.length ? 2 : d.title.size === ws.length + 1 ? 1 : 0);
      // Most of the question's words should be there.
      score *= matched / ws.length;
      const s = sources[i];
      return { t: s, score: score + (s.from === GUIDE_FROM && score > 0 ? 0.05 : 0), i };
    })
    .filter((x) => x.score > 0.8)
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
