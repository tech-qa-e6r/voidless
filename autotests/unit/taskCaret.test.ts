import { describe, it, expect } from "vitest";
import { EditorState, EditorSelection, type SelectionRange } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { taskCaretTarget, headingCaretTarget, livePreviewExtensions, notePointerPress } from "../../alt-text-editor/src/livePreview";

// A bulleted task draws its "- [ ] " as the box alone. A caret left of the text sent
// what was typed in front of the "-": "Z- [ ] task", no task any more.
describe("taskCaretTarget — the caret stays out of a task's hidden prefix", () => {
  // Line "- [ ] task" at doc offset 10; its text starts at 16.
  const at = (head: number, oldHead = 20, prevEnd: number | null = 9) => taskCaretTarget("- [ ] task", 10, head, oldHead, prevEnd);

  it("⌘←, Home, a click left of the box: to the start of the text", () => {
    expect(at(10)).toBe(16);
    expect(at(12)).toBe(16);
  });

  it("← from the start of the text: on to the end of the line above", () => {
    expect(at(15, 16)).toBe(9);
    expect(at(15, 16, null)).toBe(16); // first line: nowhere to go
  });

  it("⌘← or Home at the start of the text stays there", () => {
    expect(at(10, 16)).toBe(16);
  });

  it("an indented task: the indentation is out of bounds too", () => {
    expect(taskCaretTarget("\t\t- [x] a", 0, 0, 3, null)).toBe(8);
    expect(taskCaretTarget("\t\t- [x] a", 0, 2, 3, null)).toBe(8);
  });
  it("a tab after the box is the box's space: the caret lands after it", () => {
    // Home there put the caret against the box, and Backspace took the box.
    expect(taskCaretTarget("- [ ]\ttask", 0, 0, 8, null)).toBe(6);
  });

  it("an empty task: ← steps over the box to the line above", () => {
    expect(taskCaretTarget("- [ ]", 10, 10, 15, 9)).toBe(9);
    expect(taskCaretTarget("- [ ] ", 10, 15, 16, 9)).toBe(9);
  });

  it("leaves the text, numbered tasks (their number shows) and other lines alone", () => {
    expect(at(16)).toBeNull();
    expect(at(19)).toBeNull();
    expect(taskCaretTarget("1. [ ] task", 0, 0, 5, null)).toBeNull();
    expect(taskCaretTarget("- item", 0, 0, 3, null)).toBeNull();
  });

  // "1. [ ] task": the box is "[ ]" at 3–6, drawn as one widget. ← walked 6, 5, 4, 3 —
  // 5 and 4 inside it, the caret drawn at its edge: two presses that did nothing visible.
  it("a numbered task: the caret steps over its box, never into it", () => {
    expect(taskCaretTarget("1. [ ] task", 0, 5, 6, null)).toBe(3); // ← from after the box
    expect(taskCaretTarget("1. [ ] task", 0, 4, 3, null)).toBe(6); // → from before it
    expect(taskCaretTarget("  2.1. [x] a", 10, 18, 19, null)).toBe(17);
    expect(taskCaretTarget("1. [ ] task", 0, 3, 4, null)).toBeNull();
    expect(taskCaretTarget("1. [ ] task", 0, 6, 7, null)).toBeNull();
  });
});

describe("headingCaretTarget — a caret arriving on a heading lands after its hidden \"# \"", () => {
  it("from the line start or inside the marker: to the start of the text", () => {
    expect(headingCaretTarget(0, 7, 1, 0)).toBe(2); // "# Table"
    expect(headingCaretTarget(10, 20, 13, 11)).toBe(14); // "### x" at 10
  });

  it("on the text already: where it is", () => {
    expect(headingCaretTarget(0, 7, 1, 2)).toBeNull();
    expect(headingCaretTarget(0, 7, 1, 7)).toBeNull();
  });

  it("an empty heading: to its end", () => {
    expect(headingCaretTarget(0, 1, 1, 0)).toBe(1); // "#"
  });
});

