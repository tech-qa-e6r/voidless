// The PDF marks (pdfMarks.ts) of the open vault: read from its `_pdf-marks.json`, changed
// by the reader's ops at once in memory, written back by applying the ops still pending
// to the file as it is on disk at that moment — the other computer may have written it
// meanwhile, and only our own changes go over its text. Every write makes the watcher
// rescan the vault, so writes stay rare: a highlight or bookmark lands within a second,
// the reading spot (and a fingerprint) at most every 15 s, and whatever is pending on
// flushPdfMarks (the reader closing or switching files, the app quitting).
// A write builds only on a good read of the file or on the last good copy read here: a
// file that can't be read now (iCloud's stub, half synced, emptied) never turns into a
// file of just our ops, which would drop every other PDF's marks.
// Module-level, like noteDatesStore.ts: App, the reader and the file operations reach it.

import { useSyncExternalStore } from "react";
import { readDir, readTextFile } from "@tauri-apps/plugin-fs";
import { writeTextFile } from "../vaultFs";
import { conflictOriginalName } from "../conflictCopies";
import {
  PDF_MARKS_FILE, applyPdfMarksOps, emptyMarks, pdfMarksMergeOps, readPdfMarks, serializePdfMarks, vaultRel, withHeldFingerprints,
  type PdfDocMarks, type PdfMarksFile, type PdfMarksOp,
} from "./pdfMarks";

const MARK_WRITE_MS = 800;
const SPOT_WRITE_MS = 15_000;
/** How long a trashed PDF's marks wait for its Put Back. */
const TRASH_KEEP_MS = 30 * 24 * 60 * 60_000;

let root: string | null = null;
/** The file as last read or written, and its text then: the watcher's echo of that text
 *  (our own write) brings nothing new. diskText null: no good read here yet — `disk` is
 *  nothing to build a write on. */
let disk: PdfMarksFile = emptyMarks();
let diskText: string | null = null;
/** Our ops not on disk yet, in order. They leave only once a write holding them landed,
 *  so a re-read meanwhile still shows them. */
let pending: PdfMarksOp[] = [];
/** What the reader shows: the disk with the pending ops on top. */
let view: PdfMarksFile = emptyMarks();
let loading: Promise<void> = Promise.resolve();
/** Writes one after another: each reads what the one before wrote. */
let flushing: Promise<void> = Promise.resolve();
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveDue = 0;
/** The text of a file found unusable at the last write (see writeOps). */
let brokenText: string | null = null;
const listeners = new Set<() => void>();

const notify = () => { for (const fn of listeners) fn(); };
const fileOf = (vault: string) => `${vault}/${PDF_MARKS_FILE}`;
/** Where a broken file's text is kept when ours goes over it: "_pdf-marks.broken-2026-11-03T10-00-00.json". */
const brokenFileOf = (vault: string) =>
  `${vault}/${PDF_MARKS_FILE.replace(/\.json$/, "")}.broken-${new Date().toISOString().slice(0, 19).replace(/:/g, "-")}.json`;

const fieldsOf = (d: PdfDocMarks) => JSON.stringify([d.fingerprint, d.pages, d.trashed, d.last, d.bookmarks, d.highlights]);
/** The same marks, whichever order the doc's fields were set in. */
const sameDoc = (a?: PdfDocMarks, b?: PdfDocMarks) => a === b || (!!a && !!b && fieldsOf(a) === fieldsOf(b));
/** A trashed PDF's marks aren't any open document's (pdfMarks.ts). */
const live = (d?: PdfDocMarks) => (d && !d.trashed ? d : undefined);

/** `next` as the view, keeping the very objects of docs that didn't change — a reader
 *  showing another PDF doesn't re-render when this one's marks are written. */
function show(next: PdfMarksFile): void {
  const docs: Record<string, PdfDocMarks> = {};
  for (const [key, doc] of Object.entries(next.docs)) {
    const old = view.docs[key];
    docs[key] = old && sameDoc(old, doc) ? old : doc;
  }
  view = { version: 1, docs };
  notify();
}

