import { describe, it, expect } from "vitest";
import type { EditorView, ViewUpdate } from "@codemirror/view";
import { markDrawn, viewportMoved } from "../../alt-text-editor/src/viewportRedraw";

type R = { from: number; to: number }[];
const viewWith = (ranges: R) => ({ visibleRanges: ranges }) as unknown as EditorView;
const updateOf = (ranges: R, viewportChanged = false) => ({ viewportChanged, view: viewWith(ranges) }) as unknown as ViewUpdate;

describe("viewportMoved", () => {
  it("trusts the flag when CodeMirror reports the move", () => {
    const owner = {};
    markDrawn(owner, viewWith([{ from: 0, to: 100 }]));
    expect(viewportMoved(owner, updateOf([{ from: 0, to: 100 }], true))).toBe(true);
  });

  it("stays put when nothing moved", () => {
    const owner = {};
    markDrawn(owner, viewWith([{ from: 0, to: 100 }, { from: 200, to: 300 }]));
    expect(viewportMoved(owner, updateOf([{ from: 0, to: 100 }, { from: 200, to: 300 }]))).toBe(false);
  });

  it("sees a move CodeMirror didn't report — the measure loop gave up", () => {
    // The log from the bug: drawn for lines 118–132, the screen already at 158–174.
    const owner = {};
    markDrawn(owner, viewWith([{ from: 6200, to: 7000 }]));
    expect(viewportMoved(owner, updateOf([{ from: 8700, to: 9531 }]))).toBe(true);
  });

  it("a fold that splits the visible part counts as a move", () => {
    const owner = {};
    markDrawn(owner, viewWith([{ from: 0, to: 500 }]));
    expect(viewportMoved(owner, updateOf([{ from: 0, to: 100 }, { from: 400, to: 500 }]))).toBe(true);
  });

  it("draws when it never drew before", () => {
    expect(viewportMoved({}, updateOf([{ from: 0, to: 10 }]))).toBe(true);
  });
});
