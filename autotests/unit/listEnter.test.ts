import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { codeFolding, foldEffect, foldedRanges, ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import { listEnter, listItemPrefix, checkedTaskEnter, listShiftEnter } from "../../alt-text-editor/src/livePreview";

/** Press Enter with the caret at the end of `lineNo`; returns the resulting doc. */
function enterAtEndOf(doc: string, lineNo: number): string {
  const base = EditorState.create({ doc });
  const line = base.doc.line(lineNo);
  const state = base.update({ selection: { anchor: line.to } }).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = {
    state,
    dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; },
  } as unknown as EditorView;
  if (!listEnter(view)) return "NOT HANDLED";
  return state.update(spec!).state.doc.toString();
}

describe("listItemPrefix", () => {
  it("keeps the bullet glyph and the checkbox", () => {
    expect(listItemPrefix("-", true)).toBe("- [ ] ");
    expect(listItemPrefix("*", false)).toBe("* ");
  });

  it("increments the last number, keeping the dotted style", () => {
    expect(listItemPrefix("1.", false)).toBe("2. ");
    expect(listItemPrefix("1.1.", false)).toBe("1.2. ");
    expect(listItemPrefix("3", false)).toBe("4 ");
    expect(listItemPrefix("2.", true)).toBe("3. [ ] ");
  });
});

// A checkbox item must stay a checkbox item — losing the box on Enter forces the
// user to re-add it by hand on every line of a checklist.
describe("[crit] listEnter — the new item keeps its kind", () => {
  it("continues a nested checkbox under a plain bullet", () => {
    expect(enterAtEndOf("- родитель\n  - [ ] дочерний", 2)).toBe(
      "- родитель\n  - [ ] дочерний\n  - [ ] ",
    );
  });

  it("continues a checkbox written without a space after the box", () => {
    expect(enterAtEndOf("- родитель\n  - [ ]дочерний", 2)).toBe(
      "- родитель\n  - [ ]дочерний\n  - [ ] ",
    );
  });

  it("continues a numbered checkbox item", () => {
    expect(enterAtEndOf("1. [ ] задача", 1)).toBe("1. [ ] задача\n2. [ ] ");
  });

  it("keeps tab indentation as it found it", () => {
    expect(enterAtEndOf("- родитель\n\t- [ ] дочерний", 2)).toBe(
      "- родитель\n\t- [ ] дочерний\n\t- [ ] ",
    );
  });

  it("continues plain bullets and numbers unchanged", () => {
    expect(enterAtEndOf("- родитель\n  - дочерний", 2)).toBe("- родитель\n  - дочерний\n  - ");
    expect(enterAtEndOf("1.1. текст", 1)).toBe("1.1. текст\n1.2. ");
  });

  it("leaves non-list lines to the default Enter", () => {
    expect(enterAtEndOf("обычный текст", 1)).toBe("NOT HANDLED");
  });

  it("a number without its dot is text, not a list", () => {
    expect(enterAtEndOf("10 apples", 1)).toBe("NOT HANDLED");
    expect(enterAtEndOf("3.5 kg of flour", 1)).toBe("NOT HANDLED");
    expect(enterAtEndOf("2026 was a good year", 1)).toBe("NOT HANDLED");
  });
});

describe("listEnter — empty item", () => {
  it("dedents a nested empty checkbox, keeping the checkbox", () => {
    expect(enterAtEndOf("- родитель\n  - [ ] ", 2)).toBe("- родитель\n- [ ] ");
  });

  it("clears a root-level empty item to leave the list", () => {
    expect(enterAtEndOf("- [ ] ", 1)).toBe("");
    expect(enterAtEndOf("- ", 1)).toBe("");
  });

  it("a tab is one level: up one, not out of the list or two levels at once", () => {
    expect(enterAtEndOf("- p\n\t- [ ] ", 2)).toBe("- p\n- [ ] ");
    expect(enterAtEndOf("- p\n\t- q\n\t\t- ", 3)).toBe("- p\n\t- q\n\t- ");
  });

  // Two spaces at a time left a 3-space "1. " sub-item one space in — nested here, flat in
  // Obsidian and GitHub — and the next Enter left the list.
  it("with spaces, out to the parent item's column", () => {
    expect(enterAtEndOf("1. a\n   1. b\n   2. ", 3)).toBe("1. a\n   1. b\n2. ");
    expect(enterAtEndOf("- a\n    - b\n    - ", 3)).toBe("- a\n    - b\n- ");
  });
});