function schedule(ms: number): void {
  const due = Date.now() + ms;
  if (saveTimer && saveDue <= due) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveDue = due;
  saveTimer = setTimeout(() => { saveTimer = null; void flushPdfMarks(); }, ms);
}

/** The last good copy of the file read here (or written), and its text then. */
type Known = { marks: PdfMarksFile; text: string } | null;
const knownNow = (): Known => (diskText === null ? null : { marks: disk, text: diskText });

/**
 * The vault's marks file as it is now. `marks` null: there's text, but not a marks file
 * (half synced, conflict markers, emptied by iCloud mid-download) — or the file is gone
 * though it was there when `known` was read. null: it can't be told now — there but
 * unreadable (a placeholder offline), or iCloud keeps it as a ".<name>.icloud" stub not
 * downloaded. Only a file that's plainly not there, and wasn't here before, is no marks.
 */
async function readDisk(vault: string, known: Known): Promise<{ text: string; marks: PdfMarksFile | null } | null> {
  try {
    const text = await readTextFile(fileOf(vault));
    return { text, marks: readPdfMarks(text) };
  } catch { /* not there, or not readable now */ }
  try {
    const names = new Set((await readDir(vault)).map((e) => e.name));
    if (names.has(PDF_MARKS_FILE) || names.has(`.${PDF_MARKS_FILE}.icloud`)) return null;
  } catch { return null; }
  return { text: "", marks: known?.text ? null : emptyMarks() };
}

/**
 * `ops` over the vault's file as it is now; what the file holds then (unchanged when the
 * ops change nothing in its text — no write, no rescan). `known`: the last good copy read
 * here (null: none); `broken`: the unusable text found at the try before. Not written —
 * `{ broken }`, the ops wait for the next try — while the file can't be told, and the first
 * time it's unusable: half a file a cloud client is still writing. The same text again is
 * broken for good: ours goes over it, built on `known`, the broken text kept aside. With
 * no good copy read here nothing is written — that text may hold every other PDF's marks.
 * Throws when a write fails.
 */
async function writeOps(vault: string, ops: PdfMarksOp[], known: Known, broken: string | null):
  Promise<{ marks: PdfMarksFile; text: string } | { broken: string | null }> {
  const found = await readDisk(vault, known);
  if (!found) return { broken: null };
  let base = found.marks;
  if (!base) {
    if (found.text !== broken || !known) return { broken: found.text };
    if (found.text.trim()) await writeTextFile(brokenFileOf(vault), found.text);
    base = known.marks;
  }
  // A fingerprint alone isn't in the file: the one held here goes under our ops, or the
  // PDF's next mark would be written without it — lost to a move outside the app.
  const marks = applyPdfMarksOps(withHeldFingerprints(base, known?.marks ?? null), ops);
  const out = serializePdfMarks(marks);
  if (found.marks && out === serializePdfMarks(found.marks)) return { marks, text: found.text };
  await writeTextFile(fileOf(vault), out);
  return { marks, text: out };
}

async function persist(): Promise<void> {
  const vault = root;
  const count = pending.length;
  if (!vault || !count) return;
  let done: Awaited<ReturnType<typeof writeOps>> | null = null;
  try { done = await writeOps(vault, pending.slice(0, count), knownNow(), brokenText); }
  catch (e) { console.error("PDF marks: couldn't write the file:", e); }
  if (vault !== root) return; // the vault changed meanwhile: setPdfMarksVault took our ops to its file
  if (!done || "broken" in done) { // still pending: tried again a little later
    if (done) brokenText = done.broken;
    schedule(SPOT_WRITE_MS);
    return;
  }
  brokenText = null;
  pending = pending.slice(count);
  disk = done.marks;
  diskText = done.text;
  show(applyPdfMarksOps(disk, pending));
}

/** The open vault (null: none); reads its marks file, missing = no marks, one that can't
 *  be read now = none shown and none written. What the vault before still had pending
 *  goes into its own file — call flushPdfMarks before the backend switches to another
 *  vault: after that the write is refused. Safe to call again; trashed PDFs' marks older
 *  than 30 days go once the file is read. */
