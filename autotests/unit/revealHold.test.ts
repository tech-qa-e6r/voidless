import { describe, it, expect } from "vitest";
import { EditorSelection, EditorState, type TransactionSpec } from "@codemirror/state";
import { holdReveal, revealField, revealPos } from "../../alt-text-editor/src/revealHold";

// Live preview reveals marks around revealPos: the caret, but never a range, and nothing
// new while a left press is held — a selection is drawn over what's on screen.
const DOC = "plain **bold words** and more\n# Heading\n---\nend";
const B = DOC.indexOf("bold"); // inside the bold span

const make = (anchor: number, head = anchor) =>
  EditorState.create({ doc: DOC, selection: EditorSelection.single(anchor, head), extensions: [revealField] });
const run = (s: EditorState, ...specs: TransactionSpec[]) => specs.reduce((st, spec) => st.update(spec).state, s);
const held = (s: EditorState) => s.field(revealField).held;

describe("revealPos — the caret, not a selection", () => {
  it("is the caret", () => {
    expect(revealPos(make(B + 2))).toBe(B + 2);
    expect(revealPos(run(make(0), { selection: { anchor: 5 }, userEvent: "select" }))).toBe(5);
  });

  it("starts at nothing for a state made with a range", () => {
    expect(revealPos(make(0, 5))).toBe(-1);
  });

  it("a keyboard range keeps what the caret revealed", () => {
    let s = make(B + 2);
    s = run(s, { selection: { anchor: B + 2, head: B + 3 }, userEvent: "select" });
    expect(revealPos(s)).toBe(B + 2);
    s = run(s, { selection: { anchor: B + 2, head: DOC.length }, userEvent: "select" });
    expect(revealPos(s)).toBe(B + 2);
    // Back to a caret (⇧← to the anchor, or an arrow): the reveal follows it again.
    s = run(s, { selection: { anchor: 3 }, userEvent: "select" });
    expect(revealPos(s)).toBe(3);
  });

  it("a range made by code (⌘A, find) keeps it too", () => {
    const s = run(make(B + 2), { selection: { anchor: 0, head: DOC.length } });
    expect(revealPos(s)).toBe(B + 2);
  });

  it("follows an edit made elsewhere, and drops a spot that was deleted", () => {
    let s = run(make(B + 2), { selection: { anchor: B + 2, head: B + 4 }, userEvent: "select" });
    s = run(s, { changes: { from: 0, insert: "xx" } });
    expect(revealPos(s)).toBe(B + 4);
    s = run(s, { changes: { from: 0, to: s.doc.length, insert: "a new note" }, selection: { anchor: 0, head: 3 } });
    expect(revealPos(s)).toBe(-1);
  });

  it("works without the field: the caret, as before", () => {
    const s = EditorState.create({ doc: DOC, selection: { anchor: 4 } });
    expect(revealPos(s)).toBe(4);
    expect(revealPos(EditorState.create({ doc: DOC, selection: { anchor: 1, head: 4 } }))).toBe(-1);
  });
});

describe("revealPos — held for a left press", () => {
  const press = (s: EditorState) => run(s, { effects: holdReveal.of(true) });

  it("the press's own selecting moves nothing: caret, drag, back over the anchor, a caret elsewhere", () => {
    let s = press(make(5));
    expect(held(s)).toBe(true);
    expect(revealPos(s)).toBe(5);
    s = run(s,
      { selection: { anchor: B + 2 }, userEvent: "select.pointer" },
      { selection: { anchor: B + 2, head: B + 8 }, userEvent: "select.pointer" },
      { selection: { anchor: B + 2 }, userEvent: "select.pointer" },
      { selection: { anchor: B + 2, head: 1 }, userEvent: "select.pointer" },
      { selection: { anchor: DOC.length }, userEvent: "select.pointer" },
    );
    expect(revealPos(s)).toBe(5);
    expect(held(s)).toBe(true);
  });

  it("the release reveals at a caret, not at a range", () => {
    let s = run(press(make(5)), { selection: { anchor: B + 2 }, userEvent: "select.pointer" });
    expect(revealPos(run(s, { effects: holdReveal.of(false) }))).toBe(B + 2);
    s = run(s, { selection: { anchor: B + 2, head: B + 6 }, userEvent: "select.pointer" }, { effects: holdReveal.of(false) });
    expect(held(s)).toBe(false);
    expect(revealPos(s)).toBe(5);
  });

  it("typing during the hold ends it and reveals at once", () => {
    let s = run(press(make(5)), { selection: { anchor: B + 2 }, userEvent: "select.pointer" });
    s = run(s, { changes: { from: B + 2, insert: "X" }, selection: { anchor: B + 3 }, userEvent: "input.type" });
    expect(held(s)).toBe(false);
    expect(revealPos(s)).toBe(B + 3);
  });

  it("a key or a drop ends it too", () => {
    let s = run(press(make(5)), { selection: { anchor: B + 2 }, userEvent: "select" });
    expect(held(s)).toBe(false);
    expect(revealPos(s)).toBe(B + 2);
    s = run(press(make(5)), { changes: { from: 0, insert: "z" }, selection: { anchor: 1 }, userEvent: "move.drop" });
    expect(held(s)).toBe(false);
    expect(revealPos(s)).toBe(1);
  });

  it("a selection made by code during the press (the caret fix on task lines) keeps the hold", () => {
    const s = run(press(make(5)), { selection: { anchor: B + 2 } });
    expect(held(s)).toBe(true);
    expect(revealPos(s)).toBe(5);
  });

  it("maps the held spot through an edit", () => {
    const s = run(press(make(B + 2)), { changes: { from: 0, insert: "abc" } });
    expect(revealPos(s)).toBe(B + 5);
  });

  it("a note loaded during the press reveals nothing until the release, then its caret", () => {
    let s = run(press(make(B + 2)), { changes: { from: 0, to: DOC.length, insert: "# Other note\ntext" }, selection: { anchor: 15 } });
    expect(held(s)).toBe(true);
    expect(revealPos(s)).toBe(-1);
    s = run(s, { effects: holdReveal.of(false) });
    expect(revealPos(s)).toBe(15);
  });
});
