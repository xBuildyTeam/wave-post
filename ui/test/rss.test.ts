import { describe, expect, it } from "vitest";
import { parseFeed, exportPostsAtom, buildOpml, parseOpml, plainText } from "../src/lib/rss";
import { noteEncode } from "nostr-tools/nip19";
import { sign } from "./helpers";

const RSS2 = `<?xml version="1.0"?><rss version="2.0"><channel><title>Example</title>
<item><title>One</title><link>https://example.com/1</link><description>first &lt;b&gt;item&lt;/b&gt;</description><pubDate>Wed, 09 Dec 2026 10:00:00 GMT</pubDate></item>
<item><title>Two</title><link>https://example.com/2</link><description>second</description></item>
</channel></rss>`;

const RDF = `<?xml version="1.0"?><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" xmlns="http://purl.org/rss/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel><title>RDF feed</title></channel>
<item><title>Rdf one</title><link>https://example.com/rdf</link><description>rdf body</description></item></rdf:RDF>`;

const ATOM = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom feed</title>
<entry><title>Atom one</title><link rel="alternate" href="https://example.com/atom"/><id>tag:1</id><summary>atom body</summary><updated>2026-12-09T10:00:00Z</updated></entry></feed>`;

const JSONFEED = JSON.stringify({
  version: "https://jsonfeed.org/version/1.1",
  title: "Json feed",
  items: [{ id: "1", title: "Json one", url: "https://example.com/json", content_text: "json body", date_published: "2026-12-09T10:00:00Z" }],
});

describe("feed parsing", () => {
  it("parses RSS 2.0", () => {
    const feed = parseFeed(RSS2, "application/rss+xml");
    expect(feed.title).toBe("Example");
    expect(feed.items).toHaveLength(2);
    expect(feed.items[0].link).toBe("https://example.com/1");
    expect(feed.items[0].summary).toBe("first item");
    expect(feed.items[0].published).toBeGreaterThan(0);
  });

  it("parses RSS 1.0 / RDF", () => {
    const feed = parseFeed(RDF, "text/xml");
    expect(feed.title).toBe("RDF feed");
    expect(feed.items[0].title).toBe("Rdf one");
  });

  it("parses Atom", () => {
    const feed = parseFeed(ATOM, "application/atom+xml");
    expect(feed.title).toBe("Atom feed");
    expect(feed.items[0].link).toBe("https://example.com/atom");
    expect(feed.items[0].published).toBe(Math.floor(Date.parse("2026-12-09T10:00:00Z") / 1000));
  });

  it("parses JSON Feed by content type and by body", () => {
    expect(parseFeed(JSONFEED, "application/feed+json").items[0].title).toBe("Json one");
    expect(parseFeed(JSONFEED, "").title).toBe("Json feed");
  });

  it("returns an empty feed for junk instead of throwing", () => {
    expect(parseFeed("not a feed", "text/plain").items).toEqual([]);
    expect(parseFeed("<html><body>hi</body></html>", "text/html").items).toEqual([]);
  });

  it("strips markup from summaries", () => {
    expect(plainText("<p>hello <a href='x'>world</a></p>")).toBe("hello world");
  });
});

describe("atom export", () => {
  it("writes your own posts as a valid atom feed", () => {
    const posts = [sign(new Uint8Array(32).fill(1), { content: "first post & more", created_at: 1_700_000_000 })];
    const atom = exportPostsAtom(posts, { title: "eddie", npub: "npub1xyz" });
    expect(atom).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(atom).toContain("first post &amp; more");
    expect(atom).toContain(noteEncode(posts[0].id));
    expect(atom.trim().endsWith("</feed>")).toBe(true);
  });
});

describe("opml", () => {
  it("round trips feeds", () => {
    const opml = buildOpml([{ id: "a", url: "https://example.com/feed.xml", title: "Example" }]);
    const parsed = parseOpml(opml);
    expect(parsed).toEqual([{ title: "Example", url: "https://example.com/feed.xml" }]);
  });
});
