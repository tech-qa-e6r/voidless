import { describe, it, expect } from "vitest";
import { Text } from "@codemirror/state";
import { markdownLanguage } from "@codemirror/lang-markdown";
import {
  tableConfigMoves, configLineAbove, splitTableBlock, joinTableBlock, serializeTableConfig,
} from "../../alt-text-editor/src/livePreview";

const CFG = { Status: [{ value: "Done", color: "#a46500" }, { value: "a|b", color: "#336699" }] };
const COMMENT = serializeTableConfig(CFG);

/** The document after the moves. */
function moved(lines: string[]): string[] {
  const doc = Text.of(lines);
  let out = doc.toString();
  for (const c of [...tableConfigMoves(doc)].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out.split("\n");
}

/** What a GFM parser (lezer, as in Obsidian's editor) makes of the text: its top-level blocks. */
function blocks(text: string): string[] {
  const out: string[] = [];
  const tree = markdownLanguage.parser.parse(text);
  const top = tree.topNode.firstChild;
  for (let n = top; n; n = n.nextSibling) out.push(n.name);
  return out;
}

describe("the config's home keeps the table a table for other apps", () => {
  it("on the delimiter row it wasn't one", () => {
    expect(blocks(`| A | Status |\n| --- | --- | ${COMMENT}\n| 1 | Done |`)).not.toContain("Table");
  });
  it("on its own line above the header it is", () => {
    expect(blocks(`text\n${COMMENT}\n| A | Status |\n| --- | --- |\n| 1 | Done |`)).toContain("Table");
  });
});

describe("tableConfigMoves — every old home to the line above the header", () => {
  const table = ["| A | Status |", "| --- | --- |", "| 1 | Done |"];

  it("off the delimiter row", () => {
    expect(moved(["intro", "| A | Status |", `| --- | --- | ${COMMENT}`, "| 1 | Done |"]))
      .toEqual(["intro", COMMENT, ...table]);
  });

  it("from the front of the header", () => {
    expect(moved([`${COMMENT}| A | Status |`, "| --- | --- |", "| 1 | Done |"])).toEqual([COMMENT, ...table]);
  });

  it("from the end of the line above, which keeps its text", () => {
    expect(moved([`- [ ] task ${COMMENT}`, ...table])).toEqual(["- [ ] task", COMMENT, ...table]);
  });

  it("into a config line already there", () => {
    const other = serializeTableConfig({ A: [{ value: "x", color: "#111111" }] });
    expect(moved([other, "| A | Status |", `| --- | --- | ${COMMENT}`, "| 1 | Done |"]))
      .toEqual([serializeTableConfig({ A: [{ value: "x", color: "#111111" }], ...CFG }), ...table]);
  });

  it("leaves a config already home, a plain table and a fenced one alone", () => {
    expect(tableConfigMoves(Text.of([COMMENT, ...table]))).toEqual([]);
    expect(tableConfigMoves(Text.of(table))).toEqual([]);
    expect(tableConfigMoves(Text.of(["```", "| A | B |", `| --- | --- | ${COMMENT}`, "```"]))).toEqual([]);
  });

  it("the moved document reads as a table", () => {
    expect(blocks(moved(["| A | Status |", `| --- | --- | ${COMMENT}`, "| 1 | Done |"]).join("\n"))).toContain("Table");
  });
});

describe("configLineAbove", () => {
  it("finds a bare config line right above the header only", () => {
    expect(configLineAbove(Text.of([COMMENT, "| A |", "| --- |"]), 2)).toBe(1);
    expect(configLineAbove(Text.of([`text ${COMMENT}`, "| A |", "| --- |"]), 2)).toBe(-1);
    expect(configLineAbove(Text.of(["| A |", "| --- |"]), 1)).toBe(-1);
  });
});

describe("splitTableBlock / joinTableBlock — the column window's round trip", () => {
  it("reads the config from its line and writes it back there", () => {
    const raw = [COMMENT, "| A | Status |", "| --- | --- |", "| 1 | Done |"].join("\n");
    const b = splitTableBlock(raw);
    expect(b.header).toBe("| A | Status |");
    expect(b.delim).toBe("| --- | --- |");
    expect(b.rows).toEqual(["| 1 | Done |"]);
    expect(b.config).toEqual(CFG);
    expect(joinTableBlock(b.header, b.delim, b.rows, b.config)).toBe(raw);
  });

  it("takes an old block's config off the delimiter and puts it above", () => {
    const b = splitTableBlock(["| A | Status |", `| --- | --- | ${COMMENT}`, "| 1 | Done |"].join("\n"));
    expect(joinTableBlock(b.header, b.delim, b.rows, b.config))
      .toBe([COMMENT, "| A | Status |", "| --- | --- |", "| 1 | Done |"].join("\n"));
  });

  it("writes no config line for an empty config", () => {
    expect(joinTableBlock("| A |", "| --- |", ["| 1 |"], {})).toBe("| A |\n| --- |\n| 1 |");
  });
});
