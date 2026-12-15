// Highlights, bookmarks and the last read spot of the vault's PDFs, kept in the vault
// (`_pdf-marks.json`, next to `_vault-dates.json`) so they travel with it to the user's
// other computers through their own cloud folder. Keyed by the PDF's path inside the
// vault, with "/" whichever computer writes it; a move made in the app re-keys the entry,
// one made outside it is found again by the PDF's fingerprint. Places on a page are
// fractions of the page as shown, so they hold at any zoom, on any screen.
// Every change is an op: the store (pdfMarksStore.ts) applies its pending ops to the file
// as it finds it on disk when it writes, so what the other computer wrote meanwhile stays
// and a deletion can't come back from an older copy — no tombstones. A PDF moved to the
// Trash keeps its entry, marked trashed, so a Put Back finds its marks again. Pure. See tests.

export const PDF_MARKS_FILE = "_pdf-marks.json";

export type PdfMarkColor = "yellow" | "green" | "blue" | "pink";
export const PDF_MARK_COLORS: readonly PdfMarkColor[] = ["yellow", "green", "blue", "pink"];

/** A box as fractions (0..1) of the page as shown (its own /Rotate applied), origin top-left. */
export interface PdfRect { x: number; y: number; w: number; h: number }
export interface PdfHighlight { id: string; page: number /* 1-based */; rects: PdfRect[]; text: string; color: PdfMarkColor; created: string /* ISO */ }
export interface PdfBookmark { id: string; page: number; y: number /* 0..1 within the page */; label: string; created: string }
export interface PdfLastSpot { page: number; y: number; at: string /* ISO */ }
export interface PdfDocMarks {
  fingerprint?: string;
  /** The page count the fingerprint came with: a part split off a book keeps the book's. */
  pages?: number;
  /** When the PDF went to the Trash (ISO): its marks wait for a Put Back, shown to no one. */
  trashed?: string;
  last?: PdfLastSpot;
  bookmarks: PdfBookmark[];
  highlights: PdfHighlight[];
}
export interface PdfMarksFile { version: 1; docs: Record<string /* vault-relative path, "/" separators */, PdfDocMarks> }

export type PdfMarksOp =
  | { kind: "addHighlight"; doc: string; h: PdfHighlight }
  | { kind: "setHighlightColor"; doc: string; id: string; color: PdfMarkColor }
  | { kind: "removeHighlight"; doc: string; id: string }
  | { kind: "addBookmark"; doc: string; b: PdfBookmark }
  | { kind: "renameBookmark"; doc: string; id: string; label: string }
  | { kind: "removeBookmark"; doc: string; id: string }
  | { kind: "setLast"; doc: string; last: PdfLastSpot } // applied only if newer (at) than what's there
  | { kind: "setFingerprint"; doc: string; fingerprint: string; pages?: number } // the PDF opened there
  | { kind: "move"; from: string; to: string } // a file or a folder (everything under it)
  | { kind: "copy"; from: string; to: string } // a file duplicated: the copy's own marks
  | { kind: "trash"; paths: string[]; at: string } // files or folders moved to the Trash
  | { kind: "prune"; before: string }; // trashed before then: gone for good

export const emptyMarks = (): PdfMarksFile => ({ version: 1, docs: {} });

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === "string" && v !== "";
const isPage = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1;
const isColor = (v: unknown): v is PdfMarkColor => PDF_MARK_COLORS.includes(v as PdfMarkColor);
const text = (v: unknown) => (typeof v === "string" ? v : "");
/** A fraction kept on the page; null for anything that isn't a finite number. */
const unit = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : null);
const time = (iso: string) => Date.parse(iso);
const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(time(v));
/** Plain code-unit order, not localeCompare: two computers must sort the same. */
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function cleanRect(raw: unknown): PdfRect | null {
  if (!isMap(raw)) return null;
  const x = unit(raw.x), y = unit(raw.y), w = unit(raw.w), h = unit(raw.h);
  if (x === null || y === null || w === null || h === null) return null;
  // A box running off the page is cut at its edge; one with nothing left marks nothing.
  const rect = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
  return rect.w > 0 && rect.h > 0 ? rect : null;
}

function cleanHighlight(raw: unknown): PdfHighlight | null {
  if (!isMap(raw) || !isId(raw.id) || !isPage(raw.page) || !Array.isArray(raw.rects)) return null;
  const rects = raw.rects.map(cleanRect).filter((r): r is PdfRect => r !== null);
  if (!rects.length) return null;
  // A colour this build doesn't know (a newer one's) still shows, as the default.
  return { id: raw.id, page: raw.page, rects, text: text(raw.text), color: isColor(raw.color) ? raw.color : "yellow", created: text(raw.created) };
}

