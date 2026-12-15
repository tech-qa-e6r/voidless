import { describe, it, expect } from "vitest";
import {
  applyMatrix, fromPageRect, layoutStrip, mergeLineBoxes, pageIndexAt, pageLeft, pagesCrossing,
  pdfRectToPage, rectsBounds, rectsHit, spotAt, stripY, toPageRects, withPageSizes, type ClientBox,
} from "../../alt-text-editor/src/pdf/pdfGeometry";

// The PDF reader's geometry: a selection's boxes as fractions of the page (a highlight
// holds at any zoom), and the strip of pages one under another.

const box = (left: number, top: number, width: number, height: number): ClientBox => ({ left, top, width, height });
// Fractions are kept to five places.
const close = (a: number, b: number, digits = 4) => expect(a).toBeCloseTo(b, digits);

describe("mergeLineBoxes", () => {
  it("joins the spans of a line that touch or overlap into one box", () => {
    // "Hello" "world" with a word space between, and a span drawn twice (its text box and
    // the element's box come back alike).
    const out = mergeLineBoxes([box(10, 100, 40, 12), box(53, 100, 45, 12), box(53, 100, 45, 12)]);
    expect(out).toEqual([box(10, 100, 88, 12)]);
  });

  it("keeps two lines apart, top first, even when their boxes touch", () => {
    const out = mergeLineBoxes([box(10, 113, 50, 12), box(10, 100, 80, 13)]);
    expect(out).toEqual([box(10, 100, 80, 13), box(10, 113, 50, 12)]);
  });

  it("keeps columns apart: a gap wider than a word space", () => {
    const out = mergeLineBoxes([box(10, 100, 100, 12), box(300, 100, 100, 12)]);
    expect(out).toHaveLength(2);
    expect(out[0].left).toBe(10);
  });

  it("takes a superscript into its line", () => {
    const out = mergeLineBoxes([box(10, 100, 50, 12), box(60, 97, 5, 8)]);
    expect(out).toEqual([box(10, 97, 55, 15)]);
  });

  it("drops empty and broken boxes", () => {
    expect(mergeLineBoxes([box(10, 10, 0, 12), box(10, 10, 5, 0), box(NaN, 1, 1, 1)])).toEqual([]);
  });

  it("joins a chain whose ends only meet through the middle", () => {
    const out = mergeLineBoxes([box(0, 0, 10, 10), box(40, 0, 10, 10), box(9, 0, 32, 10)]);
    expect(out).toEqual([box(0, 0, 50, 10)]);
  });
});

describe("toPageRects / fromPageRect", () => {
  const page = box(100, 50, 400, 600);

  it("gives fractions of the page box, the same at any zoom", () => {
    const [r] = toPageRects([box(140, 110, 200, 12)], page);
    close(r.x, 0.1); close(r.y, 0.1); close(r.w, 0.5); close(r.h, 0.02);
    // The page shown twice as large (or under a 200 % interface zoom): the same fractions.
    const [z] = toPageRects([box(180, 170, 400, 24)], box(100, 50, 800, 1200));
    expect(z).toEqual(r);
  });

  it("cuts boxes at the page's edges and drops what's outside or a sliver", () => {
    const out = toPageRects([box(80, 40, 60, 20), box(600, 100, 50, 10), box(200, 200, 0.1, 10)], page);
    expect(out).toHaveLength(1);
    close(out[0].x, 0); close(out[0].y, 0); close(out[0].w, 0.1); close(out[0].h, 10 / 600);
  });

  it("keeps five decimal places", () => {
    const [r] = toPageRects([box(100 + 400 / 3, 50, 100, 12)], page);
    expect(r.x).toBe(0.33333);
  });

  it("is empty for a page with no size", () => {
    expect(toPageRects([box(1, 1, 5, 5)], box(0, 0, 0, 0))).toEqual([]);
  });

  it("comes back to the client box it was made of", () => {
    const b = box(140, 110, 200, 12);
    const [r] = toPageRects([b], page);
    const back = fromPageRect(r, page);
    close(back.left, b.left, 2); close(back.top, b.top, 2); close(back.width, b.width, 2); close(back.height, b.height, 2);
  });
});

describe("rectsHit / rectsBounds", () => {
  const rects = [{ x: 0.1, y: 0.1, w: 0.2, h: 0.02 }, { x: 0.1, y: 0.13, w: 0.1, h: 0.02 }];

  it("hits inside a box, with slack around it", () => {
    expect(rectsHit(rects, 0.2, 0.11)).toBe(true);
    expect(rectsHit(rects, 0.25, 0.14)).toBe(false);
    expect(rectsHit(rects, 0.205, 0.14, 0.01)).toBe(true);
  });

  it("bounds all boxes; none — null", () => {
    const b = rectsBounds(rects)!;
    close(b.x, 0.1); close(b.y, 0.1); close(b.w, 0.2); close(b.h, 0.05);
    expect(rectsBounds([])).toBeNull();
  });
});

