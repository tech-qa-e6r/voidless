import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import { fenceEnter } from "../../alt-text-editor/src/livePreview";

/** Enter with the caret at the end of `lineNo`. */
function run(doc: string, lineNo: number): { doc: string; caret: number } | null {
  const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const made = base.update({ selection: { anchor: base.doc.line(lineNo).to } }).state;
  ensureSyntaxTree(made, made.doc.length, 5000);
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  const state = made.update({}).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
  if (!fenceEnter(view)) return null;
  const next = state.update(spec!).state;
  return { doc: next.doc.toString(), caret: next.selection.main.head };
}

describe("``` + Enter", () => {
  it("closes a block nothing closes, the caret on the line inside", () => {
    expect(run("```", 1)).toEqual({ doc: "```\n\n```", caret: 4 });
    expect(run("text\n```js\nbelow", 2)).toEqual({ doc: "text\n```js\n\n```\nbelow", caret: 11 });
    expect(run("- item\n  ```", 2)?.doc).toBe("- item\n  ```\n  \n  ```");
  });
  it("leaves a block that is closed already, and a closing fence, to Enter", () => {
    expect(run("```\ncode\n```", 1)).toBeNull();
    expect(run("```\ncode\n```", 3)).toBeNull();
    expect(run("plain", 1)).toBeNull();
  });
});
