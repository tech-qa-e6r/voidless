import { describe, it, expect } from "vitest";
import {
  parseBase,
  updateBaseFolderFilter,
} from "../../alt-text-editor/src/base/parseBase";

// The writer edits the user's .base files in place, so guard it carefully:
// it must preserve unrelated content and round-trip through parseBase.
describe("updateBaseFolderFilter", () => {
  it("appends mode + folder list, preserving other keys and comments", () => {
    const src = "# my base\nfolder: work\ncolumns:\n  - status\ndefaultView: cards";
    const out = updateBaseFolderFilter(src, "include", ["work/a", "work/b"]);

    expect(out).toContain("# my base");
    expect(out).toContain("folder: work");
    expect(out).toContain("columns:");
    expect(out).toContain("folderFilterMode: include");

    const cfg = parseBase(out);
    expect(cfg.folderFilterMode).toBe("include");
    expect(cfg.folderFilter).toEqual(["work/a", "work/b"]);
    // unrelated keys survive the round-trip
    expect(cfg.folder).toBe("work");
    expect(cfg.defaultView).toBe("cards");
  });

  it("replaces an existing folder filter instead of duplicating it", () => {
    const src = 'folder: work\nfolderFilterMode: include\nfolderFilter:\n  - "old"';
    const out = updateBaseFolderFilter(src, "exclude", ["new"]);

    expect(out).not.toContain('"old"'); // the old list value is gone ("folder" itself contains "old")
    expect((out.match(/folderFilterMode:/g) ?? []).length).toBe(1);
    expect((out.match(/folderFilter:/g) ?? []).length).toBe(1);

    const cfg = parseBase(out);
    expect(cfg.folderFilterMode).toBe("exclude");
    expect(cfg.folderFilter).toEqual(["new"]);
  });

  it("removes the filter keys entirely when nothing is selected", () => {
    const src = 'folder: work\nfolderFilterMode: exclude\nfolderFilter:\n  - "x"\n  - "y"';
    const out = updateBaseFolderFilter(src, "include", []);

    expect(out).not.toContain("folderFilter");
    expect(out).not.toContain("folderFilterMode");
    expect(out).toContain("folder: work");
  });

  it("inserts inside --- frontmatter fences, not after them", () => {
    const src = "---\nfolder: work\n---";
    const out = updateBaseFolderFilter(src, "include", ["a"]);

    const closingIdx = out.lastIndexOf("---");
    expect(out.indexOf("folderFilterMode")).toBeGreaterThan(-1);
    expect(out.indexOf("folderFilterMode")).toBeLessThan(closingIdx);

    const cfg = parseBase(out);
    expect(cfg.folderFilter).toEqual(["a"]);
  });

  it("round-trips the root-folder selection (empty string)", () => {
    const out = updateBaseFolderFilter("folder: work", "include", [""]);
    const cfg = parseBase(out);
    expect(cfg.folderFilter).toEqual([""]);
  });
});
