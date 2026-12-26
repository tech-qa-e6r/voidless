import { describe, it, expect } from "vitest";
import { stepCell, stepOpenCell } from "../../alt-text-editor/src/tableOps";

// A 3-column table with two body rows: lines 0 (header), 1 (delimiter), 2 and 3.
const COLS = 3, LAST = 3;
const at = (row: number, col: number) => ({ row, col });

describe("stepCell — moving between table cells", () => {
  it("Tab walks the row, wraps to the next one, and appends a row off the last cell", () => {
    expect(stepCell("right", 2, 0, COLS, LAST, true)).toMatchObject(at(2, 1));
    expect(stepCell("right", 2, 2, COLS, LAST, true)).toMatchObject(at(3, 0));
    expect(stepCell("right", 3, 2, COLS, LAST, true)).toMatchObject({ row: 4, col: 0, insertRow: true });
    expect(stepCell("right", 0, 2, COLS, LAST, true)).toMatchObject(at(2, 0)); // header → first body row
  });

  it("Shift+Tab walks back, through the header, and stops at its first cell", () => {
    expect(stepCell("left", 3, 0, COLS, LAST, true)).toMatchObject(at(2, 2));
    expect(stepCell("left", 2, 0, COLS, LAST, true)).toMatchObject(at(0, 2));
    expect(stepCell("left", 0, 0, COLS, LAST, true)).toMatchObject({ row: 0, col: 0, insertRow: false, exit: null });
  });

  it("Enter goes down and appends off the bottom; ↓ leaves the table there instead", () => {
    expect(stepCell("down", 0, 1, COLS, LAST, true)).toMatchObject(at(2, 1));
    expect(stepCell("down", 3, 1, COLS, LAST, true)).toMatchObject({ row: 4, col: 1, insertRow: true });
    expect(stepCell("down", 3, 1, COLS, LAST, false)).toMatchObject({ row: 3, col: 1, insertRow: false, exit: "down" });
  });

  it("↑ climbs to the header, skipping the delimiter, and leaves the table from there", () => {
    expect(stepCell("up", 3, 1, COLS, LAST, false)).toMatchObject(at(2, 1));
    expect(stepCell("up", 2, 1, COLS, LAST, false)).toMatchObject(at(0, 1));
    expect(stepCell("up", 0, 1, COLS, LAST, false)).toMatchObject({ row: 0, col: 1, exit: "up" });
  });

  it("a header-only table: Enter adds the first row, ↓ leaves", () => {
    expect(stepCell("down", 0, 0, COLS, 1, true)).toMatchObject({ row: 2, col: 0, insertRow: true });
    expect(stepCell("down", 0, 0, COLS, 1, false)).toMatchObject({ exit: "down" });
  });

  it("→ off the very last cell stays put", () => {
    expect(stepCell("right", 3, 2, COLS, LAST, false)).toMatchObject({ row: 3, col: 2, insertRow: false, exit: null });
  });
});

describe("stepOpenCell — stepping over cells that open no editor (checkbox-only)", () => {
  // Columns: Name | Done (checkboxes) | Note. A checkbox cell has no editor, so landing on
  // one closed the cell and left the focus nowhere.
  const boxes = (_row: number, col: number) => col === 1;

  it("Tab, ⇧Tab and → skip a checkbox column", () => {
    expect(stepOpenCell("right", 2, 0, COLS, LAST, true, boxes)).toMatchObject(at(2, 2));
    expect(stepOpenCell("right", 2, 0, COLS, LAST, false, boxes)).toMatchObject(at(2, 2));
    expect(stepOpenCell("left", 2, 2, COLS, LAST, true, boxes)).toMatchObject(at(2, 0));
  });

  it("Enter in the column's header walks down past its boxes and leaves the table — no row added", () => {
    // A header renamed and confirmed appended an empty row each time.
    expect(stepOpenCell("down", 0, 1, COLS, LAST, true, boxes)).toEqual({ row: 0, col: 1, insertRow: false, exit: "down" });
    // ↓ leaves the same way — from the cell it started at, so the caller leaves the table
    // instead of reopening a cell in the last box's row.
    expect(stepOpenCell("down", 0, 1, COLS, LAST, false, boxes)).toEqual({ row: 0, col: 1, insertRow: false, exit: "down" });
  });

  it("Enter straight off the last row still adds one; Tab past trailing boxes too", () => {
    expect(stepOpenCell("down", LAST, 0, COLS, LAST, true, boxes)).toMatchObject({ row: LAST + 1, col: 0, insertRow: true });
    const lastTwo = (_r: number, c: number) => c >= 1;
    expect(stepOpenCell("right", LAST, 0, COLS, LAST, true, lastTwo)).toMatchObject({ row: LAST + 1, col: 0, insertRow: true });
  });

  it("a text cell above boxes: Enter walks past them out of the table, ↓ too", () => {
    const below = (r: number, c: number) => c === 0 && r === LAST;
    expect(stepOpenCell("down", 2, 0, COLS, LAST, true, below)).toEqual({ row: 2, col: 0, insertRow: false, exit: "down" });
    expect(stepOpenCell("down", 2, 0, COLS, LAST, false, below)).toEqual({ row: 2, col: 0, insertRow: false, exit: "down" });
  });

  it("an open cell is stepped to as stepCell does", () => {
    const none = () => false;
    expect(stepOpenCell("right", 2, 0, COLS, LAST, true, none)).toEqual(stepCell("right", 2, 0, COLS, LAST, true));
    expect(stepOpenCell("up", 2, 1, COLS, LAST, false, none)).toEqual(stepCell("up", 2, 1, COLS, LAST, false));
  });

  it("with nowhere open further on, it stays where it started", () => {
    // → from the last text cell into a closing checkbox column on the last row.
    const lastCol = (_r: number, c: number) => c === 2;
    expect(stepOpenCell("right", 3, 1, COLS, LAST, false, lastCol)).toEqual({ row: 3, col: 1, insertRow: false, exit: null });
  });
});
