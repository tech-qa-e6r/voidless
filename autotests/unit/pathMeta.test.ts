import { describe, it, expect } from "vitest";
import { dropPathKeys, moveTargets, outermostPaths, remapPathKeys, sidebarPasteDir } from "../../alt-text-editor/src/pathMeta";

describe("remapPathKeys", () => {
  it("moves the key of the item itself", () => {
    const { next, changed } = remapPathKeys(
      { "/v/a/note.md": "#ff0000" },
      "/v/a/note.md",
      "/v/b/note.md",
    );
    expect(changed).toBe(true);
    expect(next).toEqual({ "/v/b/note.md": "#ff0000" });
  });

  it("carries every descendant key when a folder moves", () => {
    const { next } = remapPathKeys(
      {
        "/v/work": "#111111",
        "/v/work/one.md": "#222222",
        "/v/work/deep/two.md": "#333333",
      },
      "/v/work",
      "/v/archive/work",
    );
    expect(next).toEqual({
      "/v/archive/work": "#111111",
      "/v/archive/work/one.md": "#222222",
      "/v/archive/work/deep/two.md": "#333333",
    });
  });

  it("leaves unrelated keys alone", () => {
    const { next } = remapPathKeys(
      { "/v/work/one.md": "a", "/v/other.md": "b" },
      "/v/work",
      "/v/moved",
    );
    expect(next["/v/other.md"]).toBe("b");
  });

  it("does not match a sibling that merely shares a prefix", () => {
    // "/v/work2" must not be swept up by a move of "/v/work"
    const { next } = remapPathKeys(
      { "/v/work2/one.md": "a" },
      "/v/work",
      "/v/moved",
    );
    expect(next).toEqual({ "/v/work2/one.md": "a" });
  });

  it("reports no change when nothing matches", () => {
    const map = { "/v/other.md": "a" };
    const { next, changed } = remapPathKeys(map, "/v/work", "/v/moved");
    expect(changed).toBe(false);
    expect(next).toBe(map);
  });

  it("handles a rename in place, including case-only", () => {
    const { next } = remapPathKeys(
      { "/v/Бюро": "#abcdef", "/v/Бюро/n.md": "#123456" },
      "/v/Бюро",
      "/v/бюро",
    );
    expect(next).toEqual({ "/v/бюро": "#abcdef", "/v/бюро/n.md": "#123456" });
  });

  it("re-keys the open folders of a tree (expandedFolders)", () => {
    const { next } = remapPathKeys({ "/v/Projects": true, "/v/Projects/Sub": true, "/v/Journal": false }, "/v/Projects", "/v/Work");
    expect(next).toEqual({ "/v/Work": true, "/v/Work/Sub": true, "/v/Journal": false });
  });
});

describe("dropPathKeys", () => {
  it("drops a deleted folder's key and everything under it, and says what went", () => {
    const { next, dropped } = dropPathKeys(
      { "/v/work": "#111", "/v/work/one.md": "#222", "/v/work2/x.md": "#333", "/v/a.md": "#444" },
      ["/v/work", "/v/a.md"],
    );
    expect(next).toEqual({ "/v/work2/x.md": "#333" });
    expect(dropped).toEqual({ "/v/work": "#111", "/v/work/one.md": "#222", "/v/a.md": "#444" });
  });

  it("gives the same map back when nothing was keyed under the paths", () => {
    const map = { "/v/other.md": "a" };
    const { next, dropped } = dropPathKeys(map, ["/v/work"]);
    expect(next).toBe(map);
    expect(dropped).toEqual({});
  });
});

describe("outermostPaths", () => {
  it("leaves out what lies inside another picked folder, and repeats", () => {
    expect(outermostPaths(["/v/Projects", "/v/Projects/Sub", "/v/Projects/Plan.md", "/v/Ideas.md", "/v/Ideas.md"]))
      .toEqual(["/v/Projects", "/v/Ideas.md"]);
  });

  it("keeps a sibling that only shares the folder's name as a prefix", () => {
    expect(outermostPaths(["/v/work", "/v/work2/a.md", "/v/work.md"])).toEqual(["/v/work", "/v/work2/a.md", "/v/work.md"]);
  });

  it("works on Windows paths as the tree keys them (root with backslashes, then /)", () => {
    expect(outermostPaths(["C:\\Users\\me\\Vault/Work", "C:\\Users\\me\\Vault/Work/a.md", "C:\\Users\\me\\Vault/b.md"]))
      .toEqual(["C:\\Users\\me\\Vault/Work", "C:\\Users\\me\\Vault/b.md"]);
  });
});

