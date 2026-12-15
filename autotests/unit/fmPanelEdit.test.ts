import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { codeFolding, foldEffect, foldedRanges } from "@codemirror/language";
import { changedSlice, fmFieldEdit, fmPanelEdit, setFmField, yamlBlock } from "../../alt-text-editor/src/editorUtils";

describe("changedSlice", () => {
  const apply = (prev: string, c: { from: number; to: number; insert: string }) =>
    prev.slice(0, c.from) + c.insert + prev.slice(c.to);

  it("covers only the differing middle", () => {
    expect(changedSlice("status: todo\nbody", "status: done\nbody")).toEqual({ from: 8, to: 12, insert: "done" });
  });

  it("never lets the prefix and the suffix overlap on repeated characters", () => {
    expect(changedSlice("aaa", "aaaa")).toEqual({ from: 3, to: 3, insert: "a" });
    expect(changedSlice("aaaa", "aa")).toEqual({ from: 2, to: 4, insert: "" });
  });

  it("is an empty change for equal texts", () => {
    expect(changedSlice("abc", "abc")).toEqual({ from: 3, to: 3, insert: "" });
  });

  it("turns the old text into the new one", () => {
    const pairs: [string, string][] = [
      ["", "x"], ["x", ""], ["abc", "xbc"], ["abc", "abx"], ["ab\ncd", "ab\n\ncd"],
      ["---\ntags:\n  - a\n---\nbody", "---\ntags: x\n---\nbody"], ["😀a", "😃a"],
    ];
    for (const [a, b] of pairs) expect(apply(a, changedSlice(a, b))).toBe(b);
  });
});

// The real CodeMirror fold machinery, headless (as in lineOpsFolds.test.ts).
const DOC = [
  "---", "status: todo", "due: 2026-10-20", "tags:", "  - a", "  - b", "---", "",
  "# Folds", "- parent one", "  - child 1", "  - child 2", "- parent two", "  - child 3", "", "Text B.",
];

/** Folds given as [head, last] line indexes; the caret goes on `caretLine` before or after folding. */
const build = (folds: [number, number][], caretLine: number, caretFirst = false) => {
  let s = EditorState.create({ doc: DOC.join("\n"), extensions: [codeFolding()] });
  const caret = () => { s = s.update({ selection: { anchor: s.doc.line(caretLine + 1).from } }).state; };
  if (caretFirst) caret();
  s = s.update({
    effects: folds.map(([h, e]) => foldEffect.of({ from: s.doc.line(h + 1).to, to: s.doc.line(e + 1).to })),
  }).state;
  if (!caretFirst) caret();
  return s;
};

const foldLines = (state: EditorState) => {
  const out: [number, number][] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    out.push([state.doc.lineAt(from).number - 1, state.doc.lineAt(to).number - 1]);
  });
  return out;
};

const edit = (state: EditorState, key: string, value: string) => {
  const spec = fmFieldEdit(state, key, value);
  expect(spec).not.toBeNull();
  return state.update(spec!).state;
};

const caretText = (s: EditorState) => s.doc.lineAt(s.selection.main.head).text;

describe("fmFieldEdit (YAML panel) keeps collapsed sections and the caret", () => {
  it("a whole-document replace — the old way — unfolded everything", () => {
    const s = build([[9, 11], [12, 13]], 15);
    const next = setFmField(s.doc.toString(), "status", "doing");
    expect(foldLines(s.update({ changes: { from: 0, to: s.doc.length, insert: next } }).state)).toEqual([]);
  });

  it("changing a value keeps every fold and the caret's line", () => {
    const s = edit(build([[9, 11], [12, 13]], 15), "status", "doing");
    expect(s.doc.line(2).text).toBe("status: doing");
    expect(foldLines(s)).toEqual([[9, 11], [12, 13]]);
    expect(caretText(s)).toBe("Text B.");
  });

  it("follows the lines down when the YAML gains a key", () => {
    const s = edit(build([[9, 11], [12, 13]], 15), "owner", "me");
    expect(s.doc.line(7).text).toBe("owner: me");
    expect(foldLines(s)).toEqual([[10, 12], [13, 14]]);
    expect(caretText(s)).toBe("Text B.");
  });

  it("follows the lines up when a list value becomes one line", () => {
    const s = edit(build([[9, 11], [12, 13]], 15), "tags", "x");
    expect(s.doc.toString().startsWith("---\nstatus: todo\ndue: 2026-10-20\ntags: x\n---\n")).toBe(true);
    expect(foldLines(s)).toEqual([[7, 9], [10, 11]]);
  });

  it("does not spring open the fold the caret sits in", () => {
    const s = build([[9, 11]], 10, true); // caret on "child 1", then the parent folded over it
    expect(foldLines(s)).toEqual([[9, 11]]);
    expect(foldLines(edit(s, "status", "done"))).toEqual([[9, 11]]);
  });

  it("puts a caret left inside the YAML below it", () => {
    const s = edit(build([[9, 11]], 0), "status", "done");
    expect(s.doc.lineAt(s.selection.main.head).number - 1).toBe(7);
    expect(foldLines(s)).toEqual([[9, 11]]);
  });

  it("is null when the value is already there", () => {
    expect(fmFieldEdit(build([], 15), "status", "todo")).toBeNull();
  });

  it("marks the edit as the panel's own, so the panel doesn't read it back", () => {
    const s = build([], 15);
    expect(s.update(fmFieldEdit(s, "status", "a ")!).annotation(fmPanelEdit)).toBe(true);
  });
});

describe("yamlBlock", () => {
  it("is the block with both fences", () => {
    expect(yamlBlock("---\na: 1\n---\nbody")).toBe("---\na: 1\n---\n");
  });

  it("is empty without YAML", () => {
    expect(yamlBlock("# Title\n---\n")).toBe("");
  });

  it("tells a body edit from a YAML edit", () => {
    const doc = "---\nstatus: todo\n---\nbody";
    expect(yamlBlock(doc + " more")).toBe(yamlBlock(doc));
    expect(yamlBlock(doc.replace("todo", "done"))).not.toBe(yamlBlock(doc));
  });
});
