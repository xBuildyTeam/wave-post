import { describe, it, expect, beforeEach, vi } from "vitest";
import { generateSecretKey, getPublicKey } from "nostr-tools/pure";
import { createWebHost } from "../src/host/web";
import { createState, type Post, type State } from "../src/state";
import { agentAnswer, agentTools, fitAnswer, readAgentDrafts, writeAgentDrafts, MAX_ANSWER, MAX_DRAFT, MAX_DRAFTS, type AgentDraft, type AgentView } from "../src/lib/agent-tools";
import { answerAgentCall, startDappAgent } from "../src/dapp/agent";

const hex = (n: number) => Array.from({ length: 64 }, (_, i) => "0123456789abcdef"[(n + i) % 16]).join("");
const alice = { sk: generateSecretKey(), pk: getPublicKey(generateSecretKey()) };
const bob = getPublicKey(generateSecretKey());
const carol = getPublicKey(generateSecretKey());

function post(id: string, pubkey: string, content: string, at: number, replyTo: string | null = null): Post {
  return { id, pubkey, content, created_at: at, kind: 1, tags: replyTo ? [["e", replyTo]] : [], sig: "0".repeat(128), pow: 0, replyTo };
}

/** The dApp's view over a real state, written here so the tools are tested against what they will see. */
function viewOf(state: State): AgentView {
  return {
    me: () => alice.pk,
    posts: () => [...state.posts.values()].sort((a, b) => b.created_at - a.created_at),
    name: (pk) => (pk === bob ? "bob" : pk.slice(0, 6)),
    follows: (pk) => pk === bob,
    thread: (id) => {
      const focus = state.posts.get(id) ?? null;
      const above = focus?.replyTo ? [state.posts.get(focus.replyTo)!].filter(Boolean) : [];
      const below = [...state.posts.values()].filter((p) => p.replyTo === id);
      return { ancestors: above, focus, replies: below };
    },
    status: () => ({ unread_mentions: 2, new_following: 3, drafts: 1, updated: 1700000000 }),
    drafts: () => readAgentDrafts(state.host),
    setDrafts: (list) => writeAgentDrafts(state.host, list),
  };
}

