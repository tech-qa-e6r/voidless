import { describe, it, expect } from "vitest";
import { BaseRecord } from "../../alt-text-editor/src/base/types";
import {
  folderIsUnder,
  deriveFolders,
  recordPassesFolderFilter,
} from "../../alt-text-editor/src/base/folderFilter";

const rec = (folder: string): BaseRecord => ({
  _path: `/vault/${folder}/note.md`,
  _name: "note",
  _folder: folder,
});

describe("folderIsUnder", () => {
  it("matches the folder itself and nested subfolders", () => {
    expect(folderIsUnder("work", "work")).toBe(true);
    expect(folderIsUnder("work/archive", "work")).toBe(true);
  });

  it("does not match a parent, a sibling, or a name-prefix", () => {
    expect(folderIsUnder("work", "work/archive")).toBe(false);
    expect(folderIsUnder("personal", "work")).toBe(false);
    expect(folderIsUnder("workshop", "work")).toBe(false); // prefix, not a path boundary
  });

  it('treats "" as root-level only', () => {
    expect(folderIsUnder("", "")).toBe(true);
    expect(folderIsUnder("work", "")).toBe(false);
  });
});

describe("deriveFolders", () => {
  it("collects folders + ancestors, sorted, including root", () => {
    const records = [rec("work/archive"), rec("work"), rec(""), rec("inbox")];
    expect(deriveFolders(records)).toEqual(["", "inbox", "work", "work/archive"]);
  });

  it("adds the scanned folders without notes, once, in order; root only with notes there", () => {
    const records = [rec("work"), rec("АРХИВ")];
    expect(deriveFolders(records, ["work", "YouTube", "WORKOUT", "work/empty"]))
      .toEqual(["work", "work/empty", "WORKOUT", "YouTube", "АРХИВ"]);
    expect(deriveFolders([], ["YouTube"])).toEqual(["YouTube"]);
  });
});

describe("recordPassesFolderFilter", () => {
  it("passes everything when nothing is selected", () => {
    expect(recordPassesFolderFilter("work", "include", [])).toBe(true);
    expect(recordPassesFolderFilter("work", "exclude", [])).toBe(true);
  });

  it("include keeps only notes under a selected folder", () => {
    expect(recordPassesFolderFilter("work/a", "include", ["work"])).toBe(true);
    expect(recordPassesFolderFilter("other", "include", ["work"])).toBe(false);
  });

  it("exclude drops notes under any selected folder (the multi-exclude case)", () => {
    expect(recordPassesFolderFilter("work/a", "exclude", ["work", "inbox"])).toBe(false);
    expect(recordPassesFolderFilter("inbox", "exclude", ["work", "inbox"])).toBe(false);
    expect(recordPassesFolderFilter("daily", "exclude", ["work", "inbox"])).toBe(true);
  });

  it("handles root selection", () => {
    expect(recordPassesFolderFilter("", "include", [""])).toBe(true);
    expect(recordPassesFolderFilter("work", "include", [""])).toBe(false);
  });
});
