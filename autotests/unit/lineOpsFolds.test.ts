import { describe, it, expect } from "vitest";
import { EditorState, type Extension, type TransactionSpec } from "@codemirror/state";
import { codeFolding, ensureSyntaxTree, foldEffect, foldedRanges } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { planMoveTransaction, planCopyTransaction, deleteRangeFor } from "../../alt-text-editor/src/lineOps";
import { livePreviewExtensions } from "../../alt-text-editor/src/livePreview";

// The real CodeMirror fold machinery, headless: catches what the pure planner can't —
// folds dying in the rewrite, or the caret landing inside one and springing it open.
const build = (lines: string[], folds: [number, number][], cursorLine: number) => {
  const base = EditorState.create({ doc: lines.join("\n"), extensions: [codeFolding()] });
  const folded = base.update({
    effects: folds.map(([h, e]) =>
      foldEffect.of({ from: base.doc.line(h + 1).to, to: base.doc.line(e + 1).to })),
  }).state;
  return folded.update({ selection: { anchor: folded.doc.line(cursorLine + 1).from } }).state;
};

const foldLines = (state: EditorState) => {
  const out: [number, number][] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    out.push([state.doc.lineAt(from).number - 1, state.doc.lineAt(to).number - 1]);
  });
  return out;
};

const move = (state: EditorState, forward: boolean) => {
  const spec = planMoveTransaction(state, forward);
  expect(spec === null || spec === "stock").toBe(false);
  const next = state.update(spec as TransactionSpec).state;
  return { lines: next.doc.toString().split("\n"), folds: foldLines(next), state: next };
};

const doc = ["- [ ] A", "  - a1", "  - a2", "- [ ] B", "  - b1", "- [ ] C"];

describe("moving lines over collapsed items (real fold state)", () => {
  it("keeps the neighbour collapsed when a line steps over it", () => {
    const r = move(build(doc, [[0, 2], [3, 4]], 5), false); // C up over collapsed B
    expect(r.lines).toEqual(["- [ ] A", "  - a1", "  - a2", "- [ ] C", "- [ ] B", "  - b1"]);
    expect(r.folds).toEqual([[0, 2], [4, 5]]);
  });

  it("keeps both blocks collapsed when they swap", () => {
    const r = move(build(doc, [[0, 2], [3, 4]], 0), true); // A down over collapsed B
    expect(r.lines).toEqual(["- [ ] B", "  - b1", "- [ ] A", "  - a1", "  - a2", "- [ ] C"]);
    expect(r.folds).toEqual([[0, 1], [2, 4]]);
  });

  it("survives repeated presses instead of leaking a line per press", () => {
    let s = build(doc, [[0, 2], [3, 4]], 5);
    s = move(s, false).state; // over B
    const r = move(s, false); // and over A
    expect(r.lines).toEqual(["- [ ] C", "- [ ] A", "  - a1", "  - a2", "- [ ] B", "  - b1"]);
    expect(r.folds).toEqual([[1, 3], [4, 5]]);
  });

  it("moves the caret with the line, not into the collapsed block", () => {
    const s = build(doc, [[0, 2], [3, 4]], 5);
    const r = move(s, false);
    expect(r.state.doc.lineAt(r.state.selection.main.head).text).toBe("- [ ] C");
  });

  it("keeps a far-away fold untouched", () => {
    const long = [...doc, "- [ ] D", "  - d1", "text"];
    const r = move(build(long, [[0, 2], [6, 7]], 5), false); // C up over B (open, with b1)
    expect(r.folds).toEqual([[0, 2], [6, 7]]);
    expect(r.lines.slice(3, 6)).toEqual(["- [ ] C", "- [ ] B", "  - b1"]);
  });

  it("heals a fold an earlier edit left hanging on the next line's start", () => {
    // What the stock move used to leave behind: `to` on the start of the line below,
    // which glues that line onto the head's row ("- [ ] B - [ ] C" on one line).
    const base = EditorState.create({ doc: doc.join("\n"), extensions: [codeFolding()] });
    const broken = base.update({
      effects: foldEffect.of({ from: base.doc.line(4).to, to: base.doc.line(6).from }),
    }).state;
    const s = broken.update({ selection: { anchor: broken.doc.line(6).from } }).state;
    const r = move(s, false);
    expect(r.lines).toEqual(["- [ ] A", "  - a1", "  - a2", "- [ ] C", "- [ ] B", "  - b1"]);
    expect(r.folds).toEqual([[4, 5]]); // B still hides b1 — and now ends on a line end
    foldedRanges(r.state).between(0, r.state.doc.length, (from, to) => {
      expect(from).toBe(r.state.doc.lineAt(from).to);
      expect(to).toBe(r.state.doc.lineAt(to).to);
    });
  });

  it("keeps CRLF line endings intact (Windows)", () => {
    const crlf = [EditorState.lineSeparator.of("\r\n"), codeFolding()];
    const base = EditorState.create({ doc: doc.join("\r\n"), extensions: crlf });
    const folded = base.update({
      effects: foldEffect.of({ from: base.doc.line(4).to, to: base.doc.line(5).to }),
    }).state;
    const s = folded.update({ selection: { anchor: folded.doc.line(6).from } }).state;
    const spec = planMoveTransaction(s, false);
    const next = s.update(spec as TransactionSpec).state;
    // Text.toString() always joins with "\n", so check the lines and — the part the
    // two-character break would throw off — that the fold still sits on line ends.
    expect(next.doc.toString().split("\n")).toEqual(
      ["- [ ] A", "  - a1", "  - a2", "- [ ] C", "- [ ] B", "  - b1"]);
    expect(foldLines(next)).toEqual([[4, 5]]);
    foldedRanges(next).between(0, next.doc.length, (from, to) => {
      expect(from).toBe(next.doc.line(5).to);
      expect(to).toBe(next.doc.line(6).to);
    });
  });

  it("defers to the stock command on a plain line with nothing collapsed", () => {
    expect(planMoveTransaction(build(["a", "b", "c"], [], 2), false)).toBe("stock");
    expect(planMoveTransaction(build(["# A", "a1", "# B"], [], 2), false)).toBe("stock");
  });
});

