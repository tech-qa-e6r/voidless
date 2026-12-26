// Sidebar file ordering. Folders always come first; within each group, sort by
// name (A→Z) or by creation date (newest first, name as tie-break). Pure so it
// can be unit-tested; `created` is epoch ms (undefined when unknown).
export type FileSortMode = "name" | "created";

export interface SortableEntry {
  name: string;
  isDirectory: boolean;
  created?: number;
}

export function compareFileEntries(
  a: SortableEntry,
  b: SortableEntry,
  mode: FileSortMode,
): number {
  if (a.isDirectory && !b.isDirectory) return -1;
  if (!a.isDirectory && b.isDirectory) return 1;
  if (mode === "created") {
    const ac = a.created ?? 0;
    const bc = b.created ?? 0;
    if (ac !== bc) return bc - ac; // newest first
  }
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

/** When a note was made, for "date created". Its file's birth time alone can't say:
 *  every save replaces the file (temp + rename), so a year-old note edited today came
 *  out as made today. The dates journal (noteDates.ts) bounds it — within the day the
 *  note appeared (`c`), not after the day the journal first saw it (`s`) — and the
 *  birth time only orders notes inside those bounds. */
export function noteCreatedTime(birth: number | undefined, entry: { c?: string; s?: string } | undefined): number | undefined {
  const day = entry?.c ?? entry?.s;
  if (!day) return birth;
  const [y, m, d] = day.split("-").map(Number);
  const start = new Date(y, m - 1, d).getTime();
  const end = new Date(y, m - 1, d + 1).getTime() - 1;
  if (birth === undefined) return start;
  return Math.min(entry?.c ? Math.max(birth, start) : birth, end);
}

// ── Open folders after a sidebar search ─────────────────────────────────────

/** The open folders once the sidebar search is cleared: as they were before it
 *  (`before`) — the ones it opened to show its hits close again (Esc left every one of
 *  them open) — with the folders down to a note opened from its results (`opened`) kept
 *  open, so that note stays in sight. Paths are the tree's: `root` + "/" + the vault
 *  path. Pure — see tests. */
export function foldersAfterSearch(before: Record<string, boolean>, opened: string | null, root: string): Record<string, boolean> {
  const next = { ...before };
  if (opened && opened.startsWith(`${root}/`)) {
    const parts = opened.slice(root.length + 1).split("/");
    let at = root;
    for (const part of parts.slice(0, -1)) {
      at = `${at}/${part}`;
      next[at] = true;
    }
  }
  return next;
}

// ── Folder file counts (sidebar badge) ──────────────────────────────────────

export interface CountableEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: CountableEntry[];
}

/** Files per folder, keyed by folder path and counted through every nested subfolder:
 *  everything the sidebar lists there — notes, boards, PDFs, images (a folder of books or
 *  of pictures had no number at all). The scan lists nothing else. Pure — see tests. */
export function countFilesByFolder(items: CountableEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (entries: CountableEntry[]): number => {
    let total = 0;
    for (const e of entries) {
      if (e.isDirectory) {
        const own = walk(e.children ?? []);
        counts.set(e.path, own);
        total += own;
      } else {
        total++;
      }
    }
    return total;
  };
  walk(items);
  return counts;
}
