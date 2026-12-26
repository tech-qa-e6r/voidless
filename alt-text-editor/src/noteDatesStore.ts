// The note-dates journal (noteDates.ts) of the open vault: loaded from the vault's
// `_vault-dates.json`, kept in step with every app write and rename (vaultFs.ts
// reports them), reconciled with each full vault scan, written back a few seconds
// after a date changed (a minute when only a hash did), merged with what's on disk
// first — another device may have written it meanwhile. Module-level, like
// vaultFiles.ts: the scan, the editor's saves and the automations all reach it.
// A file that's there but can't be read as a journal (half synced, emptied mid-download,
// iCloud's stub, a stray edit) isn't an empty journal: no note is dated over it and
// nothing is written over it until it reads — like pdfMarksStore.ts. Still the same text a
// minute on, it's broken for good: kept aside, and a journal starts afresh over it.

import { readDir, readTextFile } from "@tauri-apps/plugin-fs";
import { setVaultWriteListener, writeTextFile } from "./vaultFs";
import { samePath } from "./watchPaths";
import {
  DATES_FILE, asKnownSince, dayOf, dayStart, lastActivity, mergeJournals, noteEdited, noteWritten,
  readJournal, reconcileJournal, remapJournal, serializeJournal,
  type DateEntry, type DatesJournal,
} from "./noteDates";

const DATE_WRITE_MS = 5_000;
const HASH_WRITE_MS = 60_000;

let root: string | null = null;
let journal: DatesJournal = {};
/** No journal file in this vault yet: its first scan only marks what's there. */
let firstRun = false;
/** The file is there but hasn't read as a journal yet: scans don't date the notes (each
 *  would be "new today") and nothing is written over it — each scan reads it again. What
 *  the app's writes and saves note meanwhile is kept for the merge, but shown to no one:
 *  an old note saved now would be "created today" (and a "New note" automation run on it).
 *  Gone, or the same broken text a minute on: a journal starts afresh (startAfresh). */
let unread = false;
/** The unusable text a read found, and when it first did (brokenWait). */
let brokenText: string | null = null;
let brokenAt = 0;
let loading: Promise<void> | null = null;
/** The open vault's file has been looked at (loading resolved) — read, missing or unread. */
let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveDue = 0;
/** Writes one after another (each reads what the one before wrote); flushNoteDates waits. */
let writing: Promise<void> = Promise.resolve();
/** Paths the last scan saw (vault-relative) — a merge never brings back a deleted note. */
let present = new Set<string>();
/** The newest full scan (reconcileDates): what a journal started afresh over a file that
 *  never read knows as there already (startAfresh). */
let lastScan: { contents: ReadonlyMap<string, string>; evicted: ReadonlySet<string>; unlisted: readonly string[] } | null = null;
const listeners = new Set<() => void>();

const notify = () => { for (const fn of listeners) fn(); };

/** The vault-relative key of a note in the open vault, or null. */
function relOf(path: string): string | null {
  if (!root || !path.startsWith(`${root}/`) || !/\.md$/i.test(path)) return null;
  return path.slice(root.length + 1);
}

const persistNext = (forRoot: string | null) => (writing = writing.then(() => persist(forRoot)));

function schedule(ms: number): void {
  const due = Date.now() + ms;
  if (saveTimer && saveDue <= due) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveDue = due;
  const forRoot = root;
  saveTimer = setTimeout(() => { saveTimer = null; void persistNext(forRoot); }, ms);
}

/**
 * The vault's journal file as it is now. `broken`: there, but not a journal — its text
 * (null: not readable at all now — a placeholder offline, or iCloud keeps it as a
 * ".<name>.icloud" stub not downloaded). Only a file plainly not there is `missing`.
 */
async function readDisk(vault: string): Promise<{ journal: DatesJournal } | { missing: true } | { broken: string | null }> {
  let text: string | null = null;
  try { text = await readTextFile(`${vault}/${DATES_FILE}`); } catch { /* not there, or not readable now */ }
  if (text !== null) {
    const found = readJournal(text);
    return found ? { journal: found } : { broken: text };
  }
  try {
    const names = new Set((await readDir(vault)).map((e) => e.name));
    if (names.has(DATES_FILE) || names.has(`.${DATES_FILE}.icloud`)) return { broken: null };
  } catch { return { broken: null }; }
  return { missing: true };
}