describe("deleting a collapsed item (real fold state)", () => {
  const del = (state: EditorState) => {
    const range = deleteRangeFor(state);
    expect(range).not.toBeNull();
    const next = state.update({ changes: state.changes(range!) }).state;
    return { lines: next.doc.toString().split("\n"), folds: foldLines(next) };
  };

  it("removes the head with the children it hides", () => {
    const r = del(build(doc, [[0, 2], [3, 4]], 3)); // caret on collapsed B
    expect(r.lines).toEqual(["- [ ] A", "  - a1", "  - a2", "- [ ] C"]);
    expect(r.folds).toEqual([[0, 2]]); // A stays collapsed
  });

  it("leaves no blank line behind, at the end of the document either", () => {
    const tail = ["- [ ] A", "- [ ] B", "  - b1"];
    const r = del(build(tail, [[1, 2]], 1));
    expect(r.lines).toEqual(["- [ ] A"]);
    expect(r.folds).toEqual([]);
  });

  it("stands aside on a plain line, so the key keeps its platform meaning", () => {
    expect(deleteRangeFor(build(doc, [[0, 2], [3, 4]], 5))).toBeNull();
    expect(deleteRangeFor(build(doc, [], 0))).toBeNull();
  });
});

const copy = (state: EditorState, forward: boolean) => {
  const spec = planCopyTransaction(state, forward);
  expect(spec === null || spec === "stock").toBe(false);
  const next = state.update(spec as TransactionSpec).state;
  return { lines: next.doc.toString().split("\n"), folds: foldLines(next), state: next };
};
const caretLine = (state: EditorState) => state.doc.lineAt(state.selection.main.head).number - 1;

