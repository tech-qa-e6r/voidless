import { describe, it, expect } from "vitest";
import { Text } from "@codemirror/state";
import { parseTableConfigPrefix, splitDelimiterConfig, serializeTableConfig, getChipStyle, isTableBoundaryDelete, rewriteDelimiterRow, renameConfigKey } from "../../alt-text-editor/src/livePreview";
import { moveColumnInRow, parseTableRow, serializeRow } from "../../alt-text-editor/src/tableOps";

// When the table is pushed up against text above, the hidden config comment can
// lose its newline and glue to the header line. parseTableConfigPrefix recovers
// the config and the leftover header so the table still renders cleanly.
const cfg = '{"status":[{"value":"todo","color":"#a46500"}]}';

describe("parseTableConfigPrefix (glued table config)", () => {
  it("splits a config comment glued to the header line", () => {
    const r = parseTableConfigPrefix(`<!-- table-columns: ${cfg} -->| task | status |`);
    expect(r).not.toBeNull();
    expect(r!.config).toEqual({ status: [{ value: "todo", color: "#a46500" }] });
    expect(r!.rest).toBe("| task | status |");
  });

  it("returns null for a bare comment on its own line (not glued)", () => {
    expect(parseTableConfigPrefix(`<!-- table-columns: ${cfg} -->`)).toBeNull();
  });

  it("returns null for a plain header line", () => {
    expect(parseTableConfigPrefix("| task | status |")).toBeNull();
  });

  it("returns null when the glued JSON is invalid", () => {
    expect(parseTableConfigPrefix("<!-- table-columns: {bad json -->| h |")).toBeNull();
  });
});

// New robust home: config lives appended to the delimiter row.
describe("splitDelimiterConfig (config on the delimiter row)", () => {
  it("splits config off the delimiter and keeps a clean delimiter", () => {
    const r = splitDelimiterConfig(`| --- | --- | <!-- table-columns: ${cfg} -->`);
    expect(r.config).toEqual({ status: [{ value: "todo", color: "#a46500" }] });
    expect(r.delim).toBe("| --- | --- |");
  });

  it("leaves a plain delimiter untouched", () => {
    const r = splitDelimiterConfig("| --- | --- |");
    expect(r.config).toBeNull();
    expect(r.delim).toBe("| --- | --- |");
  });

  it("ignores a malformed trailing comment (stays a plain delimiter)", () => {
    // truncated --> : not a valid config comment, so nothing is split
    const r = splitDelimiterConfig("| --- | --- | <!-- table-columns: {x --");
    expect(r.config).toBeNull();
  });

  // Migration reads its source via splitDelimiterConfig too — these are the legacy
  // homes it must recognise and where it strips the comment from.
  it("recognises a bare comment line (empty delim → remove whole line)", () => {
    const r = splitDelimiterConfig(`<!-- table-columns: ${cfg} -->`);
    expect(r.config).not.toBeNull();
    expect(r.delim).toBe("");
  });

  it("recognises a comment stuck to the end of a checklist (keeps the checklist)", () => {
    const r = splitDelimiterConfig(`- [ ] task<!-- table-columns: ${cfg} -->`);
    expect(r.config).not.toBeNull();
    expect(r.delim).toBe("- [ ] task");
  });
});

// Save → read contract: what saveTableConfig writes must parse back identically.
describe("table config round-trip", () => {
  it("serializeTableConfig output is read back by splitDelimiterConfig", () => {
    const config = { status: [{ value: "todo", color: "#a46500" }, { value: "done", color: "#3a7" }] };
    const delim = `| --- | --- | ${serializeTableConfig(config)}`;
    expect(splitDelimiterConfig(delim).config).toEqual(config);
  });
});

// Column ops (add/delete/move) re-serialize the delimiter; rewriteDelimiterRow must keep
// the trailing config comment parseable (a stray trailing `|` after --> would break it and
// spawn a phantom column — regression that lost the select config on column move).
describe("rewriteDelimiterRow (preserves config across column ops)", () => {
  const cfg = '{"Column 3":[{"value":"Backlog","color":"#7a7a7a"}]}';
  const delim = `| --- | --- | --- | ${serializeTableConfig(JSON.parse(cfg))}`;

  it("keeps config detectable after a column move", () => {
    const moved = rewriteDelimiterRow(delim, (d) => moveColumnInRow(d, 2, 1));
    expect(splitDelimiterConfig(moved).config).toEqual(JSON.parse(cfg));
    expect(splitDelimiterConfig(moved).delim).toBe("| --- | --- | --- |");
  });

  it("keeps config detectable after adding a column", () => {
    const added = rewriteDelimiterRow(delim, (d) => { const c = parseTableRow(d); c.push("---"); return serializeRow(c); });
    expect(splitDelimiterConfig(added).config).toEqual(JSON.parse(cfg));
    expect(splitDelimiterConfig(added).delim).toBe("| --- | --- | --- | --- |");
  });

  it("keeps config detectable after deleting a column", () => {
    const dropped = rewriteDelimiterRow(delim, (d) => { const c = parseTableRow(d); c.splice(0, 1); return serializeRow(c); });
    expect(splitDelimiterConfig(dropped).config).toEqual(JSON.parse(cfg));
    expect(splitDelimiterConfig(dropped).delim).toBe("| --- | --- |");
  });

  it("passes a plain delimiter (no config) straight through the transform", () => {
    expect(rewriteDelimiterRow("| --- | --- |", (d) => moveColumnInRow(d, 0, 1))).toBe("| --- | --- |");
  });
});