describe("pdfRectToPage", () => {
  // A 612×792 pt page at scale 1 (pdf.js: [1, 0, 0, -1, 0, 792]) and the same turned 90°.
  const upright = [1, 0, 0, -1, 0, 792];

  it("flips PDF's bottom-up y to fractions from the top", () => {
    const r = pdfRectToPage([61.2, 712.8, 306, 792], upright, 612, 792)!;
    close(r.x, 0.1); close(r.y, 0); close(r.w, 0.4); close(r.h, 0.1);
  });

  it("follows the page's own rotation", () => {
    // /Rotate 90: viewport transform [0, 1, 1, 0, 0, 0], the page shown 792 wide, 612 tall.
    const r = pdfRectToPage([0, 0, 61.2, 79.2], [0, 1, 1, 0, 0, 0], 792, 612)!;
    close(r.x, 0); close(r.y, 0); close(r.w, 0.1); close(r.h, 0.1);
  });

  it("rejects a rect with no area or junk", () => {
    expect(pdfRectToPage([10, 10, 10, 50], upright, 612, 792)).toBeNull();
    expect(pdfRectToPage([NaN, 0, 1, 1], upright, 612, 792)).toBeNull();
    expect(pdfRectToPage([0, 0], upright, 612, 792)).toBeNull();
  });

  it("applyMatrix is the viewport's point transform", () => {
    expect(applyMatrix(upright, 10, 20)).toEqual([10, 772]);
  });
});

describe("layoutStrip", () => {
  const sizes = [{ w: 816, h: 1056 }, { w: 1056, h: 816 }, { w: 816, h: 1056 }];

  it("stacks pages with the gap between them and padding round the strip", () => {
    const l = layoutStrip(sizes, 0.5, 10, 16);
    expect(l.tops).toEqual([16, 16 + 528 + 10, 16 + 528 + 10 + 408 + 10]);
    expect(l.heights).toEqual([528, 408, 528]);
    expect(l.widths).toEqual([408, 528, 408]);
    expect(l.height).toBe(16 + 528 + 10 + 408 + 10 + 528 + 16);
    expect(l.width).toBe(528 + 32);
  });

  it("rounds sizes down to whole px", () => {
    const l = layoutStrip([{ w: 100.7, h: 50.9 }], 1, 10, 0);
    expect(l.widths).toEqual([100]);
    expect(l.heights).toEqual([50]);
  });

  it("pageIndexAt: the page at a height, the one above in a gap, clamped at the ends", () => {
    const l = layoutStrip(sizes, 0.5, 10, 16);
    expect(pageIndexAt(l, 0)).toBe(0);
    expect(pageIndexAt(l, 600)).toBe(1);
    expect(pageIndexAt(l, 548)).toBe(0); // in the gap under page 1
    expect(pageIndexAt(l, 1e6)).toBe(2);
  });

  it("pagesCrossing: the pages a band of the strip runs through", () => {
    const l = layoutStrip(sizes, 0.5, 10, 16);
    expect(pagesCrossing(l, 0, 100)).toEqual([0, 0]);
    expect(pagesCrossing(l, 500, 600)).toEqual([0, 1]);
    expect(pagesCrossing(l, 546, 560)).toEqual([1, 1]); // starts in the gap
    expect(pagesCrossing(layoutStrip([], 1), 0, 10)).toEqual([0, -1]);
  });

  it("spotAt / stripY: a spot and back", () => {
    const l = layoutStrip(sizes, 0.5, 10, 16);
    expect(spotAt(l, 16 + 264)).toEqual({ page: 1, y: 0.5 });
    expect(spotAt(l, 548)).toEqual({ page: 2, y: 0 }); // the gap reads as the next page's top
    expect(spotAt(l, 0)).toEqual({ page: 1, y: 0 });
    expect(stripY(l, { page: 2, y: 0.25 })).toBe(554 + 102);
    expect(stripY(l, { page: 99, y: 2 })).toBe(l.tops[2] + l.heights[2]);
    const y = 1100;
    expect(stripY(l, spotAt(l, y))).toBeCloseTo(y, 6);
  });

  it("pageLeft centres a page, or starts it at the padding when the strip is wider", () => {
    const l = layoutStrip(sizes, 1, 10, 16);
    expect(pageLeft(l, 816, 2000)).toBe(592);
    expect(pageLeft(l, 1056, 600)).toBe(16);
    expect(pageLeft(l, 816, 600)).toBe(136);
  });
});

describe("withPageSizes", () => {
  const a4 = { w: 794, h: 1123 }, wide = { w: 1123, h: 794 };

  it("puts the real sizes in, by page number, in a new array", () => {
    const sizes = [a4, a4, a4, a4];
    const next = withPageSizes(sizes, [2, 4], [wide, { ...a4 }]);
    expect(next).not.toBe(sizes);
    expect(next).toEqual([a4, wide, a4, a4]);
    expect(sizes).toEqual([a4, a4, a4, a4]);
  });

  it("is the same array when nothing changed: no new layout for nothing", () => {
    const sizes = [a4, a4];
    expect(withPageSizes(sizes, [1, 2], [{ ...a4 }, null])).toBe(sizes);
    // A page past the end (a stale answer) is left out.
    expect(withPageSizes(sizes, [3], [wide])).toBe(sizes);
  });
});
