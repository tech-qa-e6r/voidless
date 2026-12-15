import { describe, it, expect } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import {
  splitDelimiterConfig, parseTableConfigPrefix, tableConfigMoves, joinTableBlock, rewriteDelimiterRow,
  isTableDelimiter, progressTokenAt, taskProgress, cellInlineMatches, quoteEnter, serializeTableConfig,
} from "../../alt-text-editor/src/livePreview";
import { isDelimiterRow, plainCellText, sortTableRows, parseClipboardGrid, sanitizeTableConfig } from "../../alt-text-editor/src/tableOps";
import { wikiNameAt } from "../../alt-text-editor/src/editorUtils";
import { markRestore } from "../../alt-text-editor/src/blockMarkCleanup";

// A note is someone else's text: a shared or synced vault can bring one made to hang the
// editor. Each parser below used a regex that backtracked over a long run of blanks or
// brackets (seconds to minutes per pass, on opening the note). Two kinds of check:
// the crafted input finishes in well under the old time, and ordinary input gives what
// the old regex gave — the old regexes are copied here as the reference.

const ms = (fn: () => unknown): number => { const t0 = performance.now(); fn(); return performance.now() - t0; };
const FAST = 200;

/** Deterministic strings glued from `parts`, so a failure reproduces. */
function fuzz(parts: string[], count: number, maxParts: number, seed = 1): string[] {
  let s = seed >>> 0;
  const rnd = () => { s = (s + 0x6d2b79f5) >>> 0; let x = s; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    let str = "";
    const n = Math.floor(rnd() * (maxParts + 1));
    for (let k = 0; k < n; k++) str += parts[Math.floor(rnd() * parts.length)];
    out.push(str);
  }
  return out;
}

// ── The old table-config parsers ─────────────────────────────────────────────
function oldParseTableConfig(line: string) {
  const m = line.match(/^\s*<!--\s*table-columns:\s*(.*?)\s*-->\s*$/);
  if (!m) return null;
  try { return sanitizeTableConfig(JSON.parse(m[1])); } catch { return null; }
}
function oldSplitDelimiterConfig(text: string) {
  const m = text.match(/^(.*?)\s*(<!--\s*table-columns:\s*.*?\s*-->)\s*$/);
  if (!m) return { delim: text, config: null };
  return { delim: m[1], config: oldParseTableConfig(m[2]) };
}
function oldParseTableConfigPrefix(line: string) {
  const m = line.match(/^(<!--\s*table-columns:\s*.*?\s*-->)(.+)$/);
  if (!m) return null;
  const config = oldParseTableConfig(m[1]);
  return config ? { config, rest: m[2] } : null;
}

const CFG = '{"Status":[{"value":"Done","color":"#a46500"}]}';
const CONFIG_LINES = [
  "", "   ", "| a | b |", "| --- | --- |", "<!-- other comment -->",
  `<!-- table-columns: ${CFG} -->`, `  <!-- table-columns: ${CFG} -->  `, `<!--table-columns:${CFG}-->`,
  `| --- | --- | <!-- table-columns: ${CFG} -->`, `| --- | --- |<!-- table-columns: ${CFG} -->\t`,
  `- [ ] task <!-- table-columns: ${CFG} -->`, `<!-- table-columns: ${CFG} -->| task | status |`,
  `<!-- table-columns: ${CFG} --> | task |`, `<!-- table-columns: {bad json -->| h |`,
  `<!-- table-columns: ${CFG} --> trailing`, "<!-- table-columns: -->", "<!-- table-columns: {} -->",
  `<!-- table-columns: {} --> <!-- table-columns: ${CFG} -->`, `<!-- table-columns: ${CFG} -->-->| h |`,
  `<!-- table-columns: \u00a0${CFG}\u00a0-->`, `x\u2028<!-- table-columns: ${CFG} -->`, `<!-- table-columns: {"a":\u2028[]} -->| h |`,
];
const CONFIG_PARTS = [
  "<!--", "-->", "table-columns:", " ", "\t", "\u00a0", "\u2028", "\n", "|", " --- ", "{}", CFG, '{"a":', "[]}", "a", ":", "-", ">",
  "<!-- table-columns: ", `<!-- table-columns: ${CFG} -->`, "<!--table-columns:{}-->",
];