/** Where a broken file's text is kept when ours goes over it: "_vault-dates.broken-2026-11-05T10-00-00.json". */
const brokenFileOf = (vault: string) =>
  `${vault}/${DATES_FILE.replace(/\.json$/, "")}.broken-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.json`;

/** How long until the unusable text a read found (null: not readable at all) is broken for
 *  good: a minute from the first sight of that same text — half a file a cloud client is
 *  still writing has changed by then. The minute counts from the first sight: the next save's
 *  5 s write or a flush (quit, reload, a vault switch) went over it seconds later. A file not
 *  readable at all never is: it may be the cloud's real one, not downloaded. */
function brokenWait(text: string | null): number {
  if (text === null || text !== brokenText) {
    brokenText = text;
    brokenAt = Date.now();
    return HASH_WRITE_MS;
  }
  return brokenAt + HASH_WRITE_MS - Date.now();
}

/** The file that never read here is gone, or broken for good: a journal starts afresh, as in
 *  a vault without one — the last scan's notes known since today. What the app's writes and
 *  saves noted meanwhile is "known since" too: an old note saved then isn't new today. Left
 *  unread, no note had a date for good and the date automations silently did nothing. Not
 *  before a scan has seen the vault: a journal of only those few would make every other note
 *  new today at the next start. */
function startAfresh(): boolean {
  if (!lastScan) return false;
  unread = false;
  firstRun = true;
  journal = asKnownSince(journal);
  markScan(lastScan.contents, lastScan.evicted, lastScan.unlisted);
  notify(); // the dates show again
  return true;
}

async function persist(forRoot: string | null): Promise<void> {
  if (!forRoot || forRoot !== root) return; // the vault changed meanwhile
  const file = `${forRoot}/${DATES_FILE}`;
  try {
    const disk = await readDisk(forRoot);
    if (forRoot !== root) return;
    if (unread && !("journal" in disk)) {
      // Never read here: nothing goes over it while it may still be every note's dates,
      // landing. Gone, or the same broken text a minute on: a journal starts afresh, written
      // now (the text kept aside, below) — a flush at quit doesn't wait for the timer.
      const left = "broken" in disk ? brokenWait(disk.broken) : 0;
      if (left > 0) { schedule(left); return; }
      if (!startAfresh()) return; // the first scan starts it (reread)
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; } // this write holds it
    }
    if ("broken" in disk) {
      // Not a journal now (half a file a cloud client is still writing): tried again in a
      // minute. The same text then is broken for good: ours goes over it, the text kept aside.
      const left = brokenWait(disk.broken);
      if (left > 0) { schedule(left); return; }
      if (disk.broken?.trim()) await writeTextFile(brokenFileOf(forRoot), disk.broken);
    }
    brokenText = null;
    const wasUnread = unread;
    unread = false; // it reads again: what was noted meanwhile goes over it
    journal = mergeJournals("journal" in disk ? disk.journal : {}, journal, (rel) => present.size === 0 || present.has(rel) || rel in journal);
    if (wasUnread) notify(); // the dates show again
    await writeTextFile(file, serializeJournal(journal));
    firstRun = false;
  } catch (e) {
    console.error("Note dates: couldn't write the journal:", e);
  }
}

/** What waits for its write goes now: quitting, a window reload and a vault switch don't
 *  wait out the timer (the page goes, or the backend refuses the old vault's writes). */
export async function flushNoteDates(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
    void persistNext(root);
  }
  await writing;
}

/** Read again a file that didn't read as a journal; false while it still doesn't. What
 *  was noted meanwhile goes over it, the earliest days kept (mergeJournals). */
async function reread(vaultPath: string): Promise<boolean> {
  const disk = await readDisk(vaultPath);
  if (root !== vaultPath) return false;
  if (!unread) return true; // another scan or a write took it in meanwhile
  if (!("journal" in disk)) {
    // Gone (deleted by hand), or the same broken text a minute on: a journal starts afresh.
    // Still broken: looked at again then, even if nothing is written meanwhile.
    const left = "broken" in disk ? brokenWait(disk.broken) : 0;
    if (left > 0) { schedule(left); return false; }
    return startAfresh();
  }
  unread = false;
  brokenText = null;
  journal = mergeJournals(disk.journal, journal, () => true);
  // Edits noted while it couldn't be read go into it soon.
  if (serializeJournal(journal) !== serializeJournal(disk.journal)) schedule(DATE_WRITE_MS);
  notify(); // the dates show again
  return true;
}

/** The watcher saw these paths change (as it reports them: "\" on Windows). The journal
 *  among them, unread, is read again: its download landing brings no scan any more
 *  (watchPaths.ts skips the app's own files), and its dates stayed hidden. */
