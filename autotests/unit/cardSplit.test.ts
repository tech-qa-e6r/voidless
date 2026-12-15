import { describe, it, expect } from "vitest";
import {
  BOARD_MIN, CARD_DIVIDER, CARD_MIN, CARD_SHARE_DEFAULT,
  cardWidthCss, centredScroll, clampCardShare, storedCardShare,
} from "../../alt-text-editor/src/base/cardSplit";

// The card's width as cardWidthCss draws it in an area `total` px wide, above its minimum —
// within half a pixel of `px` (the share is rounded).
const drawn = (share: number, total: number, px: number) =>
  expect(Math.abs(share * total - CARD_DIVIDER / 2 - px)).toBeLessThan(0.5);

describe("clampCardShare", () => {
  it("is the share that draws the card as wide as the drag asked", () => {
    expect(clampCardShare(497, 1000)).toBe(0.5);
    drawn(clampCardShare(600, 1200), 1200, 600);
    drawn(clampCardShare(350, 1200), 1200, 350);
    drawn(clampCardShare(1111, 2560), 2560, 1111);
  });

  it("keeps the board at its minimum and the card at its own", () => {
    const total = 1000;
    drawn(clampCardShare(900, total), total, total - BOARD_MIN - CARD_DIVIDER);
    drawn(clampCardShare(600, total), total, total - BOARD_MIN - CARD_DIVIDER);
    drawn(clampCardShare(100, total), total, CARD_MIN);
    drawn(clampCardShare(-50, total), total, CARD_MIN);
  });

  it("splits an area too narrow for both in half", () => {
    expect(clampCardShare(600, 700)).toBe(0.5);
    expect(clampCardShare(100, 500)).toBe(0.5);
  });

  it("is half and half for what isn't a number", () => {
    expect(clampCardShare(NaN, 1000)).toBe(CARD_SHARE_DEFAULT);
    expect(clampCardShare(500, 0)).toBe(CARD_SHARE_DEFAULT);
    expect(clampCardShare(500, Infinity)).toBe(CARD_SHARE_DEFAULT);
  });
});

describe("cardWidthCss", () => {
  it("is the share less half the divider, never under the minimum or half a narrow area", () => {
    expect(cardWidthCss(0.5)).toBe("max(min(320px, calc(50% - 3px)), calc(50% - 3px))");
    expect(cardWidthCss(0.6025)).toBe("max(min(320px, calc(50% - 3px)), calc(60.25% - 3px))");
  });
});

describe("storedCardShare", () => {
  it("takes a sane share, else half and half", () => {
    expect(storedCardShare(0.62)).toBe(0.62);
    for (const v of [undefined, null, "0.6", NaN, 0.05, 0.95, Infinity]) expect(storedCardShare(v)).toBe(CARD_SHARE_DEFAULT);
  });
});

describe("centredScroll", () => {
  it("puts the column in the middle of the view", () => {
    expect(centredScroll(300, 240, 400, 1100)).toBe(220); // 300 + 120 − 200
  });

  it("goes no further than the board scrolls, either way", () => {
    expect(centredScroll(800, 240, 400, 1100)).toBe(700); // the last column: as far right as it goes
    expect(centredScroll(16, 240, 400, 1100)).toBe(0); // the first one: from the start
  });

  it("leaves a board that fits at the start", () => {
    expect(centredScroll(520, 240, 900, 776)).toBe(0);
  });
});
