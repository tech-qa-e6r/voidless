import { describe, it, expect } from "vitest";
import { moveColumnInRow, parseTableRow, serializeRow, insertCellInRow, cellSpans } from "../../alt-text-editor/src/tableOps";

describe("parseTableRow / serializeRow round-trip", () => {
  it("parses leading/trailing pipes and trims cells", () => {
    expect(parseTableRow("| a | b | c |")).toEqual(["a", "b", "c"]);
    expect(parseTableRow("a | b")).toEqual(["a", "b"]);
  });

  it("keeps escaped pipes inside a cell (does not split on \\|)", () => {
    expect(parseTableRow("| a \\| b | c |")).toEqual(["a \\| b", "c"]);
  });

  it("serializes back to canonical spacing", () => {
    expect(serializeRow(["a", "b", "c"])).toBe("| a | b | c |");
  });
});

describe("moveColumnInRow", () => {
  it("moves a column one step to the right", () => {
    expect(moveColumnInRow("| a | b | c |", 0, 1)).toBe("| b | a | c |");
  });

  it("moves a column one step to the left", () => {
    expect(moveColumnInRow("| a | b | c |", 2, 1)).toBe("| a | c | b |");
  });

  it("moves the delimiter row alignment tokens with the column", () => {
    // header A|B|C, moving B(left-aligned) left of A must carry :--- with it
    expect(moveColumnInRow("| :--- | ---: | --- |", 1, 0)).toBe("| ---: | :--- | --- |");
  });

  it("preserves escaped pipes in the moved cell", () => {
    expect(moveColumnInRow("| a \\| x | b | c |", 0, 2)).toBe("| b | c | a \\| x |");
  });

  it("supports a multi-step move (drag-style), not just adjacent", () => {
    expect(moveColumnInRow("| a | b | c | d |", 0, 3)).toBe("| b | c | d | a |");
  });

  it("is a no-op when from === to", () => {
    expect(moveColumnInRow("| a | b | c |", 1, 1)).toBe("| a | b | c |");
  });

  it("is a safe no-op when an index is negative", () => {
    expect(moveColumnInRow("| a | b |", -1, 0)).toBe("| a | b |");
    expect(moveColumnInRow("| a | b |", 0, -1)).toBe("| a | b |");
  });

  it("a row too short for the move is filled out to it: its cells stay under their columns", () => {
    // Header A | B | C, the row's last cell left off: A dragged to the end. The row stayed
    // "| a | b |", so "a" sat under B and "b" under C.
    const table = ["| A | B | C |", "| --- | --- | --- |", "| a | b |"];
    expect(table.map((l) => moveColumnInRow(l, 0, 2))).toEqual(["| B | C | A |", "| --- | --- | --- |", "| b |  | a |"]);
    expect(moveColumnInRow("| a | b |", 0, 5)).toBe("| b |  |  |  |  | a |");
    expect(moveColumnInRow("| a |", 2, 0)).toBe("|  | a |  |");
    expect(moveColumnInRow("| only |", 0, 1)).toBe("|  | only |");
    // A short delimiter row gets "---", not an empty cell (that would end the table).
    expect(moveColumnInRow("| --- | :-: |", 0, 2, "---")).toBe("| :-: | --- | --- |");
  });

  it("a short body row of dashes (n/a) is padded with empty cells, not '---'", () => {
    // Header Name | Qty | Note, the row "| - | - |": Name dragged to the end wrote a
    // visible "---" into the Note cell — the row read as a delimiter by its content.
    const table = ["| Name | Qty | Note |", "| --- | --- | --- |", "| - | - |"];
    expect(table.map((l, r) => moveColumnInRow(l, 0, 2, r === 1 ? "---" : ""))).toEqual(
      ["| Qty | Note | Name |", "| --- | --- | --- |", "| - |  | - |"],
    );
  });

  it("keeps empty body cells intact", () => {
    expect(moveColumnInRow("|  | b |  |", 1, 0)).toBe("| b |  |  |");
  });

  it("…but a row that isn't moved, or is longer than the move needs, isn't padded", () => {
    expect(moveColumnInRow("| a |", 1, 1)).toBe("| a |");
    expect(moveColumnInRow("| a | b | c | d |", 0, 1)).toBe("| b | a | c | d |");
  });
});

describe("insertCellInRow — a new column at any position", () => {
  it("inserts at the start, in the middle and past the end", () => {
    expect(insertCellInRow("| a | b |", 0, "")).toBe("|  | a | b |");
    expect(insertCellInRow("| a | b |", 1, "---")).toBe("| a | --- | b |");
    expect(insertCellInRow("| a | b |", 9, "x")).toBe("| a | b | x |");
  });

  it("keeps escaped pipes inside cells", () => {
    expect(insertCellInRow("| [[N\\|A]] | b |", 1, "")).toBe("| [[N\\|A]] |  | b |");
  });
});

describe("cellSpans — where a row's cells sit in the line", () => {
  const slice = (line: string) => cellSpans(line).map((s) => line.slice(s.from, s.to));
  it("matches parseTableRow cell for cell", () => {
    for (const line of ["| a | b |", "|a|b|", "a | b", "| a | b", "| [[N\\|x]] | y |", "|  |  |"]) {
      expect(slice(line).map((c) => c.trim())).toEqual(parseTableRow(line));
    }
  });
  it("gives offsets into the line itself", () => {
    expect(cellSpans("| a | bb |")).toEqual([{ from: 1, to: 4 }, { from: 5, to: 9 }]);
  });
});
