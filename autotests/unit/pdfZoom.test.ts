import { describe, it, expect } from "vitest";
import { parseZoomMode, scrollAfterZoom, stepZoom, zoomBy, zoomScale, ZOOM_MAX, ZOOM_MIN } from "../../alt-text-editor/src/pdf/pdfZoom";
import { layoutStrip, spotAt, STRIP_PAD } from "../../alt-text-editor/src/pdf/pdfGeometry";

// The PDF reader's zoom: the fit modes, ⌘+/⌘−, pinch, and the point under the pointer
// staying put.

describe("parseZoomMode", () => {
  it("keeps the fits and a percentage in range; anything else is fit width", () => {
    expect(parseZoomMode("width")).toBe("width");
    expect(parseZoomMode("page")).toBe("page");
    expect(parseZoomMode(150)).toBe(150);
    expect(parseZoomMode(1000)).toBe(ZOOM_MAX);
    expect(parseZoomMode(3)).toBe(ZOOM_MIN);
    expect(parseZoomMode(undefined)).toBe("width");
    expect(parseZoomMode("200%")).toBe("width");
    expect(parseZoomMode(NaN)).toBe("width");
  });
});

describe("zoomScale", () => {
  const page = { w: 816, h: 1056 };

  it("fit width: the page across the view less the padding and the scrollbar", () => {
    expect(zoomScale("width", page, { w: 816 + 2 * STRIP_PAD + 10, h: 300 }, 10)).toBeCloseTo(1, 6);
  });

  it("fit page: the whole page in view, whichever side is tighter", () => {
    expect(zoomScale("page", page, { w: 2000, h: 528 + 2 * STRIP_PAD })).toBeCloseTo(0.5, 6);
    expect(zoomScale("page", page, { w: 408 + 2 * STRIP_PAD, h: 5000 })).toBeCloseTo(0.5, 6);
  });

  it("a fit's strip fits the view, with room for a scrollbar across: one page never scrolls", () => {
    // Either side the tighter one; a size that doesn't divide evenly.
    for (const view of [{ w: 1000, h: 700 }, { w: 700, h: 891 }, { w: 333, h: 2000 }]) {
      for (const mode of ["width", "page"] as const) {
        const strip = layoutStrip([page], zoomScale(mode, page, view, 8));
        expect(strip.width).toBeLessThanOrEqual(view.w - 8);
        if (mode === "page") expect(strip.height).toBeLessThanOrEqual(view.h);
      }
    }
  });

  it("a percentage is itself; a fit stays in a usable range", () => {
    expect(zoomScale(125, page, { w: 10, h: 10 })).toBe(1.25);
    expect(zoomScale("width", page, { w: 10, h: 10 })).toBe(0.1);
    expect(zoomScale("width", page, { w: 1e5, h: 10 })).toBe(ZOOM_MAX / 100);
    expect(zoomScale("width", { w: 0, h: 0 }, { w: 800, h: 600 })).toBe(1);
  });
});

describe("stepZoom / zoomBy", () => {
  it("goes to the next step up or down, from any scale", () => {
    expect(stepZoom(1, "in")).toBe(110);
    expect(stepZoom(1, "out")).toBe(90);
    expect(stepZoom(1.17, "in")).toBe(125); // a fit's odd scale
    expect(stepZoom(1.17, "out")).toBe(110);
    // A fit's 99 % or 101 %: the step looks like one.
    expect(stepZoom(0.99, "in")).toBe(110);
    expect(stepZoom(1.01, "out")).toBe(90);
  });

  it("stops at the ends", () => {
    expect(stepZoom(4, "in")).toBe(ZOOM_MAX);
    expect(stepZoom(0.25, "out")).toBe(ZOOM_MIN);
    expect(stepZoom(0.1, "out")).toBe(ZOOM_MIN);
  });

  it("zoomBy scales and clamps", () => {
    expect(zoomBy(1, 1.5)).toBe(150);
    expect(zoomBy(3, 2)).toBe(ZOOM_MAX);
    expect(zoomBy(0.3, 0.5)).toBe(ZOOM_MIN);
  });
});

describe("scrollAfterZoom", () => {
  const sizes = Array.from({ length: 5 }, () => ({ w: 800, h: 1000 }));

  it("keeps the spot under the pointer on the same place of its page", () => {
    const before = layoutStrip(sizes, 1);
    const after = layoutStrip(sizes, 2);
    const viewW = 1000;
    const scroll = { top: 2500, left: 0 };
    const at = { x: 500, y: 300 };
    const next = scrollAfterZoom(before, after, scroll, at, viewW);
    // What was under the pointer: page 3, this far down and across it.
    const y = scroll.top + at.y, i = 2;
    const fy = (y - before.tops[i]) / before.heights[i];
    expect(next.top + at.y).toBeCloseTo(after.tops[i] + fy * after.heights[i], 6);
    // Page centred at 100 % (left 100) and wider than the view at 200 %: still the middle.
    expect(next.left).toBeCloseTo(STRIP_PAD + 0.5 * 1600 - 500 + 0, 0);
  });

  it("near the end of a long book, zoomed out: the place read before the strip shrinks", () => {
    // 100 Letter pages, 200 % → 175 %, the view's middle on page 95. The strip shrinks
    // under the scroll: read after that, the offset is clamped and the place is pages back.
    const letter = Array.from({ length: 100 }, () => ({ w: 816, h: 1056 }));
    const before = layoutStrip(letter, 2), after = layoutStrip(letter, 1.75);
    const view = { w: 1000, h: 800 }, at = { x: view.w / 2, y: view.h / 2 };
    const scroll = { top: before.tops[94] + 300 - at.y, left: 400 };
    expect(scroll.top).toBeGreaterThan(after.height - view.h);
    const next = scrollAfterZoom(before, after, scroll, at, view.w);
    expect(spotAt(after, next.top + at.y).page).toBe(95);
    const kept = (y: number, l: typeof before) => (y - l.tops[94]) / l.heights[94];
    expect(kept(next.top + at.y, after)).toBeCloseTo(kept(scroll.top + at.y, before), 6);
    const clamped = scrollAfterZoom(before, after, { ...scroll, top: after.height - view.h }, at, view.w);
    expect(spotAt(after, clamped.top + at.y).page).toBeLessThan(93);
  });

  it("never scrolls above the top or left of the strip", () => {
    const next = scrollAfterZoom(layoutStrip(sizes, 1), layoutStrip(sizes, 0.5), { top: 0, left: 0 }, { x: 0, y: 0 }, 900);
    expect(next.top).toBeGreaterThanOrEqual(0);
    expect(next.left).toBeGreaterThanOrEqual(0);
  });

  it("leaves the scroll alone when the layouts don't match", () => {
    const scroll = { top: 10, left: 5 };
    expect(scrollAfterZoom(layoutStrip(sizes, 1), layoutStrip(sizes.slice(1), 1), scroll, { x: 0, y: 0 }, 900)).toBe(scroll);
  });
});
