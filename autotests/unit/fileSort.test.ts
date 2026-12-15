import { describe, it, expect } from "vitest";
import { compareFileEntries, countFilesByFolder, foldersAfterSearch, noteCreatedTime, SortableEntry, CountableEntry } from "../../alt-text-editor/src/fileSort";

const dir = (name: string, created?: number): SortableEntry => ({ name, isDirectory: true, created });
const file = (name: string, created?: number): SortableEntry => ({ name, isDirectory: false, created });

describe("compareFileEntries", () => {
  it("always puts folders before files, in both modes", () => {
    expect(compareFileEntries(dir("z"), file("a"), "name")).toBeLessThan(0);
    expect(compareFileEntries(file("a"), dir("z"), "created")).toBeGreaterThan(0);
  });

  it("name mode sorts alphabetically", () => {
    expect(compareFileEntries(file("apple"), file("banana"), "name")).toBeLessThan(0);
    expect(compareFileEntries(file("banana"), file("apple"), "name")).toBeGreaterThan(0);
  });

  it("created mode sorts newest first, breaking ties by name", () => {
    expect(compareFileEntries(file("old", 100), file("new", 200), "created")).toBeGreaterThan(0);
    expect(compareFileEntries(file("new", 200), file("old", 100), "created")).toBeLessThan(0);
    expect(compareFileEntries(file("a", 100), file("b", 100), "created")).toBeLessThan(0); // tie → name
  });

  it("treats unknown creation time as oldest", () => {
    expect(compareFileEntries(file("nodate"), file("dated", 100), "created")).toBeGreaterThan(0);
  });

  it("orders a mixed list folders-first then by the chosen key", () => {
    const items = [file("b.md", 50), dir("zfolder"), file("a.md", 999), dir("afolder")];
    const byName = [...items].sort((x, y) => compareFileEntries(x, y, "name")).map((i) => i.name);
    expect(byName).toEqual(["afolder", "zfolder", "a.md", "b.md"]);
    const byCreated = [...items].sort((x, y) => compareFileEntries(x, y, "created")).map((i) => i.name);
    expect(byCreated).toEqual(["afolder", "zfolder", "a.md", "b.md"]); // a.md(999) newer than b.md(50)
  });
});

describe("noteCreatedTime", () => {
  const at = (y: number, m: number, d: number, h = 0) => new Date(y, m - 1, d, h).getTime();

  it("a note made long ago and saved today stays on the day it appeared", () => {
    // Every save replaced the file: its birth time is today's save.
    expect(noteCreatedTime(at(2026, 11, 5, 10), { c: "2025-01-15" })).toBe(at(2025, 1, 16) - 1);
    // Saved the day it was made: that time orders it within the day.
    expect(noteCreatedTime(at(2025, 1, 15, 9), { c: "2025-01-15" })).toBe(at(2025, 1, 15, 9));
  });

  it("a note there before the journal: no later than the day the journal started", () => {
    expect(noteCreatedTime(at(2026, 11, 5, 10), { s: "2026-10-17" })).toBe(at(2026, 10, 18) - 1);
    // Not saved since: its own, older birth time stands.
    expect(noteCreatedTime(at(2024, 3, 1), { s: "2026-10-17" })).toBe(at(2024, 3, 1));
  });

  it("nothing in the journal (not a note, not scanned yet): the birth time", () => {
    expect(noteCreatedTime(at(2026, 1, 1), undefined)).toBe(at(2026, 1, 1));
    expect(noteCreatedTime(undefined, undefined)).toBeUndefined();
    expect(noteCreatedTime(undefined, { c: "2026-01-02" })).toBe(at(2026, 1, 2));
  });

  it("sorts an old note edited today below one made yesterday", () => {
    const old = { name: "old.md", isDirectory: false, created: noteCreatedTime(at(2026, 11, 5, 10), { c: "2025-01-15" }) };
    const fresh = { name: "fresh.md", isDirectory: false, created: noteCreatedTime(at(2026, 11, 4, 18), { c: "2026-11-04" }) };
    expect([old, fresh].sort((a, b) => compareFileEntries(a, b, "created")).map((x) => x.name)).toEqual(["fresh.md", "old.md"]);
  });
});

