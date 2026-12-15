import { describe, it, expect } from "vitest";
import { docIndentUnit, indentUnit, dedentLength } from "../../alt-text-editor/src/livePreview";

// Obsidian indents lists with tabs. Two spaces put before a tab moved nothing there (the
// tab reaches the same stop), and ⇧Tab took two characters off — two tabs, two levels.
describe("Tab / ⇧Tab on lists — one level in the line's own style", () => {
  const doc = (lines: string[]) => docIndentUnit((n) => lines[n - 1], lines.length);

  it("the note's style is its first indented list line's", () => {
    expect(doc(["- a", "\t- b", "  - c"])).toBe("\t");
    expect(doc(["- a", "  - b", "\t- c"])).toBe("  ");
  });

  it("a note without one yet gets tabs, as in Obsidian", () => {
    expect(doc(["- a", "text", "- b"])).toBe("\t");
    expect(doc(["\tcode-ish text", "- a"])).toBe("\t");
  });

  it("Tab adds a tab to a tab-indented line, two spaces to a spaced one", () => {
    expect(indentUnit("\t- x", "  ")).toBe("\t");
    expect(indentUnit("  - x", "\t")).toBe("  ");
    expect(indentUnit("- x", "\t")).toBe("\t");
    expect(indentUnit("- x", "  ")).toBe("  ");
  });

  it("⇧Tab takes one tab, or up to two spaces", () => {
    expect(dedentLength("\t\t")).toBe(1);
    expect(dedentLength("\t  ")).toBe(1);
    expect(dedentLength("    ")).toBe(2);
    expect(dedentLength(" ")).toBe(1);
    expect(dedentLength(" \t")).toBe(1);
  });
});
