import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import { quoteEnter, quoteShiftEnter } from "../../alt-text-editor/src/livePreview";

/** Run `cmd` with the caret at the end of `lineNo`; the resulting doc and caret, or null. */
function run(cmd: (v: EditorView) => boolean, doc: string, lineNo: number): { doc: string; caret: number } | null {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const made = base.update({ selection: { anchor: base.doc.line(lineNo).to } }).state;
  ensureSyntaxTree(made, made.doc.length, 5000);
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  const state = made.update({}).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
  if (!cmd(view)) return null;
  const next = state.update(spec!).state;
  return { doc: next.doc.toString(), caret: next.selection.main.head };
}

describe("Enter on an empty quote line", () => {
  it("leaves the quote at once, past a blank line — text right under it would be the quote's", () => {
    expect(run(quoteEnter, "> q\n> ", 2)).toEqual({ doc: "> q\n\n", caret: 5 });
    expect(run(quoteEnter, "> q\n>", 2)?.doc).toBe("> q\n\n");
  });
  it("steps out of a nested quote one level, past a blank line of that level", () => {
    expect(run(quoteEnter, "> > q\n> > ", 2)).toEqual({ doc: "> > q\n>\n> ", caret: 10 });
    expect(run(quoteEnter, "> > > q\n> > > ", 2)?.doc).toBe("> > > q\n> >\n> > ");
  });
  it("a bare > just above becomes the blank line, not an empty line of the quote", () => {
    expect(run(quoteEnter, "> > q\n>\n> ", 3)).toEqual({ doc: "> > q\n\n", caret: 7 });
    expect(run(quoteEnter, "> p1\n>\n> ", 3)?.doc).toBe("> p1\n\n");
  });
  it("keeps the line's indent (a quote inside a list item)", () => {
    expect(run(quoteEnter, "- item\n  > q\n  > ", 3)?.doc).toBe("- item\n  > q\n\n  ");
  });
  it("leaves a quote line with text and code alone", () => {
    expect(run(quoteEnter, "> q", 1)).toBeNull();
    expect(run(quoteEnter, "```\n> \n```", 2)).toBeNull();
  });
});

describe("⇧Enter on an empty quote line", () => {
  it("makes a blank line inside the quote and stays in it", () => {
    expect(run(quoteShiftEnter, "> q\n> ", 2)).toEqual({ doc: "> q\n>\n> ", caret: 8 });
    expect(run(quoteShiftEnter, "> > q\n> > ", 2)?.doc).toBe("> > q\n> >\n> > ");
  });
  it("does nothing special on a line with text", () => {
    expect(run(quoteShiftEnter, "> q", 1)).toBeNull();
  });
});
