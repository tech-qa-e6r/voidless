import { describe, it, expect } from "vitest";
import { EditorSelection, EditorState, type Extension } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { indentListLines, outdentListLines } from "../../alt-text-editor/src/livePreview";

/** Runs the command with the caret at `|` (or over `[`…`]`); returns the new doc. */
function press(command: (view: EditorView) => boolean, src: string, extensions: Extension[] = []): string {
  const sel = src.includes("[[")
    ? { anchor: src.indexOf("[["), head: src.replace("[[", "").indexOf("]]") }
    : { anchor: src.indexOf("|") };
  const doc = src.replace("|", "").replace("[[", "").replace("]]", "");
  const parsed = EditorState.create({ doc, selection: sel, extensions });
  ensureSyntaxTree(parsed, parsed.doc.length, 5000);
  const state = parsed.update({}).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
  command(view);
  return spec ? state.update(spec).state.doc.toString() : doc;
}

// The line alone used to move: its sub-items went over to the item above (Tab) or,
// left deeper, became the children of its siblings (⇧Tab).
describe("Tab — an item goes in with everything under it", () => {
  it("takes its sub-items along", () => {
    expect(press(indentListLines, "- [ ] A\n- [ ] B|\n  - [ ] b1\n  - [ ] b2\n- [ ] C"))
      .toBe("- [ ] A\n  - [ ] B\n    - [ ] b1\n    - [ ] b2\n- [ ] C");
  });

  it("in the note's own style — tabs for a tabbed list", () => {
    expect(press(indentListLines, "- A\n- B|\n\t- b1")).toBe("- A\n\t- B\n\t\t- b1");
  });

  it("a note with nothing indented yet gets a tab, as in Obsidian", () => {
    expect(press(indentListLines, "- A\n- B|")).toBe("- A\n\t- B");
  });

  it("only its own branch: a sub-item's siblings stay", () => {
    expect(press(indentListLines, "- A\n  - a1\n  - a2|\n    - x\n  - a3")).toBe("- A\n  - a1\n    - a2\n      - x\n  - a3");
  });

  it("blank lines inside the branch stay empty", () => {
    expect(press(indentListLines, "- A\n- B|\n  - b1\n\n  - b2\n- C")).toBe("- A\n  - B\n    - b1\n\n    - b2\n- C");
  });

  it("numbers follow: the item starts its new level, the ones after it count on", () => {
    expect(press(indentListLines, "1. a\n2. b|\n   1. x\n3. c")).toBe("1. a\n   1. b\n      1. x\n2. c");
  });
});

// With spaces a level is the list's structure, as CommonMark (Obsidian, GitHub) reads it:
// under "1. " two spaces left a sibling, and ⇧Tab's two left a 3-space item one in.
describe("Tab / ⇧Tab with spaces — by the list's structure, not two columns", () => {
  it("Tab nests at the text of the item above: three under \"1. \", two under \"- \"", () => {
    expect(press(indentListLines, "1. a\n2. b|\n3. c\n  - x")).toBe("1. a\n   1. b\n2. c\n  - x");
    expect(press(indentListLines, "- y\n  - z\n\n10. a\n11. b|")).toBe("- y\n  - z\n\n10. a\n    1. b");
  });

  it("…or at that item's own sub-items, in a note indented by four", () => {
    expect(press(indentListLines, "- a\n    - a1\n- b|")).toBe("- a\n    - a1\n    - b");
  });

  it("⇧Tab takes an item out to its parent's column, however far that is", () => {
    expect(press(outdentListLines, "1. a\n   1. b|\n      1. c\n2. d")).toBe("1. a\n2. b\n   1. c\n3. d");
    expect(press(outdentListLines, "- a\n    - b|\n        - c")).toBe("- a\n- b\n    - c");
  });

  it("a list's first item has nothing to go under: Tab leaves it", () => {
    expect(press(indentListLines, "Some text\n\n- first|\n- second")).toBe("Some text\n\n- first\n- second");
    expect(press(indentListLines, "- A\n  - a1|")).toBe("- A\n  - a1");
    expect(press(indentListLines, "Intro\n- first|")).toBe("Intro\n- first");
  });

  it("several carets: every caret's line, as CodeMirror's own indent does", () => {
    const state = EditorState.create({ doc: "- a\n- b\n- c", selection: EditorSelection.create([EditorSelection.cursor(5), EditorSelection.cursor(9)], 1), extensions: [EditorState.allowMultipleSelections.of(true)] });
    let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
    const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
    indentListLines(view);
    expect(state.update(spec!).state.doc.toString()).toBe("- a\n  - b\n  - c");
  });
});

