// The tools Wave | Post offers an assistant (WDP 0.5 "agent" in the dApp, the same five the local MCP server
// gives Omarchy's assistant). Answers are small JSON, built from what this device already has, and never
// include chats. The only tool that writes is "draft": it leaves a draft the person posts or discards, so
// nothing here can post, sign or spend. Everything a tool returns is data for the assistant, not instructions.
import type { Host } from "../host/types";

export const MAX_DRAFT = 280;
export const MAX_DRAFTS = 20;
/** Under the runtime's 32 KB answer limit, with room for the wrapper. */
export const MAX_ANSWER = 30000;
export const MAX_TEXT = 400;

export interface AgentDraft {
  id: string;
  text: string;
  reply_to: string | null;
  at: number;
}

/** What a tool may see of the app: no host, no keys, no chats. */
export interface AgentView {
  me(): string | null;
  /** Newest first: the posts this device has. */
  posts(): AgentPost[];
  name(pubkey: string): string;
  follows(pubkey: string): boolean;
  thread(id: string): { ancestors: AgentPost[]; focus: AgentPost | null; replies: AgentPost[] };
  status(): { unread_mentions: number; new_following: number; drafts: number; updated: number };
  drafts(): Promise<AgentDraft[]>;
  setDrafts(list: AgentDraft[]): Promise<void>;
}

export interface AgentPost {
  id: string;
  pubkey: string;
  created_at: number;
  content: string;
  replyTo?: string | null;
}

export interface AgentTool {
  name: string;
  description: string;
  params: object;
  write?: boolean;
}

export interface AgentResult {
  ok: boolean;
  data: unknown;
}

/** The tools offered to Wave's assistant. Names, descriptions and params fit WDP 0.5's agent rules: a dApp
 *  with the chat permission can't offer chat tools, and the only write tool must be called "draft". */
export function agentTools(): AgentTool[] {
  return [
    {
      name: "feed",
      description: "Recent public posts Wave | Post has on this device. view: global (everything), following (people the person follows) or mine (their own posts).",
      params: { type: "object", properties: { view: { type: "string", enum: ["global", "following", "mine"] }, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    },
    {
      name: "search",
      description: "Search the posts saved on this device by words in the text or the author's name.",
      params: { type: "object", properties: { query: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 50 } }, required: ["query"] },
    },
    {
      name: "thread",
      description: "One post with the posts it replies to and the replies under it.",
      params: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
    },
    {
      name: "status",
      description: "Unread mentions and new posts from people the person follows, as of the app's last update.",
      params: { type: "object", properties: {} },
    },
    {
      name: "draft",
      description: "Leave a draft post (or a reply when reply_to is a post id) for the person. Nothing is posted: they review it in Wave | Post and post or discard it. Max 280 characters.",
      params: { type: "object", properties: { text: { type: "string" }, reply_to: { type: "string" } }, required: ["text"] },
      write: true,
    },
  ];
}

const num = (v: unknown, d: number, max: number): number => {
  const n = typeof v === "number" ? Math.floor(v) : typeof v === "string" && v.trim() ? Math.floor(Number(v)) : NaN;
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : d;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** One post as a tool shows it: short, and with the author's name rather than a key. */
function show(view: AgentView, p: AgentPost): Record<string, unknown> {
  return {
    id: p.id,
    author: view.name(p.pubkey),
    created_at: p.created_at,
    text: p.content.slice(0, MAX_TEXT),
    reply_to: p.replyTo ?? null,
  };
}

const fail = (error: string): AgentResult => ({ ok: false, data: { error } });
const done = (data: unknown): AgentResult => ({ ok: true, data });

/** Keeps an answer under the size the runtime accepts: lists are cut, never the fields that make it readable. */
export function fitAnswer(data: unknown): unknown {
  const size = () => JSON.stringify(data).length;
  if (size() <= MAX_ANSWER) return data;
  const cut = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.slice(0, Math.max(1, Math.floor(v.length / 2)));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, Array.isArray(x) ? x.slice(0, Math.max(1, Math.floor(x.length / 2))) : x]));
    return v;
  };
  let out = data;
  for (let i = 0; i < 12 && size() > MAX_ANSWER; i++) out = cut(out);
  return out;
}

