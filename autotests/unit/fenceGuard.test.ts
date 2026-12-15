import { describe, it, expect } from "vitest";
import { ChangeSet, EditorState, Text, type TransactionSpec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { fencesKept, fenceCaretTarget, planFenceBackspace, planEmptyBlockBackspace, planFenceExit, clipFenceEdit, planFenceTyping, planFenceLanguage, planFenceCloseTyped, isFenceLanguage, closedFences, fenceGuardExtension, drawnBlockKinds, type Fence } from "../../alt-text-editor/src/fenceGuard";

// Lines: 1 before, 2 ```js, 3 code one, 4 code two, 5 ```, 6 (empty), 7 after
const LINES = ["before", "```js", "code one", "code two", "```", "", "after"];
const doc = Text.of(LINES);
const F: Fence[] = [{ open: 2, close: 5 }];
const L = (n: number) => doc.line(n);
const kept = (spec: { from: number; to?: number; insert?: string }[]) => {
  const ch = ChangeSet.of(spec, doc.length);
  return fencesKept(doc, ch.apply(doc), F, ch);
};

describe("fencesKept — an edit can't change a code block's fences", () => {
  it("editing the code, or lines round the block, is fine", () => {
    expect(kept([{ from: L(3).to, insert: "x" }])).toBe(true);
    expect(kept([{ from: L(4).from, to: L(4).to + 1 }])).toBe(true); // ⌘⇧K on the last code line
    expect(kept([{ from: L(2).from, insert: "new line\n" }])).toBe(true);
    expect(kept([{ from: L(5).to, insert: "\nunder" }])).toBe(true);
    expect(kept([{ from: L(5).to, to: L(6).to }])).toBe(true); // the empty line under it goes
  });

  it("not a backtick less, nor a fence joined to a line, nor text put on one", () => {
    expect(kept([{ from: L(5).to - 1, to: L(5).to }])).toBe(false);
    expect(kept([{ from: L(4).to, to: L(4).to + 1 }])).toBe(false); // Delete at the end of the last code line
    expect(kept([{ from: L(5).to, to: L(6).to + 1 }])).toBe(false); // "after" joined up to the fence
    expect(kept([{ from: L(5).to, insert: "x" }])).toBe(false);
    expect(kept([{ from: L(2).from, insert: "x" }])).toBe(false);
  });

  it("both fences may go at once — not one of them", () => {
    expect(kept([{ from: L(2).from, to: L(5).to + 1 }])).toBe(true);
    expect(kept([{ from: L(4).from, to: L(5).to + 1 }])).toBe(false);
  });
});

describe("fenceCaretTarget — the caret stays off the fence lines", () => {
  it("↓ from the last code line goes past the block, ↑ from under it into the code", () => {
    expect(fenceCaretTarget(doc, F, L(5).from, L(4).to, false)).toBe(L(6).from);
    expect(fenceCaretTarget(doc, F, L(5).to, L(6).from, false)).toBe(L(4).to);
  });

  it("↑ from the first code line goes above the block, ↓ from above into the code", () => {
    expect(fenceCaretTarget(doc, F, L(2).to, L(3).from, false)).toBe(L(1).to);
    expect(fenceCaretTarget(doc, F, L(2).from, L(1).to, false)).toBe(L(3).from);
  });

  it("a click on a fence goes into the code; a block ending the note makes a line under it", () => {
    expect(fenceCaretTarget(doc, F, L(5).from, L(1).from, true)).toBe(L(4).to);
    const end = Text.of(["```", "x", "```"]);
    expect(fenceCaretTarget(end, [{ open: 1, close: 3 }], end.line(3).from, end.line(2).to, false)).toBe("pad");
    expect(fenceCaretTarget(doc, F, L(3).from, L(1).from, false)).toBeNull();
  });

  // The click below a block ending the note lands on its closing fence: it went to the
  // end of the code, and what was typed next became code.
  it("a click under a block that ends the note makes a line there, not a caret in the code", () => {
    const end = Text.of(["intro", "```js", "let a = 1;", "```"]);
    expect(fenceCaretTarget(end, [{ open: 2, close: 4 }], end.line(4).from, end.line(1).from, true)).toBe("pad");
  });

  // A drawing is one widget over its block: a caret in its code was drawn elsewhere, and
  // what was typed went there (the note's top).
  it("a drawn block's code is out of reach: the caret goes past it", () => {
    const d = Text.of(["above", "```excalidraw", "{}", "```", "below"]);
    const drawn: Fence[] = [{ open: 2, close: 4, drawn: true }];
    expect(fenceCaretTarget(d, drawn, d.line(4).to, d.line(5).from, false)).toBe(d.line(1).to); // ← from under it
    expect(fenceCaretTarget(d, drawn, d.line(2).from, d.line(1).to, false)).toBe(d.line(5).from); // → from above it
    const end = Text.of(["above", "```excalidraw", "{}", "```"]);
    expect(fenceCaretTarget(end, [{ open: 2, close: 4, drawn: true }], end.length, end.line(1).from, true)).toBe("pad");
  });
});

// A selection over one hidden fence was refused whole: Backspace, typing, paste and cut
// over it did nothing (⌘X copied and left the text, so a paste duplicated it).
describe("clipFenceEdit — the selected text goes, the fence stays", () => {
  const D = Text.of(["para one", "```js", "const a = 1;", "```", "after"]);
  const FF: Fence[] = [{ open: 2, close: 4 }];
  const clip = (from: number, to: number, insert = "") => {
    const r = clipFenceEdit(D, FF, ChangeSet.of([{ from, to, insert }], D.length));
    if (!r) return null;
    return { text: ChangeSet.of(r.changes, D.length).apply(D).toString(), caret: r.caret };
  };
  const at = (s: string) => D.toString().indexOf(s);

  it("from a paragraph into the code: both halves go, the opening fence stays", () => {
    expect(clip(at("one"), at("a = 1"))).toEqual({ text: "para \n```js\na = 1;\n```\nafter", caret: 5 });
  });

  it("typing over it puts the letter where the selection started", () => {
    expect(clip(at("one"), at("a = 1"), "X")).toEqual({ text: "para X\n```js\na = 1;\n```\nafter", caret: 6 });
  });

  it("from the code out past the closing fence", () => {
    expect(clip(at("= 1"), at("after") + 3)?.text).toBe("para one\n```js\nconst a \n```\ner");
  });

  it("an edit cutting into a fence's own text stays refused", () => {
    expect(clip(at("one"), at("```js") + 2)).toBeNull();
  });

  // Two blocks back to back share the line break between their fences: the second
  // fence's span started before the first one's end, and ChangeSet.of threw — out of
  // editGuard, a transaction filter.
  it("from one block into the next one right under it: both fences between stay", () => {
    const B = Text.of(["```js", "code a", "```", "```py", "code b", "```"]);
    const r = clipFenceEdit(B, [{ open: 1, close: 3 }, { open: 4, close: 6 }], ChangeSet.of([{ from: B.line(2).from + 2, to: B.line(5).from + 2 }], B.length));
    expect(r && ChangeSet.of(r.changes, B.length).apply(B).toString()).toBe("```js\nco\n```\n```py\nde b\n```");
    expect(r?.caret).toBe(B.line(2).from + 2);
  });
});

describe("planFenceBackspace — Backspace under a code block goes back into the code", () => {
  it("an empty line goes, the caret goes to the end of the code", () => {
    expect(planFenceBackspace(doc, F, L(6).from)).toEqual({ changes: { from: L(5).to, to: L(6).to }, caret: L(4).to });
  });

  it("a line with text stays; the caret goes there all the same", () => {
    const d = Text.of(["```", "code", "```", "text"]);
    expect(planFenceBackspace(d, [{ open: 1, close: 3 }], d.line(4).from)).toEqual({ changes: null, caret: d.line(2).to });
  });

  it("elsewhere it's an ordinary Backspace", () => {
    expect(planFenceBackspace(doc, F, L(7).from)).toBeNull();
    expect(planFenceBackspace(doc, F, L(3).from)).toBeNull();
  });

  it("under a drawn block: the empty line goes and the caret goes above it, never into it", () => {
    const d = Text.of(["above", "```excalidraw", "{}", "```", ""]);
    expect(planFenceBackspace(d, [{ open: 2, close: 4, drawn: true }], d.line(5).from)).toEqual({ changes: { from: d.line(4).to, to: d.line(5).to }, caret: d.line(1).to });
    // Nothing above it: the line stays, the caret too.
    const top = Text.of(["```excalidraw", "{}", "```", ""]);
    expect(planFenceBackspace(top, [{ open: 1, close: 3, drawn: true }], top.line(4).from)).toEqual({ changes: null, caret: top.line(4).from });
    // A line with text: an ordinary Backspace (it can't join the fence).
    const text = Text.of(["above", "```excalidraw", "{}", "```", "text"]);
    expect(planFenceBackspace(text, [{ open: 2, close: 4, drawn: true }], text.line(5).from)).toBeNull();
  });
});

describe("planFenceExit — the third Enter after the code leaves the block", () => {
  const apply = (d: Text, changes: { from: number; to?: number; insert?: string }[]) => {
    let out = d.toString();
    for (const c of [...changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + (c.insert ?? "") + out.slice(c.to ?? c.from);
    return out;
  };

  it("the two empty lines go, the caret goes on to a new line under the block", () => {
    const d = Text.of(["```", "code", "", "", "```", "after"]);
    const plan = planFenceExit(d, [{ open: 1, close: 5 }], d.line(4).from)!;
    const out = apply(d, plan.changes);
    expect(out).toBe("```\ncode\n```\n\nafter");
    expect(plan.caret).toBe("```\ncode\n```\n".length);
  });

  it("only there: one empty line at the end, or two in the middle, is an ordinary Enter", () => {
    const one = Text.of(["```", "code", "", "```"]);
    expect(planFenceExit(one, [{ open: 1, close: 4 }], one.line(3).from)).toBeNull();
    const mid = Text.of(["```", "", "", "code", "```"]);
    expect(planFenceExit(mid, [{ open: 1, close: 5 }], mid.line(3).from)).toBeNull();
  });
});

describe("planEmptyBlockBackspace", () => {
  const plan = (lines: string[], f: Fence, line: number, col = 0) => {
    const d = Text.of(lines);
    const p = planEmptyBlockBackspace(d, [f], d.line(line).from + col);
    return p && { text: d.replace(p.changes.from, p.changes.to, Text.of([""])).toString(), caret: p.caret };
  };
  it("removes an empty block, leaving an empty line with the caret", () => {
    expect(plan(["a", "```", "", "```", "b"], { open: 2, close: 4 }, 3)).toEqual({ text: "a\n\nb", caret: 2 });
  });
  it("removes a block of blank lines too", () => {
    expect(plan(["```js", "  ", "", "```"], { open: 1, close: 4 }, 2)?.text).toBe("");
  });
  it("leaves a block with code alone", () => {
    expect(plan(["```", "", "x", "```"], { open: 1, close: 4 }, 2)).toBeNull();
  });
  it("only acts on the first code line, at its start", () => {
    expect(plan(["```", "", "", "```"], { open: 1, close: 4 }, 3)).toBeNull();
    expect(plan(["```", "  ", "```"], { open: 1, close: 3 }, 2, 1)).toBeNull();
  });
  it("keeps a callout's mark", () => {
    expect(plan(["> [!note]", "> ```", "> ", "> ```"], { open: 2, close: 4 }, 3, 2)).toEqual({ text: "> [!note]\n> ", caret: 12 });
  });
});

// The third backtick made the block wherever it was typed: mid-sentence it split the line
// round an unclosed fence. Only alone on a line now — and closed at once: left open, the
// fence paired with the next block's below and broke that one.
describe("planFenceTyping — ``` alone on a line makes the block", () => {
  it("closes the block at once, the caret on its empty line", () => {
    expect(planFenceTyping("``", "", "\n")).toEqual({ insert: "`\n\n```", caret: 2 });
    expect(planFenceTyping("``", "  ", "\r\n")).toEqual({ insert: "`\r\n\r\n```", caret: 2 });
  });
  it("carries a callout's marks and an item's indent onto the block's lines", () => {
    expect(planFenceTyping("> ``", "", "\n")).toEqual({ insert: "`\n> \n> ```", caret: 4 });
    expect(planFenceTyping("  ``", "", "\n")).toEqual({ insert: "`\n  \n  ```", caret: 4 });
  });
  it("mid-line, with text after the caret, or a fourth backtick: just a backtick", () => {
    expect(planFenceTyping("say ``", "", "\n")).toBeNull();
    expect(planFenceTyping("``", "hi", "\n")).toBeNull();
    expect(planFenceTyping("```", "", "\n")).toBeNull();
    expect(planFenceTyping("- ``", "", "\n")).toBeNull();
  });
});

// The fence line is hidden: "```python" typed in one go put "python" on the first code line.
describe("planFenceLanguage — Enter on a just-typed block's first line", () => {
  it("the word goes up onto the fence as the block's language", () => {
    expect(planFenceLanguage("```", "python")).toEqual({ word: "python", prefix: 0 });
    expect(planFenceLanguage("> ```", "> c++")).toEqual({ word: "c++", prefix: 2 });
  });
  it("Enter right after the backticks: nothing to move", () => {
    expect(planFenceLanguage("```", "")).toEqual({ word: "", prefix: 0 });
  });
  it("more than a word is code, and a fence with a language keeps it", () => {
    expect(planFenceLanguage("```", "print 1")).toBeNull();
    expect(planFenceLanguage("```js", "python")).toBeNull();
    expect(planFenceLanguage("> ```", "python")).toBeNull();
  });
  // Any one word went up: a first line "ls" or "make" vanished onto the hidden fence.
  it("only a language: a one-word first line that isn't one stays code", () => {
    for (const w of ["ls", "pwd", "make", "exit", "42", "hello"]) expect(planFenceLanguage("```", w)).toBeNull();
    for (const w of ["py", "TS", "bash", "yaml", "mermaid", "text"]) expect(planFenceLanguage("```", w)?.word).toBe(w);
    expect(isFenceLanguage("Python")).toBe(true);
    expect(isFenceLanguage("node_modules")).toBe(false);
  });
  // Every extension CodeMirror knows was taken: "build", "spec", "for" or "1" went up onto
  // the hidden fence; and common info words weren't, so their kind was lost.
  it("not every file extension, nor one letter but C and R; common info words are", () => {
    for (const w of ["build", "spec", "patch", "map", "in", "for", "1", "e", "s", "v", "q"]) expect(isFenceLanguage(w)).toBe(false);
    for (const w of ["c", "r", "go", "diff", "rs", "kt", "console", "shell-session", "makefile", "csv", "graphql", "svelte", "jsonc", "hcl", "bat", "pwsh"]) expect(isFenceLanguage(w)).toBe(true);
  });
});

// The closing ``` typed by habit in a block that was closed when it was made: as text it
// closed the block there, and the real closing fence below opened one that turned the rest
// of the note into code.
describe("planFenceCloseTyped — ``` typed at the end of a closed block leaves it", () => {
  const plan = (lines: string[], f: Fence, line: number) => {
    const d = Text.of(lines);
    const pos = d.line(line).to;
    const p = planFenceCloseTyped(d, [f], pos, "\n");
    if (!p) return null;
    const out = ChangeSet.of(p.changes, d.length).apply(d).toString();
    return out.slice(0, p.caret) + "|" + out.slice(p.caret);
  };
  it("the line goes, the caret goes on a new line under the block", () => {
    expect(plan(["```", "code", "``", "```"], { open: 1, close: 4 }, 3)).toBe("```\ncode\n```\n|");
    expect(plan(["```", "code", "``", "", "```", "next"], { open: 1, close: 5 }, 3)).toBe("```\ncode\n```\n|\nnext");
  });
  it("an empty line under the block is the one", () => {
    expect(plan(["```js", "code", "``", "```", "", "# Next"], { open: 1, close: 4 }, 3)).toBe("```js\ncode\n```\n|\n# Next");
  });
  it("in a callout the caret stays in it", () => {
    expect(plan(["> ```", "> code", "> ``", "> ```"], { open: 1, close: 4 }, 3)).toBe("> ```\n> code\n> ```\n> |");
    expect(plan(["> ```", "> code", "> ``", "> ```", ">"], { open: 1, close: 4 }, 3)).toBe("> ```\n> code\n> ```\n> |");
  });
  it("just a backtick with code under it, or in a ```` or ~~~ block, where ``` is code", () => {
    expect(plan(["```", "a", "``", "b", "```"], { open: 1, close: 5 }, 3)).toBeNull();
    expect(plan(["````", "a", "``", "````"], { open: 1, close: 4 }, 3)).toBeNull();
    expect(plan(["~~~", "a", "``", "~~~"], { open: 1, close: 4 }, 3)).toBeNull();
    expect(plan(["```", "a", "x``", "```"], { open: 1, close: 4 }, 3)).toBeNull();
  });
  // Enter keeps a code line's indent: after "  sub: 1" the habit ``` came indented, wasn't
  // taken, and as text closed the block there all the same.
  it("indented up to three columns past the closing fence, as CommonMark closes it", () => {
    expect(plan(["```yaml", "key:", "  sub: 1", "  ``", "```", "", "# Next"], { open: 1, close: 5 }, 4)).toBe("```yaml\nkey:\n  sub: 1\n```\n|\n# Next");
    expect(plan(["```", "a", "   ``", "```"], { open: 1, close: 4 }, 3)).toBe("```\na\n```\n|");
    expect(plan(["- item", "  ```", "  a", "    ``", "  ```"], { open: 2, close: 5 }, 4)).toBe("- item\n  ```\n  a\n  ```\n  |");
    // Four columns in it's code, and so is the backtick.
    expect(plan(["```", "a", "    ``", "```"], { open: 1, close: 4 }, 3)).toBeNull();
    expect(plan(["> ```", "> a", "``", "> ```"], { open: 1, close: 4 }, 3)).toBeNull();
  });
  // "```js", Enter, "```": the cut took the block's only line, and a block without one is
  // stepped over — nothing could be typed in it.
  it("typed right under the opening fence: one empty code line stays", () => {
    expect(plan(["```js", "``", "```"], { open: 1, close: 3 }, 2)).toBe("```js\n\n```\n|");
    expect(plan(["> ```js", "> ``", "", "> ```"].map((l) => l || ">"), { open: 1, close: 4 }, 2)).toBe("> ```js\n> \n> ```\n> |");
  });
});

// The fence guard on a real state, typed into through a stand-in for the view: its input
// handlers, then its keys, as CodeMirror runs them.
describe("fence guard on the editor's state", () => {
  const exts = [markdown({ base: markdownLanguage }), fenceGuardExtension];
  const parse = (s: EditorState) => { ensureSyntaxTree(s, s.doc.length, 5000); return s.update({}).state; };
  /** `|` marks the caret. */
  const open = (src: string, extensions = exts) => {
    const s = EditorState.create({ doc: src.replace("|", ""), selection: { anchor: Math.max(0, src.indexOf("|")) }, extensions });
    const view = { state: parse(s), composing: false, dispatch(spec: TransactionSpec) { view.state = parse(view.state.update(spec).state); } };
    return view as unknown as EditorView & { state: EditorState };
  };
  /** With "excalidraw" drawn in place of its text, as the editor's renderers make it. */
  const drawing = [...exts, drawnBlockKinds.of(() => new Set(["excalidraw"]))];
  const shown = (v: { state: EditorState }) => { const d = v.state.doc.toString(), h = v.state.selection.main.head; return d.slice(0, h) + "|" + d.slice(h); };
  const type = (v: EditorView, text: string) => {
    for (const ch of text) {
      const at = v.state.selection.main.head;
      const handled = v.state.facet(EditorView.inputHandler).some((h) => h(v, at, at, ch, () => v.state.update({ changes: { from: at, insert: ch } })));
      if (!handled) v.dispatch({ changes: { from: at, insert: ch }, selection: { anchor: at + 1 }, userEvent: "input.type" });
    }
  };
  const press = (v: EditorView, key: string) => {
    for (const map of v.state.facet(keymap)) for (const b of map) if (b.key === key && b.run?.(v)) return true;
    return false;
  };
  const click = (v: EditorView, pos: number) => v.dispatch({ selection: { anchor: pos }, userEvent: "select.pointer" });

  it("a selection from one block into the next right under it: deleted, not thrown", () => {
    const v = open("```js\ncode a\n```\n```py\ncode b\n```");
    const from = v.state.doc.line(2).from + 2, to = v.state.doc.line(5).from + 2;
    expect(() => v.dispatch({ changes: { from, to }, userEvent: "delete.backward" })).not.toThrow();
    expect(v.state.doc.toString()).toBe("```js\nco\n```\n```py\nde b\n```");
  });

  // Clipped, Insert Code Block over a selection crossing a fence copied the old fence's
  // text into the new block: a command rewriting the selection is refused, as before.
  it("typing over a selection across a fence is clipped; a command rewriting it is refused", () => {
    const doc = "para one\n```js\nconst a = 1;\n```\nafter";
    const v = open(doc);
    const from = doc.indexOf("one"), to = doc.indexOf("a = 1");
    v.dispatch({ changes: { from: from - 1, to, insert: "\n```\none\n```js\nconst \n```\n" }, userEvent: "input" });
    expect(v.state.doc.toString()).toBe(doc);
    v.dispatch({ changes: { from, to, insert: "X" }, userEvent: "input.type" });
    expect(v.state.doc.toString()).toBe("para X\n```js\na = 1;\n```\nafter");
  });

  it("``` + a language + Enter: the language goes onto the fence", () => {
    const v = open("intro\n|");
    type(v, "```python");
    expect(shown(v)).toBe("intro\n```\npython|\n```");
    expect(press(v, "Enter")).toBe(true);
    expect(shown(v)).toBe("intro\n```python\n|\n```");
  });

  it("a word that isn't a language, or Enter after a caret move, is just Enter", () => {
    const v = open("|");
    type(v, "```ls");
    press(v, "Enter");
    expect(v.state.doc.toString()).not.toContain("```ls");
    const w = open("|\nafter");
    type(w, "```js");
    w.dispatch({ selection: { anchor: w.state.doc.length }, userEvent: "select" });
    w.dispatch({ selection: { anchor: w.state.doc.line(2).to }, userEvent: "select" });
    press(w, "Enter");
    expect(w.state.doc.line(1).text).toBe("```");
    // Kept while the caret stays on the block's first line.
    const k = open("|\nafter");
    type(k, "```js");
    k.dispatch({ selection: { anchor: k.state.doc.line(2).from }, userEvent: "select" });
    k.dispatch({ selection: { anchor: k.state.doc.line(2).to }, userEvent: "select" });
    press(k, "Enter");
    expect(k.state.doc.line(1).text).toBe("```js");
  });

  it("``` + Enter: the caret is in the block already, Enter adds nothing", () => {
    const v = open("|");
    type(v, "```");
    expect(press(v, "Enter")).toBe(true);
    expect(shown(v)).toBe("```\n|\n```");
  });

  it("in a callout the language goes up and the block stays in it", () => {
    const v = open("> [!note]\n> |");
    type(v, "```js");
    press(v, "Enter");
    expect(shown(v)).toBe("> [!note]\n> ```js\n> |\n> ```");
  });

  it("the closing ``` typed by habit leaves the block, the rest of the note stays text", () => {
    const v = open("|\n\n# Next section\ntext");
    type(v, "```");
    type(v, "code");
    // "code" isn't a language: no key here takes Enter, CodeMirror's own makes a code line.
    expect(press(v, "Enter")).toBe(false);
    const at = v.state.selection.main.head;
    v.dispatch({ changes: { from: at, insert: "\n" }, selection: { anchor: at + 1 }, userEvent: "input" });
    expect(shown(v)).toBe("```\ncode\n|\n```\n\n# Next section\ntext");
    type(v, "```");
    expect(shown(v)).toBe("```\ncode\n```\n|\n# Next section\ntext");
    expect(closedFences(v.state)).toEqual([{ open: 1, close: 3 }]);
    type(v, "more");
    expect(v.state.doc.toString()).toBe("```\ncode\n```\nmore\n# Next section\ntext");
  });

  // A click under a block that ends the note made the line under it at once: the note
  // changed — saved, journaled, on-save automations run — for a click.
  it("a click under a block ending the note writes nothing; what's typed goes under it", () => {
    const doc = "intro\n```js\nlet a = 1;\n```";
    const v = open(doc);
    click(v, doc.length);
    expect(v.state.doc.toString()).toBe(doc);
    expect(shown(v)).toBe("intro\n```js\nlet a = 1;|\n```");
    type(v, "next");
    expect(shown(v)).toBe("intro\n```js\nlet a = 1;\n```\nnext|");
  });

  it("Enter there makes the line; a paste goes there too", () => {
    const doc = "intro\n```js\nlet a = 1;\n```";
    const v = open(doc);
    click(v, doc.length);
    expect(press(v, "Enter")).toBe(true);
    expect(shown(v)).toBe(doc + "\n|");
    const w = open(doc);
    click(w, doc.length);
    const at = w.state.selection.main.head;
    w.dispatch({ changes: { from: at, insert: "a\nb" }, selection: { anchor: at + 3 }, userEvent: "input.paste" });
    expect(shown(w)).toBe(doc + "\na\nb|");
  });

  it("moved off after the click, the caret types into the code as drawn", () => {
    const doc = "intro\n```js\nlet a = 1;\n```";
    const v = open(doc);
    click(v, doc.length);
    const at = v.state.selection.main.head;
    v.dispatch({ selection: { anchor: at - 1 }, userEvent: "select" });
    type(v, "0");
    expect(v.state.doc.toString()).toBe("intro\n```js\nlet a = 10;\n```");
  });

  it("↓ at the note's edge still makes the line at once", () => {
    const doc = "intro\n```js\nlet a = 1;\n```";
    const v = open(doc);
    v.dispatch({ selection: { anchor: doc.indexOf(";") + 1 } });
    v.dispatch({ selection: { anchor: doc.length }, userEvent: "select" });
    expect(shown(v)).toBe(doc + "\n|");
  });

  // Parked in a drawing's code, the caret was drawn before the widget: typed text went to
  // the note's top.
  it("a click under a drawing that ends the note makes the line under it at once", () => {
    const doc = "intro\n```excalidraw\n{\"a\":1}\n```";
    const v = open(doc, drawing);
    expect(closedFences(v.state)).toEqual([{ open: 2, close: 4, drawn: true }]);
    click(v, doc.length);
    expect(shown(v)).toBe(doc + "\n|");
    // Backspace there takes the line and goes above the drawing, not into it.
    expect(press(v, "Backspace")).toBe(true);
    expect(shown(v)).toBe("intro|\n```excalidraw\n{\"a\":1}\n```");
  });

  it("```excalidraw + Enter: the drawing, the caret under it", () => {
    const v = open("intro\n|", drawing);
    type(v, "```excalidraw");
    expect(press(v, "Enter")).toBe(true);
    expect(shown(v)).toBe("intro\n```excalidraw\n\n```\n|");
    const w = open("intro\n|\n\nafter", drawing);
    type(w, "```excalidraw");
    press(w, "Enter");
    expect(shown(w)).toBe("intro\n```excalidraw\n\n```\n|\nafter");
  });

  // The first click parked the caret and wrote nothing, so the second one's word was the
  // hidden fence's backticks: typed over, they were refused, and nothing showed.
  it("a double or triple click under a block ending the note: typing goes under it", () => {
    const doc = "intro\n```js\nlet a = 1;\n```";
    for (const anchor of [doc.length - 3, doc.lastIndexOf("\n") + 1]) {
      const v = open(doc);
      click(v, doc.length);
      v.dispatch({ selection: { anchor, head: doc.length }, userEvent: "select.pointer" });
      expect(shown(v)).toBe("intro\n```js\nlet a = 1;|\n```");
      type(v, "Q");
      expect(shown(v)).toBe(doc + "\nQ|");
    }
    // A selection in the code is left as it is.
    const w = open(doc);
    w.dispatch({ selection: { anchor: doc.indexOf("let"), head: doc.indexOf(" =") }, userEvent: "select.pointer" });
    expect(w.state.selection.main.empty).toBe(false);
  });

  // The block ``` had just made kept its claim on Enter: Enter after the click did nothing.
  it("``` typed at the note's end, a click under it, Enter: the line under the block", () => {
    const v = open("intro\n|");
    type(v, "```");
    click(v, v.state.doc.length);
    expect(press(v, "Enter")).toBe(true);
    expect(shown(v)).toBe("intro\n```\n\n```\n|");
  });

  // ⌘C with nothing selected copies the line; ⌘V puts it above the caret's line — the
  // code's last line, so it went into the code.
  it("a whole line pasted after the click goes under the block", () => {
    const doc = "intro\n```js\nlet a = 1;\n```";
    const v = open(doc);
    click(v, doc.length);
    const at = v.state.selection.main.head;
    v.dispatch({ changes: { from: v.state.doc.lineAt(at).from, insert: "copied line\n" }, selection: { anchor: at + 12 }, userEvent: "input.paste" });
    expect(shown(v)).toBe(doc + "\ncopied line\n|");
  });

  it("``` + Enter + ``` keeps one empty code line to type in", () => {
    const v = open("intro\n|");
    type(v, "```js");
    press(v, "Enter");
    type(v, "```");
    expect(shown(v)).toBe("intro\n```js\n\n```\n|");
    expect(closedFences(v.state)).toEqual([{ open: 2, close: 4 }]);
  });

  it("an indented ``` typed by habit leaves the block; the heading under it stays text", () => {
    const v = open("```yaml\nkey:\n  sub: 1\n  |\n```\n\n# Next\ntext");
    type(v, "```");
    expect(shown(v)).toBe("```yaml\nkey:\n  sub: 1\n```\n|\n# Next\ntext");
    expect(closedFences(v.state)).toEqual([{ open: 1, close: 4 }]);
  });

  // A dead-key backtick comes as marked text; the IME's commit then added a stray one.
  it("mid-composition the third backtick is just a backtick", () => {
    const v = open("intro\n``|");
    (v as unknown as { composing: boolean }).composing = true;
    type(v, "`");
    expect(shown(v)).toBe("intro\n```|");
  });
});
