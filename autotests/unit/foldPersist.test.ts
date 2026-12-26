import { describe, it, expect, vi } from "vitest";
import {
  mergeFoldEntry, renameFoldEntry, sameFoldList, headPrint, placeFolds, dropPathEntries, forgetFolds, initFoldStore,
  rememberFolds, foldedLinesFor, foldHeadsFor, foldYamlFor, type FoldHeads,
} from "../../alt-text-editor/src/foldPersist";

// settings.json in memory.
const mem = vi.hoisted(() => ({ data: {} as Record<string, unknown> }));
vi.mock("../../alt-text-editor/src/settingsStore", () => ({
  STORE_FILE: "settings.json",
  load: async () => ({
    get: async (k: string) => mem.data[k],
    set: async (k: string, v: unknown) => { mem.data[k] = v; },
    delete: async (k: string) => delete mem.data[k],
    save: async () => {},
  }),
}));
import { setFmField, removeFmField, yamlLineCount } from "../../alt-text-editor/src/editorUtils";

describe("mergeFoldEntry", () => {
  it("stores folds sorted and de-duplicated", () => {
    expect(mergeFoldEntry({}, "/a.md", [9, 3, 9, 1])).toEqual({ "/a.md": [1, 3, 9] });
  });

  it("drops the file when nothing is folded any more", () => {
    expect(mergeFoldEntry({ "/a.md": [2], "/b.md": [5] }, "/a.md", [])).toEqual({ "/b.md": [5] });
  });

  it("ignores junk line numbers", () => {
    expect(mergeFoldEntry({}, "/a.md", [0, -1, 2.5, 4])).toEqual({ "/a.md": [4] });
  });

  it("does not mutate the map it was given", () => {
    const map = { "/a.md": [1] };
    mergeFoldEntry(map, "/a.md", [7]);
    expect(map).toEqual({ "/a.md": [1] });
  });
});

describe("renameFoldEntry", () => {
  it("moves the folds to the new path", () => {
    expect(renameFoldEntry({ "/old.md": [2, 8] }, "/old.md", "/new.md")).toEqual({
      "/new.md": [2, 8],
    });
  });

  it("returns the map untouched when the file had no folds", () => {
    const map = { "/a.md": [1] };
    expect(renameFoldEntry(map, "/old.md", "/new.md")).toBe(map);
  });

  it("moves every note inside a moved folder, and nothing beside it", () => {
    const map = { "/v/a/x.md": [2], "/v/a/sub/y.md": [4], "/v/ab.md": [6], "/v/a.md": [8] };
    expect(renameFoldEntry(map, "/v/a", "/v/b/a")).toEqual({
      "/v/b/a/x.md": [2], "/v/b/a/sub/y.md": [4], "/v/ab.md": [6], "/v/a.md": [8],
    });
  });

  it("moves the YAML sizes the same way", () => {
    expect(renameFoldEntry({ "/v/a/x.md": 3, "/v/c.md": 5 }, "/v/a", "/v/z")).toEqual({ "/v/z/x.md": 3, "/v/c.md": 5 });
  });
});

describe("dropPathEntries", () => {
  it("drops the deleted notes and everything inside a deleted folder, nothing beside them", () => {
    const map = { "/v/a/x.md": [2], "/v/a/sub/y.md": [4], "/v/ab.md": [6], "/v/a.md": [8], "/v/Plan.md": [1] };
    expect(dropPathEntries(map, ["/v/a", "/v/Plan.md"])).toEqual({
      next: { "/v/ab.md": [6], "/v/a.md": [8] },
      dropped: { "/v/a/x.md": [2], "/v/a/sub/y.md": [4], "/v/Plan.md": [1] },
    });
  });

  it("returns the same map when nothing was there", () => {
    const map = { "/v/a.md": [1] };
    expect(dropPathEntries(map, ["/v/b.md"]).next).toBe(map);
  });
});

describe("forgetFolds", () => {
  it("a deleted note's folds go, so a note made at its path opens unfolded; Undo brings them back", async () => {
    await initFoldStore();
    rememberFolds("/v/Plan.md", [5, 12], { 5: "h5", 12: "h12" }, 0);
    rememberFolds("/v/Keep.md", [2], { 2: "h2" }, 3);
    const back = forgetFolds(["/v/Plan.md"]);
    expect(foldedLinesFor("/v/Plan.md")).toEqual([]);
    expect(foldHeadsFor("/v/Plan.md")).toBeUndefined();
    expect(foldYamlFor("/v/Plan.md")).toBeUndefined();
    expect(foldedLinesFor("/v/Keep.md")).toEqual([2]);
    back();
    expect(foldedLinesFor("/v/Plan.md")).toEqual([5, 12]);
    expect(foldHeadsFor("/v/Plan.md")).toEqual({ 5: "h5", 12: "h12" });
    expect(foldYamlFor("/v/Plan.md")).toBe(0);
  });
});

