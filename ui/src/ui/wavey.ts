// Wavey, the Wave guide, inside Wave | Post. The how-to (ui/src/guide/how-to.md) is bundled: each `##`
// section is a topic, and the same sections become Wavey's knowledge cards when minted. In Wave
// desktop Wavey answers with the user's own AI; elsewhere the topics are shown and searched here.
import howTo from "../guide/how-to.md?raw";
import type { State } from "../state";
import { escapeHtml } from "../lib/text";

export interface GuideTopic {
  title: string;
  text: string;
}

export const GUIDE_TEXT: string = howTo;

export function parseGuide(md: string): GuideTopic[] {
  const topics: GuideTopic[] = [];
  for (const block of md.split(/\n(?=## )/)) {
    const m = /^## (.+)\n([\s\S]*)$/.exec(block.trim());
    if (m) topics.push({ title: m[1].trim(), text: m[2].trim() });
  }
  return topics;
}

export const GUIDE: GuideTopic[] = parseGuide(GUIDE_TEXT);

// Words people use that the guide says differently.
const SYNONYMS: Record<string, string> = { log: "sign", login: "sign", logged: "sign", signup: "create", register: "create", red: "connected", down: "connected", offline: "connected", tor: "private", vpn: "private", spam: "spam", block: "mute", ban: "mute" };

/** Word overlap with title hits weighted 3x, good enough for ~15 short topics. Returns the best few. */
export function searchGuide(query: string, topics: GuideTopic[] = GUIDE, limit = 3): GuideTopic[] {
  const words = (query.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => SYNONYMS[w] ?? w).filter((w) => w.length > 2 && !STOP.has(w));
  if (!words.length) return [];
  return topics
    .map((t) => {
      const title = t.title.toLowerCase();
      const body = t.text.toLowerCase();
      return { t, score: words.reduce((n, w) => n + (title.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0), 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.t);
}

const STOP = new Set(["the", "and", "how", "what", "why", "are", "can", "does", "with", "for", "you", "your", "this", "that", "into", "from", "there", "isn"]);

export function renderWavey(state: State): string {
  const canAsk = !!state.host.wavey;
  const chat = state.waveyChat
    .map((m) => `<div class="wv-msg ${m.role}"><b>${m.role === "user" ? "you" : "wavey"}</b><p>${escapeHtml(m.content).replace(/\n/g, "<br />")}</p></div>`)
    .join("");
  const topic = state.waveyTopic ? GUIDE.find((t) => t.title === state.waveyTopic) : null;
  const topics = GUIDE.map(
    (t) => `<button class="btn small ghost wv-topic${topic?.title === t.title ? " on" : ""}" data-action="wavey-topic" data-topic="${escapeHtml(t.title)}">${escapeHtml(t.title.toLowerCase())}</button>`,
  ).join("");
  return `
    <div class="panel wavey">
      <div class="ttl">wavey · the wave guide</div>
      <p class="mut">${canAsk ? "ask anything about wave | post. wavey answers with your own ai, from the wave | post guide." : "pick a topic, or type a question to search the guide. full chat with wavey is in wave | post inside wave desktop."}</p>
      ${chat ? `<div class="wv-chat">${chat}</div>` : ""}
      ${state.waveyBusy ? '<p class="mut">wavey is thinking…</p>' : ""}
      <div class="wv-ask">
        <input type="text" id="wavey-q" maxlength="500" placeholder="${canAsk ? "ask wavey" : "search the guide"}" />
        <button class="btn" data-action="wavey-ask" ${state.waveyBusy ? "disabled" : ""}>${canAsk ? "ask" : "search"}</button>
      </div>
      ${topic ? `<div class="wv-card"><div class="ttl">${escapeHtml(topic.title.toLowerCase())}</div><p>${escapeHtml(topic.text)}</p></div>` : ""}
      <div class="wv-topics">${topics}</div>
    </div>`;
}
