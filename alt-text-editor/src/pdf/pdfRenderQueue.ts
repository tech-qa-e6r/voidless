// Which pages of the strip the reader puts in the DOM, draws, and lets go of. A 500-page
// book can't hold a canvas per page: only the pages in view and the next one each way are
// drawn, at most MAX_RENDERED canvases are kept (the least recently seen go first), and
// page boxes exist only around the view. A page too big for one canvas at the screen's
// pixel ratio is drawn coarser, and the part of it in view drawn sharp over that. Pure —
// see tests.

import { pagesCrossing, type ClientBox, type StripLayout } from "./pdfGeometry";
import type { PdfRect } from "./pdfMarks";

/** Drawn pages kept at most (unless more than that are on screen at once). */
export const MAX_RENDERED = 10;
/** The biggest canvas WebKit draws (larger ones stay blank); pdf.js also caps by side. */
export const MAX_CANVAS_PIXELS = 4096 * 4096;
export const MAX_CANVAS_SIDE = 16_384;
/** A sharp part is drawn only if it's at least this much sharper than the page's canvas. */
const DETAIL_GAIN = 1.1;

/** A page (1-based) and how many px of it are in view. */
export interface SeenPage { page: number; seen: number }

/** The pages in the band [top, bottom) of the strip, the most seen first (ties: the
 *  earlier page). */
export function pagesInView(layout: StripLayout, top: number, bottom: number): SeenPage[] {
  const [first, last] = pagesCrossing(layout, top, bottom);
  const out: SeenPage[] = [];
  for (let i = first; i <= last; i++) {
    const seen = Math.min(bottom, layout.tops[i] + layout.heights[i]) - Math.max(top, layout.tops[i]);
    if (seen > 0) out.push({ page: i + 1, seen });
  }
  return out.sort((a, b) => b.seen - a.seen || a.page - b.page);
}

/** The pages to have boxes for: the view and a view's height more each way, so a scroll
 *  shows pages already laid out — plus any `extra` (pages a text selection runs through:
 *  taking their text out of the DOM would end the selection). Sorted, 1-based. */
export function pagesToMount(layout: StripLayout, top: number, bottom: number, extra: Iterable<number> = []): number[] {
  const n = layout.tops.length;
  const span = bottom - top;
  const [first, last] = pagesCrossing(layout, top - span, bottom + span);
  const out = new Set<number>();
  for (let i = first; i <= last && i < n; i++) out.add(i + 1);
  for (const p of extra) if (p >= 1 && p <= n) out.add(p);
  return [...out].sort((a, b) => a - b);
}

/** A page to draw, whole or (`detail`) the part of it in view, sharp. */
export interface RenderJob { page: number; detail: boolean }

/**
 * What to draw next (pdf.js web/pdf_rendering_queue.js getHighestPriority): a page in
 * view that isn't drawn, the most seen first; then the sharp part in view of a page that
 * wants one (`detailDue`); then the next page in the direction of the last scroll, then
 * the one the other way. null when there's nothing to draw.
 */
export function nextPageToRender(
  inView: number[], done: (page: number) => boolean, scrolledDown: boolean, numPages: number,
  detailDue: (page: number) => boolean = () => false,
): RenderJob | null {
  for (const p of inView) if (!done(p)) return { page: p, detail: false };
  for (const p of inView) if (detailDue(p)) return { page: p, detail: true };
  if (!inView.length) return null;
  const first = Math.min(...inView), last = Math.max(...inView);
  const ahead = scrolledDown ? last + 1 : first - 1;
  const behind = scrolledDown ? first - 1 : last + 1;
  for (const p of [ahead, behind]) if (p >= 1 && p <= numPages && !done(p)) return { page: p, detail: false };
  return null;
}

/** Canvas px per CSS px for a canvas of w×h CSS px: `want`, less for one the webview won't
 *  draw (pdf.js display_utils.js OutputScale.limitCanvas). */
export function canvasRatio(w: number, h: number, want: number): number {
  return Math.min(want, Math.sqrt(MAX_CANVAS_PIXELS / (w * h)), MAX_CANVAS_SIDE / Math.max(w, h));
}

/** The part of a page box the view shows (both in client px), as fractions of the page;
 *  null when none of it is. */
export function visiblePart(page: ClientBox, view: ClientBox): PdfRect | null {
  if (!(page.width > 0 && page.height > 0)) return null;
  const x0 = Math.max(page.left, view.left), x1 = Math.min(page.left + page.width, view.left + view.width);
  const y0 = Math.max(page.top, view.top), y1 = Math.min(page.top + page.height, view.top + view.height);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: (x0 - page.left) / page.width, y: (y0 - page.top) / page.height, w: (x1 - x0) / page.width, h: (y1 - y0) / page.height };
}

/** Whether `outer` holds all of `inner` (fractions of a page; float noise aside). */
export function rectCovers(outer: PdfRect, inner: PdfRect): boolean {
  const e = 1e-6;
  return inner.x >= outer.x - e && inner.y >= outer.y - e
    && inner.x + inner.w <= outer.x + outer.w + e && inner.y + inner.h <= outer.y + outer.h + e;
}

/** The part of a page to draw sharp (fractions of the page) and its canvas px per CSS px. */
export interface DetailPlan { area: PdfRect; ratio: number }

/**
 * The part of a page of w×h CSS px to draw sharp over its canvas, drawn coarser at
 * `drawnRatio` (pdf.js web/pdf_page_detail_view.js update): what's in view and as much
 * again each way, less so the canvas stays within the caps at the screen's `output`.
 * null when that would hardly be sharper than the page's own canvas.
 */
export function detailPlan(visible: PdfRect, w: number, h: number, output: number, drawnRatio: number): DetailPlan | null {
  const vw = visible.w * w, vh = visible.h * h;
  if (!(vw > 0 && vh > 0)) return null;
  // How far past the view each way, in views (pdf.js's overflowScale): one at most.
  const over = Math.min(1, Math.max(0, (Math.sqrt(MAX_CANVAS_PIXELS / (vw * vh)) / output - 1) / 2));
  const x0 = Math.max(0, visible.x - visible.w * over), x1 = Math.min(1, visible.x + visible.w * (1 + over));
  const y0 = Math.max(0, visible.y - visible.h * over), y1 = Math.min(1, visible.y + visible.h * (1 + over));
  const area = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  const ratio = canvasRatio(area.w * w, area.h * h, output);
  return ratio >= drawnRatio * DETAIL_GAIN ? { area, ratio } : null;
}

/** The pages worth keeping drawn: those in view and their neighbours. */
export function pagesToKeep(inView: number[], numPages: number): Set<number> {
  const keep = new Set<number>();
  for (const p of inView) for (const q of [p - 1, p, p + 1]) if (q >= 1 && q <= numPages) keep.add(q);
  return keep;
}

/** Drawn pages to let go of, from `drawn` in the order they were last seen (oldest first):
 *  the oldest beyond `max`, never one in `keep`. */
export function pagesToRelease(drawn: number[], keep: Set<number>, max = MAX_RENDERED): number[] {
  let extra = drawn.length - max;
  const out: number[] = [];
  for (const p of drawn) {
    if (extra <= 0) break;
    if (keep.has(p)) continue;
    out.push(p);
    extra--;
  }
  return out;
}
