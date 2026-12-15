import { describe, it, expect } from "vitest";
import { planBlockInsert, blockRemoval } from "../../alt-text-editor/src/blockInsert";

const BLOCK = "```excalidraw\n\n```";
const TABLE = "| Column 1 | Column 2 |\n| --- | --- |\n|  |  |";

/** The note after inserting `block` at the caret (`|` in `text`), and the plan. */
function insertAt(text: string, block = BLOCK) {
  const at = text.indexOf("|");
  const doc = text.slice(0, at) + text.slice(at + 1);
  const plan = planBlockInsert(doc, at, at, block);
  const out = doc.slice(0, plan.from) + plan.insert + doc.slice(plan.to);
  return { out, plan, doc };
}

describe("planBlockInsert — a block on lines of its own, one blank line from the text", () => {
  it("an empty line between blank lines: the blank lines already there are the ones", () => {
    expect(insertAt("Para one.\n\n|\n\nPara two.").out).toBe("Para one.\n\n```excalidraw\n\n```\n\nPara two.");
  });

  it("the empty line between two paragraphs: a blank line added on each side", () => {
    expect(insertAt("Para one.\n|\nPara two.").out).toBe("Para one.\n\n```excalidraw\n\n```\n\nPara two.");
  });

  it("mid-line: the rest of the line becomes a paragraph under it", () => {
    expect(insertAt("abc|def", TABLE).out).toBe(`abc\n\n${TABLE}\n\ndef`);
    // The spaces at the break go, on both sides.
    expect(insertAt("abc |  def").out).toBe("abc\n\n```excalidraw\n\n```\n\ndef");
  });

  it("at the start of a line of text: above it, the line kept whole", () => {
    expect(insertAt("|abc", TABLE).out).toBe(`${TABLE}\n\nabc`);
    expect(insertAt("x\n\n|abc").out).toBe("x\n\n```excalidraw\n\n```\n\nabc");
  });

  it("at the end of a line: under it, a blank line between", () => {
    expect(insertAt("abc|", TABLE).out).toBe(`abc\n\n${TABLE}\n`);
    expect(insertAt("abc|\ndef", TABLE).out).toBe(`abc\n\n${TABLE}\n\ndef`);
    expect(insertAt("abc|\n\ndef", TABLE).out).toBe(`abc\n\n${TABLE}\n\ndef`);
  });

  it("an empty note: the block on the first line, a line under it", () => {
    expect(insertAt("|", TABLE).out).toBe(`${TABLE}\n`);
  });

  it("the end of the note after Enter", () => {
    expect(insertAt("gardens.\n|").out).toBe("gardens.\n\n```excalidraw\n\n```\n");
    expect(insertAt("gardens.\n\n|").out).toBe("gardens.\n\n```excalidraw\n\n```\n");
    expect(insertAt("gardens.\n|\n").out).toBe("gardens.\n\n```excalidraw\n\n```\n");
  });

  it("spaces alone before the caret go: four would make the block an indented code block", () => {
    expect(insertAt("x\n\n    |\n\ny").out).toBe("x\n\n```excalidraw\n\n```\n\ny");
  });

  it("a fence mid-line closes before the rest of the line", () => {
    const { out } = insertAt("Some |text here", "```\n\n```");
    expect(out).toBe("Some\n\n```\n\n```\n\ntext here");
  });

  it("an empty first line: the line above is that one, not the caret's own", () => {
    expect(insertAt("|\nabc", TABLE).out).toBe(`${TABLE}\n\nabc`);
    expect(insertAt("\n|abc", TABLE).out).toBe(`\n${TABLE}\n\nabc`);
    expect(insertAt("x\n|abc", TABLE).out).toBe(`x\n\n${TABLE}\n\nabc`);
  });

  it("a selection is replaced", () => {
    const doc = "a\n\nreplace me\n\nb";
    const from = doc.indexOf("replace"), to = from + "replace me".length;
    const plan = planBlockInsert(doc, from, to, BLOCK);
    expect(doc.slice(0, plan.from) + plan.insert + doc.slice(plan.to)).toBe("a\n\n```excalidraw\n\n```\n\nb");
  });

  it("blockFrom is where the block starts, after the start of the line under it", () => {
    for (const text of ["abc|def", "|", "Para one.\n|\nPara two.", "Para one.\n\n|\n\nPara two.", "abc|", "abc|\n\ndef", "abc  |", "\n|abc"]) {
      const { out, plan } = insertAt(text, TABLE);
      expect(out.slice(plan.blockFrom, plan.blockFrom + TABLE.length)).toBe(TABLE);
      expect(out[plan.after - 1]).toBe("\n");
      expect(plan.after).toBeLessThanOrEqual(out.length);
    }
  });
});

describe("blockRemoval — a block taken out leaves one blank line, not two", () => {
  const remove = (doc: string, block: string) => {
    const from = doc.indexOf(block);
    const r = blockRemoval(doc, from, from + block.length);
    return doc.slice(0, r.from) + doc.slice(r.to);
  };

  it("between blank lines: one of them goes too", () => {
    expect(remove(`# Table\n\n${TABLE}\n\nAfter the table.\n`, TABLE)).toBe("# Table\n\nAfter the table.\n");
  });

  it("right under text or right over it: only its own lines", () => {
    expect(remove(`Text\n${TABLE}\n\nAfter`, TABLE)).toBe("Text\n\nAfter");
    expect(remove(`Text\n\n${TABLE}\nAfter`, TABLE)).toBe("Text\n\nAfter");
    expect(remove(`Text\n${TABLE}\nAfter`, TABLE)).toBe("Text\nAfter");
  });

  it("under an empty first line", () => {
    expect(remove(`\n${TABLE}\n\nAfter`, TABLE)).toBe("\nAfter");
  });

  it("at the start of the note: the blank line under it goes with it", () => {
    expect(remove(`${TABLE}\n\nAfter`, TABLE)).toBe("After");
    expect(remove(`${TABLE}\nAfter`, TABLE)).toBe("After");
    expect(remove(TABLE, TABLE)).toBe("");
  });

  it("at the end of the note", () => {
    expect(remove(`Before\n\n${TABLE}\n`, TABLE)).toBe("Before\n");
    expect(remove(`Before\n\n${TABLE}`, TABLE)).toBe("Before\n");
    expect(remove(`Before\n${TABLE}`, TABLE)).toBe("Before");
  });
});