export function noteDatesDiskChanged(paths: readonly string[]): void {
  const vault = root;
  if (!vault || !unread || !loading) return;
  if (!paths.some((p) => samePath(p, `${vault}/${DATES_FILE}`))) return;
  void loading.then(() => reread(vault));
}

function apply(next: { journal: DatesJournal; changed: boolean }, dateMoved: boolean): void {
  if (!next.changed) return;
  journal = next.journal;
  schedule(dateMoved ? DATE_WRITE_MS : HASH_WRITE_MS);
  if (dateMoved) notify();
}

/** The vault the journal belongs to; loads its file once. Safe to call again. */
export function openDatesJournal(vaultPath: string): Promise<void> {
  if (root === vaultPath && loading) return loading;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  root = vaultPath;
  journal = {};
  present = new Set();
  lastScan = null;
  firstRun = false;
  unread = false;
  loaded = false;
  brokenText = null;
  // This vault's writes don't queue behind the last one's: a read of its file that hung (an
  // iCloud placeholder offline) held every write here for the session. That write, if it
  // ever goes on, finds the vault changed and leaves (persist).
  writing = Promise.resolve();
  loading = (async () => {
    const disk = await readDisk(vaultPath);
    if (root === vaultPath) {
      if ("journal" in disk) journal = disk.journal;
      else if ("missing" in disk) firstRun = true;
      else unread = true;
      loaded = true;
    }
    notify();
  })();
  return loading;
}

/**
 * A full scan of the vault landed (`contents`: every file it read, absolute paths;
 * `evicted`: notes iCloud holds but hasn't downloaded; `unlisted`: folders it left out
 * because they never list — their notes aren't gone, so they keep their dates). New and
 * changed texts get their dates; vanished notes leave.
 */
export async function reconcileDates(vaultPath: string, contents: ReadonlyMap<string, string>, evicted: ReadonlySet<string>, unlisted: readonly string[] = []): Promise<void> {
  await openDatesJournal(vaultPath);
  if (root !== vaultPath) return;
  const was = datesKnown();
  lastScan = { contents, evicted, unlisted };
  // Not readable yet: no note is dated until it is (this scan may be the watcher's, for
  // the file's own download landing).
  if (unread && !(await reread(vaultPath))) return;
  markScan(contents, evicted, unlisted);
  // Known now with no date moved (the journal on disk already had them all): said all the
  // same — a canvas counted before the scan landed kept "the dates aren't read yet".
  if (!was && datesKnown()) notify();
}

function markScan(contents: ReadonlyMap<string, string>, evicted: ReadonlySet<string>, unlisted: readonly string[]): void {
  const texts = new Map<string, string>();
  for (const [path, text] of contents) {
    const rel = relOf(path);
    if (rel) texts.set(rel, text);
  }
  const held = new Set<string>();
  for (const path of evicted) { const rel = relOf(path); if (rel) held.add(rel); }
  for (const dir of unlisted) {
    if (!root || !dir.startsWith(`${root}/`)) continue;
    const inside = `${dir.slice(root.length + 1)}/`;
    for (const rel of Object.keys(journal)) if (rel.startsWith(inside)) held.add(rel);
  }
  present = new Set([...texts.keys(), ...held]);
  const next = reconcileJournal(journal, texts, dayOf(Date.now()), firstRun, held);
  // A first run still writes the file — that's when "known since" starts.
  if (firstRun && !next.changed) schedule(DATE_WRITE_MS);
  apply(next, true);
}

/** The user changed a note (it saved after typing, its card moved): edited today. */
export function noteDatesEdited(path: string, text: string): void {
  const rel = relOf(path);
  if (!rel || !loading) return;
  void loading.then(() => { if (relOf(path) === rel) apply(noteEdited(journal, rel, text, dayOf(Date.now())), true); });
}

/** When a note was made and last changed, as far as the journal knows (nothing while the
 *  file is unread). */
export function noteDatesFor(path: string): DateEntry | undefined {
  const rel = relOf(path);
  return rel && !unread ? journal[rel] : undefined;
}

/** The journal's entries of these notes and of every note under these folders (absolute
 *  paths), taken before a delete for its Undo: the scan after the delete drops them, and
 *  the notes written back would be new today (noteWritten). */