describe("table config comment: same reading as the old regex (REDOS-1)", () => {
  const inputs = [...CONFIG_LINES, ...fuzz(CONFIG_PARTS, 20000, 9, 7)];

  it("splitDelimiterConfig", () => {
    for (const s of inputs) expect(splitDelimiterConfig(s), JSON.stringify(s)).toEqual(oldSplitDelimiterConfig(s));
  });

  it("parseTableConfigPrefix", () => {
    for (const s of inputs) expect(parseTableConfigPrefix(s), JSON.stringify(s)).toEqual(oldParseTableConfigPrefix(s));
  });

  it("the reference really reads configs (the comparison isn't all nulls)", () => {
    expect(inputs.filter((s) => oldSplitDelimiterConfig(s).config).length).toBeGreaterThan(500);
    expect(inputs.filter((s) => oldParseTableConfigPrefix(s)).length).toBeGreaterThan(100);
  });
});

describe("[dos] table config comment: crafted lines finish fast (REDOS-1)", () => {
  it("an unclosed comment followed by blanks or tabs", () => {
    expect(ms(() => splitDelimiterConfig(`<!-- table-columns: ${" ".repeat(3000)}`))).toBeLessThan(FAST);
    expect(ms(() => splitDelimiterConfig(`<!-- table-columns: ${"\t".repeat(3000)}`))).toBeLessThan(FAST);
    expect(ms(() => splitDelimiterConfig(`<!-- table-columns: ${" ".repeat(200000)}`))).toBeLessThan(FAST);
  });

  it("a glued header behind blanks", () => {
    expect(ms(() => parseTableConfigPrefix(`<!-- table-columns:${" ".repeat(3000)}| a |`))).toBeLessThan(FAST);
    expect(ms(() => parseTableConfigPrefix(`<!-- table-columns:${" -->".repeat(50000)}`))).toBeLessThan(FAST);
  });

  it("blanks inside a closed comment, and many comments on one line", () => {
    expect(ms(() => splitDelimiterConfig(`<!-- table-columns: a${" ".repeat(100000)}b -->`))).toBeLessThan(FAST);
    expect(ms(() => splitDelimiterConfig(`${"<!-- table-columns: ".repeat(20000)}{} -->`))).toBeLessThan(FAST);
    expect(ms(() => splitDelimiterConfig(`${"<!-- ".repeat(50000)}table-columns: -->`))).toBeLessThan(FAST);
  });

  it("opening a note: the moves pass over such a table", () => {
    const doc = Text.of(["| a |", `<!-- table-columns: ${" ".repeat(3000)}`, `<!-- table-columns:${" ".repeat(3000)}| b |`, "| --- |"]);
    expect(ms(() => tableConfigMoves(doc))).toBeLessThan(FAST);
  });
});

// ── Delimiter row ─────────────────────────────────────────────────────────────
const OLD_DELIMITER_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

