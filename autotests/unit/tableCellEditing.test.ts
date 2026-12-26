import { describe, it, expect } from "vitest";
import {
  editedColumnWidth,
  tagMenuAnchorY,
  keyBelongsToCellRange,
  setCellText,
  rowIndent,
  cellLinkChoices,
  caretInStoredCell,
} from "../../alt-text-editor/src/tableOps";
import { EditorState } from "@codemirror/state";
import { changedSlice } from "../../alt-text-editor/src/editorUtils";
import { mapOpenCellPlace, awayCellPlace, mapAwayCell, awayCellTarget, serializeTableConfig, renameConfigKey } from "../../alt-text-editor/src/livePreview";

describe("mapOpenCellPlace — an open cell's table through the note's edits", () => {
  const TABLE = "| Name | Note |\n| --- | --- |\n| Alpha | one |\n";
  const place = (doc: string, edit: (s: EditorState) => { from: number; to?: number; insert?: string }, at: number) => {
    const state = EditorState.create({ doc });
    return mapOpenCellPlace(state.update({ changes: edit(state) }).changes, at);
  };

  it("another note swapped in whole loses the place — even one with the same table on top", () => {
    // loadFileIntoEditor's dispatch: { from: 0, to: length, insert }. A plain mapPos kept 0,
    // where the new note's own table stood, and the cell was written into it.
    expect(place(`${TABLE}\nA body\n`, (s) => ({ from: 0, to: s.doc.length, insert: `${TABLE}\nB body\n` }), 0)).toBe(-1);
    expect(place(`# A\n\n${TABLE}`, (s) => ({ from: 0, to: s.doc.length, insert: `# B\n\n${TABLE}` }), 5)).toBe(-1);
  });

  it("a table rewritten from its top loses it", () => {
    expect(place(`x\n${TABLE}`, () => ({ from: 2, to: 16, insert: "| Name | Notes |" }), 2)).toBe(-1);
    expect(place(`x\n${TABLE}`, () => ({ from: 0, to: 5, insert: "" }), 2)).toBe(-1);
  });

  it("text added or removed above, or a row edited, carries it", () => {
    expect(place(TABLE, () => ({ from: 0, insert: "new\n" }), 0)).toBe(4); // a line typed above
    expect(place(`a\n\n${TABLE}`, () => ({ from: 1, to: 3, insert: "" }), 3)).toBe(1); // the gap above deleted
    expect(place(`x\n${TABLE}`, (s) => ({ from: s.doc.line(4).from + 2, to: s.doc.line(4).from + 7, insert: "Beta" }), 2)).toBe(2);
  });

  it("a lost place stays lost", () => {
    expect(place(TABLE, () => ({ from: 0, insert: "x" }), -1)).toBe(-1);
  });
});