describe("copying a line over collapsed items (⇧⌥↑/↓, real fold state)", () => {
  it("copies a collapsed item whole, the copy collapsed as well (down)", () => {
    const r = copy(build(doc, [[0, 2]], 0), true);
    expect(r.lines).toEqual(["- [ ] A", "  - a1", "  - a2", "- [ ] A", "  - a1", "  - a2", "- [ ] B", "  - b1", "- [ ] C"]);
    expect(r.folds).toEqual([[0, 2], [3, 5]]);
    expect(caretLine(r.state)).toBe(3); // rides down with the lower one, as the stock command
  });

  it("copies a collapsed item whole upwards, the caret staying on top", () => {
    const r = copy(build(doc, [[3, 4]], 3), false);
    expect(r.lines).toEqual(["- [ ] A", "  - a1", "  - a2", "- [ ] B", "  - b1", "- [ ] B", "  - b1", "- [ ] C"]);
    expect(r.folds).toEqual([[3, 4], [5, 6]]);
    expect(caretLine(r.state)).toBe(3);
  });

  it("leaves a plain line with nothing collapsed under it to the stock command", () => {
    expect(planCopyTransaction(build(["a", ...doc], [[1, 3]], 0), true)).toBe("stock");
    expect(planCopyTransaction(build(["a", "b"], [], 1), true)).toBe("stock");
  });
});

// A collapsed section stepping past an open one took one line of it at a time, and the
// neighbour's body ended up under the moved heading.
describe("moving a collapsed section past open ones (real fold state)", () => {
  it("steps past a whole sibling section, down and back up", () => {
    const down = move(build(["# A", "a1", "a2", "# B", "b1"], [[0, 2]], 0), true);
    expect(down.lines).toEqual(["# B", "b1", "# A", "a1", "a2"]);
    expect(down.folds).toEqual([[2, 4]]);
    expect(down.state.doc.lineAt(down.state.selection.main.head).text).toBe("# A");
    const up = move(down.state, false);
    expect(up.lines).toEqual(["# A", "a1", "a2", "# B", "b1"]);
    expect(up.folds).toEqual([[0, 2]]);
  });

  it("past a higher heading it becomes that chapter's first subsection", () => {
    const r = move(build(["# P1", "## A", "a1", "# P2", "p2", "## X", "x"], [[1, 2]], 1), true);
    expect(r.lines).toEqual(["# P1", "# P2", "p2", "## A", "a1", "## X", "x"]);
    expect(r.folds).toEqual([[3, 4]]);
  });

  it("going up past the chapter's intro, it leaves the chapter whole", () => {
    const r = move(build(["# P1", "p1", "# P2", "p2", "## A", "a1"], [[4, 5]], 4), false);
    expect(r.lines).toEqual(["# P1", "p1", "## A", "a1", "# P2", "p2"]);
  });

  it("a collapsed list item steps past a sibling with its children", () => {
    const r = move(build(["- A", "  - a1", "- B", "  - b1", "- C"], [[0, 1]], 0), true);
    expect(r.lines).toEqual(["- B", "  - b1", "- A", "  - a1", "- C"]);
    expect(r.folds).toEqual([[2, 3]]);
  });

  it("a line that isn't collapsed still moves one line at a time", () => {
    const r = move(build(["# A", "a1", "# B", "b1", "x"], [[2, 3]], 0), true);
    expect(r.lines.slice(0, 2)).toEqual(["a1", "# A"]);
  });
});

