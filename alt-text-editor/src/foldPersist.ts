// Remembers which sections are collapsed, per file, in settings.json — reopening a
// file restores its folds instead of showing everything expanded again.
// A fold is stored as the line number of the line that starts it (the heading / list
// item), which is what the fold gutter toggles; CM6's own fold ranges are positions
// and would not survive an edit made in another app.
// Lines move while a note is closed — a kanban move adds the field to its YAML, a move
// between folders adds or strips folder fields, Obsidian adds a line above — so next to
// the numbers go how many lines the YAML took and a fingerprint of each head line, and
// a reopened note finds its heads again (placeFolds).

import { STORE_FILE, load } from "./settingsStore";

const KEY = "foldedLines";
const YAML_KEY = "foldedYamlLines";
const HEADS_KEY = "foldedHeads";

/** Fingerprints of a file's fold heads, by saved line number. */
export type FoldHeads = Record<number, string>;

/** Sorted, de-duplicated entry; an empty list removes the file from the map. */
export function mergeFoldEntry(
  map: Record<string, number[]>,
  path: string,
  lines: number[],
): Record<string, number[]> {
  const next = { ...map };
  const clean = [...new Set(lines.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  if (clean.length === 0) delete next[path];
  else next[path] = clean;
  return next;
}

/** Move a file's entry along when it — or a folder above it — is renamed or moved. */
export function renameFoldEntry<T>(
  map: Record<string, T>,
  oldPath: string,
  newPath: string,
): Record<string, T> {
  let next: Record<string, T> | null = null;
  for (const [p, v] of Object.entries(map)) {
    const moved = p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : null;
    if (moved === null) continue;
    next ??= { ...map };
    delete next[p];
    next[moved] = v;
  }
  return next ?? map;
}

/** The map without the entries of files at or under `paths` (deleted), and what was
 *  taken — the same map when nothing was. */
export function dropPathEntries<T>(
  map: Record<string, T>,
  paths: string[],
): { next: Record<string, T>; dropped: Record<string, T> } {
  const dropped: Record<string, T> = {};
  for (const [p, v] of Object.entries(map)) if (paths.some((d) => p === d || p.startsWith(d + "/"))) dropped[p] = v;
  if (Object.keys(dropped).length === 0) return { next: map, dropped };
  const next = { ...map };
  for (const p of Object.keys(dropped)) delete next[p];
  return { next, dropped };
}

/**
 * A short fingerprint of a fold's head line — enough to find the line again, without
 * keeping note text in the store. A ticked box or a renumbered item reads the same.
 */
export function headPrint(text: string): string {
  const s = text.replace(/^(\s*)(?:[-*+]|\d+[.)])\s+(?:\[[^\]]\]\s+)?/, "$1• ").trimEnd();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * Where the saved folds start in the note as it is now. Each line first moves by however
 * much the YAML grew or shrank since it was saved; if its head was fingerprinted and that
 * line no longer reads the same, the nearest line below the YAML that does is taken. A
 * head found nowhere (its text was edited elsewhere) keeps the moved number, as all
 * folds did before heads were kept. `textAt` reads a line, 1-based.
 */
export function placeFolds(
  lines: number[],
  savedYaml: number | undefined,
  heads: FoldHeads | undefined,
  yamlNow: number,
  lineCount: number,
  textAt: (line: number) => string,
): number[] {
  const shift = savedYaml === undefined ? 0 : yamlNow - savedYaml;
  const prints = new Map<number, string>();
  const printAt = (n: number) => {
    let p = prints.get(n);
    if (p === undefined) { p = headPrint(textAt(n)); prints.set(n, p); }
    return p;
  };
  const used = new Set<number>();
  const free = (n: number) => n > yamlNow && n <= lineCount && !used.has(n);
  const out: number[] = [];
  for (const n of lines) {
    const guess = n + shift;
    const want = heads?.[n];
    let at = guess;
    if (want !== undefined && !(free(guess) && printAt(guess) === want)) {
      for (let k = 1; k < lineCount; k++) {
        const hit = [guess - k, guess + k].find((c) => free(c) && printAt(c) === want);
        if (hit !== undefined) { at = hit; break; }
      }
    }
    if (free(at)) { used.add(at); out.push(at); }
  }
  return out.sort((a, b) => a - b);
}

/** Element-wise compare; fold lists are ascending, so a positional compare is enough. */
export function sameFoldList<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((n, i) => n === b[i]);
}

