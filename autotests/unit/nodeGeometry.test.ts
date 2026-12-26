import { describe, it, expect } from "vitest";
import { BAR_H, HEAD_H, NODE_W, ZOOM_MAX, ZOOM_MIN, estimatedHeight, fitView, freeSpot, nodesInBox, portPoint, revealView, zoomAround } from "../../alt-text-editor/src/automation/nodeGeometry";
import type { GraphNode } from "../../alt-text-editor/src/automation/nodeGraph";

const node = (id: string, x: number, y: number, kind: GraphNode["kind"] = "field"): GraphNode => ({ id, kind, x, y, params: {} });

describe("nodeGeometry", () => {
  it("ports: outputs down the right edge, the input under them on the left", () => {
    const n = node("a", 100, 50);
    expect(portPoint(n, "yes")).toEqual({ x: 100 + NODE_W, y: 50 + HEAD_H + 12 });
    expect(portPoint(n, "no")).toEqual({ x: 100 + NODE_W, y: 50 + HEAD_H + 36 });
    expect(portPoint(n, "in")).toEqual({ x: 100, y: 50 + HEAD_H + 60 });
  });

  it("fit: every node inside the canvas, centred, zoom capped", () => {
    const nodes = [node("a", 0, 0), node("b", 1000, 400)];
    const heights = new Map([["a", 100], ["b", 100]]);
    const v = fitView(nodes, heights, 800, 600);
    const left = 0 * v.zoom + v.x, right = (1000 + NODE_W) * v.zoom + v.x;
    expect(left).toBeGreaterThanOrEqual(39);
    expect(right).toBeLessThanOrEqual(761);
    expect(Math.round(left + right)).toBe(800);
    expect(fitView([node("a", 0, 0)], heights, 4000, 4000).zoom).toBe(1);
  });

  it("box: any corner order, a card it only grazes counts", () => {
    const nodes = [node("a", 0, 0), node("b", 500, 0)];
    const heights = new Map([["a", 80], ["b", 80]]);
    expect(nodesInBox(nodes, heights, { x: 300, y: 70 }, { x: NODE_W - 1, y: 200 })).toEqual(["a"]);
    expect(nodesInBox(nodes, heights, { x: -10, y: -10 }, { x: 900, y: 10 })).toEqual(["a", "b"]);
  });
});

describe("zoomAround", () => {
  it("keeps the point under the pointer where it is", () => {
    const v = { x: 40, y: 20, zoom: 1 };
    const z = zoomAround(v, 1.2, 300, 200);
    // The canvas point under (300, 200) before and after is the same.
    expect((300 - v.x) / v.zoom).toBeCloseTo((300 - z.x) / z.zoom);
    expect((200 - v.y) / v.zoom).toBeCloseTo((200 - z.y) / z.zoom);
  });

  it("stays within the limits", () => {
    expect(zoomAround({ x: 0, y: 0, zoom: 1 }, 99, 0, 0).zoom).toBe(ZOOM_MAX);
    expect(zoomAround({ x: 0, y: 0, zoom: 1 }, 0.01, 0, 0).zoom).toBe(ZOOM_MIN);
  });
});

describe("freeSpot", () => {
  const card = (id: string, x: number, y: number): GraphNode => ({ id, kind: "move", x, y, params: {} });

  it("takes the spot when it's free", () => {
    expect(freeSpot([card("a", 0, 0)], new Map([["a", 150]]), 400, 0, 160)).toEqual({ x: 400, y: 0 });
  });

  it("goes below a card already there, with a gap — never on top of it", () => {
    const at = freeSpot([card("a", 300, 0)], new Map([["a", 150]]), 300, 40, 160);
    expect(at.y).toBeGreaterThanOrEqual(150 + 20);
  });

  it("a new card's height counts: one just under the spot moves it too", () => {
    // The spot (y 0, 160 tall) would cover the card at y 120.
    const at = freeSpot([card("b", 300, 120)], new Map([["b", 150]]), 300, 0, estimatedHeight("move"));
    expect(at.y).toBeGreaterThanOrEqual(120 + 150);
  });
});

describe("revealView", () => {
  const view = { x: 0, y: 0, zoom: 1 };
  const h = new Map([["a", 100], ["b", 100]]);

  it("leaves the view when the cards are on screen", () => {
    expect(revealView(view, [node("a", 10, 10)], h, 800, 600)).toBeNull();
  });

  it("pans to cards off screen, centred, at the same zoom", () => {
    const v = revealView(view, [node("a", 2000, 1000)], h, 800, 600)!;
    expect(v.zoom).toBe(1);
    expect(2000 + v.x).toBeCloseTo((800 - NODE_W) / 2);
    expect(1000 + v.y).toBeCloseTo((600 - 100) / 2);
  });

  it("fits cards that don't fit at this zoom", () => {
    const v = revealView(view, [node("a", 0, 0), node("b", 3000, 0)], h, 800, 600)!;
    expect(v.zoom).toBeLessThan(1);
  });
});

describe("a block folded into a bar", () => {
  const bar = (kind: GraphNode["kind"]): GraphNode => ({ id: "b", kind, x: 100, y: 50, params: {}, collapsed: true });
  it("its input halfway down the left edge, its outputs sharing the right one (yes above no)", () => {
    expect(portPoint(bar("field"), "in")).toEqual({ x: 100, y: 50 + BAR_H / 2 });
    expect(portPoint(bar("field"), "yes")).toEqual({ x: 100 + NODE_W, y: 50 + BAR_H / 3 });
    expect(portPoint(bar("field"), "no")).toEqual({ x: 100 + NODE_W, y: 50 + (BAR_H * 2) / 3 });
    // One output: in the middle, level with the input.
    expect(portPoint(bar("saved"), "out")).toEqual({ x: 100 + NODE_W, y: 50 + BAR_H / 2 });
    expect(portPoint(bar("newNote"), "out").y).toBe(portPoint(bar("newNote"), "in").y);
  });
  it("its dots stay inside the bar, a dot apart", () => {
    const yes = portPoint(bar("field"), "yes").y - 50, no = portPoint(bar("field"), "no").y - 50;
    expect(yes).toBeGreaterThan(5.5);
    expect(no).toBeLessThan(BAR_H - 5.5);
    expect(no - yes).toBeGreaterThan(11);
  });
});
