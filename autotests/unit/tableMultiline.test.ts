import { describe, it, expect } from "vitest";
import {
  cellToEditText,
  editTextToCell,
  landedEditOffset,
  parseCellLines,
  toggleCellCheckbox,
  listContinuation,
} from "../../alt-text-editor/src/tableOps";

describe("cellToEditText / editTextToCell", () => {
  it("converts <br> variants to newlines and back", () => {
    expect(cellToEditText("a<br>b<BR/>c<br />d")).toBe("a\nb\nc\nd");
    expect(editTextToCell("a\nb\nc")).toBe("a<br>b<br>c");
  });

  it("roundtrips", () => {
    const raw = "строка 1<br>- пункт<br>- [x] сделано";
    expect(editTextToCell(cellToEditText(raw))).toBe(raw);
  });

  it("normalizes CRLF and trims edges (a row is a single doc line)", () => {
    expect(editTextToCell("a\r\nb\r")).toBe("a<br>b");
    expect(editTextToCell("\n\na\nb\n\n")).toBe("a<br>b");
  });

  it("plain single-line text passes through", () => {
    expect(cellToEditText("hello")).toBe("hello");
    expect(editTextToCell("hello")).toBe("hello");
  });
});

describe("landedEditOffset", () => {
  // A cell landed as the window went opens again with the caret where it was.
  it("keeps the caret in plain text", () => {
    expect(landedEditOffset("Betaabc", 7)).toBe(7);
    expect(landedEditOffset("Betaabc", 2)).toBe(2);
    expect(landedEditOffset("a\nb", 2)).toBe(2);
  });

  it("moves back over blanks trimmed off the start, stops at the end of what's kept", () => {
    expect(landedEditOffset("  Beta", 4)).toBe(2);
    expect(landedEditOffset("  Beta", 1)).toBe(0);
    expect(landedEditOffset("Beta  ", 6)).toBe(4);
    expect(landedEditOffset("Beta\n\n", 6)).toBe(4);
    expect(landedEditOffset("Be  ta", 3)).toBe(3);
  });

  it("counts a typed <br> as the line break it comes back as", () => {
    expect(landedEditOffset("a<br>b", 6)).toBe(3);
    expect(cellToEditText(editTextToCell("a<br>b"))).toBe("a\nb");
  });
});

describe("parseCellLines", () => {
  it("classifies text, bullets and checkboxes", () => {
    expect(parseCellLines("text<br>- item<br>- [ ] todo<br>- [x] done")).toEqual([
      { kind: "text", content: "text" },
      { kind: "bullet", content: "item" },
      { kind: "check", checked: false, content: "todo" },
      { kind: "check", checked: true, content: "done" },
    ]);
  });

  it("single plain line stays one text line", () => {
    expect(parseCellLines("просто текст")).toEqual([{ kind: "text", content: "просто текст" }]);
  });

  it("a dash without space is plain text", () => {
    expect(parseCellLines("-нет")).toEqual([{ kind: "text", content: "-нет" }]);
  });
});

describe("toggleCellCheckbox", () => {
  const raw = "заголовок<br>- [ ] раз<br>- [x] два";

  it("checks an unchecked line", () => {
    expect(toggleCellCheckbox(raw, 1)).toBe("заголовок<br>- [x] раз<br>- [x] два");
  });

  it("unchecks a checked line", () => {
    expect(toggleCellCheckbox(raw, 2)).toBe("заголовок<br>- [ ] раз<br>- [ ] два");
  });

  it("no-op on non-checkbox lines and out-of-range", () => {
    expect(toggleCellCheckbox(raw, 0)).toBe(raw);
    expect(toggleCellCheckbox(raw, 9)).toBe(raw);
  });
});

describe("row round-trip with <br> cells", () => {
  it("<br> survives parseTableRow/serializeRow (no pipes involved)", async () => {
    const { parseTableRow, serializeRow } = await import("../../alt-text-editor/src/tableOps");
    const cells = parseTableRow("| a<br>- [ ] b | c |");
    expect(cells).toEqual(["a<br>- [ ] b", "c"]);
    expect(serializeRow(cells)).toBe("| a<br>- [ ] b | c |");
  });
});

describe("listContinuation", () => {
  it("continues checkboxes, bullets, and nothing for text", () => {
    expect(listContinuation("- [x] сделано")).toBe("- [ ] ");
    expect(listContinuation("- пункт")).toBe("- ");
    expect(listContinuation("обычный текст")).toBe("");
  });

  it("carries a numbered list on to the next number", () => {
    expect(listContinuation("1. первый")).toBe("2. ");
    expect(listContinuation("9. девятый")).toBe("10. ");
    expect(listContinuation("3) со скобкой")).toBe("4) ");
  });

  it("leaves a bare number alone — it isn't a list", () => {
    expect(listContinuation("2026 год")).toBe("");
    expect(listContinuation("12")).toBe("");
  });
});