describe("delimiter row: today's accept/reject behaviour (REDOS-6)", () => {
  // [row, isDelimiterRow (paste filter), isTableDelimiter (needs a pipe)]
  const cases: [string, boolean, boolean][] = [
    ["| --- | --- |", true, true],
    ["|---|---|", true, true],
    ["--- | ---", true, true],
    ["| :--- | :---: | ---: |", true, true],
    ["|:-:|", true, true],
    ["|-|-|-|", true, true],
    ["---|", true, true],
    ["|---", true, true],
    ["  |  -  |  ", true, true],
    ["\t|\t---\t|\t", true, true],
    ["| --- |\u00a0", true, true],
    ["| --- | <!-- table-columns: {} -->", false, true],
    ["---", true, false],
    [":---:", true, false],
    ["--- <!-- table-columns: {} -->", false, false],
    ["", false, false],
    ["   ", false, false],
    ["|", false, false],
    ["||", false, false],
    ["| |", false, false],
    ["|---||---|", false, false],
    ["| --- ||", false, false],
    ["|| --- |", false, false],
    ["| -- - |", false, false],
    ["| ::--- |", false, false],
    ["| ---:: |", false, false],
    ["| : - : |", false, false],
    ["| --- | x |", false, false],
    ["| \\--- |", false, false],
    ["| --- | <!-- c -->", false, false],
    ["| a | b |", false, false],
  ];

  it.each(cases)("%j", (row, plain, inTable) => {
    expect(OLD_DELIMITER_RE.test(row)).toBe(plain); // the table itself is checked against the old regex
    expect(isDelimiterRow(row)).toBe(plain);
    expect(isTableDelimiter(row)).toBe(inTable);
  });

  it("random rows read as the old regex read them", () => {
    const rows = fuzz([" ", "\t", "\u00a0", "|", "-", "--", ":", "x", "\\", "\u2028", "\n"], 30000, 12, 3);
    let accepted = 0;
    for (const row of rows) {
      const want = OLD_DELIMITER_RE.test(row);
      if (want) accepted++;
      expect(isDelimiterRow(row), JSON.stringify(row)).toBe(want);
    }
    expect(accepted).toBeGreaterThan(500);
  });

  it("a markdown range pasted into a cell still drops its delimiter row", () => {
    expect(parseClipboardGrid("| A | B |\n|:--|--:|\n| 1 | 2 |")).toEqual([["A", "B"], ["1", "2"]]);
  });
});

describe("[dos] delimiter row: long blank runs finish fast (REDOS-6)", () => {
  it("blanks before a stray character", () => {
    expect(ms(() => isTableDelimiter(`${" ".repeat(100000)}|x`))).toBeLessThan(FAST);
    expect(ms(() => isTableDelimiter(`|---${" ".repeat(100000)}x`))).toBeLessThan(FAST);
    expect(ms(() => isTableDelimiter(" ".repeat(100000)))).toBeLessThan(FAST);
    expect(ms(() => isDelimiterRow(`|${" ".repeat(100000)}x`))).toBeLessThan(FAST);
  });

  it("opening a note with such a line under a row", () => {
    expect(ms(() => tableConfigMoves(Text.of(["| a |", `${" ".repeat(100000)}|x`])))).toBeLessThan(FAST);
  });

  it("pasting such a range", () => {
    expect(ms(() => parseClipboardGrid(`| a |\n|${" ".repeat(100000)}x`))).toBeLessThan(FAST);
  });
});

// ── %%progress%% ──────────────────────────────────────────────────────────────
const OLD_PROGRESS_RE = /\s*%%progress%%\s*$/;

describe("progress token: same place as the old regex (REDOS-7)", () => {
  it("ordinary and random lines", () => {
    const lines = [
      "- [ ] Project %%progress%%", "- [ ] Project%%progress%%", "Project %%progress%%  ", "- [ ] a %%progress%% b",
      "%%progress%%", "  %%progress%%", "- [ ] a \u00a0%%progress%%\t", "- [ ] a", "", "%%progress%%%%progress%%",
      ...fuzz(["%%progress%%", "%%", "progress", " ", "\t", "\u00a0", "\u2028", "\n", "x", "-"], 20000, 8, 5),
    ];
    let found = 0;
    for (const line of lines) {
      const want = line.search(OLD_PROGRESS_RE);
      if (want >= 0) found++;
      expect(progressTokenAt(line), JSON.stringify(line)).toBe(want);
    }
    expect(found).toBeGreaterThan(1000);
  });

  it("the tally still reads the line without its token", () => {
    expect(taskProgress(["- [ ] Project   %%progress%%  ", "  - [x] a", "  - [ ] b"], 0)).toEqual({ done: 1, total: 2 });
  });
});

