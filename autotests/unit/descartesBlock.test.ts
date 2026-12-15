import { describe, it, expect } from "vitest";
import { EditorSelection, EditorState, Transaction, type Extension, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { codeFolding, ensureSyntaxTree, foldable, foldEffect } from "@codemirror/language";
import { deleteCharBackward, history, isolateHistory, redo, undo, undoDepth } from "@codemirror/commands";
import { autocompletion, completionStatus } from "@codemirror/autocomplete";
import { descartesBlocks, descartesExtension, followOutside, insertDescartes, markDescartesHit, outsideChanges, padDescartesEnd, replaySquare, squareAfter, squareOf, startDescartesSession, writeDescartes } from "../../alt-text-editor/src/descartesBlock";
import type { DescartesSquare } from "../../alt-text-editor/src/descartes";
import { livePreviewExtensions } from "../../alt-text-editor/src/livePreview";
import { calloutExtension } from "../../alt-text-editor/src/callouts";
import { deleteRangeFor, planMoveTransaction } from "../../alt-text-editor/src/lineOps";
import { changedSlice, programmaticLoad } from "../../alt-text-editor/src/editorUtils";

const SQUARE = [
  "<!-- descartes -->",
  "**Decision:** move",
  "### What will happen if I do it?",
  "- salary — 8",
  "### What will happen if I don't?",
  "### What won't happen if I do it?",
  "### What won't happen if I don't?",
  "",
  "**Result:** for 8 · against 0 — do it",
  "<!-- /descartes -->",
].join("\n");

function editor(doc: string) {
  // Parsed to the end after every step: the guards read the syntax tree, and a parse cut
  // short by a busy test run (the app parses on in the background) made them flaky.
  // syntaxTree() reads the tree the state was made with, so a no-op step takes the full one.
  const parsed = (s: EditorState) => { ensureSyntaxTree(s, s.doc.length, 5000); return s.update({ filter: false }).state; };
  let state = parsed(EditorState.create({
    doc,
    // In EditorPane's order: live preview, callouts, then the squares.
    extensions: [markdown({ base: markdownLanguage }), history(), codeFolding(), EditorState.allowMultipleSelections.of(true), livePreviewExtensions, calloutExtension, descartesExtension],
  }));
  const view = { get state() { return state; }, dispatch: (s: TransactionSpec) => { state = parsed(state.update(s).state); } } as unknown as EditorView;
  const target = { get state() { return state; }, dispatch: (tr: Transaction) => { state = parsed(tr.state); } };
  return {
    view,
    get state() { return state; },
    run: (s: TransactionSpec) => { state = parsed(state.update(s).state); },
    type: (text: string) => { state = parsed(state.update({ ...state.replaceSelection(text), userEvent: "input.type" }).state); },
    backspace: () => deleteCharBackward(target),
    undo: () => undo(target),
    squares: () => descartesBlocks(state).length,
    text: () => state.doc.toString(),
  };
}

/** Where a heading's section folds to, as the fold gutter asks. */
function foldOf(e: ReturnType<typeof editor>, line: number) {
  return foldable(e.state, e.state.doc.line(line).from, e.state.doc.line(line).to);
}

/** The squares drawn lit for ⌘F, by their start. */
function litSquares(state: EditorState): number[] {
  const out: number[] = [];
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    set.between(0, state.doc.length, (from, _to, deco) => { if ((deco.spec.widget as { hit?: boolean } | undefined)?.hit) out.push(from); });
  }
  return out;
}

