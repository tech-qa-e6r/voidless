// The PDF beside the notes ("Open to the side"): the reader docked on the left of the
// panes, the divider between them dragged. App keeps it apart from the picture or PDF
// shown over the whole area: notes, tabs and splits stay on screen beside it. The pure
// parts — widths, where a PDF opens, what a delete leaves — here, for App and the tests.

import { isAtOrUnder } from "../navHistory";

/** The narrowest reader beside the notes, and the narrowest the notes get beside it
 *  (CSS px). An area too narrow for both is split in half: the notes are never squeezed
 *  to a sliver, nor the reader past the area's edge. */
export const DOCK_MIN = 320;
export const DOCK_PANES_MIN = 360;
/** The divider between them (.pane-resize-handle--vertical). */
export const DOCK_DIVIDER = 6;
/** The reader's width before any drag. */
export const DOCK_DEFAULT = 520;
/** Its width as last dragged, in the app's store. */
export const DOCK_WIDTH_KEY = "pdfDockWidth";

/** The width a drag asks for inside an area `total` wide (both CSS px): within both
 *  minimums, whole pixels; half of the area when both don't fit. */
export function clampDockWidth(want: number, total: number): number {
  const w = Number.isFinite(want) ? want : DOCK_DEFAULT;
  const finite = Number.isFinite(total);
  const min = finite ? Math.min(DOCK_MIN, (total - DOCK_DIVIDER) / 2) : DOCK_MIN;
  const max = finite ? total - DOCK_PANES_MIN - DOCK_DIVIDER : Infinity;
  return Math.round(Math.max(min, Math.min(w, max)));
}

/** The same clamp in CSS, against the area as it is at any moment: a window made narrower
 *  after the drag squeezes the reader first, down to its minimum or half the area (clamp's
 *  minimum wins over its maximum). */
export const dockWidthCss = (w: number): string =>
  `clamp(min(${DOCK_MIN}px, calc(50% - ${DOCK_DIVIDER / 2}px)), ${Math.round(w)}px, calc(100% - ${DOCK_PANES_MIN + DOCK_DIVIDER}px))`;

/** A width read from the store: a sane number, else the default. */
export function storedDockWidth(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= DOCK_MIN && v <= 10_000 ? Math.round(v) : DOCK_DEFAULT;
}

/** The reader's one place on screen: the docked PDF, else a PDF over the whole area (a
 *  picture there leaves the dock hidden behind it). One reader, so a PDF moved between
 *  the two keeps its document, zoom and place. */
export function pdfOnScreen(docked: string | null, full: string | null, isPdf: (p: string) => boolean): { path: string; docked: boolean } | null {
  if (docked) return { path: docked, docked: true };
  return full && isPdf(full) ? { path: full, docked: false } : null;
}

/** A PDF opened from the tree, a link or a drop while one is docked goes into the dock —
 *  never over the whole area as a second reader. */
export const opensInDock = (path: string, docked: string | null, isPdf: (p: string) => boolean): boolean =>
  !!docked && isPdf(path);

/** The file's name, for the docked reader's ✕ (a tree path: `/` inside, `\` in a Windows
 *  vault root). */
export const pdfFileName = (path: string): string => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

/** A docked PDF brought back without being asked just now (a delete's Undo, the session at
 *  start) takes its place only while it's free: no dock, no PDF over the whole area — that
 *  one would be swapped out for it and the area left blank. */
export const dockRestorable = (docked: string | null, full: string | null, isPdf: (p: string) => boolean): boolean =>
  !docked && !(full && isPdf(full));

/** The docked PDF after `gone` went to the Trash: closed when it, or a folder above it, went. */
export const dockAfterDelete = (docked: string | null, gone: string[]): string | null =>
  docked && gone.some((g) => isAtOrUnder(docked, g)) ? null : docked;
