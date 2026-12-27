// Where things sit on the canvas of a .node file, in canvas units. Every card is one size
// (its fields are in the panel on the right), so all of it is arithmetic — nothing is
// measured. Pure — see tests.

import { NODE_KINDS, type GraphNode, type PortName } from "./nodeGraph";

/** Wide enough for the longest Russian name beside its icon ("Без входящих ссылок"). */
export const NODE_W = 200;
export const NODE_H = 64;
/** What's written at an output ("yes 412") reaches this far past the card. */
export const OUT_ROOM = 64;
export const GRID = 10;
export const ZOOM_MIN = 0.4;
export const ZOOM_MAX = 1.6;
/** Room left round the nodes when they are fitted to the canvas. */
const FIT_PAD = 40;

export type Point = { x: number; y: number };
/** Pan (CSS px) and zoom of the canvas. */
export type CanvasView = { x: number; y: number; zoom: number };

export const HOME_VIEW: CanvasView = { x: 40, y: 40, zoom: 1 };

/** Where a port sits: the input halfway down the left edge, the outputs sharing the right
 *  one evenly (yes above no). */
export function portPoint(node: GraphNode, port: PortName | "in"): Point {
  if (port === "in") return { x: node.x, y: node.y + NODE_H / 2 };
  const outs = NODE_KINDS[node.kind].outputs;
  return { x: node.x + NODE_W, y: node.y + (NODE_H * (outs.indexOf(port) + 1)) / (outs.length + 1) };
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
export function fitView(nodes: GraphNode[], cw: number, ch: number): CanvasView {
  if (nodes.length === 0) return HOME_VIEW;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + NODE_H);
  }
  const bw = maxX - minX, bh = maxY - minY;
  const zoom = Math.min(1, Math.max(ZOOM_MIN, Math.min((cw - FIT_PAD * 2) / bw, (ch - FIT_PAD * 2) / bh)));
  return { zoom, x: (cw - bw * zoom) / 2 - minX * zoom, y: (ch - bh * zoom) / 2 - minY * zoom };
}

/** `view` moved so `nodes` are on a `cw`×`ch` canvas — panned to them when they fit at
 *  this zoom, fitted when they don't; null when they're on screen already. An undo off
 *  screen looked as if ⌘Z did nothing. */
export function revealView(view: CanvasView, nodes: GraphNode[], cw: number, ch: number): CanvasView | null {
  if (nodes.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.x);
    minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W);
    maxY = Math.max(maxY, n.y + NODE_H);
  }
  const z = view.zoom;
  const sx0 = minX * z + view.x, sy0 = minY * z + view.y, sx1 = maxX * z + view.x, sy1 = maxY * z + view.y;
  if (sx0 >= 0 && sy0 >= 0 && sx1 <= cw && sy1 <= ch) return null;
  if ((maxX - minX) * z > cw - FIT_PAD || (maxY - minY) * z > ch - FIT_PAD) return fitView(nodes, cw, ch);
  return { zoom: z, x: cw / 2 - ((minX + maxX) / 2) * z, y: ch / 2 - ((minY + maxY) / 2) * z };
}

/** Where a new card goes near (x, y): moved down past the cards already there, with a gap
 *  — dropped on top of one, it hid it. */
export function freeSpot(nodes: GraphNode[], x: number, y: number): Point {
  const GAP = 30;
  let at = y;
  for (let i = 0; i < nodes.length + 1; i++) {
    const hit = nodes.find((n) => Math.abs(n.x - x) < NODE_W && Math.abs(n.y - at) < NODE_H + GAP);
    if (!hit) break;
    at = hit.y + NODE_H + GAP;
  }
  return { x, y: at };
}

/** The nodes a box from `a` to `b` (any two corners) touches. */
export function nodesInBox(nodes: GraphNode[], a: Point, b: Point): string[] {
  const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  return nodes
    .filter((n) => n.x < x1 && n.x + NODE_W > x0 && n.y < y1 && n.y + NODE_H > y0)
    .map((n) => n.id);
}