describe("Descartes square in the editor", () => {
  it("text typed over a selection that ends at its head goes on a line of its own", () => {
    const e = editor(`hello\n${SQUARE}\nafter`);
    e.run({ changes: { from: 3, to: 6, insert: "X" }, userEvent: "input.type" });
    expect(e.squares()).toBe(1);
    expect(e.text().startsWith(`helX\n<!-- descartes -->`)).toBe(true);
  });

  it("typed right after its foot, or over a selection starting there: a new line", () => {
    const e = editor(`${SQUARE}\nafter`);
    const end = SQUARE.length;
    e.run({ changes: { from: end, to: end + 3, insert: "Y" }, userEvent: "input.type" });
    expect(e.squares()).toBe(1);
    expect(e.text()).toBe(`${SQUARE}\nYter`);
  });

  it("a change into it that doesn't take it whole doesn't happen; taking it whole does", () => {
    const e = editor(`a\n${SQUARE}\nb`);
    const before = e.text();
    e.run({ changes: { from: 10, to: 30, insert: "z" }, userEvent: "input.paste" });
    expect(e.text()).toBe(before);
    e.run({ changes: { from: 2, to: 2 + SQUARE.length, insert: "gone" }, userEvent: "input.paste" });
    expect(e.text()).toBe("a\ngone\nb");
  });

  it("⌥↓ on the line above it jumps it whole; on its edge it moves whole", () => {
    const e = editor(`hello\n${SQUARE}\nend`);
    const down = planMoveTransaction(e.state, true);
    expect(typeof down).toBe("object");
    e.run(down as TransactionSpec);
    expect(e.text()).toBe(`${SQUARE}\nhello\nend`);
    expect(e.squares()).toBe(1);
    // The caret on the square's start: the square goes below "hello".
    e.run({ selection: { anchor: 0 } });
    const whole = planMoveTransaction(e.state, true);
    e.run(whole as TransactionSpec);
    expect(e.text()).toBe(`hello\n${SQUARE}\nend`);
  });

  it("deleted from its window even with a table right under it", () => {
    const e = editor(`text\n${SQUARE}\n| a | b |\n| --- | --- |\n| 1 | 2 |\n`);
    const [block] = descartesBlocks(e.state);
    expect(writeDescartes(e.view, block, SQUARE, null)).toBeTruthy();
    expect(e.text()).toBe("text\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
  });

  it("a heading's section above a square folds over the whole square, not to its first question", () => {
    const e = editor(`### Notes\ntext\n${SQUARE}\nmore\n### Next\nx`);
    ensureSyntaxTree(e.state, e.state.doc.length, 5000);
    const range = foldable(e.state, 0, e.state.doc.line(1).to);
    // Lines 3–12 are the square; the section runs on to "more", above "### Next".
    expect(range).toEqual({ from: e.state.doc.line(1).to, to: e.state.doc.line(13).to });
    expect(e.state.doc.line(14).text).toBe("### Next");
  });

  it("a square comes and goes as its marker or a fence around it is typed or removed", () => {
    const e = editor("```\n" + SQUARE + "\n```\nend");
    expect(e.squares()).toBe(0);
    e.run({ changes: { from: 0, to: 4 } }); // the opening fence goes
    expect(e.squares()).toBe(1);
    const plain = editor("a\nb\n");
    plain.run({ changes: { from: 1, insert: "xyz" } });
    expect(plain.squares()).toBe(0);
    plain.run({ changes: { from: plain.state.doc.length, insert: SQUARE + "\n" } });
    expect(plain.squares()).toBe(1);
  });

  it("written from its window it returns where it now stands (the window goes on editing it)", () => {
    const e = editor(`top\n${SQUARE}\n`);
    const [block] = descartesBlocks(e.state);
    const sq = squareOf(SQUARE);
    sq.items[1].push({ text: "family", score: 9 });
    const now = writeDescartes(e.view, block, SQUARE, sq)!;
    expect(e.state.doc.sliceString(now.from, now.to)).toContain("- family — 9");
    expect(descartesBlocks(e.state)).toEqual([now]);
  });

  it("closed without a change: the note isn't touched, even spelled otherwise", () => {
    const odd = SQUARE.replace("- salary — 8", "* salary (8)");
    const e = editor(`${odd}\n`);
    const [block] = descartesBlocks(e.state);
    expect(writeDescartes(e.view, block, odd, squareOf(odd))).toBeTruthy();
    expect(e.text()).toBe(`${odd}\n`);
  });

  // ── A square ending the note: its line after (6, 11) ──
  it("⌫ on the line under a square ending the note does nothing, and leaves ⌘Z nothing", () => {
    const e = editor(`top\n${SQUARE}\n`);
    e.run({ selection: { anchor: e.state.doc.length } });
    e.backspace();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
    expect(undoDepth(e.state)).toBe(0);
  });

  it("text cut from under a final square: its line after stays, and ⌘Z brings back just the text", () => {
    const e = editor(`${SQUARE}\n\nabc`);
    e.run({ changes: { from: SQUARE.length, to: e.state.doc.length }, userEvent: "delete.cut" });
    expect(e.text()).toBe(`${SQUARE}\n`);
    e.undo();
    expect(e.text()).toBe(`${SQUARE}\n\nabc`);
  });

  it("a note ending with a square loads with a line after it — in the load itself, no edit to save", () => {
    const e = editor("");
    const content = `top\n${SQUARE}`;
    const tr = e.state.update({
      changes: { from: 0, insert: content }, selection: { anchor: content.length },
      annotations: [programmaticLoad.of(true), Transaction.addToHistory.of(false)],
    });
    expect(tr.state.doc.toString()).toBe(`${content}\n`);
    expect(tr.annotation(programmaticLoad)).toBe(true);
    // The caret on that line: typing there goes on it.
    expect(tr.state.selection.main.head).toBe(content.length + 1);
    e.run(tr);
    e.type("x");
    expect(e.text()).toBe(`${content}\nx`);
    // ⌘Z takes the typing back, not the line the load came with.
    e.undo();
    expect(e.text()).toBe(`${content}\n`);
    expect(undoDepth(e.state)).toBe(0);
  });

  it("⌥↑ that leaves a square last: its line after comes in the same ⌘Z step", () => {
    const e = editor(`${SQUARE}\nhello`);
    e.run({ selection: { anchor: e.state.doc.length } });
    e.run(planMoveTransaction(e.state, false) as TransactionSpec);
    expect(e.text()).toBe(`hello\n${SQUARE}\n`);
    e.undo();
    expect(e.text()).toBe(`${SQUARE}\nhello`);
  });

  // ── Several carets (20) ──
  it("several carets, one in a square's hidden text: it drops out, the others type", () => {
    const e = editor(`ab\n${SQUARE}\ncd`);
    const hidden = 3 + SQUARE.indexOf("salary") + 2;
    e.run({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(hidden), EditorSelection.cursor(e.state.doc.length - 1)], 1) });
    expect(e.state.selection.ranges.map((r) => r.head)).toEqual([1, e.state.doc.length - 1]);
    e.type("X");
    expect(e.text()).toBe(`aXb\n${SQUARE}\ncXd`);
  });

  it("several carets, one on a square's edge: that one leaves the square alone, the others type", () => {
    const e = editor(`ab\n${SQUARE}\ncd`);
    const head = 3, below = 3 + SQUARE.length + 1;
    e.run({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(head), EditorSelection.cursor(below)]) });
    e.type("- ");
    expect(e.text()).toBe(`- ab\n${SQUARE}\n- cd`);
    expect(e.squares()).toBe(1);
    // The one left out stays where it was.
    expect(e.state.selection.ranges.map((r) => r.head)).toEqual([2, 5, 5 + SQUARE.length + 3]);
    // ⌫ at a line's end and at the start of the line under the square: only the one
    // that would glue that line onto the square's foot is left out.
    e.run({ selection: EditorSelection.create([EditorSelection.cursor(4), EditorSelection.cursor(5 + SQUARE.length + 1)]) });
    e.backspace();
    expect(e.text()).toBe(`- a\n${SQUARE}\n- cd`);
    expect(e.state.selection.ranges.map((r) => r.head)).toEqual([3, 4 + SQUARE.length + 1]);
    // One ⌘Z step brings the "b" back, and nothing else changes.
    e.undo();
    expect(e.text()).toBe(`- ab\n${SQUARE}\n- cd`);
  });

  it("several carets: a move into a square doesn't happen at all (nothing taken from where it was)", () => {
    const e = editor(`ab\n${SQUARE}\ncd`);
    e.run({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(e.state.doc.length)]) });
    const before = e.text();
    const inside = 3 + SQUARE.indexOf("salary");
    e.run({ changes: [{ from: 0, to: 2 }, { from: inside, insert: "ab" }], userEvent: "move.drop" });
    expect(e.text()).toBe(before);
  });

  // ── ⌘F lights a square (9) ──
  it("⌘F: the lit square lives in the state — drawn lit whenever its widget is drawn", () => {
    const e = editor(`a\n${SQUARE}\nb`);
    const [block] = descartesBlocks(e.state);
    expect(markDescartesHit(e.view, block.from + 30)).toEqual(block);
    expect(litSquares(e.state)).toEqual([block.from]);
    // An edit above it: still lit, where it now is.
    e.run({ changes: { from: 0, insert: "zz\n" } });
    expect(litSquares(e.state)).toEqual([block.from + 3]);
    expect(markDescartesHit(e.view, null)).toBeNull();
    expect(litSquares(e.state)).toEqual([]);
    // A match outside any square lights none.
    expect(markDescartesHit(e.view, 0)).toBeNull();
    expect(litSquares(e.state)).toEqual([]);
  });

  // ── A heading's section over a square, from the syntax tree (10, 23, 25) ──
  it("a folded heading stops at an indented heading of its rank", () => {
    const e = editor(`### A\ntext\n${SQUARE}\nmore\n   ### B\nb\n### C`);
    expect(foldOf(e, 1)).toEqual({ from: e.state.doc.line(1).to, to: e.state.doc.line(13).to });
  });

  it("a folded heading doesn't end inside a code block, or at a \"#\" line in a comment", () => {
    const e = editor(`### A\n${SQUARE}\n\`\`\`\n~~~\n### code\n\`\`\`\n<!--\n# not a heading\n-->\nafter\n### B`);
    expect(e.state.doc.line(19).text).toBe("after");
    expect(foldOf(e, 1)).toEqual({ from: e.state.doc.line(1).to, to: e.state.doc.line(19).to });
  });

  it("⌘⌫ on such a folded heading takes its section whole — the code block isn't cut", () => {
    const e = editor(`### A\n${SQUARE}\n\`\`\`\n~~~\n### code\n\`\`\`\n### B\nb`);
    const range = foldOf(e, 1)!;
    e.run({ effects: foldEffect.of(range), selection: { anchor: 2 } });
    e.run({ changes: deleteRangeFor(e.state)!, userEvent: "delete.line" });
    expect(e.text()).toBe("### B\nb");
  });

  it("a folded heading leaves the blank lines under its section out (typing there stays there)", () => {
    const e = editor(`### A\n${SQUARE}\n\n\n### B`);
    expect(foldOf(e, 1)).toEqual({ from: e.state.doc.line(1).to, to: e.state.doc.line(11).to });
    // To the note's end: the line after a final square isn't folded away.
    const end = editor(`### A\ntext\n${SQUARE}\n`);
    expect(foldOf(end, 1)).toEqual({ from: end.state.doc.line(1).to, to: end.state.doc.line(12).to });
  });

  it("a section with no square in it folds as markdown folds it", () => {
    const e = editor(`## X\nx\n\n## Y\n${SQUARE}\n`);
    expect(foldOf(e, 1)).toEqual({ from: e.state.doc.line(1).to, to: e.state.doc.line(2).to });
  });

  // ── S1: the line after comes last, after the other filters' fix-ups ──
  it("pasted right after a table ending the note: on a line of its own, and with its line after", () => {
    const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    const e = editor(`text\n${table}`);
    const end = e.state.doc.length;
    e.run({ changes: { from: end, insert: SQUARE }, selection: { anchor: end + SQUARE.length }, userEvent: "input.paste" });
    expect(e.text()).toBe(`text\n${table}\n${SQUARE}\n`);
    expect(e.squares()).toBe(1);
    // Dropped there the same.
    const d = editor(`text\n${table}`);
    d.run({ changes: { from: d.state.doc.length, insert: SQUARE }, userEvent: "input.drop" });
    expect(d.text()).toBe(`text\n${table}\n${SQUARE}\n`);
  });

  // ── S2: outside text diffed as the editor holds it ──
  it("text from outside is padded as the editor pads it: a line after a square ending it, nothing else", () => {
    expect(padDescartesEnd(`top\n${SQUARE}`)).toBe(`top\n${SQUARE}\n`);
    expect(padDescartesEnd(`top\n${SQUARE}  `)).toBe(`top\n${SQUARE}  \n`);
    expect(padDescartesEnd(`top\r\n${SQUARE.replace(/\n/g, "\r\n")}`)).toBe(`top\r\n${SQUARE.replace(/\n/g, "\r\n")}\n`);
    for (const same of [`top\n${SQUARE}\n`, `${SQUARE}\nend`, "a\n<!-- /descartes -->", "```\n" + SQUARE, ""]) expect(padDescartesEnd(same)).toBe(same);
  });

  it("an outside change to a note ending in a square (the file without the line after it) is diffed as just that change", () => {
    const disk = `---\nstatus: todo\n---\ntext\n${SQUARE}`;
    const e = editor("");
    e.run({ changes: { from: 0, insert: disk }, annotations: [programmaticLoad.of(true), Transaction.addToHistory.of(false)] });
    expect(e.text()).toBe(`${disk}\n`);
    const at = disk.indexOf("todo");
    const next = disk.replace("todo", "done");
    // As EditorPane's handleExternalChange diffs it: only the value, not all to the end.
    const slice = changedSlice(e.text(), padDescartesEnd(next));
    expect(slice).toEqual({ from: at, to: at + 4, insert: "done" });
    e.run({ changes: slice, annotations: [programmaticLoad.of(true), Transaction.addToHistory.of(false)] });
    expect(e.text()).toBe(`${next}\n`);
  });

  // ── S5: ⌘F's lit square ──
  it("⌘F: a lit square deleted — the square after it, now where it was, isn't lit in its place", () => {
    const e = editor(`a\n${SQUARE}\n${SQUARE}\nb`);
    const [first] = descartesBlocks(e.state);
    markDescartesHit(e.view, first.from + 30);
    e.run({ changes: { from: first.from, to: first.to + 1 } });
    expect(e.squares()).toBe(1);
    expect(litSquares(e.state)).toEqual([]);
    // Taken out with the line break above it: the same.
    const f = editor(`a\n${SQUARE}\n${SQUARE}\nb`);
    const [one] = descartesBlocks(f.state);
    markDescartesHit(f.view, one.from + 30);
    f.run({ changes: { from: one.from - 1, to: one.to } });
    expect(litSquares(f.state)).toEqual([]);
    // Text typed above a lit one still keeps it lit.
    const g = editor(`a\n${SQUARE}\n${SQUARE}\nb`);
    const [, second] = descartesBlocks(g.state);
    markDescartesHit(g.view, second.from + 30);
    g.run({ changes: { from: 1, insert: "bc" }, userEvent: "input.type" });
    expect(litSquares(g.state)).toEqual([second.from + 2]);
  });
});

