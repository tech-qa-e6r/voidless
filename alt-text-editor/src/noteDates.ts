// When each note was made and last changed — by its text, not by the disk.
// File dates can't be trusted for that: every write here and in iCloud or another
// cloud folder replaces the file (temp + rename), so "created" becomes the last write,
// and a sync that re-downloads the vault moves "modified" on notes nobody touched. The journal
// lives in the vault (`_vault-dates.json`, next to `_vault-meta.json`) so it travels
// with it, keyed by vault-relative path, one day per date:
//   c — the day the note appeared; e — the last day its text changed;
//   s — for notes already there when the journal started: known since that day;
//   h — a hash of the text, so a change made elsewhere (a phone, while the app was
//       closed) is told from a re-download of the same text.
// Pure — the I/O is noteDatesStore.ts. See tests.

export interface DateEntry {
  c?: string;
  e?: string;
  s?: string;
  h: string;
}

export type DatesJournal = Record<string, DateEntry>;

export const DATES_FILE = "_vault-dates.json";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A local calendar day, "2026-10-17". */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Local midnight that starts `day`. */
export function dayStart(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** FNV-1a, 32 bits — tells two texts apart; nothing here needs more. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** The journal from its file; anything unreadable is left out rather than guessed. */
export function parseJournal(text: string): DatesJournal {
  return readJournal(text) ?? {};
}

/** As parseJournal, but null when the text isn't a journal file at all (empty, cut off,
 *  not JSON, no notes): half synced or emptied mid-download — not an empty journal. */
export function readJournal(text: string): DatesJournal | null {
  if (!text.trim()) return null;
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  const notes = raw && typeof raw === "object" ? (raw as { notes?: unknown }).notes : undefined;
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) return null;
  const out: DatesJournal = {};
  for (const [rel, v] of Object.entries(notes as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue;
    const e = v as Record<string, unknown>;
    const day = (k: string) => (typeof e[k] === "string" && DAY_RE.test(e[k] as string) ? (e[k] as string) : undefined);
    const entry: DateEntry = { h: typeof e.h === "string" ? e.h : "" };
    if (day("c")) entry.c = day("c");
    if (day("e")) entry.e = day("e");
    if (day("s")) entry.s = day("s");
    if (entry.c || entry.e || entry.s) out[rel] = entry;
  }
  return out;
}

/** Keys sorted, so two devices writing the same journal write the same text. */
export function serializeJournal(journal: DatesJournal): string {
  const notes: DatesJournal = {};
  for (const rel of Object.keys(journal).sort()) notes[rel] = journal[rel];
  return `${JSON.stringify({ version: 1, notes }, null, 1)}\n`;
}

/** The last day anything is known to have happened to the note. */
export function lastActivity(entry: DateEntry | undefined): string | undefined {
  if (!entry) return undefined;
  return entry.e ?? entry.c ?? entry.s;
}

const minDay = (a?: string, b?: string) => (!a ? b : !b ? a : a < b ? a : b);

/**
 * Two journals as one (the file on disk and the one in memory, another device having
 * written in between): per note the side with the later activity wins its edit day and
 * hash, the earliest day the note is known to have been there stays — a creation day, or
 * a known-since day before any creation day: a side that dated an old note today (it
 * read the journal broken, or not yet) doesn't take its history away. `keep` drops notes
 * no longer in the vault.
 */
export function mergeJournals(disk: DatesJournal, mine: DatesJournal, keep: (rel: string) => boolean): DatesJournal {
  const out: DatesJournal = {};
  for (const rel of new Set([...Object.keys(disk), ...Object.keys(mine)])) {
    if (!keep(rel)) continue;
    const a = disk[rel], b = mine[rel];
    if (!a || !b) { out[rel] = { ...(a ?? b)! }; continue; }
    const winner = (lastActivity(a) ?? "") > (lastActivity(b) ?? "") ? a : b;
    const entry: DateEntry = { h: winner.h };
    const c = minDay(a.c, b.c);
    const s = minDay(a.s, b.s);
    const e = (a.e ?? "") > (b.e ?? "") ? a.e : b.e;
    if (c && !(s && s < c)) entry.c = c;
    else if (s) entry.s = s;
    if (e) entry.e = e;
    out[rel] = entry;
  }
  return out;
}

/** What was noted while the journal file couldn't be read: a note the app wrote or saved then
 *  was "made" that day as far as the empty journal knew — only known since then (an old note
 *  saved isn't new today). */
export function asKnownSince(journal: DatesJournal): DatesJournal {
  const out: DatesJournal = {};
  for (const [rel, { c, ...rest }] of Object.entries(journal)) out[rel] = c ? { ...rest, s: minDay(rest.s, c) } : rest;
  return out;
}

/**
 * The journal after a full read of the vault (`texts`: every note, vault-relative path →
 * text). A text unlike its hash changed outside the app: edited today. A note the
 * journal doesn't know is new today — unless the journal is brand new (`firstRun`),
 * then it was simply there already. A known note that vanished while a new one with its
 * very text appeared was moved outside the app: its dates go along. Notes gone from the
 * vault leave the journal, except `present` ones (iCloud has them, not downloaded).
 */
export function reconcileJournal(
  journal: DatesJournal,
  texts: ReadonlyMap<string, string>,
  today: string,
  firstRun: boolean,
  present: ReadonlySet<string> = new Set(),
): { journal: DatesJournal; changed: boolean } {
  const out: DatesJournal = {};
  let changed = false;
  const vanished = new Map<string, string>(); // hash → rel, for notes no longer there
  for (const [rel, entry] of Object.entries(journal)) {
    if (texts.has(rel) || present.has(rel)) continue;
    if (entry.h) vanished.set(entry.h, rel);
  }
  for (const [rel, text] of texts) {
    const h = hashText(text);
    const known = journal[rel];
    if (known) {
      if (known.h === h) out[rel] = known;
      else { out[rel] = { ...known, e: today, h }; changed = true; }
      continue;
    }
    changed = true;
    const from = vanished.get(h);
    if (from !== undefined) {
      out[rel] = { ...journal[from] };
      vanished.delete(h);
      continue;
    }
    out[rel] = firstRun ? { s: today, h } : { c: today, h };
  }
  for (const rel of present) if (journal[rel] && !out[rel]) out[rel] = journal[rel];
  if (Object.keys(journal).some((rel) => !out[rel])) changed = true;
  return { journal: changed ? out : journal, changed };
}

/** The app wrote a note (made it, rewrote its links…): the text is known — and a note
 *  the journal doesn't have was made today. Not an edit by the user. */
export function noteWritten(journal: DatesJournal, rel: string, text: string, today: string): { journal: DatesJournal; changed: boolean } {
  const h = hashText(text);
  const known = journal[rel];
  if (known?.h === h) return { journal, changed: false };
  return { journal: { ...journal, [rel]: known ? { ...known, h } : { c: today, h } }, changed: true };
}

/** The user changed the note (typed and it saved, moved its card): edited today. */
export function noteEdited(journal: DatesJournal, rel: string, text: string, today: string): { journal: DatesJournal; changed: boolean } {
  const h = hashText(text);
  const known = journal[rel];
  if (known && known.e === today && known.h === h) return { journal, changed: false };
  return { journal: { ...journal, [rel]: known ? { ...known, e: today, h } : { c: today, e: today, h } }, changed: true };
}

/** After `from` became `to` (a note or a whole folder), the dates follow. */
export function remapJournal(journal: DatesJournal, from: string, to: string): { journal: DatesJournal; changed: boolean } {
  if (!from || !to || from === to) return { journal, changed: false };
  const out: DatesJournal = {};
  let changed = false;
  for (const [rel, entry] of Object.entries(journal)) {
    if (rel === from) { out[to] = entry; changed = true; }
    else if (rel.startsWith(`${from}/`)) { out[to + rel.slice(from.length)] = entry; changed = true; }
    else out[rel] = entry;
  }
  return changed ? { journal: out, changed } : { journal, changed: false };
}
