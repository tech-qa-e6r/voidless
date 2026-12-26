import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BlockSearch, searchStep } from "../../alt-text-editor/src/automation/NodePalette";
import type { NodeKind } from "../../alt-text-editor/src/automation/nodeGraph";

// The block search a link let go on the canvas opens: what it can't go into is off (the
// keys skip it), what would warn once linked is dimmed — each with its reason.

describe("the block search for a link let go", () => {
  const render = (kinds: NodeKind[], marks: Map<NodeKind, { refused?: string; warn?: string }>) =>
    renderToStaticMarkup(createElement(BlockSearch, { x: 0, y: 0, kinds, marks, onPick: () => {}, onClose: () => {} }));
  const rows = (html: string) => [...html.matchAll(/<div class="nv-suggest-item nv-search-item[^"]*"[^>]*>.*?<\/div>/g)].map((m) => m[0]);

  it("a block it can't go into is off, with why; one that would warn is dimmed with the gist", () => {
    const html = render(["move", "appendText", "date"], new Map([
      ["move", { refused: "Not after Create note — it sets the folder and the name itself" }],
      ["date", { warn: "A note just saved was changed today — on a save this always says the same; use On schedule" }],
    ]));
    const [move, add, date] = rows(html);
    expect(move).toContain("nv-search-item--off");
    expect(move).toContain('aria-disabled="true"');
    expect(move).toContain(">Not after Create note</span>");
    expect(add).not.toMatch(/--off|--warn/);
    expect(date).toContain("nv-search-item--warn");
    expect(date).toContain(">A note just saved was changed today</span>");
    // The full warning is the tooltip.
    expect(date).toContain('title="A note just saved was changed today — on a save this always says the same; use On schedule"');
  });

  it("the first row that can be picked is the one highlighted", () => {
    const [move, add] = rows(render(["move", "appendText"], new Map([["move", { refused: "" }]])));
    expect(move).not.toMatch(/ on[" ]/);
    expect(add).toMatch(/ on[" ]/);
  });

  it("↑ ↓ skip the rows that are off, round the list", () => {
    const off = (i: number) => i === 1 || i === 2;
    expect(searchStep(4, off, 0, 1)).toBe(3);
    expect(searchStep(4, off, 3, 1)).toBe(0);
    expect(searchStep(4, off, 0, -1)).toBe(3);
    expect(searchStep(4, off, 3, -1)).toBe(0);
    expect(searchStep(3, (i) => i !== 1, 1, 1)).toBe(1); // nothing else: stays
  });
});
