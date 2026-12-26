import { describe, it, expect, vi } from "vitest";
import { preserveConflictIfDiverged, keepConflictCopy, conflictPathFor, freeConflictPath } from "../../alt-text-editor/src/editorUtils";

// Mock the @tauri-apps/plugin-fs calls flushPendingSave injects. readTextFile returns
// whatever is "on disk", writeTextFile records the conflict copy it would write, and
// `taken` lists the conflict copies already sitting there.
const makeFs = (onDisk: string | Error, taken: string[] = []) => ({
  readTextFile: vi.fn(async () => {
    if (onDisk instanceof Error) throw onDisk;
    return onDisk;
  }),
  writeTextFile: vi.fn(async () => {}),
  exists: vi.fn(async (p: string) => taken.includes(p)),
});

describe("conflictPathFor", () => {
  it("inserts .conflict before the extension", () => {
    expect(conflictPathFor("/v/note.md")).toBe("/v/note.conflict.md");
    expect(conflictPathFor("/v/sub/a.base")).toBe("/v/sub/a.conflict.base");
  });
  it("handles paths without an extension", () => {
    expect(conflictPathFor("/v/README")).toBe("/v/README.conflict");
  });
  it("does not treat a dotfile's leading dot as an extension", () => {
    expect(conflictPathFor("/v/.env")).toBe("/v/.env.conflict");
  });
  it("numbers the copies from the second on", () => {
    expect(conflictPathFor("/v/note.md", 2)).toBe("/v/note.conflict 2.md");
    expect(conflictPathFor("/v/README", 3)).toBe("/v/README.conflict 3");
  });
});

describe("freeConflictPath", () => {
  // The earlier copy is the only record of what the other side wrote — landing on it
  // would destroy the very version the conflict copy exists to preserve.
  it("steps past copies that are already there", async () => {
    const taken = new Set(["/v/note.conflict.md", "/v/note.conflict 2.md"]);
    expect(await freeConflictPath("/v/note.md", async (p) => taken.has(p))).toBe("/v/note.conflict 3.md");
  });
  it("uses the plain name when nothing is in the way", async () => {
    expect(await freeConflictPath("/v/note.md", async () => false)).toBe("/v/note.conflict.md");
  });
  it("gives up counting rather than spinning when everything looks taken", async () => {
    const path = await freeConflictPath("/v/note.md", async () => true);
    expect(path).toMatch(/^\/v\/note\.conflict \d+\.md$/);
  });
});

describe("preserveConflictIfDiverged (C5)", () => {
  it("disk diverged from both last-known and ours → writes the external version as .conflict", async () => {
    const fs = makeFs("THEIRS - edited in Obsidian");
    const wrote = await preserveConflictIfDiverged("/v/note.md", "OURS - edited here", "ORIGINAL", fs);
    expect(wrote).toBe(true);
    expect(fs.writeTextFile).toHaveBeenCalledWith("/v/note.conflict.md", "THEIRS - edited in Obsidian");
  });

  it("keeps an unmerged conflict copy — the second one is numbered, not written over it", async () => {
    const fs = makeFs("THEIRS - the second time", ["/v/note.conflict.md"]);
    const wrote = await preserveConflictIfDiverged("/v/note.md", "OURS", "ORIGINAL", fs);
    expect(wrote).toBe(true);
    expect(fs.writeTextFile).toHaveBeenCalledWith("/v/note.conflict 2.md", "THEIRS - the second time");
  });

  it("disk unchanged since last save (disk === lastKnown) → no conflict", async () => {
    const fs = makeFs("ORIGINAL");
    const wrote = await preserveConflictIfDiverged("/v/note.md", "OURS", "ORIGINAL", fs);
    expect(wrote).toBe(false);
    expect(fs.writeTextFile).not.toHaveBeenCalled();
  });

  it("disk already equals what we're about to write (echo) → no conflict", async () => {
    const fs = makeFs("OURS");
    const wrote = await preserveConflictIfDiverged("/v/note.md", "OURS", "ORIGINAL", fs);
    expect(wrote).toBe(false);
    expect(fs.writeTextFile).not.toHaveBeenCalled();
  });

  it("never loaded/saved (lastKnown undefined) → does not even read disk", async () => {
    const fs = makeFs("ANYTHING");
    const wrote = await preserveConflictIfDiverged("/v/note.md", "OURS", undefined, fs);
    expect(wrote).toBe(false);
    expect(fs.readTextFile).not.toHaveBeenCalled();
    expect(fs.writeTextFile).not.toHaveBeenCalled();
  });

  it("disk read fails (file gone) → no conflict, no throw", async () => {
    const fs = makeFs(new Error("No such file"));
    const wrote = await preserveConflictIfDiverged("/v/note.md", "OURS", "ORIGINAL", fs);
    expect(wrote).toBe(false);
    expect(fs.writeTextFile).not.toHaveBeenCalled();
  });

  it("keepConflictCopy says what it kept — a retry of the save takes that text as its base", async () => {
    const fs = makeFs("THEIRS");
    expect(await keepConflictCopy("/v/note.md", "OURS", "ORIGINAL", fs)).toBe("THEIRS");
    expect(fs.writeTextFile).toHaveBeenCalledWith("/v/note.conflict.md", "THEIRS");
    // Retried over that base: nothing more to keep.
    expect(await keepConflictCopy("/v/note.md", "OURS", "THEIRS", fs)).toBeNull();
    expect(fs.writeTextFile).toHaveBeenCalledTimes(1);
  });

  it("propagates a writeTextFile failure (caller handles it)", async () => {
    const fs = {
      readTextFile: vi.fn(async () => "THEIRS"),
      writeTextFile: vi.fn(async () => { throw new Error("disk full"); }),
      exists: vi.fn(async () => false),
    };
    await expect(
      preserveConflictIfDiverged("/v/note.md", "OURS", "ORIGINAL", fs),
    ).rejects.toThrow("disk full");
  });
});
