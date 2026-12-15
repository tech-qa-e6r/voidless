// The PDF reader's zoom: fit width (the default), fit page or a set percentage — an app
// setting (`pdfZoom`), not one per file — and keeping what's under the pointer in place
// while it changes. 100 % is pdf.js's: a PDF point at 96/72 CSS px. Pure — see tests.

import { pageLeft, STRIP_PAD, type PageSize, type StripLayout } from "./pdfGeometry";

export type PdfZoomMode = "width" | "page" | number;

export const ZOOM_MIN = 25;
export const ZOOM_MAX = 400;
/** The fit menu's percentages. */
export const ZOOM_MENU: readonly number[] = [50, 75, 100, 125, 150, 200, 300, 400];
/** ⌘+ / ⌘− go through these. */
const ZOOM_STEPS: readonly number[] = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400];

const clampPercent = (p: number) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, p)));

/** A stored setting as a mode; anything unknown is the default, fit width. */
export function parseZoomMode(v: unknown): PdfZoomMode {
  if (v === "width" || v === "page") return v;
  return typeof v === "number" && Number.isFinite(v) ? clampPercent(v) : "width";
}

/** The scale (1 = 100 %) a mode gives a page in a view of this size (CSS px). A fit leaves
 *  the strip's padding round the page, so the strip fits the view, and room across for a
 *  scrollbar: given the view's whole box, the fit is the same with the scrollbar or
 *  without, and can't bring one in that then takes itself away again. */
export function zoomScale(mode: PdfZoomMode, page: PageSize, view: { w: number; h: number }, scrollbar = 0): number {
  if (typeof mode === "number") return clampPercent(mode) / 100;
  if (!(page.w > 0 && page.h > 0)) return 1;
  const byWidth = (view.w - scrollbar - 2 * STRIP_PAD) / page.w;
  const fit = mode === "width" ? byWidth : Math.min(byWidth, (view.h - 2 * STRIP_PAD) / page.h);
  // A window too small for any page still shows one, just small.
  return Math.min(ZOOM_MAX / 100, Math.max(0.1, fit));
}

/** The next percentage up or down from `scale` — one that looks different: from a fit's
 *  99 %, ⌘+ goes to 110, not 100. At the end it stays. */
export function stepZoom(scale: number, dir: "in" | "out"): number {
  const now = scale * 100;
  const next = dir === "in"
    ? ZOOM_STEPS.find((p) => p > now * 1.03)
    : [...ZOOM_STEPS].reverse().find((p) => p < now / 1.03);
  return next ?? (dir === "in" ? ZOOM_MAX : ZOOM_MIN);
}

/** A pinch's or ⌃wheel's zoom: `scale` times `factor`, as a percentage in range. */
export function zoomBy(scale: number, factor: number): number {
  return clampPercent(scale * factor * 100);
}

/**
 * Where to scroll after a zoom so the point at (`at.x`, `at.y`) of the view (CSS px from
 * its top-left) still shows the same spot of the same page. Pages are centred across, so
 * the point is kept as a fraction of its page both ways; in the gap below a page, past its
 * end. `scroll`: the offsets on the `before` strip — read before the strip takes its new
 * size, which clamps them when it's smaller. `viewW`: the view's width (the strip's
 * centring depends on it).
 */
export function scrollAfterZoom(
  before: StripLayout, after: StripLayout,
  scroll: { top: number; left: number }, at: { x: number; y: number }, viewW: number,
): { top: number; left: number } {
  const n = before.tops.length;
  if (!n || after.tops.length !== n) return scroll;
  const y = scroll.top + at.y;
  let i = 0;
  while (i < n - 1 && before.tops[i + 1] <= y) i++;
  const fy = (y - before.tops[i]) / before.heights[i];
  const x = scroll.left + at.x;
  const fx = (x - pageLeft(before, before.widths[i], viewW)) / before.widths[i];
  return {
    top: Math.max(0, after.tops[i] + fy * after.heights[i] - at.y),
    left: Math.max(0, pageLeft(after, after.widths[i], viewW) + fx * after.widths[i] - at.x),
  };
}
