import { describe, it, expect } from "vitest";
import {
  padForInsertion, insertPointAfter, planAiInsert, insertAiText, selectionEndNow,
  type InsertTarget,
} from "../../alt-text-editor/src/ai/aiApply";

/** Editor stand-in that fails the test if anything asks it to remove text. */
function target(doc: string): InsertTarget & { writes: { from: number; to: number; text: string }[] } {
  return {
    doc,
    writes: [],
    replaceRange(from, to, text) {
      if (to !== from) throw new Error(`deleting write: [${from}, ${to})`);
      this.writes.push({ from, to, text });
      return true;
    },
  };
}

describe("AI insert planning", () => {
  it("refuses a position outside the document", () => {
    expect(planAiInsert(10, 11, "x")).toEqual({ ok: false, reason: "position 11 is outside the document" });
    expect(planAiInsert(10, -1, "x").ok).toBe(false);
    expect(planAiInsert(10, 10, "x").ok).toBe(true);
  });

  it("refuses an empty answer", () => {
    expect(planAiInsert(10, 0, "   \n ").ok).toBe(false);
  });

  it("pads with the blank lines the spot is missing", () => {
    expect(padForInsertion("line", 4, "new")).toBe("\n\nnew\n");
    expect(padForInsertion("line\n", 5, "new")).toBe("\nnew\n");
    expect(padForInsertion("line\n\n", 6, "new")).toBe("new\n");
    expect(padForInsertion("", 0, "new")).toBe("new\n");
  });

  it("leans on the blank lines already there instead of adding more", () => {
    // "a" + "\n\nnew" + "\n\nb" — the paragraph break after the insert is the doc's own.
    expect(padForInsertion("a\n\nb", 1, "new")).toBe("\n\nnew");
    expect(padForInsertion("a\nb", 1, "new")).toBe("\n\nnew\n");
  });

  it("puts a suggestion at the end of the selection's line", () => {
    const doc = "first\nsecond\nthird";
    expect(insertPointAfter(doc, 8)).toBe(12);
    expect(insertPointAfter(doc, 15)).toBe(doc.length);
    expect(insertPointAfter(doc, 999)).toBe(doc.length);
  });
});

describe("selectionEndNow", () => {
  const doc = "# Title\n\nFirst para.\n\nSecond para.\n";
  const from = doc.indexOf("Second"), to = from + "Second para.".length;

  it("is the old end while the text is still there", () => {
    expect(selectionEndNow(doc, from, to, "Second para.")).toBe(to);
  });

  it("follows the text when lines were added above it", () => {
    const moved = "# Title\n\nNew line.\n\nFirst para.\n\nSecond para.\n";
    expect(selectionEndNow(moved, from, to, "Second para.")).toBe(moved.indexOf("Second") + "Second para.".length);
  });

  it("takes the copy nearest the old place when the text is there twice", () => {
    const twice = "Same.\n\nOther.\n\nSame.\n";
    const second = twice.lastIndexOf("Same.");
    // One character typed at the top: both copies moved by one, the second is nearest.
    expect(selectionEndNow(`X${twice}`, second, second + 5, "Same.")).toBe(second + 1 + 5);
  });

  it("is null when the text is gone (edited, or another note in the pane)", () => {
    expect(selectionEndNow("Another note entirely.\n", from, to, "Second para.")).toBeNull();
    expect(selectionEndNow(doc, 3, 5, "")).toBeNull();
  });
});

describe("writing AI text", () => {
  it("writes at a zero-width range and reports the padded text", () => {
    const t = target("line");
    const res = insertAiText(t, 4, "suggestion");
    expect(res.ok).toBe(true);
    expect(t.writes).toEqual([{ from: 4, to: 4, text: "\n\nsuggestion\n" }]);
  });

  it("writes nothing when the plan is invalid", () => {
    const t = target("line");
    expect(insertAiText(t, 99, "x").ok).toBe(false);
    expect(insertAiText(t, 0, "  ").ok).toBe(false);
    expect(t.writes).toEqual([]);
  });

  it("reports a document that moved on instead of forcing the write", () => {
    const t: InsertTarget = { doc: "line", replaceRange: () => false };
    const res = insertAiText(t, 4, "suggestion");
    expect(res).toEqual({ ok: false, reason: "the note changed while the answer was being written" });
  });
});
