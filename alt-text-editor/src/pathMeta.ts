// Metadata keyed by path (item colors, custom icons) survives a move/rename only if
// the keys follow the file. A folder carries its whole subtree, so every descendant
// key has to be re-prefixed too — otherwise the folder keeps its colour and every
// note inside it silently loses one.
export function remapPathKeys<T>(
  map: Record<string, T>,
  oldRoot: string,
  newRoot: string,
): { next: Record<string, T>; changed: boolean } {
  if (!oldRoot || !newRoot || oldRoot === newRoot) return { next: map, changed: false };
  const prefix = `${oldRoot}/`;
  const next: Record<string, T> = {};
  let changed = false;
  for (const [key, value] of Object.entries(map)) {
    if (key === oldRoot) {
      next[newRoot] = value;
      changed = true;
    } else if (key.startsWith(prefix)) {
      next[newRoot + key.slice(oldRoot.length)] = value;
      changed = true;
    } else {
      next[key] = value;
    }
  }
  return changed ? { next, changed } : { next: map, changed: false };
}

/** A deleted item's keys — its own and, for a folder, everything inside it — out of
 *  the map, and what was taken (for Undo). Left in, a new item made at the same path
 *  later took over the old one's colour and icon. */
export function dropPathKeys<T>(
  map: Record<string, T>,
  roots: string[],
): { next: Record<string, T>; dropped: Record<string, T> } {
  const next: Record<string, T> = {};
  const dropped: Record<string, T> = {};
  for (const [key, value] of Object.entries(map)) {
    if (roots.some((r) => key === r || key.startsWith(`${r}/`))) dropped[key] = value;
    else next[key] = value;
  }
  return Object.keys(dropped).length ? { next, dropped } : { next: map, dropped };
}

/** The picked paths without those inside another picked folder (and without repeats):
 *  a ⇧-click range takes an open folder's rows along, and the folder carries them
 *  itself — moved or trashed once more, each failed as already gone. */
export function outermostPaths(paths: string[]): string[] {
  return paths.filter((p, i) => paths.indexOf(p) === i && !paths.some((q) => p.startsWith(`${q}/`)));
}

/** Where ⌘V in the sidebar puts the cut item: where the menu's "Paste here" on the selected
 *  row would — into a selected folder, beside a selected file, into the vault root with
 *  nothing selected. null where the menu has no Paste here: several rows selected, or the
 *  row is the cut item itself or inside it (beside itself nothing moved and the cut mark
 *  went without a word; a folder can't go into itself). Paths as the tree keys them (the
 *  root + "/" + the path, on Windows too). Pure — see tests. */
export function sidebarPasteDir(selected: string[], cut: string, root: string, isFolder: (path: string) => boolean): string | null {
  if (selected.length > 1) return null;
  const [path] = selected;
  if (!path || path === root) return root;
  if (path === cut || path.startsWith(`${cut}/`)) return null;
  if (isFolder(path)) return path;
  const at = path.lastIndexOf("/");
  return at > 0 ? path.slice(0, at) : root;
}

/** The folders `sources` can be moved into (the "Move to" list): not one of them or a folder
 *  inside it, nor the folder all of them are in already. */
export function moveTargets(folders: readonly string[], sources: readonly string[]): string[] {
  const parent = (p: string) => p.slice(0, p.lastIndexOf("/"));
  return folders.filter((d) =>
    !sources.some((s) => d === s || d.startsWith(`${s}/`)) && !sources.every((s) => parent(s) === d));
}
