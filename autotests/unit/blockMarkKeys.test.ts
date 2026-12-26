import { describe, it, expect } from "vitest";
import { EditorSelection, EditorState, Transaction, type TransactionSpec } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { deleteCharBackward, deleteCharForward, deleteGroupBackward, insertNewlineAndIndent } from "@codemirror/commands";
import { insertBracket } from "@codemirror/autocomplete";
import type { EditorView } from "@codemirror/view";
import { deleteOverAnchor, headsAroundMarks, keptMarks, livePreviewExtensions } from "../../alt-text-editor/src/livePreview";
import { toggleInlineMark } from "../../alt-text-editor/src/editorUtils";
import { findBlock } from "../../alt-text-editor/src/blockLinks";

// The caret and the edits at the end of a line carrying a block's hidden " ^id" mark.

function stateOf(doc: string, anchor: number, head = anchor): EditorState {
  const made = EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(made, made.doc.length, 5000);
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  return made.update({}).state;
}

/** Run a stock delete command the way the key does: the heads moved first. */
function deleteBack(doc: string, caret: number, cmd: typeof deleteCharBackward): { doc: string; caret: number } {
  return deleteBackFrom(doc, caret, caret, cmd);
}
function deleteBackFrom(doc: string, anchor: number, head: number, cmd = deleteCharBackward): { doc: string; caret: number } {
  let state = stateOf(doc, anchor, head);
  const moved = headsAroundMarks(state, state.selection, "delete");
  if (moved) state = state.update({ selection: moved }).state;
  let tr: Transaction | null = null;
  cmd({ state, dispatch: (t: Transaction) => { tr = t; } });
  const next = tr ? (tr as Transaction).state : state;
  return { doc: next.doc.toString(), caret: next.selection.main.head };
}

const LINE = "Some paragraph text ^abc12";
const DOC = `${LINE}\n\n[[#^abc12|see]]\n`;
const A_FROM = LINE.indexOf(" ^"), A_TO = LINE.length;

describe("a caret the user puts after a mark stands in front of it", () => {
  it("End / a click past the end → in front of the mark", () => {
    const s = stateOf(DOC, 0);
    expect(headsAroundMarks(s, EditorSelection.single(A_TO), "put")?.main.head).toBe(A_FROM);
  });
  it("keeps the goal column, so ↓↓ through a short line keeps going straight", () => {
    const s = stateOf(DOC, 0);
    const sel = headsAroundMarks(s, EditorSelection.create([EditorSelection.cursor(A_TO, 0, undefined, 300)]), "put");
    expect(sel?.main.goalColumn).toBe(300);
  });
  it("leaves every other caret alone", () => {
    const s = stateOf(DOC, 0);
    expect(headsAroundMarks(s, EditorSelection.single(A_FROM), "put")).toBeNull();
    expect(headsAroundMarks(s, EditorSelection.single(5), "put")).toBeNull();
    expect(headsAroundMarks(s, EditorSelection.single(DOC.length), "put")).toBeNull();
    // A selection is the user's (⌘A over a note ending in a mark must still take it all).
    expect(headsAroundMarks(s, EditorSelection.single(0, A_TO), "put")).toBeNull();
  });
  it("not in code; on a line that holds only its mark, to the line's start", () => {
    const code = "```\nx ^abc12\n```\n";
    expect(headsAroundMarks(stateOf(code, 0), EditorSelection.single(11), "put")).toBeNull();
    const bare = "Para\n ^abc12\n";
    expect(headsAroundMarks(stateOf(bare, 0), EditorSelection.single(12), "put")?.main.head).toBe(5);
  });
});

