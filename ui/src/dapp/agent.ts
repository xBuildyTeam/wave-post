// Wave's assistant can use Wave | Post from the dApp (WDP 0.5 "agent"): we offer five tools and answer the
// calls Wave sends as "agent.call" events. The assistant runs in Wave, so it never reaches this app's keys,
// relays or chats; a tool answer is data for it, and the only thing a tool can change is a draft the person
// posts or discards themselves.
import { wave } from "./wave";
import { app } from "../appctx";
import { authorName, selfPubkey, threadOf, type State } from "../state";
import { agentAnswer, agentTools, readAgentDrafts, writeAgentDrafts, type AgentDraft, type AgentPost, type AgentView } from "../lib/agent-tools";

const now = () => Math.floor(Date.now() / 1000);

/** The app as a tool sees it: the posts this device has, and drafts in this dApp's own storage. */
function agentView(state: () => State): AgentView {
  const s = () => state();
  return {
    me: () => selfPubkey(s()),
    posts: () => [...s().posts.values()].sort((a, b) => b.created_at - a.created_at).slice(0, 800) as AgentPost[],
    name: (pk) => authorName(s(), pk),
    follows: (pk) => s().follows.has(pk),
    thread: (id) => {
      const t = threadOf(s(), id);
      return { ancestors: t.ancestors as AgentPost[], focus: t.focus as AgentPost | null, replies: t.replies.map((r) => r.post) as AgentPost[] };
    },
    status: () => {
      const st = s();
      const me = selfPubkey(st);
      const posts = [...st.posts.values()];
      const mentions = me ? posts.filter((p) => p.pubkey !== me && p.tags.some((t) => t[0] === "p" && t[1] === me) && !st.read.has(p.id)).length : 0;
      const following = posts.filter((p) => st.follows.has(p.pubkey) && !st.read.has(p.id)).length;
      return { unread_mentions: mentions, new_following: following, drafts: st.agentDrafts.length, updated: now() };
    },
    drafts: () => readAgentDrafts(s().host),
    setDrafts: async (list: AgentDraft[]) => {
      await writeAgentDrafts(s().host, list);
      // Show it under agent drafts on the network page (nothing posts until the person says so).
      await (app.checkAgentDrafts as undefined | (() => Promise<void>))?.();
    },
  };
}

/** Answers one call from Wave's assistant. Never throws: Wave gets ok:false and the reason. */
export async function answerAgentCall(data: unknown, state: () => State): Promise<void> {
  const d = (data ?? {}) as { call?: unknown; tool?: unknown; args?: unknown };
  const call = typeof d.call === "string" ? d.call : "";
  if (!call) return;
  const w = wave();
  try {
    const r = await agentAnswer(String(d.tool ?? ""), d.args, agentView(state));
    await w.agent.result(call, r.ok, r.data);
  } catch (e) {
    await w.agent.result(call, false, { error: String((e as Error)?.message ?? e).slice(0, 200) }).catch(() => undefined);
  }
}

/** Offers the tools once and listens for calls. Wave asks the person before the first tool runs; a Wave
 *  without agent tools (or a refusal) just leaves the tools out. */
export function startDappAgent(state: () => State): void {
  const w = wave();
  if (!w?.agent) return;
  w.on("agent.call", (data: unknown) => void answerAgentCall(data, state));
  void w.agent.offer(agentTools()).catch(() => undefined);
}