// An open item moved alone left its children behind — under the line that came next,
// or orphaned above it — and a neighbour's children were stepped into one at a time.
describe("an open list item moves with its children", () => {
  const plan = (lines: string[], caret: number, forward: boolean, folds: [number, number][] = []) =>
    planMoveTransaction(build(lines, folds, caret), forward);
  const moved = (lines: string[], caret: number, forward: boolean, folds: [number, number][] = []) => {
    const r = move(build(lines, folds, caret), forward);
    return { ...r, caretText: r.state.doc.lineAt(r.state.selection.main.head).text };
  };

  it("a parent goes down past its sibling with its children, not under its own child", () => {
    const r = moved(["- x", "  - x1", "- y"], 0, true);
    expect(r.lines).toEqual(["- y", "- x", "  - x1"]);
    expect(r.caretText).toBe("- x");
  });

  it("a leaf steps past a sibling's whole subtree, up and down", () => {
    expect(moved(["- a", "- b", "  - b1", "- c"], 0, true).lines).toEqual(["- b", "  - b1", "- a", "- c"]);
    expect(moved(["- a", "- b", "  - b1", "- c"], 3, false).lines).toEqual(["- a", "- c", "- b", "  - b1"]);
  });

  it("a last child going down becomes the next item's first child; a first child going up, the last child of the one before", () => {
    expect(moved(["- a", "  - a1", "- b", "  - b1"], 1, true).lines).toEqual(["- a", "- b", "  - a1", "  - b1"]);
    expect(moved(["- z", "  - z1", "- a", "  - a1"], 3, false).lines).toEqual(["- z", "  - z1", "  - a1", "- a"]);
  });

  it("a nested item doesn't leave its list for a heading, a paragraph or the top of the note", () => {
    expect(plan(["- a", "  - a1"], 1, false)).toBe("none");
    expect(plan(["Intro", "- a", "  - a1"], 2, false)).toBe("none");
    expect(plan(["- a", "  - a1", "para"], 1, true)).toBe("none");
    expect(plan(["# H", "- a", "  - a1"], 2, false)).toBe("none");
  });

  it("a top-level item still moves past a paragraph", () => {
    expect(moved(["- a", "para"], 0, true).lines).toEqual(["para", "- a"]);
  });

  it("keeps a collapsed child collapsed on the way", () => {
    const r = moved(["- a", "  - a1", "    - a11", "- b"], 0, true, [[1, 2]]);
    expect(r.lines).toEqual(["- b", "- a", "  - a1", "    - a11"]);
    expect(r.folds).toEqual([[2, 3]]);
  });

  it("an ordered list counts on in the file, from the number it started at", () => {
    expect(moved(["1. a", "2. b", "3. c"], 2, false).lines).toEqual(["1. a", "2. c", "3. b"]);
    expect(moved(["1. a", "2. b", "3. c"], 0, true).lines).toEqual(["1. b", "2. a", "3. c"]);
    expect(moved(["5. a", "6. b"], 1, false).lines).toEqual(["5. b", "6. a"]);
    expect(moved(["1. a", "   - a1", "2. b"], 0, true).lines).toEqual(["1. b", "2. a", "   - a1"]);
  });

  it("a blank line is stepped over like any line, and the note's last empty line stays last", () => {
    expect(moved(["- x", "  - x1", "- y", ""], 0, true).lines).toEqual(["- y", "- x", "  - x1", ""]);
    expect(moved(["- a", "", "- b"], 0, true).lines).toEqual(["", "- a", "- b"]);
    expect(moved(["- a", "", "- b"], 2, false).lines).toEqual(["- a", "- b", ""]);
    expect(planMoveTransaction(build(["- a", "", ""], [], 0), true)).toBeNull();
    // The release checklist: a task under a heading, ⌃↑ three times — one line each press.
    const doc = ["- [ ] Undo", "", "## Lines", "- [ ] Mine", ""];
    let s = build(doc, [], 3);
    const steps: string[][] = [];
    for (let i = 0; i < 3; i++) { const r = move(s, false); steps.push(r.lines); s = r.state; }
    expect(steps).toEqual([
      ["- [ ] Undo", "", "- [ ] Mine", "## Lines", ""],
      ["- [ ] Undo", "- [ ] Mine", "", "## Lines", ""],
      ["- [ ] Mine", "- [ ] Undo", "", "## Lines", ""],
    ]);
    expect(move(build(["# A", "a1", "", "# B", "b1"], [[0, 1]], 0), true).lines).toEqual(["# B", "b1", "", "# A", "a1"]);
  });

  it("next to plain text it steps one line at a time, blank lines included", () => {
    // Both items selected, ⌃↑ three times: it jumped "Сегодня:" with the blank line under it.
    let s = build(["Заметки:", "Сегодня:", "", "Завтра:", "", "1. поинт", "2. поинт2"], [], 0);
    s = s.update({ selection: { anchor: s.doc.line(6).from, head: s.doc.line(7).to } }).state;
    const steps: string[][] = [];
    for (let i = 0; i < 3; i++) { const r = move(s, false); steps.push(r.lines); s = r.state; }
    expect(steps).toEqual([
      ["Заметки:", "Сегодня:", "", "Завтра:", "1. поинт", "2. поинт2", ""],
      ["Заметки:", "Сегодня:", "", "1. поинт", "2. поинт2", "Завтра:", ""],
      ["Заметки:", "Сегодня:", "1. поинт", "2. поинт2", "", "Завтра:", ""],
    ]);
    // Selected with ⇧↓ (the selection ends on the next line's start): it stays on the two
    // items — it grew over the lines the move put under them, and the next press took those too.
    let t = build(["Заметки:", "Сегодня:", "", "Завтра:", "", "1. поинт", "2. поинт2", ""], [], 0);
    t = t.update({ selection: { anchor: t.doc.line(6).from, head: t.doc.line(8).from } }).state;
    for (let i = 0; i < 2; i++) t = move(t, false).state;
    expect(t.doc.toString().split("\n")).toEqual(["Заметки:", "Сегодня:", "", "1. поинт", "2. поинт2", "Завтра:", "", ""]);
    expect(t.sliceDoc(t.selection.main.from, t.selection.main.to)).toBe("1. поинт\n2. поинт2\n");
    // ⇧↓ selection moved down to the note's end: its end stays inside the note.
    let e = build(["- a", "- b", "text"], [], 0);
    e = e.update({ selection: { anchor: 0, head: e.doc.line(3).from } }).state;
    const r = move(e, true);
    expect(r.lines).toEqual(["text", "- a", "- b"]);
    expect(r.state.sliceDoc(r.state.selection.main.from, r.state.selection.main.to)).toBe("- a\n- b");
    // Going down past plain text the same way.
    expect(moved(["- a", "", "text"], 0, true).lines).toEqual(["", "- a", "text"]);
  });

  it("several selected items move as one block, each with its children", () => {
    const s0 = build(["- a", "  - a1", "- b", "  - b1", "- c"], [], 0);
    const s = s0.update({ selection: { anchor: 0, head: s0.doc.line(3).to } }).state;
    const r = move(s, true);
    expect(r.lines).toEqual(["- c", "- a", "  - a1", "- b", "  - b1"]);
  });
});

