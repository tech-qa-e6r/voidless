import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { secondBracketInput } from "../../alt-text-editor/src/livePreview";

/** Type `ch` at `|`; the result shows where the caret went, or NOT HANDLED. */
function type(src: string, ch = "["): string {
  const at = src.indexOf("|");
  const state = EditorState.create({ doc: src.replace("|", ""), selection: { anchor: at } });
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
  if (!secondBracketInput(view, at, at, ch)) return "NOT HANDLED";
  const next = state.update(spec!).state;
  const doc = next.doc.toString();
  const head = next.selection.main.head;
  return doc.slice(0, head) + "|" + doc.slice(head);
}

// Typed "[[" came out as "[[]]", and the first letter made a link button of it that
// pushed the caret out: "[[a]]bc". Page links come from "/" and ⌘P now.
describe('"[[" is typed as plain text', () => {
  it("the second [ isn't paired, and the ] the first one brought goes", () => {
    expect(type("see [|]")).toBe("see [[|");
    expect(type("see [|")).toBe("see [[|");
    expect(type("![|]")).toBe("![[|");
  });

  it("a first [ and other characters are left to the usual typing", () => {
    expect(type("see |")).toBe("NOT HANDLED");
    expect(type("see [|]", "a")).toBe("NOT HANDLED");
  });
});