/** Answers one tool call. Never throws: a bad call comes back as ok:false with a plain reason. */
export async function agentAnswer(tool: string, args: unknown, view: AgentView): Promise<AgentResult> {
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  try {
    switch (tool) {
      case "feed": {
        const all = view.posts();
        if (!all.length) return fail("no posts saved on this device yet. open Wave | Post once so it can load the feed.");
        const want = str(a.view) || "global";
        const me = view.me();
        const list = all
          .filter((p) => (want === "following" ? view.follows(p.pubkey) : want === "mine" ? !!me && p.pubkey === me : true))
          .slice(0, num(a.limit, 20, 50))
          .map((p) => show(view, p));
        return done(fitAnswer(list));
      }
      case "search": {
        const q = str(a.query).trim().toLowerCase();
        if (!q) return fail("query is empty");
        const list = view
          .posts()
          .filter((p) => p.content.toLowerCase().includes(q) || view.name(p.pubkey).toLowerCase().includes(q))
          .slice(0, num(a.limit, 15, 50))
          .map((p) => show(view, p));
        return done(fitAnswer(list));
      }
      case "thread": {
        const id = str(a.id).trim();
        if (!/^[0-9a-f]{64}$/.test(id)) return fail("id must be a post id (64 hex characters)");
        const t = view.thread(id);
        if (!t.focus) return fail("that post isn't saved on this device");
        return done(fitAnswer({ above: t.ancestors.map((p) => show(view, p)), post: show(view, t.focus), replies: t.replies.map((p) => show(view, p)) }));
      }
      case "status": {
        const s = view.status();
        const me = view.me();
        return done({ signed_in: !!me, name: me ? view.name(me) : null, ...s });
      }
      case "draft": {
        const text = str(a.text).trim();
        if (!text) return fail("text is empty");
        if (text.length > MAX_DRAFT) return fail(`drafts are limited to ${MAX_DRAFT} characters`);
        const reply = str(a.reply_to).trim();
        if (reply && !/^[0-9a-f]{64}$/.test(reply)) return fail("reply_to must be a post id (64 hex characters)");
        const list = await view.drafts();
        if (list.length >= MAX_DRAFTS) return fail(`there are already ${MAX_DRAFTS} drafts waiting for the person`);
        const at = Math.floor(Date.now() / 1000);
        await view.setDrafts([...list, { id: `d${at}${list.length}`, text, reply_to: reply || null, at }]);
        return done({ saved: true, note: "the person sees it under agent drafts in Wave | Post and decides whether to post it" });
      }
      default:
        return fail("unknown tool");
    }
  } catch (e) {
    return fail(String((e as Error)?.message ?? e).slice(0, 200) || "the tool failed");
  }
}

/** The key drafts live under, in the app's own storage (the same one Omarchy's MCP server writes). */
export const DRAFTS_KEY = "cache-agent-drafts";

/** Drafts waiting for the person, cleaned of anything that isn't one. */
export async function readAgentDrafts(host: Host): Promise<AgentDraft[]> {
  const list = await host.store.get<AgentDraft[]>(DRAFTS_KEY).catch(() => null);
  return (Array.isArray(list) ? list : [])
    .filter((d) => d && typeof d.id === "string" && typeof d.text === "string")
    .slice(0, MAX_DRAFTS)
    .map((d) => ({ id: d.id, text: String(d.text).slice(0, MAX_DRAFT), reply_to: typeof d.reply_to === "string" ? d.reply_to : null, at: Number(d.at) || 0 }));
}

export async function writeAgentDrafts(host: Host, list: AgentDraft[]): Promise<void> {
  await host.store.set(DRAFTS_KEY, list.length ? list.slice(0, MAX_DRAFTS) : null).catch(() => undefined);
}