describe("copying an open list item (⇧⌥↑/↓)", () => {
  it("copies it with its children, the caret riding down with the lower one", () => {
    const r = copy(build(["- x", "  - x1", "- y"], [], 0), true);
    expect(r.lines).toEqual(["- x", "  - x1", "- x", "  - x1", "- y"]);
    expect(r.state.doc.lineAt(r.state.selection.main.head).number).toBe(3);
  });
  it("an ordered list counts on past the copy", () => {
    expect(copy(build(["1. a", "2. b"], [], 0), true).lines).toEqual(["1. a", "2. a", "3. b"]);
  });
});

// The YAML on top is a wall: the line under it swapped with the closing "---", and the
// YAML guard cut that down so every press wrote one more "---" under the line.
describe("moving lines under the note's YAML", () => {
  const yaml = ["---", "status: todo", "---"];
  const at = (lines: string[], line: number) =>
    EditorState.create({ doc: lines.join("\n"), selection: { anchor: EditorState.create({ doc: lines.join("\n") }).doc.line(line + 1).from } });

  it("the first line under it doesn't go up — a task or plain text", () => {
    expect(planMoveTransaction(at([...yaml, "- [ ] first", "- [ ] second"], 3), false)).toBe("none");
    expect(planMoveTransaction(at([...yaml, "plain", "more"], 3), false)).toBe("none");
  });

  it("a line further down still goes up to just under it", () => {
    const state = at([...yaml, "- [ ] first", "- [ ] second"], 4);
    const next = state.update(planMoveTransaction(state, false) as TransactionSpec).state;
    expect(next.doc.toString()).toBe([...yaml, "- [ ] second", "- [ ] first"].join("\n"));
  });

  it("a blank line under the YAML doesn't let the line through either", () => {
    expect(planMoveTransaction(at([...yaml, "", "- [ ] first"], 4), false)).toBe("none");
  });

  it("going down is untouched, and a note without YAML moves from its first line as before", () => {
    const state = at([...yaml, "- [ ] first", "- [ ] second"], 3);
    expect(planMoveTransaction(state, true)).not.toBe("none");
    expect(planMoveTransaction(at(["- [ ] a", "- [ ] b"], 0), false)).toBeNull();
  });
});