export type NoteDatesBackup = { root: string; entries: DatesJournal };
export function noteDatesBackup(paths: readonly string[]): NoteDatesBackup | null {
  if (!root) return null;
  const rels = paths.filter((p) => p.startsWith(`${root}/`)).map((p) => p.slice(root!.length + 1));
  const entries: DatesJournal = {};
  for (const [rel, entry] of Object.entries(journal)) {
    if (rels.some((r) => rel === r || rel.startsWith(`${r}/`))) entries[rel] = entry;
  }
  return Object.keys(entries).length ? { root, entries } : null;
}

/** The Undo of a delete wrote the notes back (`written`: the absolute paths it did write):
 *  their dates come back with them, over the "made today" their writes gave them (the
 *  earliest day wins, as in a merge). A note made at a path meanwhile isn't written over
 *  and keeps its own dates (it took the deleted note's day). */
export function noteDatesRestore(backup: NoteDatesBackup | null, written: ReadonlySet<string>): void {
  if (!backup || backup.root !== root || !loading) return;
  void loading.then(() => {
    if (backup.root !== root) return;
    const back: DatesJournal = {};
    const now: DatesJournal = {};
    for (const [rel, entry] of Object.entries(backup.entries)) {
      if (!written.has(`${backup.root}/${rel}`)) continue;
      back[rel] = entry;
      if (journal[rel]) now[rel] = journal[rel];
    }
    if (!Object.keys(back).length) return;
    apply({ journal: { ...journal, ...mergeJournals(back, now, () => true) }, changed: true }, true);
  });
}

/** The day maps below, built once per journal — it's replaced on every change, never
 *  changed in place: each run asked for them once per graph, and a 10k-note journal took
 *  some 30 ms a time. Read only. */
let views: { journal: DatesJournal; root: string | null; unread: boolean; maps: Map<string, Map<string, number>> } | null = null;
function dayMap(kind: string, day: (entry: DateEntry) => string | undefined): ReadonlyMap<string, number> {
  if (!views || views.journal !== journal || views.root !== root || views.unread !== unread) views = { journal, root, unread, maps: new Map() };
  let out = views.maps.get(kind);
  if (out) return out;
  out = new Map<string, number>();
  if (root && !unread) {
    for (const [rel, entry] of Object.entries(journal)) {
      const d = day(entry);
      if (d) out.set(`${root}/${rel}`, dayStart(d));
    }
  }
  views.maps.set(kind, out);
  return out;
}

/** Local midnight of each note's last known activity (absolute paths) — what the
 *  automations' "Not changed for" counts from. */
export const lastChangeTimes = () => dayMap("changed", lastActivity);

/** Local midnight of the day each note appeared (absolute paths) — what the automations'
 *  "New note" and "Date" nodes go by. Notes there before the journal have no such day. */
export const createdTimes = () => dayMap("created", (e) => e.c);

/** Local midnight of the day the journal first knew each note (absolute paths): one there
 *  before the journal has no day it was made, but was made that day or before. */
export const knownSinceTimes = () => dayMap("since", (e) => e.s);

/** The open vault's dates are known: its journal was read (or started afresh) and a scan
 *  dated the notes. Until then the maps above are empty — every note "without a date" —
 *  and the automations' Date blocks wait: on an iCloud vault the file can take long to
 *  land, and "no" to "changed lately" moved the whole folder meanwhile. */
export function datesKnown(): boolean {
  return !!root && loaded && !unread && lastScan !== null;
}

/** Re-render on a change of any date (the status bar). */
export function subscribeNoteDates(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// Every write and rename the app makes: its own writes are not the user's edits, but
// the text they leave is known (so the next scan doesn't take it for one), a note the
// app made is new today, and a moved note's dates go with it.
setVaultWriteListener({
  wrote(path, contents) {
    const rel = relOf(path);
    if (!rel || !loading) return;
    void loading.then(() => {
      if (relOf(path) !== rel) return;
      const known = rel in journal;
      apply(noteWritten(journal, rel, contents, dayOf(Date.now())), !known);
    });
  },
  renamed(from, to) {
    if (!root || !loading) return;
    const a = from.startsWith(`${root}/`) ? from.slice(root.length + 1) : null;
    const b = to.startsWith(`${root}/`) ? to.slice(root.length + 1) : null;
    if (!a || !b) return;
    void loading.then(() => {
      const next = remapJournal(journal, a, b);
      if (next.changed) {
        present = new Set([...present].map((p) => (p === a ? b : p.startsWith(`${a}/`) ? b + p.slice(a.length) : p)));
      }
      apply(next, true);
    });
  },
});
