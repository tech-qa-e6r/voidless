import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The PDF reader's highlights, bookmarks and last spot live in the vault's _pdf-marks.json
// (pdfMarks.ts pure, pdfMarksStore.ts its I/O). The store's disk is a fake one here:
// reads through plugin-fs, writes through vaultFs → the backend's vault_write_text.
const fake = vi.hoisted(() => ({
  files: new Map<string, string>(),
  /** Listed in their folder, but a read fails: a cloud placeholder while offline. */
  unreadable: new Set<string>(),
  writes: [] as { path: string; contents: string }[],
  reads: 0,
  failWrites: 0,
  /** Reads of these never answer: an iCloud placeholder downloading while offline. */
  hang: new Set<string>(),
}));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  readTextFile: async (path: string) => {
    fake.reads++;
    if (fake.hang.has(path)) return new Promise<string>(() => {});
    const text = fake.files.get(path);
    if (text === undefined || fake.unreadable.has(path)) throw new Error("no such file");
    return text;
  },
  readDir: async (dir: string) => [...fake.files.keys()]
    .filter((p) => p.slice(0, p.lastIndexOf("/")) === dir)
    .map((p) => ({ name: p.slice(p.lastIndexOf("/") + 1), isDirectory: false, isFile: true, isSymlink: false })),
}));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { path: string; contents: string }) => {
    if (cmd !== "vault_write_text") throw new Error(`not a command here: ${cmd}`);
    if (fake.failWrites > 0) { fake.failWrites--; throw new Error("disk full"); }
    fake.writes.push(args);
    fake.files.set(args.path, args.contents);
  },
}));

import {
  PDF_MARKS_FILE, applyPdfMarksOps, emptyMarks, findDocByFingerprint, newMarkId, pdfMarksMergeOps, readPdfMarks,
  serializePdfMarks, vaultRel, withHeldFingerprints,
  type PdfBookmark, type PdfDocMarks, type PdfHighlight, type PdfLastSpot, type PdfMarksFile, type PdfMarksOp,
} from "../../alt-text-editor/src/pdf/pdfMarks";

const T1 = "2026-11-01T10:00:00.000Z";
const T2 = "2026-11-02T10:00:00.000Z";
const T3 = "2026-11-03T10:00:00.000Z";

const hl = (id: string, page: number, y = 0.1, more: Partial<PdfHighlight> = {}): PdfHighlight =>
  ({ id, page, rects: [{ x: 0.1, y, w: 0.5, h: 0.02 }], text: `text ${id}`, color: "yellow", created: T1, ...more });
const bm = (id: string, page: number, y = 0, more: Partial<PdfBookmark> = {}): PdfBookmark =>
  ({ id, page, y, label: `Page ${page}`, created: T1, ...more });
const spot = (page: number, at: string, y = 0.5): PdfLastSpot => ({ page, y, at });
const marks = (docs: Record<string, Partial<PdfDocMarks>>): PdfMarksFile =>
  ({ version: 1, docs: Object.fromEntries(Object.entries(docs).map(([k, d]) => [k, { bookmarks: [], highlights: [], ...d }])) });
const ids = (list: { id: string }[] | undefined) => (list ?? []).map((x) => x.id);
/** The marks of a text that must be a marks file. */
const parsed = (text: string): PdfMarksFile => {
  const f = readPdfMarks(text);
  if (!f) throw new Error(`not a marks file: ${text}`);
  return f;
};

describe("readPdfMarks", () => {
  it("a broken, empty or odd file is no marks file at all (never \"no marks\") and never throws", () => {
    for (const text of ["", "  \n", "{oops", '{"version": 1, "docs": {"a.p', "<<<<<<< HEAD\n{}", "null", "[]", '"x"', '{"docs": 5}', '{"docs": []}', '{"version": 1}']) {
      expect(readPdfMarks(text)).toBeNull();
    }
    expect(readPdfMarks('{"version": 1, "docs": {}}')).toEqual(emptyMarks());
  });

  it("keeps a page count and a trash time, drops ones that aren't", () => {
    const f = parsed(JSON.stringify({
      version: 1,
      docs: {
        "a.pdf": { fingerprint: "fp", pages: 12, trashed: T1, last: spot(1, T1) },
        "b.pdf": { fingerprint: "fp", pages: 0, trashed: "soon", last: spot(1, T1) },
        "c.pdf": { pages: 2.5, trashed: 5, last: spot(1, T1) },
      },
    }));
    expect(f.docs["a.pdf"]).toEqual({ fingerprint: "fp", pages: 12, trashed: T1, last: spot(1, T1), bookmarks: [], highlights: [] });
    expect(f.docs["b.pdf"]).toEqual({ fingerprint: "fp", last: spot(1, T1), bookmarks: [], highlights: [] });
    expect(f.docs["c.pdf"]).toEqual({ last: spot(1, T1), bookmarks: [], highlights: [] });
  });

  it("drops bad entries, keeps fractions on the page", () => {
    const raw = {
      version: 1,
      docs: {
        "": { last: spot(1, T1) },
        "junk.pdf": 5,
        "nothing.pdf": { fingerprint: "fp", bookmarks: "x", highlights: [{ id: "h", page: 1, rects: [] }] },
        "Books/a.pdf": {
          fingerprint: 42,
          last: { page: 3, y: 1.7, at: T1 },
          bookmarks: [
            { id: "b1", page: 2, y: -0.5, label: "Two", created: T1 },
            { id: "", page: 1, y: 0 },
            { id: "b2", page: 0, y: 0 },
            { id: "b3", page: 1.5, y: 0 },
            { id: "b4", page: "2", y: 0 },
            { id: "b5", page: 1, y: "0.5" },
            { id: "b6", page: 1, y: 0.25 },
            "nope",
          ],
          highlights: [
            {
              id: "h1", page: 1, text: "Hi", color: "purple", created: T1,
              rects: [
                { x: -0.2, y: 0.5, w: 0.5, h: 0.1 },
                { x: 0.75, y: 0.5, w: 0.5, h: 0.75 }, // runs off the page: cut at the edge
                { x: 0.1, y: 0.1, w: 0, h: 0.1 }, // nothing left of it
                { x: 0.1 },
              ],
            },
            { id: "h2", page: 1, rects: [{ x: 0.1, y: 0.1, w: 0, h: 0.1 }], color: "blue" },
            { id: "h3", page: 2, rects: "x" },
          ],
        },
        "Books/b.pdf": { fingerprint: "fp-b", last: { page: 1, y: 0.5, at: "yesterday" }, bookmarks: [{ id: "b", page: 1, y: 0 }] },
      },
    };
    const f = parsed(JSON.stringify(raw));
    expect(Object.keys(f.docs).sort()).toEqual(["Books/a.pdf", "Books/b.pdf"]);
    const a = f.docs["Books/a.pdf"];
    expect(a.fingerprint).toBeUndefined();
    expect(a.last).toEqual({ page: 3, y: 1, at: T1 });
    expect(a.bookmarks).toEqual([
      { id: "b6", page: 1, y: 0.25, label: "", created: "" },
      { id: "b1", page: 2, y: 0, label: "Two", created: T1 },
    ]);
    expect(a.highlights).toEqual([{
      id: "h1", page: 1, text: "Hi", color: "yellow", created: T1,
      rects: [{ x: 0, y: 0.5, w: 0.5, h: 0.1 }, { x: 0.75, y: 0.5, w: 0.25, h: 0.5 }],
    }]);
    // A spot read at a time that isn't one is no spot.
    expect(f.docs["Books/b.pdf"]).toEqual({ fingerprint: "fp-b", bookmarks: [bm("b", 1, 0, { label: "", created: "" })], highlights: [] });
  });

  it("drops numbers that aren't finite (1e999 parses as Infinity)", () => {
    const text = JSON.stringify({
      version: 1,
      docs: {
        "a.pdf": {
          last: { page: 1, y: "INF", at: T1 },
          bookmarks: [{ ...bm("b1", 1), y: "INF" }, bm("b2", 2)],
          highlights: [{ ...hl("h1", 1), rects: [{ x: "-INF", y: 0, w: 0.1, h: 0.1 }] }, hl("h2", 2)],
        },
      },
    }).replace(/"-INF"/g, "-1e999").replace(/"INF"/g, "1e999");
    const a = parsed(text).docs["a.pdf"];
    expect(a.last).toBeUndefined();
    expect(ids(a.bookmarks)).toEqual(["b2"]);
    expect(ids(a.highlights)).toEqual(["h2"]);
  });

  it("one item per id: the later one in the file wins", () => {
    const text = JSON.stringify({ version: 1, docs: { "a.pdf": { bookmarks: [bm("b", 1, 0, { label: "old" }), bm("b", 1, 0, { label: "new" })] } } });
    expect(parsed(text).docs["a.pdf"].bookmarks).toEqual([bm("b", 1, 0, { label: "new" })]);
  });
});

