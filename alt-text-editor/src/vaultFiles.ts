// Every .md/.base/.habits/.node file of the open vault, kept in memory as it is read
// (App.tsx fills it during the vault scan, EditorPane refreshes it on save).
// Module-level on purpose: the alarm loop and the calendar mirror read it from
// timers, where a React ref would only add indirection.

export const vaultFileContents = new Map<string, string>();

/** Diagnostics folder older versions wrote into. Nothing writes there any more (the
 *  vault log was dropped, 05.09.2026), but a vault that has one keeps it out of the
 *  scan and the watcher. */
export const LOG_DIR_NAME = "🔴 logs";

// The scan is what keeps the map honest. Entries used to be added and never
// removed: a deleted note's alarm kept ringing, a renamed one rang twice (both
// paths in the map, and the path is part of the alarm key), and the alarms of
// the vault you just left were mirrored into the calendar of the one you opened.
let scannedRoot: string | null = null;
let contentsReady = false;
/** Folders the last whole scan left out: they never listed (settleUnlisted). */
let leftOut: readonly string[] = [];

/**
 * A scan of `root` is starting. A different vault drops the previous one's files
 * at once — until the new scan lands, the map holds notes that belong to another
 * vault's calendar entirely.
 */
export function beginVaultScan(root: string): void {
  if (root === scannedRoot) return;
  scannedRoot = root;
  vaultFileContents.clear();
  contentsReady = false;
  leftOut = [];
}

/** The scan finished and every read landed: forget the paths it never saw. `unread`: the
 *  folders it left out because they never list — what's in them isn't gone, it's unknown
 *  (the caller keeps the map's notes there in `seen`). */
export function endVaultScan(seen: Set<string>, unread: readonly string[] = []): void {
  for (const path of [...vaultFileContents.keys()]) {
    if (!seen.has(path)) vaultFileContents.delete(path);
  }
  leftOut = unread;
  contentsReady = true;
}

/** The folders the last whole scan left out (they never listed: no permission; on Windows
 *  a name like "Misc." a Mac made). A note there may hold an alarm or a link the map
 *  doesn't know. */
export function unreadVaultFolders(): readonly string[] {
  return leftOut;
}

/** Whether `path` — or an alarm key, which starts with its note's path — lies in a folder
 *  the last whole scan left out: its alarm's calendar event stays, it isn't gone. */
export function inUnreadFolder(path: string): boolean {
  return leftOut.some((dir) => path.startsWith(`${dir}/`));
}

/**
 * The folders a scan couldn't list (`failed`), against those known never to list
 * (`unreadable`, the previous answer's). A folder that fails for the first time may be a
 * passing failure (iCloud fetching it at login): the scan isn't whole, and while
 * `retriesLeft` it's tried again. One that still fails once the retries are over is left
 * out for good — every scan with only those failing is whole without them; otherwise one
 * folder that can never be listed kept the map "not whole" for the whole session (no
 * calendar push, no scheduled automations, no pruning, no dates). `newly`: the folders
 * just given up on. A folder that lists again leaves `unreadable`. Pure — see tests.
 */
export function settleUnlisted(
  unreadable: ReadonlySet<string>,
  failed: ReadonlySet<string>,
  retriesLeft: boolean,
): { whole: boolean; unreadable: Set<string>; newly: string[] } {
  const still = new Set([...unreadable].filter((dir) => failed.has(dir)));
  const fresh = [...failed].filter((dir) => !still.has(dir));
  if (fresh.length === 0) return { whole: true, unreadable: still, newly: [] };
  if (retriesLeft) return { whole: false, unreadable: still, newly: [] };
  for (const dir of fresh) still.add(dir);
  return { whole: true, unreadable: still, newly: fresh };
}

/** `from` became `to` in the app (a rename or a move; a folder takes what's inside it):
 *  the text follows at once. The rescan reads it under the new path only later, so a
 *  note found by its text dropped out of the sidebar filter, run on the new tree before
 *  that. */
export function moveVaultContents(from: string, to: string): void {
  for (const [path, text] of [...vaultFileContents]) {
    if (path !== from && !path.startsWith(`${from}/`)) continue;
    vaultFileContents.delete(path);
    vaultFileContents.set(to + path.slice(from.length), text);
  }
}

/**
 * False until a full scan of the current vault has landed. The calendar mirror
 * has to wait for it: a diff against a half-filled map reads live alarms as
 * deleted and pulls their events off the user's phone.
 */
export function vaultContentsReady(): boolean {
  return contentsReady;
}

/**
 * Open notes renamed or moved outside the app (Finder, the other computer), as one scan
 * shows them: an open path the scan before saw and this one didn't, paired with the one
 * new path holding the very same text (`textOf`: the map above — the vanished path's text
 * is still there until endVaultScan). An empty note, a copy (two such paths) or one
 * edited too isn't paired. Pure — see tests.
 */
export function movedOutside(
  open: Iterable<string>,
  before: ReadonlySet<string>,
  seen: ReadonlySet<string>,
  root: string,
  textOf: (path: string) => string | undefined,
): { from: string; to: string }[] {
  const openSet = new Set(open);
  const fresh = [...seen].filter((p) => !before.has(p) && !openSet.has(p));
  const moves: { from: string; to: string }[] = [];
  for (const gone of openSet) {
    if (fresh.length === 0) break;
    if (seen.has(gone) || !before.has(gone) || !gone.startsWith(root + "/")) continue;
    const text = textOf(gone);
    if (!text?.trim()) continue;
    const hits = fresh.filter((p) => textOf(p) === text);
    if (hits.length !== 1) continue;
    moves.push({ from: gone, to: hits[0] });
    fresh.splice(fresh.indexOf(hits[0]), 1);
  }
  return moves;
}

/** Tests only — the module state outlives a single vault otherwise. */
export function resetVaultContents(): void {
  vaultFileContents.clear();
  scannedRoot = null;
  contentsReady = false;
  leftOut = [];
}