function cleanBookmark(raw: unknown): PdfBookmark | null {
  if (!isMap(raw) || !isId(raw.id) || !isPage(raw.page)) return null;
  const y = unit(raw.y);
  return y === null ? null : { id: raw.id, page: raw.page, y, label: text(raw.label), created: text(raw.created) };
}

function cleanLast(raw: unknown): PdfLastSpot | null {
  if (!isMap(raw) || !isPage(raw.page) || !isTime(raw.at)) return null;
  const y = unit(raw.y);
  return y === null ? null : { page: raw.page, y, at: raw.at };
}

const top = (h: PdfHighlight) => Math.min(...h.rects.map((r) => r.y));
type Placed = { page: number; y: number; created: string; id: string };
const byPlace = (a: Placed, b: Placed) =>
  a.page - b.page || a.y - b.y || cmp(a.created, b.created) || cmp(a.id, b.id);
const sortBookmarks = (list: PdfBookmark[]) => [...list].sort(byPlace);
const sortHighlights = (list: PdfHighlight[]) =>
  [...list].sort((a, b) => byPlace({ ...a, y: top(a) }, { ...b, y: top(b) }));

/** Clean items of a list, one per id (the later wins, as an add of an id that's there does). */
function cleanList<T extends { id: string }>(raw: unknown, clean: (v: unknown) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, T>();
  for (const v of raw) {
    const item = clean(v);
    if (item) { byId.delete(item.id); byId.set(item.id, item); }
  }
  return [...byId.values()];
}

function cleanDoc(raw: unknown): PdfDocMarks | null {
  if (!isMap(raw)) return null;
  const last = cleanLast(raw.last);
  return {
    ...(isId(raw.fingerprint) ? { fingerprint: raw.fingerprint } : {}),
    ...(isPage(raw.pages) ? { pages: raw.pages } : {}),
    ...(isTime(raw.trashed) ? { trashed: raw.trashed } : {}),
    ...(last ? { last } : {}),
    bookmarks: sortBookmarks(cleanList(raw.bookmarks, cleanBookmark)),
    highlights: sortHighlights(cleanList(raw.highlights, cleanHighlight)),
  };
}

const isEmptyDoc = (d: PdfDocMarks) => !d.last && !d.bookmarks.length && !d.highlights.length;

/** The file's marks; whatever can't be read in it is left out rather than guessed. null
 *  for a text that isn't a marks file at all — half of one (a cloud client caught writing
 *  it), conflict markers, an empty one (iCloud still downloading it), other JSON: never
 *  taken for "no marks", or a write over it would drop every PDF's. Never throws. */
export function readPdfMarks(json: string): PdfMarksFile | null {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { return null; }
  if (!isMap(raw) || !isMap(raw.docs)) return null;
  const out = emptyMarks();
  for (const [key, v] of Object.entries(raw.docs)) {
    const doc = key ? cleanDoc(v) : null;
    if (doc && !isEmptyDoc(doc)) out.docs[key] = doc;
  }
  return out;
}

/** Docs by path, items by place on the page, so two computers holding the same marks write
 *  the same text. A doc with nothing left in it goes (a fingerprint alone isn't kept). */
export function serializePdfMarks(f: PdfMarksFile): string {
  const docs: Record<string, PdfDocMarks> = {};
  for (const key of Object.keys(f.docs).sort(cmp)) {
    const doc = cleanDoc(f.docs[key]);
    if (doc && !isEmptyDoc(doc)) docs[key] = doc;
  }
  return `${JSON.stringify({ version: 1, docs }, null, 2)}\n`;
}

/** `read`, the marks just read from the file, with what `held` (the marks held here) has
 *  that no file holds — a doc with a fingerprint and nothing else — where `read` has no
 *  entry. A PDF opened here keeps its fingerprint however often the file is read again,
 *  and its first mark is written with it. */
export function withHeldFingerprints(read: PdfMarksFile, held: PdfMarksFile | null): PdfMarksFile {
  let docs: Record<string, PdfDocMarks> | null = null;
  for (const [key, doc] of Object.entries(held?.docs ?? {})) {
    if (read.docs[key] || !doc.fingerprint || !isEmptyDoc(doc)) continue;
    docs ??= { ...read.docs };
    docs[key] = doc;
  }
  return docs ? { version: 1, docs } : read;
}

/** Whether `d` is the PDF of that fingerprint and page count (a count not known on either
 *  side doesn't tell them apart). */
const samePdf = (d: PdfDocMarks, fingerprint: string, pages?: number) =>
  d.fingerprint === fingerprint && (d.pages === undefined || pages === undefined || d.pages === pages);

