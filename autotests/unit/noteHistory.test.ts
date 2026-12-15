import { describe, it, expect } from "vitest";
import { basicSetup } from "codemirror";
import { historyField, undo, undoDepth } from "@codemirror/commands";
import { EditorState, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";
import { setupWithoutHistory, setupFor, altGrClash, NoteHistories } from "../../alt-text-editor/src/noteHistory";

describe("setupWithoutHistory", () => {
  it("is basicSetup with exactly its history() taken out", () => {
    const all = basicSetup as unknown as Extension[];
    expect(setupWithoutHistory.length).toBe(all.length - 1);
    const hasField = (e: Extension): boolean => e === historyField || (Array.isArray(e) && e.some(hasField));
    expect(setupWithoutHistory.some(hasField)).toBe(false);
  });

  // The keys a state built from the setup answers to, by the name Windows looks them up by.
  const winKeys = (setup: Extension[]) =>
    EditorState.create({ extensions: setup }).facet(keymap).flat().map((b) => b.win || b.key).filter(Boolean);

  it("on Windows, nothing AltGr types runs a command: German AltGr+8 \"[\" folded the note", () => {
    const win = winKeys(setupFor(true));
    for (const k of ["Ctrl-Alt-[", "Ctrl-Alt-]", "Mod-Alt-\\"]) expect(win).not.toContain(k);
    expect(win.some(altGrClash)).toBe(false);
    // Folding a heading, indenting, the rest of the keys stay.
    for (const k of ["Ctrl-Shift-[", "Ctrl-Shift-]", "Mod-[", "Mod-]", "Mod-f", "Alt-ArrowUp"]) expect(win).toContain(k);
    expect(win.length).toBe(winKeys(setupFor(false)).length - 3);
    // A Mac keeps CodeMirror's: ⌃⌥[ types nothing there.
    expect(winKeys(setupFor(false))).toContain("Ctrl-Alt-[");
    expect(setupFor(true).length).toBe(setupWithoutHistory.length);
  });

  it("altGrClash: Ctrl+Alt (or Mod+Alt) on a symbol, nothing else", () => {
    for (const k of ["Ctrl-Alt-[", "Alt-Ctrl-]", "Mod-Alt-\\", "c-a-{", "Shift-Ctrl-Alt-|", "Ctrl-Alt--"]) expect(altGrClash(k)).toBe(true);
    for (const k of ["Ctrl-Shift-[", "Mod-[", "Alt-[", "Mod-Alt-g", "Mod-Alt-ArrowUp", "Ctrl-Alt-1", "Meta-Ctrl-Alt-[", "Ctrl-Alt-Space", "-"]) expect(altGrClash(k)).toBe(false);
  });
});

// One pane, notes swapped in it the way EditorPane loads them.
function pane() {
  const notes = new NoteHistories();
  let state = EditorState.create({ doc: "", extensions: [notes.extension()] });
  let shown: string | null = null;
  const apply = (spec: TransactionSpec) => { state = state.update(spec).state; };
  return {
    open(path: string, text: string) {
      if (shown) notes.save(shown, state);
      apply({
        changes: { from: 0, to: state.doc.length, insert: text },
        annotations: Transaction.addToHistory.of(false),
        effects: notes.compartment.reconfigure([]),
      });
      apply({ effects: notes.compartment.reconfigure(notes.forNote(path, state.doc.toString())) });
      shown = path;
    },
    edit: (spec: TransactionSpec) => apply({ ...spec, annotations: Transaction.userEvent.of("delete") }),
    undo() {
      const view = { state, dispatch: (tr: Transaction) => { state = tr.state; } } as unknown as EditorView;
      return undo(view);
    },
    /** The last tab closed: the note's history kept, the text emptied, an empty history. */
    close() {
      if (shown) notes.save(shown, state);
      apply({
        changes: { from: 0, to: state.doc.length, insert: "" },
        annotations: Transaction.addToHistory.of(false),
        effects: notes.compartment.reconfigure([]),
      });
      apply({ effects: notes.compartment.reconfigure(notes.empty()) });
      shown = null;
    },
    get doc() { return state.doc.toString(); },
    get depth() { return undoDepth(state); },
  };
}

describe("each note keeps its own ⌘Z history", () => {
  it("⌘Z in another note doesn't put back what was deleted in this one", () => {
    const p = pane();
    p.open("A.md", "keep this SECRET");
    p.edit({ changes: { from: 10, to: 16 } }); // delete SECRET
    p.open("B.md", "Ideas\ntext");
    expect(p.depth).toBe(0);
    p.undo();
    expect(p.doc).toBe("Ideas\ntext");
  });

  it("coming back, ⌘Z undoes the note's own edits", () => {
    const p = pane();
    p.open("A.md", "keep this SECRET");
    p.edit({ changes: { from: 10, to: 16 } });
    p.open("B.md", "other");
    p.open("A.md", "keep this ");
    expect(p.depth).toBe(1);
    p.undo();
    expect(p.doc).toBe("keep this SECRET");
  });

  it("a note changed meanwhile (a sync, another app) starts a fresh history", () => {
    const p = pane();
    p.open("A.md", "keep this SECRET");
    p.edit({ changes: { from: 10, to: 16 } });
    p.open("B.md", "other");
    p.open("A.md", "changed elsewhere");
    expect(p.depth).toBe(0);
  });

  it("the last tab closed: ⌘Z in the emptied editor puts nothing back, the note keeps its own", () => {
    // ⌘Z restored the closed note's text into the hidden editor — never saved.
    const p = pane();
    p.open("Ideas.md", "Go hiking");
    p.edit({ changes: { from: 2, to: 9 } });
    p.close();
    expect(p.depth).toBe(0);
    p.undo();
    expect(p.doc).toBe("");
    p.open("Ideas.md", "Go");
    expect(p.depth).toBe(1);
    p.undo();
    expect(p.doc).toBe("Go hiking");
  });

  it("the history follows a renamed note", () => {
    const notes = new NoteHistories();
    let state = EditorState.create({ doc: "abc", extensions: [notes.extension()] });
    state = state.update({ changes: { from: 0, to: 1 }, annotations: Transaction.userEvent.of("delete") }).state;
    notes.save("/v/A.md", state);
    notes.retarget((p) => (p === "/v/A.md" ? "/v/B.md" : p));
    const back = EditorState.create({ doc: "bc", extensions: [notes.compartment.of(notes.forNote("/v/B.md", "bc"))] });
    expect(undoDepth(back)).toBe(1);
  });
});

describe("a tab dragged to another pane takes its ⌘Z history along", () => {
  it("the other pane's NoteHistories, given what this one kept, undoes the edits made before the move", () => {
    const source = new NoteHistories();
    let state = EditorState.create({ doc: "keep this SECRET", extensions: [source.extension()] });
    state = state.update({ changes: { from: 10, to: 16 }, annotations: Transaction.userEvent.of("delete") }).state;
    source.save("/v/A.md", state);
    const kept = source.get("/v/A.md");
    expect(kept).not.toBeNull();

    const target = new NoteHistories();
    // Without it the note opens there with nothing to undo — the bug.
    const before = EditorState.create({ doc: "keep this ", extensions: [target.compartment.of(target.forNote("/v/A.md", "keep this "))] });
    expect(undoDepth(before)).toBe(0);

    target.put("/v/A.md", kept!);
    let moved = EditorState.create({ doc: "keep this ", extensions: [target.compartment.of(target.forNote("/v/A.md", "keep this "))] });
    expect(undoDepth(moved)).toBe(1);
    const view = { get state() { return moved; }, dispatch: (tr: Transaction) => { moved = tr.state; } } as unknown as EditorView;
    undo(view);
    expect(moved.doc.toString()).toBe("keep this SECRET");
  });

  it("put keeps the cap: the oldest kept history goes first", () => {
    const notes = new NoteHistories(2);
    const kept = { value: null, doc: "" };
    notes.put("a", kept);
    notes.put("b", kept);
    notes.put("c", kept);
    expect(notes.get("a")).toBeNull();
    expect(notes.get("c")).toBe(kept);
  });
});