describe("keys that delete backwards after a mark act on the text", () => {
  it("⌥⌫ / Ctrl+⌫ deletes the last word, not the mark", () => {
    expect(deleteBack(DOC, A_TO, deleteGroupBackward)).toEqual({ doc: `Some paragraph  ^abc12\n\n[[#^abc12|see]]\n`, caret: 15 });
  });
  it("Backspace and ⇧⌫ delete one letter", () => {
    expect(deleteBack(DOC, A_TO, deleteCharBackward).doc.split("\n")[0]).toBe("Some paragraph tex ^abc12");
  });
  it("a whole flag, VS16 heart or ZWJ family goes, as on a line without a mark", () => {
    for (const emoji of ["🇷🇺", "❤️", "👨‍👩‍👧", "😀"]) {
      const line = `Flag ${emoji} ^abc12`;
      expect(deleteBack(line, line.length, deleteCharBackward).doc).toBe("Flag  ^abc12");
    }
  });
  it("a line holding only its mark: Backspace goes from the line's start (the line goes — strandedMarks)", () => {
    const doc = "Para\n ^abc12";
    const s = stateOf(doc, doc.length);
    expect(headsAroundMarks(s, s.selection, "delete")?.main.head).toBe(5);
    expect(headsAroundMarks(s, s.selection, "back")?.main.head).toBe(5);
  });
  it("⇧← extends from in front of the mark", () => {
    const s = stateOf(DOC, 3, A_TO);
    const sel = headsAroundMarks(s, s.selection, "back", true)!.main;
    expect([sel.anchor, sel.head]).toEqual([3, A_FROM]);
    const caret = headsAroundMarks(stateOf(DOC, A_TO), EditorSelection.single(A_TO), "back", true)!.main;
    expect([caret.anchor, caret.head]).toEqual([A_FROM, A_FROM]);
  });
  it("a selection from the line's start is left for Backspace and an IME to replace whole (⌘A ⌫ takes the mark)", () => {
    const s = stateOf(LINE, 0, A_TO);
    expect(headsAroundMarks(s, s.selection, "delete", false)).toBeNull();
    expect(headsAroundMarks(s, s.selection, "type")).toBeNull();
    expect(headsAroundMarks(s, s.selection, "back", false)).toBeNull(); // ← collapses it anyway
  });
  it("one from inside the line (⇧End, a drag past the end) ends in front of the mark first", () => {
    // An IME's composition replaces only the text, which no filter could see to.
    for (const [anchor, head] of [[10, A_TO], [A_TO, 10]]) {
      const r = headsAroundMarks(stateOf(DOC, anchor, head), EditorSelection.single(anchor, head), "type")!.main;
      expect([r.anchor, r.head]).toEqual(anchor < head ? [10, A_FROM] : [A_FROM, 10]);
    }
    // ⇧End at the line's end took just the invisible mark: ⌫ then deletes a letter, as
    // it does on a line without one.
    expect(deleteBackFrom(DOC, A_FROM, A_TO).doc.split("\n")[0]).toBe("Some paragraph tex ^abc12");
    expect(deleteBackFrom(DOC, 10, A_TO).doc.split("\n")[0]).toBe("Some parag ^abc12");
  });
  it("an IME's first key steps in front, on a line holding only its mark too", () => {
    const doc = "Para\n ^abc12";
    const s = stateOf(doc, doc.length);
    expect(headsAroundMarks(s, s.selection, "type")?.main.head).toBe(5);
    expect(headsAroundMarks(stateOf(DOC, A_TO), EditorSelection.single(A_TO), "type")?.main.head).toBe(A_FROM);
  });
});

describe("→ in front of a mark hops over it", () => {
  it("to behind the mark, so the stock step reaches the next line", () => {
    const s = stateOf(DOC, A_FROM);
    expect(headsAroundMarks(s, s.selection, "forward")?.main.head).toBe(A_TO);
  });
  it("⇧→ keeps the selection's start in front of the mark", () => {
    const s = stateOf(DOC, A_FROM);
    const r = headsAroundMarks(s, s.selection, "forward", true)!.main;
    expect([r.anchor, r.head]).toEqual([A_FROM, A_TO]);
    const ext = headsAroundMarks(stateOf(DOC, 3, A_FROM), stateOf(DOC, 3, A_FROM).selection, "forward", true)!.main;
    expect([ext.anchor, ext.head]).toEqual([3, A_TO]);
  });
  it("not on the last line (there is nowhere to go)", () => {
    const s = stateOf(LINE, A_FROM);
    expect(headsAroundMarks(s, s.selection, "forward")).toBeNull();
  });
});