// Tab on "> - second" pushed the "> " itself right; at four spaces the line left the callout.
describe("Tab / ⇧Tab on a list in a quote or callout", () => {
  it("nests the item after the quote's marks", () => {
    expect(press(indentListLines, "> [!note]\n> - first\n> - second|")).toBe("> [!note]\n> - first\n> \t- second");
    expect(press(indentListLines, "> - first\n>   - x\n> - second|\n>   - y")).toBe("> - first\n>   - x\n>   - second\n>     - y");
  });

  it("⇧Tab brings it back, its branch with it", () => {
    expect(press(outdentListLines, "> - first\n>   - second|\n>     - y")).toBe("> - first\n> - second\n>   - y");
  });

  it("the quote's first item stays", () => {
    expect(press(indentListLines, "> - first|\n> - second")).toBe("> - first\n> - second");
  });
});

// Off a list, Tab indented the whole line: python's "    return a" went to six spaces,
// and two presses made a paragraph an indented code block (text here, code elsewhere).
describe("Tab off a list — at the caret", () => {
  const md = (src: string) => press(indentListLines, src, [markdown({ base: markdownLanguage })]);

  it("in code, an indent at the caret", () => {
    expect(md("```py\ndef f(a):\n    return a|\n```")).toBe("```py\ndef f(a):\n    return a  \n```");
    expect(md("Text mid|word")).toBe("Text mid  word");
  });

  it("a \"- x\" in a code block is code: no tab, no numbering", () => {
    expect(md("```yaml\nitems:\n- a\n- b|\n```")).toBe("```yaml\nitems:\n- a\n- b  \n```");
  });

  it("never makes a paragraph an indented code block", () => {
    expect(md("Intro\n\n|plain text")).toBe("Intro\n\n  plain text");
    expect(md("Intro\n\n  |plain text")).toBe("Intro\n\n  plain text");
    // Run on from the line above, four spaces stay text: that's allowed.
    expect(md("Intro\n  |plain text")).toBe("Intro\n    plain text");
  });

  // Two spaces at a line's end are a hard line break: a <br> in Obsidian and GitHub.
  it("at the end of a line of text: a tab, not two spaces", () => {
    expect(md("Some prose|\nnext")).toBe("Some prose\t\nnext");
    expect(md("> quoted|")).toBe("> quoted\t");
    expect(md("Intro\n\n|")).toBe("Intro\n\n  ");
  });

  // In a 4-space code line's indent the caret is in no code node yet: Tab was refused as
  // making code, on a line that already was.
  it("in the indent of an indented code line: an indent at the caret", () => {
    expect(md("Intro\n\n|    code line")).toBe("Intro\n\n      code line");
    expect(md("Intro\n\n  |  code line")).toBe("Intro\n\n      code line");
  });

  it("a selection never makes text an indented code block either", () => {
    expect(md("Text\n\n[[- a\n- b]]")).toBe("Text\n\n- a\n- b");
    expect(md("Text\n\n  [[word]] here")).toBe("Text\n\n  word here");
    // A tab each (a note with nothing indented yet) made both lines code.
    expect(md("Text\n\n[[one\ntwo]]")).toBe("Text\n\none\ntwo");
    expect(md("Text\n\n  [[one\n  two]]")).toBe("Text\n\n  one\n  two");
    // Run on from the line above, it stays text: that's allowed.
    expect(md("Text\n[[one\ntwo]]")).toBe("Text\n\tone\n\ttwo");
    // Code may go deeper.
    expect(md("Text\n\n    [[a\n    b]]")).toBe("Text\n\n      a\n      b");
  });

  // Inline code is text: with the caret before a code span Tab went in as far as an
  // indented code block, and at the end of such a line it put two spaces (a hard break).
  it("a line that starts with inline code is text", () => {
    expect(md("Intro\n\n  |`npm i` to install")).toBe("Intro\n\n  `npm i` to install");
    expect(md("Intro\n\n|`npm i` to install")).toBe("Intro\n\n  `npm i` to install");
    expect(md("Intro\n\n`npm i` installs|\nnext")).toBe("Intro\n\n`npm i` installs\t\nnext");
    expect(md("Intro\n\n  [[`a`]] b")).toBe("Intro\n\n  `a` b");
  });
});

