// Tab reordering by drag: the drop index is a gap in the CURRENT list (0 = before the
// first tab, length = after the last), so dropping a tab onto either gap next to
// itself leaves the order unchanged.

/** Move `path` into gap `gap`. Returns the same array when nothing moves. */
export function moveToGap<T extends { path: string }>(list: T[], path: string, gap: number): T[] {
  return moveIndexToGap(list, list.findIndex((t) => t.path === path), gap);
}

/** Move the item at `from` into gap `gap` — the same rule for any list (the tags of a
 *  table column too). Returns the same array when nothing moves. */
export function moveIndexToGap<T>(list: T[], from: number, gap: number): T[] {
  if (from < 0 || from >= list.length) return list;
  const g = Math.max(0, Math.min(gap, list.length));
  if (g === from || g === from + 1) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(g > from ? g - 1 : g, 0, item);
  return next;
}

/** Gap under the pointer: before the first tab whose horizontal middle is right of `x`. */
export function gapAtX(tabRects: { left: number; width: number }[], x: number): number {
  const i = tabRects.findIndex((r) => x < r.left + r.width / 2);
  return i === -1 ? tabRects.length : i;
}

/** Which tab takes over once the active one is closed: the nearest one left of it,
 *  or the new first tab when it was the first. `before` and `after` are the lists
 *  around the close (a deleted folder can take several tabs at once). */
export function tabAfterClose<T extends { path: string }>(before: T[], after: T[], active: string | null): string | null {
  if (after.length === 0) return null;
  const kept = new Set(after.map((t) => t.path));
  const at = before.findIndex((t) => t.path === active);
  for (let i = at - 1; i >= 0; i--) if (kept.has(before[i].path)) return before[i].path;
  return after[0].path;
}