describe("sidebarPasteDir", () => {
  const folders = new Set(["/v/Projects", "/v/Projects/Old", "/v/Journal", "C:\\Users\\me\\Vault/Work"]);
  const isFolder = (p: string) => folders.has(p);

  it("goes into a selected folder, beside a selected file, into the root with nothing selected", () => {
    expect(sidebarPasteDir(["/v/Projects"], "/v/Ideas.md", "/v", isFolder)).toBe("/v/Projects");
    expect(sidebarPasteDir(["/v/Projects/plan.md"], "/v/Ideas.md", "/v", isFolder)).toBe("/v/Projects");
    expect(sidebarPasteDir([], "/v/Projects/plan.md", "/v", isFolder)).toBe("/v");
    expect(sidebarPasteDir(["/v"], "/v/Projects/plan.md", "/v", isFolder)).toBe("/v");
  });

  it("does nothing on the cut item itself, as the menu has no Paste here there", () => {
    expect(sidebarPasteDir(["/v/Ideas.md"], "/v/Ideas.md", "/v", isFolder)).toBeNull();
    expect(sidebarPasteDir(["/v/Journal"], "/v/Journal", "/v", isFolder)).toBeNull();
  });

  it("doesn't put a folder into itself or into a row inside it", () => {
    expect(sidebarPasteDir(["/v/Projects/Old"], "/v/Projects", "/v", isFolder)).toBeNull();
    expect(sidebarPasteDir(["/v/Projects/plan.md"], "/v/Projects", "/v", isFolder)).toBeNull();
    // A sibling sharing its name as a prefix is another folder.
    expect(sidebarPasteDir(["/v/Projects"], "/v/Proj", "/v", isFolder)).toBe("/v/Projects");
  });

  it("does nothing with several rows selected (the clipboard holds one item)", () => {
    expect(sidebarPasteDir(["/v/Projects", "/v/Journal"], "/v/Ideas.md", "/v", isFolder)).toBeNull();
  });

  it("works on Windows paths as the tree keys them (root with backslashes, then /)", () => {
    const root = "C:\\Users\\me\\Vault";
    expect(sidebarPasteDir([`${root}/a.md`], `${root}/Work/b.md`, root, isFolder)).toBe(root);
    expect(sidebarPasteDir([`${root}/Work`], `${root}/a.md`, root, isFolder)).toBe(`${root}/Work`);
    expect(sidebarPasteDir([`${root}/Work/c.md`], `${root}/Work`, root, isFolder)).toBeNull();
  });
});

describe("moveTargets — the folders the Move to picker offers", () => {
  const folders = ["/v", "/v/Work", "/v/Work/Deep", "/v/Workshop"];

  it("leaves out the folder the file is in, the root offered otherwise", () => {
    expect(moveTargets(folders, ["/v/Work/a.md"])).toEqual(["/v", "/v/Work/Deep", "/v/Workshop"]);
    expect(moveTargets(folders, ["/v/a.md"])).toEqual(["/v/Work", "/v/Work/Deep", "/v/Workshop"]);
  });

  it("never offers a moved folder itself or one inside it", () => {
    expect(moveTargets(folders, ["/v/Work"])).toEqual(["/v/Workshop"]);
  });

  it("several files: a folder only some of them are in stays", () => {
    expect(moveTargets(folders, ["/v/a.md", "/v/Work/b.md"])).toEqual(folders);
  });

  it("a Windows root with backslashes", () => {
    const root = "C:\\Users\\me\\Vault";
    expect(moveTargets([root, `${root}/Work`], [`${root}/a.md`])).toEqual([`${root}/Work`]);
  });
});
