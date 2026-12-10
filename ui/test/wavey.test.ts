import { describe, expect, it } from "vitest";
import { GUIDE, parseGuide, searchGuide } from "../src/ui/wavey";

describe("wavey guide", () => {
  it("splits the bundled how-to into topics", () => {
    expect(GUIDE.length).toBeGreaterThanOrEqual(10);
    expect(GUIDE.map((t) => t.title)).toContain("Signing in");
    for (const t of GUIDE) expect(t.text.length).toBeGreaterThan(40);
  });

  it("parses ## sections and ignores the preamble", () => {
    const g = parseGuide("# Title\nintro\n\n## One\nfirst text\n\n## Two\nsecond text");
    expect(g).toEqual([{ title: "One", text: "first text" }, { title: "Two", text: "second text" }]);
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
