import { describe, it, expect } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { codeBlockInsertAt, planCodeBlockInsert } from "../../alt-text-editor/src/codeBlockInsert";

/** Applies the plan to `src` with the selection at `[`…`]` (or the caret at `|`); the caret shown as `|`. */
function insert(src: string): string {
  const from = src.includes("[") ? src.indexOf("[") : src.indexOf("|");
  const doc = src.replace(/[[\]|]/g, "");
  const to = src.includes("]") ? src.indexOf("]") - 1 : from;
  const lineFrom = doc.lastIndexOf("\n", from - 1) + 1;
  const lineEnd = doc.indexOf("\n", to) < 0 ? doc.length : doc.indexOf("\n", to);
  // A marker-looking start is a list item here: the parse decides that in codeBlockInsertAt.
  const plan = planCodeBlockInsert(doc.slice(lineFrom, from), doc.slice(from, to), doc.slice(to, lineEnd), true);
  const start = from - plan.trimBefore;
  const out = doc.slice(0, start) + plan.insert + doc.slice(to + plan.trimAfter);
  return out.slice(0, start + plan.caret) + "|" + out.slice(start + plan.caret);
}

// Mid-line, "```" stayed on the line of the text before it — no fence any more — and the
// closing one opened a block to the end of the note; a selection was deleted.
describe("planCodeBlockInsert — Insert Code Block", () => {
  it("on an empty line: the block, the caret on its empty line", () => {
    expect(insert("intro\n|\nend")).toBe("intro\n```\n|\n```\nend");
  });

  it("mid-line: the block on lines of its own", () => {
    expect(insert("Read more. see |")).toBe("Read more. see\n```\n|\n```");
    expect(insert("say | hi")).toBe("say\n```\n|\n```\nhi");
  });

  it("over a selection: the selected text goes in the block", () => {
    expect(insert("# T\n\n[const a = 1;\nconst b = 2;]")).toBe("# T\n\n```\nconst a = 1;\nconst b = 2;|\n```");
    expect(insert("use [npm i] here")).toBe("use\n```\nnpm i|\n```\nhere");
  });

  // The "> " was taken for text before the caret: an empty ">" line was left, and the
  // block went under it, out of the callout.
  it("in a callout the block stays in it, on every line", () => {
    expect(insert("> Tip\n> |")).toBe("> Tip\n> ```\n> |\n> ```");
    expect(insert("> Tip\n> see | here")).toBe("> Tip\n> see\n> ```\n> |\n> ```\n> here");
    expect(insert("> Tip\n> [a\n> b]")).toBe("> Tip\n> ```\n> a\n> b|\n> ```");
  });

  it("in a list item the block is the item's, at its text column", () => {
    expect(insert("- a\n- |")).toBe("- a\n- \n  ```\n  |\n  ```");
    expect(insert("1. step |")).toBe("1. step\n   ```\n   |\n   ```");
    expect(insert("- a\n  |")).toBe("- a\n  ```\n  |\n  ```");
  });
});

// EditorPane's own math, from the selection to the change.
describe("codeBlockInsertAt — Insert Code Block over the editor's selection", () => {
  const run = (src: string) => {
    const from = src.indexOf("["), to = src.indexOf("]") - 1;
    const state = EditorState.create({ doc: src.replace(/[[\]]/g, ""), extensions: [markdown({ base: markdownLanguage })] });
    const doc = state.doc;
    const p = codeBlockInsertAt(state, from, to);
    const out = doc.replace(p.changes.from, p.changes.to, Text.of(p.changes.insert.split("\n"))).toString();
    return out.slice(0, p.caret) + "|" + out.slice(p.caret);
  };
  it("a selection ending at a line's start (⇧↓) leaves that line out", () => {
    expect(run("intro\n[a\nb\n]c")).toBe("intro\n```\na\nb|\n```\nc");
  });
  it("a caret mid-line", () => {
    expect(run("say [] hi")).toBe("say\n```\n|\n```\nhi");
  });
  // Only "1." starts a list under a paragraph's line: "1984. A cold day" there is the
  // paragraph's text, and a block at its "text column" came out as more paragraph.
  it("a list item by the parse, not by its look", () => {
    expect(run("The year was\n1984. A cold day[]")).toBe("The year was\n1984. A cold day\n```\n|\n```");
    expect(run("Steps:\n\n1984. A cold day[]")).toBe("Steps:\n\n1984. A cold day\n      ```\n      |\n      ```");
  });
  // "- [ ]" without its space is no task: the box turned into text.
  it("an empty task keeps its space, the block goes in it", () => {
    // The task's own brackets: the caret given by its offset, not by "[]".
    const caretAt = (doc: string, at: number) => {
      const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
      const p = codeBlockInsertAt(state, at, at);
      const out = state.doc.replace(p.changes.from, p.changes.to, Text.of(p.changes.insert.split("\n"))).toString();
      return out.slice(0, p.caret) + "|" + out.slice(p.caret);
    };
    expect(caretAt("- [ ] ", 6)).toBe("- [ ] \n  ```\n  |\n  ```");
    expect(caretAt("- [x] done ", 11)).toBe("- [x] done\n  ```\n  |\n  ```");
  });
});