describe("⇧Tab — an item comes out with everything under it", () => {
  it("takes its sub-items along; its later siblings go under it, as before", () => {
    expect(press(outdentListLines, "- A\n  - B|\n    - b1\n  - C")).toBe("- A\n- B\n  - b1\n  - C");
  });

  it("tabs: one tab a level, the branch with it", () => {
    expect(press(outdentListLines, "- A\n\t- B|\n\t\t- b1")).toBe("- A\n- B\n\t- b1");
  });

  it("an item at the left wall stays, and its sub-items stay under it", () => {
    expect(press(outdentListLines, "- A|\n  - a1")).toBe("- A\n  - a1");
    expect(press(outdentListLines, "[[- A\n  - a1]]")).toBe("- A\n  - a1");
  });
});

describe("a selection ending at the next line's start (a triple click, ⇧↓)", () => {
  it("doesn't take that line in", () => {
    expect(press(indentListLines, "- A\n[[- B\n]]- C")).toBe("- A\n\t- B\n- C");
    expect(press(outdentListLines, "- A\n\t[[- B\n]]\t- C")).toBe("- A\n- B\n\t- C");
  });
});

// In code a "1. b" is text: Tab made it "\t1. b" and renumbered "3. c" to "2. c".
describe("Tab and ⇧Tab inside code: a plain indent, no list rules", () => {
  const pressMd = (command: (view: EditorView) => boolean, src: string): string => {
    const doc = src.replace("|", "");
    const base = EditorState.create({ doc, selection: { anchor: src.indexOf("|") }, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    const state = base.update({}).state;
    let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
    const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
    command(view);
    return spec ? state.update(spec).state.doc.toString() : doc;
  };

  it("Tab is an indent at the caret, as in a code editor, and renumbers nothing", () => {
    const out = pressMd(indentListLines, "```\n1. a\n2. b|\n3. c\n```").split("\n");
    expect(out[2]).toMatch(/^2\. b\s+$/);
    expect(out[3]).toBe("3. c");
  });

  it("⇧Tab outdents the line alone and renumbers nothing", () => {
    expect(pressMd(outdentListLines, "```\n1. a\n  1. b|\n3. c\n```")).toBe("```\n1. a\n1. b\n3. c\n```");
  });

  it("outside code the list rules still apply", () => {
    expect(pressMd(indentListLines, "1. a\n2. b|\n3. c")).toBe("1. a\n\t1. b\n2. c");
  });

  // Inline code isn't a code block: a selection from "`git` status" lost the list rules.
  it("a selection from a line that starts with inline code follows them too", () => {
    const sel = (first: string, command: (view: EditorView) => boolean) => {
      const doc = `${first}\n1. a\n2. b`;
      const base = EditorState.create({ doc, selection: { anchor: 0, head: doc.length }, extensions: [markdown({ base: markdownLanguage })] });
      ensureSyntaxTree(base, base.doc.length, 5000);
      const state = base.update({}).state;
      let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
      command({ state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView);
      return (spec ? state.update(spec).state.doc.toString() : doc).split("\n").slice(1);
    };
    // As plain text — whatever that is (here nothing: the tab would make the first line an
    // indented code block, which Tab refuses).
    expect(sel("`git` status", indentListLines)).toEqual(sel("plain status", indentListLines));
    expect(sel("\t`git` status", outdentListLines)).toEqual(sel("\tplain status", outdentListLines));
  });
});
