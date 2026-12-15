import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";
import { Text } from "@codemirror/state";
import {
  mergeCaretEntry, renameCaretEntry, caretOffset, initCaretStore, caretFor, rememberCaret, touchNote,
  recentlyVisited, retargetCaret, forgetCarets,
} from "../../alt-text-editor/src/caretPersist";

// settings.json in memory, holding one note's spot from an earlier session.
const mem = vi.hoisted(() => ({ data: { caretPositions: { "/v/A/n.md": { line: 3, ch: 1, at: 1 } } } as Record<string, unknown> }));
vi.mock("../../alt-text-editor/src/settingsStore", () => ({
  STORE_FILE: "settings.json",
  load: async () => ({
    get: async (k: string) => mem.data[k],
    set: async (k: string, v: unknown) => { mem.data[k] = v; },
    delete: async (k: string) => delete mem.data[k],
    save: async () => {},
  }),
}));

const doc = (s: string) => Text.of(s.split("\n"));

// Runs first: the store hasn't loaded yet in this file.
describe("the caret store", () => {
  // Every visit a millisecond later than the one before.
  let clock = 1000;
  beforeAll(() => { vi.spyOn(Date, "now").mockImplementation(() => ++clock); });
  afterAll(() => { vi.restoreAllMocks(); });

  it("a folder moved before the store loaded takes its notes' spots along", async () => {
    retargetCaret("/v/A", "/v/B");
    await initCaretStore();
    expect(caretFor("/v/B/n.md")).toEqual({ line: 3, ch: 1, at: 1 });
    expect(caretFor("/v/A/n.md")).toBeNull();
  });

  it("a note opened and only read comes first in Recent, and still opens at its end", () => {
    touchNote("/v/Read.md");
    expect(recentlyVisited()[0]).toBe("/v/Read.md");
    expect(caretFor("/v/Read.md")).toBeNull();
  });

  it("opening a note again keeps its spot", () => {
    rememberCaret("/v/x.md", 4, 2);
    touchNote("/v/x.md");
    expect(caretFor("/v/x.md")).toMatchObject({ line: 4, ch: 2 });
    expect(recentlyVisited()[0]).toBe("/v/x.md");
  });

  it("a deleted note's spot goes, and the Undo brings it back", () => {
    rememberCaret("/v/Plan.md", 5, 0);
    const back = forgetCarets(["/v/Plan.md"]);
    expect(caretFor("/v/Plan.md")).toBeNull();
    expect(recentlyVisited()).not.toContain("/v/Plan.md");
    back();
    expect(caretFor("/v/Plan.md")).toMatchObject({ line: 5, ch: 0 });
  });
});

describe("mergeCaretEntry", () => {
  it("records a note's spot without touching the map it was given", () => {
    const map = { "/a.md": { line: 1, ch: 0, at: 1 } };
    expect(mergeCaretEntry(map, "/b.md", { line: 4, ch: 2, at: 2 })).toEqual({
      "/a.md": { line: 1, ch: 0, at: 1 },
      "/b.md": { line: 4, ch: 2, at: 2 },
    });
    expect(Object.keys(map)).toEqual(["/a.md"]);
  });

  it("keeps the most recently visited notes once over the cap", () => {
    let map = {};
    for (let i = 1; i <= 4; i++) map = mergeCaretEntry(map, `/n${i}.md`, { line: i, ch: 0, at: i }, 3);
    expect(Object.keys(map).sort()).toEqual(["/n2.md", "/n3.md", "/n4.md"]);
    // Revisiting an old note refreshes it, so the next eviction takes another one.
    map = mergeCaretEntry(map, "/n2.md", { line: 9, ch: 0, at: 5 }, 3);
    map = mergeCaretEntry(map, "/n5.md", { line: 1, ch: 0, at: 6 }, 3);
    expect(Object.keys(map).sort()).toEqual(["/n2.md", "/n4.md", "/n5.md"]);
  });

  // Every note opened is recorded now, for Recent: browsing read-only through a few
  // hundred of them pushed out the caret spots of the notes worked in.
  it("drops notes only opened before spots, but not the newest, which Recent lists", () => {
    const spot = (line: number, at: number) => ({ line, ch: 0, at });
    let map: Record<string, ReturnType<typeof spot>> = { "/w1.md": spot(4, 1), "/w2.md": spot(7, 2), "/w3.md": spot(1, 3) };
    for (let i = 4; i <= 9; i++) map = mergeCaretEntry(map, `/read${i}.md`, spot(0, i), 5, 2);
    expect(Object.keys(map).sort()).toEqual(["/read8.md", "/read9.md", "/w1.md", "/w2.md", "/w3.md"]);
    // Spots then go oldest first, a newer only-opened note before them.
    map = mergeCaretEntry(map, "/w10.md", spot(2, 10), 5, 2);
    expect(Object.keys(map).sort()).toEqual(["/read9.md", "/w1.md", "/w10.md", "/w2.md", "/w3.md"]);
    map = mergeCaretEntry(map, "/w11.md", spot(2, 11), 5, 2);
    map = mergeCaretEntry(map, "/w12.md", spot(2, 12), 5, 2);
    expect(Object.keys(map).sort()).toEqual(["/w10.md", "/w11.md", "/w12.md", "/w2.md", "/w3.md"]);
  });
});

describe("renameCaretEntry", () => {
  it("moves the spot to the new path", () => {
    expect(renameCaretEntry({ "/a.md": { line: 3, ch: 1, at: 1 } }, "/a.md", "/b/a.md")).toEqual({ "/b/a.md": { line: 3, ch: 1, at: 1 } });
  });

  it("moves the spots of the notes in a renamed folder, and only those", () => {
    const spot = { line: 2, ch: 0, at: 1 };
    expect(renameCaretEntry({ "/v/A/x.md": spot, "/v/A/s/y.md": spot, "/v/AB/z.md": spot, "/v/A.md": spot }, "/v/A", "/v/C")).toEqual({
      "/v/C/x.md": spot, "/v/C/s/y.md": spot, "/v/AB/z.md": spot, "/v/A.md": spot,
    });
  });

  it("returns the same map when the note had no spot", () => {
    const map = { "/a.md": { line: 3, ch: 1, at: 1 } };
    expect(renameCaretEntry(map, "/x.md", "/y.md")).toBe(map);
  });
});

describe("caretOffset", () => {
  const note = doc("# Title\n\nsecond paragraph\nlast");

  it("finds the line and column", () => {
    expect(caretOffset(note, { line: 3, ch: 6 })).toBe("# Title\n\n".length + 6);
  });

  it("clamps to the note as it is now — shorter lines, fewer lines", () => {
    expect(caretOffset(note, { line: 1, ch: 99 })).toBe("# Title".length);
    expect(caretOffset(note, { line: 40, ch: 2 })).toBe(note.line(4).from + 2);
    expect(caretOffset(note, { line: 0, ch: -3 })).toBe(0);
  });
});
describe("caretOffset — never inside the frontmatter", () => {
  it("a spot the YAML has grown over lands at the start of the body", () => {
    const content = "---\nstatus: todo\ntags: [a]\n---\n# Note\nbody\n";
    const doc = Text.of(content.split("\n"));
    const bodyStart = content.indexOf("# Note");
    expect(caretOffset(doc, { line: 2, ch: 3 }, bodyStart)).toBe(bodyStart);
    expect(caretOffset(doc, { line: 6, ch: 2 }, bodyStart)).toBe(content.indexOf("body") + 2);
  });
});
