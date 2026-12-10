import { describe, expect, it } from "vitest";
import { countGraphemes, graphemes, limitGraphemes, findLinks, countLinks, isOnlyLinks, escapeHtml, normalizeText } from "../src/lib/text";

describe("grapheme counting", () => {
  it("counts plain text", () => {
    expect(countGraphemes("hello")).toBe(5);
    expect(countGraphemes("")).toBe(0);
  });

  it("counts a family emoji as one grapheme", () => {
    expect(countGraphemes("👨‍👩‍👧‍👦")).toBe(1);
    expect(graphemes("a👨‍👩‍👧‍👦b")).toHaveLength(3);
  });

  it("counts flags and combining marks as one", () => {
    expect(countGraphemes("🇯🇵")).toBe(1);
    expect(countGraphemes("e\u0301")).toBe(1);
  });

  it("limits without splitting a grapheme", () => {
    expect(limitGraphemes("👨‍👩‍👧‍👦abc", 2)).toBe("👨‍👩‍👧‍👦a");
    expect(limitGraphemes("short", 280)).toBe("short");
  });
});

describe("links", () => {
  it("finds http(s) links and offsets", () => {
    const text = "see https://example.com/a and http://b.test";
    const links = findLinks(text);
    expect(links.map((l) => l.url)).toEqual(["https://example.com/a", "http://b.test"]);
    expect(text.slice(links[0].start, links[0].end)).toBe("https://example.com/a");
  });

  it("ignores other schemes", () => {
    expect(findLinks("javascript:alert(1) file:///etc/passwd")).toHaveLength(0);
  });

  it("counts links and detects link-only posts", () => {
    expect(countLinks("a https://x.test b https://y.test c https://z.test")).toBe(3);
    expect(isOnlyLinks("https://x.test https://y.test")).toBe(true);
    expect(isOnlyLinks("look at https://x.test")).toBe(false);
  });
});

describe("escaping and normalising", () => {
  it("escapes html", () => {
    expect(escapeHtml('<b>&"')).toBe("&lt;b&gt;&amp;&quot;");
  });

  it("normalises case, whitespace and zero-width characters for duplicate detection", () => {
    expect(normalizeText("  Hello   World ")).toBe(normalizeText("hello world"));
    expect(normalizeText("he\u200bllo")).toBe(normalizeText("hello"));
  });
});