// The new item at the window's bottom edge stayed out of sight until a letter was typed.
describe("listEnter scrolls to the new item", () => {
  const specOf = (doc: string, lineNo: number) => {
    const base = EditorState.create({ doc });
    const state = base.update({ selection: { anchor: base.doc.line(lineNo).to } }).state;
    let spec: { scrollIntoView?: boolean } | null = null;
    listEnter({ state, dispatch: (s: { scrollIntoView?: boolean }) => { spec = s; } } as unknown as EditorView);
    return spec as { scrollIntoView?: boolean } | null;
  };
  it("on every path: a new item, a dedent, leaving the list", () => {
    expect(specOf("- a", 1)?.scrollIntoView).toBe(true);
    expect(specOf("- a\n  - ", 2)?.scrollIntoView).toBe(true);
    expect(specOf("- a\n- ", 2)?.scrollIntoView).toBe(true);
  });
});

// ⇧Enter in an item went to column 0: drawn as a plain line outside the item.
describe("listShiftEnter — a line break inside the item", () => {
  const shiftEnter = (src: string) => {
    const state = EditorState.create({ doc: src.replace("|", ""), selection: { anchor: src.indexOf("|") } });
    let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
    if (!listShiftEnter({ state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView)) return "NOT HANDLED";
    return state.update(spec!).state.doc.toString();
  };
  it("indents the new line to the item's text", () => {
    expect(shiftEnter("- alpha |beta\n- gamma")).toBe("- alpha\n  beta\n- gamma");
    expect(shiftEnter("1. alpha|")).toBe("1. alpha\n   ");
    expect(shiftEnter("\t- [ ] task| more")).toBe("\t- [ ] task\n\t  more");
  });
  it("off a list's text it's an ordinary ⇧Enter", () => {
    expect(shiftEnter("plain| text")).toBe("NOT HANDLED");
    expect(shiftEnter("-| x")).toBe("NOT HANDLED");
  });
});

/** Press Enter with the caret `col` chars into `lineNo`; returns doc and caret. */
function enterAt(doc: string, lineNo: number, col: number): { doc: string; caret: number } {
  const base = EditorState.create({ doc });
  const line = base.doc.line(lineNo);
  const state = base.update({ selection: { anchor: line.from + col } }).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = {
    state,
    dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; },
  } as unknown as EditorView;
  if (!listEnter(view)) return { doc: "NOT HANDLED", caret: -1 };
  const next = state.update(spec!).state;
  return { doc: next.doc.toString(), caret: next.selection.main.head };
}

// Caret before the checkbox (line start, or between the marker and the box) used to
// split the prefix: "- [ ] - [ ] text".
describe("[crit] listEnter — caret inside the item's prefix", () => {
  it("at the line start: an empty item opens above, the item moves down whole", () => {
    const r = enterAt("- [ ] first\n- [ ] second", 1, 0);
    expect(r.doc).toBe("- [ ] \n- [ ] first\n- [ ] second");
    expect(r.caret).toBe("- [ ] \n- [ ] ".length); // caret stays before "first"
  });
  it("between the marker and the checkbox", () => {
    expect(enterAt("- [ ] first", 1, 2).doc).toBe("- [ ] \n- [ ] first");
  });
  it("a checked item's new neighbour above is unchecked", () => {
    expect(enterAt("- [x] done", 1, 0).doc).toBe("- [ ] \n- [x] done");
  });
  it("keeps indent and numbered markers, the pushed-down item numbered on", () => {
    expect(enterAt("- a\n  1. [ ] sub", 2, 0).doc).toBe("- a\n  1. [ ] \n  2. [ ] sub");
  });
  it("mid-text still splits the item as before", () => {
    expect(enterAt("- [ ] firstsecond", 1, 11).doc).toBe("- [ ] first\n- [ ] second");
  });
});

// The file keeps numbers in step with the structure (see listNumbering.test.ts) — here,
// through the Enter command itself.
describe("listEnter — ordered numbers", () => {
  it("an item added in the middle pushes the ones after it on", () => {
    expect(enterAtEndOf("1. a\n2. b\n3. c", 1)).toBe("1. a\n2. \n3. b\n4. c");
  });

  it("an empty sub-item left with Enter continues its parent's list", () => {
    expect(enterAtEndOf("1. a\n2. b\n  1. x\n  2. ", 4)).toBe("1. a\n2. b\n  1. x\n3. ");
  });

  it("leaving a list with Enter lets the items after the gap count on", () => {
    expect(enterAtEndOf("1. a\n2. \n3. b", 2)).toBe("1. a\n\n2. b");
  });
});

