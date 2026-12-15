import { describe, it, expect } from "vitest";
import {
  MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, MAX_RENDERED, canvasRatio, detailPlan, nextPageToRender, pagesInView, pagesToKeep,
  pagesToMount, pagesToRelease, rectCovers, visiblePart,
} from "../../alt-text-editor/src/pdf/pdfRenderQueue";
import { layoutStrip } from "../../alt-text-editor/src/pdf/pdfGeometry";

// Which pages of a long PDF are in the DOM, drawn, and let go of.

// 100 pages 1000 px tall, 10 px apart, from 0: page n (1-based) spans [(n-1)·1010, …+1000).
const layout = layoutStrip(Array.from({ length: 100 }, () => ({ w: 800, h: 1000 })), 1, 10, 0);

describe("pagesInView", () => {
  it("lists the pages in view, the most seen first", () => {
    expect(pagesInView(layout, 1500, 2300)).toEqual([{ page: 2, seen: 510 }, { page: 3, seen: 280 }]);
  });

  it("puts the earlier of two equally seen pages first, and skips a page only its gap shows", () => {
    expect(pagesInView(layout, 500, 1510).map((p) => p.page)).toEqual([1, 2]);
    expect(pagesInView(layout, 1000, 1010)).toEqual([]);
  });
});

describe("pagesToMount", () => {
  it("is the view and a view's height more each way", () => {
    expect(pagesToMount(layout, 10100, 11000)).toEqual([10, 11, 12]);
  });

  it("adds the pages a selection runs through, within the document", () => {
    expect(pagesToMount(layout, 0, 500, [50, 0, 101])).toEqual([1, 50]);
  });
});

describe("nextPageToRender", () => {
  const done = (set: number[]) => (p: number) => set.includes(p);
  const page = (n: number) => ({ page: n, detail: false });
  const next = (...a: Parameters<typeof nextPageToRender>) => nextPageToRender(...a)?.page ?? null;

  it("draws what's in view first, the most seen first", () => {
    expect(nextPageToRender([5, 4], done([]), true, 100)).toEqual(page(5));
    expect(next([5, 4], done([5]), true, 100)).toBe(4);
  });

  it("then the next page the way the reader scrolls, then the other way", () => {
    expect(nextPageToRender([5, 4], done([4, 5]), true, 100)).toEqual(page(6));
    expect(next([5, 4], done([4, 5]), false, 100)).toBe(3);
    expect(next([5, 4], done([4, 5, 6]), true, 100)).toBe(3);
  });

  it("stays inside the document, and is null with everything drawn or nothing in view", () => {
    expect(next([1], done([1]), false, 100)).toBe(2);
    expect(nextPageToRender([100], done([100, 99]), true, 100)).toBeNull();
    expect(nextPageToRender([], done([]), true, 100)).toBeNull();
  });

  it("draws a sharp part in view after the pages in view, before their neighbours", () => {
    const due = (set: number[]) => (p: number) => set.includes(p);
    expect(nextPageToRender([5, 4], done([4]), true, 100, due([4]))).toEqual(page(5));
    expect(nextPageToRender([5, 4], done([4, 5]), true, 100, due([4]))).toEqual({ page: 4, detail: true });
    expect(nextPageToRender([5, 4], done([4, 5]), true, 100, due([6]))).toEqual(page(6));
    expect(nextPageToRender([100], done([99, 100]), true, 100, due([]))).toBeNull();
  });
});

describe("canvasRatio", () => {
  it("is the screen's ratio for a page that fits one canvas", () => {
    expect(canvasRatio(794, 1123, 2)).toBe(2);
  });

  it("is less for a page past the pixel cap (A4 at 400 %)", () => {
    const r = canvasRatio(3175, 4490, 2);
    expect(r).toBeCloseTo(Math.sqrt(MAX_CANVAS_PIXELS / (3175 * 4490)), 6);
    expect(3175 * r * 4490 * r).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + 1);
  });

  it("keeps a very tall, narrow page's thumbnail within a side the webview encodes", () => {
    // A 10×14400 pt page as a 116 px wide thumbnail at 2×: 232×334080 px uncapped.
    const h = (116 * 14400) / 10, r = canvasRatio(116, h, 2);
    expect(h * r).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
    expect(116 * r * h * r).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
  });
});

