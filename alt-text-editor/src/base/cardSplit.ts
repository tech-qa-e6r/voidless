// The board and the card opened beside it: the divider between them dragged, the card's
// share of the area kept on this computer, and the board scrolled so the open card's
// column stays in the middle while the board's width changes. The pure parts — here, for
// App, BaseView and the tests.

/** The narrowest board (as .base-panel's min-width) and the narrowest card beside it
 *  (CSS px). An area too narrow for both is split in half. */
export const BOARD_MIN = 400;
export const CARD_MIN = 320;
/** The divider between them (.pane-resize-handle--vertical). */
export const CARD_DIVIDER = 6;
/** The card's share of the area before any drag: half and half. */
export const CARD_SHARE_DEFAULT = 0.5;
/** The share as last dragged, in the app's store: this computer's screen, not the vault's. */
export const CARD_SHARE_KEY = "boardCardShare";

/** The card's share for a drag that asks for a card `want` px wide in an area `total` px
 *  wide (both CSS px): within both minimums, half when they don't both fit. The share
 *  counts half the divider, as cardWidthCss takes it off — the card is `want` px. */
export function clampCardShare(want: number, total: number): number {
  if (!Number.isFinite(total) || total <= 0) return CARD_SHARE_DEFAULT;
  const max = total - BOARD_MIN - CARD_DIVIDER;
  const w = Number.isFinite(want) ? want : total * CARD_SHARE_DEFAULT - CARD_DIVIDER / 2;
  const width = max < CARD_MIN ? (total - CARD_DIVIDER) / 2 : Math.max(CARD_MIN, Math.min(w, max));
  return Math.round(((width + CARD_DIVIDER / 2) / total) * 10000) / 10000;
}

/** The card's width in CSS, against the area as it is at any moment: its share less half
 *  the divider, never under its minimum (half the area on a narrow one). A window made
 *  narrower than the share leaves room for: the board keeps its min-width and the card,
 *  free to shrink (flex-shrink), gives way — as before there was a divider. */
export const cardWidthCss = (share: number): string =>
  `max(min(${CARD_MIN}px, calc(50% - ${CARD_DIVIDER / 2}px)), calc(${Math.round(share * 10000) / 100}% - ${CARD_DIVIDER / 2}px))`;

/** A share read from the store: a sane number, else half and half. */
export function storedCardShare(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0.1 && v <= 0.9 ? v : CARD_SHARE_DEFAULT;
}

/** The board's scrollLeft that puts a column `left` px from the start of its content and
 *  `width` wide in the middle of a view `view` px wide, the content `content` px wide —
 *  as far as the board scrolls (all CSS px). */
export function centredScroll(left: number, width: number, view: number, content: number): number {
  const max = Math.max(0, content - view);
  return Math.round(Math.max(0, Math.min(left + width / 2 - view / 2, max)));
}
