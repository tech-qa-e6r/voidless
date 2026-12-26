import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import { headingBackspace } from "../../alt-text-editor/src/livePreview";

function run(doc: string, caret: number): { doc: string; caret: number } | null {
  const made = EditorState.create({ doc, selection: { anchor: caret }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(made, made.doc.length, 5000);
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  const state = made.update({}).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
  if (!headingBackspace(view)) return null;
  const next = state.update(spec!).state;
  return { doc: next.doc.toString(), caret: next.selection.main.head };
}

describe("Backspace at the start of a heading", () => {
  it("takes the whole marker: the line becomes plain text", () => {
    expect(run("## Results", 3)).toEqual({ doc: "Results", caret: 0 });
    expect(run("text\n# Title\nmore", 7)).toEqual({ doc: "text\nTitle\nmore", caret: 5 });
  });
  it("anywhere else Backspace is its usual self", () => {
    expect(run("## Results", 5)).toBeNull();
    expect(run("## Results", 2)).toBeNull();
    expect(run("#tag", 1)).toBeNull();
    expect(run("```\n# not a heading\n```", 6)).toBeNull();
  });
});
