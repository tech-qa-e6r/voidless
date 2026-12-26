import { describe, it, expect } from "vitest";
import { uniquePath } from "../../alt-text-editor/src/editorUtils";

// Fake fs predicate backed by a Set of existing paths.
const existsIn = (paths: string[]) => (p: string) => Promise.resolve(paths.includes(p));

describe("uniquePath (never overwrites)", () => {
  it("returns the path unchanged when free", async () => {
    expect(await uniquePath("/v/a.md", existsIn([]))).toBe("/v/a.md");
  });

  it("appends ' 1' before the extension on a collision", async () => {
    expect(await uniquePath("/v/a.md", existsIn(["/v/a.md"]))).toBe("/v/a 1.md");
  });

  it("walks ' 1', ' 2', … until a free name is found", async () => {
    expect(
      await uniquePath("/v/a.md", existsIn(["/v/a.md", "/v/a 1.md", "/v/a 2.md"])),
    ).toBe("/v/a 3.md");
  });

  it("handles files without an extension", async () => {
    expect(await uniquePath("/v/README", existsIn(["/v/README"]))).toBe("/v/README 1");
  });

  it("handles dotfiles (leading dot is not an extension)", async () => {
    // ".env" → base ".env", ext "" (lastIndexOf('.') === 0, not > 0)
    expect(await uniquePath("/v/.env", existsIn(["/v/.env"]))).toBe("/v/.env 1");
  });

  it("preserves multi-dot names, suffixing before the last extension", async () => {
    expect(await uniquePath("/v/a.tar.gz", existsIn(["/v/a.tar.gz"]))).toBe("/v/a.tar 1.gz");
  });

  it("a folder's dot isn't an extension: the number goes at the end, as in Finder and Explorer", async () => {
    expect(await uniquePath("/v/Notes 2026.11", existsIn(["/v/Notes 2026.11"]), true)).toBe("/v/Notes 2026.11 1");
    expect(await uniquePath("/v/v1.2", existsIn(["/v/v1.2", "/v/v1.2 1"]), true)).toBe("/v/v1.2 2");
    expect(await uniquePath("/v/Notes 2026.11", existsIn([]), true)).toBe("/v/Notes 2026.11");
  });

  it("keeps the full directory path", async () => {
    expect(await uniquePath("/v/sub dir/note.md", existsIn(["/v/sub dir/note.md"]))).toBe(
      "/v/sub dir/note 1.md",
    );
  });
});
