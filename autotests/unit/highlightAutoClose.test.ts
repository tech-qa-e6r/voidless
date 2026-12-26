import { describe, it, expect } from "vitest";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { shouldAutoCloseHighlight, highlightInput, highlightAutoClose } from "../../alt-text-editor/src/livePreview";

describe("shouldAutoCloseHighlight", () => {
  it("closes the pair when the typed = makes exactly two", () => {
    expect(shouldAutoCloseHighlight("=", "")).toBe(true);
    expect(shouldAutoCloseHighlight("some text =", "")).toBe(true);
    expect(shouldAutoCloseHighlight("- [ ] =", " tail")).toBe(true);
  });

  it("does not fire on the first =", () => {
    expect(shouldAutoCloseHighlight("", "")).toBe(false);
    expect(shouldAutoCloseHighlight("text ", "")).toBe(false);
  });

  it("does not fire on a longer = run (=== rules, setext)", () => {
    expect(shouldAutoCloseHighlight("==", "")).toBe(false);
    expect(shouldAutoCloseHighlight("====", "")).toBe(false);
  });

  it("does not fight an = already sitting after the caret", () => {
    expect(shouldAutoCloseHighlight("=", "=")).toBe(false);
    expect(shouldAutoCloseHighlight("text =", "== rest")).toBe(false);
  });
});

/** Type `keys` one by one at `|` in `src`, as the editor would: `highlightInput` first,
 *  the plain insert when it passes. The doc after it, `|` at the caret. */
function typeKeys(src: string, keys: string): string {
  const at = src.indexOf("|");
  const doc = src.replace("|", "");
  let state = EditorState.create({ doc, selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage }), highlightAutoClose] });
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  const parsed = () => { ensureSyntaxTree(state, state.doc.length, 5000); state = state.update({}).state; };
  parsed();
  const view = { get state() { return state; }, dispatch: (s: TransactionSpec) => { state = state.update(s).state; } } as unknown as EditorView;
  for (const ch of keys) {
    const h = state.selection.main.head;
    if (!highlightInput(view, h, h, ch)) state = state.update({ changes: { from: h, insert: ch }, selection: { anchor: h + 1 }, userEvent: "input.type" }).state;
    parsed();
  }
  const d = state.doc.toString();
  const h = state.selection.main.head;
  return d.slice(0, h) + "|" + d.slice(h);
}

describe("typing ==", () => {
  it("closes the pair in prose", () => {
    expect(typeKeys("word |", "==")).toBe("word ==|==");
    expect(typeKeys("word |", "==hi")).toBe("word ==hi|==");
  });

  it("steps out of its own pair when the closing == is typed by habit", () => {
    expect(typeKeys("word |", "==hi==")).toBe("word ==hi==|");
    expect(typeKeys("word | end", "==hi== x")).toBe("word ==hi== x| end");
  });

  it("keeps an = typed inside the highlight", () => {
    expect(typeKeys("|", "==a=1==")).toBe("==a=1==|");
    expect(typeKeys("|", "==a=b")).toBe("==a=b|==");
  });

  it("a run of = is a run, not a pair (rules, setext underlines)", () => {
    expect(typeKeys("Title\n|", "===")).toBe("Title\n===|");
    expect(typeKeys("Title\n|", "====")).toBe("Title\n====|");
  });

  it("doesn't step over a == it didn't put in", () => {
    // Typed earlier (or the caret went away and came back): not ours to skip.
    expect(typeKeys("==hi|==", "==")).toBe("==hi==|==");
  });

  it("leaves code alone: == is an operator there", () => {
    expect(typeKeys("```js\nif (a |\n```", "== b)")).toBe("```js\nif (a == b)|\n```");
    expect(typeKeys("```js\nif (a |\n```", "=== b)")).toBe("```js\nif (a === b)|\n```");
    expect(typeKeys("Text `x |` end", "== y")).toBe("Text `x == y|` end");
  });

  it("still pairs right before or after inline code (the caret isn't in it)", () => {
    // The code span starts at the caret: the typed `=` lands before it, in prose.
    expect(typeKeys("text |`code`", "==")).toBe("text ==|==`code`");
    expect(typeKeys("`code` |", "==")).toBe("`code` ==|==");
  });
});

describe("typing === — the red highlight", () => {
  it("a third = in an empty pair makes the red pair, typed text goes inside", () => {
    expect(typeKeys("word |", "===")).toBe("word ===|===");
    expect(typeKeys("word |", "===hi")).toBe("word ===hi|===");
    expect(typeKeys("|", "===hi")).toBe("===hi|===");
  });

  it("steps out when the closing === is typed by habit; one or two = stay inside", () => {
    expect(typeKeys("word |", "===hi===")).toBe("word ===hi===|");
    expect(typeKeys("word | end", "===hi=== x")).toBe("word ===hi=== x| end");
    expect(typeKeys("|", "===a=b")).toBe("===a=b|===");
    expect(typeKeys("|", "===a==b")).toBe("===a==b|===");
  });

  it("a fourth = is a plain run; alone under text it's still a setext underline", () => {
    expect(typeKeys("word |", "====")).toBe("word ====|");
    expect(typeKeys("Title\n|", "===")).toBe("Title\n===|");
    expect(typeKeys("\n|", "===")).toBe("\n===|===");
  });
});

