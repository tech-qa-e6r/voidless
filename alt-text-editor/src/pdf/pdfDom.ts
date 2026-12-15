// Reading boxes and text off the reader's text layers. A Range's own getClientRects also
// returns the box of every element it holds whole — a span's box over its text's, and,
// mid-drag, the .endOfContent block the size of the page (pdfTextSelect.ts) — so boxes are
// taken from the text nodes alone.

import type { ClientBox } from "./pdfGeometry";
import type { FindHit } from "./pdfFind";

/** The part of `range` inside `root` (null when they don't meet). */
export function clipRange(range: Range, root: Node): Range | null {
  if (!range.intersectsNode(root)) return null;
  const out = document.createRange();
  out.selectNodeContents(root);
  if (range.compareBoundaryPoints(Range.START_TO_START, out) > 0) out.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(Range.END_TO_END, out) < 0) out.setEnd(range.endContainer, range.endOffset);
  return out;
}

/** Letters and digits a highlight widens out to — not those of scripts written without
 *  spaces (Chinese, Japanese, Thai…), where the "word" would be the whole line. */
const WORD = /[\p{L}\p{N}\p{M}]/u;
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const isWordChar = (c: string | undefined) => !!c && WORD.test(c) && !UNSPACED.test(c);

/** [start, end) of `text` widened to whole words where an end falls inside one, as Books
 *  and Kindle highlight: a drag that stops mid-word doesn't leave half of it marked. */
export function snapToWords(text: string, start: number, end: number): [number, number] {
  if (isWordChar(text[start - 1]) && isWordChar(text[start])) while (isWordChar(text[start - 1])) start--;
  if (isWordChar(text[end - 1]) && isWordChar(text[end])) while (isWordChar(text[end])) end++;
  return [start, end];
}

/** A copy of `range` with its ends moved out to whole words, each within its own text node. */
export function snapRangeToWords(range: Range): Range {
  const out = range.cloneRange();
  const a = out.startContainer, b = out.endContainer;
  if (a instanceof Text) out.setStart(a, snapToWords(a.data, out.startOffset, out.startOffset)[0]);
  if (b instanceof Text) out.setEnd(b, snapToWords(b.data, out.endOffset, out.endOffset)[1]);
  return out;
}

const TEXT_NODE = 3;

/** The text `range` covers, a <br> as a line break. Range.toString() reads text nodes
 *  alone, and the text layer ends a line with a <br> (pdf.js adds no space): "brown" at a
 *  line's end and "fox" on the next came out "brownfox". */
export function rangeText(range: Range): string {
  let out = "";
  const walk = (node: Node) => {
    if (!range.intersectsNode(node)) return;
    if (node.nodeType === TEXT_NODE) {
      const { data } = node as Text;
      out += data.slice(node === range.startContainer ? range.startOffset : 0, node === range.endContainer ? range.endOffset : data.length);
    } else if (node.nodeName === "BR") out += "\n";
    else node.childNodes.forEach(walk);
  };
  walk(range.commonAncestorContainer);
  return out;
}

/** The boxes (client px) of the text `range` covers inside `root`. */
export function rangeTextBoxes(range: Range, root: Node): ClientBox[] {
  const boxes: ClientBox[] = [];
  const part = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (!range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end <= start) continue;
    part.setStart(node, start);
    part.setEnd(node, end);
    for (const r of part.getClientRects()) boxes.push({ left: r.left, top: r.top, width: r.width, height: r.height });
  }
  return boxes;
}

/** The boxes of a find match, from the text layer's spans (one per text run). */
export function hitTextBoxes(divs: HTMLElement[], hit: FindHit): ClientBox[] {
  const a = divs[hit.start.run]?.firstChild, b = divs[hit.end.run]?.firstChild;
  if (!(a instanceof Text) || !(b instanceof Text)) return [];
  const range = document.createRange();
  try {
    range.setStart(a, Math.min(hit.start.offset, a.length));
    range.setEnd(b, Math.min(hit.end.offset, b.length));
  } catch {
    return [];
  }
  const root = a.parentElement?.closest(".textLayer");
  return root ? rangeTextBoxes(range, root) : [];
}

/** The client box of an element (as plain numbers). */
export function boxOf(el: Element): ClientBox {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}
