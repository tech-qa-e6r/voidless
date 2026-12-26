import { describe, it, expect } from "vitest";
import { remapPinnedPaths, dropPinnedPaths } from "../../alt-text-editor/src/pinnedTabs";

describe("remapPinnedPaths", () => {
  it("follows a renamed file", () => {
    const out = remapPinnedPaths(new Set(["/v/a.md", "/v/b.md"]), "/v/a.md", "/v/c.md");
    expect([...out].sort()).toEqual(["/v/b.md", "/v/c.md"]);
  });
  it("follows a moved folder, not a same-prefix sibling", () => {
    const out = remapPinnedPaths(new Set(["/v/d/x.md", "/v/dd/y.md"]), "/v/d", "/v/e");
    expect([...out].sort()).toEqual(["/v/dd/y.md", "/v/e/x.md"]);
  });
});

describe("dropPinnedPaths", () => {
  it("drops a deleted file and everything under a deleted folder", () => {
    const out = dropPinnedPaths(new Set(["/v/a.md", "/v/d/x.md", "/v/dd/y.md"]), "/v/d");
    expect([...out].sort()).toEqual(["/v/a.md", "/v/dd/y.md"]);
    expect([...dropPinnedPaths(out, "/v/a.md")]).toEqual(["/v/dd/y.md"]);
  });
});