/**
 * `ops` in order over `f`; `f` itself is left as it was, docs no op touched are the same
 * objects. Each op can be applied again with nothing more happening (an add of an id
 * that's there replaces it), and one that makes no sense — an unknown id, a fraction that
 * isn't a number — does nothing, so the file never gets junk from a reader's bug.
 */
export function applyPdfMarksOps(f: PdfMarksFile, ops: PdfMarksOp[]): PdfMarksFile {
  const docs = { ...f.docs };
  const mine = new Set<string>(); // docs this call copied already: safe to change
  const edit = (key: string, create: boolean): PdfDocMarks | undefined => {
    if (!isId(key) || (!docs[key] && !create)) return undefined;
    if (!mine.has(key)) {
      docs[key] = docs[key] ? { ...docs[key] } : { bookmarks: [], highlights: [] };
      mine.add(key);
    }
    return docs[key];
  };
  const holds = (key: string, list: "bookmarks" | "highlights", id: string) => !!docs[key]?.[list].some((x) => x.id === id);
  const drop = (key: string) => { delete docs[key]; mine.delete(key); };
  const under = (dir: string, key: string) => key === dir || key.startsWith(`${dir}/`);

  for (const op of ops) {
    switch (op.kind) {
      case "addHighlight": {
        const h = cleanHighlight(op.h);
        const d = h && edit(op.doc, true);
        if (d) d.highlights = sortHighlights([...d.highlights.filter((x) => x.id !== h.id), h]);
        break;
      }
      case "setHighlightColor": {
        if (!isColor(op.color) || !holds(op.doc, "highlights", op.id)) break;
        const d = edit(op.doc, false)!;
        d.highlights = d.highlights.map((x) => (x.id === op.id ? { ...x, color: op.color } : x));
        break;
      }
      case "removeHighlight": {
        if (!holds(op.doc, "highlights", op.id)) break;
        const d = edit(op.doc, false)!;
        d.highlights = d.highlights.filter((x) => x.id !== op.id);
        break;
      }
      case "addBookmark": {
        const b = cleanBookmark(op.b);
        const d = b && edit(op.doc, true);
        if (d) d.bookmarks = sortBookmarks([...d.bookmarks.filter((x) => x.id !== b.id), b]);
        break;
      }
      case "renameBookmark": {
        if (typeof op.label !== "string" || !holds(op.doc, "bookmarks", op.id)) break;
        const d = edit(op.doc, false)!;
        d.bookmarks = d.bookmarks.map((x) => (x.id === op.id ? { ...x, label: op.label } : x));
        break;
      }
      case "removeBookmark": {
        if (!holds(op.doc, "bookmarks", op.id)) break;
        const d = edit(op.doc, false)!;
        d.bookmarks = d.bookmarks.filter((x) => x.id !== op.id);
        break;
      }
      case "setLast": {
        // The later read wins: a slower computer's older spot doesn't pull the reader back.
        const last = cleanLast(op.last);
        const had = docs[op.doc]?.last;
        if (!last || (had && time(had.at) >= time(last.at))) break;
        const d = edit(op.doc, true);
        if (d) d.last = last;
        break;
      }
      case "setFingerprint": {
        if (!isId(op.fingerprint)) break;
        const pages = isPage(op.pages) ? op.pages : undefined;
        // A PDF opened where a trashed one's marks wait: the same file put back takes them
        // back, another one starts afresh. One stored without a fingerprint can't be told.
        const had = docs[op.doc];
        if (had?.trashed && had.fingerprint !== undefined && !samePdf(had, op.fingerprint, pages)) drop(op.doc);
        const cur = docs[op.doc];
        if (cur && !cur.trashed && cur.fingerprint === op.fingerprint && (pages === undefined || cur.pages === pages)) break;
        const d = edit(op.doc, true);
        if (!d) break;
        if (d.fingerprint !== op.fingerprint) delete d.pages; // the old file's
        d.fingerprint = op.fingerprint;
        if (pages !== undefined) d.pages = pages;
        delete d.trashed;
        break;
      }
      case "move": {
        const { from, to } = op;
        if (!isId(from) || !isId(to) || from === to) break;
        // Only what's under `from` moves, over whatever its new key held (the file there was
        // replaced); with nothing there — the move applied already — nothing happens. A
        // trashed entry stays: Put Back brings its PDF to where it was.
        const moved = Object.keys(docs).filter((key) => under(from, key) && !docs[key].trashed)
          .map((key) => ({ key, to: to + key.slice(from.length), doc: docs[key], own: mine.has(key) }));
        for (const m of moved) drop(m.key);
        for (const m of moved) {
          docs[m.to] = m.doc;
          if (m.own) mine.add(m.to); else mine.delete(m.to);
        }
        break;
      }
      case "copy": {
        // Over whatever the copy's path held; the doc's arrays are never changed in place.
        const src = docs[op.from];
        if (!isId(op.to) || op.from === op.to || !src || src.trashed) break;
        docs[op.to] = { ...src };
        mine.add(op.to);
        break;
      }
      case "trash": {
        if (!isTime(op.at)) break;
        for (const gone of Array.isArray(op.paths) ? op.paths : []) {
          if (!isId(gone)) continue;
          for (const key of Object.keys(docs)) {
            if (under(gone, key) && !docs[key].trashed) edit(key, false)!.trashed = op.at;
          }
        }
        break;
      }
      case "prune": {
        const before = time(op.before);
        for (const key of Object.keys(docs)) {
          const at = docs[key].trashed;
          if (at && time(at) < before) drop(key);
        }
        break;
      }
    }
  }
  for (const key of mine) if (!docs[key].fingerprint && isEmptyDoc(docs[key])) delete docs[key];
  return { version: 1, docs };
}