describe("away cells — a cell landed as the window went (⌘Tab), opened again as it comes back", () => {
  // The cell (rowLineIdx, colIndex) of the table at line `headerNo` as the blur leaves it;
  // the note then changes to `next` the way a sync lands (handleExternalChange: the changed
  // slice only), and the cell opens again — where, and in which row.
  const away = (doc: string, headerNo: number, rowLineIdx: number, colIndex: number, next: (doc: string) => string) => {
    const before = EditorState.create({ doc });
    const place = awayCellPlace(before, before.doc.line(headerNo).from, rowLineIdx, colIndex, null);
    if (!place) return { at: null, row: null };
    const tr = before.update({ changes: changedSlice(doc, next(doc)) });
    const at = awayCellTarget(tr.state, mapAwayCell(place, tr.changes));
    const row = at ? tr.state.doc.line(tr.state.doc.lineAt(at.headerFrom).number + at.rowLineIdx).text : null;
    return { at, row };
  };
  const TABLE = "| Name | Status |\n| --- | --- |\n| Alpha | Done |\n| Gamma |  |\n| Delta |  |\n\nAfter.\n";
  const DELTA = { at: { headerFrom: 0, rowLineIdx: 4 }, row: "| Delta |  |" };

  it("nothing changed: the same cell", () => {
    expect(away(TABLE, 1, 4, 1, (d) => d)).toEqual(DELTA);
    expect(away(TABLE, 1, 0, 0, (d) => d)).toEqual({ at: { headerFrom: 0, rowLineIdx: 0 }, row: "| Name | Status |" });
  });

  it("a row synced in or out above: the cell's own row, not the one at its old number", () => {
    // Delta's empty Status; a row with an empty Status goes in right above it. By line
    // number the new row's cell read the same, and the caret went into it. The slice of
    // such a sync starts after the "| " both rows begin with — inside Delta's row.
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Delta |", "| Epsilon |  |\n| Delta |"))).toEqual({ at: { headerFrom: 0, rowLineIdx: 5 }, row: "| Delta |  |" });
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Gamma |", "| Epsilon |  |\n| Gamma |"))).toEqual({ at: { headerFrom: 0, rowLineIdx: 5 }, row: "| Delta |  |" });
    // Gamma's row synced out, right above it, and Alpha's two above: one up.
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Gamma |  |\n", ""))).toEqual({ at: { headerFrom: 0, rowLineIdx: 3 }, row: "| Delta |  |" });
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Alpha | Done |\n", ""))).toEqual({ at: { headerFrom: 0, rowLineIdx: 3 }, row: "| Delta |  |" });
    // A row added under it, and text pulled in above the table.
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Delta |  |\n", "| Delta |  |\n| Zeta |  |\n"))).toEqual(DELTA);
    expect(away(TABLE, 1, 4, 1, (d) => `# Pulled\n\n${d}`)).toEqual({ at: { headerFrom: 10, rowLineIdx: 4 }, row: "| Delta |  |" });
  });

  it("another cell of the row changed: still the cell", () => {
    expect(away(TABLE, 1, 2, 0, (d) => d.replace("| Alpha | Done |", "| Alpha | Planned |")).row).toBe("| Alpha | Planned |");
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Delta |  |", "| Delta2 |  |")).row).toBe("| Delta2 |  |");
  });

  it("the cell rewritten, its row gone or cut: stays closed", () => {
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Delta |  |", "| Delta | Done |")).at).toBeNull();
    // Delta deleted: Gamma's empty Status, now at that place, isn't it.
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Delta |  |\n", "")).at).toBeNull();
    expect(away(TABLE, 1, 3, 1, (d) => d.replace("| Gamma |  |\n", "")).at).toBeNull();
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Delta |  |", "| Delta |\n|  |")).at).toBeNull(); // cut in two
    expect(away(TABLE, 1, 4, 1, (d) => d.replace("| Name | Status |\n| --- | --- |\n", "")).at).toBeNull(); // no table any more
  });

  it("another note swapped in whole, with the same table: stays closed", () => {
    // loadFileIntoEditor: { from: 0, to: length, insert } — the note deleted in Finder while away.
    const before = EditorState.create({ doc: `${TABLE}A body\n` });
    const place = awayCellPlace(before, 0, 4, 1, null)!;
    const tr = before.update({ changes: { from: 0, to: before.doc.length, insert: `${TABLE}B body\n` } });
    expect(awayCellTarget(tr.state, mapAwayCell(place, tr.changes))).toBeNull();
  });

  it("a header renamed with options: its config line rewritten above it moves the header", () => {
    // cellChange's write: the header row, and the options carried to the new name on the
    // config line above — longer, so the old place fell inside the config line.
    const config = { Status: [{ value: "Todo", color: "#c77d48" }] };
    const doc = `${serializeTableConfig(config)}\n| Status | Note |\n| --- | --- |\n| Todo | one |\n`;
    const before = EditorState.create({ doc });
    const header = before.doc.line(2), cfg = before.doc.line(1);
    const tr = before.update({ changes: [
      { from: header.from, to: header.to, insert: "| Status of it | Note |" },
      { from: cfg.from, to: cfg.to, insert: serializeTableConfig(renameConfigKey(config, "Status", "Status of it")) },
    ] });
    const place = awayCellPlace(tr.state, header.from, 0, 0, tr.changes);
    expect(place).toMatchObject({ headerFrom: tr.state.doc.line(2).from, rowFrom: tr.state.doc.line(2).from, cell: "Status of it" });
    expect(awayCellTarget(tr.state, place!)).toEqual({ headerFrom: tr.state.doc.line(2).from, rowLineIdx: 0 });
    // Unmapped, the place was the config line's: no cell to come back to.
    expect(awayCellPlace(tr.state, header.from, 0, 0, null)?.headerFrom).not.toBe(tr.state.doc.line(2).from);
  });
});