describe("[dos] progress token: long blank runs finish fast (REDOS-7)", () => {
  it("blanks before or after the token", () => {
    expect(ms(() => progressTokenAt(`${" ".repeat(100000)}x`))).toBeLessThan(FAST);
    expect(ms(() => progressTokenAt(`%%progress%%${" ".repeat(100000)}x`))).toBeLessThan(FAST);
    expect(ms(() => progressTokenAt(`x${" ".repeat(100000)}%%progress%%`))).toBeLessThan(FAST);
    expect(ms(() => taskProgress([`- [ ] a${" ".repeat(100000)}x`, "  - [x] b"], 0))).toBeLessThan(FAST);
  });
});

// ── Inline markdown in a table cell ───────────────────────────────────────────
const OLD_CELL_INLINE_RE = new RegExp([
  /\[([^\]]+)\]\(([^)]+)\)/.source,
  /(https?:\/\/[^\s|]+)/.source,
  /\*\*([^*]+)\*\*/.source,
  /`([^`]+)`/.source,
  /\[\[([^\]|\\]+)(?:\\?\|([^\]]+))?\]\]/.source,
  /!\[\[([^\]|\\]+)(?:\\?\|(\d+))?\]\]/.source,
  /\*([^*\s][^*]*?)\*/.source,
  /~~([^~]+)~~/.source,
  /==([^=]+)==/.source,
  /===([^=]+)===/.source, // the red highlight, added later — the same in both
].join("|"), "g");
const flat =(list: RegExpExecArray[]) => list.map((m) => [m.index, ...m]);
const oldCellMatches = (src: string) => [...src.matchAll(OLD_CELL_INLINE_RE)];
// Groups that may no longer hold a "[": link text and URL, page name and alias, picture name.
const BRACKET_GROUPS = [1, 2, 6, 7, 8];
const bracketInside = (list: RegExpExecArray[]) => list.some((m) => BRACKET_GROUPS.some((g) => m[g]?.includes("[")));

describe("cell inline markdown: same matches as the old regex (REDOS-8)", () => {
  it("ordinary cells", () => {
    const cells = [
      "plain text", "[link](https://example.com)", "[Wiki](https://en.wikipedia.org/wiki/Foo_(bar))",
      "see https://example.com/path?q=1 now", "**bold** and *italic* and `code`", "[[Note]]", "[[Note\\|Alias]]",
      "[[Folder/Note|Alias]]", "![[pic.png]]", "![[pic.png\\|200]]", "~~gone~~", "==mark==", "**[[Note]]**",
      "a | b", "[ ] not a link", "[x] done", "[text] (not a link)", "[]()", "[[]]", "![[a]] and [[b]] and [c](d)",
      "*not italic *", "* x*", "**", "2 * 3 * 4", "[[Note#Heading]]", "[[Note#^abc|w]]", "[mail](mailto:a@b.c)",
      "[[a]] [[b|c]] text", "[l](u) [l2](u2)", "**a** **b**", "``", "`a` `b`", "==a== ~~b~~", "[[[Note]]]",
    ];
    for (const c of cells) {
      if (bracketInside(oldCellMatches(c))) continue;
      expect(flat(cellInlineMatches(c)), c).toEqual(flat(oldCellMatches(c)));
    }
  });

  it("random cells: identical wherever no link part holds a [", () => {
    const cells = fuzz(["[", "]", "[[", "]]", "![[", "](", "(", ")", "|", "\\|", "http://x.y", "**", "*", "`", "~~", "==", "!", "a", " ", "200", "#"], 30000, 10, 11);
    let compared = 0;
    for (const c of cells) {
      const old = oldCellMatches(c);
      if (bracketInside(old)) continue;
      compared++;
      expect(flat(cellInlineMatches(c)), JSON.stringify(c)).toEqual(flat(old));
    }
    expect(compared).toBeGreaterThan(15000);
  });

});