describe("typing over a selection that ends at a mark keeps the mark", () => {
  const edit = (doc: string, from: number, to: number, insert: string, userEvent: string) => {
    const s = stateOf(doc, from, to);
    const tr = s.update({ changes: { from, to, insert }, userEvent });
    const keep = keptMarks(tr);
    return keep.length ? tr.state.update({ changes: keep }).state.doc.toString() : tr.state.doc.toString();
  };
  it("⇧End + typing, ⇧End + ⌫", () => {
    expect(edit(DOC, 10, A_TO, "Z", "input.type").split("\n")[0]).toBe("Some paragZ ^abc12");
    expect(edit(DOC, 10, A_TO, "", "delete.selection").split("\n")[0]).toBe("Some parag ^abc12");
    expect(edit(DOC, A_FROM, A_TO, "X", "input.type").split("\n")[0]).toBe("Some paragraph textX ^abc12");
  });
  it("a cut takes the mark along, to the clipboard", () => {
    expect(edit(DOC, 10, A_TO, "", "delete.cut").split("\n")[0]).toBe("Some parag");
  });
  it("a change over all of the line's text takes the mark with it, as does Find's replace of the mark by nothing", () => {
    expect(edit(DOC, 0, A_TO, "New", "input.type").split("\n")[0]).toBe("New");
    expect(edit(DOC, A_FROM, A_TO, "", "input.replace").split("\n")[0]).toBe("Some paragraph text");
    // A key deleting the hidden mark alone (End, ⇧End, then a delete) shows nothing: kept.
    expect(edit(DOC, A_FROM, A_TO, "", "delete.forward").split("\n")[0]).toBe(LINE);
    expect(edit(DOC, A_FROM, A_TO, "", "delete.selection").split("\n")[0]).toBe(LINE);
  });
  it("leaves the app's own edits, other lines and compositions alone", () => {
    expect(edit(DOC, 10, A_TO, "", "").split("\n")[0]).toBe("Some parag");
    expect(edit(DOC, 10, A_TO, "に", "input.type.compose").split("\n")[0]).toBe("Some paragに");
    expect(edit("Plain line here\n", 6, 15, "Z", "input.type")).toBe("Plain Z\n");
  });
});

