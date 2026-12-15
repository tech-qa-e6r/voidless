// Remembers where the caret was in each note, in settings.json — reopening a note puts
// it back on the same line instead of at the end. A spot is a line and a column, not a
// document offset: an edit made in another app (a sync, Obsidian) shifts every offset
// after it, while the line stays close to where the reader left off.

import { STORE_FILE, load } from "./settingsStore";
import { dropPathEntries, renameFoldEntry } from "./foldPersist";

const KEY = "caretPositions";
/** Notes remembered at most — the one visited longest ago drops out first. */
export const CARET_CAP = 500;
/** How many notes Recent lists (⌘O). */
const RECENT = 30;

export interface CaretSpot {
  /** 1-based line number; 0 — the note was opened but its caret never moved there, so it
   *  counts for Recent (⌘O, the empty screen) and opens as one never opened (at its end). */
  line: number;
  /** Characters from the start of that line. */
  ch: number;
  /** When it was recorded — what the cap evicts by. */
  at: number;
}

/** The map with `path` set to `spot`, trimmed to the `cap` most recent notes. A note only
 *  opened (line 0) goes first, unless it's among the `recent` newest, which Recent lists:
 *  read-only browsing through a few hundred notes pushed out the spots of those worked in. */
export function mergeCaretEntry(
  map: Record<string, CaretSpot>,
  path: string,
  spot: CaretSpot,
  cap = CARET_CAP,
  recent = RECENT,
): Record<string, CaretSpot> {
  const next = { ...map, [path]: spot };
  const paths = Object.keys(next);
  if (paths.length > cap) {
    paths.sort((a, b) => next[a].at - next[b].at);
    const newest = new Set(paths.slice(Math.max(0, paths.length - recent)));
    const visitOnly = (p: string) => !(next[p].line >= 1) && !newest.has(p);
    const order = [...paths.filter(visitOnly), ...paths.filter((p) => !visitOnly(p))];
    for (const p of order.slice(0, paths.length - cap)) delete next[p];
  }
  return next;
}

/** Move a note's spot along when it — or a folder above it — is renamed or moved. */
export function renameCaretEntry(
  map: Record<string, CaretSpot>,
  oldPath: string,
  newPath: string,
): Record<string, CaretSpot> {
  return renameFoldEntry(map, oldPath, newPath);
}

/** The document offset for a remembered spot, clamped to the note as it is now. Never
 *  before `bodyStart`: the frontmatter may have grown over the old spot since (fields
 *  added by a template), and a caret inside it shows the hidden YAML raw. */
export function caretOffset(
  doc: { lines: number; line(n: number): { from: number; length: number } },
  spot: { line: number; ch: number },
  bodyStart = 0,
): number {
  const n = Math.min(Math.max(1, Math.floor(spot.line) || 1), doc.lines);
  const line = doc.line(n);
  return Math.max(bodyStart, line.from + Math.min(Math.max(0, Math.floor(spot.ch) || 0), line.length));
}

let cache: Record<string, CaretSpot> = {};
let loading: Promise<void> | null = null;
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

/** Load the map once per session; every pane can call it. */
export function initCaretStore(): Promise<void> {
  if (!loading) {
    loading = (async () => {
      try {
        const store = await load(STORE_FILE);
        const saved = await store.get<Record<string, CaretSpot>>(KEY);
        if (saved && typeof saved === "object") cache = saved;
      } catch (e) {
        console.error("[caretPersist] load failed", e);
      } finally {
        loaded = true;
      }
    })();
  }
  return loading;
}

export function caretFor(path: string): CaretSpot | null {
  const spot = cache[path];
  return spot && spot.line >= 1 ? spot : null;
}

/** Run `fn` on the loaded map: a change made before the store has loaded (a move or a
 *  delete before any note opened this session) waits for it, or the load would undo it. */
function whenLoaded(fn: () => void): void {
  if (loaded) fn();
  else void initCaretStore().then(fn);
}

async function save(): Promise<void> {
  try {
    const store = await load(STORE_FILE);
    await store.set(KEY, cache);
    await store.save();
  } catch (e) {
    console.error("[caretPersist] save failed", e);
  }
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  // The caret moves with every keystroke — write once typing pauses.
  saveTimer = setTimeout(() => { saveTimer = null; void save(); }, 1500);
}

/** A spot still waiting for its write goes now: quitting or a window reload ends the
 *  page, and its timer with it. */
export async function flushCaretStore(): Promise<void> {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  await save();
}

export function rememberCaret(path: string, line: number, ch: number): void {
  const prev = cache[path];
  if (prev && prev.line === line && prev.ch === ch) return;
  cache = mergeCaretEntry(cache, path, { line, ch, at: Date.now() });
  scheduleSave();
}

/** Notes most recently opened or worked in, newest first — what ⌘O lists on top. */
export function recentlyVisited(limit = RECENT): string[] {
  return Object.entries(cache).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0)).slice(0, limit).map(([p]) => p);
}

/** A note was opened: it counts as visited now; its caret spot stays where it was. One
 *  opened and only read, its caret never moved, is listed too — it used to be left out. */
export function touchNote(path: string): void {
  const prev = cache[path];
  cache = mergeCaretEntry(cache, path, prev ? { ...prev, at: Date.now() } : { line: 0, ch: 0, at: Date.now() });
  scheduleSave();
}

/** A note or a folder was renamed or moved: the spots of the notes in it go along — a
 *  closed note's too, which reopened at its end and left Recent. */
export function retargetCaret(oldPath: string, newPath: string): void {
  whenLoaded(() => {
    const next = renameCaretEntry(cache, oldPath, newPath);
    if (next === cache) return;
    cache = next;
    scheduleSave();
  });
}

/** Notes (or folders) were deleted: their spots go, or a note made or renamed at that path
 *  later opened at the old one's line. Gives back a function that puts them back (Undo). */
export function forgetCarets(paths: string[]): () => void {
  let dropped: Record<string, CaretSpot> = {};
  whenLoaded(() => {
    const r = dropPathEntries(cache, paths);
    if (r.next === cache) return;
    cache = r.next;
    dropped = r.dropped;
    scheduleSave();
  });
  return () => {
    if (Object.keys(dropped).length === 0) return;
    cache = { ...cache, ...dropped };
    scheduleSave();
  };
}
