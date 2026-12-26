// Where things sit in the PDF reader: boxes on a page as fractions of it (highlights,
// links, find matches — they hold at any zoom), and the pages stacked one under another
// in the scroll strip. Pure — see tests.

import type { PdfRect } from "./pdfMarks";
import type { PdfMatrix } from "./pdfjs-types";

/** A box in client px, as getBoundingClientRect / getClientRects give it. */
export interface ClientBox { left: number; top: number; width: number; height: number }

/** Less than this of the page across is nothing (a caret's zero-width box, an empty span). */
const MIN_FRACTION = 0.0005;
/** Fractions are kept to 5 places: a hundredth of a px on a page 1000 px tall, and a
 *  marks file that stays readable. */
const round5 = (v: number) => Math.round(v * 100_000) / 100_000;

const right = (b: ClientBox) => b.left + b.width;
const bottom = (b: ClientBox) => b.top + b.height;

/** Two boxes are on one line when they share at least half the height of the lower one. */
function sameLine(a: ClientBox, b: ClientBox): boolean {
  const overlap = Math.min(bottom(a), bottom(b)) - Math.max(a.top, b.top);
  return overlap >= 0.5 * Math.min(a.height, b.height);
}

/** …and run on when they overlap or the gap is a word space at most (a third of the height). */
function touching(a: ClientBox, b: ClientBox): boolean {
  const gap = Math.max(a.left, b.left) - Math.min(right(a), right(b));
  return gap <= Math.min(a.height, b.height) / 3;
}

function union(a: ClientBox, b: ClientBox): ClientBox {
  const left = Math.min(a.left, b.left), top = Math.min(a.top, b.top);
  return { left, top, width: Math.max(right(a), right(b)) - left, height: Math.max(bottom(a), bottom(b)) - top };
}

/**
 * The boxes of a selection, one per run of text on a line: a selection gives a box per
 * span, and the spans of a line touch or overlap — drawn one by one, the overlaps show
 * darker. Empty boxes go. In reading order (top to bottom, then left to right).
 */
export function mergeLineBoxes(boxes: ClientBox[]): ClientBox[] {
  let out = boxes.filter((b) => b.width > 0 && b.height > 0 && Number.isFinite(b.left + b.top + b.width + b.height));
  // A union can reach a box an earlier pass left alone: go again until nothing joins.
  for (let joined = true; joined;) {
    joined = false;
    const next: ClientBox[] = [];
    for (const box of out) {
      const i = next.findIndex((m) => sameLine(m, box) && touching(m, box));
      if (i < 0) next.push(box);
      else { next[i] = union(next[i], box); joined = true; }
    }
    out = next;
  }
  return out.sort((a, b) => (sameLine(a, b) ? a.left - b.left : a.top - b.top));
}

/** The selection's boxes (client px) as fractions of the page box they're on: merged per
 *  line, cut at the page's edges, slivers dropped. */
export function toPageRects(boxes: ClientBox[], page: ClientBox): PdfRect[] {
  if (!(page.width > 0 && page.height > 0)) return [];
  const out: PdfRect[] = [];
  for (const b of mergeLineBoxes(boxes)) {
    const x = Math.max(0, (b.left - page.left) / page.width);
    const y = Math.max(0, (b.top - page.top) / page.height);
    const w = Math.min(1, (right(b) - page.left) / page.width) - x;
    const h = Math.min(1, (bottom(b) - page.top) / page.height) - y;
    if (w >= MIN_FRACTION && h >= MIN_FRACTION) out.push({ x: round5(x), y: round5(y), w: round5(w), h: round5(h) });
  }
  return out;
}

/** A fraction of the page back as a client box, given where the page box is now. */
export function fromPageRect(r: PdfRect, page: ClientBox): ClientBox {
  return { left: page.left + r.x * page.width, top: page.top + r.y * page.height, width: r.w * page.width, height: r.h * page.height };
}

/** Whether the point (fractions of the page) is in one of the boxes, `slack` around them. */
export function rectsHit(rects: PdfRect[], x: number, y: number, slack = 0): boolean {
  return rects.some((r) => x >= r.x - slack && x <= r.x + r.w + slack && y >= r.y - slack && y <= r.y + r.h + slack);
}

/** The box that holds them all (null for none). */
export function rectsBounds(rects: PdfRect[]): PdfRect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x)), y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
}

/** A point of PDF user space through a viewport's transform (page_viewport.js
 *  convertToViewportPoint). */