describe("setCellText — what a cell edit writes", () => {
  it("a cell read the same leaves the row untouched (a visit, the same tag picked)", () => {
    // A hand-aligned table came back re-spaced from a click and Esc.
    expect(setCellText("| Milk     |   1 |", 0, "Milk")).toBe("| Milk     |   1 |");
    expect(setCellText("|  Milk |", 0, "  Milk  ")).toBe("|  Milk |");
    // <br> spelled another way is the same text.
    expect(setCellText("| a<br/>b | c |", 0, "a<br>b")).toBe("| a<br/>b | c |");
    // An escaped pipe is the cell's own: the value comes unescaped.
    expect(setCellText("| a\\|b | c |", 0, "a|b")).toBe("| a\\|b | c |");
  });

  it("rewrites only its own cell: the indent and the other cells' spacing stay", () => {
    // A table inside a list item: the row lost its two spaces and left the item.
    expect(setCellText("  | Milk | 1 |", 0, "Milks")).toBe("  | Milks | 1 |");
    expect(setCellText("| Milk     |   1 |", 1, "2")).toBe("| Milk     | 2 |");
    expect(setCellText("|a|b|", 1, "")).toBe("|a|  |");
  });

  it("escapes pipes in the new text", () => {
    expect(setCellText("| x | y |", 1, "c|d")).toBe("| x | c\\|d |");
  });

  it("a cell past the row's end is added, the indent kept", () => {
    expect(setCellText("  | a |", 2, "z")).toBe("  | a |  | z |");
  });

  it("a short row's missing cell left empty adds nothing (a visit, a Tab through it)", () => {
    expect(setCellText("|  a  | b|", 2, "")).toBe("|  a  | b|");
    expect(setCellText("  | a |", 1, "  ")).toBe("  | a |");
  });

  it("canonical: the cell is written as \" value \" even when it reads the same", () => {
    // The caret is mapped into the stored text next: `<br/>` is longer than the `<br>` it
    // is counted with, and a link landed inside the tag.
    expect(setCellText("| a<br/>b | c |", 0, "a<br>b", true)).toBe("| a<br>b | c |");
    expect(setCellText("|   a   |  c |", 0, "a", true)).toBe("| a |  c |");
    // Already canonical: nothing changes.
    expect(setCellText("| a | c |", 0, "a", true)).toBe("| a | c |");
    // A missing cell is still made, for the caret to go into.
    expect(setCellText("| a |", 1, "", true)).toBe("| a |  |");
  });

  it("a row without outer pipes keeps its indent, and an emptied edge cell its place", () => {
    // Column 0's span starts at the line's start: the indent went with the old text, and a
    // pipe-less table in a list item left it (' Z | 2').
    expect(setCellText("  1 | 2", 0, "Z")).toBe("  Z | 2");
    expect(setCellText("1 | 2", 0, "Z")).toBe("Z | 2");
    expect(setCellText("  1 | 2", 1, "Z")).toBe("  1 | Z");
    expect(setCellText("| 1 | 2", 1, "Z")).toBe("| 1 | Z");
    expect(setCellText("1 | 2 | 3", 1, "")).toBe("1 |  | 3");
    // `  | 2` and `1 |` read as rows of one cell: the row gets its pipes back.
    expect(setCellText("  1 | 2", 0, "")).toBe("  |  | 2 |");
    expect(setCellText("1 | 2", 1, "")).toBe("| 1 |  |");
  });

  it("rowIndent: the spaces before the row", () => {
    expect(rowIndent("  | a |")).toBe("  ");
    expect(rowIndent("| a |")).toBe("");
  });
});

describe("caretInStoredCell — a cell's caret in the text the note keeps", () => {
  // `inner` is the text between the pipes; the result an offset into it.
  it("canonical text: past the blank the cell starts with", () => {
    expect(caretInStoredCell(" ab ", "a")).toBe(2);
    expect(caretInStoredCell(" ab ", "")).toBe(1);
    expect(caretInStoredCell(" a<br>b ", "a\nb")).toBe(7);
    expect(caretInStoredCell(" a\\|b ", "a|")).toBe(4);
  });

  it("the cell as it was, not rewritten: padding, <br/>, spaces around a break", () => {
    // A link picked next went in inside the tag, or a letter off.
    expect(caretInStoredCell(" a<br/>b ", "a\n")).toBe(7);
    expect(caretInStoredCell(" a<br />b ", "a\nb")).toBe(9);
    expect(caretInStoredCell("   Milk     ", "Mi")).toBe(5);
    expect(caretInStoredCell(" a <BR> b ", "a \n b")).toBe(9);
    // A pipe-less row's first cell holds the row's indent.
    expect(caretInStoredCell("  1 ", "1")).toBe(3);
  });

  it("blanks typed at the start are dropped; past the text kept, the end", () => {
    expect(caretInStoredCell(" ab ", "  a")).toBe(2);
    expect(caretInStoredCell(" ab ", "ab\n\n")).toBe(3);
    expect(caretInStoredCell(" ab ", "abc")).toBe(3);
    expect(caretInStoredCell("  ", "")).toBe(1);
    expect(caretInStoredCell("", "")).toBe(0);
    expect(caretInStoredCell(" a ", "a\r\nb")).toBe(2);
  });
});