describe("serializePdfMarks", () => {
  const f = marks({
    "B/y.pdf": { last: spot(4, T1) },
    "A/x.pdf": {
      fingerprint: "fp",
      bookmarks: [bm("b3", 5, 0.5), bm("b2", 2, 0.75), bm("b1", 2, 0.25)],
      highlights: [hl("h3", 3, 0.2), hl("h2", 1, 0.5, { created: T2 }), hl("h1", 1, 0.5)],
    },
  });

  it("is stable: docs by path, items by page then place then time, 2 spaces, a newline at the end", () => {
    const text = serializePdfMarks(f);
    expect(text.startsWith('{\n  "version": 1,\n  "docs": {\n    "A/x.pdf": {\n')).toBe(true);
    expect(text.endsWith("}\n")).toBe(true);
    expect(text.indexOf('"A/x.pdf"')).toBeLessThan(text.indexOf('"B/y.pdf"'));
    const back = parsed(text).docs["A/x.pdf"];
    expect(ids(back.bookmarks)).toEqual(["b1", "b2", "b3"]);
    expect(ids(back.highlights)).toEqual(["h1", "h2", "h3"]);
    // The same marks held in another order write the same text.
    const reversed: PdfMarksFile = { version: 1, docs: { "A/x.pdf": { ...f.docs["A/x.pdf"], highlights: [...f.docs["A/x.pdf"].highlights].reverse() }, "B/y.pdf": f.docs["B/y.pdf"] } };
    expect(serializePdfMarks(reversed)).toBe(text);
  });

  it("round-trips", () => {
    const text = serializePdfMarks(f);
    const back = parsed(text);
    expect(back).toEqual(parsed(serializePdfMarks(back)));
    expect(serializePdfMarks(back)).toBe(text);
    expect(back.docs["A/x.pdf"].fingerprint).toBe("fp");
    expect(back.docs["B/y.pdf"]).toEqual({ last: spot(4, T1), bookmarks: [], highlights: [] });
  });

  it("leaves out a doc with nothing in it, a fingerprint alone too", () => {
    const text = serializePdfMarks(marks({ "a.pdf": { fingerprint: "fp" }, "b.pdf": {} }));
    expect(JSON.parse(text)).toEqual({ version: 1, docs: {} });
    expect(serializePdfMarks(emptyMarks())).toBe('{\n  "version": 1,\n  "docs": {}\n}\n');
  });
});

describe("withHeldFingerprints", () => {
  it("keeps the fingerprints held here that the file can't hold, where the file has no entry", () => {
    const read = marks({ "b.pdf": { highlights: [hl("h1", 1)] }, "c.pdf": { last: spot(2, T1) } });
    const held = marks({
      "a.pdf": { fingerprint: "fp-a", pages: 3 }, // opened here, no marks yet
      "b.pdf": { fingerprint: "fp-b" }, // the file has an entry: the file's
      "d.pdf": { fingerprint: "fp-d", highlights: [hl("h2", 1)] }, // a file holds it: gone from it means gone
      "e.pdf": { last: spot(1, T1) },
    });
    const out = withHeldFingerprints(read, held);
    expect(Object.keys(out.docs).sort()).toEqual(["a.pdf", "b.pdf", "c.pdf"]);
    expect(out.docs["a.pdf"]).toBe(held.docs["a.pdf"]);
    expect(out.docs["b.pdf"]).toBe(read.docs["b.pdf"]);
    expect(Object.keys(read.docs)).toEqual(["b.pdf", "c.pdf"]); // left alone
    // Nothing to keep: the very same marks.
    expect(withHeldFingerprints(read, marks({ "e.pdf": { last: spot(1, T1) } }))).toBe(read);
    expect(withHeldFingerprints(read, null)).toBe(read);
  });
});