describe("headPrint", () => {
  it("reads a ticked box and a renumbered item the same", () => {
    expect(headPrint("- [x] task")).toBe(headPrint("- [ ] task"));
    expect(headPrint("  3. item")).toBe(headPrint("  1. item"));
    expect(headPrint("* item")).toBe(headPrint("- item"));
    expect(headPrint("## Head  ")).toBe(headPrint("## Head"));
  });

  it("tells other text and other nesting apart", () => {
    expect(headPrint("- task")).not.toBe(headPrint("- tusk"));
    expect(headPrint("  - task")).not.toBe(headPrint("- task"));
    expect(headPrint("## Head")).not.toBe(headPrint("### Head"));
  });
});

describe("placeFolds: a closed note's folds come back on their own lines", () => {
  const L = (doc: string) => doc.split("\n");
  const printsOf = (doc: string, lines: number[]): FoldHeads =>
    Object.fromEntries(lines.map((n) => [n, headPrint(L(doc)[n - 1])]));
  /** Folds saved on `before` (as the editor saves them), placed on `after`. */
  const place = (before: string, after: string, lines: number[], legacy = false) =>
    placeFolds(
      lines, legacy ? undefined : yamlLineCount(before), legacy ? undefined : printsOf(before, lines),
      yamlLineCount(after), L(after).length, (n) => L(after)[n - 1],
    );
  const heads = (doc: string, lines: number[]) => lines.map((n) => L(doc)[n - 1]);

  const note = "---\ndue: 2026-10-21\n---\n\n# Two\n- alpha\n  - a1\n- beta\n  - b1\n\nEnd.\n";
  const folded = [6, 8]; // "- alpha", "- beta"

  it("leaves them where they were when nothing moved", () => {
    expect(place(note, note, folded)).toEqual([6, 8]);
  });

  it("follows a kanban move that added the field to the YAML", () => {
    const after = setFmField(note, "status", "todo");
    expect(heads(after, place(note, after, folded))).toEqual(["- alpha", "- beta"]);
  });

  it("follows folder fields stripped together with the blank line under them", () => {
    const after = removeFmField(note, "due"); // the last key: YAML and the blank line go
    expect(after.startsWith("# Two\n")).toBe(true);
    expect(heads(after, place(note, after, folded))).toEqual(["- alpha", "- beta"]);
  });

  it("finds them after a line was added above in another app", () => {
    const after = note.replace("# Two\n", "# Two\nA new line.\n");
    expect(heads(after, place(note, after, folded))).toEqual(["- alpha", "- beta"]);
  });

  it("keeps a task whose box was ticked elsewhere", () => {
    const before = "# T\n- [ ] one\n  - sub\n- [ ] two\n  - sub\n";
    const after = "# T\n- [x] one\n  - sub\n- [ ] two\n  - sub\n";
    expect(place(before, after, [2, 4])).toEqual([2, 4]);
  });

  it("tells two folds with the same head apart", () => {
    const before = "# A\n## Notes\nx\n# B\n## Notes\ny\n";
    const after = "Intro.\n" + before;
    expect(place(before, after, [2, 5])).toEqual([3, 6]);
  });

  it("keeps the number of a head whose text was changed elsewhere", () => {
    const after = note.replace("- beta", "- gamma");
    expect(place(note, after, folded)).toEqual([6, 8]);
  });

  it("never puts a fold inside the YAML", () => {
    const after = "---\na: 1\nb: 2\nc: 3\nd: 4\n---\n- alpha\n  - a1\n";
    expect(place("- alpha\n  - a1\n", after, [1], true)).toEqual([]);
    expect(place("- alpha\n  - a1\n", after, [1])).toEqual([7]);
  });

  it("reads folds saved before heads were kept by their numbers, as before", () => {
    const after = setFmField(note, "status", "todo");
    expect(place(note, after, folded, true)).toEqual([6, 8]);
  });
});

describe("yamlLineCount", () => {
  it("counts both fences", () => {
    expect(yamlLineCount("---\na: 1\n---\nbody")).toBe(3);
    expect(yamlLineCount("---\na: 1\nb: 2\n---\n")).toBe(4);
  });

  it("counts a YAML block the note ends on", () => {
    expect(yamlLineCount("---\na: 1\n---")).toBe(3);
  });

  it("is 0 without YAML", () => {
    expect(yamlLineCount("# Title\n---\n")).toBe(0);
    expect(yamlLineCount("")).toBe(0);
  });

  it("reads CRLF and a BOM", () => {
    expect(yamlLineCount("\uFEFF---\r\na: 1\r\n---\r\nbody")).toBe(3);
  });
});

describe("sameFoldList", () => {
  it("compares element-wise", () => {
    expect(sameFoldList([1, 4], [1, 4])).toBe(true);
    expect(sameFoldList([1, 4], [1, 5])).toBe(false);
    expect(sameFoldList([1], [1, 4])).toBe(false);
    expect(sameFoldList([], [])).toBe(true);
  });
});