export function applyMatrix(m: PdfMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** A rectangle in PDF user space ([x1, y1, x2, y2], an annotation's /Rect) as fractions of
 *  the page as shown, by the viewport's transform and size; null if it has no area. */
export function pdfRectToPage(rect: number[], transform: PdfMatrix, width: number, height: number): PdfRect | null {
  if (rect.length < 4 || !rect.every(Number.isFinite) || !(width > 0 && height > 0)) return null;
  const [ax, ay] = applyMatrix(transform, rect[0], rect[1]);
  const [bx, by] = applyMatrix(transform, rect[2], rect[3]);
  const x = Math.max(0, Math.min(ax, bx) / width), y = Math.max(0, Math.min(ay, by) / height);
  const w = Math.min(1, Math.max(ax, bx) / width) - x, h = Math.min(1, Math.max(ay, by) / height) - y;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

// ── The strip: every page under the one before, centred ──

/** A page's size in CSS px at 100 % (pdf.js: 1 PDF point = 96/72 px), its /Rotate applied. */
export interface PageSize { w: number; h: number }

export interface StripLayout {
  /** Per page (0-based), CSS px: where it starts, its box. */
  tops: number[];
  heights: number[];
  widths: number[];
  /** The strip's whole height, and the widest page with the side padding. */
  height: number;
  width: number;
}

export const PAGE_GAP = 12;
export const STRIP_PAD = 16;

/** The pages at `scale` (1 = 100 %). Sizes round down to whole px, as pdf.js sizes its
 *  layers (setLayerDimensions), so the text lines up with the canvas under it. */
export function layoutStrip(sizes: PageSize[], scale: number, gap = PAGE_GAP, pad = STRIP_PAD): StripLayout {
  const tops: number[] = [], heights: number[] = [], widths: number[] = [];
  let y = pad, widest = 0;
  for (const s of sizes) {
    const w = Math.max(1, Math.floor(s.w * scale)), h = Math.max(1, Math.floor(s.h * scale));
    tops.push(y);
    heights.push(h);
    widths.push(w);
    widest = Math.max(widest, w);
    y += h + gap;
  }
  return { tops, heights, widths, height: sizes.length ? y - gap + pad : 2 * pad, width: widest + 2 * pad };
}

/** `sizes` with the real sizes of `pages` (1-based; null: none came) put in — the same
 *  array when none of them changed, so nothing is laid out again for nothing. */
export function withPageSizes(sizes: PageSize[], pages: number[], got: (PageSize | null)[]): PageSize[] {
  let out = sizes;
  pages.forEach((p, i) => {
    const s = got[i], had = sizes[p - 1];
    if (!s || !had || (s.w === had.w && s.h === had.h)) return;
    if (out === sizes) out = sizes.slice();
    out[p - 1] = s;
  });
  return out;
}

/** The page (0-based) at height `y` of the strip: the last one starting at or above it. */
export function pageIndexAt(layout: StripLayout, y: number): number {
  const { tops } = layout;
  let lo = 0, hi = tops.length - 1;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (tops[mid] <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

/** Pages (0-based, first and last) that the band [top, bottom) of the strip crosses. */
export function pagesCrossing(layout: StripLayout, top: number, bottom: number): [number, number] {
  const n = layout.tops.length;
  if (!n) return [0, -1];
  let first = pageIndexAt(layout, top);
  // In the gap below a page: the band starts with the next one.
  if (first < n - 1 && layout.tops[first] + layout.heights[first] <= top) first++;
  return [first, Math.max(first, pageIndexAt(layout, Math.max(top, bottom - 1)))];
}

/** A place in the document: page (1-based) and how far down it (0..1). */
export interface PdfSpot { page: number; y: number }

/** What's at height `y` of the strip as a spot — in the gap under a page, the next page's top. */
export function spotAt(layout: StripLayout, y: number): PdfSpot {
  const i = pageIndexAt(layout, y);
  if (!layout.heights.length) return { page: 1, y: 0 };
  const into = (y - layout.tops[i]) / layout.heights[i];
  if (into > 1 && i < layout.tops.length - 1) return { page: i + 2, y: 0 };
  return { page: i + 1, y: Math.min(1, Math.max(0, into)) };
}

/** The height of the strip a spot is at (the inverse of spotAt). */
export function stripY(layout: StripLayout, spot: PdfSpot): number {
  const n = layout.tops.length;
  if (!n) return 0;
  const i = Math.min(n - 1, Math.max(0, Math.round(spot.page) - 1));
  return layout.tops[i] + Math.min(1, Math.max(0, spot.y)) * layout.heights[i];
}

/** Where a page of `width` starts across a strip shown `viewWidth` wide: centred, or at the
 *  padding when the strip is wider than the view (then it scrolls sideways). */
export function pageLeft(layout: StripLayout, width: number, viewWidth: number): number {
  return (Math.max(viewWidth, layout.width) - width) / 2;
}
