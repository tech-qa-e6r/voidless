import { describe, it, expect } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { emDashInput } from "../../alt-text-editor/src/livePreview";

/** Type a space at `|`; the doc after it (`|` = caret), or NOT HANDLED. */
function space(src: string): string {
  const at = src.indexOf("|");
  const doc = src.replace("|", "");
  let state = EditorState.create({ doc, selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(state, doc.length, 5000);
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  state = state.update({}).state;
  const view = { get state() { return state; }, dispatch: (s: TransactionSpec) => { state = state.update(s).state; } } as unknown as EditorView;
  if (!emDashInput(view, at, at, " ")) return "NOT HANDLED";
  const d = state.doc.toString();
  const h = state.selection.main.head;
  return d.slice(0, h) + "|" + d.slice(h);
}

describe('"-- " becomes an em dash', () => {
  it("two hyphens and a space, after a word or a space", () => {
    expect(space("слово --|")).toBe("слово — |");
    expect(space("word--| next")).toBe("word— | next");
  });

  it('leaves "---", "<!--", code and a single hyphen alone', () => {
    expect(space("---|")).toBe("NOT HANDLED");
    expect(space("<!--|")).toBe("NOT HANDLED");
    expect(space("run `ls --|`")).toBe("NOT HANDLED");
    expect(space("```\nls --|\n```")).toBe("NOT HANDLED");
    expect(space("a -|")).toBe("NOT HANDLED");
  });
});