describe("applyPdfMarksOps", () => {
  const base = () => marks({ "a.pdf": { fingerprint: "fp", highlights: [hl("h1", 1)], bookmarks: [bm("b1", 2)] }, "other.pdf": { last: spot(9, T1) } });

  it("every op does its thing, and each one applied again changes nothing", () => {
    const ops: PdfMarksOp[] = [
      { kind: "addHighlight", doc: "a.pdf", h: hl("h2", 3) },
      { kind: "setHighlightColor", doc: "a.pdf", id: "h1", color: "green" },
      { kind: "removeHighlight", doc: "a.pdf", id: "h2" },
      { kind: "addBookmark", doc: "a.pdf", b: bm("b2", 1, 0.5) },
      { kind: "renameBookmark", doc: "a.pdf", id: "b1", label: "Chapter 2" },
      { kind: "removeBookmark", doc: "a.pdf", id: "b2" },
      { kind: "setLast", doc: "a.pdf", last: spot(7, T2) },
      { kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp2" },
      { kind: "addHighlight", doc: "new.pdf", h: hl("n1", 1) },
    ];
    const out = applyPdfMarksOps(base(), ops);
    expect(out.docs["a.pdf"]).toEqual({
      fingerprint: "fp2",
      last: spot(7, T2),
      bookmarks: [bm("b1", 2, 0, { label: "Chapter 2" })],
      highlights: [hl("h1", 1, 0.1, { color: "green" })],
    });
    expect(ids(out.docs["new.pdf"].highlights)).toEqual(["n1"]);
    expect(serializePdfMarks(applyPdfMarksOps(out, ops))).toBe(serializePdfMarks(out));
    for (const op of ops) {
      const once = applyPdfMarksOps(base(), [op]);
      expect(serializePdfMarks(applyPdfMarksOps(once, [op]))).toBe(serializePdfMarks(once));
    }
  });

  it("an add of an id that's there replaces it", () => {
    const out = applyPdfMarksOps(base(), [
      { kind: "addHighlight", doc: "a.pdf", h: hl("h1", 4, 0.3, { color: "pink", text: "moved" }) },
      { kind: "addBookmark", doc: "a.pdf", b: bm("b1", 2, 0, { label: "renamed" }) },
    ]);
    expect(out.docs["a.pdf"].highlights).toEqual([hl("h1", 4, 0.3, { color: "pink", text: "moved" })]);
    expect(out.docs["a.pdf"].bookmarks).toEqual([bm("b1", 2, 0, { label: "renamed" })]);
  });

  it("an unknown id or doc changes nothing and makes no doc", () => {
    const f = base();
    const out = applyPdfMarksOps(f, [
      { kind: "setHighlightColor", doc: "a.pdf", id: "nope", color: "blue" },
      { kind: "removeHighlight", doc: "a.pdf", id: "nope" },
      { kind: "renameBookmark", doc: "a.pdf", id: "nope", label: "x" },
      { kind: "removeBookmark", doc: "missing.pdf", id: "b1" },
      { kind: "setHighlightColor", doc: "missing.pdf", id: "h1", color: "blue" },
    ]);
    expect(out).toEqual(f);
    expect(out.docs["a.pdf"]).toBe(f.docs["a.pdf"]);
  });

  it("a reader's junk never reaches the file: NaN, Infinity, page 0, an unknown colour", () => {
    const f = base();
    const out = applyPdfMarksOps(f, [
      { kind: "addBookmark", doc: "a.pdf", b: bm("x1", 1, NaN) },
      { kind: "addBookmark", doc: "a.pdf", b: bm("x2", 0) },
      { kind: "addBookmark", doc: "a.pdf", b: bm("", 1) },
      { kind: "addHighlight", doc: "a.pdf", h: { ...hl("x3", 1), rects: [{ x: Infinity, y: 0, w: 0.1, h: 0.1 }] } },
      { kind: "addHighlight", doc: "a.pdf", h: { ...hl("x4", 1), rects: [] } },
      { kind: "addHighlight", doc: "", h: hl("x5", 1) },
      { kind: "setLast", doc: "a.pdf", last: spot(2, T2, NaN) },
      { kind: "setLast", doc: "a.pdf", last: spot(2, "soon") },
      { kind: "setHighlightColor", doc: "a.pdf", id: "h1", color: "purple" as never },
      { kind: "setFingerprint", doc: "a.pdf", fingerprint: "" },
    ]);
    expect(out).toEqual(f);
    // Fractions out of range are kept on the page rather than dropped.
    const kept = applyPdfMarksOps(f, [{ kind: "addBookmark", doc: "a.pdf", b: bm("b9", 1, 1.25) }]);
    expect(kept.docs["a.pdf"].bookmarks[0]).toEqual(bm("b9", 1, 1));
  });

  it("leaves its input alone; docs no op touched stay the same objects", () => {
    const f = base();
    const before = JSON.stringify(f);
    const out = applyPdfMarksOps(f, [{ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 1) }, { kind: "move", from: "a.pdf", to: "b.pdf" }]);
    expect(JSON.stringify(f)).toBe(before);
    expect(out).not.toBe(f);
    expect(out.docs["other.pdf"]).toBe(f.docs["other.pdf"]);
    expect(ids(out.docs["b.pdf"].highlights)).toEqual(["h1", "h2"]);
  });

  it("setLast: only a later read moves the spot", () => {
    const f = applyPdfMarksOps(base(), [{ kind: "setLast", doc: "a.pdf", last: spot(5, T2) }]);
    expect(applyPdfMarksOps(f, [{ kind: "setLast", doc: "a.pdf", last: spot(1, T1) }]).docs["a.pdf"].last).toEqual(spot(5, T2));
    expect(applyPdfMarksOps(f, [{ kind: "setLast", doc: "a.pdf", last: spot(1, T2) }]).docs["a.pdf"].last).toEqual(spot(5, T2));
    expect(applyPdfMarksOps(f, [{ kind: "setLast", doc: "a.pdf", last: spot(8, T3, 0.25) }]).docs["a.pdf"].last).toEqual(spot(8, T3, 0.25));
    // Times in another ISO form compare as times, not as text.
    expect(applyPdfMarksOps(f, [{ kind: "setLast", doc: "a.pdf", last: spot(1, "2026-11-02T12:00:00+03:00") }]).docs["a.pdf"].last).toEqual(spot(5, T2));
  });

  it("taking the last mark away leaves no doc behind, unless it keeps a fingerprint", () => {
    const f = marks({ "a.pdf": { highlights: [hl("h1", 1)] }, "b.pdf": { fingerprint: "fp", bookmarks: [bm("b1", 1)] } });
    const out = applyPdfMarksOps(f, [{ kind: "removeHighlight", doc: "a.pdf", id: "h1" }, { kind: "removeBookmark", doc: "b.pdf", id: "b1" }]);
    expect(Object.keys(out.docs)).toEqual(["b.pdf"]);
    expect(out.docs["b.pdf"]).toEqual({ fingerprint: "fp", bookmarks: [], highlights: [] });
  });

  it("setFingerprint: the page count comes with it; another file there drops the old count", () => {
    const f = applyPdfMarksOps(base(), [{ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp", pages: 7 }]);
    expect(f.docs["a.pdf"]).toMatchObject({ fingerprint: "fp", pages: 7 });
    // Sent again, or without a count: nothing changes.
    expect(applyPdfMarksOps(f, [{ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp", pages: 7 }]).docs["a.pdf"]).toBe(f.docs["a.pdf"]);
    expect(applyPdfMarksOps(f, [{ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp" }]).docs["a.pdf"]).toBe(f.docs["a.pdf"]);
    const other = applyPdfMarksOps(f, [{ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp2" }]).docs["a.pdf"];
    expect(other.fingerprint).toBe("fp2");
    expect(other.pages).toBeUndefined();
    expect(ids(other.highlights)).toEqual(["h1"]);
    // Not a count: left out.
    expect(applyPdfMarksOps(base(), [{ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp", pages: 0 }]).docs["a.pdf"].pages).toBeUndefined();
  });
});

describe("move / copy / trash", () => {
  const shelf = () => marks({
    "Book/a.pdf": { highlights: [hl("a", 1)] },
    "Book/sub/b.pdf": { bookmarks: [bm("b", 1)] },
    "Book2/c.pdf": { last: spot(1, T1) },
    "Book.pdf": { last: spot(2, T1) },
    "x.pdf": { last: spot(3, T1) },
  });

  it("a file move re-keys its entry, over what was at the new name", () => {
    const f = marks({ "x.pdf": { last: spot(3, T1) }, "y.pdf": { last: spot(9, T2) } });
    const out = applyPdfMarksOps(f, [{ kind: "move", from: "x.pdf", to: "y.pdf" }]);
    expect(out.docs).toEqual({ "y.pdf": { last: spot(3, T1), bookmarks: [], highlights: [] } });
  });

  it("a folder move takes everything under it, not a sibling that only starts the same", () => {
    const out = applyPdfMarksOps(shelf(), [{ kind: "move", from: "Book", to: "Library/Book" }]);
    expect(Object.keys(out.docs).sort()).toEqual(["Book.pdf", "Book2/c.pdf", "Library/Book/a.pdf", "Library/Book/sub/b.pdf", "x.pdf"]);
    expect(ids(out.docs["Library/Book/a.pdf"].highlights)).toEqual(["a"]);
  });

  it("a move applied again does nothing (nothing left at the old name)", () => {
    const op: PdfMarksOp = { kind: "move", from: "Book", to: "Shelf" };
    const once = applyPdfMarksOps(shelf(), [op]);
    expect(applyPdfMarksOps(once, [op])).toEqual(once);
    // A move with nothing under it leaves the target alone.
    const f = marks({ "y.pdf": { last: spot(9, T2) } });
    expect(applyPdfMarksOps(f, [{ kind: "move", from: "x.pdf", to: "y.pdf" }])).toEqual(f);
  });

  it("a copy gets the original's marks as its own, over what was there; not a trashed one's", () => {
    const f = marks({
      "a.pdf": { fingerprint: "fp", pages: 2, highlights: [hl("h1", 1)] },
      "t.pdf": { trashed: T1, highlights: [hl("t1", 1)] },
      "b.pdf": { last: spot(9, T1) },
    });
    const ops: PdfMarksOp[] = [
      { kind: "copy", from: "a.pdf", to: "b.pdf" },
      { kind: "copy", from: "t.pdf", to: "u.pdf" },
      { kind: "copy", from: "missing.pdf", to: "c.pdf" },
      { kind: "copy", from: "a.pdf", to: "a.pdf" },
    ];
    const out = applyPdfMarksOps(f, ops);
    expect(out.docs["b.pdf"]).toEqual(f.docs["a.pdf"]);
    expect(out.docs["a.pdf"]).toBe(f.docs["a.pdf"]);
    expect(Object.keys(out.docs).sort()).toEqual(["a.pdf", "b.pdf", "t.pdf"]);
    expect(serializePdfMarks(applyPdfMarksOps(out, ops))).toBe(serializePdfMarks(out));
    // The copy's marks are its own from then on.
    const after = applyPdfMarksOps(out, [{ kind: "removeHighlight", doc: "b.pdf", id: "h1" }, { kind: "addHighlight", doc: "a.pdf", h: hl("h2", 2) }]);
    expect(ids(after.docs["a.pdf"].highlights)).toEqual(["h1", "h2"]);
    expect(ids(after.docs["b.pdf"].highlights)).toEqual([]);
  });

  it("trash keeps the marks of files and folders, marked, not of siblings; again changes nothing", () => {
    const op: PdfMarksOp = { kind: "trash", paths: ["Book", "x.pdf", "never.pdf"], at: T2 };
    const out = applyPdfMarksOps(shelf(), [op]);
    expect(Object.keys(out.docs).sort()).toEqual(Object.keys(shelf().docs).sort());
    const trashed = Object.keys(out.docs).filter((k) => out.docs[k].trashed).sort();
    expect(trashed).toEqual(["Book/a.pdf", "Book/sub/b.pdf", "x.pdf"]);
    expect(ids(out.docs["Book/a.pdf"].highlights)).toEqual(["a"]);
    expect(out.docs["Book.pdf"].trashed).toBeUndefined();
    expect(applyPdfMarksOps(out, [op])).toEqual(out);
    // Trashed again later: it keeps the first time (what the 30 days count from).
    expect(applyPdfMarksOps(out, [{ ...op, at: T3 }]).docs["x.pdf"].trashed).toBe(T2);
    expect(applyPdfMarksOps(shelf(), [{ ...op, at: "soon" }])).toEqual(shelf());
  });

  it("the same PDF opening there again takes its marks back; another one starts afresh", () => {
    const f = marks({
      "a.pdf": { fingerprint: "fp", pages: 10, trashed: T1, highlights: [hl("h1", 1)], last: spot(4, T1) },
      "n.pdf": { trashed: T1, highlights: [hl("n1", 1)] },
    });
    const open = (doc: string, fingerprint: string, pages?: number) =>
      applyPdfMarksOps(f, [{ kind: "setFingerprint", doc, fingerprint, ...(pages ? { pages } : {}) }]).docs[doc];
    expect(open("a.pdf", "fp", 10)).toEqual({ fingerprint: "fp", pages: 10, highlights: [hl("h1", 1)], bookmarks: [], last: spot(4, T1) });
    expect(open("a.pdf", "fp")?.trashed).toBeUndefined();
    // Another file at that path, or a part of the same book (its /ID, fewer pages).
    expect(open("a.pdf", "other", 10)).toEqual({ fingerprint: "other", pages: 10, bookmarks: [], highlights: [] });
    expect(open("a.pdf", "fp", 3)).toEqual({ fingerprint: "fp", pages: 3, bookmarks: [], highlights: [] });
    // Stored without a fingerprint: can't be told, its marks come back.
    expect(open("n.pdf", "fp-n")).toEqual({ fingerprint: "fp-n", bookmarks: [], highlights: [hl("n1", 1)] });
    // Other ops leave it trashed: marks added there wait with the rest.
    const added = applyPdfMarksOps(f, [{ kind: "addBookmark", doc: "a.pdf", b: bm("b1", 2) }]).docs["a.pdf"];
    expect(added.trashed).toBe(T1);
    expect(ids(added.bookmarks)).toEqual(["b1"]);
  });

  it("a move leaves a trashed entry where Put Back brings its PDF", () => {
    const f = applyPdfMarksOps(shelf(), [{ kind: "trash", paths: ["Book/a.pdf"], at: T1 }]);
    const out = applyPdfMarksOps(f, [{ kind: "move", from: "Book", to: "Shelf" }]);
    expect(Object.keys(out.docs).sort()).toEqual(["Book.pdf", "Book/a.pdf", "Book2/c.pdf", "Shelf/sub/b.pdf", "x.pdf"]);
    expect(out.docs["Book/a.pdf"].trashed).toBe(T1);
  });

  it("prune drops what was trashed before then, nothing else", () => {
    const f = marks({
      "old.pdf": { trashed: T1, last: spot(1, T1) },
      "recent.pdf": { trashed: T3, last: spot(1, T1) },
      "live.pdf": { last: spot(1, T1) },
    });
    const out = applyPdfMarksOps(f, [{ kind: "prune", before: T2 }]);
    expect(Object.keys(out.docs).sort()).toEqual(["live.pdf", "recent.pdf"]);
    expect(applyPdfMarksOps(f, [{ kind: "prune", before: "never" }])).toEqual(f);
  });
});

describe("read-merge-write (two computers, one synced file)", () => {
  // What a flush does: our pending ops over the file as it is on disk right then.
  const flushOver = (diskText: string, pending: PdfMarksOp[]) => serializePdfMarks(applyPdfMarksOps(parsed(diskText), pending));
  const f0 = serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1)] } }));

  it("keeps what the other computer wrote meanwhile", () => {
    const mine: PdfMarksOp[] = [{ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 2) }, { kind: "addBookmark", doc: "b.pdf", b: bm("b1", 4) }];
    const theirs = flushOver(f0, [{ kind: "addHighlight", doc: "a.pdf", h: hl("h3", 3) }, { kind: "setLast", doc: "c.pdf", last: spot(12, T1) }]);
    const out = parsed(flushOver(theirs, mine));
    expect(ids(out.docs["a.pdf"].highlights)).toEqual(["h1", "h2", "h3"]);
    expect(ids(out.docs["b.pdf"].bookmarks)).toEqual(["b1"]);
    expect(out.docs["c.pdf"].last).toEqual(spot(12, T1));
  });

  it("a deletion doesn't come back from the other computer, whose memory still has it", () => {
    // Both started from f0. One removes h1 and writes; the other (h1 still in its view)
    // adds h2 and writes after — only its own op goes over the file.
    const one = flushOver(f0, [{ kind: "removeHighlight", doc: "a.pdf", id: "h1" }]);
    const two = flushOver(one, [{ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 2) }]);
    expect(ids(parsed(two).docs["a.pdf"].highlights)).toEqual(["h2"]);
    // A PDF moved to the Trash stays trashed.
    const gone = flushOver(f0, [{ kind: "trash", paths: ["a.pdf"], at: T2 }]);
    expect(parsed(flushOver(gone, [{ kind: "setLast", doc: "z.pdf", last: spot(1, T1) }])).docs["a.pdf"].trashed).toBe(T2);
  });

  it("the later reading spot wins, whichever computer writes last", () => {
    const one = flushOver(f0, [{ kind: "setLast", doc: "a.pdf", last: spot(30, T2) }]);
    const two = flushOver(one, [{ kind: "setLast", doc: "a.pdf", last: spot(10, T1) }]);
    expect(parsed(two).docs["a.pdf"].last).toEqual(spot(30, T2));
  });
});

describe("pdfMarksMergeOps (a sync conflict copy of the file)", () => {
  const into = marks({
    "live.pdf": { fingerprint: "fp1", highlights: [hl("h1", 1)], last: spot(5, T2) },
    "gone.pdf": { fingerprint: "fp2", trashed: T2, highlights: [hl("g1", 1)] },
  });
  const copy = marks({
    "live.pdf": { fingerprint: "other", trashed: T1, highlights: [hl("h2", 2)], last: spot(3, T1) },
    "gone.pdf": { fingerprint: "fp2", highlights: [hl("g2", 2)] },
    "new.pdf": { fingerprint: "fp3", pages: 4, trashed: T1, bookmarks: [bm("b1", 1)] },
    "plain.pdf": { fingerprint: "fp4", pages: 2, last: spot(2, T3) },
  });

  it("brings the copy's marks in, keeps ours; a fingerprint only where there's none", () => {
    const out = applyPdfMarksOps(into, pdfMarksMergeOps(copy, into));
    // Live here: both sides' items, the later spot, our fingerprint; trashed there, not here.
    expect(out.docs["live.pdf"]).toEqual({ fingerprint: "fp1", last: spot(5, T2), bookmarks: [], highlights: [hl("h1", 1), hl("h2", 2)] });
    // Trashed here: stays so, with the copy's items too.
    expect(out.docs["gone.pdf"]).toEqual({ fingerprint: "fp2", trashed: T2, bookmarks: [], highlights: [hl("g1", 1), hl("g2", 2)] });
    // New here: as the copy had it, trashed one included.
    expect(out.docs["new.pdf"]).toEqual(copy.docs["new.pdf"]);
    expect(out.docs["plain.pdf"]).toEqual(copy.docs["plain.pdf"]);
    // Merged again: nothing more.
    expect(serializePdfMarks(applyPdfMarksOps(out, pdfMarksMergeOps(copy, out)))).toBe(serializePdfMarks(out));
    expect(pdfMarksMergeOps(emptyMarks(), into)).toEqual([]);
  });
});

describe("findDocByFingerprint", () => {
  const f = marks({
    "Old/book.pdf": { fingerprint: "fp1", last: spot(3, T1) },
    "Older/book.pdf": { fingerprint: "fp1", last: spot(9, T2) },
    "Copy/book.pdf": { fingerprint: "fp1", last: spot(5, T3) },
    "other.pdf": { fingerprint: "fp2", highlights: [hl("h", 1)] },
  });
  const exists = (rel: string) => rel === "Copy/book.pdf" || rel === "other.pdf";

  it("finds the entry of a PDF moved outside the app: same fingerprint, its file gone", () => {
    // Of two gone ones, the one read last; the copy whose file is still there keeps its own.
    expect(findDocByFingerprint(f, "fp1", exists)).toBe("Older/book.pdf");
    expect(findDocByFingerprint(f, "fp1", (rel) => rel !== "Old/book.pdf")).toBe("Old/book.pdf");
  });

  it("skips a trashed PDF's entry, and another page count: a chapter split off the book keeps its /ID", () => {
    const g = marks({
      "Book.pdf": { fingerprint: "fp", pages: 300, last: spot(250, T3) },
      "Old/ch3.pdf": { fingerprint: "fp", pages: 31, last: spot(2, T1) },
      "Trashed.pdf": { fingerprint: "fp", pages: 31, trashed: T2, last: spot(9, T2) },
      "Unknown.pdf": { fingerprint: "fp", bookmarks: [bm("b", 1)] },
    });
    expect(findDocByFingerprint(g, "fp", () => false, 31)).toBe("Old/ch3.pdf");
    expect(findDocByFingerprint(g, "fp", () => false, 300)).toBe("Book.pdf");
    // No count to compare (the caller's or the entry's): as by the fingerprint alone.
    expect(findDocByFingerprint(g, "fp", () => false)).toBe("Book.pdf");
    expect(findDocByFingerprint(g, "fp", (rel) => rel !== "Unknown.pdf", 12)).toBe("Unknown.pdf");
    expect(findDocByFingerprint(g, "fp", (rel) => rel !== "Trashed.pdf", 31)).toBeNull();
  });

  it("null when there's none", () => {
    expect(findDocByFingerprint(f, "fp2", exists)).toBeNull();
    expect(findDocByFingerprint(f, "fp3", () => false)).toBeNull();
    expect(findDocByFingerprint(f, "", () => false)).toBeNull();
  });
});

describe("vaultRel", () => {
  it("macOS: the path inside the vault", () => {
    expect(vaultRel("/Users/me/Vault", "/Users/me/Vault/Books/a.pdf")).toBe("Books/a.pdf");
    expect(vaultRel("/Users/me/Vault/", "/Users/me/Vault/a.pdf")).toBe("a.pdf");
    expect(vaultRel("/Users/me/Vault", "/Users/me/Vault/Books/")).toBe("Books");
  });

  it("Windows: the tree's \"C:\\Vault/x\" form and the watcher's all-\"\\\" one, \"/\" in the key", () => {
    const root = "C:\\Users\\me\\Vault";
    expect(vaultRel(root, "C:\\Users\\me\\Vault/Books/a.pdf")).toBe("Books/a.pdf");
    expect(vaultRel(root, "C:\\Users\\me\\Vault\\Books\\a.pdf")).toBe("Books/a.pdf");
    expect(vaultRel(root, "C:/Users/me/Vault/a.pdf")).toBe("a.pdf");
  });

  it("null outside the vault, for the root itself, or a path climbing out", () => {
    expect(vaultRel("/Users/me/Vault", "/Users/me/Vault2/a.pdf")).toBeNull();
    expect(vaultRel("/Users/me/Vault", "/Users/me/a.pdf")).toBeNull();
    expect(vaultRel("/Users/me/Vault", "/Users/me/Vault")).toBeNull();
    expect(vaultRel("/Users/me/Vault", "/Users/me/Vault/../a.pdf")).toBeNull();
    expect(vaultRel("C:\\Vault", "D:\\Vault\\a.pdf")).toBeNull();
    expect(vaultRel("", "/a.pdf")).toBeNull();
  });
});

describe("newMarkId", () => {
  it("is short, plain and random", () => {
    const seen = new Set(Array.from({ length: 500 }, newMarkId));
    expect(seen.size).toBe(500);
    for (const id of seen) expect(id).toMatch(/^[0-9a-v]{10}$/);
  });
});

describe("pdfMarksStore", () => {
  const ROOT = "/Users/me/Vault";
  const FILE = `${ROOT}/${PDF_MARKS_FILE}`;
  let store: typeof import("../../alt-text-editor/src/pdf/pdfMarksStore");
  /** Lets the store's chained reads and writes run to the end. */
  const settle = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  const written = (path = FILE) => parsed(fake.files.get(path) ?? "");

  beforeEach(async () => {
    vi.useFakeTimers();
    fake.files.clear();
    fake.unreadable.clear();
    fake.writes.length = 0;
    fake.reads = 0;
    fake.failWrites = 0;
    fake.hang.clear();
    vi.resetModules(); // module-level state: a fresh store per test
    store = await import("../../alt-text-editor/src/pdf/pdfMarksStore");
  });
  afterEach(() => { vi.useRealTimers(); });

  it("reads the vault's file; a vault without one has no marks", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({ "Books/a.pdf": { highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    expect(ids(store.getPdfDocMarks("Books/a.pdf")?.highlights)).toEqual(["h1"]);
    await store.setPdfMarksVault("/Users/me/Other");
    expect(store.getPdfDocMarks("Books/a.pdf")).toBeUndefined();
    expect(store.getPdfMarksFile()).toEqual(emptyMarks());
  });

  it("an op shows at once; the flush writes it over the file as it is on disk then", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    const seen = vi.fn();
    store.subscribePdfMarks(seen);
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 2) });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1", "h2"]);
    expect(fake.writes).toHaveLength(0);
    // Another computer's write lands before ours.
    fake.files.set(FILE, serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1), hl("h3", 3)] }, "c.pdf": { last: spot(4, T1) } })));
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(1);
    expect(ids(written().docs["a.pdf"].highlights)).toEqual(["h1", "h2", "h3"]);
    expect(written().docs["c.pdf"].last).toEqual(spot(4, T1));
    // And the view took theirs in with it.
    expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1", "h2", "h3"]);
    expect(store.getPdfDocMarks("c.pdf")?.last).toEqual(spot(4, T1));
  });

  it("our deletion isn't brought back by the file's older text", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1), hl("h2", 2)] } })));
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "removeHighlight", doc: "a.pdf", id: "h1" });
    fake.files.set(FILE, serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1), hl("h2", 2)], bookmarks: [bm("b1", 5)] } })));
    await store.flushPdfMarks();
    expect(ids(written().docs["a.pdf"].highlights)).toEqual(["h2"]);
    expect(ids(written().docs["a.pdf"].bookmarks)).toEqual(["b1"]);
  });

  it("no write when the ops change nothing in the file's text, no read when nothing is pending", async () => {
    const text = serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1)], last: spot(2, T2) } }));
    fake.files.set(FILE, text);
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 2) });
    store.pdfMarksDo({ kind: "removeHighlight", doc: "a.pdf", id: "h2" });
    store.pdfMarksDo({ kind: "setFingerprint", doc: "new.pdf", fingerprint: "fp" }); // a fingerprint alone isn't kept
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(0);
    expect(fake.files.get(FILE)).toBe(text);
    // Ops that change nothing in the view aren't even queued: an older spot, a fingerprint
    // already there, a deleted file with no marks.
    const reads = fake.reads;
    store.pdfMarksDo({ kind: "setLast", doc: "a.pdf", last: spot(9, T1) });
    store.pdfMarksDo({ kind: "setFingerprint", doc: "new.pdf", fingerprint: "fp" });
    store.pdfMarksDeleted(["Notes/today.md"]);
    await store.flushPdfMarks();
    await vi.advanceTimersByTimeAsync(20_000);
    await settle();
    expect(fake.reads).toBe(reads);
    expect(fake.writes).toHaveLength(0);
  });

  it("the watcher's echo of our own write is ignored; the other computer's write comes in under our pending ops", async () => {
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h1", 1) });
    store.pdfMarksDo({ kind: "setLast", doc: "b.pdf", last: spot(3, T1) });
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(1);
    const a = store.getPdfDocMarks("a.pdf");
    const b = store.getPdfDocMarks("b.pdf");
    const seen = vi.fn();
    store.subscribePdfMarks(seen);
    await store.pdfMarksDiskChanged();
    expect(seen).not.toHaveBeenCalled();
    expect(store.getPdfDocMarks("a.pdf")).toBe(a);
    // Theirs: a highlight on a.pdf. Ours, not written yet: a bookmark.
    store.pdfMarksDo({ kind: "addBookmark", doc: "a.pdf", b: bm("b1", 2) });
    fake.files.set(FILE, serializePdfMarks(applyPdfMarksOps(written(), [{ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 2) }])));
    seen.mockClear();
    await store.pdfMarksDiskChanged();
    expect(seen).toHaveBeenCalled();
    expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1", "h2"]);
    expect(ids(store.getPdfDocMarks("a.pdf")?.bookmarks)).toEqual(["b1"]);
    // A doc that didn't change keeps its object: a reader showing it doesn't re-render.
    expect(store.getPdfDocMarks("b.pdf")).toBe(b);
    // Half a file (a cloud client mid-write) or none at all is not taken in.
    fake.files.set(FILE, '{"version": 1, "docs": {"a.p');
    await store.pdfMarksDiskChanged();
    fake.files.delete(FILE);
    await store.pdfMarksDiskChanged();
    expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1", "h2"]);
  });

  it("highlights and bookmarks are written within a second, the reading spot after 15 s", async () => {
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "setLast", doc: "a.pdf", last: spot(2, T1) });
    await vi.advanceTimersByTimeAsync(800);
    await settle();
    expect(fake.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(14_000);
    await settle();
    expect(fake.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(200);
    await settle();
    expect(fake.writes).toHaveLength(1);

    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h1", 1) });
    await vi.advanceTimersByTimeAsync(799);
    await settle();
    expect(fake.writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(fake.writes).toHaveLength(2);

    // A spot waiting, then a bookmark: both go with the bookmark's write, and nothing after.
    store.pdfMarksDo({ kind: "setLast", doc: "a.pdf", last: spot(6, T2) });
    await vi.advanceTimersByTimeAsync(5_000);
    store.pdfMarksDo({ kind: "addBookmark", doc: "a.pdf", b: bm("b1", 6) });
    await vi.advanceTimersByTimeAsync(800);
    await settle();
    expect(fake.writes).toHaveLength(3);
    expect(written().docs["a.pdf"].last).toEqual(spot(6, T2));
    expect(ids(written().docs["a.pdf"].bookmarks)).toEqual(["b1"]);
    await vi.advanceTimersByTimeAsync(30_000);
    await settle();
    expect(fake.writes).toHaveLength(3);
  });

  it("a broken file isn't written over at once: the other computer's whole one is merged with", async () => {
    fake.files.set(FILE, '{"version": 1, "docs": {"x.p');
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h1", 1) });
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(0);
    expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1"]);
    fake.files.set(FILE, serializePdfMarks(marks({ "x.pdf": { last: spot(1, T1) } })));
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(fake.writes).toHaveLength(1);
    expect(Object.keys(written().docs).sort()).toEqual(["a.pdf", "x.pdf"]);
  });

  it("a file broken for good after a good read: its text kept aside, ours written over the last good copy", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({ "book1.pdf": { last: spot(3, T1) }, "book2.pdf": { highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    // Conflict markers from a git pull: not taken in, not written over at once.
    const broken = '<<<<<<< HEAD\n{"version": 1, "docs": {}}\n=======\n';
    fake.files.set(FILE, broken);
    await store.pdfMarksDiskChanged();
    expect(store.getPdfDocMarks("book1.pdf")?.last).toEqual(spot(3, T1));
    store.pdfMarksDo({ kind: "addHighlight", doc: "book3.pdf", h: hl("h3", 1) });
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(0);
    // The same text 15 s later is broken for good.
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(fake.writes).toHaveLength(2);
    expect(fake.writes[0].path).toMatch(/\/_pdf-marks\.broken-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.json$/);
    expect(fake.writes[0].contents).toBe(broken);
    expect(fake.writes[1].path).toBe(FILE);
    expect(Object.keys(written().docs)).toEqual(["book1.pdf", "book2.pdf", "book3.pdf"]);
    expect(Object.keys(store.getPdfMarksFile().docs).sort()).toEqual(["book1.pdf", "book2.pdf", "book3.pdf"]);
  });

  it.each([["broken", "{oops"], ["empty", ""], ["not a marks file", '{"version": 1}']])(
    "a file %s at vault open is never written over: no good copy here to build on", async (_, text) => {
      fake.files.set(FILE, text);
      await store.setPdfMarksVault(ROOT);
      store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h1", 1) });
      await store.flushPdfMarks();
      await store.flushPdfMarks();
      await vi.advanceTimersByTimeAsync(60_000);
      await settle();
      expect(fake.writes).toHaveLength(0);
      expect(fake.files.get(FILE)).toBe(text);
      expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1"]);
      // Mended (the other computer's whole file came in): ours go over it, theirs stay.
      fake.files.set(FILE, serializePdfMarks(marks({ "x.pdf": { last: spot(1, T1) } })));
      await vi.advanceTimersByTimeAsync(15_000);
      await settle();
      expect(fake.writes.map((w) => w.path)).toEqual([FILE]);
      expect(Object.keys(written().docs)).toEqual(["a.pdf", "x.pdf"]);
    });

  it.each(["an iCloud stub", "a placeholder offline"])("a file that can't be read now (%s) isn't taken for none, nor written over", async (kind) => {
    const theirs = serializePdfMarks(marks({ "book1.pdf": { last: spot(3, T1) }, "book2.pdf": { highlights: [hl("h1", 1)] } }));
    const stub = `${ROOT}/.${PDF_MARKS_FILE}.icloud`;
    if (kind === "an iCloud stub") fake.files.set(stub, "");
    else { fake.files.set(FILE, theirs); fake.unreadable.add(FILE); }
    await store.setPdfMarksVault(ROOT);
    expect(store.getPdfMarksFile()).toEqual(emptyMarks());
    store.pdfMarksDo({ kind: "addHighlight", doc: "book3.pdf", h: hl("h3", 1) });
    await store.flushPdfMarks();
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(fake.writes).toHaveLength(0);
    // Downloaded: the watcher brings it in, then ours go over it.
    fake.files.delete(stub);
    fake.unreadable.clear();
    fake.files.set(FILE, theirs);
    await store.pdfMarksDiskChanged();
    expect(store.getPdfDocMarks("book1.pdf")?.last).toEqual(spot(3, T1));
    expect(ids(store.getPdfDocMarks("book3.pdf")?.highlights)).toEqual(["h3"]);
    await store.flushPdfMarks();
    expect(Object.keys(written().docs)).toEqual(["book1.pdf", "book2.pdf", "book3.pdf"]);
  });

  it.each(["gone", "emptied"])("a file %s after a good read: waited for once, then made again from the last good copy", async (how) => {
    fake.files.set(FILE, serializePdfMarks(marks({ "book1.pdf": { last: spot(3, T1) }, "book2.pdf": { highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    if (how === "gone") fake.files.delete(FILE); else fake.files.set(FILE, "");
    await store.pdfMarksDiskChanged();
    expect(store.getPdfDocMarks("book1.pdf")?.last).toEqual(spot(3, T1));
    store.pdfMarksDo({ kind: "addHighlight", doc: "book3.pdf", h: hl("h3", 1) });
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    // Nothing to keep aside: only the file itself is written.
    expect(fake.writes.map((w) => w.path)).toEqual([FILE]);
    expect(Object.keys(written().docs)).toEqual(["book1.pdf", "book2.pdf", "book3.pdf"]);
  });

  it("a fingerprint written on its own goes again with the PDF's first mark", async () => {
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp", pages: 3 });
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(fake.writes).toHaveLength(0); // a fingerprint alone isn't kept
    store.pdfMarksDo({ kind: "setLast", doc: "a.pdf", last: spot(2, T1) });
    await store.flushPdfMarks();
    expect(written().docs["a.pdf"]).toMatchObject({ fingerprint: "fp", pages: 3, last: spot(2, T1) });
    // So the PDF moved outside the app finds them.
    expect(findDocByFingerprint(written(), "fp", () => false, 3)).toBe("a.pdf");
  });

  it.each(["written alone", "pending"])("a fingerprint %s outlives the file read again (another write, the other computer's)", async (how) => {
    fake.files.set(FILE, serializePdfMarks(marks({ "b.pdf": { highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp", pages: 3 });
    if (how === "written alone") {
      await vi.advanceTimersByTimeAsync(15_000);
      await settle();
      expect(fake.writes).toHaveLength(0);
    }
    // Another PDF renamed in the sidebar: a write of its own; then a second one.
    store.pdfMarksMoved(`${ROOT}/b.pdf`, `${ROOT}/c.pdf`);
    await store.flushPdfMarks();
    store.pdfMarksMoved(`${ROOT}/c.pdf`, `${ROOT}/d.pdf`);
    await store.flushPdfMarks();
    // The other computer's write comes in.
    fake.files.set(FILE, serializePdfMarks(marks({ "d.pdf": { highlights: [hl("h1", 1)] }, "z.pdf": { last: spot(4, T1) } })));
    await store.pdfMarksDiskChanged();
    expect(store.getPdfMarksFile().docs["a.pdf"]).toMatchObject({ fingerprint: "fp", pages: 3 });
    store.pdfMarksDo({ kind: "setLast", doc: "a.pdf", last: spot(2, T2) });
    await store.flushPdfMarks();
    expect(written().docs["a.pdf"]).toMatchObject({ fingerprint: "fp", pages: 3, last: spot(2, T2) });
    expect(findDocByFingerprint(written(), "fp", () => false, 3)).toBe("a.pdf");
  });

  it("a fingerprint held here follows its PDF renamed in the app", async () => {
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "setFingerprint", doc: "a.pdf", fingerprint: "fp" });
    await store.flushPdfMarks();
    store.pdfMarksMoved(`${ROOT}/a.pdf`, `${ROOT}/b.pdf`);
    await store.flushPdfMarks();
    store.pdfMarksDo({ kind: "addBookmark", doc: "b.pdf", b: bm("b1", 1) });
    await store.flushPdfMarks();
    expect(written().docs["b.pdf"]).toMatchObject({ fingerprint: "fp" });
    expect(store.getPdfMarksFile().docs["a.pdf"]).toBeUndefined();
  });

  it("a PDF moved to the Trash keeps its marks for a Put Back, hidden till it opens there again", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({
      "Books/a.pdf": { fingerprint: "fp-a", pages: 10, highlights: [hl("h1", 1)] },
      "b.pdf": { last: spot(2, T1) },
    })));
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDeleted([`${ROOT}/Books`]);
    expect(store.getPdfDocMarks("Books/a.pdf")).toBeUndefined();
    await store.flushPdfMarks();
    expect(written().docs["Books/a.pdf"]).toMatchObject({ fingerprint: "fp-a", trashed: expect.any(String) });
    expect(ids(written().docs["Books/a.pdf"].highlights)).toEqual(["h1"]);
    // A reader opening the same PDF there (put back) takes them back.
    store.pdfMarksDo({ kind: "setFingerprint", doc: "Books/a.pdf", fingerprint: "fp-a", pages: 10 });
    expect(ids(store.getPdfDocMarks("Books/a.pdf")?.highlights)).toEqual(["h1"]);
    await store.flushPdfMarks();
    expect(written().docs["Books/a.pdf"].trashed).toBeUndefined();
  });

  it("trashed entries older than 30 days go when the file is read", async () => {
    vi.setSystemTime(new Date("2026-11-03T10:00:00.000Z"));
    fake.files.set(FILE, serializePdfMarks(marks({
      "old.pdf": { trashed: "2026-09-24T10:00:00.000Z", last: spot(1, T1) },
      "recent.pdf": { trashed: "2026-10-29T10:00:00.000Z", last: spot(1, T1) },
      "live.pdf": { last: spot(1, T1) },
    })));
    await store.setPdfMarksVault(ROOT);
    expect(Object.keys(store.getPdfMarksFile().docs).sort()).toEqual(["live.pdf", "recent.pdf"]);
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(Object.keys(written().docs)).toEqual(["live.pdf", "recent.pdf"]);
  });

  it("a PDF duplicated in the app gets the original's marks as its own", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({ "Books/a.pdf": { fingerprint: "fp", pages: 5, highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksCopied(`${ROOT}/Books/a.pdf`, `${ROOT}/Books/a copy.pdf`);
    expect(ids(store.getPdfDocMarks("Books/a copy.pdf")?.highlights)).toEqual(["h1"]);
    await store.flushPdfMarks();
    expect(written().docs["Books/a copy.pdf"]).toEqual(written().docs["Books/a.pdf"]);
    // The original then renamed outside the app: its marks are found by it, not by the copy.
    expect(findDocByFingerprint(written(), "fp", (rel) => rel !== "Books/a.pdf", 5)).toBe("Books/a.pdf");
  });

  it("knows a sync conflict copy of its file", async () => {
    const win = "C:\\Users\\me\\Vault";
    await store.setPdfMarksVault(win);
    expect(store.isPdfMarksConflictPath(`${win}/_pdf-marks (Mac's conflicted copy 2026-11-02).json`)).toBe(true);
    expect(store.isPdfMarksConflictPath(`${win}\\_pdf-marks.sync-conflict-20261102-101500-ABCDEFG.json`)).toBe(true);
    expect(store.isPdfMarksConflictPath("_pdf-marks (Mac's conflicted copy 2026-11-02).json")).toBe(true);
    expect(store.isPdfMarksConflictPath(`${win}/${PDF_MARKS_FILE}`)).toBe(false);
    expect(store.isPdfMarksConflictPath(`${win}/Books/_pdf-marks (Mac's conflicted copy 2026-11-02).json`)).toBe(false);
    expect(store.isPdfMarksConflictPath(`${win}/notes (Mac's conflicted copy 2026-11-02).json`)).toBe(false);
    expect(store.isPdfMarksConflictPath(`${win}/_pdf-marks.broken-2026-11-03T10-00-00.json`)).toBe(false);
    expect(store.isPdfMarksConflictPath(`D:\\Other\\_pdf-marks (Mac's conflicted copy 2026-11-02).json`)).toBe(false);
  });

  it("merges a conflict copy's marks into the file; not while the copy or the file can't be read", async () => {
    fake.files.set(FILE, serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h1", 1)] } })));
    await store.setPdfMarksVault(ROOT);
    const copy = `${ROOT}/_pdf-marks (Mac's conflicted copy 2026-11-02).json`;
    fake.files.set(copy, serializePdfMarks(marks({ "a.pdf": { highlights: [hl("h2", 2)] }, "b.pdf": { fingerprint: "fp-b", last: spot(4, T2) } })));
    expect(await store.pdfMarksMergeFile(copy)).toBe(true);
    expect(ids(written().docs["a.pdf"].highlights)).toEqual(["h1", "h2"]);
    expect(written().docs["b.pdf"]).toMatchObject({ fingerprint: "fp-b", last: spot(4, T2) });
    expect(ids(store.getPdfDocMarks("a.pdf")?.highlights)).toEqual(["h1", "h2"]);
    // The same copy again (the caller couldn't trash it): nothing more is written.
    const writes = fake.writes.length;
    expect(await store.pdfMarksMergeFile(copy)).toBe(true);
    expect(fake.writes).toHaveLength(writes);
    // A copy still syncing, one not there, a path that isn't a copy.
    fake.files.set(copy, '{"version": 1, "docs": {"a.p');
    expect(await store.pdfMarksMergeFile(copy)).toBe(false);
    expect(await store.pdfMarksMergeFile(`${ROOT}/_pdf-marks (Mac's conflicted copy 2026-11-03).json`)).toBe(false);
    expect(await store.pdfMarksMergeFile(FILE)).toBe(false);
    // Our own file unreadable: the copy waits.
    fake.files.set(copy, serializePdfMarks(marks({ "c.pdf": { last: spot(1, T1) } })));
    const other = "/Users/me/Other";
    fake.files.set(`${other}/${PDF_MARKS_FILE}`, "{oops");
    await store.setPdfMarksVault(other);
    const otherCopy = `${other}/_pdf-marks (Mac's conflicted copy 2026-11-02).json`;
    fake.files.set(otherCopy, fake.files.get(copy)!);
    expect(await store.pdfMarksMergeFile(otherCopy)).toBe(false);
    expect(fake.files.get(`${other}/${PDF_MARKS_FILE}`)).toBe("{oops");
  });

  it("a write that fails stays pending and is tried again", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await store.setPdfMarksVault(ROOT);
    fake.failWrites = 1;
    store.pdfMarksDo({ kind: "addBookmark", doc: "a.pdf", b: bm("b1", 1) });
    await store.flushPdfMarks();
    expect(fake.writes).toHaveLength(0);
    expect(quiet).toHaveBeenCalled();
    expect(ids(store.getPdfDocMarks("a.pdf")?.bookmarks)).toEqual(["b1"]);
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(fake.writes).toHaveLength(1);
    expect(ids(written().docs["a.pdf"].bookmarks)).toEqual(["b1"]);
    quiet.mockRestore();
  });

  it("moves and deletions in the app carry the marks; tree, watcher and relative paths alike (Windows)", async () => {
    const win = "C:\\Users\\me\\Vault";
    const winFile = `${win}/${PDF_MARKS_FILE}`;
    fake.files.set(winFile, serializePdfMarks(marks({
      "Books/a.pdf": { last: spot(1, T1) },
      "Books/b.pdf": { last: spot(2, T1) },
      "Books2/c.pdf": { last: spot(3, T1) },
      "x.pdf": { last: spot(4, T1) },
    })));
    await store.setPdfMarksVault(win);
    store.pdfMarksMoved(`${win}/Books`, `${win}/Library/Books`);
    store.pdfMarksMoved("x.pdf", "y.pdf");
    store.pdfMarksDeleted(["C:\\Users\\me\\Vault\\Library\\Books\\b.pdf", `${win}/Books2`]);
    // A path outside the vault isn't a key in it.
    store.pdfMarksMoved("D:\\Elsewhere\\y.pdf", `${win}/z.pdf`);
    store.pdfMarksDeleted(["D:\\Elsewhere\\y.pdf", "/elsewhere/y.pdf"]);
    expect(store.getPdfDocMarks("Library/Books/a.pdf")?.last).toEqual(spot(1, T1));
    await store.flushPdfMarks();
    expect(fake.writes.map((w) => w.path)).toEqual([winFile]);
    // Deleted ones go to the Trash: their marks stay, trashed, for a Put Back.
    const docs = written(winFile).docs;
    expect(Object.keys(docs).filter((k) => !docs[k].trashed)).toEqual(["Library/Books/a.pdf", "y.pdf"]);
    expect(Object.keys(docs).filter((k) => docs[k].trashed)).toEqual(["Books2/c.pdf", "Library/Books/b.pdf"]);
    expect(store.getPdfDocMarks("Library/Books/b.pdf")).toBeUndefined();
  });

  it("tells the reader its PDF was just moved in the app (itself or its folder), not another file opened", async () => {
    const win = "C:\\Users\\me\\Vault";
    await store.setPdfMarksVault(win);
    // One action moving several items: the folder holding the PDF among them.
    store.pdfMarksMoved(`${win}/notes.md`, `${win}/Archive/notes.md`);
    store.pdfMarksMoved(`${win}/Books`, `${win}/Library/Books`);
    expect(store.pdfMovedInApp(`${win}/Books/a.pdf`, `${win}/Library/Books/a.pdf`)).toBe(true);
    expect(store.pdfMovedInApp(`${win}/Books/a.pdf`, `${win}/Library/Books/b.pdf`)).toBe(false);
    expect(store.pdfMovedInApp(`${win}/Booksy/a.pdf`, `${win}/Library/Booksy/a.pdf`)).toBe(false);
    expect(store.pdfMovedInApp(`${win}/x.pdf`, `${win}/y.pdf`)).toBe(false);
    // A rename, then the file renamed back.
    store.pdfMarksMoved(`${win}/x.pdf`, `${win}/y.pdf`);
    store.pdfMarksMoved(`${win}/y.pdf`, `${win}/x.pdf`);
    expect(store.pdfMovedInApp(`${win}/y.pdf`, `${win}/x.pdf`)).toBe(true);
    // Only just now: a file opened later at the new path is another file opened.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(store.pdfMovedInApp(`${win}/Books/a.pdf`, `${win}/Library/Books/a.pdf`)).toBe(false);
  });

  it("knows its file in the watcher's paths", async () => {
    const win = "C:\\Users\\me\\Vault";
    await store.setPdfMarksVault(win);
    expect(store.isPdfMarksPath(PDF_MARKS_FILE)).toBe(true);
    expect(store.isPdfMarksPath(`${win}/${PDF_MARKS_FILE}`)).toBe(true);
    expect(store.isPdfMarksPath(`${win}\\${PDF_MARKS_FILE}`)).toBe(true);
    expect(store.isPdfMarksPath(`Books/${PDF_MARKS_FILE}`)).toBe(false);
    expect(store.isPdfMarksPath(`${win}\\Books\\${PDF_MARKS_FILE}`)).toBe(false);
    expect(store.isPdfMarksPath(`${win}\\.${PDF_MARKS_FILE}.tmp-1-2`)).toBe(false);
    expect(store.isPdfMarksPath(`C:\\Users\\me\\Vault2\\${PDF_MARKS_FILE}`)).toBe(false);
  });

  it("switching vaults: what the old one had pending goes into its own file", async () => {
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h1", 1) });
    await store.setPdfMarksVault("/Users/me/Other");
    await store.flushPdfMarks();
    expect(fake.writes.map((w) => w.path)).toEqual([FILE]);
    expect(ids(written().docs["a.pdf"].highlights)).toEqual(["h1"]);
    expect(store.getPdfDocMarks("a.pdf")).toBeUndefined();
    // No vault: ops go nowhere.
    await store.setPdfMarksVault(null);
    const reads = fake.reads;
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h2", 1) });
    await store.flushPdfMarks();
    expect(store.getPdfDocMarks("a.pdf")).toBeUndefined();
    expect(fake.reads).toBe(reads);
    expect(fake.writes).toHaveLength(1);
  });

  it("a read of the last vault's file that hangs doesn't hold the next vault's writes", async () => {
    await store.setPdfMarksVault(ROOT);
    store.pdfMarksDo({ kind: "addHighlight", doc: "a.pdf", h: hl("h1", 1) });
    fake.hang.add(FILE);
    void store.flushPdfMarks(); // reads the file, and waits for ever
    await settle();
    const other = "/Users/me/Other";
    await store.setPdfMarksVault(other);
    store.pdfMarksDo({ kind: "addHighlight", doc: "b.pdf", h: hl("h2", 1) });
    await vi.advanceTimersByTimeAsync(3000);
    expect(ids(written(`${other}/${PDF_MARKS_FILE}`).docs["b.pdf"].highlights)).toEqual(["h2"]);
  });
});
