// ── Per-pane file navigation history (back/forward like Obsidian) ──
// Pure logic; the per-pane Map + wiring live in App.tsx.

export interface NavHistory {
  /** Visited file paths, oldest first */
  stack: string[];
  /** Index of the current entry, -1 when empty */
  idx: number;
}

export const emptyNavHistory = (): NavHistory => ({ stack: [], idx: -1 });

/** Record a visit: drops the forward branch, skips consecutive duplicates, caps length. */
export function recordNav(h: NavHistory, path: string, cap = 100): NavHistory {
  if (h.stack[h.idx] === path) return h;
  const stack = [...h.stack.slice(0, h.idx + 1), path];
  const overflow = stack.length - cap;
  if (overflow > 0) stack.splice(0, overflow);
  return { stack, idx: stack.length - 1 };
}

export function canNav(h: NavHistory, delta: -1 | 1): boolean {
  const target = h.idx + delta;
  return target >= 0 && target < h.stack.length;
}

/** Step back/forward; returns the same object when the move is impossible. */
export function stepNav(h: NavHistory, delta: -1 | 1): NavHistory {
  return canNav(h, delta) ? { stack: h.stack, idx: h.idx + delta } : h;
}

/** `p` after `from` (a file or a folder) became `to`. */
const moved = (p: string, from: string, to: string): string =>
  p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p;

/** The history after a note or folder was renamed or moved: its entries follow it. */
export function retargetNav(h: NavHistory, from: string, to: string): NavHistory {
  if (!h.stack.some((p) => moved(p, from, to) !== p)) return h;
  return dropNav({ stack: h.stack.map((p) => moved(p, from, to)), idx: h.idx }, () => false);
}

/** The history without the entries `gone` picks (deleted notes, or everything inside a
 *  deleted folder). Neighbours that end up equal merge into one entry, and the current
 *  entry stays put — or, when it was dropped, the one before it becomes current. */
export function dropNav(h: NavHistory, gone: (path: string) => boolean): NavHistory {
  const stack: string[] = [];
  let idx = -1;
  h.stack.forEach((p, i) => {
    if (!gone(p) && stack[stack.length - 1] !== p) stack.push(p);
    if (i === h.idx) idx = stack.length - 1;
  });
  return { stack, idx: stack.length === 0 ? -1 : Math.max(0, idx) };
}

/** Whether `path` is `target` or lies inside it. */
export const isAtOrUnder = (path: string, target: string): boolean => path === target || path.startsWith(target + "/");