describe("agent tools (WDP 0.5 agent)", () => {
  let state: State;
  beforeEach(() => {
    localStorage.clear();
    state = createState(createWebHost());
    state.settings.pubkey = alice.pk;
    state.follows = new Set([bob]);
    state.posts.set("a".repeat(64), post("a".repeat(64), bob, "hello from bob", 1700000000));
    state.posts.set("b".repeat(64), post("b".repeat(64), alice.pk, "my own note", 1700000100));
    state.posts.set("c".repeat(64), post("c".repeat(64), carol, "a reply about relays", 1700000200, "a".repeat(64)));
  });

  it("offers the five tools under the names and limits Wave accepts", () => {
    const tools = agentTools();
    expect(tools.map((t) => t.name)).toEqual(["feed", "search", "thread", "status", "draft"]);
    expect(tools.length).toBeLessThanOrEqual(12);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(10);
      expect(t.params).toBeTypeOf("object");
      // With the chat permission a dApp must not offer chat-sounding tools.
      expect(t.name).not.toMatch(/chat|dm|message|inbox|private/);
    }
    // The only tool that writes is the draft one, so nothing can post or sign.
    expect(tools.filter((t) => t.write).map((t) => t.name)).toEqual(["draft"]);
    // Wave's runtime refuses the whole offer when one description or schema is too big (300 / 2000 chars).
    for (const t of tools) {
      expect(t.description.length).toBeLessThanOrEqual(300);
      expect(JSON.stringify(t.params).length).toBeLessThanOrEqual(2000);
    }
  });

  it("feed answers with the posts on this device, newest first, by view", async () => {
    const view = viewOf(state);
    const all = await agentAnswer("feed", {}, view);
    expect(all.ok).toBe(true);
    expect((all.data as Array<{ text: string }>).map((p) => p.text)).toEqual(["a reply about relays", "my own note", "hello from bob"]);
    expect((all.data as Array<{ author: string }>)[2].author).toBe("bob");
    const mine = await agentAnswer("feed", { view: "mine" }, view);
    expect((mine.data as Array<{ text: string }>).map((p) => p.text)).toEqual(["my own note"]);
    const following = await agentAnswer("feed", { view: "following" }, view);
    expect((following.data as Array<{ text: string }>).map((p) => p.text)).toEqual(["hello from bob"]);
    const one = await agentAnswer("feed", { limit: "1" }, view);
    expect(one.data as unknown[]).toHaveLength(1);
  });

  it("feed says what to do when nothing is saved, and search matches text or author", async () => {
    const empty = await agentAnswer("feed", {}, viewOf(createState(createWebHost())));
    expect(empty.ok).toBe(false);
    expect(String((empty.data as { error: string }).error)).toMatch(/no posts/);
    const view = viewOf(state);
    const byText = await agentAnswer("search", { query: "RELAYS" }, view);
    expect((byText.data as Array<{ id: string }>).map((p) => p.id)).toEqual(["c".repeat(64)]);
    const byName = await agentAnswer("search", { query: "bob" }, view);
    expect((byName.data as Array<{ text: string }>).map((p) => p.text)).toEqual(["hello from bob"]);
    expect((await agentAnswer("search", { query: "  " }, view)).ok).toBe(false);
  });

  it("thread gives the post with what it replies to and its replies, and refuses unknown ids", async () => {
    const t = await agentAnswer("thread", { id: "c".repeat(64) }, viewOf(state));
    expect(t.ok).toBe(true);
    const data = t.data as { above: unknown[]; post: { text: string }; replies: unknown[] };
    expect(data.post.text).toBe("a reply about relays");
    expect(data.above).toHaveLength(1);
    expect(data.replies).toHaveLength(0);
    const parent = await agentAnswer("thread", { id: "a".repeat(64) }, viewOf(state));
    expect((parent.data as { replies: Array<{ text: string }> }).replies.map((p) => p.text)).toEqual(["a reply about relays"]);
    expect((await agentAnswer("thread", { id: "not-an-id" }, viewOf(state))).ok).toBe(false);
    expect((await agentAnswer("thread", { id: "f".repeat(64) }, viewOf(state))).ok).toBe(false);
  });

  it("status counts unread mentions, new follows and drafts", async () => {
    const s = await agentAnswer("status", {}, viewOf(state));
    expect(s.ok).toBe(true);
    expect(s.data).toMatchObject({ signed_in: true, unread_mentions: 2, new_following: 3, drafts: 1 });
  });

  it("draft leaves a draft for the person in this app's storage and posts nothing", async () => {
    const view = viewOf(state);
    const r = await agentAnswer("draft", { text: "  a note from the assistant  " }, view);
    expect(r.ok).toBe(true);
    const saved = await readAgentDrafts(state.host);
    expect(saved.map((d) => d.text)).toEqual(["a note from the assistant"]);
    expect(saved[0].reply_to).toBeNull();
    const reply = await agentAnswer("draft", { text: "replying", reply_to: "a".repeat(64) }, view);
    expect(reply.ok).toBe(true);
    expect((await readAgentDrafts(state.host)).map((d) => d.reply_to)).toEqual([null, "a".repeat(64)]);
    // Nothing was published: the tool has no way to, it only wrote the drafts key.
    expect(Object.keys(localStorage).filter((k) => k.includes("agent-drafts"))).toHaveLength(1);
  });

  it("draft refuses empty, too long, bad reply ids and a full list", async () => {
    const view = viewOf(state);
    expect((await agentAnswer("draft", { text: "   " }, view)).ok).toBe(false);
    expect((await agentAnswer("draft", { text: "x".repeat(MAX_DRAFT + 1) }, view)).ok).toBe(false);
    expect((await agentAnswer("draft", { text: "hi", reply_to: "nope" }, view)).ok).toBe(false);
    expect((await agentAnswer("draft", { text: "x".repeat(MAX_DRAFT) }, view)).ok).toBe(true);
    const full: AgentDraft[] = Array.from({ length: MAX_DRAFTS }, (_, i) => ({ id: `d${i}`, text: `t${i}`, reply_to: null, at: i }));
    await writeAgentDrafts(state.host, full);
    const over = await agentAnswer("draft", { text: "one more" }, view);
    expect(over.ok).toBe(false);
    expect(String((over.data as { error: string }).error)).toMatch(/drafts waiting/);
    expect(await readAgentDrafts(state.host)).toHaveLength(MAX_DRAFTS);
  });

  it("unknown tools and broken arguments come back as a plain reason, never a throw", async () => {
    const view = viewOf(state);
    const unknown = await agentAnswer("delete_everything", {}, view);
    expect(unknown.ok).toBe(false);
    expect(unknown.data).toEqual({ error: "unknown tool" });
    expect((await agentAnswer("feed", "not an object", view)).ok).toBe(true);
    const broken = viewOf(state);
    broken.posts = () => {
      throw new Error("state went away");
    };
    const r = await agentAnswer("feed", {}, broken);
    expect(r.ok).toBe(false);
    expect(String((r.data as { error: string }).error)).toContain("state went away");
  });

  it("drafts read back from storage drop anything that isn't a draft", async () => {
    const store = new Map<string, unknown>();
    const host = { store: { get: async (k: string) => store.get(k) ?? null, set: async (k: string, v: unknown) => { store.set(k, v); }, del: async (k: string) => { store.delete(k); }, keys: async () => [...store.keys()] } } as unknown as State["host"];
    await writeAgentDrafts(host, [{ id: "d1", text: "one", reply_to: null, at: 5 }]);
    expect(store.get("cache-agent-drafts")).toHaveLength(1);
    expect((await readAgentDrafts(host)).map((d) => d.text)).toEqual(["one"]);
    store.set("cache-agent-drafts", [{ id: "d2", text: "two" }, { nope: true }, { id: "d3" }]);
    expect((await readAgentDrafts(host)).map((d) => d.id)).toEqual(["d2"]);
    await writeAgentDrafts(host, []);
    expect(store.get("cache-agent-drafts")).toBeNull();
  });

  it("answers stay under the runtime's 32 KB limit", () => {
    const many = Array.from({ length: 400 }, (_, i) => ({ id: hex(i), author: "a name", created_at: i, text: "y".repeat(400), reply_to: null }));
    const fitted = fitAnswer(many);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(MAX_ANSWER);
    expect((fitted as unknown[]).length).toBeGreaterThan(0);
    const small = [{ id: "x" }];
    expect(fitAnswer(small)).toBe(small);
  });
});