export function setPdfMarksVault(next: string | null): Promise<void> {
  if (next === root) return loading;
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  const before = root, left = pending, known = knownNow(), broken = brokenText;
  root = next;
  pending = [];
  disk = emptyMarks();
  diskText = null;
  brokenText = null;
  view = emptyMarks();
  notify();
  if (before && left.length) {
    const wrote = flushing.then(async () => {
      try {
        const done = await writeOps(before, left, known, broken);
        if ("broken" in done) console.error("PDF marks: the file couldn't be read, marks not written:", before);
      } catch (e) { console.error("PDF marks: couldn't write the file:", e); }
    });
    // The next vault's writes wait for these a moment at most, not behind a read of the old
    // vault's file that hangs (an iCloud placeholder offline): it held all of them for the session.
    flushing = Promise.race([wrote, new Promise<void>((r) => setTimeout(r, 2000))]);
  } else flushing = Promise.resolve();
  if (!next) return (loading = Promise.resolve());
  loading = (async () => {
    const found = await readDisk(next, null);
    if (root !== next) return;
    // Not readable now (not downloaded, half synced): no marks shown and none written over
    // it until a good read — the watcher's (pdfMarksDiskChanged) or a write's own.
    if (!found?.marks) return;
    disk = found.marks;
    diskText = found.text;
    show(applyPdfMarksOps(disk, pending));
    pdfMarksDo({ kind: "prune", before: new Date(Date.now() - TRASH_KEEP_MS).toISOString() });
  })();
  return loading;
}

/** Resolves once the open vault's file has been read (for a lookup over all docs). */
export const pdfMarksLoaded = (): Promise<void> => loading;

/** A PDF's marks as the reader shows them (vault-relative path); items in page order. */
export function getPdfDocMarks(rel: string): PdfDocMarks | undefined {
  return live(view.docs[rel]);
}

/** Every doc's marks, trashed ones too — for findDocByFingerprint. */
export const getPdfMarksFile = (): PdfMarksFile => view;