// Ticked items sink below the open ones, so a new item typed after the last open one
// sits above them; leaving it with Enter took them under it as its children.
describe("listEnter — an empty item above ticked ones", () => {
  it("dedents past the ticked siblings, which stay with their parent", () => {
    const r = enterAt("- [ ] parent\n  - [ ] child two\n  - [ ] \n  - [x] child one\n- [ ] next", 3, 8);
    expect(r.doc).toBe("- [ ] parent\n  - [ ] child two\n  - [x] child one\n- [ ] \n- [ ] next");
    expect(r.caret).toBe("- [ ] parent\n  - [ ] child two\n  - [x] child one\n- [ ] ".length);
  });

  it("takes the ticked siblings' own children along in the run it skips", () => {
    expect(enterAt("- p\n  - [ ] \n  - [x] d\n    - note\n- q", 2, 8).doc).toBe("- p\n  - [x] d\n    - note\n- [ ] \n- q");
  });

  it("stays where it is when an open item follows", () => {
    expect(enterAt("- [ ] p\n  - [ ] \n  - [ ] open\n  - [x] done", 2, 8).doc)
      .toBe("- [ ] p\n- [ ] \n  - [ ] open\n  - [x] done");
  });

  it("leaving the list goes below the ticked items", () => {
    const r = enterAt("- [ ] a\n- [ ] \n- [x] done", 2, 6);
    expect(r.doc).toBe("- [ ] a\n- [x] done\n");
    expect(r.caret).toBe(r.doc.length);
  });

  it("numbers stay in step in an ordered checklist", () => {
    expect(enterAt("1. [ ] p\n  1. [ ] a\n  2. [ ] \n  3. [x] d", 3, 9).doc)
      .toBe("1. [ ] p\n  1. [ ] a\n  2. [x] d\n2. [ ] ");
  });
});

// A collapsed item hides its children; Enter at its end put the new item between the two,
// and the hidden children (and the fold) went over to the new, empty item.
describe("listEnter — at the end of a collapsed item", () => {
  const foldedEnter = (doc: string, foldLine: number, lastHidden: number) => {
    let state = EditorState.create({ doc, extensions: codeFolding() });
    const head = state.doc.line(foldLine), end = state.doc.line(lastHidden);
    state = state.update({ effects: foldEffect.of({ from: head.to, to: end.to }), selection: { anchor: head.to } }).state;
    let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
    const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
    if (!listEnter(view)) return null;
    const next = state.update(spec!).state;
    const folds: number[][] = [];
    foldedRanges(next).between(0, next.doc.length, (f, t) => { folds.push([next.doc.lineAt(f).number, next.doc.lineAt(t).number]); });
    return { doc: next.doc.toString(), caretLine: next.doc.lineAt(next.selection.main.head).number, folds };
  };

  it("puts the new item after the hidden ones, which stay folded under theirs", () => {
    expect(foldedEnter("- [ ] A\n  - [ ] a1\n  - [ ] a2\n- [ ] B", 1, 3)).toEqual({
      doc: "- [ ] A\n  - [ ] a1\n  - [ ] a2\n- [ ] \n- [ ] B", caretLine: 4, folds: [[1, 3]],
    });
  });

  it("in an ordered list the items after it count on", () => {
    expect(foldedEnter("1. A\n  - x\n2. B", 1, 2)?.doc).toBe("1. A\n  - x\n2. \n3. B");
  });
});

// Enter at the end of an item with sub-items: put right under it, the new item took
// them over. Outliners open the sub-list instead.
describe("listEnter — at the end of an item with sub-items", () => {
  it("the new item opens the sub-list, of its kind", () => {
    expect(enterAtEndOf("- [ ] A\n  - [ ] a1\n  - [ ] a2\n- [ ] B", 1)).toBe("- [ ] A\n  - [ ] \n  - [ ] a1\n  - [ ] a2\n- [ ] B");
    expect(enterAtEndOf("- [ ] A\n\t- [x] done", 1)).toBe("- [ ] A\n\t- [ ] \n\t- [x] done");
    expect(enterAtEndOf("- [ ] Trip\n  - Documents", 1)).toBe("- [ ] Trip\n  - \n  - Documents");
  });

  it("an ordered sub-list numbers on from it", () => {
    expect(enterAtEndOf("- Groceries\n  1. milk\n  2. bread", 1)).toBe("- Groceries\n  1. \n  2. milk\n  3. bread");
  });

  it("text of its own under the item stays with it: the new item goes after", () => {
    expect(enterAtEndOf("- A\n  more of A\n- B", 1)).toBe("- A\n  more of A\n- \n- B");
  });

  it("an item without sub-items gets its sibling right under it, as before", () => {
    expect(enterAtEndOf("- a\n- b", 1)).toBe("- a\n- \n- b");
    expect(enterAtEndOf("- A\n\n  - x", 1)).toBe("- A\n- \n\n  - x");
  });
});