let cache: Record<string, number[]> = {};
let yamlCache: Record<string, number> = {};
let headsCache: Record<string, FoldHeads> = {};
let loading: Promise<void> | null = null;
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Load the map once per session; every pane can call it. */
export function initFoldStore(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      try {
        const store = await load(STORE_FILE);
        const saved = await store.get<Record<string, number[]>>(KEY);
        if (saved && typeof saved === "object") cache = saved;
        const yaml = await store.get<Record<string, number>>(YAML_KEY);
        if (yaml && typeof yaml === "object") yamlCache = yaml;
        const heads = await store.get<Record<string, FoldHeads>>(HEADS_KEY);
        if (heads && typeof heads === "object") headsCache = heads;
      } catch (e) {
        console.error("[foldPersist] load failed", e);
      } finally {
        loaded = true;
      }
    })();
  }
  return loading;
}

export function foldedLinesFor(path: string): number[] {
  return cache[path] ?? [];
}

/** YAML size the file's folds were saved with; undefined for folds saved before it was kept. */
export function foldYamlFor(path: string): number | undefined {
  return yamlCache[path];
}

/** Head fingerprints the file's folds were saved with, by line; undefined before they were kept. */
export function foldHeadsFor(path: string): FoldHeads | undefined {
  return headsCache[path];
}

async function save(): Promise<void> {
  try {
    const store = await load(STORE_FILE);
    await store.set(KEY, cache);
    await store.set(YAML_KEY, yamlCache);
    await store.set(HEADS_KEY, headsCache);
    await store.save();
  } catch (e) {
    console.error("[foldPersist] save failed", e);
  }
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  // Folding a whole outline fires a burst of effects — write once when it settles.
  saveTimer = setTimeout(() => { saveTimer = null; void save(); }, 400);
}

/** Folds still waiting for their write go now: quitting or a window reload ends the
 *  page, and its timer with it. */
export async function flushFoldStore(): Promise<void> {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await save();
}

export function rememberFolds(path: string, lines: number[], heads: FoldHeads, yamlLines: number): void {
  cache = mergeFoldEntry(cache, path, lines);
  const kept = cache[path];
  yamlCache = { ...yamlCache };
  headsCache = { ...headsCache };
  if (kept) {
    yamlCache[path] = yamlLines;
    headsCache[path] = Object.fromEntries(kept.filter((n) => heads[n] !== undefined).map((n) => [n, heads[n]]));
  } else {
    delete yamlCache[path];
    delete headsCache[path];
  }
  scheduleSave();
}

/** A file or folder moved: its folds go along. A move made before any note has been
 *  opened this session waits for the store to load. */
export function retargetFolds(oldPath: string, newPath: string): void {
  const apply = () => {
    const next = renameFoldEntry(cache, oldPath, newPath);
    const nextYaml = renameFoldEntry(yamlCache, oldPath, newPath);
    const nextHeads = renameFoldEntry(headsCache, oldPath, newPath);
    if (next === cache && nextYaml === yamlCache && nextHeads === headsCache) return;
    cache = next;
    yamlCache = nextYaml;
    headsCache = nextHeads;
    scheduleSave();
  };
  if (loaded) apply();
  else void initFoldStore().then(apply);
}

/** Files or folders were deleted: their folds go, or a note made or renamed at that path
 *  later opened with unrelated lines collapsed (the old heads match nowhere there, and a
 *  head found nowhere keeps its line). Gives back a function that puts them back (Undo). */
export function forgetFolds(paths: string[]): () => void {
  let dropped: { lines: Record<string, number[]>; yaml: Record<string, number>; heads: Record<string, FoldHeads> } | null = null;
  const apply = () => {
    const lines = dropPathEntries(cache, paths);
    const yaml = dropPathEntries(yamlCache, paths);
    const heads = dropPathEntries(headsCache, paths);
    if (lines.next === cache && yaml.next === yamlCache && heads.next === headsCache) return;
    cache = lines.next;
    yamlCache = yaml.next;
    headsCache = heads.next;
    dropped = { lines: lines.dropped, yaml: yaml.dropped, heads: heads.dropped };
    scheduleSave();
  };
  if (loaded) apply();
  else void initFoldStore().then(apply);
  return () => {
    if (!dropped) return;
    cache = { ...cache, ...dropped.lines };
    yamlCache = { ...yamlCache, ...dropped.yaml };
    headsCache = { ...headsCache, ...dropped.heads };
    dropped = null;
    scheduleSave();
  };
}
