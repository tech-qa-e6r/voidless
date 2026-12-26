import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { codeFolding, foldEffect, foldable, foldedRanges, syntaxTreeAvailable } from "@codemirror/language";
import { markdown } from "@codemirror/lang-markdown";
import { caretOutOfNewFolds, parsedToEnd, mapMarkerWindow, markerWindowStale } from "../../alt-text-editor/src/foldGuards";

const folds = (state: EditorState) => {
  const out: [number, number][] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => { out.push([from, to]); });
  return out;
};

describe("caretOutOfNewFolds", () => {
  const doc = "## Section 2\nLine 2.1\n## Section 3\nLine 3.1\nLine 3.4\n## Section 4\nend";
  const make = (caret: number) =>
    EditorState.create({ doc, selection: { anchor: caret }, extensions: [codeFolding(), caretOutOfNewFolds] });
  const section3 = (state: EditorState) => ({ from: state.doc.line(3).to, to: state.doc.line(5).to });

  it("a fold closed over the caret takes it to the end of the head line, and stays folded", () => {
    const state = make(doc.indexOf("Line 3.4") + 4);
    const range = section3(state);
    const next = state.update({ effects: foldEffect.of(range) }).state;
    expect(next.selection.main.head).toBe(range.from);
    expect(folds(next)).toEqual([[range.from, range.to]]);
    // Typing now goes into the note, after the heading — not into the fold.
    const typed = next.update({ changes: { from: range.from, insert: "abc" }, selection: { anchor: range.from + 3 } }).state;
    expect(typed.doc.line(3).text).toBe("## Section 3abc");
  });

  it("leaves the caret alone when the fold isn't over it", () => {
    const at = doc.indexOf("Line 2.1");
    const state = make(at);
    const next = state.update({ effects: foldEffect.of(section3(state)) }).state;
    expect(next.selection.main.head).toBe(at);
    expect(folds(next).length).toBe(1);
  });

  it("of folds one inside another, the caret goes to the outermost's start", () => {
    const state = make(doc.indexOf("Line 3.4") + 2);
    const outer = { from: state.doc.line(1).to, to: state.doc.line(5).to };
    const next = state.update({ effects: [foldEffect.of(section3(state)), foldEffect.of(outer)] }).state;
    expect(next.selection.main.head).toBe(outer.from);
    expect(folds(next).length).toBe(2);
  });
});

describe("parsedToEnd", () => {
  it("makes a heading deep in a long note foldable, which the background parse hadn't reached", () => {
    const body = Array.from({ length: 4000 }, (_, i) => `Entry line ${i} with some words in it to make the note long.`).join("\n");
    const doc = `# Journal\n${body}\n## Entry 2400\nthe text under it\nmore\n## Next\nend`;
    const state = EditorState.create({ doc, extensions: [markdown(), codeFolding()] });
    const deep = state.doc.line(state.doc.lines - 4);
    expect(deep.text).toBe("## Entry 2400");
    expect(syntaxTreeAvailable(state, deep.to)).toBe(false); // not parsed that far yet
    expect(foldable(state, deep.from, deep.to)).toBeNull();
    const parsed = parsedToEnd(state, 5000);
    expect(parsed.doc).toBe(state.doc);
    expect(foldable(parsed, deep.from, deep.to)).toEqual({ from: deep.to, to: state.doc.line(state.doc.lines - 2).to });
  });

  it("gives the state back as it is when the tree already covers the note", () => {
    const state = EditorState.create({ doc: "# A\ntext", extensions: [markdown()] });
    expect(parsedToEnd(state)).toBe(state);
  });
});

describe("mapMarkerWindow / markerWindowStale (the line-number fold markers' window)", () => {
  const MAX = 40_000;
  const doc = "x".repeat(100_000);
  const state = EditorState.create({ doc });

  it("an edit maps the window, however wide it is (a big fold on screen)", () => {
    const wide = { from: 0, to: 90_000 };
    const typed = state.update({ changes: { from: 50_000, insert: "a" } }).changes;
    expect(mapMarkerWindow(wide, typed, MAX)).toEqual({ from: 0, to: 90_001 });
    const cut = state.update({ changes: { from: 10, to: 20 } }).changes;
    expect(mapMarkerWindow({ from: 30_000, to: 60_000 }, cut, MAX)).toEqual({ from: 29_990, to: 59_990 });
  });

  it("the doc swapped whole (a note opened) is cut to the top", () => {
    const opened = state.update({ changes: { from: 0, to: doc.length, insert: "y".repeat(200_000) } }).changes;
    expect(mapMarkerWindow({ from: 0, to: 40_000 }, opened, MAX)).toEqual({ from: 0, to: MAX });
    const empty = EditorState.create({ doc: "" });
    const first = empty.update({ changes: { from: 0, insert: "y".repeat(100_000) } }).changes;
    expect(mapMarkerWindow({ from: 0, to: 0 }, first, MAX)).toEqual({ from: 0, to: MAX });
  });

  it("is stale once the viewport leaves it, or when it's far wider than the screen needs", () => {
    const margin = 10_000;
    // Built for a viewport spanning a fold (80 000 characters), typed into: not stale.
    expect(markerWindowStale({ from: 0, to: 90_001 }, { from: 0, to: 80_001 }, margin)).toBe(false);
    expect(markerWindowStale({ from: 0, to: 40_000 }, { from: 0, to: 2_000 }, margin)).toBe(false);
    expect(markerWindowStale({ from: 0, to: 40_000 }, { from: 39_000, to: 41_000 }, margin)).toBe(true);
    expect(markerWindowStale({ from: 20_000, to: 60_000 }, { from: 19_000, to: 21_000 }, margin)).toBe(true);
    // A long paste mapped into it: rebuilt whole on every keystroke after.
    expect(markerWindowStale({ from: 0, to: 500_000 }, { from: 400_000, to: 402_000 }, margin)).toBe(true);
  });
});