describe("[crit] checkedTaskEnter — Enter at the end of a ticked task", () => {
  /** `|` marks the caret; the result shows where it went. */
  const press = (src: string): string => {
    const at = src.indexOf("|");
    const state = EditorState.create({ doc: src.replace("|", ""), selection: { anchor: at } });
    let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
    const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
    if (!checkedTaskEnter(view)) return "NOT HANDLED";
    const next = state.update(spec!).state;
    const doc = next.doc.toString();
    const h = next.selection.main.head;
    return doc.slice(0, h) + "|" + doc.slice(h);
  };

  it("opens a new task above the ticked run, where the open ones end", () => {
    expect(press("- [ ] open\n- [x] a\n- [x] b|")).toBe("- [ ] open\n- [ ] |\n- [x] a\n- [x] b");
  });

  it("stays at its own level: an open sibling's ticked children stay with it", () => {
    // Used to land between A and a1 — a1 then belonged to the new empty item.
    expect(press("- [ ] A\n  - [x] a1\n- [x] B|")).toBe("- [ ] A\n  - [x] a1\n- [ ] |\n- [x] B");
  });

  it("a ticked sub-task gets its new sibling under its own parent", () => {
    // Used to land above the parent b — under a, another item.
    expect(press("- [ ] a\n- [x] b\n  - [x] b1|\n- [x] c")).toBe("- [ ] a\n- [x] b\n  - [ ] |\n  - [x] b1\n- [x] c");
  });

  it("passes over the children of the ticked siblings it climbs", () => {
    expect(press("- [ ] open\n- [x] a\n  - [x] a1\n- [x] b|")).toBe("- [ ] open\n- [ ] |\n- [x] a\n  - [x] a1\n- [x] b");
  });

  it("keeps the line's own bullet and indent, tabs included", () => {
    expect(press("- [ ] A\n\t* [x] a1|")).toBe("- [ ] A\n\t* [ ] |\n\t* [x] a1");
  });

  it("is an ordinary Enter mid-text, over a selection, or on an open task", () => {
    expect(press("- [ ] open\n- [x] buy| milk")).toBe("NOT HANDLED");
    expect(press("- [ ] open|")).toBe("NOT HANDLED");
    expect(press("- [x] |")).toBe("NOT HANDLED");
    const state = EditorState.create({ doc: "- [x] buy milk", selection: { anchor: 6, head: 9 } });
    const view = { state, dispatch: () => {} } as unknown as EditorView;
    expect(checkedTaskEnter(view)).toBe(false);
  });
});

// Code is literal: Enter in a ```diff block went on with "- ", in a numbered sample it
// rewrote the untouched "2. second" to "3.", an empty YAML "  - " was dedented.
describe("Enter inside code is a plain line break", () => {
  /** Enter with the caret at `|`, in a markdown-parsed state; "NOT HANDLED" when the list
   *  commands step aside (CodeMirror's own Enter then breaks the line). */
  const pressMd = (src: string, command: (view: EditorView) => boolean = listEnter): string => {
    const doc = src.replace("|", "");
    const base = EditorState.create({ doc, selection: { anchor: src.indexOf("|") }, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    const state = base.update({}).state;
    let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
    const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
    if (!command(view)) return "NOT HANDLED";
    return state.update(spec!).state.doc.toString();
  };

  it("doesn't continue a diff's \"- \" or a sample list's numbers", () => {
    expect(pressMd("```diff\n- old line|\n+ new line\n```")).toBe("NOT HANDLED");
    expect(pressMd("```\n1. first|\n2. second\n```")).toBe("NOT HANDLED");
    expect(pressMd("~~~python\n* args|\n~~~")).toBe("NOT HANDLED");
    expect(pressMd("Text\n\n    - item|\n")).toBe("NOT HANDLED");
  });

  it("leaves an empty YAML item and a ticked sample task alone", () => {
    expect(pressMd("```yaml\nitems:\n  - |\n```")).toBe("NOT HANDLED");
    expect(pressMd("```md\n- [ ] open\n- [x] done|\n```", checkedTaskEnter)).toBe("NOT HANDLED");
  });

  it("still continues a list outside code, and one right after a block", () => {
    expect(pressMd("- a|")).toBe("- a\n- ");
    expect(pressMd("```\ncode\n```\n1. a|")).toBe("```\ncode\n```\n1. a\n2. ");
    expect(pressMd("- [ ] open\n- [x] done|", checkedTaskEnter)).toBe("- [ ] open\n- [ ] \n- [x] done");
  });
});
