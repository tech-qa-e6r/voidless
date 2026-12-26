import { describe, it, expect } from "vitest";
import { Text } from "@codemirror/state";
import { renumberChanges, nextNumber, nextSiblingLine, type NumberingEdit } from "../../alt-text-editor/src/listNumbering";

/** `lines` after the marker fixes for `edit` (line numbers 1-based, as in the editor). */
function fix(lines: string[], edit: NumberingEdit): string[] {
  const doc = Text.of(lines);
  let out = doc.toString();
  for (const c of renumberChanges(doc, edit).sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out.split("\n");
}

describe("nextNumber", () => {
  it("counts on the last part, keeping the outline", () => {
    expect(nextNumber("2.")).toBe("3.");
    expect(nextNumber("9.")).toBe("10.");
    expect(nextNumber("1.2.")).toBe("1.3.");
  });
});

describe("renumberChanges — an item indented with Tab", () => {
  it("starts its sublist at 1, and the list it left closes the gap", () => {
    // Tab on "3. c" of 1–4: c is now under b.
    expect(fix(["1. a", "2. b", "  3. c", "4. d"], { touched: [3], followers: [4] }))
      .toEqual(["1. a", "2. b", "  1. c", "3. d"]);
  });

  it("joins the end of a sublist that's already there", () => {
    expect(fix(["1. a", "  1. x", "  2. y", "  2. b", "3. c"], { touched: [4], followers: [5] }))
      .toEqual(["1. a", "  1. x", "  2. y", "  3. b", "2. c"]);
  });

  it("continues outline numbering in an outline-numbered list", () => {
    expect(fix(["1. a", "  1.1. b", "  1.2. c"], { touched: [3] }))
      .toEqual(["1. a", "  1.1. b", "  1.2. c"]);
    expect(fix(["1. a", "2. b", "  3. c"], { touched: [3] })).toEqual(["1. a", "2. b", "  1. c"]);
    expect(fix(["1. a", "  1.1. x", "2. b", "  3. c"], { touched: [4] }))
      .toEqual(["1. a", "  1.1. x", "2. b", "  2.1. c"]);
  });
});

describe("renumberChanges — an item dedented (⇧Tab, or Enter on an empty one)", () => {
  it("takes the number after its old parent; its old siblings below start its own sublist", () => {
    // ⇧Tab on "2. y": z, below it, now belongs to y.
    expect(fix(["1. a", "  1. x", "2. y", "  3. z", "2. b"], { touched: [3], followers: [4] }))
      .toEqual(["1. a", "  1. x", "2. y", "  1. z", "3. b"]);
  });

  it("an empty item left at the end of a sublist continues its parent's list", () => {
    expect(fix(["1. a", "2. b", "  1. x", "1. "], { touched: [4] }))
      .toEqual(["1. a", "2. b", "  1. x", "3. "]);
  });
});

describe("renumberChanges — an item added in the middle", () => {
  it("pushes the ones after it on", () => {
    expect(fix(["1. a", "2. new", "2. b", "3. c"], { touched: [2] }))
      .toEqual(["1. a", "2. new", "3. b", "4. c"]);
  });

  it("keeps the start of a list that doesn't begin at 1", () => {
    expect(fix(["5. a", "6. new", "6. b"], { touched: [2] })).toEqual(["5. a", "6. new", "7. b"]);
  });

  it("goes on past an item's own sublist and a blank line, as the labels do", () => {
    expect(fix(["1. a", "2. new", "  1. sub", "", "2. b"], { touched: [2] }))
      .toEqual(["1. a", "2. new", "  1. sub", "", "3. b"]);
  });

  it("leaves another list, past a line of text, alone", () => {
    expect(fix(["1. a", "2. new", "2. b", "text", "7. other", "7. other"], { touched: [2] }))
      .toEqual(["1. a", "2. new", "3. b", "text", "7. other", "7. other"]);
  });

  it("keeps a top-level list's start when its first item moved away", () => {
    expect(fix(["  1. a", "2. b", "3. c"], { touched: [1], followers: [2], startFor: new Map([[2, "1."]]) }))
      .toEqual(["  1. a", "1. b", "2. c"]);
  });

  it("doesn't touch bullets or checkboxes' marks", () => {
    expect(fix(["- a", "  1. [ ] x", "  1. [ ] y"], { touched: [3] }))
      .toEqual(["- a", "  1. [ ] x", "  2. [ ] y"]);
  });
});

describe("nextSiblingLine", () => {
  it("skips children and stops where the level ends", () => {
    const doc = Text.of(["1. a", "  1. x", "  text", "2. b", "c"]);
    expect(nextSiblingLine(doc, 1, 0)).toBe(4);
    expect(nextSiblingLine(doc, 2, 2)).toBe(null);
    expect(nextSiblingLine(doc, 4, 0)).toBe(null);
  });
});