// Through the editor's own filters, as a key or a command dispatches it.
describe("block marks through the real filters (livePreviewExtensions)", () => {
  const live = (doc: string, anchor: number, head = anchor) => {
    const made = EditorState.create({ doc, selection: { anchor, head }, extensions: [markdown({ base: markdownLanguage }), livePreviewExtensions] });
    ensureSyntaxTree(made, made.doc.length, 5000);
    return made.update({}).state;
  };
  /** A command run against the state alone (no view: no atomic ranges, which none of these reach). */
  const run = (state: EditorState, cmd: (target: EditorView) => boolean) => {
    let out = state;
    const dispatch = (tr: Transaction | TransactionSpec) => { out = tr instanceof Transaction ? tr.state : state.update(tr).state; };
    cmd({ state, dispatch } as unknown as EditorView);
    return out;
  };
  const text = (s: EditorState) => s.doc.toString();
  const M = "foo bar ^abc12";
  const MF = M.indexOf(" ^");

  it("⇧End, ⌘X, ⌘V back: the line as it was, the mark once", () => {
    let s = live(M, 4, M.length);
    const clip = s.sliceDoc(4, M.length);
    s = s.update({ changes: { from: 4, to: M.length }, selection: { anchor: 4 }, userEvent: "delete.cut" }).state;
    s = s.update({ changes: { from: 4, insert: clip }, selection: { anchor: 4 + clip.length }, userEvent: "input.paste" }).state;
    expect(text(s)).toBe(M);
  });

  it("an edit bringing the mark along gets no second one; ⌘B over ⇧End wraps the text, the mark stays at the end", () => {
    const pasted = live(M, 4, M.length).update({ changes: { from: 4, to: M.length, insert: "baz ^abc12" }, userEvent: "input.paste" }).state;
    expect(text(pasted)).toBe("foo baz ^abc12");
    const s = live(M, 4, M.length);
    const r = toggleInlineMark(text(s), 4, M.length, "**");
    const bold = s.update({ changes: r.changes, selection: { anchor: r.anchor, head: r.head }, userEvent: "input" }).state;
    expect(text(bold)).toBe("foo **bar** ^abc12");
    expect(bold.sliceDoc(bold.selection.main.from, bold.selection.main.to)).toBe("bar");
  });

  it("⇧End + Enter: the mark stays on its block's line, the caret on the new one", () => {
    const s = run(live(`${M}\nnext`, 4, M.length), insertNewlineAndIndent);
    expect(text(s).split("\n")).toEqual(["foo  ^abc12", "", "next"]);
    expect(s.doc.lineAt(s.selection.main.head).number).toBe(2);
    // A pasted block over the line's tail: the mark ends the line it started on.
    const p = live(M, 4, M.length).update({ changes: { from: 4, to: M.length, insert: "X\nY" }, userEvent: "input.paste" }).state;
    expect(text(p)).toBe("foo X ^abc12\nY");
  });

  /** ⌘⌫ from in front of the mark, after End put the caret there. */
  const emptied = (doc: string) => {
    const s = live(doc, 0).update({ selection: { anchor: doc.length }, userEvent: "select" }).state;
    const at = s.selection.main.head;
    expect(at).toBe(doc.lastIndexOf(" ^"));
    return s.update({ changes: { from: s.doc.lineAt(at).from, to: at }, userEvent: "delete.backward" }).state;
  };

  it("⌘⌫ then ⌫ under a blank line: the mark goes with its line, the links point at nothing, not at the paragraph above", () => {
    let s = emptied(`Para above\n\n${M}`);
    expect(text(s)).toBe("Para above\n\n ^abc12"); // typed on, the block lives again
    expect(findBlock(text(s), "abc12")?.text).toBe("");
    s = run(s, deleteCharBackward);
    // A bare " ^abc12" line under "Para above" would read as that paragraph's.
    expect(text(s)).toBe("Para above\n");
    expect(findBlock(text(s), "abc12")).toBeNull();
    expect(text(run(s, deleteCharBackward))).toBe("Para above");
    // Under a heading or a list item, the same: the line that looked empty takes its mark.
    expect(text(run(live("# Title\n ^abc12", 8), deleteCharBackward))).toBe("# Title");
    expect(text(run(live("- item\n ^abc12", 7), deleteCharBackward))).toBe("- item");
  });

  it("⌘⌫ then ⌫ on a paragraph's last line: the paragraph keeps its mark", () => {
    let s = emptied(`Para above\n${M}`);
    expect(findBlock(text(s), "abc12")?.text).toBe("Para above");
    s = run(s, deleteCharBackward);
    expect(text(s)).toBe("Para above ^abc12");
    expect(findBlock(text(s), "abc12")?.text).toBe("Para above");
    // Letter by letter, then ⌫ at the empty-looking line's start: the same.
    let l = live(`Para above\n${M}`, 11 + MF);
    for (let i = 0; i < MF; i++) l = run(l, deleteCharBackward);
    expect(text(l)).toBe("Para above\n ^abc12");
    expect(text(run(l, deleteCharBackward))).toBe("Para above ^abc12");
  });

  it("Delete at the end of the line above a bare mark, ⇧⌘K on the line above, a selection, a cut", () => {
    // A paragraph's lines: the block is still there, the mark ends its line.
    expect(text(run(live("Para\n ^abc12\nend", 4), deleteCharForward))).toBe("Para ^abc12\nend");
    // Below a blank line: Delete at the blank line's end takes the bare line, mark and all.
    expect(text(run(live("Para\n\n ^abc12", 5), deleteCharForward))).toBe("Para\n");
    // Whole lines deleted: the mark keeps its own line.
    expect(text(live("Para\n ^abc12", 0).update({ changes: { from: 0, to: 5 }, userEvent: "delete.line" }).state)).toBe(" ^abc12");
    // A selection over the marked line's text, joined to its paragraph's line above: the
    // paragraph, shorter, keeps its mark — as it does on one line.
    expect(text(live(`Para above\n${M}`, 4, 11 + MF).update({ changes: { from: 4, to: 11 + MF }, userEvent: "delete.selection" }).state)).toBe("Para ^abc12");
    // One reaching up into another block: the marked block's text is gone, and its mark too.
    expect(text(live(`Para\n\n${M}`, 4, 6 + MF).update({ changes: { from: 4, to: 6 + MF }, userEvent: "delete.selection" }).state)).toBe("Para");
    // A cut leaves it for the paste back.
    expect(text(live(`Para\n\n${M}`, 4, 6 + MF).update({ changes: { from: 4, to: 6 + MF }, userEvent: "delete.cut" }).state)).toBe("Para ^abc12");
  });

  it("Delete (and ⌃K) in front of a mark joins the next line; on a line holding only its mark it takes that line", () => {
    const joined = run(live(`${M}\nnext`, MF), deleteOverAnchor);
    expect(text(joined)).toBe("foo barnext ^abc12");
    const bare = run(live("Para\n\n ^abc12\n- item", 6), deleteOverAnchor);
    expect(text(bare)).toBe("Para\n\n- item");
    expect(bare.selection.main.head).toBe(6);
    // The paragraph goes on below: the mark ends the joined line, still the paragraph's.
    const mid = run(live("Para\n ^abc12\nnext", 5), deleteOverAnchor);
    expect(text(mid)).toBe("Para\nnext ^abc12");
    expect(mid.selection.main.head).toBe(5);
    // It ends here: the mark ends the paragraph's line above; the caret stands where the next line now starts.
    const last = run(live("Para\n ^abc12\n\nOther", 5), deleteOverAnchor);
    expect(text(last)).toBe("Para ^abc12\n\nOther");
    expect(last.selection.main.head).toBe(12);
  });

  it("the hidden mark alone selected (End, ⇧End) is a caret at the line's end for Delete, and is kept by any other delete", () => {
    const doc = `Para\n${M}\nnext`, from = 5 + MF, to = 5 + M.length;
    expect(text(run(live(doc, from, to), deleteOverAnchor))).toBe("Para\nfoo barnext ^abc12");
    // At the note's end there is nothing to join: nothing changes.
    expect(text(run(live(`Para\n${M}`, from, to), deleteOverAnchor))).toBe(`Para\n${M}`);
    expect(text(run(live(`Para\n${M}`, from, to), deleteCharForward))).toBe(`Para\n${M}`);
    expect(text(live(doc, from, to).update({ changes: { from, to }, userEvent: "delete.selection" }).state)).toBe(doc);
  });

  it("⌫ at the start of the line below joins it in front of the mark (the mirror of Delete)", () => {
    const doc = `${M}\nnext`;
    for (const cmd of [deleteCharBackward, deleteGroupBackward]) {
      const s = run(live(doc, doc.indexOf("next")), cmd);
      expect(text(s)).toBe("foo barnext ^abc12");
      expect(s.selection.main.head).toBe(MF);
    }
    // A bare mark whose paragraph goes on below: the mark ends the joined line.
    const para = "Para\n\n ^abc12\nnew words here";
    expect(text(run(live(para, para.indexOf("new")), deleteCharBackward))).toBe("Para\n\nnew words here ^abc12");
    // A bare mark over another block: the line that looked empty goes, and its mark with it.
    const item = "Para\n\n ^abc12\n- item";
    expect(text(run(live(item, item.indexOf("- item")), deleteCharBackward))).toBe("Para\n\n- item");
    // A blank line below joined: the mark still ends its line.
    expect(text(run(live(`${M}\n\nnext`, M.length + 1), deleteCharBackward))).toBe(`${M}\nnext`);
  });

  it("closeBrackets and quotes wrapping ⇧End's selection: the mark stays behind the closing one", () => {
    for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"], ["\"", "\""], ["'", "'"]]) {
      const s = live(M, 4, M.length);
      const tr = insertBracket(s, open);
      expect(tr).not.toBeNull();
      const out = s.update(tr!).state;
      expect(text(out)).toBe(`foo ${open}bar${close} ^abc12`);
      expect(out.sliceDoc(out.selection.main.from, out.selection.main.to)).toBe("bar");
    }
    // EditorPane's own wrap (backticks, typographic quotes): two insertions, "input".
    const s = live(M, 4, M.length);
    const wrapped = s.update({ changes: [{ from: 4, insert: "`" }, { from: M.length, insert: "`" }], selection: { anchor: 5, head: M.length + 1 }, userEvent: "input" }).state;
    expect(text(wrapped)).toBe("foo `bar` ^abc12");
    // A paste at a caret the app left behind the mark (an undo, a note reopened there).
    expect(text(live(M, M.length).update({ changes: { from: M.length, insert: "baz" }, userEvent: "input.paste" }).state)).toBe("foo barbaz ^abc12");
  });

  it("← from a task's text onto the task above stops in front of its mark", () => {
    const doc = "- [ ] task one ^abc12\n- [ ] task two";
    const s = live(doc, doc.indexOf("task two")).update({ selection: { anchor: doc.indexOf("task two") - 1 }, userEvent: "select" }).state;
    expect(s.selection.main.head).toBe(doc.indexOf(" ^"));
    const h = s.selection.main.head;
    expect(text(s.update({ changes: { from: h, insert: "!" }, userEvent: "input.paste" }).state).split("\n")[0]).toBe("- [ ] task one! ^abc12");
  });
});
