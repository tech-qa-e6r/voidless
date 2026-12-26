import { describe, it, expect } from "vitest";
import { parseClipboardGrid, pasteGridIntoRows, gridToHtmlTable, parseClipboardColumn, htmlTableRows, tagsAfterHeaderPaste } from "../../alt-text-editor/src/tableOps";

describe("parseClipboardGrid — what a paste into a cell brings", () => {
  it("a spreadsheet range: tabs between cells, a trailing newline", () => {
    expect(parseClipboardGrid("a\tb\r\nc\td\r\n")).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("quoted spreadsheet fields keep their tabs, newlines and doubled quotes", () => {
    expect(parseClipboardGrid('"two\nlines"\t"say ""hi"""\nx\t"a\tb"')).toEqual([["two\nlines", 'say "hi"'], ["x", "a\tb"]]);
  });

  it("a markdown table (a range copied from a table), delimiter row dropped, pipes unescaped", () => {
    expect(parseClipboardGrid("| A | B |\n| --- | --- |\n| 1 | [[N\\|x]] |")).toEqual([["A", "B"], ["1", "[[N|x]]"]]);
  });

  it("plain text is not a grid — even several lines of it", () => {
    expect(parseClipboardGrid("just words")).toBeNull();
    expect(parseClipboardGrid("line one\nline two")).toBeNull();
  });

  it("a tab alone doesn't make a grid: a code line pastes into the one cell", () => {
    // It emptied the cell and spilled "indented" into the next column.
    expect(parseClipboardGrid("\tindented")).toBeNull();
    expect(parseClipboardGrid("a\tb")).toBeNull();
    // Tab-indented code over several lines: rows of different widths.
    expect(parseClipboardGrid("if x:\n\treturn y")).toBeNull();
  });

  it("a quote that doesn't close before a tab or line end is part of the cell (a web table)", () => {
    expect(parseClipboardGrid('"Hi" she said\tb\nc\td', 2)).toEqual([['"Hi" she said', "b"], ["c", "d"]]);
    expect(parseClipboardGrid('"open\tb\nc\td', 2)).toEqual([['"open', "b"], ["c", "d"]]);
    expect(parseClipboardGrid('a\t""\nc\t"d"', 2)).toEqual([["a", ""], ["c", "d"]]);
  });

  it("a web cell's quote that closes some rows down doesn't merge them, when the HTML table has a row per line", () => {
    // Read as one quoted field, the three web rows became one and went into the table so.
    expect(parseClipboardGrid('"Hello\tb\nc\td\nworld"\te', 3)).toEqual([['"Hello', "b"], ["c", "d"], ['world"', "e"]]);
    // A spreadsheet's multi-line cell: its HTML has the one row, the quotes still quote.
    expect(parseClipboardGrid('"two\nlines"\tb\nc\td', 2)).toEqual([["two\nlines", "b"], ["c", "d"]]);
    // Neither read matches the table (text copied around it): the quoted read, as before.
    expect(parseClipboardGrid('Intro\n"a\tb\nc"\td', 4)).toEqual([["Intro"], ["a\tb\nc", "d"]]);
  });

  it("quotes that never close don't make it slow", () => {
    const ms = (fn: () => unknown) => { const t0 = performance.now(); fn(); return performance.now() - t0; };
    for (const text of ['"\n'.repeat(50000), '"a\t'.repeat(50000), '"'.repeat(100000), '""x\n'.repeat(30000), '"' + '\n""'.repeat(30000), '"""x\n'.repeat(30000)]) {
      expect(ms(() => parseClipboardGrid(text, 1))).toBeLessThan(200);
      expect(ms(() => parseClipboardColumn(text, 30000))).toBeLessThan(200);
    }
  });

  it("one row of a spreadsheet is a grid — it comes with an HTML table", () => {
    expect(parseClipboardGrid("a\tb\tc", 1)).toEqual([["a", "b", "c"]]);
    expect(parseClipboardGrid("if x:\n\treturn y", 1)).toEqual([["if x:"], ["", "return y"]]);
  });
});

describe("pasteGridIntoRows — a grid into the table", () => {
  const table = ["| A | B |", "| --- | --- |", "| 1 | 2 |", "| 3 | 4 |"];

  it("overwrites from the cell it starts at", () => {
    expect(pasteGridIntoRows(table, 2, 1, [["x"], ["y"]])).toEqual(["| A | B |", "| --- | --- |", "| 1 | x |", "| 3 | y |"]);
  });

  it("grows the table: columns to the right, rows at the bottom", () => {
    expect(pasteGridIntoRows(table, 3, 1, [["p", "q"], ["r", "s"]])).toEqual([
      "| A | B |  |", "| --- | --- | --- |", "| 1 | 2 |  |", "| 3 | p | q |", "|  | r | s |",
    ]);
  });

  it("from the header, the grid's second row goes to the first body row", () => {
    expect(pasteGridIntoRows(table, 0, 0, [["Name", "Qty"], ["apple", "3"]])).toEqual([
      "| Name | Qty |", "| --- | --- |", "| apple | 3 |", "| 3 | 4 |",
    ]);
  });

  it("line breaks become <br>, pipes are escaped", () => {
    expect(pasteGridIntoRows(table, 2, 0, [["two\nlines", "a|b"]])[2]).toBe("| two<br>lines | a\\|b |");
  });

  it("only the cells pasted over are rewritten: other rows keep their spacing, all their indent", () => {
    // A word pasted over one cell of a list item's table re-spaced every row and took
    // the table out of the item.
    const nested = ["  | Name  | Qty |", "  | ----- | --- |", "  | Alpha | 1   |", "  | Beta  | 2   |"];
    expect(pasteGridIntoRows(nested, 2, 1, [["Z"]])).toEqual(["  | Name  | Qty |", "  | ----- | --- |", "  | Alpha | Z |", "  | Beta  | 2   |"]);
  });

  it("a table that grows keeps its indent, new rows included", () => {
    const nested = ["  | A | B |", "  | --- | --- |", "  | 1 | 2 |"];
    expect(pasteGridIntoRows(nested, 2, 1, [["p", "q"], ["r", "s"]])).toEqual([
      "  | A | B |  |", "  | --- | --- | --- |", "  | 1 | p | q |", "  |  | r | s |",
    ]);
  });

  it("a table without outer pipes in a list item keeps its indent on the first column too", () => {
    const bare = ["  A | B", "  --- | ---", "  1 | 2", "  3 | 4"];
    expect(pasteGridIntoRows(bare, 2, 0, [["Z"]])).toEqual(["  A | B", "  --- | ---", "  Z | 2", "  3 | 4"]);
    expect(pasteGridIntoRows(bare, 2, 0, [["p", "q"], ["r", "s"]])).toEqual(["  A | B", "  --- | ---", "  p | q", "  r | s"]);
  });
});

describe("tagsAfterHeaderPaste — a column renamed by a paste keeps its tags", () => {
  const done = [{ value: "Done", color: "#529e72" }];
  const hi = [{ value: "High", color: "#c25b5b" }];

  it("the renamed column's tags move to its new name, the order kept", () => {
    expect(tagsAfterHeaderPaste({ Status: done, Prio: hi }, "| Name | Status | Prio |", "| Name | State | Prio |"))
      .toEqual({ State: done, Prio: hi });
    expect(Object.keys(tagsAfterHeaderPaste({ Status: done, Prio: hi }, "| Status | Prio |", "| State | Prio |")!)).toEqual(["State", "Prio"]);
  });

  it("two columns swapping names swap their tags", () => {
    expect(tagsAfterHeaderPaste({ Status: done, Prio: hi }, "| Status | Prio |", "| Prio | Status |")).toEqual({ Prio: done, Status: hi });
  });

  it("nothing to move: no config, no column with tags renamed, a name emptied, the table grown", () => {
    expect(tagsAfterHeaderPaste(null, "| A |", "| B |")).toBeNull();
    expect(tagsAfterHeaderPaste({ Status: done }, "| Name | Status |", "| Who | Status |")).toBeNull();
    expect(tagsAfterHeaderPaste({ Status: done }, "| Status |", "|  |")).toBeNull();
    expect(tagsAfterHeaderPaste({ Status: done }, "| Status |", "| Status | New |")).toBeNull();
  });

  it("names are read as the cell shows them: pipes unescaped, a row without outer pipes", () => {
    expect(tagsAfterHeaderPaste({ "a|b": done }, "| a\\|b |", "| c |")).toEqual({ c: done });
    expect(tagsAfterHeaderPaste({ Status: done }, "  Name | Status", "  Name | State")).toEqual({ State: done });
  });
});

describe("gridToHtmlTable — what a copied range gives a spreadsheet", () => {
  it("one <td> per cell, one <tr> per row", () => {
    expect(gridToHtmlTable([["a", "b"], ["1", ""]])).toBe('<meta charset="utf-8"><table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td></td></tr></table>');
  });

  it("source text as is: pipes unescaped, markup escaped, <br> stays a line break", () => {
    expect(gridToHtmlTable([["a\\|b", "![[img.png]] & <x>", "two<br/>lines"]])).toBe(
      '<meta charset="utf-8"><table><tr><td>a|b</td><td>![[img.png]] &amp; &lt;x&gt;</td><td>two<br>lines</td></tr></table>',
    );
  });
});

describe("parseClipboardColumn — one column from a spreadsheet", () => {
  // Excel, Numbers and Google Sheets write a column as a line per cell, no tab: it went
  // into the one cell as "a<br>b<br>c". Their HTML holds the range as a table.
  it("a line per cell, as many as the HTML table's rows", () => {
    expect(parseClipboardColumn("a\nb\nc", 3)).toEqual([["a"], ["b"], ["c"]]);
    expect(parseClipboardColumn("a\r\nb\r\n\r\nd\r\n", 4)).toEqual([["a"], ["b"], [""], ["d"]]);
    expect(parseClipboardColumn('"two\nlines"\nx', 2)).toEqual([["two\nlines"], ["x"]]);
  });

  it("empty cells at the bottom are rows too", () => {
    expect(parseClipboardColumn("a\nb\n\n", 3)).toEqual([["a"], ["b"], [""]]);
    expect(parseClipboardColumn("a\r\n\r\n\r\n", 3)).toEqual([["a"], [""], [""]]);
    // Written with no line break after the last cell, one at the end is an empty last cell.
    expect(parseClipboardColumn("a\nb\n", 3)).toEqual([["a"], ["b"], [""]]);
    expect(parseClipboardColumn("a\nb\n", 2)).toEqual([["a"], ["b"]]);
  });

  it("a web page's table: a quote that doesn't close at a line end is a character", () => {
    // Its text isn't spreadsheet-quoted: the cell lost the quotes around "Hello", and an
    // unclosed quote swallowed the lines after it (the paste fell back to one cell).
    expect(parseClipboardColumn('"Hello" she said\nnext', 2)).toEqual([['"Hello" she said'], ["next"]]);
    expect(parseClipboardColumn('"Hello\nnext\nthird', 3)).toEqual([['"Hello'], ["next"], ["third"]]);
    expect(parseClipboardColumn('5" screen\n"7\n"8" x', 3)).toEqual([['5" screen'], ['"7'], ['"8" x']]);
    // A spreadsheet's quoted cell still is one.
    expect(parseClipboardColumn('"""Hello"" she said"\nnext', 2)).toEqual([['"Hello" she said'], ["next"]]);
  });

  it("a web cell's quote that closes some lines down: a line per HTML row, quotes kept", () => {
    // Read as one quoted field, the three cells were one and the paste fell back to one cell.
    expect(parseClipboardColumn('"Hello\nnext\nworld"', 3)).toEqual([['"Hello'], ["next"], ['world"']]);
    expect(parseClipboardColumn('"Hello\nnext\nworld"\n\n', 4)).toEqual([['"Hello'], ["next"], ['world"'], [""]]);
    // The HTML has one row for a spreadsheet's two-line cell: still that cell.
    expect(parseClipboardColumn('"two\nlines"\nx', 2)).toEqual([["two\nlines"], ["x"]]);
  });

  it("not text copied around a table, one cell, a range with tabs or no table at all", () => {
    expect(parseClipboardColumn("Intro paragraph\na\nb", 2)).toBeNull();
    expect(parseClipboardColumn("a", 1)).toBeNull();
    expect(parseClipboardColumn("a\tb\nc\td", 2)).toBeNull(); // parseClipboardGrid's
    expect(parseClipboardColumn("line one\nline two", 0)).toBeNull();
  });
});

describe("htmlTableRows — the table a spreadsheet puts on the clipboard", () => {
  it("counts the rows of a table, 0 without one", () => {
    expect(htmlTableRows('<meta charset="utf-8"><google-sheets-html-origin><table dir="ltr"><tbody><tr style="height:21px"><td>a</td></tr><tr><td>b</td></tr></tbody></table>')).toBe(2);
    expect(htmlTableRows("<TABLE><TR><TD>a</TD></TR></TABLE>")).toBe(1);
    expect(htmlTableRows("<p>a</p><p>b</p>")).toBe(0);
    expect(htmlTableRows("<track><tr>")).toBe(0);
    expect(htmlTableRows("")).toBe(0);
  });
});
