import { describe, it, expect } from "vitest";
import { conflictOriginalName } from "../../alt-text-editor/src/conflictCopies";
import { conflictPathFor } from "../../alt-text-editor/src/editorUtils";

describe("conflictOriginalName", () => {
  it("pairs our own copies back, the numbered ones too", () => {
    expect(conflictOriginalName("notes.conflict.md")).toBe("notes.md");
    expect(conflictOriginalName("notes.conflict 2.md")).toBe("notes.md");
    expect(conflictOriginalName("a.b.conflict.base")).toBe("a.b.base");
    // Whatever conflictPathFor names, this reads back.
    const name = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    expect(conflictOriginalName(name(conflictPathFor("/v/Plan.md", 3)))).toBe("Plan.md");
  });

  it("pairs Dropbox's copies", () => {
    expect(conflictOriginalName("notes (John's conflicted copy 2024-01-15).md")).toBe("notes.md");
    expect(conflictOriginalName("notes (MacBook's conflicted copy 2024-01-15 #2).md")).toBe("notes.md");
    expect(conflictOriginalName("Auto (Jane's Conflicted Copy 2024-01-15).node")).toBe("Auto.node");
  });

  it("pairs Syncthing's copies", () => {
    expect(conflictOriginalName("notes.sync-conflict-20241015-123456-ABCDEFG.md")).toBe("notes.md");
    expect(conflictOriginalName("my.notes.sync-conflict-20241015-123456-7QX2LMA.md")).toBe("my.notes.md");
  });

  it("leaves ordinary names alone", () => {
    expect(conflictOriginalName("notes.md")).toBeNull();
    expect(conflictOriginalName("notes 2.md")).toBeNull(); // iCloud's copy reads like this — can't tell
    expect(conflictOriginalName("Conflict.md")).toBeNull();
    expect(conflictOriginalName("conflicted copy.md")).toBeNull();
    expect(conflictOriginalName("notes.sync-conflict.md")).toBeNull();
    expect(conflictOriginalName("README.conflict")).toBeNull(); // no extension: never paired
  });
});
