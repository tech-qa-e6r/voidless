import { describe, it, expect } from "vitest";
import { Text } from "@codemirror/state";
import { selectionMatchQuery, selectionMatchRanges } from "../../alt-text-editor/src/livePreview";

const doc = Text.of(["- [ ] 12", "- [ ] 12", "\t1. [x] Milk", "12 apples, 12 pears", "- item"]);
const at = (n: number, col: number) => doc.line(n).from + col;

describe("selectionMatchQuery", () => {
  it("finds the matches of a word by its text", () => {
    expect(selectionMatchQuery(doc, at(1, 6), at(1, 8))).toBe("12");
    expect(selectionMatchQuery(doc, at(3, 8), at(3, 12))).toBe("Milk");
    expect(selectionMatchQuery(doc, at(4, 0), at(4, 9))).toBe("12 apples");
  });

  it("outlines nothing for a selection that takes in a task's box or a list marker", () => {
    // A drag to the left over a task: every item of the checklist was outlined.
    expect(selectionMatchQuery(doc, at(1, 0), at(1, 8))).toBeNull();
    expect(selectionMatchQuery(doc, at(1, 4), at(1, 8))).toBeNull();
    expect(selectionMatchQuery(doc, at(3, 0), at(3, 12))).toBeNull();
    expect(selectionMatchQuery(doc, at(5, 0), at(5, 6))).toBeNull();
    // From the space after the box on, it is the text the eye sees.
    expect(selectionMatchQuery(doc, at(1, 5), at(1, 8))).toBe(" 12");
    expect(selectionMatchQuery(doc, at(5, 2), at(5, 6))).toBe("item");
  });

  it("outlines nothing for a selection over lines", () => {
    expect(selectionMatchQuery(doc, at(1, 6), at(2, 8))).toBeNull();
    // A triple click takes the line break too.
    expect(selectionMatchQuery(doc, at(4, 0), at(5, 0))).toBeNull();
  });

  it("outlines nothing for an empty, punctuation-only or long selection", () => {
    expect(selectionMatchQuery(doc, at(4, 2), at(4, 2))).toBeNull();
    expect(selectionMatchQuery(doc, at(4, 9), at(4, 11))).toBeNull();
    const long = Text.of(["x".repeat(300)]);
    expect(selectionMatchQuery(long, 0, 201)).toBeNull();
  });
});

describe("selectionMatchRanges", () => {
  const outlines = (d: Text, from: number, to: number) => {
    const query = selectionMatchQuery(d, from, to);
    return query === null ? [] : selectionMatchRanges(d, [{ from: 0, to: d.length }], query, { from, to }).map((m) => d.sliceString(m.from, m.to));
  };

  it("outlines the other matches in any case, not the selection itself", () => {
    const d = Text.of(["Plan the plan", "PLAN"]);
    expect(outlines(d, 9, 13)).toEqual(["Plan", "PLAN"]);
  });

  it("stays on the words after a Turkish İ (it lowers to two code units)", () => {
    const d = Text.of(["İstanbul İzmir plan", "plan"]);
    const second = d.line(2).from;
    const m = selectionMatchRanges(d, [{ from: 0, to: d.length }], "plan", { from: second, to: second + 4 });
    expect(m.map((r) => d.sliceString(r.from, r.to))).toEqual(["plan"]);
    expect(m[0].from).toBe(d.line(1).text.indexOf("plan"));
    // A selection holding the İ itself finds its twin.
    expect(outlines(Text.of(["İzmir and İzmir"]), 0, 5)).toEqual(["İzmir"]);
  });

  it("looks only inside the ranges it is given (what is on screen)", () => {
    const d = Text.of(["plan", "plan", "plan"]);
    const m = selectionMatchRanges(d, [{ from: d.line(3).from, to: d.length }], "plan", { from: 0, to: 4 });
    expect(m).toEqual([{ from: d.line(3).from, to: d.line(3).to }]);
  });
});