describe("countFilesByFolder", () => {
  const f = (name: string, path: string): CountableEntry => ({ name, path, isDirectory: false });
  const d = (name: string, path: string, children: CountableEntry[]): CountableEntry =>
    ({ name, path, isDirectory: true, children });

  it("counts notes through nested subfolders", () => {
    const tree = [
      d("Projects", "/v/Projects", [
        d("App", "/v/Projects/App", [f("notes.md", "/v/Projects/App/notes.md"), f("README.md", "/v/Projects/App/README.md")]),
        f("plans.md", "/v/Projects/plans.md"),
      ]),
      f("root note.md", "/v/root note.md"),
    ];
    const counts = countFilesByFolder(tree);
    expect(counts.get("/v/Projects")).toBe(3);
    expect(counts.get("/v/Projects/App")).toBe(2);
  });

  it("counts everything the sidebar lists: notes, boards, habits, automations, PDFs, images", () => {
    const tree = [
      d("mix", "/v/mix", [
        f("a.md", "/v/mix/a.md"),
        f("b.base", "/v/mix/b.base"),
        f("c.habits", "/v/mix/c.habits"),
        f("d.node", "/v/mix/d.node"),
        f("CV.pdf", "/v/mix/CV.pdf"),
        f("shot.png", "/v/mix/shot.png"),
      ]),
    ];
    expect(countFilesByFolder(tree).get("/v/mix")).toBe(6);
  });

  it("a folder of books or of pictures gets its number", () => {
    const counts = countFilesByFolder([
      d("Books", "/v/Books", [f("CV.pdf", "/v/Books/CV.pdf"), f("Scan.PDF", "/v/Books/Scan.PDF")]),
      d("_files", "/v/_files", [f("a.png", "/v/_files/a.png"), f("b.JPG", "/v/_files/b.JPG"), f("c.webp", "/v/_files/c.webp")]),
    ]);
    expect(counts.get("/v/Books")).toBe(2);
    expect(counts.get("/v/_files")).toBe(3);
  });

  it("gives an empty folder 0", () => {
    const counts = countFilesByFolder([d("empty", "/v/empty", []), d("deep", "/v/deep", [d("inner", "/v/deep/inner", [])])]);
    expect(counts.get("/v/empty")).toBe(0);
    expect(counts.get("/v/deep")).toBe(0);
  });
});

describe("foldersAfterSearch", () => {
  const before = { "/v/Work": true, "/v/Work/Old": false };
  it("puts back the folders open before the search: the ones it opened close again", () => {
    expect(foldersAfterSearch(before, null, "/v")).toEqual(before);
    expect(foldersAfterSearch({}, null, "/v")).toEqual({});
  });
  it("keeps the folders down to a note opened from the results open", () => {
    expect(foldersAfterSearch(before, "/v/Projects/App/notes.md", "/v")).toEqual({ ...before, "/v/Projects": true, "/v/Projects/App": true });
    // A note in the vault root needs nothing open.
    expect(foldersAfterSearch(before, "/v/Inbox.md", "/v")).toEqual(before);
    // Not inside the vault: nothing to open.
    expect(foldersAfterSearch(before, "/elsewhere/a.md", "/v")).toEqual(before);
  });
  it("Windows: the root as the app holds it, then \"/\" paths", () => {
    expect(foldersAfterSearch({}, "C:\\Users\\me\\Vault/Work/a.md", "C:\\Users\\me\\Vault")).toEqual({ "C:\\Users\\me\\Vault/Work": true });
  });
  it("leaves the map it was given alone", () => {
    const given = { "/v/A": true };
    foldersAfterSearch(given, "/v/B/c.md", "/v");
    expect(given).toEqual({ "/v/A": true });
  });
});