describe("[dos] cell inline markdown: bracket runs finish fast (REDOS-8)", () => {
  it("a table of cells full of [, unclosed links, pages and pictures", () => {
    for (const src of ["[".repeat(4000), "[[a|".repeat(1000), "[a](".repeat(1000), "![[".repeat(1300), `${"[[".repeat(2000)}a|`]) {
      expect(ms(() => { for (let cell = 0; cell < 100; cell++) cellInlineMatches(src); }), src.slice(0, 8)).toBeLessThan(FAST);
    }
  });

  it("a picture with Obsidian's |WxH size is a picture, not a page link", () => {
    const [m] = cellInlineMatches("![[pic.png\\|300x200]]");
    expect(m[0]).toBe("![[pic.png\\|300x200]]");
    expect([m[8], m[9], m[6]]).toEqual(["pic.png", "300", undefined]);
    expect(cellInlineMatches("![[pic.png|300x200]]")[0][9]).toBe("300");
  });

  it("a [ inside a link's parts: the link starts after it", () => {
    const pick = (src: string) => cellInlineMatches(src).map((m) => m[0]);
    expect(pick("[[[Note]]]")).toEqual(["[[Note]]"]);
    expect(pick("[a[b](u)")).toEqual(["[b](u)"]);
    expect(pick("[[a[b]]")).toEqual([]);
  });

  it("a cell past a few KB shows as plain text", () => {
    expect(ms(() => cellInlineMatches("[".repeat(100000)))).toBeLessThan(FAST);
    expect(cellInlineMatches(`**bold** ${"x".repeat(5000)}`)).toEqual([]);
    expect(flat(cellInlineMatches(`**bold** ${"x".repeat(3000)}`))).toHaveLength(1);
  });
});