describe("Descartes window and ⌘Z", () => {
  /** Where the view's scroll stood before a write (as EditorView.scrollSnapshot gives it). */
  const SNAPSHOT_AT = 2;
  function withHistory(doc: string, more: Extension[] = []) {
    let state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage }), livePreviewExtensions, calloutExtension, descartesExtension, history(), more] });
    /** What each dispatch handed the view — a batch is one update, as the real view takes it. */
    const updates: Transaction[][] = [];
    const view = {
      get state() { return state; },
      dispatch: (s: TransactionSpec | Transaction | readonly Transaction[]) => {
        const trs = Array.isArray(s) ? s as Transaction[] : [s instanceof Transaction ? s : state.update(s as TransactionSpec)];
        for (const tr of trs) {
          if (tr.startState !== state) throw new RangeError("not from the previous state");
          state = tr.state;
        }
        // The whole parse, as the view's parser gives it (syntaxTree() reads the state's own).
        ensureSyntaxTree(state, state.doc.length, 5000);
        state = state.update({ filter: false }).state;
        updates.push(trs);
      },
      scrollSnapshot: () => EditorView.scrollIntoView(SNAPSHOT_AT, { y: "start" }),
    } as unknown as EditorView;
    return {
      view,
      updates,
      get state() { return state; },
      run: (s: TransactionSpec) => view.dispatch(s),
      undo: () => undo(view),
      redo: () => redo(view),
      text: () => state.doc.toString(),
      squares: () => descartesBlocks(state).length,
    };
  }

  /** The window as EditorPane drives it: opened on the square, written by background
   *  saves while it stays open (each a ⌘Z step, counted by the editor), then closed. */
  function openWindow(e: ReturnType<typeof withHistory>, which = 0) {
    let at = descartesBlocks(e.state)[which];
    let raw = e.state.doc.sliceString(at.from, at.to);
    /** What the window holds (its onChange), and whether its write replaces an outside change. */
    let live: DescartesSquare | null = squareOf(raw);
    let clobbers = false;
    startDescartesSession(e.view, at);
    return {
      /** Typed in the window. */
      type(sq: DescartesSquare) { live = sq; },
      land(sq: DescartesSquare) {
        live = sq;
        at = writeDescartes(e.view, at, raw, sq, true)!;
        raw = e.state.doc.sliceString(at.from, at.to);
      },
      /** An outside change let in, as EditorPane's takeOutsideText does. */
      outside(spec: TransactionSpec) {
        const tr = e.state.update({ ...spec, annotations: [programmaticLoad.of(true), Transaction.addToHistory.of(false)] });
        e.view.dispatch(tr);
        const moved = followOutside(tr, at, raw, live);
        if (moved) {
          ({ block: at, raw } = moved);
          startDescartesSession(e.view, at);
          if (moved.reseed) live = moved.reseed;
          clobbers ||= !!moved.clobbers;
        }
        return moved;
      },
      /** What the window shows (a copy, to type on). */
      get live() { return structuredClone(live); },
      get clobbers() { return clobbers; },
      done: (sq: DescartesSquare | null) => writeDescartes(e.view, at, raw, sq),
    };
  }

  /** Where the view would scroll after an update, as EditorView works it out: a
   *  transaction's own scrollIntoView goes to its caret, a scroll effect to its target. */
  function scrollAfter(trs: readonly Transaction[]): "caret" | number | null {
    let to: "caret" | number | null = null;
    for (const tr of trs) {
      if (tr.scrollIntoView) to = "caret";
      for (const e of tr.effects) {
        const range = (e.value as { range?: { from: number } } | null)?.range;
        if (range) to = range.from;
      }
    }
    return to;
  }

  const answers = (...more: [string, number][]) => {
    const sq = squareOf(SQUARE);
    for (const [text, score] of more) sq.items[1].push({ text, score });
    return sq;
  };

  it("one ⌘Z step however many background saves wrote it meanwhile — and the step before it stays whole", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    // A window before: its own step.
    const [first] = descartesBlocks(e.state);
    writeDescartes(e.view, first, SQUARE, answers(["family", 9]));
    const afterFirst = e.text();
    const w = openWindow(e);
    w.land(answers(["family", 9], ["rent", 3]));
    e.run({ changes: { from: 0, insert: "sync " }, annotations: Transaction.addToHistory.of(false) }); // elsewhere
    w.land(answers(["family", 9], ["rent", 3], ["friends", 7]));
    expect(w.done(answers(["family", 9], ["rent", 3], ["friends", 7], ["home", 6]))).toBeTruthy();
    expect(e.text()).toContain("- home — 6");
    e.undo();
    expect(e.text()).toBe(`sync ${afterFirst}`);
    e.undo();
    expect(e.text()).toBe(`sync top\n${SQUARE}\n`);
    expect(e.squares()).toBe(1);
  });

  it("a square just put in: ⌘Z takes the window's edit back, the next one the square", () => {
    const e = withHistory("top\n");
    e.run({ selection: { anchor: 4 } });
    insertDescartes(e.view);
    const inserted = e.text();
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    e.undo();
    expect(e.text()).toBe(inserted);
    e.undo();
    expect(e.text()).toBe("top\n");
  });

  it("a square ending the note, given its line after it meanwhile (out of ⌘Z): folded all the same", () => {
    const e = withHistory(`top\n${SQUARE}`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    e.run({ changes: { from: e.state.doc.length, insert: "\n" }, annotations: Transaction.addToHistory.of(false) });
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    e.undo();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
  });

  it("something else made a step meanwhile: the saves' steps stay, nothing of the other undone", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    const landed = e.text();
    e.run({ changes: { from: 0, insert: "typed " }, userEvent: "input.type" });
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    expect(e.text()).toContain("typed top");
    e.undo();
    expect(e.text()).toBe(`typed ${landed}`);
  });

  it("the square changed by a sync meanwhile isn't written over", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    const at = e.text().indexOf("salary");
    e.run({ changes: { from: at, to: at + 6, insert: "pay" }, annotations: Transaction.addToHistory.of(false) });
    const synced = e.text();
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeNull();
    expect(e.text()).toBe(synced);
  });

  // S4b: taken back with nothing written after, the saves were left for ⌘⇧Z (and saved).
  // Q4: written back as a step of its own, the first ⌘Z brought the erased answer back.
  it("closed back as it was after a land: the note as it was, and neither ⌘⇧Z nor ⌘Z brings the erased answer back; deleted: one ⌘Z brings it back", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    expect(w.done(squareOf(SQUARE))).toBeTruthy();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
    expect(e.redo()).toBe(false);
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
    // No step before the window: ⌘Z has one that changes nothing.
    e.undo();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
    expect(e.undo()).toBe(false);
    const d = openWindow(e);
    d.land(answers(["rent", 3]));
    expect(d.done(null)).toBeTruthy();
    expect(e.squares()).toBe(0);
    e.undo();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
  });

  it("closed back as it opened after saves: ⌘Z goes straight on to the user's own edit before the window, ⌘⇧Z has nothing", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    e.run({ changes: { from: 0, insert: "my " }, userEvent: "input.type" });
    const before = e.text();
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    w.land(answers(["rent", 3], ["home", 6]));
    expect(w.done(squareOf(SQUARE))).toBeTruthy();
    expect(e.text()).toBe(before);
    expect(e.redo()).toBe(false);
    e.undo();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
    // ⌘⇧Z: the user's edit again, and nothing of the window's.
    e.redo();
    expect(e.text()).toBe(before);
    expect(e.redo()).toBe(false);
    // Typed right after a window closed so, next to that edit: a step of its own.
    const f = withHistory(`top\n${SQUARE}\n`);
    f.run({ changes: { from: 0, insert: "my " }, userEvent: "input.type" });
    const v = openWindow(f);
    v.land(answers(["rent", 3]));
    v.done(squareOf(SQUARE));
    f.run({ changes: { from: 3, insert: "own " }, userEvent: "input.type" });
    f.undo();
    expect(f.text()).toBe(before);
  });

  it("closed back as it opened after a save, the save then written back by hand: the same — no step brings an answer back", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    e.run({ changes: { from: 0, insert: "my " }, userEvent: "input.type" });
    const before = e.text();
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    w.land(squareOf(SQUARE)); // erased in the window, saved again
    expect(e.text()).toBe(before);
    expect(w.done(squareOf(SQUARE))).toBeTruthy();
    expect(e.text()).toBe(before);
    e.undo();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
  });

  it("closed back as it opened after a save: the caret stays, the \"/\" menu isn't left waiting, and the next window's saves still fold", () => {
    const e = withHistory(`top /x\n${SQUARE}\n`, [autocompletion({ override: [() => null] })]);
    e.run({ changes: { from: 0, insert: "my " }, userEvent: "input.type", selection: { anchor: 9 } });
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    w.done(squareOf(SQUARE));
    expect(completionStatus(e.state)).toBeNull();
    expect(e.state.selection.main.head).toBe(9);
    const v = openWindow(e);
    v.land(answers(["job", 1]));
    v.done(answers(["job", 1], ["car", 2]));
    e.undo();
    expect(e.text()).toBe(`my top /x\n${SQUARE}\n`);
    e.undo();
    expect(e.text()).toBe(`top /x\n${SQUARE}\n`);
  });

  it("closed as it opened, spelled otherwise (Obsidian's): its own text goes back, not ours", () => {
    const odd = SQUARE.replace("- salary — 8", "* salary (8)");
    const e = withHistory(`top\n${odd}\n`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    expect(w.done(squareOf(odd))).toBeTruthy();
    expect(e.text()).toBe(`top\n${odd}\n`);
  });

  // ── S4a: the fold is tried on a copy first — it all happens or none of it ──
  it("Delete square after a land, a callout right above and text below: the square goes, one ⌘Z brings it back", () => {
    const callout = "<!-- callout #4c8dff --> T\nbody\n<!-- /callout -->";
    const e = withHistory(`${callout}\n${SQUARE}\nbelow`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    expect(w.done(null)).toBeTruthy();
    expect(e.text()).toBe(`${callout}\nbelow`);
    e.undo();
    expect(e.text()).toBe(`${callout}\n${SQUARE}\nbelow`);
  });

  it("Delete square between two callouts: just its lines go (an empty line is left)", () => {
    const a = "<!-- callout #4c8dff --> A\na\n<!-- /callout -->", b = "<!-- callout #4c8dff --> B\nb\n<!-- /callout -->";
    const e = withHistory(`${a}\n${SQUARE}\n${b}`);
    const [block] = descartesBlocks(e.state);
    expect(writeDescartes(e.view, block, SQUARE, null)).toBeTruthy();
    // (The line at the end is the callout's own: one ending the note gets one.)
    expect(e.text()).toBe(`${a}\n\n${b}\n`);
  });

  it("a write the editor's guards turn down after a land: nothing happens — the saved answers stay, nothing taken back", () => {
    // Any guard: here one that turns down every write of the window after its land.
    let refusing = false;
    const refuse = EditorState.transactionFilter.of((tr) => (refusing && tr.isUserEvent("input.descartes") ? [] : tr));
    for (const close of [null, answers(["home", 6])]) {
      refusing = false;
      const e = withHistory(`top\n${SQUARE}\nbelow`, [refuse]);
      const w = openWindow(e);
      w.land(answers(["rent", 3]));
      refusing = true;
      const landed = e.text(), depth = undoDepth(e.state), count = e.updates.length;
      expect(w.done(close)).toBeNull();
      expect(e.text()).toBe(landed);
      expect(undoDepth(e.state)).toBe(depth);
      expect(e.updates.length).toBe(count);
    }
  });

  it("an outside change over the whole square (its save's step mapped away): the step below isn't taken back in its place", () => {
    const e = withHistory(`top\n${SQUARE}\nbelow`);
    e.run({ changes: { from: e.state.doc.length, insert: " typed" }, userEvent: "input.type" });
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    // A sync's one slice from "top" to "below", the square in it as it was.
    const doc = e.text(), end = doc.indexOf("below") + 5;
    e.run({ changes: { from: 1, to: end, insert: doc.slice(1, end).replace("op", "OP").replace("below", "BELOW") }, annotations: Transaction.addToHistory.of(false) });
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    expect(e.text()).toContain("- home — 6");
    expect(e.text()).toContain("BELOW typed");
  });

  // ── S4c: the fold doesn't move the caret or the scroll ──
  it("closed after a land: the caret stays where it is, and the scroll too (⌘Z's own scroll to its caret is overridden)", () => {
    const e = withHistory(`top\n${SQUARE}\nbelow and more`);
    const w = openWindow(e);
    e.run({ selection: { anchor: 1 } });
    w.land(answers(["rent", 3]));
    // Elsewhere meanwhile: the caret goes to the end (no step).
    e.run({ selection: { anchor: e.state.doc.length } });
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    expect(e.state.selection.main.head).toBe(e.state.doc.length);
    const last = e.updates[e.updates.length - 1];
    expect(last.some((tr) => tr.isUserEvent("undo"))).toBe(true);
    expect(scrollAfter(last)).toBe(SNAPSHOT_AT);
    // Delete square: the caret where the square was, the scroll as it was.
    const d = openWindow(e);
    d.land(answers(["rent", 3], ["home", 6], ["x", 1]));
    const [sq] = descartesBlocks(e.state);
    expect(d.done(null)).toBeTruthy();
    expect(e.state.selection.main.head).toBe(sq.from - 1);
    expect(scrollAfter(e.updates[e.updates.length - 1])).toBe(SNAPSHOT_AT);
  });

  // ── S4d: steps counted per land, not by ⌘Z's depth ──
  it("a long session (the history trimmed at its cap): still one ⌘Z step", () => {
    const e = withHistory(`top\n${SQUARE}\n`);
    for (let i = 0; i < 120; i++) e.run({ changes: { from: 0, insert: "x" }, annotations: isolateHistory.of("full") });
    const before = e.text();
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    w.land(answers(["rent", 3], ["home", 6]));
    expect(w.done(answers(["rent", 3], ["home", 6], ["job", 2]))).toBeTruthy();
    e.undo();
    expect(e.text()).toBe(before);
  });

  it("an edit by code right after a land, next to it, isn't joined to it nor taken back with it", () => {
    const e = withHistory(`top\n${SQUARE}\nbelow`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    const [sq] = descartesBlocks(e.state);
    // An anchor put in by code (no user event — the history would join it to the land).
    e.run({ changes: { from: sq.to + 1, insert: "^a1 " } });
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    expect(e.text()).toContain("^a1 below");
    e.undo();
    expect(e.text()).toContain("^a1 below");
    expect(e.text()).toContain("- rent — 3");
    expect(e.text()).not.toContain("- home — 6");
  });

  // ── S3: an outside change rewrites the open window's square ──
  it("an automation rewrites a link in the open window's square, nothing typed since its save: the window shows the new text and writes from it", () => {
    const linked = SQUARE.replace("- salary — 8", "- [[Plan]] — 8");
    const f = withHistory(`top\n${linked}\n`);
    const v = openWindow(f);
    const typed = squareOf(linked);
    typed.items[1].push({ text: "rent", score: 3 });
    v.land(typed);
    // The note moved; its links are rewritten on disk and pushed in.
    const pos = f.text().indexOf("[[Plan]]");
    const next = v.outside({ changes: { from: pos + 2, insert: "Projects/" } })!;
    expect(next.raw).toContain("[[Projects/Plan]]");
    expect(next.reseed).toEqual(squareOf(next.raw));
    const reseeded = v.live!;
    reseeded.items[2].push({ text: "time", score: 4 });
    expect(v.done(reseeded)).toBeTruthy();
    expect(f.text()).toContain("[[Projects/Plan]]");
    expect(f.text()).toContain("- time — 4");
    // ⌘Z: the window's step after the rewrite, then the saves before it on their own.
    f.undo();
    expect(f.text()).toContain("[[Projects/Plan]]");
    expect(f.text()).not.toContain("- time — 4");
  });

  // Q1: typed in meanwhile, the window kept its old square and Done wrote it back over the
  // rewrite — the link pointed at the note's old place again.
  it("typed in the window after its save, then an automation rewrites a link in its square: Done keeps the rewrite and the typing", () => {
    const linked = SQUARE.replace("- salary — 8", "- [[Plan]] — 8");
    const e = withHistory(`top\n${linked}\n`);
    const w = openWindow(e);
    const saved = squareOf(linked);
    saved.items[1].push({ text: "rent", score: 3 });
    w.land(saved); // flushSave before the move
    const typed = structuredClone(saved);
    typed.items[1].push({ text: "home", score: 6 });
    w.type(typed); // typed in the window meanwhile
    const at = e.text().indexOf("[[Plan]]");
    const moved = w.outside({ changes: { from: at + 2, insert: "Projects/" } })!;
    expect(moved.reseed).toBeTruthy();
    expect(w.clobbers).toBe(false);
    // The window opened anew on its typing, the rewrite in it.
    expect(w.live!.items[0]).toEqual([{ text: "[[Projects/Plan]]", score: 8 }]);
    expect(w.live!.items[1].map((i) => i.text)).toEqual(["rent", "home"]);
    expect(w.done(w.live)).toBeTruthy();
    expect(e.text()).toContain("- [[Projects/Plan]] — 8");
    expect(e.text()).toContain("- home — 6");
    expect(e.text()).not.toContain("[[Plan]]");
    // Typed over that very line too: no replay — the window keeps its text, and says so.
    const f = withHistory(`top\n${linked}\n`);
    const v = openWindow(f);
    v.land(saved);
    const over = structuredClone(saved);
    over.items[0][0].text = "[[Plan]] and more";
    v.type(over);
    const pos = f.text().indexOf("[[Plan]]");
    expect(v.outside({ changes: { from: pos + 2, insert: "Projects/" } })?.reseed).toBeUndefined();
    expect(v.clobbers).toBe(true);
    expect(v.done(over)).toBeTruthy();
    expect(f.text()).toContain("- [[Plan]] and more — 8");
  });

  it("an outside change replayed on the window's typing: a line changed, a line added, only spelling — or none where it was typed over", () => {
    const linked = SQUARE.replace("- salary — 8", "- [[Plan]] — 8");
    const live = squareOf(linked);
    live.items[1].push({ text: "home", score: 6 });
    live.decision = "move abroad";
    // A link rewritten in a line the window has as it was.
    const rewritten = replaySquare(linked, linked.replace("[[Plan]]", "[[Projects/Plan]]"), live)!;
    expect(rewritten.items[0]).toEqual([{ text: "[[Projects/Plan]]", score: 8 }]);
    expect(rewritten.items[1]).toEqual([{ text: "home", score: 6 }]);
    expect(rewritten.decision).toBe("move abroad");
    // An answer added from outside: after the line it followed.
    const added = replaySquare(linked, linked.replace("- [[Plan]] — 8", "- [[Plan]] — 8\n- money — 5"), live)!;
    expect(added.items[0]).toEqual([{ text: "[[Plan]]", score: 8 }, { text: "money", score: 5 }]);
    expect(added.items[1]).toEqual([{ text: "home", score: 6 }]);
    // A rating changed (and with it the result line, left out): just that answer.
    const rated = replaySquare(linked, linked.replace("- [[Plan]] — 8", "- [[Plan]] — 9").replace("for 8", "for 9"), live)!;
    expect(rated.items[0]).toEqual([{ text: "[[Plan]]", score: 9 }]);
    expect(rated.items[1]).toEqual([{ text: "home", score: 6 }]);
    // Only spelled otherwise (Obsidian's) and a result line of its own: the window's as it is.
    expect(replaySquare(linked, linked.replace("- [[Plan]] — 8", "* [[Plan]] (8)").replace("for 8", "for 9"), live)).toBe(live);
    // The decision changed outside and in the window: none.
    expect(replaySquare(linked, linked.replace("move", "stay"), live)).toBeNull();
    // A line that's twice in the window: none (no telling which).
    const twice = structuredClone(live);
    twice.items[3].push({ text: "[[Plan]]", score: 8 });
    expect(replaySquare(linked, linked.replace("[[Plan]]", "[[Projects/Plan]]"), twice)).toBeNull();
  });

  it("the window rebased, then saved again: only the save after it folds — ⌘Z keeps the rewrite", () => {
    const linked = SQUARE.replace("- salary — 8", "- [[Plan]] — 8");
    const e = withHistory(`top\n${linked}\n`);
    const w = openWindow(e);
    w.land(squareOf(linked.replace("- [[Plan]] — 8", "- [[Plan]] — 8\n- rent — 3")));
    const pos = e.text().indexOf("[[Plan]]");
    const moved = w.outside({ changes: { from: pos + 2, insert: "Projects/" } })!;
    const more = squareOf(moved.raw);
    more.items[1].push({ text: "home", score: 6 });
    w.land(more);
    more.items[1].push({ text: "job", score: 1 });
    expect(w.done(more)).toBeTruthy();
    e.undo();
    expect(e.text()).toBe(`top\n${moved.raw}\n`);
  });

  it("two windows in a row on two squares: a ⌘Z step each", () => {
    const two = SQUARE.replace("salary", "job");
    const e = withHistory(`top\n${SQUARE}\n\n${two}\n`);
    const start = e.text();
    const a = openWindow(e, 0);
    a.land(answers(["rent", 3]));
    a.done(answers(["rent", 3], ["home", 6]));
    const afterA = e.text();
    const b = openWindow(e, 1);
    const sq = squareOf(two);
    sq.items[2].push({ text: "x", score: 1 });
    b.land(sq);
    sq.items[2].push({ text: "y", score: 2 });
    b.done(sq);
    e.undo();
    expect(e.text()).toBe(afterA);
    e.undo();
    expect(e.text()).toBe(start);
  });

  it("what the open window's square became in an outside change", () => {
    const two = SQUARE.replace("salary", "job");
    const e = withHistory(`top [[A]]\n${SQUARE}\n${two}\n`);
    const apply = (spec: TransactionSpec) => { const tr = e.state.update(spec); e.view.dispatch(tr); return tr; };
    // Text above it: it moved, its text the same.
    const [first] = descartesBlocks(e.state);
    expect(squareAfter(apply({ changes: { from: 0, insert: "a" } }), first, SQUARE)).toEqual({ block: descartesBlocks(e.state)[0], raw: SQUARE });
    // Inside the second one: that one, with its new text.
    const s2 = descartesBlocks(e.state)[1];
    const at = s2.from + two.indexOf("job");
    expect(squareAfter(apply({ changes: { from: at, to: at + 3, insert: "pay" } }), s2, two))
      .toEqual({ block: descartesBlocks(e.state)[1], raw: two.replace("job", "pay") });
    // One change running from a link above into the square (links rewritten across the note).
    const doc = e.text(), link = doc.indexOf("[[A]]"), inner = doc.indexOf("salary");
    const [now] = descartesBlocks(e.state);
    const wide = apply({ changes: { from: link + 2, to: inner + 6, insert: "B]]" + doc.slice(link + 5, inner) + "wage" } });
    expect(squareAfter(wide, now, SQUARE)?.raw).toBe(SQUARE.replace("salary", "wage"));
    // Taken away, the next square now starting where it started: that one isn't it.
    const [s1] = descartesBlocks(e.state);
    const raw1 = e.state.doc.sliceString(s1.from, s1.to);
    expect(squareAfter(apply({ changes: { from: s1.from, to: s1.to + 1 } }), s1, raw1)).toBeNull();
    expect(descartesBlocks(e.state)[0].from).toBe(s1.from);
  });

  // Q2: found again by its place only when its text hadn't changed — two alike squares and
  // text changed above them, the write went into the first.
  it("two alike squares: the second one followed through changes above them — not taken for the first", () => {
    const e = withHistory(`top\n${SQUARE}\n\n${SQUARE}\n`);
    const apply = (spec: TransactionSpec) => { const tr = e.state.update(spec); e.view.dispatch(tr); return tr; };
    const [, second] = descartesBlocks(e.state);
    expect(squareAfter(apply({ changes: { from: 0, insert: "more " } }), second, SQUARE)?.block).toEqual(descartesBlocks(e.state)[1]);
    // Run over by a change with text of its own, the square in it as it was: by its text.
    const doc = e.text(), [, s] = descartesBlocks(e.state);
    const over = apply({ changes: { from: s.from - 1, to: doc.length, insert: `\nx\n${SQUARE}\ny\n` } });
    expect(squareAfter(over, s, SQUARE)?.block).toEqual(descartesBlocks(e.state)[1]);
  });

  it("two alike squares, the window on the second: text changing above both (a sync, an edit by code) — Done writes the second", () => {
    const e = withHistory(`---\na: 1\n---\n${SQUARE}\n\n${SQUARE}\n`);
    const w = openWindow(e, 1);
    expect(w.outside({ changes: { from: 4, insert: "bb: 2\n" } })).toBeNull(); // the YAML grew: nothing for the window
    // An edit by code that isn't let in as outside text (a mark taken away elsewhere).
    e.run({ changes: { from: 4, insert: "c: 3\n" }, annotations: Transaction.addToHistory.of(false) });
    expect(w.done(answers(["rent", 3]))).toBeTruthy();
    const [a, b] = descartesBlocks(e.state);
    expect(e.state.doc.sliceString(a.from, a.to)).toBe(SQUARE);
    expect(e.state.doc.sliceString(b.from, b.to)).toContain("- rent — 3");
    // Text taken out above: the same.
    const f = withHistory(`top line\n${SQUARE}\n\n${SQUARE}\n`);
    const v = openWindow(f, 1);
    v.land(answers(["rent", 3]));
    v.outside({ changes: { from: 0, to: 9 } });
    expect(v.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    const [c, d] = descartesBlocks(f.state);
    expect(f.state.doc.sliceString(c.from, c.to)).toBe(SQUARE);
    expect(f.state.doc.sliceString(d.from, d.to)).toContain("- home — 6");
    // Its saves still fold into one ⌘Z step.
    f.undo();
    expect(f.text()).toBe(`${SQUARE}\n\n${SQUARE}\n`);
  });

  it("a third alike square put in above the two from outside: the window's, now the third, gets the write", () => {
    const e = withHistory(`top\n${SQUARE}\n\n${SQUARE}\n`);
    const w = openWindow(e, 1);
    w.outside({ changes: outsideChanges(e.state, `${SQUARE}\n${e.text()}`) });
    expect(e.squares()).toBe(3);
    expect(w.done(answers(["rent", 3]))).toBeTruthy();
    expect(descartesBlocks(e.state).map((b) => e.state.doc.sliceString(b.from, b.to).includes("rent"))).toEqual([false, false, true]);
  });

  it("the open window's square taken away by a sync, one alike left: Done writes nothing (not into the other)", () => {
    const e = withHistory(`top\n${SQUARE}\n\n${SQUARE}\n`);
    const w = openWindow(e, 0);
    const [s1] = descartesBlocks(e.state);
    w.outside({ changes: { from: s1.from, to: s1.to + 2 } });
    expect(e.squares()).toBe(1);
    expect(w.done(answers(["rent", 3]))).toBeNull();
    expect(e.text()).toBe(`top\n${SQUARE}\n`);
  });

  // Q7: a sync took the open window's square away and rewrote the next one in the same
  // change — that one, the only square left inside it, was taken for the window's, and a
  // save or Done wrote the window's typing over it.
  it("a sync taking the open window's square away and rewriting the next one, lines around both changed: nothing is written over that one", () => {
    const other = SQUARE.replace("move", "stay").replace("- salary — 8", "- [[Plan]] — 8");
    const e = withHistory(`top\n${SQUARE}\n\n${other}\nend`);
    const w = openWindow(e, 0);
    const typed = answers(["rent", 3]);
    w.type(typed);
    const synced = `TOP\n${other.replace("[[Plan]]", "[[Projects/Plan]]")}\nEND`;
    const changes = outsideChanges(e.state, synced);
    expect(changes.length).toBe(1); // one piece over both squares
    expect(w.outside({ changes })).toBeNull();
    ensureSyntaxTree(e.state, e.state.doc.length, 5000);
    expect(w.live).toEqual(typed);
    expect(w.clobbers).toBe(false);
    // Neither the next background save nor Done finds the window's square.
    expect(writeDescartes(e.view, descartesBlocks(e.state)[0], SQUARE, typed, true)).toBeNull();
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeNull();
    expect(e.text()).toBe(synced);
    // A square alike the window's above, out of that change: not that one either.
    const g = withHistory(`${SQUARE}\n\nmid\n${SQUARE}\n\n${other}\nend`);
    const u = openWindow(g, 1);
    u.type(typed);
    const gone = `${SQUARE}\n\nMID\n${other.replace("[[Plan]]", "[[Projects/Plan]]")}\nEND`;
    expect(u.outside({ changes: outsideChanges(g.state, gone) })).toBeNull();
    ensureSyntaxTree(g.state, g.state.doc.length, 5000);
    expect(u.done(answers(["rent", 3], ["home", 6]))).toBeNull();
    expect(g.text()).toBe(gone);
    // Squares gone, the window's still in that change as it was: that one, by its text.
    const f = withHistory(`top\n${other}\n\n${SQUARE}\nend`);
    const v = openWindow(f, 1);
    v.type(typed);
    const kept = `TOP\n${SQUARE}\nEND`;
    expect(v.outside({ changes: { from: 0, to: f.state.doc.length, insert: kept } })?.block).toEqual(descartesBlocks(f.state)[0]);
    ensureSyntaxTree(f.state, f.state.doc.length, 5000);
    expect(v.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    expect(f.text()).toContain("- home — 6");
    expect(f.squares()).toBe(1);
  });

  // Q8: links rewritten above, in the window's square, in the next one and below — one
  // change over both squares, neither reading as the window's did: none was taken, and
  // Done threw the window's typing away.
  it("links rewritten above, in the open window's square, in the next one and below (one change over both): the window follows its own square by its place among them", () => {
    const linked = SQUARE.replace("- salary — 8", "- [[Plan]] — 8");
    for (const which of [0, 1]) {
      const e = withHistory(`[[Plan]]\n${linked}\n\n${linked}\n[[Plan]]`);
      const w = openWindow(e, which);
      const typed = squareOf(linked);
      typed.items[1].push({ text: "home", score: 6 });
      w.type(typed);
      const changes = outsideChanges(e.state, e.text().replace(/\[\[Plan\]\]/g, "[[Projects/Plan]]"));
      expect(changes.length).toBe(1);
      const moved = w.outside({ changes });
      ensureSyntaxTree(e.state, e.state.doc.length, 5000);
      expect(moved?.block).toEqual(descartesBlocks(e.state)[which]);
      expect(w.clobbers).toBe(false);
      expect(w.live!.items[0]).toEqual([{ text: "[[Projects/Plan]]", score: 8 }]);
      expect(w.live!.items[1]).toEqual([{ text: "home", score: 6 }]);
      expect(w.done(w.live)).toBeTruthy();
      const texts = descartesBlocks(e.state).map((b) => e.state.doc.sliceString(b.from, b.to));
      expect(texts.map((s) => s.includes("- home — 6"))).toEqual([which === 0, which === 1]);
      expect(e.text()).not.toContain("[[Plan]]");
    }
  });

  // Q3: one slice from the line above to the line below mapped the saves' steps on the
  // square, unchanged, into bare insertions — ⌘Z glued the old square onto "below".
  it("a sync changing lines above and below the open window's square, not the square: one ⌘Z takes the window back, no copy glued on", () => {
    const e = withHistory(`top\n\n${SQUARE}\n\nbelow`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    const synced = e.text().replace("top", "TOP").replace("below", "BELOW");
    const changes = outsideChanges(e.state, synced);
    expect(changes.length).toBe(2);
    w.outside({ changes });
    expect(e.text()).toBe(synced);
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    e.undo();
    expect(e.text()).toBe(`TOP\n\n${SQUARE}\n\nBELOW`);
    expect(e.undo()).toBe(false);
    // A window before (a step of its own), this one with no save: ⌘Z ⌘Z leave no copy either.
    const f = withHistory(`top\n\n${SQUARE}\n\nbelow`);
    writeDescartes(f.view, descartesBlocks(f.state)[0], SQUARE, answers(["rent", 3]));
    const up = (s: string) => s.replace("top", "TOP").replace("below", "BELOW");
    const first = up(f.text());
    const v = openWindow(f);
    v.outside({ changes: outsideChanges(f.state, first) });
    expect(v.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    f.undo();
    expect(f.text()).toBe(first);
    f.undo();
    expect(f.text()).toBe(`TOP\n\n${SQUARE}\n\nBELOW`);
  });

  it("outside text as changes: the changed slice, cut around a square it leaves as it was", () => {
    const two = SQUARE.replace("salary", "job");
    const doc = `top\n${SQUARE}\nmid\n${two}\nend`;
    const e = withHistory(doc);
    const apply = (next: string) => {
      const changes = outsideChanges(e.state, next);
      expect(e.state.update({ changes }).state.doc.toString()).toBe(next);
      return changes;
    };
    // No square in between: just the slice.
    expect(apply(doc.replace("mid", "MID"))).toEqual([{ from: doc.indexOf("mid"), to: doc.indexOf("mid") + 3, insert: "MID" }]);
    // Both squares as they were: nothing of them in any change.
    const around = apply(doc.replace("top", "TOP").replace("mid", "MID").replace("end", "END"));
    expect(around.length).toBe(3);
    for (const b of descartesBlocks(e.state)) for (const c of around) expect(c.to <= b.from || c.from >= b.to).toBe(true);
    // The second one changed: it's in the change, the first one isn't.
    const changed = apply(doc.replace("top", "TOP").replace("- job", "- pay"));
    const [s1] = descartesBlocks(e.state);
    expect(changed.every((c) => c.to <= s1.from || c.from >= s1.to)).toBe(true);
    // A square gone, a square come, the note emptied: still the very text.
    apply(`top\n${two}\nend`);
    apply(`${SQUARE}\n${SQUARE}\n${doc}`);
    apply("");
  });

  // Q5: a callout ending the note gets its line after it in the save's own step.
  it("a note ending in a callout with no line after it: the save's step (that line in it) still folds into the window's one", () => {
    const callout = "<!-- callout #4c8dff --> T\nbody\n<!-- /callout -->";
    const e = withHistory(`top\n${SQUARE}\n${callout}`);
    const w = openWindow(e);
    w.land(answers(["rent", 3]));
    expect(e.text().endsWith("<!-- /callout -->\n")).toBe(true);
    expect(w.done(answers(["rent", 3], ["home", 6]))).toBeTruthy();
    e.undo();
    expect(e.text()).toBe(`top\n${SQUARE}\n${callout}`);
    // Closed back as it opened: the line goes with the save, no ⌘Z brings an answer back.
    const f = withHistory(`top\n${SQUARE}\n${callout}`);
    const v = openWindow(f);
    v.land(answers(["rent", 3]));
    expect(v.done(squareOf(SQUARE))).toBeTruthy();
    expect(f.text()).toBe(`top\n${SQUARE}\n${callout}`);
    f.undo();
    expect(f.text()).not.toContain("- rent — 3");
  });
});
