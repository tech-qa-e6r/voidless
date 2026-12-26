import { describe, it, expect } from "vitest";
import { IMPORT_MAX_BYTES, freeName, importName, importable, planImport } from "../../alt-text-editor/src/fileImport";
import { foldPath } from "../../alt-text-editor/src/vaultPath";

// Files dropped on the window from Finder/Explorer are copied into the vault: which ones,
// under what names, and why the rest stay out.

describe("importName", () => {
  it("keeps an ordinary name, any language", () => {
    expect(importName("Отчёт 2026.pdf")).toBe("Отчёт 2026.pdf");
    expect(importName("shot (1).png")).toBe("shot (1).png");
  });
  it("no path parts, no characters Windows refuses, no control characters", () => {
    expect(importName("a/b\\c:d*e?f\"g<h>i|j.png")).toBe("a-b-c-d-e-f-g-h-i-j.png");
    expect(importName("tab\there.md")).toBe("tabhere.md");
  });
  it("not hidden, no trailing dots or spaces, not a name Windows reserves, never empty", () => {
    expect(importName(".env.md")).toBe("env.md");
    expect(importName("  notes.md. ")).toBe("notes.md");
    expect(importName("CON.md")).toBe("_CON.md");
    expect(importName("nul")).toBe("_nul");
    expect(importName("...")).toBe("file");
  });
});

describe("freeName", () => {
  it("the name itself when it's free; else name 2, name 3…, case ignored", () => {
    expect(freeName("a.png", new Set())).toBe("a.png");
    expect(freeName("a.png", new Set(["a.png"]))).toBe("a 2.png");
    expect(freeName("A.png", new Set(["a.png", "a 2.png"]))).toBe("A 3.png");
    expect(freeName("README", new Set(["readme"]))).toBe("README 2");
  });

  // [crit] The Mac's disk takes both spellings for one file: written under the name it came
  // with, the dropped file replaced the note.
  it("a name that's there with its й kept the other way is taken", () => {
    const here = "Чай.md", dropped = here.normalize("NFD"), second = "Чай 2.md".normalize("NFD");
    expect(dropped).not.toBe(here);
    expect(freeName(dropped, new Set([foldPath(here)]))).toBe(second);
    const both = [here, dropped].map((name) => ({ name, size: 1, folder: false }));
    expect(planImport(both, new Set()).copy.map((c) => c.name)).toEqual([here, second]);
  });
});

describe("importable", () => {
  it("the kinds the sidebar lists, whatever the case of the extension", () => {
    for (const n of ["a.md", "b.PDF", "c.png", "d.JPG", "e.jpeg", "f.gif", "g.webp", "h.svg", "i.base", "j.habits", "k.node"]) expect(importable(n), n).toBe(true);
    for (const n of ["a.zip", "b.mov", "c.txt", "d.docx", "noext", ".md"]) expect(importable(n), n).toBe(false);
  });
});

describe("planImport", () => {
  it("copies what the sidebar lists under free names, and says why the rest stay out", () => {
    const plan = planImport([
      { name: "shot.png", size: 10, folder: false },
      { name: "Shot.png", size: 10, folder: false },
      { name: "archive.zip", size: 10, folder: false },
      { name: "Photos", size: 0, folder: true },
      { name: "book.pdf", size: IMPORT_MAX_BYTES + 1, folder: false },
      { name: "note.md", size: 5, folder: false },
    ], new Set(["note.md"]));
    expect(plan.copy).toEqual([{ index: 0, name: "shot.png" }, { index: 1, name: "Shot 2.png" }, { index: 5, name: "note 2.md" }]);
    expect(plan.skip).toEqual([
      { name: "archive.zip", why: "type" },
      { name: "Photos", why: "folder" },
      { name: "book.pdf", why: "size" },
    ]);
  });
  it("a cleaned name is what's checked and kept", () => {
    expect(planImport([{ name: ".secret.md", size: 1, folder: false }], new Set()).copy).toEqual([{ index: 0, name: "secret.md" }]);
    expect(planImport([{ name: "x.md.", size: 1, folder: false }], new Set()).copy).toEqual([{ index: 0, name: "x.md" }]);
  });
});
