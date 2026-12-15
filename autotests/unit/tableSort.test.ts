import { describe, it, expect, afterEach } from "vitest";
import { buildEmptyRow } from "../../alt-text-editor/src/livePreview";
import { applyLangSetting } from "../../alt-text-editor/src/i18n";
import { sortTableRows, fillTableColumn, setCellInRow, parseTableRow, isCheckboxColumn, setCheckboxColumn, parseCellNumber, parseCellDate, isMonthFirstColumn, isCommaThousandsColumn, renameColumnValues, type ColOption } from "../../alt-text-editor/src/tableOps";

const rows = (...cells: string[][]) => cells.map((c) => "| " + c.join(" | ") + " |");
const col = (lines: string[], i: number) => lines.map((l) => parseTableRow(l)[i]);

describe("sortTableRows — plain values", () => {
  it("sorts text alphabetically both ways", () => {
    const r = rows(["Beta", "1"], ["alpha", "2"], ["Gamma", "3"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["alpha", "Beta", "Gamma"]);
    expect(col(sortTableRows(r, 0, "desc"), 0)).toEqual(["Gamma", "Beta", "alpha"]);
  });

  it("sorts numbers numerically, not as text", () => {
    const r = rows(["a", "10"], ["b", "9"], ["c", "100"]);
    expect(col(sortTableRows(r, 1, "asc"), 1)).toEqual(["9", "10", "100"]);
  });

  it("reads decimals with a comma and a percent sign", () => {
    const r = rows(["a", "12,5%"], ["b", "3%"], ["c", "100%"]);
    expect(col(sortTableRows(r, 1, "asc"), 1)).toEqual(["3%", "12,5%", "100%"]);
  });

  it("keeps empty cells last in both directions", () => {
    const r = rows(["b"], [""], ["a"], ["   "]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["a", "b", "", ""]);
    expect(col(sortTableRows(r, 0, "desc"), 0)).toEqual(["b", "a", "", ""]);
  });

  it("sorts ISO dates chronologically as plain text", () => {
    const r = rows(["2026-01-09"], ["2025-12-31"], ["2026-01-10"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["2025-12-31", "2026-01-09", "2026-01-10"]);
  });

  it("puts unchecked boxes before checked ones", () => {
    const r = rows(["- [x] done"], ["- [ ] todo"], ["- [x] also"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)[0]).toBe("- [ ] todo");
  });

  it("ignores markdown wrappers and wikilink brackets when comparing", () => {
    const r = rows(["**Beta**"], ["[[Alpha]]"], ["`gamma`"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["[[Alpha]]", "**Beta**", "`gamma`"]);
  });

  // An alias pipe inside a table cell has to be escaped, or it would end the cell.
  it("sorts a wikilink by its alias when one is given", () => {
    const r = rows(["[[note-z\\|Alpha]]"], ["[[note-a\\|Beta]]"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["[[note-z\\|Alpha]]", "[[note-a\\|Beta]]"]);
  });
});

describe("sortTableRows — configured options", () => {
  const options: ColOption[] = [
    { value: "todo", color: "#a46500" },
    { value: "doing", color: "#3a7" },
    { value: "done", color: "#37a" },
  ];

  it("follows the option order, not the alphabet", () => {
    const r = rows(["done"], ["todo"], ["doing"]);
    expect(col(sortTableRows(r, 0, "asc", options), 0)).toEqual(["todo", "doing", "done"]);
    expect(col(sortTableRows(r, 0, "desc", options), 0)).toEqual(["done", "doing", "todo"]);
  });

  it("matches an option regardless of case", () => {
    const r = rows(["DONE"], ["Todo"]);
    expect(col(sortTableRows(r, 0, "asc", options), 0)).toEqual(["Todo", "DONE"]);
  });

  it("puts values that aren't options after all of them, still sorted", () => {
    const r = rows(["zebra"], ["done"], ["apple"], ["todo"]);
    expect(col(sortTableRows(r, 0, "asc", options), 0)).toEqual(["todo", "done", "apple", "zebra"]);
  });

  it("keeps empties last even with options", () => {
    const r = rows(["done"], [""], ["todo"]);
    expect(col(sortTableRows(r, 0, "asc", options), 0)).toEqual(["todo", "done", ""]);
  });

  it("matches a tag with _ * ~ = or ` in it as it's written (the plain text drops them)", () => {
    const tags: ColOption[] = [{ value: "todo", color: "#a46500" }, { value: "in_progress", color: "#3a7" }, { value: "done", color: "#37a" }];
    const r = ["| done |", "| in_progress |", "| todo |", "| in_progress |"];
    expect(sortTableRows(r, 0, "asc", tags)).toEqual(["| todo |", "| in_progress |", "| in_progress |", "| done |"]);
    const v: ColOption[] = [{ value: "v2_final", color: "#a46500" }, { value: "a*b", color: "#3a7" }];
    expect(col(sortTableRows(rows(["a*b"], ["zz"], ["v2_final"]), 0, "asc", v), 0)).toEqual(["v2_final", "a*b", "zz"]);
  });

  it("…and still by its plain text: a bold \"**done**\" is the option \"done\"", () => {
    expect(col(sortTableRows(rows(["**done**"], ["todo"]), 0, "asc", options), 0)).toEqual(["todo", "**done**"]);
  });
});

describe("sortTableRows — safety", () => {
  it("returns the rows verbatim, without reformatting spacing", () => {
    const r = ["|b|x|", "|   a   |   y   |"];
    expect(sortTableRows(r, 0, "asc")).toEqual(["|   a   |   y   |", "|b|x|"]);
  });

  it("is stable: tied rows keep their original order", () => {
    const r = rows(["same", "first"], ["same", "second"], ["same", "third"]);
    expect(col(sortTableRows(r, 0, "asc"), 1)).toEqual(["first", "second", "third"]);
  });

  it("treats a missing column as empty rather than dropping the row", () => {
    const r = ["| a | b |", "| c |"];
    expect(sortTableRows(r, 1, "asc")).toHaveLength(2);
    expect(sortTableRows(r, 1, "asc")[1]).toBe("| c |");
  });

  it("leaves an escaped pipe intact", () => {
    const r = rows(["b\\|2"], ["a\\|1"]);
    expect(sortTableRows(r, 0, "asc")[0]).toBe("| a\\|1 |");
  });
});

describe("fillTableColumn / setCellInRow", () => {
  it("sets one column across every row", () => {
    const r = rows(["a", "x"], ["b", "y"]);
    expect(col(fillTableColumn(r, 1, "done"), 1)).toEqual(["done", "done"]);
  });

  it("clears a column with an empty value", () => {
    const r = rows(["a", "x"], ["b", "y"]);
    expect(col(fillTableColumn(r, 1, ""), 1)).toEqual(["", ""]);
  });

  it("pads a short row up to the target column", () => {
    expect(setCellInRow("| a |", 2, "z")).toBe("| a |  | z |");
  });

  it("re-escapes a pipe inside the value and leaves other cells escaped", () => {
    expect(setCellInRow("| a\\|1 | b |", 1, "c|d")).toBe("| a\\|1 | c\\|d |");
  });
});

describe("checkbox columns", () => {
  it("detects a column whose cells are all checkboxes", () => {
    const r = rows(["a", "- [ ] one"], ["b", "- [x] two"]);
    expect(isCheckboxColumn(r, 1)).toBe(true);
    expect(isCheckboxColumn(r, 0)).toBe(false);
  });

  it("ignores blank cells when deciding, but not an all-blank column", () => {
    expect(isCheckboxColumn(rows(["- [ ] one"], [""]), 0)).toBe(true);
    expect(isCheckboxColumn(rows([""], [""]), 0)).toBe(false);
  });

  it("turns a text column into checkboxes, keeping the text", () => {
    const r = rows(["a", "buy milk"], ["b", "call back"]);
    expect(col(setCheckboxColumn(r, 1, true), 1)).toEqual(["- [ ] buy milk", "- [ ] call back"]);
  });

  it("gives an empty cell an empty box to tick", () => {
    expect(col(setCheckboxColumn(rows(["x", ""]), 1, true), 1)).toEqual(["- [ ]"]);
  });

  it("keeps a ticked box ticked when re-applied", () => {
    const r = rows(["- [x] done"], ["- [ ] not"]);
    expect(col(setCheckboxColumn(r, 0, true), 0)).toEqual(["- [x] done", "- [ ] not"]);
  });

  it("promotes a bullet to a checkbox rather than nesting one", () => {
    expect(col(setCheckboxColumn(rows(["- item"]), 0, true), 0)).toEqual(["- [ ] item"]);
  });

  it("boxes every line of a multi-line cell", () => {
    expect(col(setCheckboxColumn(rows(["one<br>two"]), 0, true), 0)).toEqual(["- [ ] one<br>- [ ] two"]);
  });

  it("turning it off keeps the text and drops the boxes", () => {
    const r = rows(["- [x] done"], ["- [ ] todo"]);
    expect(col(setCheckboxColumn(r, 0, false), 0)).toEqual(["done", "todo"]);
  });

  it("turning it off empties a box that held nothing", () => {
    expect(col(setCheckboxColumn(rows(["- [ ]"]), 0, false), 0)).toEqual([""]);
  });

  it("leaves the other columns alone, escaped pipes included", () => {
    const r = rows(["a\\|1", "x"], ["b", "y"]);
    const out = setCheckboxColumn(r, 1, true);
    expect(col(out, 0)).toEqual(["a\\|1", "b"]);
    expect(col(out, 1)).toEqual(["- [ ] x", "- [ ] y"]);
  });
});

describe("a row added under a checkbox column", () => {
  it("starts with an empty box in those columns only", () => {
    expect(buildEmptyRow(3, [false, true, false])).toBe("|  | - [ ] |  |");
  });

  it("is blank throughout when no column is checkboxes", () => {
    expect(buildEmptyRow(3)).toBe("|  |  |  |");
  });

  it("the box it writes reads back as a checkbox column", () => {
    const added = buildEmptyRow(2, [false, true]);
    expect(isCheckboxColumn(["| a | - [x] done |", added], 1)).toBe(true);
  });
});

describe("escaped pipes survive the bulk column ops", () => {
  const row = String.raw`| [[Note\|alias]] | x |`;

  it("stays escaped exactly once through checkbox on and off", () => {
    const on = setCheckboxColumn([row], 0, true);
    expect(on).toEqual([String.raw`| - [ ] [[Note\|alias]] | x |`]);
    expect(setCheckboxColumn(on, 0, false)).toEqual([row]);
  });

  it("doesn't accumulate backslashes over repeated cycles", () => {
    let rows = [row];
    for (let i = 0; i < 3; i++) {
      rows = setCheckboxColumn(rows, 0, true);
      rows = setCheckboxColumn(rows, 0, false);
    }
    expect(rows).toEqual([row]);
  });

  it("leaves a pipe in a column that is only being filled", () => {
    expect(fillTableColumn([row], 1, "done")).toEqual([String.raw`| [[Note\|alias]] | done |`]);
  });
});

describe("sortTableRows — dates the way people write them", () => {
  it("orders the app's own Insert Date format (DD/MM/YYYY) by day, not as text", () => {
    const r = rows(["28/09/2026"], ["01/10/2026"], ["15/09/2026"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["15/09/2026", "28/09/2026", "01/10/2026"]);
    expect(col(sortTableRows(r, 0, "desc"), 0)).toEqual(["01/10/2026", "28/09/2026", "15/09/2026"]);
  });

  it("mixes dotted, spaced ({{dateRU}}) and ISO dates in one order", () => {
    const r = rows(["01.10.2026"], ["28 09 2026"], ["2026-09-15"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["2026-09-15", "28 09 2026", "01.10.2026"]);
  });

  it("takes the time into account", () => {
    const r = rows(["28/09/2026 18:30"], ["28/09/2026 09:05"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["28/09/2026 09:05", "28/09/2026 18:30"]);
  });

  it("reads a US column month-first once a date in it can only be that", () => {
    const r = rows(["09/28/2026"], ["10/01/2026"], ["09/15/2026"]);
    expect(isMonthFirstColumn(["09/28/2026", "10/01/2026"])).toBe(true);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["09/15/2026", "09/28/2026", "10/01/2026"]);
  });

  it("two-digit years, but a version number stays text", () => {
    expect(parseCellDate("01.10.25")! < parseCellDate("28.09.26")!).toBe(true);
    expect(parseCellDate("2.10.15")).toBeNull();
    expect(parseCellDate("31.13.2026")).toBeNull();
  });
});

describe("parseCellNumber — numbers the way people write them", () => {
  it("space thousands, the Russian way", () => {
    expect(parseCellNumber("1 234")).toBe(1234);
    expect(parseCellNumber("1\u00a0234,5")).toBe(1234.5);
    const r = rows(["1 234"], ["999"], ["12 500"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["999", "1 234", "12 500"]);
  });

  it("comma thousands with a decimal point, the English way — a lone comma stays decimal", () => {
    expect(parseCellNumber("1,234.5")).toBe(1234.5);
    expect(parseCellNumber("1,5")).toBe(1.5);
  });

  it("currency, percent and signs", () => {
    expect(parseCellNumber("$12")).toBe(12);
    expect(parseCellNumber("12 ₽")).toBe(12);
    expect(parseCellNumber("15 %")).toBe(15);
    expect(parseCellNumber("-1 234")).toBe(-1234);
    expect(parseCellNumber("−5")).toBe(-5);
    expect(parseCellNumber("+7")).toBe(7);
  });

  it("anything else is not a number", () => {
    expect(parseCellNumber("12a")).toBeNull();
    expect(parseCellNumber("1 23")).toBeNull();
    expect(parseCellNumber("")).toBeNull();
  });

  it("several comma groups are thousands; one is, when the column says so", () => {
    expect(parseCellNumber("1,234,567")).toBe(1234567);
    expect(parseCellNumber("$1,200")).toBe(1.2);
    expect(parseCellNumber("$1,200", true)).toBe(1200);
    expect(parseCellNumber("-15,000", true)).toBe(-15000);
    expect(parseCellNumber("0,125", true)).toBe(0.125);
    expect(parseCellNumber("1,5", true)).toBe(1.5);
  });
});

describe("isCommaThousandsColumn — '1,200' is twelve hundred or one point two", () => {
  it("English prices: a three-digit comma group and no decimal comma", () => {
    expect(isCommaThousandsColumn(["$1,200", "$950", "$15,000", "$80"])).toBe(true);
    expect(isCommaThousandsColumn(["1,234,567", "12"])).toBe(true);
    expect(isCommaThousandsColumn(["1,234.50", "99.90"])).toBe(true);
  });

  it("a decimal comma of another length anywhere says the comma is decimal", () => {
    expect(isCommaThousandsColumn(["1,200", "1,5"])).toBe(false);
    expect(isCommaThousandsColumn(["1,200", "0,125"])).toBe(false);
    expect(isCommaThousandsColumn(["1,200", "1 234,25"])).toBe(false);
    expect(isCommaThousandsColumn(["12", "7", "text"])).toBe(false);
  });

  it("sorting: $1,200 after $950, not before $80", () => {
    const r = rows(["$1,200"], ["$950"], ["$15,000"], ["$80"]);
    expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["$80", "$950", "$1,200", "$15,000"]);
    // A Russian column keeps its decimal comma.
    const ru = rows(["1,25"], ["1,200"], ["2"]);
    expect(col(sortTableRows(ru, 0, "asc"), 0)).toEqual(["1,200", "1,25", "2"]);
  });

  it("a lone group among whole numbers: the interface language decides", () => {
    // Weights in kg: 1,250 is 1.25 the Russian way, 1250 the English way.
    expect(isCommaThousandsColumn(["1,250", "2", "10"], true)).toBe(false);
    expect(isCommaThousandsColumn(["1,250", "2", "10"], false)).toBe(true);
    expect(isCommaThousandsColumn(["15,000", "80"], false)).toBe(true);
  });

  it("…but several groups, a dot after them or a currency are thousands in either language", () => {
    expect(isCommaThousandsColumn(["1,234,567", "12"], true)).toBe(true);
    expect(isCommaThousandsColumn(["1,234.50", "99"], true)).toBe(true);
    expect(isCommaThousandsColumn(["$1,200", "$80"], true)).toBe(true);
    expect(isCommaThousandsColumn(["1,200 ₽", "80 ₽"], true)).toBe(true);
    expect(isCommaThousandsColumn(["€1,250", "2"], true)).toBe(true);
    // A decimal comma of another length still says decimal, currency or not.
    expect(isCommaThousandsColumn(["$1,200", "$1,5"], false)).toBe(false);
  });

  describe("with the Russian interface", () => {
    afterEach(() => applyLangSetting("en", undefined));
    it("1,250 kg sorts as 1.25, between 1 and 2", () => {
      applyLangSetting("ru", undefined);
      const r = rows(["1,250"], ["2"], ["10"], ["1"]);
      expect(col(sortTableRows(r, 0, "asc"), 0)).toEqual(["1", "1,250", "2", "10"]);
      // Prices are still thousands.
      expect(col(sortTableRows(rows(["$1,200"], ["$950"]), 0, "asc"), 0)).toEqual(["$950", "$1,200"]);
    });
  });
});

describe("renameColumnValues — a tag renamed in the column window", () => {
  it("rewrites the cells that held the old name, only in that column", () => {
    const r = rows(["a", "doing"], ["doing", "done"], ["c", "todo"]);
    expect(col(renameColumnValues(r, 1, new Map([["doing", "in progress"]])), 1)).toEqual(["in progress", "done", "todo"]);
    expect(col(renameColumnValues(r, 1, new Map([["doing", "in progress"]])), 0)).toEqual(["a", "doing", "c"]);
  });

  it("two tags can swap names", () => {
    const r = rows(["todo"], ["done"]);
    expect(col(renameColumnValues(r, 0, new Map([["todo", "done"], ["done", "todo"]])), 0)).toEqual(["done", "todo"]);
  });

  it("rows it doesn't touch come back as they were", () => {
    const hand = "|   a   |  x  |";
    expect(renameColumnValues([hand], 1, new Map([["y", "z"]]))[0]).toBe(hand);
    expect(renameColumnValues([hand], 1, new Map())[0]).toBe(hand);
  });
});
