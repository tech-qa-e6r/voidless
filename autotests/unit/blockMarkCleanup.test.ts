import { describe, it, expect } from "vitest";
import {
  blockRefsIn, blockRefDiff, mentionsMark, markRemoval, markRestore,
} from "../../alt-text-editor/src/blockMarkCleanup";

const apply = (doc: string, c: { from: number; to: number; insert: string }) => doc.slice(0, c.from) + c.insert + doc.slice(c.to);

describe("blockRefsIn", () => {
  it("reads links, same-note links, embeds and table-escaped pipes", () => {
    const text = "[[Plan#^abc123|the goal]] [[#^x1]] ![[Notes/Day#^Q-2]] | [[Plan#^def\\|cell]] |";
    expect(blockRefsIn(text)).toEqual([
      { note: "Plan", id: "abc123" }, { note: "", id: "x1" }, { note: "Notes/Day", id: "Q-2" }, { note: "Plan", id: "def" },
    ]);
  });
  it("heading links and page links aren't block links", () => {
    expect(blockRefsIn("[[Plan#Goals]] [[Plan]] [[Plan|alias]]")).toEqual([]);
  });
});

describe("blockRefDiff", () => {
  it("a deleted link is removed", () => {
    expect(blockRefDiff("See [[A#^abc|here]] end", "See  end")).toEqual({ removed: [{ note: "A", id: "abc" }], added: [] });
  });
  it("editing a link's label changes nothing", () => {
    expect(blockRefDiff("[[A#^abc|here]]", "[[A#^abc|her]]")).toEqual({ removed: [], added: [] });
  });
  it("a retyped mark is one removed and one added", () => {
    expect(blockRefDiff("[[A#^abc]]", "[[A#^abd]]")).toEqual({ removed: [{ note: "A", id: "abc" }], added: [{ note: "A", id: "abd" }] });
  });
  it("two links to one block, one deleted — one removed, by count", () => {
    expect(blockRefDiff("[[A#^abc|1]] [[a#^ABC|2]]", "[[A#^abc|1]]").removed).toEqual([{ note: "a", id: "ABC" }]);
  });
  it("undo brings the link back as added", () => {
    expect(blockRefDiff("x", "x [[#^abc|here]]").added).toEqual([{ note: "", id: "abc" }]);
  });
});

describe("mentionsMark", () => {
  it("finds the mark in any link form, case aside", () => {
    expect(mentionsMark("[[A#^AbC]]", "abc")).toBe(true);
    expect(mentionsMark("![[A#^abc]]", "abc")).toBe(true);
    expect(mentionsMark("[x](A.md#^abc)", "abc")).toBe(true);
  });
  it("a longer id or the mark itself is not a mention", () => {
    expect(mentionsMark("[[A#^abcd]]", "abc")).toBe(false);
    expect(mentionsMark("Para ^abc", "abc")).toBe(false);
  });
});

describe("markRemoval / markRestore", () => {
  const doc = "# A\n\nTarget paragraph ^abc123\n\nOther";

  it("deletes the mark and its space, nothing else", () => {
    const r = markRemoval(doc, "abc123")!;
    expect(apply(doc, r.change)).toBe("# A\n\nTarget paragraph\n\nOther");
    expect(r.removed).toEqual({ id: "abc123", line: 2, text: "Target paragraph" });
  });

  it("no mark — no edit", () => {
    expect(markRemoval(doc, "zzz")).toBeNull();
  });

  it("puts it back where it was", () => {
    const r = markRemoval(doc, "abc123")!;
    const without = apply(doc, r.change);
    expect(apply(without, markRestore(without, r.removed)!)).toBe(doc);
  });

  it("of two lines that read the same, the one nearest its old place", () => {
    const two = "Same\n\nSame ^abc\n\nSame";
    const r = markRemoval(two, "abc")!;
    const without = apply(two, r.change);
    expect(apply(without, markRestore(without, r.removed)!)).toBe(two);
  });

  it("nothing when the mark is back already or its line was rewritten", () => {
    const r = markRemoval(doc, "abc123")!;
    expect(markRestore(doc, r.removed)).toBeNull();
    expect(markRestore("# A\n\nTarget paragraph, edited\n", r.removed)).toBeNull();
  });

  it("a callout's head keeps its comment, a CRLF file its \\r", () => {
    const callout = "<!-- callout #4c8dff --> Plan ^abc\r\nText\r\n<!-- /callout -->";
    const r = markRemoval(callout, "abc")!;
    const without = apply(callout, r.change);
    expect(without).toBe("<!-- callout #4c8dff --> Plan\r\nText\r\n<!-- /callout -->");
    expect(apply(without, markRestore(without, r.removed)!)).toBe(callout);
  });
});
