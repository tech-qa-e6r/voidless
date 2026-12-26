import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { livePreviewExtensions } from "../../alt-text-editor/src/livePreview";
import { calloutExtension } from "../../alt-text-editor/src/callouts";
import { fenceGuardExtension } from "../../alt-text-editor/src/fenceGuard";
import {
  getFmEnd,
  parseFmFields,
  bracketSkipCount,
  listFoldEndLine,
  wikiNameAt,
  slashQueryStart,
  toggleInlineMark,
  type InlineMark,
  asEditorText,
  changedSlice,
  isNotFoundError,
} from "../../alt-text-editor/src/editorUtils";

/** Run a toggle on "text [selected] text" (or "te|xt" for a caret); show the result the same way. */
function toggle(marked: string, mark: InlineMark, blockMarks = false): string {
  const caret = marked.indexOf("|");
  const from = caret >= 0 ? caret : marked.indexOf("[");
  const doc = marked.replace(/[[\]|]/g, "");
  const to = caret >= 0 ? caret : marked.indexOf("]") - 1;
  const r = toggleInlineMark(doc, from, to, mark, blockMarks);
  let out = doc;
  for (const c of [...r.changes].reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return r.anchor === r.head
    ? out.slice(0, r.anchor) + "|" + out.slice(r.anchor)
    : out.slice(0, r.anchor) + "[" + out.slice(r.anchor, r.head) + "]" + out.slice(r.head);
}

/** The same with «selection» marks, for text holding brackets and bars of its own. */
function toggleSel(marked: string, mark: InlineMark): string {
  const from = marked.indexOf("«");
  const doc = marked.replace(/[«»]/g, "");
  const r = toggleInlineMark(doc, from, marked.indexOf("»") - 1, mark);
  let out = doc;
  for (const c of [...r.changes].reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out.slice(0, r.anchor) + "«" + out.slice(r.anchor, r.head) + "»" + out.slice(r.head);
}

describe("toggleInlineMark", () => {
  it("wraps a selection and keeps it on the text", () => {
    expect(toggle("a [word] b", "*")).toBe("a *[word]* b");
    expect(toggle("a [word] b", "**")).toBe("a **[word]** b");
    expect(toggle("a [word] b", "~~")).toBe("a ~~[word]~~ b");
  });

  it("unwraps when the marks are just outside the selection, or at its edges", () => {
    expect(toggle("a *[word]* b", "*")).toBe("a [word] b");
    expect(toggle("a [**word**] b", "**")).toBe("a [word] b");
    expect(toggle("a ~~[word]~~ b", "~~")).toBe("a [word] b");
  });

  it("tells italic from bold by the run of asterisks", () => {
    expect(toggle("a **[word]** b", "*")).toBe("a ***[word]*** b"); // italic on bold
    expect(toggle("a ***[word]*** b", "*")).toBe("a **[word]** b"); // italic off bold-italic
    expect(toggle("a ***[word]*** b", "**")).toBe("a *[word]* b"); // bold off bold-italic
    expect(toggle("a *[word]* b", "**")).toBe("a ***[word]*** b");
  });

  it("leaves the selection's edge spaces outside the marks", () => {
    expect(toggle("a[ word ]b", "**")).toBe("a **[word]** b");
  });

  it("takes the word at the caret", () => {
    expect(toggle("say he|llo now", "*")).toBe("say *[hello]* now");
    expect(toggle("say *he|llo* now", "*")).toBe("say [hello] now");
  });

  it("at the end of marked words, right before the closing mark, steps out of it (⌘B, type, ⌘B)", () => {
    expect(toggle("say **bold|** now", "**")).toBe("say **bold**| now");
    expect(toggle("**bold|**", "**")).toBe("**bold**|");
    expect(toggle("*it|*", "*")).toBe("*it*|");
    expect(toggle("~~gone|~~ x", "~~")).toBe("~~gone~~| x");
    expect(toggle("__bold|__", "**")).toBe("__bold__|");
    // Bold inside italic: out of the bold, still in the italic.
    expect(toggle("***both|***", "**")).toBe("***both**|*");
    // In a list item, past its marker.
    expect(toggle("- **item|**", "**")).toBe("- **item**|");
  });

  it("gives an empty pair at a caret outside a word, and takes it back", () => {
    expect(toggle("start |", "*")).toBe("start *|*");
    expect(toggle("|", "**")).toBe("**|**");
    expect(toggle("start *|*", "*")).toBe("start |");
    expect(toggle("~~|~~", "~~")).toBe("|");
  });

  it("keeps a list, task, quote or heading marker out of the pair", () => {
    expect(toggle("[- one]", "**")).toBe("- **[one]**");
    expect(toggleSel("«- [ ] task»", "~~")).toBe("- [ ] ~~«task»~~");
    expect(toggle("[## Title]", "*")).toBe("## *[Title]*");
    expect(toggle("[- **one**]", "**")).toBe("- [one]");
  });

  it("over several lines, a pair on each line after its marker", () => {
    // One pair round them all ("**one\n- two**") made neither bold.
    expect(toggle("- [one\n- two]", "**")).toBe("- [**one**\n- **two**]");
    expect(toggle("[Para one\n\nPara two]", "**")).toBe("[**Para one**\n\n**Para two**]");
    expect(toggle("[> quoted\n> 1. item]", "*")).toBe("[> *quoted*\n> 1. *item*]");
    // A selection ending at the next line's start (a triple click) is one line.
    expect(toggle("[Hello\n]next", "**")).toBe("[**Hello**\n]next");
  });

  it("over several lines, off only when every line carries the mark, else on where it's missing", () => {
    expect(toggle("[**alpha**\n**beta**]", "**")).toBe("[alpha\nbeta]");
    expect(toggle("**[alpha**\n**beta]**", "**")).toBe("[alpha\nbeta]");
    expect(toggle("[**alpha**\nbeta]", "**")).toBe("[**alpha**\n**beta**]");
    expect(toggle("[- ~~one~~\n- ~~two~~]", "~~")).toBe("[- one\n- two]");
  });

  it("over several lines, takes in the other marks the selection stops by", () => {
    // Dragged over the shown text, the selection ends inside "~~quoted~~": "**~~quoted**~~" broke both.
    expect(toggle("[> ~~a~~\n> ~~quoted]~~", "**")).toBe("[> **~~a~~**\n> **~~quoted]~~**");
    expect(toggle("~~[a~~\nb]", "*")).toBe("*~~[a~~*\n*b*]");
  });

  it("over several lines, leaves code, table rows, rules and callout marks alone", () => {
    expect(toggle("[a\n```\ncode\n```\nb]", "**")).toBe("[**a**\n```\ncode\n```\n**b**]");
    expect(toggleSel("«a\n| x | y |\n---\nb»", "**")).toBe("«**a**\n| x | y |\n---\n**b**»");
    expect(toggle("[<!-- callout #4c8dff --> Title\nbody\n<!-- /callout -->]", "**"))
      .toBe("[<!-- callout #4c8dff --> **Title**\n**body**\n<!-- /callout -->]");
  });

  it("over several lines, leaves quoted code and tables and a heading's underline alone", () => {
    // "> **```**" stopped being a fence, and the code in the quote turned to text.
    expect(toggle("[> ```\n> code\n> ```\ntext]", "**")).toBe("[> ```\n> code\n> ```\n**text**]");
    // A quote that ends ends its code: the line after it is text again.
    expect(toggle("[> ```\n> code\ntext]", "*")).toBe("[> ```\n> code\n*text*]");
    // Inside a plain fence, "> ```" is code, not the fence's end.
    expect(toggle("[```\n> ```\nx\n```\ny]", "**")).toBe("[```\n> ```\nx\n```\n**y**]");
    expect(toggleSel("«a\n> | x | y |\nb»", "**")).toBe("«**a**\n> | x | y |\n**b**»");
    // A list item's own code block, opened on the item's line.
    expect(toggle("[- a\n- ```\n  code\n  ```\n- b]", "**")).toBe("[- **a**\n- ```\n  code\n  ```\n- **b**]");
    // Three backticks with one after them are inline code, not a fence: read as one, the
    // lines after it were skipped and the next real block's code got the marks.
    expect(toggle("[- ```x``` y\n- b\n```\ncode\n```\nc]", "**")).toBe("[- **```x``` y**\n- **b**\n```\ncode\n```\n**c**]");
    expect(toggle("[```x``` y\nb]", "**")).toBe("[**```x``` y**\n**b**]");
    expect(toggle("[a\n````js title\ncode\n````\nb]", "*")).toBe("[*a*\n````js title\ncode\n````\n*b*]");
    // "**===**" turned the heading above into a paragraph.
    expect(toggle("[Title\n===\ntext]", "**")).toBe("[**Title**\n===\n**text**]");
    expect(toggle("[> Title\n> --\n> text]", "~~")).toBe("[> ~~Title~~\n> --\n> ~~text~~]");
  });

  it("keeps a block's hidden mark \" ^id\" out of the pair, so links to the block still find it", () => {
    expect(toggle("[one ^abc12\ntwo ^def34\nthree]", "**", true)).toBe("[**one** ^abc12\n**two** ^def34\n**three**]");
    expect(toggle("[**one** ^abc12\n**two** ^def34]", "**", true)).toBe("[one ^abc12\ntwo ^def34]");
    expect(toggle("[- one ^abc12]", "**", true)).toBe("- **[one]** ^abc12");
    expect(toggle("[**one** ^abc12]", "**", true)).toBe("[one] ^abc12");
    // Stopped by the hidden marks before it, the selection takes them in.
    expect(toggle("[~~a~~\n~~b]~~ ^x1", "~~", true)).toBe("[a\nb] ^x1");
    // In a table cell " ^id" is text, and is selected with the rest.
    expect(toggle("[2 ^10]", "**")).toBe("**[2 ^10]**");
    // A caret past the mark (the app put it there: a note opened at it, an undo) goes in
    // front of it: "****" behind the mark took it off the line's end.
    expect(toggle("one ^abc12|", "**", true)).toBe("one**|** ^abc12");
    expect(toggle("one ^ab|c12", "*", true)).toBe("one*|* ^abc12");
    expect(toggle("2 ^10|", "**")).toBe("2 ^10**|**");
  });

  it("leaves the marks in code, escapes and link targets alone, and takes the pair round them off", () => {
    // The "**" in the code was read as the pair's end: ⌘B took it out of the code instead.
    expect(toggle("[**Use `**kwargs` here**]", "**")).toBe("[Use `**kwargs` here]");
    expect(toggle("[*glob `*.md` files*]", "*")).toBe("[glob `*.md` files]");
    expect(toggle("[**a ``b**`c`` d**]", "**")).toBe("[a ``b**`c`` d]");
    expect(toggle("[*a \\* b*]", "*")).toBe("[a \\* b]");
    expect(toggleSel("«**see [x](http://a.b/**c) d**»", "**")).toBe("«see [x](http://a.b/**c) d»");
    expect(toggle("[**Run `ls src/**/*.ts` first**\n**pow `x**2` ok**]", "**", true)).toBe("[Run `ls src/**/*.ts` first\npow `x**2` ok]");
    // Half-bold round code: the marks outside the code go, the code's stay.
    expect(toggle("[**a** `**` **b**]", "**")).toBe("**[a `**` b]**");
    // An unclosed backtick is text, so its neighbours' marks still count.
    expect(toggle("[**a** ` **b**]", "**")).toBe("**[a ` b]**");
  });

  it("[dos] finishes fast on a crafted line of unclosed link targets", () => {
    // Each "](" read on to the line's end: 100k characters took seconds.
    const line = `**${"](".repeat(50000)}**`;
    const t0 = performance.now();
    toggleInlineMark(line, 0, line.length, "**");
    toggleInlineMark(`${line}\n${line}`, 0, 2 * line.length + 1, "**", true);
    expect(performance.now() - t0).toBeLessThan(300);
  });

  it("takes marks off only when the two at the edges are one pair, else gives all of it the mark", () => {
    // "**Name**: x **y**": the first pair closes after "Name", and taking the outer two off
    // left "Name**: x **y". As ⌘B on a half-bold line elsewhere, all of it turns bold.
    expect(toggle("[**Name**: x **y**]", "**")).toBe("**[Name: x y]**");
    expect(toggle("**[Name**: x **y]**", "**")).toBe("**[Name: x y]**");
    expect(toggle("[**Name**: x **y**\n**Other**: z **w**]", "**")).toBe("[**Name: x y**\n**Other: z w**]");
    expect(toggle("[**Name: x y**\n**Other: z w**]", "**")).toBe("[Name: x y\nOther: z w]");
    expect(toggle("[*a* and *b*\n*c*]", "*")).toBe("[*a and b*\n*c*]");
    expect(toggle("[~~a~~ b ~~c~~\nx]", "~~")).toBe("[~~a b c~~\n~~x~~]");
    // Pairs inside that close themselves leave the outer one whole.
    expect(toggle("[**x **y** z**]", "**")).toBe("[x **y** z]");
    expect(toggle("[*a **b** c*\n*d*]", "*")).toBe("[a **b** c\nd]");
    // A lone mark between spaces is text, not a pair's end.
    expect(toggle("[**a ** b**\n**c**]", "**")).toBe("[a ** b\nc]");
    // Marked on one side only, the line turns one bold run (as Obsidian does), not a pair
    // round the old one ("****Name**: value**").
    expect(toggle("[- **Name**: value\n- **Other**: value]", "**")).toBe("[- **Name: value**\n- **Other: value**]");
    // A pair round a pair: the outer one comes off.
    expect(toggle("[- ****Name**: value**\n- ****Other**: value**]", "**")).toBe("[- **Name**: value\n- **Other**: value]");
  });

  it("takes bold off bold text wherever the selection lies among its hidden marks", () => {
    // Live preview hides "**" until the caret is inside, so a selection over a bold word starts
    // and ends anywhere among them — ⌘B added a second pair ("****word****").
    expect(toggle("a **[word]** b", "**")).toBe("a [word] b"); // the text only
    expect(toggle("a [**word**] b", "**")).toBe("a [word] b"); // the marks too
    expect(toggle("a [**word]** b", "**")).toBe("a [word] b"); // one side's marks
    expect(toggle("a **[word**] b", "**")).toBe("a [word] b");
    expect(toggle("a *[*word**] b", "**")).toBe("a [word] b"); // ends inside a mark
    expect(toggle("a **[word*]* b", "**")).toBe("a [word] b");
    expect(toggle("a[ **word** ]b", "**")).toBe("a [word] b"); // spaces round it
    expect(toggle("[**word]** b", "**")).toBe("[word] b");
    expect(toggle("- [**item]**", "**")).toBe("- [item]");
    expect(toggle("a [==**word**==] b", "**")).toBe("a [==word==] b"); // another mark round it
  });

  it("takes the whole run's bold off a part of it, as a caret in one of its words does", () => {
    expect(toggle("**one [two] three**", "**")).toBe("one [two] three");
    expect(toggle("**[one two] three**", "**")).toBe("[one two] three");
    expect(toggle("**one [two three]**", "**")).toBe("one [two three]");
    expect(toggle("**hello wo|rld** x", "**")).toBe("hello [world] x");
    expect(toggle("~~one [two] three~~", "~~")).toBe("one [two] three");
    expect(toggle("*one [two] three*", "*")).toBe("one [two] three");
  });

  it("takes only the mark asked for off bold italic, and reads __bold__ and _italic_ too", () => {
    expect(toggle("a [***word***] b", "**")).toBe("a [*word*] b");
    expect(toggle("a [***word***] b", "*")).toBe("a [**word**] b");
    expect(toggle("a ***[word***] b", "*")).toBe("a **[word**] b");
    expect(toggle("a __[word]__ b", "**")).toBe("a [word] b");
    expect(toggle("a [__word__] b", "**")).toBe("a [word] b");
    expect(toggle("a _[word]_ b", "*")).toBe("a [word] b");
    expect(toggle("a [___word___] b", "**")).toBe("a [_word_] b");
    // Bold on italic goes inside its marks, as on "*word*".
    expect(toggle("a _[word]_ b", "**")).toBe("a _**[word]**_ b");
  });

  it("gives a partly bold selection one bold run, as Obsidian does", () => {
    expect(toggle("[**hello** world]", "**")).toBe("**[hello world]**");
    expect(toggle("some **bold [text** on the line]", "**")).toBe("some **bold [text on the line]**");
    expect(toggle("[a **word**] b", "**")).toBe("**[a word]** b");
    expect(toggle("[a **b** c]", "**")).toBe("**[a b c]**");
    expect(toggle("[__hello__ world]", "**")).toBe("**[hello world]**");
    expect(toggle("[***a*** b]", "**")).toBe("**[*a* b]**");
    expect(toggle("[*a* b]", "*")).toBe("*[a b]*");
    expect(toggle("[a ~~b~~]", "~~")).toBe("~~[a b]~~");
    // Right against a run, it joins it: "**a****b**" reads as one bold run with "****" in it.
    expect(toggle("**a**[b]", "**")).toBe("**a[b]**");
    expect(toggle("[a]**b**", "**")).toBe("**[a]b**");
    // And off again, all bold now.
    expect(toggle("**[hello world]**", "**")).toBe("[hello world]");
  });

  it("reads bold runs with only spaces between them as bold all through", () => {
    // It looks bold all over: ⌘B merging them into one run changed nothing on screen.
    expect(toggle("[**a** **b**]", "**")).toBe("[a b]");
    expect(toggle("**a [b** **c] d**", "**")).toBe("a [b c] d");
    // Text between them that isn't bold makes it partly bold.
    expect(toggle("[**a**, **b**]", "**")).toBe("**[a, b]**");
  });

  it("takes off every pair round the text, so it doesn't stay bold", () => {
    // What the old toggle left on a part of a run: "**one **two** three**".
    expect(toggle("**one **[two]** three**", "**")).toBe("one [two] three");
    expect(toggle("[****word****]", "**")).toBe("[word]");
    // Selected only the marks of a run: that run.
    expect(toggle("**word[**]", "**")).toBe("word|");
  });

  it("over several lines, takes bold off lines selected partway into their runs", () => {
    expect(toggle("**on[e**\n**tw]o**", "**")).toBe("on[e\ntw]o");
    expect(toggle("- **a [b**\n- **c] d**", "**")).toBe("- a [b\n- c] d");
    expect(toggle("[**a** **b**\n**c**]", "**")).toBe("[a b\nc]");
    expect(toggle("[- **a** b\n- **c**]", "**")).toBe("[- **a b**\n- **c**]");
  });

  it("gives one change on a line, which a table cell types in for its own ⌘Z", () => {
    expect(toggleInlineMark("a **word** b", 4, 8, "**").changes).toEqual([{ from: 2, to: 10, insert: "word" }]);
    expect(toggleInlineMark("**a** b", 0, 7, "**").changes).toEqual([{ from: 3, to: 7, insert: " b**" }]);
  });
});

describe("toggleInlineMark against the editor's guards", () => {
  // As EditorPane's toggleMark dispatches it, on a note the parser went through.
  const guards = [markdown({ base: markdownLanguage }), livePreviewExtensions, calloutExtension, fenceGuardExtension];
  function bold(doc: string, mark: InlineMark = "**") {
    const s0 = EditorState.create({ doc, extensions: guards });
    ensureSyntaxTree(s0, doc.length, 1e9);
    const s = s0.update({}).state;
    const r = toggleInlineMark(doc, 0, doc.length, mark, true);
    return s.update({ changes: r.changes, selection: { anchor: r.anchor, head: r.head }, userEvent: "input" }).newDoc.toString();
  }

  it("bolds the text round a quoted or listed code block (a pair on its fences made the fence guard refuse all of it)", () => {
    expect(bold("> ```\n> code\n> ```\nafter")).toBe("> ```\n> code\n> ```\n**after**");
    expect(bold("- a\n- ```\n  code\n  ```\n- b")).toBe("- **a**\n- ```\n  code\n  ```\n- **b**");
  });

  it("keeps block marks at their lines' ends, both ways", () => {
    const on = bold("one ^abc12\ntwo ^def34\nthree");
    expect(on).toBe("**one** ^abc12\n**two** ^def34\n**three**");
    expect(bold(on)).toBe("one ^abc12\ntwo ^def34\nthree");
  });

  it("reads three backticks with one after them as inline code, as the parser does", () => {
    expect(bold("- ```x``` y\n- b\n```\ncode\n```\nc")).toBe("- **```x``` y**\n- **b**\n```\ncode\n```\n**c**");
  });

  it("takes bold off a selected bold word, as the live note dispatches it, the selection kept on it", () => {
    for (const [from, to] of [[4, 8], [2, 10], [2, 8], [4, 10], [3, 9]]) {
      const doc = "a **word** b ^abc12";
      const s0 = EditorState.create({ doc, selection: { anchor: from, head: to }, extensions: guards });
      ensureSyntaxTree(s0, doc.length, 1e9);
      const s = s0.update({}).state;
      const r = toggleInlineMark(doc, from, to, "**", true);
      const tr = s.update({ changes: r.changes, selection: { anchor: r.anchor, head: r.head }, userEvent: "input" });
      expect(tr.newDoc.toString()).toBe("a word b ^abc12");
      expect(tr.state.sliceDoc(tr.newSelection.main.from, tr.newSelection.main.to)).toBe("word");
    }
  });

  it("puts the empty pair of a caret past a block mark in front of it", () => {
    const doc = "one ^abc12";
    const s0 = EditorState.create({ doc, selection: { anchor: doc.length }, extensions: guards });
    ensureSyntaxTree(s0, doc.length, 1e9);
    const s = s0.update({}).state;
    const r = toggleInlineMark(doc, doc.length, doc.length, "**", true);
    const tr = s.update({ changes: r.changes, selection: { anchor: r.anchor, head: r.head }, userEvent: "input" });
    expect(tr.newDoc.toString()).toBe("one**** ^abc12");
    expect(tr.newSelection.main.head).toBe(5);
  });
});

describe("slashQueryStart", () => {
  it("opens on a slash at the line start or after whitespace", () => {
    expect(slashQueryStart("/")).toBe(1);
    expect(slashQueryStart("/таб")).toBe(1);
    expect(slashQueryStart("текст /будил")).toBe("текст /".length);
    expect(slashQueryStart("- [ ] /чек")).toBe("- [ ] /".length);
    expect(slashQueryStart("\t/insert t")).toBe(2); // several words are one query
  });

  it("keeps a slash inside a word as text", () => {
    // Each of these fuzzy-matched a command, and Enter at the line end ran it.
    for (const s of ["1500 руб/мес", "и/или", "пульс 60 уд/мин", "client/server", "https://x.com/test", "30/09"]) {
      expect(slashQueryStart(s)).toBe(-1);
    }
  });

  it("closes once the query stops being words", () => {
    expect(slashQueryStart("A / B")).toBe(-1); // a space straight after the slash
    expect(slashQueryStart("/путь/дальше")).toBe(-1); // a second slash inside the word
    expect(slashQueryStart("/таб.")).toBe(-1);
  });
});

describe("wikiNameAt", () => {
  it("resolves a click inside the link name", () => {
    expect(wikiNameAt("see [[foo]] now", 7)).toBe("foo");
  });

  it("resolves a click on the closing ]] of a trailing link", () => {
    const t = "see [[foo]]";
    expect(wikiNameAt(t, t.length)).toBe("foo"); // caret at very end, past "]]"
  });

  it("resolves on the opening [[", () => {
    expect(wikiNameAt("see [[foo]]", 4)).toBe("foo");
  });

  it("returns null outside any link", () => {
    expect(wikiNameAt("see [[foo]] now", 14)).toBeNull();
    expect(wikiNameAt("no links here", 3)).toBeNull();
  });

  it("picks the link that contains the position when several are present", () => {
    const t = "[[a]] mid [[bb]]";
    expect(wikiNameAt(t, 12)).toBe("bb");
    expect(wikiNameAt(t, 1)).toBe("a");
  });

  it("ignores an empty link", () => {
    expect(wikiNameAt("[[]]", 2)).toBeNull();
  });
});

describe("listFoldEndLine", () => {
  const at = (lines: string[]) => listFoldEndLine((n) => lines[n], lines.length, 0);

  it("folds a list item down to its last deeper child", () => {
    expect(at(["- parent", "  - child", "  - child2", "- sibling"])).toBe(2);
  });

  it("returns -1 for an item with no children", () => {
    expect(at(["- lonely", "- sibling"])).toBe(-1);
  });

  it("returns -1 for a non-list line", () => {
    expect(at(["just text", "  more"])).toBe(-1);
  });

  it("works for checklists and ordered lists", () => {
    expect(at(["- [ ] task", "  - [x] sub"])).toBe(1);
    expect(at(["1. first", "   2. nested"])).toBe(1);
  });

  it("measures tabs as columns, as the list is drawn", () => {
    // "    - b" stands level with "\t- a" on screen: a sibling, not a child to hide.
    expect(at(["\t- a", "    - b"])).toBe(-1);
    expect(at(["\t- a", "\t\t- b"])).toBe(1);
  });

  it("an outline-numbered item folds too", () => {
    expect(at(["1.2. item", "  - sub"])).toBe(1);
  });

  it("includes blank lines between children but not trailing blanks", () => {
    expect(at(["- p", "  - a", "", "  - b", "", "next"])).toBe(3);
  });

  it("stops at a sibling/shallower line", () => {
    expect(at(["- p", "  - a", "- q", "  - b"])).toBe(1);
  });
});

describe("bracketSkipCount", () => {
  it("jumps past ]] of a wiki-link (Tab)", () => {
    expect(bracketSkipCount("see [[note", "]] more", false)).toBe(2);
  });

  it("jumps past ]] of a wiki-link (→, onlyWiki)", () => {
    expect(bracketSkipCount("see [[note", "]] more", true)).toBe(2);
  });

  it("skips a single ) of a regular link on Tab but not on →", () => {
    expect(bracketSkipCount("[text](url", ") x", false)).toBe(1);
    expect(bracketSkipCount("[text](url", ") x", true)).toBe(0);
  });

  it("skips a single ] only when its [ opener is on the line", () => {
    expect(bracketSkipCount("a [b", "] c", false)).toBe(1);
    expect(bracketSkipCount("plain", "] c", false)).toBe(0);
  });

  it("does not skip ]] without a [[ opener (avoids hijacking indent)", () => {
    expect(bracketSkipCount("plain text", "]] x", false)).toBe(0);
  });

  it("returns 0 when the caret is not before a closer", () => {
    expect(bracketSkipCount("- item ", "text", false)).toBe(0);
  });
});

// Smoke tests for the frontmatter helpers — pure functions, called in isolation.
describe("parseFmFields", () => {
  it("parses frontmatter into fields and body", () => {
    const { fields, body } = parseFmFields(
      "---\ntitle: Hello\ntags: a\n---\nBody text"
    );
    expect(fields).toEqual([
      { key: "title", value: "Hello" },
      { key: "tags", value: "a" },
    ]);
    expect(body).toBe("Body text");
  });

  it("a list on lines of its own comes with its items (it read as an empty value)", () => {
    const { fields } = parseFmFields("---\ntags:\n  - alpha\n  - beta\r\nstatus: open\n---\n");
    expect(fields).toEqual([
      { key: "tags", value: "", list: ["alpha", "beta"] },
      { key: "status", value: "open" },
    ]);
  });

  it("a list written at column 0 (\"tags:\\n- a\") comes with its items too", () => {
    const { fields } = parseFmFields("---\ntags:\n- alpha\n\n- beta\nstatus: open\n---\n");
    expect(fields).toEqual([
      { key: "tags", value: "", list: ["alpha", "beta"] },
      { key: "status", value: "open" },
    ]);
  });

  it("list items with \":\" in them (links, times) are items, not fields", () => {
    const { fields } = parseFmFields("---\nlinks:\n- https://x.com\n- b\n- c\nstatus: o\n---\n");
    expect(fields).toEqual([
      { key: "links", value: "", list: ["https://x.com", "b", "c"] },
      { key: "status", value: "o" },
    ]);
    expect(parseFmFields("---\ntimes:\n  - 10:30\n---\n").fields).toEqual([{ key: "times", value: "", list: ["10:30"] }]);
  });

  it("\"- …\" lines under a key with a value, and comments, aren't fields", () => {
    const { fields } = parseFmFields("---\nDate: 28/10/2026\n- at: 10:00\n# old: x\n  # status: a | b\ntags: # mine\n- a\n# gone\n- b\n---\n");
    expect(fields).toEqual([
      { key: "Date", value: "28/10/2026" },
      { key: "tags", value: "", list: ["a", "b"] },
    ]);
  });

  it("returns empty fields and original content when there is no frontmatter", () => {
    const { fields, body } = parseFmFields("just a plain body");
    expect(fields).toEqual([]);
    expect(body).toBe("just a plain body");
  });
});

describe("getFmEnd", () => {
  it("returns a positive offset for content with frontmatter", () => {
    expect(getFmEnd("---\ntitle: x\n---\nbody")).toBeGreaterThan(0);
  });

  it("returns 0 for content without frontmatter", () => {
    expect(getFmEnd("no frontmatter here")).toBe(0);
  });
});

// Edge cases for the frontmatter regexes (they explicitly allow a leading BOM
// and CRLF line endings — both easy to break when touching the patterns).
describe("frontmatter edge cases", () => {
  it("getFmEnd handles a leading BOM", () => {
    expect(getFmEnd("\uFEFF---\ntitle: x\n---\nbody")).toBeGreaterThan(0);
  });

  it("getFmEnd handles CRLF line endings", () => {
    expect(getFmEnd("---\r\ntitle: x\r\n---\r\nbody")).toBeGreaterThan(0);
  });

  it("getFmEnd matches frontmatter with no trailing body", () => {
    expect(getFmEnd("---\ntitle: x\n---")).toBeGreaterThan(0);
  });

  it("parseFmFields strips a leading BOM and still parses fields", () => {
    const { fields, body } = parseFmFields("\uFEFF---\ntitle: Hello\n---\nBody");
    expect(fields).toEqual([{ key: "title", value: "Hello" }]);
    expect(body).toBe("Body");
  });

  it("parseFmFields trims CR from values under CRLF", () => {
    const { fields } = parseFmFields("---\r\ntitle: Hello\r\n---\r\nBody");
    expect(fields).toEqual([{ key: "title", value: "Hello" }]);
  });
});

describe("asEditorText (a file changed on disk, diffed against the doc)", () => {
  const doc = "# Ideas\n\n## Trips\nGo hiking\n\n## Books\nRead more.";
  it("a CRLF file differing by one word gives a one-word change, not the whole body", () => {
    const disk = doc.replace("more", "less").replace(/\n/g, "\r\n");
    expect(changedSlice(doc, disk).from).toBe(7); // raw: from the first line break on
    expect(changedSlice(doc, asEditorText(disk))).toEqual({ from: doc.indexOf("more"), to: doc.indexOf("more") + 4, insert: "less" });
  });
  it("is the same text when only the line breaks differ; lone CRs too", () => {
    expect(asEditorText(doc.replace(/\n/g, "\r\n"))).toBe(doc);
    expect(asEditorText("a\rb\r\nc")).toBe("a\nb\nc");
    expect(asEditorText(doc)).toBe(doc);
  });
});

describe("isNotFoundError (a note gone from disk vs another read error)", () => {
  it("knows a missing file on macOS and Windows", () => {
    expect(isNotFoundError("No such file or directory (os error 2)")).toBe(true);
    expect(isNotFoundError(new Error("The system cannot find the file specified. (os error 2)"))).toBe(true);
    expect(isNotFoundError("The system cannot find the path specified. (os error 3)")).toBe(true);
  });
  it("doesn't call a lock or a missing permission 'not found'", () => {
    expect(isNotFoundError("Access is denied. (os error 5)")).toBe(false);
    expect(isNotFoundError("The process cannot access the file because it is being used by another process. (os error 32)")).toBe(false);
    expect(isNotFoundError("Permission denied (os error 13)")).toBe(false);
    expect(isNotFoundError("forbidden path: /x/y.md")).toBe(false);
  });
});

