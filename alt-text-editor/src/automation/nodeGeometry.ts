// Where things sit on the canvas of a .node file, in canvas units. Every row of a card
// has a fixed height, so a port's spot is arithmetic — nothing is measured. A card's
// full height (its fields) is, and comes in as `heights`. Pure — see tests.

import { NODE_KINDS, type GraphNode, type NodeKind, type PortName } from "./nodeGraph";

export const NODE_W = 236;
export const HEAD_H = 30;
export const ROW_H = 24;
export const GRID = 10;
export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 1.6;
/** Room left round the nodes when they are fitted to the canvas. */
const FIT_PAD = 40;

export type Point = { x: number; y: number };
/** Pan (CSS px) and zoom of the canvas. */
export type CanvasView = { x: number; y: number; zoom: number };

export const HOME_VIEW: CanvasView = { x: 40, y: 40, zoom: 1 };

/** A folded block's height: a bar holding its title and a line of what it's set to, its
 *  dots on its edges — two outputs a dot's width and a half apart. */
export const BAR_H = 44;

/** Where a port sits. A folded block's input is halfway down its left edge, its outputs
 *  share the right one evenly (yes above no). */
export function portPoint(node: GraphNode, port: PortName | "in"): Point {
  const outs = NODE_KINDS[node.kind].outputs;
  if (node.collapsed) {
    if (port === "in") return { x: node.x, y: node.y + BAR_H / 2 };
    return { x: node.x + NODE_W, y: node.y + (BAR_H * (outs.indexOf(port) + 1)) / (outs.length + 1) };
  }
  if (port === "in") return { x: node.x, y: node.y + HEAD_H + ROW_H * outs.length + ROW_H / 2 };
  return { x: node.x + NODE_W, y: node.y + HEAD_H + ROW_H * outs.indexOf(port) + ROW_H / 2 };
}

/** A link's curve, leaving `a` to the right and entering `b` from the left. */
export function curve(a: Point, b: Point): string {
  const dx = Math.max(40, Math.abs(b.x - a.x) / 2);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** `view` zoomed to `zoom` (kept within the limits) with the canvas point (cx, cy) — CSS
 *  px from its top-left — staying where it is on screen. */
export function zoomAround(view: CanvasView, zoom: number, cx: number, cy: number): CanvasView {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
  const k = z / view.zoom;
  return { zoom: z, x: cx - (cx - view.x) * k, y: cy - (cy - view.y) * k };
}
export const snap = (v: number) => Math.round(v / GRID) * GRID;

/** Every node on a `cw`×`ch` canvas: the zoom that fills it with them, centred — never
 *  above 100%: two cards on a big screen came out blown up to the largest zoom. */
export function fitView(nodes: GraphNode[], heights: ReadonlyMap<string, number>, cw: number, ch: number): CanvasView {
  if (nodes.length === 0) return HOME_VIEW;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + (heights.get(n.id) ?? HEAD_H + ROW_H * 3));
  }
  const bw = maxX - minX, bh = maxY - minY;
  const zoom = Math.min(1, Math.max(ZOOM_MIN, Math.min((cw - FIT_PAD * 2) / bw, (ch - FIT_PAD * 2) / bh)));
  return { zoom, x: (cw - bw * zoom) / 2 - minX * zoom, y: (ch - bh * zoom) / 2 - minY * zoom };
}

/** `view` moved so `nodes` are on a `cw`×`ch` canvas — panned to them when they fit at
 *  this zoom, fitted when they don't; null when they're on screen already. An undo off
 *  screen looked as if ⌘Z did nothing. */
export function revealView(view: CanvasView, nodes: GraphNode[], heights: ReadonlyMap<string, number>, cw: number, ch: number): CanvasView | null {
  if (nodes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + (heights.get(n.id) ?? HEAD_H + ROW_H * 3));
  }
  const z = view.zoom;
  const sx0 = minX * z + view.x, sy0 = minY * z + view.y, sx1 = maxX * z + view.x, sy1 = maxY * z + view.y;
  if (sx0 >= 0 && sy0 >= 0 && sx1 <= cw && sy1 <= ch) return null;
  if ((maxX - minX) * z > cw - FIT_PAD || (maxY - minY) * z > ch - FIT_PAD) return fitView(nodes, heights, cw, ch);
  return { zoom: z, x: cw / 2 - ((minX + maxX) / 2) * z, y: ch / 2 - ((minY + maxY) / 2) * z };
}

/** About how tall a new card of `kind` comes out before it's drawn: its head and port
 *  rows plus room for a couple of fields. */
export function estimatedHeight(kind: NodeKind): number {
  const spec = NODE_KINDS[kind];
  return HEAD_H + ROW_H * (spec.outputs.length + (spec.input ? 1 : 0)) + 110;
}

/** Where a new card `h` tall goes near (x, y): moved down past the cards already there,
 *  with a gap — dropped on top of one, it hid it. */
export function freeSpot(nodes: GraphNode[], heights: ReadonlyMap<string, number>, x: number, y: number, h: number): Point {
  const GAP = 30;
  let at = y;
  for (let i = 0; i < nodes.length + 1; i++) {
    const hit = nodes.find((n) => {
      const nh = heights.get(n.id) ?? HEAD_H + ROW_H * 3;
      return Math.abs(n.x - x) < NODE_W && at < n.y + nh + GAP && at + h + GAP > n.y;
    });
    if (!hit) break;
    at = hit.y + (heights.get(hit.id) ?? HEAD_H + ROW_H * 3) + GAP;
  }
  return { x, y: at };
}

/** The nodes a box from `a` to `b` (any two corners) touches. */
export function nodesInBox(nodes: GraphNode[], heights: ReadonlyMap<string, number>, a: Point, b: Point): string[] {
  const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return nodes
    .filter((n) => n.x < x1 && n.x + NODE_W > x0 && n.y < y1 && n.y + (heights.get(n.id) ?? HEAD_H) > y0)
    .map((n) => n.id);
}
