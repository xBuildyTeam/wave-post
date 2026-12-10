// RSS / Atom / JSON Feed reading and Atom/OPML writing (SPEC 5).
// Parsing uses DOMParser; items are reduced to plain text and are never fetched further.
import { noteEncode } from "nostr-tools/nip19";
import type { NostrEvent } from "../host/types";
import type { RssFeedConfig } from "../config";

export interface FeedItem {
  id: string;
  title: string;
  link: string;
  summary: string;
  published: number | null;
}

export interface ParsedFeed {
  title: string;
  items: FeedItem[];
}

const MAX_ITEMS = 100;

/** Strip tags and decode entities. No images, no previews, no remote loads. */
export function plainText(input: string): string {
  if (!input) return "";
  const doc = new DOMParser().parseFromString(`<body>${input}</body>`, "text/html");
  const text = doc.body?.textContent ?? "";
  return text.replace(/\s+/g, " ").trim();
}

function textOf(el: Element | null | undefined): string {
  return el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function first(parent: Element, names: string[]): Element | null {
  for (const name of names) {
    const el = parent.getElementsByTagName(name)[0];
    if (el) return el;
  }
  return null;
}

function parseDate(value: string): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

function fromJsonFeed(body: string): ParsedFeed {
  const data = JSON.parse(body) as {
    title?: string;
    items?: Array<{
      id?: string | number;
      title?: string;
      url?: string;
      external_url?: string;
      content_text?: string;
      content_html?: string;
      summary?: string;
      date_published?: string;
    }>;
  };
  const items = (data.items ?? []).slice(0, MAX_ITEMS).map((it, i) => ({
    id: String(it.id ?? it.url ?? `item-${i}`),
    title: plainText(it.title ?? ""),
    link: it.url ?? it.external_url ?? "",
    summary: plainText(it.content_text ?? it.content_html ?? it.summary ?? ""),
    published: parseDate(it.date_published ?? ""),
  }));
  return { title: plainText(data.title ?? "feed"), items };
}

/** Parse any supported feed. Junk comes back as an empty feed, never an exception. */
export function parseFeed(body: string, contentType = ""): ParsedFeed {
  const trimmed = body.replace(/^\uFEFF/, "").trimStart();
  if (contentType.includes("json") || trimmed.startsWith("{")) return fromJsonFeed(trimmed);

  const doc = new DOMParser().parseFromString(trimmed, "application/xml");
  const error = doc.getElementsByTagName("parsererror")[0];
  if (error) return { title: "", items: [] };

  const root = doc.documentElement;
  const tag = root.tagName.toLowerCase();

  // Atom
  if (tag === "feed") {
    const entries = Array.from(root.getElementsByTagName("entry")).slice(0, MAX_ITEMS);
    const items = entries.map((entry, i) => {
      const links = Array.from(entry.getElementsByTagName("link"));
      const alternate = links.find((l) => (l.getAttribute("rel") ?? "alternate") === "alternate") ?? links[0];
      const link = alternate?.getAttribute("href") ?? "";
      const content = first(entry, ["content", "summary"]);
      const published = parseDate(textOf(first(entry, ["published", "updated"])));
      return {
        id: textOf(first(entry, ["id"])) || link || `entry-${i}`,
        title: plainText(textOf(first(entry, ["title"]))),
        link,
        summary: plainText(textOf(content)),
        published,
      };
    });
    return { title: plainText(textOf(first(root, ["title"]))), items };
  }

  // RSS 2.0 and RSS 1.0 / RDF
  const channel = first(root, ["channel"]) ?? root;
  // RSS 1.0 / RDF keeps its <item> elements beside <channel>, not inside it.
  const scope = tag.endsWith("rdf") ? root : channel;
  const itemEls = Array.from(scope.getElementsByTagName("item")).slice(0, MAX_ITEMS);
  if (itemEls.length === 0 && tag !== "rss" && !tag.endsWith("rdf")) {
    return { title: "", items: [] };
  }
  const items = itemEls.map((item, i) => {
    const link = textOf(first(item, ["link"])) || item.getElementsByTagName("link")[0]?.getAttribute("href") || "";
    const date = textOf(first(item, ["pubDate", "dc:date", "date"]));
    return {
      id: textOf(first(item, ["guid"])) || link || `item-${i}`,
      title: plainText(textOf(first(item, ["title"]))),
      link,
      summary: plainText(textOf(first(item, ["description", "content:encoded", "summary"]))),
      published: parseDate(date),
    };
  });
  return { title: plainText(textOf(first(channel, ["title"]))), items };
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** "Export my posts as RSS": an Atom feed of your own kind 1 posts (SPEC 5). */
export function exportPostsAtom(
  posts: NostrEvent[],
  opts: { title: string; npub: string; updated?: number },
): string {
  const sorted = [...posts].sort((a, b) => b.created_at - a.created_at);
  const updated = opts.updated ?? sorted[0]?.created_at ?? Math.floor(Date.now() / 1000);
  const entries = sorted
    .map((post) => {
      const note = noteEncode(post.id);
      const firstLine = post.content.split("\n")[0].slice(0, 120);
      return [
        "  <entry>",
        `    <title>${xmlEscape(firstLine || "(no text)")}</title>`,
        `    <id>nostr:${note}</id>`,
        `    <link rel="alternate" href="https://njump.me/${note}"/>`,
        `    <published>${new Date(post.created_at * 1000).toISOString()}</published>`,
        `    <updated>${new Date(post.created_at * 1000).toISOString()}</updated>`,
        `    <content type="text">${xmlEscape(post.content)}</content>`,
        "  </entry>",
      ].join("\n");
    })
    .join("\n");
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <title>${xmlEscape(opts.title)}</title>`,
    `  <id>nostr:${opts.npub}</id>`,
    `  <updated>${new Date(updated * 1000).toISOString()}</updated>`,
    "  <author>",
    `    <name>${xmlEscape(opts.title)}</name>`,
    `    <uri>nostr:${opts.npub}</uri>`,
    "  </author>",
    entries,
    "</feed>",
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildOpml(feeds: RssFeedConfig[], title = "wave post feeds"): string {
  const outlines = feeds
    .map((f) => `    <outline type="rss" text="${xmlEscape(f.title)}" title="${xmlEscape(f.title)}" xmlUrl="${xmlEscape(f.url)}"/>`)
    .join("\n");
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    "  <head>",
    `    <title>${xmlEscape(title)}</title>`,
    "  </head>",
    "  <body>",
    outlines,
    "  </body>",
    "</opml>",
    "",
  ].join("\n");
}

export function parseOpml(xml: string): Array<{ title: string; url: string }> {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror")[0]) throw new Error("OPML is not valid XML");
  return Array.from(doc.getElementsByTagName("outline"))
    .map((o) => ({
      title: o.getAttribute("title") ?? o.getAttribute("text") ?? "",
      url: o.getAttribute("xmlUrl") ?? "",
    }))
    .filter((o) => /^https?:\/\//i.test(o.url));
}