/**
 * The entry of a PDF moved or renamed outside the app (no entry under its new path):
 * the same fingerprint, its file gone. A copy whose file is still there keeps its own
 * marks, a trashed PDF's wait for its Put Back, and another page count is another PDF
 * (a chapter split off the book keeps the book's /ID). Of several, the one read last.
 * null when there's none.
 */
export function findDocByFingerprint(f: PdfMarksFile, fingerprint: string, exists: (rel: string) => boolean, pages?: number): string | null {
  if (!fingerprint) return null;
  let best: string | null = null;
  let bestAt = -Infinity;
  for (const key of Object.keys(f.docs).sort(cmp)) {
    const doc = f.docs[key];
    if (doc.trashed || !samePdf(doc, fingerprint, isPage(pages) ? pages : undefined) || exists(key)) continue;
    const at = doc.last ? time(doc.last.at) : -Infinity;
    if (best === null || at > bestAt) { best = key; bestAt = at; }
  }
  return best;
}

/**
 * The ops that bring the marks of `copy` — a sync conflict copy of the file, the other
 * computer's version that lost — in over `into`, the marks held here. Items come in by
 * id (one there already is the same mark), the later spot wins. A fingerprint is taken
 * only where there's none: on a trashed entry it would bring it back, or drop it, as a
 * PDF opening there does. A doc trashed in the copy is trashed here unless it's live here.
 */
export function pdfMarksMergeOps(copy: PdfMarksFile, into: PdfMarksFile): PdfMarksOp[] {
  const ops: PdfMarksOp[] = [];
  for (const [doc, m] of Object.entries(copy.docs)) {
    const here = into.docs[doc];
    if (m.last) ops.push({ kind: "setLast", doc, last: m.last });
    for (const b of m.bookmarks) ops.push({ kind: "addBookmark", doc, b });
    for (const h of m.highlights) ops.push({ kind: "addHighlight", doc, h });
    // After the rest: a fingerprint alone isn't kept.
    if (m.fingerprint && !here?.fingerprint && !here?.trashed) {
      ops.push({ kind: "setFingerprint", doc, fingerprint: m.fingerprint, ...(m.pages ? { pages: m.pages } : {}) });
    }
    if (m.trashed && (!here || here.trashed)) ops.push({ kind: "trash", paths: [doc], at: m.trashed });
  }
  return ops;
}

// 32 characters: a byte's low five bits pick one with no bias.
const ID_CHARS = "0123456789abcdefghijklmnopqrstuv";

/** A short random id for a highlight or a bookmark (50 bits — unique within a book). */
export function newMarkId(): string {
  let id = "";
  for (const b of crypto.getRandomValues(new Uint8Array(10))) id += ID_CHARS[b & 31];
  return id;
}

/**
 * `abs` inside the vault `root`, with "/" separators, as the file keys it; null outside
 * it (or the root itself). Takes the tree's form — the root as the app holds it + "/" +
 * the path, "C:\Users\me\Vault/Books/a.pdf" on Windows (vaultMeta.ts) — and the
 * watcher's all-"\" one alike.
 */
export function vaultRel(root: string, abs: string): string | null {
  const base = root.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!base) return null;
  const path = abs.replace(/\\/g, "/");
  if (!path.startsWith(`${base}/`)) return null;
  const rel = path.slice(base.length + 1).replace(/\/+$/, "");
  return rel && !rel.split("/").includes("..") ? rel : null;
}