export function subscribePdfMarks(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

/** A PDF's marks, re-rendering when they change (and only then). */
export function usePdfDocMarks(rel: string | null): PdfDocMarks | undefined {
  return useSyncExternalStore(subscribePdfMarks, () => (rel ? live(view.docs[rel]) : undefined));
}

/** A change from the reader (or the file operations): shown at once, written soon. */
export function pdfMarksDo(op: PdfMarksOp): void {
  if (!root) return;
  const next = applyPdfMarksOps(view, [op]);
  // An op that changes nothing here (the same spot again, a fingerprint already there,
  // a deleted note) isn't worth reading the file for.
  const changed = "doc" in op
    ? !sameDoc(next.docs[op.doc], view.docs[op.doc])
    : Object.keys(next.docs).length !== Object.keys(view.docs).length
      || Object.keys(next.docs).some((key) => !sameDoc(next.docs[key], view.docs[key]));
  if (!changed) return;
  pending.push(op);
  show(next);
  schedule(op.kind === "setLast" || op.kind === "setFingerprint" || op.kind === "prune" ? SPOT_WRITE_MS : MARK_WRITE_MS);
}

/** Writes what's pending now (and waits for a write already on its way). */
export function flushPdfMarks(): Promise<void> {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  flushing = flushing.then(persist).catch((e) => console.error("PDF marks: couldn't write the file:", e));
  return flushing;
}

/** A path in the vault from either form callers hold: relative already, or absolute
 *  inside the open vault. null for one outside it. */
function relIn(path: string): string | null {
  const rel = root ? vaultRel(root, path) : null;
  if (rel) return rel;
  const p = path.replace(/\\/g, "/");
  return p && !p.startsWith("/") && !/^[A-Za-z]:/.test(p) ? p : null;
}

/** Moves the app made just now, as it gave them (one action can move several items). */
let recentMoves: { from: string; to: string; at: number }[] = [];
const MOVE_FRESH_MS = 2000;

/** A file or folder moved or renamed in the app: its PDFs' marks go along. */
export function pdfMarksMoved(fromRel: string, toRel: string): void {
  const now = Date.now();
  recentMoves = [...recentMoves.filter((m) => now - m.at < MOVE_FRESH_MS), { from: fromRel, to: toRel, at: now }];
  const from = relIn(fromRel), to = relIn(toRel);
  if (from && to) pdfMarksDo({ kind: "move", from, to });
}

/** A PDF duplicated in the app: the copy gets the original's marks as its own. Without
 *  them it would take the original's entry once the original is renamed outside the app. */
export function pdfMarksCopied(fromRel: string, toRel: string): void {
  const from = relIn(fromRel), to = relIn(toRel);
  if (from && to) pdfMarksDo({ kind: "copy", from, to });
}

/** Whether the app has just moved or renamed `before` (or a folder holding it) to `after`:
 *  the PDF on screen then is the same file under a new path — the reader keeps it open
 *  where it was instead of opening it anew (PdfViewer.tsx). */
export function pdfMovedInApp(before: string, after: string): boolean {
  const now = Date.now();
  let p = before;
  for (const m of recentMoves) {
    if (now - m.at >= MOVE_FRESH_MS) continue;
    if (p === m.from) p = m.to;
    else if (p.startsWith(`${m.from}/`)) p = m.to + p.slice(m.from.length);
  }
  return p !== before && p === after;
}

/** Files or folders moved to the Trash in the app: their PDFs' marks are kept, trashed, for
 *  a Put Back (the PDF opening there again takes them back); gone after 30 days. */
export function pdfMarksDeleted(rels: string[]): void {
  const paths = rels.map(relIn).filter((p): p is string => !!p);
  if (paths.length) pdfMarksDo({ kind: "trash", paths, at: new Date().toISOString() });
}

/** The watcher saw the marks file change (the other computer's write came in): read it,
 *  our pending ops stay on top. The echo of our own write is nothing new; a file that
 *  can't be read right now (deleted, half-written, emptied) changes nothing here. */
export async function pdfMarksDiskChanged(): Promise<void> {
  const vault = root;
  if (!vault) return;
  let text: string;
  try { text = await readTextFile(fileOf(vault)); } catch { return; }
  if (vault !== root || text === diskText) return;
  const marks = readPdfMarks(text);
  if (!marks) return;
  disk = withHeldFingerprints(marks, disk);
  diskText = text;
  show(applyPdfMarksOps(disk, pending));
}

/** Whether a path is the open vault's marks file: inside the vault ("_pdf-marks.json"),
 *  or absolute as the watcher reports it (Windows with "\"). */
export function isPdfMarksPath(rootRel: string): boolean {
  if (rootRel.replace(/\\/g, "/") === PDF_MARKS_FILE) return true;
  return !!root && vaultRel(root, rootRel) === PDF_MARKS_FILE;
}

/** Whether a path is a sync conflict copy of the marks file (Dropbox's, Syncthing's —
 *  conflictCopies.ts) beside it in the vault's root: the other computer's marks, to merge. */
export function isPdfMarksConflictPath(path: string): boolean {
  const rel = relIn(path);
  return !!rel && !rel.includes("/") && conflictOriginalName(rel) === PDF_MARKS_FILE;
}

/**
 * A conflict copy of the marks file (isPdfMarksConflictPath): its marks are merged into
 * ours and written. true once they're on disk — the caller then moves the copy to the
 * Trash. false while the copy or our own file can't be read: the copy stays for the next
 * try (the watcher's next event, the vault opened again).
 */
export async function pdfMarksMergeFile(path: string): Promise<boolean> {
  const vault = root;
  const rel = relIn(path);
  if (!vault || !rel || !isPdfMarksConflictPath(rel)) return false;
  await loading;
  let text: string;
  try { text = await readTextFile(`${vault}/${rel}`); } catch { return false; }
  const copy = readPdfMarks(text);
  if (vault !== root || !copy || diskText === null) return false;
  for (const op of pdfMarksMergeOps(copy, view)) pdfMarksDo(op);
  await flushPdfMarks();
  return vault === root && !pending.length;
}