describe("agent calls from Wave", () => {
  let state: State;
  let sent: Array<{ call: string; ok: boolean; data: unknown }>;
  let handler: ((data: unknown) => void) | null;
  let offered: string[];
  beforeEach(() => {
    localStorage.clear();
    state = createState(createWebHost());
    state.settings.pubkey = alice.pk;
    state.posts.set("a".repeat(64), post("a".repeat(64), bob, "hello from bob", 1700000000));
    sent = [];
    handler = null;
    offered = [];
    (window as unknown as { wave: unknown }).wave = {
      agent: {
        offer: async (tools: Array<{ name: string }>) => {
          offered = tools.map((t) => t.name);
          return offered;
        },
        result: async (call: string, ok: boolean, data: unknown) => {
          sent.push({ call, ok, data });
          return true;
        },
      },
      on: (event: string, f: (data: unknown) => void) => {
        if (event === "agent.call") handler = f;
      },
    };
  });

  it("offers the tools once and answers each agent.call with result(call, ok, data)", async () => {
    startDappAgent(() => state);
    await vi.waitFor(() => expect(offered).toHaveLength(5));
    expect(offered).toContain("draft");
    expect(handler).toBeTypeOf("function");
    handler!({ call: "c1", tool: "status", args: {} });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].call).toBe("c1");
    expect(sent[0].ok).toBe(true);
    expect(sent[0].data).toMatchObject({ signed_in: true });
    handler!({ call: "c2", tool: "feed", args: { limit: 1 } });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect((sent[1].data as Array<{ text: string }>)[0].text).toBe("hello from bob");
  });

  it("answers a bad tool with ok:false and ignores a call without an id", async () => {
    startDappAgent(() => state);
    await vi.waitFor(() => expect(handler).toBeTypeOf("function"));
    handler!({ tool: "feed", args: {} });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(0);
    await answerAgentCall({ call: "c9", tool: "chats", args: {} }, () => state);
    expect(sent).toEqual([{ call: "c9", ok: false, data: { error: "unknown tool" } }]);
  });

  it("a draft from Wave shows under agent drafts and nothing posts", async () => {
    startDappAgent(() => state);
    await vi.waitFor(() => expect(handler).toBeTypeOf("function"));
    handler!({ call: "d1", tool: "draft", args: { text: "try this post" } });
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].ok).toBe(true);
    expect((await readAgentDrafts(state.host)).map((d) => d.text)).toEqual(["try this post"]);
  });
});
