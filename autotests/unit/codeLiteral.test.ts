import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { posInCode, markedSpans, HIGHLIGHT_RE, STRIKE_RE, HIGHLIGHT_TYPING_RE, STRIKE_TYPING_RE } from "../../alt-text-editor/src/livePreview";

const stateOf = (doc: string) => EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
/** Is the marker at the first `needle` inside code? */
const inCode = (doc: string, needle: string) => posInCode(stateOf(doc), doc.indexOf(needle));

describe("posInCode — the ==highlight== and ~~strike~~ scans skip code", () => {
  it("finds markers between backticks", () => {
    expect(inCode("try `~~struck~~` here", "~~")).toBe(true);
    expect(inCode("and `==highlighted==` too", "==")).toBe(true);
  });

  it("finds an equality inside a fenced block (it lost both operators)", () => {
    const doc = "Code:\n\n```js\nif (a == 1 || b == 2) return;\n```\n";
    expect(inCode(doc, "==")).toBe(true);
  });

  it("finds markers in an indented code block", () => {
    expect(inCode("Text\n\n    x ~~y~~ z\n", "~~")).toBe(true);
  });

  it("leaves markup in plain text alone", () => {
    expect(inCode("Plain ==real highlight== text", "==")).toBe(false);
    expect(inCode("- item with ~~done~~ part", "~~")).toBe(false);
    expect(inCode("`code` then ==after== it", "==")).toBe(false);
  });
});

describe("markedSpans — a highlight never opens or closes inside code", () => {
  const spans = (doc: string, re: RegExp) => {
    const st = stateOf(doc);
    return markedSpans(doc, 0, re, (p) => posInCode(st, p)).map(({ start, end }) => doc.slice(start, end));
  };

  it("an `==` in prose is not closed by one inside backticks", () => {
    // A changelog line that lit up from "== and ~~" to the middle of `a == 1`.
    const doc = "Fixed: == and ~~ inside code stay as typed — `a == 1 || b == 2` no longer breaks";
    expect(spans(doc, /==([^=\n]+)==/)).toEqual([]);
  });

  it("a real highlight before code still works", () => {
    expect(spans("Plain ==real== then `x == 1`", /==([^=\n]+)==/)).toEqual(["==real=="]);
  });

  it("strikethrough the same way", () => {
    expect(spans("a ~~b `c ~~ d` e", /~~([^~\n]+)~~/)).toEqual([]);
    expect(spans("a ~~done~~ and `x`", /~~([^~\n]+)~~/)).toEqual(["~~done~~"]);
  });
});

// "if x == 1 and y == 2" lost both operators and highlighted " 1 and y ": the text of a
// mark neither starts nor ends with a space, as markdown-it-mark (Obsidian) and GFM ask.
describe("HIGHLIGHT_RE / STRIKE_RE — markers hug the text", () => {
  const spans = (doc: string, re: RegExp) => {
    const st = stateOf(doc);
    return markedSpans(doc, 0, re, (p) => posInCode(st, p)).map(({ start, end }) => doc.slice(start, end));
  };

  it("an operator in prose is no highlight", () => {
    expect(spans("if x == 1 and y == 2 then", HIGHLIGHT_RE)).toEqual([]);
    expect(spans("from ~~ to ~~ here", STRIKE_RE)).toEqual([]);
  });

  it("real marks still are, one letter long or several words", () => {
    expect(spans("an ==important note== and ==x==", HIGHLIGHT_RE)).toEqual(["==important note==", "==x=="]);
    expect(spans("a ~~done task~~ b", STRIKE_RE)).toEqual(["~~done task~~"]);
  });

  it("a run of markers alone is none (what typing == leaves for a moment)", () => {
    expect(spans("a ==== b ===== c", HIGHLIGHT_RE)).toEqual([]);
  });

  // Typing words into an auto-closed "==|==", each space turned the highlight off for a
  // keystroke: "==important |==" is no span by the strict rule.
  const typed = (doc: string, re: RegExp, typing: RegExp) => {
    const st = stateOf(doc.replace("|", ""));
    const caret = doc.indexOf("|");
    const text = doc.replace("|", "");
    return markedSpans(text, 0, re, (p) => posInCode(st, p), { caret, re: typing }).map(({ start, end }) => text.slice(start, end));
  };

  it("the span closing right where typing left the caret may end in a space", () => {
    expect(typed("==important |==", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual(["==important =="]);
    expect(typed("a ~~done |~~ b", STRIKE_RE, STRIKE_TYPING_RE)).toEqual(["~~done ~~"]);
    expect(typed("==x== and ==two |==", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual(["==x==", "==two =="]);
    // An earlier would-be span holding this one's opening doesn't hide it.
    expect(typed("==a ==b |==", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual(["==b =="]);
  });

  it("only that span: elsewhere, an opening space or prose operators stay no highlight", () => {
    expect(typed("==important ==|", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual([]);
    expect(typed("==left == and |x", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual([]);
    expect(typed("if x == 1 and y |== 2", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual([]);
    expect(typed("== x |==", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual([]);
    expect(typed("`==a |==`", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual([]);
  });

  it("a span already whole around the caret is left as the strict scan found it", () => {
    expect(typed("==ab|== and ==cd ==", HIGHLIGHT_RE, HIGHLIGHT_TYPING_RE)).toEqual(["==ab=="]);
  });
});

// A note explaining the syntax showed the picture inside the code pill.
describe("posInCode — an embed's `!` in code", () => {
  it("is in code between backticks and in a fence, not in prose", () => {
    expect(inCode("Use `![[shot.png]]` to embed", "!")).toBe(true);
    expect(inCode("Text\n\n```md\n![[shot.png]]\n```\n", "!")).toBe(true);
    expect(inCode("See ![[shot.png]] here", "!")).toBe(false);
  });
});