// ── Quadratic only on a user's action (REDOS-10) ─────────────────────────────
function oldWikiNameAt(text: string, relPos: number): string | null {
  const re = /\[\[(.*?)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (relPos >= start && relPos <= end) return m[1].trim() || null;
  }
  return null;
}

/** The old sort key, and whether a link part held a "[" (the only place it may differ). */
function oldPlainCellText(raw: string): { text: string; bracket: boolean } {
  let bracket = false;
  const text = raw
    .replace(/\\\|/g, "|")
    .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_m, target: string, alias?: string) => {
      if (target.includes("[") || alias?.includes("[")) bracket = true;
      return alias || target;
    })
    .replace(/!?\[([^\]]*)\]\(([^)]*)\)/g, (_m, label: string, url: string) => {
      if (label.includes("[") || url.includes("[")) bracket = true;
      return label;
    })
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/[*_`~=]/g, "")
    .trim();
  return { text, bracket };
}

describe("wiki link under the caret (REDOS-10)", () => {
  it("same link as the old regex for ordinary and random lines", () => {
    const lines = ["see [[foo]] now", "[[a]] and [[b|c]]", "[[ spaced ]]", "[[]]", "[[a]]]", "[[[a]]", "no link", "[[a\u2028b]] [[c]]", "[[open",
      ...fuzz(["[[", "]]", "[", "]", "a", " ", "\u2028", "|", "\n"], 20000, 8, 13)];
    for (const line of lines) {
      for (let pos = 0; pos <= line.length + 1; pos++) {
        expect(wikiNameAt(line, pos), `${JSON.stringify(line)} @${pos}`).toBe(oldWikiNameAt(line, pos));
      }
    }
  }, 20_000); // a fuzz against the old regex: ~1.5 s alone, past 5 s with the whole suite on a busy machine

  it("[dos] a run of [ finishes fast", () => {
    expect(ms(() => wikiNameAt("[".repeat(100000), 5))).toBeLessThan(FAST);
    expect(ms(() => wikiNameAt(`${"[[a".repeat(30000)}\u2028]]`, 5))).toBeLessThan(FAST);
    expect(ms(() => wikiNameAt(`${"[[\u2028".repeat(30000)}]]`, 5))).toBeLessThan(FAST);
  });
});

describe("table sort key (REDOS-10)", () => {
  it("same key as before wherever no link part holds a [", () => {
    const cells = ["**Beta**", "[[Note]]", "[[Note|Alias]]", "[[Note\\|Alias]]", "![[pic.png|200]]", "[text](url)", "a<br>b", "`code` ~~x~~ ==y==",
      ...fuzz(["[", "]", "[[", "]]", "!", "(", ")", "](", "|", "\\|", "a", "b", " ", "*", "<br>"], 20000, 10, 17)];
    let compared = 0;
    for (const c of cells) {
      const old = oldPlainCellText(c);
      if (old.bracket) continue;
      compared++;
      expect(plainCellText(c), JSON.stringify(c)).toBe(old.text);
    }
    expect(compared).toBeGreaterThan(10000);
  });

  it("[dos] runs of [ and of unclosed links finish fast", () => {
    const rows = (cell: string) => [`| ${cell} |`, "| b |", "| a |"];
    expect(ms(() => sortTableRows(rows("[".repeat(50000)), 0, "asc"))).toBeLessThan(FAST);
    expect(ms(() => sortTableRows(rows("[a](".repeat(20000)), 0, "asc"))).toBeLessThan(FAST);
    expect(ms(() => sortTableRows(rows("[[a|".repeat(20000)), 0, "asc"))).toBeLessThan(FAST);
  });
});

describe("trailing blanks (REDOS-10)", () => {
  it("trimEnd drops exactly what /\\s+$/ dropped, for every character", () => {
    for (let c = 0; c < 0x10000; c++) {
      const s = `a${String.fromCharCode(c)}${String.fromCharCode(c)}`;
      if (s.trimEnd() !== s.replace(/\s+$/, "")) expect.fail(`U+${c.toString(16)}`);
    }
  });

  it("[dos] a delimiter or a line above with a blank run inside", () => {
    const blanks = " ".repeat(100000);
    expect(ms(() => tableConfigMoves(Text.of(["| a |", `|${blanks}--- | <!-- table-columns: {} -->`])))).toBeLessThan(FAST);
    expect(ms(() => tableConfigMoves(Text.of([`x${blanks}y <!-- table-columns: {} -->`, "| a |", "| --- |"])))).toBeLessThan(FAST);
    expect(ms(() => joinTableBlock("| a |", `|${blanks}--- |`, [], {}))).toBeLessThan(FAST);
    expect(ms(() => rewriteDelimiterRow(`|${blanks}--- | ${serializeTableConfig({ a: [] })}`, (d) => d))).toBeLessThan(FAST);
  });

  it("[dos] Enter on an empty quote line under a line with a blank run", () => {
    const doc = `>${" ".repeat(100000)}x\n> `;
    const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    const made = base.update({ selection: { anchor: base.doc.length } }).state;
    ensureSyntaxTree(made, made.doc.length, 5000);
    const state = made.update({}).state;
    const view = { state, dispatch: () => {} } as unknown as EditorView;
    expect(ms(() => quoteEnter(view))).toBeLessThan(FAST);
  });

  it("[dos] a block mark put back next to lines with blank runs", () => {
    const line = `x${" ".repeat(100000)}y`;
    const doc = [line, line, "para", "end"].join("\n");
    expect(ms(() => markRestore(doc, { id: "abc", line: 2, text: line }))).toBeLessThan(FAST);
    expect(ms(() => markRestore(doc, { id: "abc", line: 2, text: `p${"\t".repeat(100000)}q` }))).toBeLessThan(FAST);
  });

  it("a block mark: spaces and tabs at the end are dropped, a no-break space isn't", () => {
    expect(markRestore("para \t\nend", { id: "abc", line: 0, text: "para\t " })).toEqual({ from: 4, to: 6, insert: " ^abc" });
    expect(markRestore("para\u00a0\nend", { id: "abc", line: 0, text: "para" })).toBeNull();
  });

  it("[dos] pasting text with a long run of line breaks", () => {
    expect(ms(() => parseClipboardGrid(`a${"\n".repeat(100000)}b`))).toBeLessThan(FAST);
    expect(ms(() => parseClipboardGrid(`a\tb${"\n".repeat(100000)}c`))).toBeLessThan(FAST);
  });
});
