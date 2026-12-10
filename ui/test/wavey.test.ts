import { describe, expect, it } from "vitest";
import { GUIDE, parseGuide, searchGuide, parseCardText, answerFromSources, contextFor, loadWaveyCards, GUIDE_TEXT } from "../src/ui/wavey";
import { WAVEY_LISTING_REF, WAVE_OFFICIAL_SIGNER, WAVE_RELAY } from "../src/config";

describe("wavey guide", () => {
  it("splits the bundled how-to into topics", () => {
    expect(GUIDE.length).toBeGreaterThanOrEqual(10);
    expect(GUIDE.map((t) => t.title)).toContain("Signing in");
    for (const t of GUIDE) expect(t.text.length).toBeGreaterThan(40);
  });

  it("parses ## sections and ignores the preamble", () => {
    const g = parseGuide("# Title\nintro\n\n## One\nfirst text\n\n## Two\nsecond text");
    expect(g).toEqual([{ title: "One", text: "first text", from: "wave | post guide" }, { title: "Two", text: "second text", from: "wave | post guide" }]);
  });

  it("finds the right topic for common questions", () => {
    expect(searchGuide("how do I log in with my key")[0]?.title).toBe("Signing in");
    expect(searchGuide("why are the relays red")[0]?.title).toBe("Relays");
    expect(searchGuide("zzz qqq")).toEqual([]);
  });

  it("never mentions an IP address in the guide", () => {
    const all = GUIDE.map((t) => t.text).join(" ");
    expect(/\b\d{1,3}(\.\d{1,3}){3}\b/.test(all)).toBe(false);
  });
});

import { relayLabel } from "../src/lib/relayLabel";
describe("onion relay labels", () => {
  it("shortens onion addresses", () => {
    expect(relayLabel("ws://abcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrstuvwx.onion")).toBe("onion relay abcdef…");
  });
});

describe("wavey chat sources", () => {
  it("reads JSON and plain-text cards", () => {
    expect(parseCardText(JSON.stringify({ title: "Wave Swap", text: "swap tokens on theta" }), "v3:1")).toEqual({ title: "Wave Swap", text: "swap tokens on theta", from: "wavey card v3:1" });
    expect(parseCardText("# Bots\nbots answer from cards", "v3:2")?.title).toBe("Bots");
    expect(parseCardText(JSON.stringify({ schema: "x" }), "v3:3")).toBeNull();
  });

  it("answers from the best source and says where it came from", () => {
    const cards = [{ title: "Wave Swap", text: "swap tfuel for wave tokens in the wallet", from: "wavey card v3:9" }];
    const a = answerFromSources("how do i swap tfuel", [...GUIDE, ...cards]);
    expect(a.from).toBe("wavey card v3:9");
    expect(answerFromSources("how do I sign in", GUIDE).from).toBe("wave | post guide");
    expect(answerFromSources("zzz qqq", GUIDE).from).toBeUndefined();
  });

  it("keeps the AI context under 20,000 characters", () => {
    const big = Array.from({ length: 30 }, (_, i) => ({ title: `swap ${i}`, text: "swap ".repeat(900), from: `wavey card v3:${i}` }));
    const ctx = contextFor("swap", big);
    expect(ctx.startsWith(GUIDE_TEXT)).toBe(true);
    expect(ctx.length).toBeLessThanOrEqual(20000);
  });

  it("only uses cards from Wave's official signer with a matching fingerprint", async () => {
    const store = new Map<string, unknown>();
    const st = { get: async <T,>(k: string) => (store.get(k) as T) ?? null, set: async (k: string, v: unknown) => void store.set(k, v) };
    const cards: Record<string, { creator: string; text: string; shaOk: boolean }> = {
      [WAVEY_LISTING_REF]: { creator: WAVE_OFFICIAL_SIGNER, shaOk: true, text: JSON.stringify({ knowledge: ["v3:10", "v3:11", "v3:12"] }) },
      "v3:10": { creator: WAVE_OFFICIAL_SIGNER, shaOk: true, text: JSON.stringify({ title: "Good", text: "real card" }) },
      "v3:11": { creator: "0x0000000000000000000000000000000000000001", shaOk: true, text: JSON.stringify({ title: "Fake", text: "not wave" }) },
      "v3:12": { creator: WAVE_OFFICIAL_SIGNER, shaOk: false, text: JSON.stringify({ title: "Bad", text: "tampered" }) },
    };
    const read = async (ref: string) => (cards[ref] ? { ref, tags: [], ...cards[ref] } : null);
    const got = await loadWaveyCards(read, st);
    expect(got.map((c) => c.title)).toEqual(["Good"]);
    expect(store.has("wavey-cards")).toBe(true);
  });
});

describe("wave relay", () => {
  it("is a default relay and shows as wave relay", () => {
    expect(relayLabel(WAVE_RELAY)).toBe("wave relay");
  });
});