describe("visiblePart / rectCovers", () => {
  const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

  it("is the part of the page the view shows, as fractions of the page", () => {
    expect(visiblePart(box(-100, -500, 1000, 2000), box(0, 0, 800, 600))).toEqual({ x: 0.1, y: 0.25, w: 0.8, h: 0.3 });
    expect(visiblePart(box(100, 100, 400, 200), box(0, 0, 800, 600))).toEqual({ x: 0, y: 0, w: 1, h: 1 });
  });

  it("is null for a page out of the view, or with no size", () => {
    expect(visiblePart(box(0, 700, 400, 200), box(0, 0, 800, 600))).toBeNull();
    expect(visiblePart(box(0, 0, 0, 200), box(0, 0, 800, 600))).toBeNull();
  });

  it("covers a part inside it, not one sticking out", () => {
    const drawn = { x: 0.1, y: 0.2, w: 0.5, h: 0.5 };
    expect(rectCovers(drawn, { x: 0.1, y: 0.2, w: 0.5, h: 0.5 })).toBe(true);
    expect(rectCovers(drawn, { x: 0.2, y: 0.3, w: 0.2, h: 0.2 })).toBe(true);
    expect(rectCovers(drawn, { x: 0.2, y: 0.3, w: 0.5, h: 0.2 })).toBe(false);
  });
});

describe("detailPlan", () => {
  // A4 at 400 % (3175×4490 CSS px) on a 2× screen: its canvas is capped near 1.08.
  const W = 3175, H = 4490, drawn = canvasRatio(W, H, 2);
  const view = { x: 0.3, y: 0.4, w: 1200 / W, h: 800 / H };

  it("draws what's in view and more each way at the screen's ratio, within the cap", () => {
    const plan = detailPlan(view, W, H, 2, drawn)!;
    expect(plan.ratio).toBeCloseTo(2, 2);
    expect(rectCovers(plan.area, view)).toBe(true);
    expect(plan.area.w).toBeGreaterThan(view.w * 1.5);
    expect(plan.area.w * W * plan.ratio * plan.area.h * H * plan.ratio).toBeLessThanOrEqual(MAX_CANVAS_PIXELS + 1);
  });

  it("adds at most a view each way, and stops at the page's edges", () => {
    const small = { x: 0, y: 0.5, w: 100 / W, h: 100 / H };
    const plan = detailPlan(small, W, H, 2, drawn)!;
    expect(plan.area.x).toBe(0);
    expect(plan.area.w).toBeCloseTo(2 * small.w, 9);
    expect(plan.area.y).toBeCloseTo(small.y - small.h, 9);
    expect(plan.area.h).toBeCloseTo(3 * small.h, 9);
  });

  it("is null when it wouldn't be sharper than the page's canvas", () => {
    // A page drawn at the screen's ratio, and a whole page in view that is itself capped.
    expect(detailPlan(view, W, H, 2, 2)).toBeNull();
    expect(detailPlan({ x: 0, y: 0, w: 1, h: 1 }, W, H, 2, drawn)).toBeNull();
    expect(detailPlan({ x: 0, y: 0, w: 0, h: 0.1 }, W, H, 2, drawn)).toBeNull();
  });
});

describe("pagesToKeep / pagesToRelease", () => {
  it("keeps the pages in view and their neighbours", () => {
    expect([...pagesToKeep([1, 2], 100)].sort((a, b) => a - b)).toEqual([1, 2, 3]);
    expect([...pagesToKeep([100], 100)].sort((a, b) => a - b)).toEqual([99, 100]);
  });

  it("lets go of the least recently seen beyond the limit, never a kept one", () => {
    const drawn = [7, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12];
    expect(drawn.length - MAX_RENDERED).toBe(2);
    expect(pagesToRelease(drawn, new Set([7, 8]))).toEqual([1, 2]);
    expect(pagesToRelease(drawn, new Set())).toEqual([7, 1]);
  });

  it("lets go of nothing within the limit, or when everything is kept", () => {
    expect(pagesToRelease([1, 2, 3], new Set())).toEqual([]);
    expect(pagesToRelease([1, 2, 3], new Set([1, 2, 3]), 2)).toEqual([]);
  });
});