// Renaming a column header must carry its select config to the new key (keyed by name).
describe("renameConfigKey (header rename keeps the column's tags)", () => {
  const config = { Status: [{ value: "backlog", color: "#7a7a7a" }], Other: [{ value: "x", color: "#111" }] };

  it("renames the matching key and preserves its options", () => {
    expect(renameConfigKey(config, "Status", "State")).toEqual({
      State: [{ value: "backlog", color: "#7a7a7a" }],
      Other: [{ value: "x", color: "#111" }],
    });
  });

  it("preserves column order", () => {
    expect(Object.keys(renameConfigKey(config, "Status", "State"))).toEqual(["State", "Other"]);
  });

  it("leaves config untouched when the old name isn't present", () => {
    expect(renameConfigKey(config, "Missing", "X")).toEqual(config);
  });
});

// Chips must look the same regardless of 3- vs 6-digit hex colors.
describe("getChipStyle (consistent border/background across hex lengths)", () => {
  it("expands a 3-digit color so bg/border use valid 8-digit hex", () => {
    expect(getChipStyle("#3a7")).toEqual(
      { background: "#33aa7722", color: "#33aa77", border: "1px solid #33aa7755" },
    );
  });

  it("leaves a 6-digit color as-is", () => {
    expect(getChipStyle("#a46500")).toEqual(
      { background: "#a4650022", color: "#a46500", border: "1px solid #a4650055" },
    );
  });
});

// Deletion guard: a rendered table (block widget) with text above and below it.
describe("isTableBoundaryDelete", () => {
  const doc = Text.of(["Intro", "Above", "| a | b |", "| --- | --- |", "| 1 | 2 |", "Below", "End"]);
  const line = (n: number) => doc.line(n);
  const tables = [{ from: line(3).from, to: line(5).to }];
  const t = tables[0];
  const blocked = (from: number, to: number, d = doc, tb = tables) => isTableBoundaryDelete(tb, from, to, (pos) => d.lineAt(pos));

  it("blocks Backspace eating into the table from its trailing edge", () => {
    expect(blocked(t.to - 1, t.to)).toBe(true);
  });

  it("blocks merging a non-empty line below into the last cell", () => {
    expect(blocked(t.to, t.to + 1)).toBe(true);
  });

  it("blocks merging a non-empty line above into the header", () => {
    expect(blocked(t.from - 1, t.from)).toBe(true);
  });

  it("allows merging an EMPTY line below (harmless)", () => {
    const d = Text.of(["| a |", "| --- |", "| 1 |", "", "x"]);
    const tb = [{ from: 0, to: d.line(3).to }];
    expect(blocked(tb[0].to, tb[0].to + 1, d, tb)).toBe(false);
  });

  it("allows deleting the whole table when the range fully covers it", () => {
    expect(blocked(t.from, t.to)).toBe(false);
  });

  it("allows the × delete: table plus the newline above, with text right above it", () => {
    expect(blocked(t.from - 1, t.to)).toBe(false);
  });

  it("allows the × delete of a table at the top: table plus the newline below", () => {
    const d = Text.of(["| a |", "| --- |", "| 1 |", "Below"]);
    const tb = [{ from: 0, to: d.line(3).to }];
    expect(blocked(0, tb[0].to + 1, d, tb)).toBe(false);
  });

  it("ignores deletions away from the table", () => {
    expect(blocked(line(6).from + 1, line(7).from + 1)).toBe(false);
    expect(blocked(1, 3)).toBe(false);
  });

  it("allows taking the whole line above with its break: nothing is glued", () => {
    // A triple click, Home ⇧↓ or ⌘⇧K on that line, then ⌫ or ⌘X.
    expect(blocked(line(2).from, t.from)).toBe(false);
    expect(blocked(line(1).from, t.from)).toBe(false);
  });

  it("blocks a deletion that leaves text before it on the line above", () => {
    expect(blocked(line(2).from + 2, t.from)).toBe(true);
    // Across a blank line too: "Ab" would still land on the header.
    const d = Text.of(["Above", "", "| a |", "| --- |", "| 1 |"]);
    const tb = [{ from: d.line(3).from, to: d.line(5).to }];
    expect(blocked(2, tb[0].from, d, tb)).toBe(true);
  });

  it("the line below: taken to its end is fine, half of it is glued", () => {
    expect(blocked(t.to, line(6).to)).toBe(false);
    expect(blocked(t.to, line(6).from + 2)).toBe(true);
    // ⌘⇧K on a last line right under the table takes the break before it.
    const d = Text.of(["| a |", "| --- |", "| 1 |", "Last"]);
    const tb = [{ from: 0, to: d.line(3).to }];
    expect(blocked(tb[0].to, d.length, d, tb)).toBe(false);
  });
});
