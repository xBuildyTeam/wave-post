import { describe, expect, it } from "vitest";
import { createState } from "../src/state";
import { createWebHost } from "../src/host/web";
import { renderFooter } from "../src/ui/render";

// Narrow windows: the footer carries a bottom bar (styles.css shows it under 980 px) that switches the one
// column between the feed, chats, the menu and the network panel.
describe("bottom bar for narrow windows", () => {
  const bar = (html: string) => html.slice(html.indexOf('<nav class="mbar"'));

  it("offers menu, feed, chats and network, with feed active by default", () => {
    const state = createState(createWebHost());
    const html = bar(renderFooter(state));
    expect(html).toContain('data-open="main"');
    for (const id of ["menu", "feed", "chats", "network"]) expect(html).toContain(`data-action="pane" data-pane="${id}"`);
    expect(html).toMatch(/class="mb-feed on"/);
  });

  it("marks the open panel, or chats when the chats page is showing", () => {
    const state = createState(createWebHost());
    state.pane = "network";
    expect(bar(renderFooter(state))).toMatch(/data-open="network".*class="mb-network on"/);
    state.pane = "main";
    state.view = "chats";
    expect(bar(renderFooter(state))).toMatch(/class="mb-chats on"/);
  });

  it("keeps the key hints in their own wrapper so narrow windows can hide them", () => {
    const html = renderFooter(createState(createWebHost()));
    expect(html).toMatch(/<span class="kh"><span><b>j\/k<\/b> move/);
  });
});