describe("editedColumnWidth", () => {
  it("grows with the text instead of wrapping it", () => {
    // A new column starts as wide as its padding (21px); typing widens it.
    expect(editedColumnWidth(21, 32.5, null)).toBe(32.5);
    expect(editedColumnWidth(21, 180, 400)).toBe(180);
  });

  it("never drops below the width editing began at", () => {
    expect(editedColumnWidth(120, 30, 400)).toBe(120);
    expect(editedColumnWidth(120, 30, null)).toBe(120);
  });

  it("stops at the room left on the page, so body text wraps there", () => {
    expect(editedColumnWidth(100, 900, 350)).toBe(350);
  });

  it("a page-wide table leaves no room: the column keeps its width", () => {
    expect(editedColumnWidth(100, 900, 100)).toBe(100);
  });

  it("no cap for a header — it never wraps once saved either", () => {
    expect(editedColumnWidth(100, 900, null)).toBe(900);
  });
});

describe("tagMenuAnchorY", () => {
  it("opens under the tag when the click is on it", () => {
    expect(tagMenuAnchorY(226, 215)).toBe(226);
  });

  it("opens under the pointer when the click landed lower in a tall cell", () => {
    expect(tagMenuAnchorY(226, 292)).toBe(292);
  });

  it("keyboard-opened (no pointer): under the tag's line, not the cell's bottom", () => {
    expect(tagMenuAnchorY(164, null)).toBe(164);
  });
});

describe("keyBelongsToCellRange", () => {
  const input = { tagName: "INPUT", isContentEditable: false };
  const textarea = { tagName: "TEXTAREA", isContentEditable: false };
  const editable = { tagName: "DIV", isContentEditable: true };
  const button = { tagName: "BUTTON", isContentEditable: false };

  it("a text field outside the table keeps its own keys (new-folder name)", () => {
    expect(keyBelongsToCellRange(input, "elsewhere")).toBe(false);
    expect(keyBelongsToCellRange(textarea, "elsewhere")).toBe(false);
    expect(keyBelongsToCellRange(editable, "elsewhere")).toBe(false);
  });

  it("the range takes the key when nothing else is typing", () => {
    expect(keyBelongsToCellRange(null, "elsewhere")).toBe(true);
    expect(keyBelongsToCellRange(button, "elsewhere")).toBe(true);
  });

  it("the note's own editor and the table itself leave the key to the range", () => {
    expect(keyBelongsToCellRange(editable, "editor")).toBe(true);
    expect(keyBelongsToCellRange(textarea, "table")).toBe(true);
  });
});

describe("cellLinkChoices", () => {
  const root = "/v";
  const paths = ["/v/Work/Plan.md", "/v/Home/Plan.md", "/v/Ideas.md", "/v/Notes/Planets.md"];

  it("lists notes by name, case aside", () => {
    expect(cellLinkChoices(paths, root, "ide")).toEqual([{ name: "Ideas", folder: "", target: "Ideas" }]);
  });

  it("offers a note whose й is kept as two characters", () => {
    const tea = "Чай".normalize("NFD");
    expect(cellLinkChoices([`/v/${tea}.md`], root, "чай")).toEqual([{ name: tea, folder: "", target: tea }]);
  });

  it("a name two notes share shows its folder and writes the vault path", () => {
    expect(cellLinkChoices(paths, root, "plan")).toEqual([
      { name: "Plan", folder: "Work", target: "Work/Plan" },
      { name: "Plan", folder: "Home", target: "Home/Plan" },
      { name: "Planets", folder: "", target: "Planets" },
    ]);
  });

  it("works with Windows paths and a root note in the clash", () => {
    const win = ["C:\\Users\\me\\Vault\\Plan.md", "C:\\Users\\me\\Vault/Work/Plan.md"];
    expect(cellLinkChoices(win, "C:\\Users\\me\\Vault", "plan")).toEqual([
      { name: "Plan", folder: "", target: "Plan" },
      { name: "Plan", folder: "Work", target: "Work/Plan" },
    ]);
  });

  it("without a known vault it writes names only", () => {
    expect(cellLinkChoices(paths, null, "plan").map((c) => c.target)).toEqual(["Plan", "Plan", "Planets"]);
  });

  it("stops at the cap", () => {
    expect(cellLinkChoices(paths, root, "", 2)).toHaveLength(2);
  });
});
