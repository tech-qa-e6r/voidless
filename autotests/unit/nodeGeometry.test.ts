import { describe, it, expect } from "vitest";
import { NODE_H, NODE_W, ZOOM_MAX, ZOOM_MIN, fitView, freeSpot, nodesInBox, portPoint, revealView, zoomAround } from "../../alt-text-editor/src/automation/nodeGeometry";
import type { GraphNode } from "../../alt-text-editor/src/automation/nodeGraph";

const node = (id: string, x: number, y: number, kind: GraphNode["kind"] = "field"): GraphNode => ({ id, kind, x, y, params: {} });

describe("nodeGeometry", () => {
  it("ports: the input halfway down the left edge, the outputs sharing the right one (yes above no)", () => {
    const at = (kind: GraphNode["kind"], port: "in" | "out" | "yes" | "no") => portPoint(node("a", 100, 50, kind), port);
    expect(at("field", "in")).toEqual({ x: 100, y: 50 + NODE_H / 2 });
    expect(at("field", "yes")).toEqual({ x: 100 + NODE_W, y: 50 + NODE_H / 3 });
    expect(at("field", "no")).toEqual({ x: 100 + NODE_W, y: 50 + (NODE_H * 2) / 3 });
    // One output: level with the input, so a chain is a straight line.
    expect(at("saved", "out")).toEqual({ x: 100 + NODE_W, y: 50 + NODE_H / 2 });
    // Labels 15px tall sit on both outputs of a filter.
    expect(at("field", "no").y - at("field", "yes").y).toBeGreaterThan(15);
  });

  it("fit: every node inside the canvas, centred, zoom capped", () => {
    const nodes = [node("a", 0, 0), node("b", 1000, 400)];
    const v = fitView(nodes, 800, 600);
    const left = 0 * v.zoom + v.x, right = (1000 + NODE_W) * v.zoom + v.x;
    expect(left).toBeGreaterThanOrEqual(39);
    expect(right).toBeLessThanOrEqual(761);
    expect(Math.round(left + right)).toBe(800);
    expect(fitView([node("a", 0, 0)], 4000, 4000).zoom).toBe(1);
  });

  it("box: any corner order, a card it only grazes counts", () => {
    const nodes = [node("a", 0, 0), node("b", 500, 0)];
    expect(nodesInBox(nodes, { x: 300, y: NODE_H - 1 }, { x: NODE_W - 1, y: 200 })).toEqual(["a"]);
    expect(nodesInBox(nodes, { x: -10, y: -10 }, { x: 900, y: 10 })).toEqual(["a", "b"]);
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
    expect(freeSpot([card("a", 0, 0)], 400, 0)).toEqual({ x: 400, y: 0 });
  });

  it("goes below a card already there, with a gap — never on top of it", () => {
    expect(freeSpot([card("a", 300, 0)], 300, 40).y).toBeGreaterThanOrEqual(NODE_H + 20);
  });

  it("a card just under the spot moves it too", () => {
    expect(freeSpot([card("b", 300, NODE_H - 10)], 300, 0).y).toBeGreaterThanOrEqual(NODE_H * 2);
  });
});

describe("revealView", () => {
  const view = { x: 0, y: 0, zoom: 1 };

  it("leaves the view when the cards are on screen", () => {
    expect(revealView(view, [node("a", 10, 10)], 800, 600)).toBeNull();
  });

  it("pans to cards off screen, centred, at the same zoom", () => {
    const v = revealView(view, [node("a", 2000, 1000)], 800, 600)!;
    expect(v.zoom).toBe(1);
    expect(2000 + v.x).toBeCloseTo((800 - NODE_W) / 2);
    expect(1000 + v.y).toBeCloseTo((600 - NODE_H) / 2);
  });

  it("fits cards that don't fit at this zoom", () => {
    const v = revealView(view, [node("a", 0, 0), node("b", 3000, 0)], 800, 600)!;
    expect(v.zoom).toBeLessThan(1);
  });
});
