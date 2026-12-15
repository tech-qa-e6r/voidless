import { describe, it, expect } from "vitest";
import { sanitizeFileName, ensureNoteExtension, nameOnDisk, unlinkableName, relinkedPage } from "../../alt-text-editor/src/editorUtils";

describe("sanitizeFileName", () => {
  it("replaces path separators with dashes", () => {
    expect(sanitizeFileName("a/b")).toBe("a-b");
    expect(sanitizeFileName("a:b")).toBe("a-b");
    expect(sanitizeFileName("a\\b")).toBe("a-b");
  });

  it("replaces Windows-forbidden characters with dashes", () => {
    expect(sanitizeFileName("a*b")).toBe("a-b");
    expect(sanitizeFileName('a"b')).toBe("a-b");
    expect(sanitizeFileName("a<b>c")).toBe("a-b-c");
    expect(sanitizeFileName("a|b")).toBe("a-b");
    expect(sanitizeFileName("a?b")).toBe("a-b");
  });

  it("handles date with slashes (real-world case)", () => {
    expect(sanitizeFileName("Планы 13/06/2026")).toBe("Планы 13-06-2026");
  });

  it("turns a bare '/' into '-' instead of a hidden .md file", () => {
    expect(sanitizeFileName("/")).toBe("-");
  });

  it("strips leading dots so dotfiles can't be created", () => {
    expect(sanitizeFileName(".hidden")).toBe("hidden");
    expect(sanitizeFileName("...md")).toBe("md");
  });

  it("trims whitespace", () => {
    expect(sanitizeFileName("  note  ")).toBe("note");
  });

  it("returns empty string for names that are only dots/whitespace", () => {
    expect(sanitizeFileName(".")).toBe("");
    expect(sanitizeFileName("  ")).toBe("");
    // Dots and spaces mixed: nothing is left either (". ." gave ".", a folder named "").
    expect(sanitizeFileName(". .")).toBe("");
    expect(sanitizeFileName(" . .x")).toBe("x");
  });

  it("keeps normal names untouched", () => {
    expect(sanitizeFileName("план на неделю")).toBe("план на неделю");
    expect(sanitizeFileName("notes.md")).toBe("notes.md");
  });

  it("replaces what a [[link]] can't spell: # ^ [ ] (a click on [[C# tips]] made an empty C.md)", () => {
    expect(sanitizeFileName("C# tips")).toBe("C- tips");
    expect(sanitizeFileName("Sprint #4")).toBe("Sprint -4");
    expect(sanitizeFileName("Plan [v2]")).toBe("Plan -v2-");
    expect(sanitizeFileName("x^2")).toBe("x-2");
    expect(unlinkableName(sanitizeFileName("Ideas #2 [draft] ^a|b"))).toBe(false);
  });

  it("Windows: no control characters, no device names (with any extension)", () => {
    expect(sanitizeFileName("a\tb")).toBe("a b");
    expect(sanitizeFileName("a\u0007b\n")).toBe("a b");
    expect(sanitizeFileName("\t.hidden")).toBe("hidden");
    expect(sanitizeFileName("Con")).toBe("Con-");
    expect(sanitizeFileName("aux.md")).toBe("aux-.md");
    expect(sanitizeFileName("NUL.tar.gz")).toBe("NUL-.tar.gz");
    expect(sanitizeFileName("com1")).toBe("com1-");
    expect(sanitizeFileName("LPT9")).toBe("LPT9-");
    // Only the whole name before its extension is one.
    expect(sanitizeFileName("console")).toBe("console");
    expect(sanitizeFileName("com10")).toBe("com10");
    expect(sanitizeFileName("Aux notes")).toBe("Aux notes");
  });

  it("gives back what it gives (a link's name is checked by sanitizing it again)", () => {
    for (const raw of ["C# tips", "Con", "aux.md", "a\tb", " .x", "Plan [v2]", "a/b"]) {
      const once = sanitizeFileName(raw);
      expect(sanitizeFileName(once)).toBe(once);
    }
  });
});

describe("nameOnDisk", () => {
  it("drops a trailing dot or space, as Windows does to a folder", () => {
    expect(nameOnDisk("Books etc.")).toBe("Books etc");
    expect(nameOnDisk("v2. .")).toBe("v2");
    expect(nameOnDisk("Notes 2026.11")).toBe("Notes 2026.11");
    expect(nameOnDisk("Mr..md")).toBe("Mr..md");
  });
});

describe("relinkedPage (✎ on a page link)", () => {
  it("keeps the words written for the link, and its bar as written", () => {
    expect(relinkedPage("[[Ideas|the weekend list]]", "Table")).toBe("[[Table|the weekend list]]");
    expect(relinkedPage("[[Ideas\\|in a cell]]", "Table")).toBe("[[Table\\|in a cell]]");
    expect(relinkedPage("[[Work/Ideas|x]]", "Archive/Table")).toBe("[[Archive/Table|x]]");
  });
  it("a link without words, or a new one, is just the name", () => {
    expect(relinkedPage("[[Ideas]]", "Table")).toBe("[[Table]]");
    expect(relinkedPage("", "Table")).toBe("[[Table]]");
    expect(relinkedPage("some text", "Table")).toBe("[[Table]]");
  });
});

describe("unlinkableName", () => {
  it("is true for a name [[…]] would split or end early", () => {
    for (const n of ["C# tips", "x^2", "Plan [v2]", "a|b", "Folder#1/Note"]) expect(unlinkableName(n)).toBe(true);
    for (const n of ["Plan", "Тех.Долг", "Work/Plan (v2)"]) expect(unlinkableName(n)).toBe(false);
  });
});

describe("ensureNoteExtension", () => {
  it("appends .md to a bare name", () => {
    expect(ensureNoteExtension("notes")).toBe("notes.md");
  });

  it("treats a mid-name dot as part of the name, not an extension (Тех.Долг)", () => {
    expect(ensureNoteExtension("Тех.Долг")).toBe("Тех.Долг.md");
    expect(ensureNoteExtension("v1.2 plan")).toBe("v1.2 plan.md");
  });

  it("does not double up an existing .md", () => {
    expect(ensureNoteExtension("notes.md")).toBe("notes.md");
  });
});
