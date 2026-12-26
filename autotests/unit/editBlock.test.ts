import { describe, it, expect } from "vitest";
import { editBlockAt } from "../../alt-text-editor/src/editorUtils";

/** The text a block range covers — what the AI window takes with nothing selected. */
function blockText(doc: string, pos: number): string | null {
  const range = editBlockAt(doc, pos);
  return range ? doc.slice(range.from, range.to) : null;
}

const shopping = [
  "# Week",
  "",
  "## Shopping",
  "- milk",
  "- bred",
  "- egs",
  "",
  "Next paragraph.",
].join("\n");

describe("editBlockAt", () => {
  it("takes the run of lines around the caret", () => {
    expect(blockText(shopping, shopping.indexOf("bred"))).toBe("- milk\n- bred\n- egs");
  });

  it("stops at the heading above, so a list edit leaves the heading alone", () => {
    const range = editBlockAt(shopping, shopping.indexOf("- milk"))!;
    expect(shopping.slice(range.from, range.to).startsWith("## Shopping")).toBe(false);
  });

  it("stops at the blank line below", () => {
    expect(blockText(shopping, shopping.indexOf("Next paragraph."))).toBe("Next paragraph.");
  });

  it("takes the block above when the caret sits on a blank line", () => {
    // Where "/" lands: a fresh line under the list.
    expect(blockText(shopping, shopping.indexOf("- egs") + "- egs\n".length)).toBe("- milk\n- bred\n- egs");
  });

  it("takes the whole section when the caret is on its heading", () => {
    // The answer to "my text is several paragraphs": point at the heading.
    // Everything under the heading, which is what the section is — the paragraph
    // after the list belongs to Shopping just as much as the list does.
    expect(blockText(shopping, shopping.indexOf("## Shopping") + 3))
      .toBe("## Shopping\n- milk\n- bred\n- egs\n\nNext paragraph.");
  });

  it("stops the section at the next heading of the same level, and drops trailing blanks", () => {
    const doc = ["## One", "", "para", "", "", "## Two", "more"].join("\n");
    expect(blockText(doc, 2)).toBe("## One\n\npara");
  });

  it("counts a deeper heading as part of the section above it", () => {
    const doc = ["# One", "", "para", "", "## Two", "more"].join("\n");
    expect(blockText(doc, 2)).toBe(doc);
  });

  it("keeps deeper headings inside the section", () => {
    const doc = ["## Trip", "packing", "", "### Bags", "one", "", "## Money", "rest"].join("\n");
    expect(blockText(doc, doc.indexOf("## Trip"))).toBe("## Trip\npacking\n\n### Bags\none");
  });

  it("takes the heading alone when its section is empty", () => {
    const doc = "## Empty\n\n## Next\nbody";
    expect(blockText(doc, 3)).toBe("## Empty");
  });

  it("finds the block from the very end of the document", () => {
    expect(blockText(shopping, shopping.length)).toBe("Next paragraph.");
  });

  it("counts a caret at a line's start as that line's block", () => {
    const doc = "one\n\ntwo";
    expect(blockText(doc, doc.indexOf("two"))).toBe("two");
  });

  it("has nothing to work on in an empty or blank document", () => {
    expect(editBlockAt("", 0)).toBeNull();
    expect(editBlockAt("\n\n  \n", 2)).toBeNull();
  });

  it("does not run a paragraph through a rule", () => {
    const doc = "above\n---\nbelow";
    expect(blockText(doc, doc.indexOf("below"))).toBe("below");
    expect(blockText(doc, doc.indexOf("above"))).toBe("above");
  });

  it("keeps a table together", () => {
    const doc = "| a | b |\n| --- | --- |\n| 1 | 2 |";
    expect(blockText(doc, doc.indexOf("| 1"))).toBe(doc);
  });
});