// A "1. first" in a code block is text: ⌥↑/↓ moved it as a list item and renumbered it.
describe("lines inside code move as lines", () => {
  const inMd = (lines: string[], line: number) => {
    const base = EditorState.create({ doc: lines.join("\n"), extensions: [markdown({ base: markdownLanguage }), codeFolding()] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    return base.update({ selection: { anchor: base.doc.line(line + 1).from } }).state;
  };

  it("a numbered line in a fence is the stock move: nothing renumbered", () => {
    expect(planMoveTransaction(inMd(["```", "1. first", "2. second", "```"], 1), true)).toBe("stock");
    expect(planCopyTransaction(inMd(["```", "1. first", "2. second", "```"], 1), true)).toBe("stock");
  });

  it("a list item outside code still moves as one", () => {
    expect(planMoveTransaction(inMd(["1. first", "2. second"], 0), true)).not.toBe("stock");
  });
});

// A fenced block's lines are code: a bash or python "# comment" isn't a heading, nor an
// unindented code line a list's next item. A collapsed section stepped into the code.
describe("collapsed blocks stepping past a code block", () => {
  const buildMd = (lines: string[], folds: [number, number][], cursorLine: number, extra: Extension[] = []) => {
    const parsed = EditorState.create({ doc: lines.join("\n"), extensions: [markdown({ base: markdownLanguage }), codeFolding(), ...extra] });
    ensureSyntaxTree(parsed, parsed.doc.length, 5000);
    const base = parsed.update({}).state;
    const folded = base.update({
      effects: folds.map(([h, e]) => foldEffect.of({ from: base.doc.line(h + 1).to, to: base.doc.line(e + 1).to })),
    }).state;
    return folded.update({ selection: { anchor: folded.doc.line(cursorLine + 1).from } }).state;
  };

  it("a heading goes past the whole section, its code and all", () => {
    const r = move(buildMd(["## A", "a text", "## B", "```bash", "# install", "echo hi", "```", "b text"], [[0, 1]], 0), true);
    expect(r.lines).toEqual(["## B", "```bash", "# install", "echo hi", "```", "b text", "## A", "a text"]);
    expect(r.folds).toEqual([[6, 7]]);
  });

  it("going up, too", () => {
    const r = move(buildMd(["## B", "```python", "# comment", "x = 1", "```", "## C", "c text"], [[5, 6]], 5), false);
    expect(r.lines).toEqual(["## C", "c text", "## B", "```python", "# comment", "x = 1", "```"]);
  });

  it("a collapsed item steps over the block whole", () => {
    const r = move(buildMd(["- item", "  - child", "```js", "let a = 1;", "```", "after"], [[0, 1]], 0), true);
    expect(r.lines).toEqual(["```js", "let a = 1;", "```", "- item", "  - child", "after"]);
  });

  it("an item that is itself code moves among the code's lines (the stock line move)", () => {
    expect(planMoveTransaction(buildMd(["```yaml", "- a", "- b", "```"], [], 1), true)).toBe("stock");
  });

  // A table is one block on screen: line by line, the paragraph under it swapped with its
  // last row (raw pipes from then on), and one above with its hidden config line.
  const table = ["| a | b |", "| --- | --- |", "| 1 | 2 |", "| 3 | 4 |"];
  it("a line beside a table steps over it whole", () => {
    const up = move(buildMd(["Intro", "", ...table, "after table"], [], 6, [livePreviewExtensions]), false);
    expect(up.lines).toEqual(["Intro", "", "after table", ...table]);
    const config = '<!-- table-columns: {"a":[{"value":"todo","color":"#c77d48"}]} -->';
    const down = move(buildMd(["before", config, ...table, "", "end"], [], 0, [livePreviewExtensions]), true);
    expect(down.lines).toEqual([config, ...table, "before", "", "end"]);
  });

  it("⌘⌫ at a table's end keeps its own meaning, not taking the table", () => {
    const s = buildMd(["Intro", ...table], [], 0, [livePreviewExtensions]);
    expect(deleteRangeFor(s.update({ selection: { anchor: s.doc.length } }).state)).toBeNull();
  });
});