// The filter itself, on a real state with the editor's extensions.
describe("the caret filter on a real state", () => {
  const stateOf = (doc: string, anchor: number) => {
    const base = EditorState.create({ doc, selection: { anchor }, extensions: [markdown({ base: markdownLanguage }), livePreviewExtensions] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    return base.update({}).state;
  };
  const after = (state: EditorState, range: SelectionRange, userEvent = "select") =>
    state.update({ selection: EditorSelection.create([range]), userEvent }).state.selection.main;

  // "Top\n- [ ] Buy milk\nend": the task's text starts at 10 and ends at 18.
  const TASK = "Top\n- [ ] Buy milk\nend";

  it("⇧⌘← / ⇧Home from the end of a task: the text selected, not its hidden \"- [ ] \"", () => {
    const sel = after(stateOf(TASK, 18), EditorSelection.range(18, 4));
    expect([sel.anchor, sel.head]).toEqual([18, 10]);
  });

  it("⇧← from the start of the text goes on over the box to the line above", () => {
    const state = stateOf(TASK, 18).update({ selection: { anchor: 18, head: 10 } }).state;
    const sel = after(state, EditorSelection.range(18, 9));
    expect([sel.anchor, sel.head]).toEqual([18, 3]);
  });

  it("whole lines taken in (⇧↓ from a line start, ⌘L) still end at the task line's start", () => {
    const sel = after(stateOf(TASK, 0), EditorSelection.range(0, 4));
    expect([sel.anchor, sel.head]).toEqual([0, 4]);
    // …but a head that lands inside the hidden prefix from another line goes to the text.
    const mid = after(stateOf(TASK, 0), EditorSelection.range(0, 7));
    expect([mid.anchor, mid.head]).toEqual([0, 10]);
  });

  it("a drag may still take the box in", () => {
    const sel = after(stateOf(TASK, 18), EditorSelection.range(18, 4), "select.pointer");
    expect([sel.anchor, sel.head]).toEqual([18, 4]);
  });

  // The find bar selects a match whole ("select.search"): widened to "[x] " (or, searched
  // back from the text, to "\n- "), it no longer read as the match, and Replace replaced none.
  it("a find-bar match on a task's \"[x]\" stays the match", () => {
    const DONE = "Top\n- [x] done";
    const fwd = after(stateOf(DONE, 0), EditorSelection.range(6, 9), "select.search");
    expect([fwd.anchor, fwd.head]).toEqual([6, 9]);
    const back = after(stateOf(DONE, 10), EditorSelection.range(6, 9), "select.search");
    expect([back.anchor, back.head]).toEqual([6, 9]);
    // The query typed on ("[" → "[x"): the match grows from the same anchor, still a search.
    const grown = after(stateOf(DONE, 0).update({ selection: { anchor: 6, head: 7 } }).state, EditorSelection.range(6, 8), "select.search");
    expect([grown.anchor, grown.head]).toEqual([6, 8]);
  });

  it("a selection put down whole (not grown from its anchor) stays where it was put", () => {
    const sel = after(stateOf(TASK, 0), EditorSelection.range(18, 6));
    expect([sel.anchor, sel.head]).toEqual([18, 6]);
  });

  // "# Table\n\nx": the blank line is at 8.
  const HEAD = "# Table\n\nx";

  it("↑ onto a heading: after its \"# \", whichever way the hit test fell", () => {
    expect(after(stateOf(HEAD, 8), EditorSelection.cursor(0, 1, undefined, 320)).head).toBe(2);
    expect(after(stateOf(HEAD, 8), EditorSelection.cursor(2, 1, undefined, 320)).head).toBe(2);
  });

  it("a click left of a heading's text from another line: after its \"# \"", () => {
    expect(after(stateOf(HEAD, 8), EditorSelection.cursor(0), "select.pointer").head).toBe(2);
  });

  // CodeMirror selects again on every move while the button is down, and the "# " shows
  // under the pointer by then: the re-read put the caret (or a selection) before the "#".
  it("a press from another line keeps the caret after the \"# \" through its moves", () => {
    const start = stateOf(HEAD, 8);
    notePointerPress(start);
    try {
      const first = start.update({ selection: { anchor: 0 }, userEvent: "select.pointer" }).state;
      expect(first.selection.main.head).toBe(2);
      for (const range of [EditorSelection.cursor(0), EditorSelection.cursor(1), EditorSelection.range(0, 1), EditorSelection.range(2, 0)]) {
        const sel = after(first, range, "select.pointer");
        expect([sel.anchor, sel.head]).toEqual([2, 2]);
      }
      // A drag on into the text is the user's own selection.
      const drag = after(first, EditorSelection.range(0, 5), "select.pointer");
      expect([drag.anchor, drag.head]).toEqual([0, 5]);
      // A new press begun on the heading's own line (its "# " shown) reaches col 0.
      notePointerPress(first);
      expect(after(first, EditorSelection.cursor(0), "select.pointer").head).toBe(0);
    } finally {
      notePointerPress(null);
    }
  });

  it("with no press known (a touch), a pointer select counts from the caret's line", () => {
    const first = after(stateOf(HEAD, 8), EditorSelection.cursor(0), "select.pointer");
    expect(first.head).toBe(2);
    const onLine = stateOf(HEAD, 2);
    expect(after(onLine, EditorSelection.cursor(0), "select.pointer").head).toBe(0);
  });

  it("⌘↑, Home and ← on the line itself still reach the line start", () => {
    expect(after(stateOf(HEAD, 8), EditorSelection.cursor(0)).head).toBe(0); // ⌘↑: no goal column
    expect(after(stateOf(HEAD, 2), EditorSelection.cursor(0, 1, undefined, 300)).head).toBe(0); // same line
  });

  it("leaves a \"# \" in code and a #tag alone", () => {
    expect(after(stateOf("```\n# x\n```\n\ny", 13), EditorSelection.cursor(4, 1, undefined, 300)).head).toBe(4);
    expect(after(stateOf("#tag here\n\ny", 11), EditorSelection.cursor(0, 1, undefined, 300)).head).toBe(0);
  });
});
