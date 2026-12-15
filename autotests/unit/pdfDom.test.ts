import { describe, it, expect } from "vitest";
import { rangeText, snapToWords } from "../../alt-text-editor/src/pdf/pdfDom";
import { selectionText } from "../../alt-text-editor/src/pdf/pdfTextSelect";

// A new highlight widens out to whole words where the drag stopped mid-word.

const snapped = (text: string, start: number, end: number) => {
  const [a, b] = snapToWords(text, start, end);
  return text.slice(a, b);
};

describe("snapToWords", () => {
  it("widens both ends out to whole words", () => {
    const s = "Сухие гнал и лаяла мы о будет";
    expect(snapped(s, s.indexOf("нал"), s.indexOf("яла") + 1)).toBe("гнал и лаяла");
  });

  it("leaves ends already at a word's edge", () => {
    const s = "one two three";
    expect(snapped(s, 4, 7)).toBe("two");
    expect(snapped(s, 3, 8)).toBe(" two ");
  });

  it("stops at punctuation and hyphens", () => {
    const s = "где-то, мы";
    expect(snapped(s, 1, 2)).toBe("где");
    expect(snapped(s, 5, 6)).toBe("то");
  });

  it("keeps digits and accents in the word", () => {
    const s = "page 1234 café";
    expect(snapped(s, 6, 7)).toBe("1234");
    expect(snapped(s, 11, 12)).toBe("café");
  });

  it("doesn't widen in scripts written without spaces", () => {
    const s = "日本語のテキスト";
    expect(snapped(s, 1, 3)).toBe("本語");
  });

  it("works at the text's ends", () => {
    const s = "word";
    expect(snapped(s, 0, 4)).toBe("word");
    expect(snapped(s, 1, 3)).toBe("word");
  });
});

// Node has no DOM, so the text layer is a small stand-in tree, and the range one between
// two text positions, intersecting nodes as the DOM's does (document order).
interface FakeNode { nodeType: number; nodeName: string; data?: string; childNodes: FakeNode[] }
const text = (data: string): FakeNode => ({ nodeType: 3, nodeName: "#text", data, childNodes: [] });
const el = (nodeName: string, ...childNodes: FakeNode[]): FakeNode => ({ nodeType: 1, nodeName, childNodes });

function fakeRange(root: FakeNode, start: FakeNode, startOffset: number, end: FakeNode, endOffset: number): Range {
  const order = new Map<FakeNode, [number, number]>(); // first and last position in the subtree
  let n = 0;
  const visit = (node: FakeNode) => {
    const first = n++;
    node.childNodes.forEach(visit);
    order.set(node, [first, n - 1]);
  };
  visit(root);
  const [from] = order.get(start)!, [to] = order.get(end)!;
  const common = start === end ? start : root;
  return {
    startContainer: start, startOffset, endContainer: end, endOffset, commonAncestorContainer: common,
    intersectsNode: (node: FakeNode) => { const [a, b] = order.get(node)!; return a <= to && b >= from; },
  } as unknown as Range;
}

describe("rangeText / selectionText", () => {
  // Two lines, as pdf.js lays them out: spans, a <br> where a line ends, no space before it.
  const quick = text("The quick brown"), fox = text("fox jumps"), over = text(" over");
  const layer = el("DIV", el("SPAN", quick), el("BR"), el("SPAN", fox), el("SPAN", over));
  const same = (s: string) => s;

  it("reads a <br> as a line break", () => {
    expect(rangeText(fakeRange(layer, quick, 4, fox, 3))).toBe("quick brown\nfox");
    expect(selectionText(fakeRange(layer, quick, 4, fox, 3), same)).toBe("quick brown\nfox");
  });

  it("joins runs on one line as they are", () => {
    expect(rangeText(fakeRange(layer, fox, 4, over, 5))).toBe("jumps over");
  });

  it("reads part of one text node", () => {
    expect(rangeText(fakeRange(layer, quick, 10, quick, 15))).toBe("brown");
  });

  it("gives one line per line, without the spaces around a break", () => {
    const a = text("brown "), b = text(" fox ");
    const div = el("DIV", el("SPAN", a), el("BR"), el("BR"), el("SPAN", b), el("BR"));
    expect(selectionText(fakeRange(div, a, 0, b, 5), same)).toBe("brown\n\nfox");
  });

  it("opens ligatures and drops NUL characters", () => {
    const a = text("\ufb01ne\x00 day");
    expect(selectionText(fakeRange(a, a, 0, a, 8), (s) => s.normalize("NFKC"))).toBe("fine day");
  });
});
