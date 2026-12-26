// Pure helpers for GFM pipe-table rows. No CodeMirror/Tauri imports, so this stays
// unit-testable in a plain node env. livePreview.ts wires these into the editor.

import { getLang } from "./i18n";
import { foldPath } from "./vaultPath";

/** Split a table row into trimmed cells, honouring escaped pipes (\|). */
export function parseTableRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}

/** Where each cell of a row sits in the line: the character range between its unescaped
 *  pipes, untrimmed — the same cells, in the same order, as parseTableRow. */
export function cellSpans(line: string): { from: number; to: number }[] {
  const pipes: number[] = [];
  for (let i = 0; i < line.length; i++) if (line[i] === "|" && line[i - 1] !== "\\") pipes.push(i);
  const leading = line.trimStart().startsWith("|");
  const end = line.trimEnd();
  const trailing = end.length > 1 && end.endsWith("|") && !end.endsWith("\\|");
  let start = leading ? pipes.shift()! + 1 : 0;
  const spans: { from: number; to: number }[] = [];
  for (const p of pipes) { spans.push({ from: start, to: p }); start = p + 1; }
  if (!trailing) spans.push({ from: start, to: line.length });
  return spans;
}

/** A row's indent — the spaces before its first pipe in a table inside a list item. A
 *  row rewritten without it left the item, and the table broke in Obsidian and GitHub. */
export function rowIndent(line: string): string {
  return line.slice(0, line.length - line.trimStart().length);
}

/** Re-serialize parsed cells back to a markdown row (keeps existing \| escaping). */
export function serializeRow(cells: string[]): string {
  return "| " + cells.join(" | ") + " |";
}

// ── Multi-line cells ──────────────────────────────────────────────────────────
// GFM stores line breaks inside a cell as <br>; the cell editor shows real
// newlines. These two convert between the stored and the edited form.

const BR_RE = /<br\s*\/?>/gi;

/** Stored cell markdown → editable text: `<br>` (any spelling) becomes \n. */
export function cellToEditText(raw: string): string {
  return raw.replace(BR_RE, "\n");
}

/** Editable text → stored cell markdown: newlines become `<br>`, edges trimmed
 *  (a table row is a single doc line — raw \n must never reach it). */
export function editTextToCell(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim().replace(/\n/g, "<br>");
}

/** Where `offset` in a cell's edit text falls once the cell is written and opened again
 *  (cellToEditText(editTextToCell(text))): the blanks trimmed off the start move it back,
 *  and it stops at the end of the text kept. */
export function landedEditOffset(text: string, offset: number): number {
  const before = cellToEditText(text.slice(0, offset).replace(/\r\n?/g, "\n").trimStart());
  return Math.min(before.length, cellToEditText(editTextToCell(text)).length);
}

/** Where a caret in a cell's edit text falls in the cell as the note stores it: `inner` is
 *  the text between the cell's pipes, `before` the edit text before the caret. The stored
 *  text may be the cell as it was (a cell that reads the same isn't rewritten — hand-aligned
 *  padding, a `<br/>`): it starts at its first letter, a line break is a `<br>` of any
 *  spelling and a pipe is stored escaped. Past the text kept, the caret stops at its end.
 *  An offset into `inner`. Pure — see tests. */
export function caretInStoredCell(inner: string, before: string): number {
  const start = inner.trim() ? inner.length - inner.trimStart().length : Math.min(1, inner.length);
  const end = Math.max(start, inner.trimEnd().length);
  const lines = before.replace(/\r\n?/g, "\n").replace(/^\s+/, "").split("\n");
  let at = start;
  for (let i = 0; i < lines.length; i++) {
    at += lines[i].length + (lines[i].match(/\|/g)?.length ?? 0); // `|` is stored as `\|`
    if (i === lines.length - 1 || at >= end) break;
    const br = /<br\s*\/?>/i.exec(inner.slice(at));
    if (!br) return end;
    at += br.index + br[0].length;
  }
  return Math.min(at, end);
}

export type CellLine =
  | { kind: "text"; content: string }
  | { kind: "bullet"; content: string }
  | { kind: "check"; checked: boolean; content: string };

const CHECK_RE = /^-\s\[([ xX])\]\s?(.*)$/;
const BULLET_RE = /^-\s+(.*)$/;
const NUMBERED_RE = /^(\d+)([.)])\s+/;

/** Split a stored cell into logical lines, classifying list/checkbox items. */
export function parseCellLines(raw: string): CellLine[] {
  return cellToEditText(raw).split("\n").map((line) => {
    const check = CHECK_RE.exec(line);
    if (check) return { kind: "check", checked: check[1] !== " ", content: check[2] };
    const bullet = BULLET_RE.exec(line);
    if (bullet) return { kind: "bullet", content: bullet[1] };
    return { kind: "text", content: line };
  });
}

/** Toggle the checkbox on line `lineIdx` of a stored cell; no-op for non-checkbox lines. */
export function toggleCellCheckbox(raw: string, lineIdx: number): string {
  const lines = cellToEditText(raw).split("\n");
  const m = lines[lineIdx] !== undefined ? CHECK_RE.exec(lines[lineIdx]) : null;
  if (!m) return raw;
  lines[lineIdx] = `- [${m[1] === " " ? "x" : " "}] ${m[2]}`;
  return editTextToCell(lines.join("\n"));
}

/** The prefix a Shift+Enter continuation should carry over from `line`
 *  ("- [ ] " after a checkbox item, "- " after a bullet, "" otherwise). */
export function listContinuation(line: string): string {
  if (CHECK_RE.test(line)) return "- [ ] ";
  if (BULLET_RE.test(line)) return "- ";
  const numbered = NUMBERED_RE.exec(line);
  if (numbered) return `${Number(numbered[1]) + 1}${numbered[2]} `;
  return "";
}

/**
 * Move one column within a single table row from index `from` to index `to`, and
 * return the re-serialized row. Works uniformly for the header, the delimiter
 * (---/:--:) and body rows; escaped pipes survive the round-trip.
 *
 * Defensive by design (column moves are fragile): a no-op when an index is negative or
 * from === to, so a single-column row is never corrupted — it's just re-serialized in
 * canonical spacing, exactly like add/deleteColumn already do. A row too short for the
 * move (its last cells never typed, as hand-written and imported tables leave them) is
 * filled out to it first: left as it was, it stayed put while the header moved, and its
 * cells slid under the wrong columns. `filler` is what fills it: "---" for the delimiter
 * row (an empty cell there would end the table), passed by the caller, which knows which
 * row it is — a body row of dashes ("| - | - |", n/a) reads as a delimiter, and got a
 * "---" written into a cell.
 */
export function moveColumnInRow(line: string, from: number, to: number, filler = ""): string {
  const cells = parseTableRow(line);
  if (from === to || from < 0 || to < 0) return serializeRow(cells);
  while (cells.length <= Math.max(from, to)) cells.push(filler);
  const [moved] = cells.splice(from, 1);
  cells.splice(to, 0, moved);
  return serializeRow(cells);
}

/** Insert one cell into a row at `index` (clamped to the row's end), re-serialized in
 *  canonical spacing like the other column ops. */
export function insertCellInRow(line: string, index: number, cell: string): string {
  const cells = parseTableRow(line);
  cells.splice(Math.max(0, Math.min(index, cells.length)), 0, cell);
  return serializeRow(cells);
}

// ── Column options (tags) ─────────────────────────────────────────────────────
// A column can carry a fixed set of values with colors, stored in the table's
// config comment on the delimiter row (see livePreview's table-columns helpers).

export type ColOption = { value: string; color: string };

/** What new options take turns through — Notion's tag colours for a dark page — so the
 *  tags in a column differ from the start instead of all coming out the same amber. */
export const TAG_PALETTE = ["#c77d48", "#5e87c9", "#529e72", "#9d68d3", "#df5452", "#ca9849", "#d15796", "#ba856f", "#9b9b9b"];

/** The colour for a new option: the first of the palette the column doesn't use yet,
 *  then round again. Pure — see tests. */
export function nextTagColor(used: string[]): string {
  const taken = new Set(used.map((c) => c.toLowerCase()));
  return TAG_PALETTE.find((c) => !taken.has(c)) ?? TAG_PALETTE[used.length % TAG_PALETTE.length];
}
export type TableColConfig = Record<string, ColOption[]>;

// The config line is note text anyone can hand you (a shared vault, a sync, an imported
// .md), and a tag's colour ends up in its chip's style. So a colour is taken only in the
// shape the app itself writes — hex, from TAG_PALETTE or the window's colour input; any
// other text (`#000;background-image:url(https://…);position:fixed`) draws the tag grey.
const TAG_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const FALLBACK_TAG_COLOR = TAG_PALETTE[TAG_PALETTE.length - 1];

/** `color` if it's a hex colour (#rgb / #rrggbb), the grey otherwise. Pure — see tests. */
export function safeTagColor(color: unknown): string {
  return typeof color === "string" && TAG_COLOR_RE.test(color) ? color : FALLBACK_TAG_COLOR;
}

// Expand #abc → #aabbcc so the alpha suffixes below produce valid 8-digit hex.
// Without this, a 3-digit color yielded `#abc22` (5 digits = invalid CSS), so the
// chip lost its background and border (inconsistent with 6-digit colors).
function normalizeHex6(color: string): string {
  const m = color.match(/^#([0-9a-fA-F]{3})$/);
  return m ? `#${m[1].split("").map((c) => c + c).join("")}` : color;
}

/** A tag chip's colours, as style properties. The colour is checked again here
 *  (safeTagColor) — it comes from note text — and the chips get it property by property
 *  (applyChipStyle, React's style object), never as a style string: in one, a `;` inside
 *  the colour started declarations of its own (a background image from any https host,
 *  a fixed overlay). */
export function getChipStyle(color: string): { background: string; color: string; border: string } {
  const c = normalizeHex6(safeTagColor(color));
  return { background: `${c}22`, color: c, border: `1px solid ${c}55` };
}

/** Parsed `table-columns` JSON as the table can use it: an object of columns, each an
 *  array of `{ value, color }` with a string value and a hex colour. A column that isn't
 *  an array is left out (`{"Status": 5}` made `.find` throw and the table vanish), and so
 *  is an option without a string value; a bad colour turns grey (safeTagColor). Pure. */
export function sanitizeTableConfig(raw: unknown): TableColConfig {
  const out: TableColConfig = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [name, opts] of Object.entries(raw)) {
    // A column named so would set the object's prototype instead of a key.
    if (name === "__proto__" || !Array.isArray(opts)) continue;
    out[name] = opts
      .filter((o): o is { value: string; color?: unknown } => !!o && typeof o === "object" && typeof o.value === "string")
      .map((o) => ({ value: o.value, color: safeTagColor(o.color) }));
  }
  return out;
}

/** A column's options — its own key only: a column named "constructor" or "toString"
 *  has none, rather than Object's function of that name. */
export function columnOptions(config: TableColConfig | null | undefined, colName: string): ColOption[] | null {
  return config && Object.hasOwn(config, colName) ? config[colName] : null;
}

/** Replace one cell of a row, re-serializing the row in canonical spacing (a fill, a tag
 *  rename, a paste; a cell edit writes only its cell — setCellText). */
export function setCellInRow(line: string, colIndex: number, value: string): string {
  const cells = parseTableRow(line).map((c) => c.replace(/\\\|/g, "|"));
  while (cells.length <= colIndex) cells.push("");
  cells[colIndex] = value.trim();
  return "| " + cells.map((c) => c.replace(/\|/g, "\\|")).join(" | ") + " |";
}

/** What a cell edit writes: the row with one cell's text set (`value` with its pipes
 *  unescaped — they're escaped here). Only that cell's span is rewritten, as " value ",
 *  so the row's indent (a table inside a list item) and the other cells' spacing (a
 *  hand-aligned table) stay as they are; text that reads the same — line breaks spelled
 *  `<br>` or `<br/>` alike — leaves the row untouched. A cell past the row's end is
 *  added with the empty ones before it (that row comes back in canonical spacing) — not
 *  for nothing: a short row's missing cell visited and left empty stays missing.
 *  `canonical`: write the cell as " value " even when it reads the same — and make a
 *  missing one even empty, for a caret to go into (a page link picked in a new cell).
 *  A row without outer pipes (`a | b`) keeps its indent too, and its edge cell takes no
 *  padding outside it; an edge cell emptied there gets the row its pipes back — `  | b`
 *  read as a row of one cell. */
export function setCellText(line: string, colIndex: number, value: string, canonical = false): string {
  const span = cellSpans(line)[colIndex];
  if (!span) return !canonical && !value.trim() ? line : rowIndent(line) + setCellInRow(line, colIndex, value);
  const same = (a: string) => editTextToCell(cellToEditText(a));
  if (!canonical && same(line.slice(span.from, span.to).replace(/\\\|/g, "|")) === same(value)) return line;
  const v = value.trim().replace(/\|/g, "\\|");
  // No leading pipe: the first cell's span starts at the line's start, indent and all.
  const open = span.from === 0, shut = span.to === line.length;
  if (!v && (open || shut)) return rowIndent(line) + setCellInRow(line, colIndex, value);
  return `${open ? rowIndent(line) : line.slice(0, span.from) + " "}${v}${shut ? "" : " " + line.slice(span.to)}`;
}

/** The column tags once a paste rewrote the header row (`before` → `after`): a renamed
 *  column with tags takes them to its new name, as a typed rename does — they're keyed by
 *  the name, and stayed under the old one, gone from the column. All names at once, so
 *  two columns can swap theirs. Null when no column with tags was renamed. Pure. */
export function tagsAfterHeaderPaste(config: TableColConfig | null, before: string, after: string): TableColConfig | null {
  if (!config) return null;
  const name = (c: string | undefined) => (c ?? "").replace(/\\\|/g, "|").trim();
  const was = parseTableRow(before), now = parseTableRow(after);
  const renames = new Map<string, string>();
  now.forEach((cell, i) => {
    const oldName = name(was[i]), newName = name(cell);
    if (oldName && newName && oldName !== newName && columnOptions(config, oldName)) renames.set(oldName, newName);
  });
  if (!renames.size) return null;
  const out: TableColConfig = {};
  for (const [k, v] of Object.entries(config)) out[renames.get(k) ?? k] = v;
  return out;
}

/** Rewrite the cells of a column that hold a renamed tag — `renames` maps old → new.
 *  Every cell is mapped once, so two tags can swap names; untouched rows come back as
 *  they were, spacing and all. */
export function renameColumnValues(rows: string[], colIndex: number, renames: Map<string, string>): string[] {
  if (renames.size === 0) return rows;
  return rows.map((line) => {
    const cell = (parseTableRow(line)[colIndex] ?? "").replace(/\\\|/g, "|").trim();
    const to = renames.get(cell);
    return to === undefined ? line : setCellInRow(line, colIndex, to);
  });
}

/** Set (or clear) one column across every body row. */
export function fillTableColumn(rows: string[], colIndex: number, value: string): string[] {
  return rows.map((line) => setCellInRow(line, colIndex, value));
}

// ── Sorting ───────────────────────────────────────────────────────────────────

export type SortDir = "asc" | "desc";

// Wrappers that shouldn't affect ordering: `**Beta**` sorts next to `Alpha`, and a
// wikilink sorts under its target's name rather than under "[". Exported for tests.
export function plainCellText(raw: string): string {
  return raw
    // A pipe inside a cell is stored escaped (an alias would end the cell otherwise),
    // so unescape before the link patterns below can see it.
    .replace(/\\\|/g, "|")
    // No "[" inside a link's parts: with one, every "[" of a long run read on to the
    // cell's end, quadratic in its length. A link starts after the last "[" before it.
    .replace(/!?\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_m, target, alias) => alias || target)
    .replace(/!?\[([^[\]]*)\]\([^)[]*\)/g, "$1")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/[*_`~=]/g, "")
    .trim();
}

const CHECK_CELL_RE = /^-\s\[([ xX])\]/;

/** A cell's text without its sign, currency and percent: what's left to read as digits. */
function numberCore(text: string): { s: string; negative: boolean } {
  let s = text.trim().replace(/^\+/, "").replace(/^[−–]/, "-");
  s = s.replace(/^[$€£¥₽]\s*/, "").replace(/\s*[$€£¥₽%]$/, "");
  const negative = s.startsWith("-");
  return { s: negative ? s.slice(1).trim() : s, negative };
}

/** A cell that reads as a number: "12", "-3,5", "1 234", "1 234,5" (space thousands, the
 *  Russian way), "1,234.5" and "1,234,567" (the English way), "$12", "15 %", "12 ₽".
 *  A lone comma stays a decimal comma — "1,5" is one and a half, and "1,200" too unless
 *  `commaThousands` says the column writes thousands that way (isCommaThousandsColumn). */
export function parseCellNumber(text: string, commaThousands = false): number | null {
  const core = numberCore(text);
  let s = core.s;
  if (/^\d{1,3}([ \u00a0\u202f]\d{3})+([.,]\d+)?$/.test(s)) s = s.replace(/[ \u00a0\u202f]/g, "");
  else if (/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s) && (commaThousands || /,\d{3},|\./.test(s))) s = s.replace(/,/g, "");
  if (!/^\d+([.,]\d+)?$/.test(s)) return null;
  const n = parseFloat(s.replace(",", "."));
  return core.negative ? -n : n;
}

/** A column writes thousands with a comma ("$1,200", "15,000") when some cell has a
 *  three-digit comma group and none has a decimal comma of another length ("1,5",
 *  "1 234,25"): those say the comma is the decimal one, the Russian way, for the whole
 *  column. Decided per column, as isMonthFirstColumn does for dates — "1,200" read as 1.2
 *  sorted "$1,200" before "$80". A group is sure to be thousands when there are several
 *  ("1,234,567"), a dot after them ("1,234.50") or a currency ("$1,200", "1,200 ₽" — a
 *  price never has three decimals). A lone one among whole numbers ("1,250", "2", "10")
 *  reads either way — 1.25 kg the Russian way, 1250 the English — so the interface
 *  language decides (`decimalComma`): read as thousands it put a Russian 1,25 kg last.
 *  Pure but for that default — see tests. */
export function isCommaThousandsColumn(cells: string[], decimalComma = getLang() === "ru"): boolean {
  let sure = false;
  let lone = false;
  for (const cell of cells) {
    const { s } = numberCore(cell);
    if (/^(\d+,(\d{1,2}|\d{4,})|0,\d+)$/.test(s) || /^\d{1,3}([ \u00a0\u202f]\d{3})+,\d+$/.test(s)) return false;
    if (!/^[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/.test(s)) continue;
    if (/,\d{3},|\./.test(s) || /[$€£¥₽]/.test(cell)) sure = true;
    else lone = true;
  }
  return sure || (lone && !decimalComma);
}

// 28/09/2026, 28.09.2026, 28-09-26, "28 09 2026" ({{dateRU}}), optionally with a time.
const DMY_RE = /^(\d{1,2})[./\- ](\d{1,2})[./\- ](\d{4}|\d{2})(?:[ ,T]+(\d{1,2}):(\d{2}))?$/;
const ISO_DATE_RE = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/;

/** A two-digit year only counts with a two-digit day and month (28.09.26): a version
 *  number like 2.10.15 must stay text. */
function matchDMY(s: string): RegExpExecArray | null {
  const m = DMY_RE.exec(s.trim());
  if (!m || (m[3].length === 2 && (m[1].length !== 2 || m[2].length !== 2))) return null;
  return m;
}

/** A cell that reads as a date → a number that orders chronologically (yyyymmddhhmm).
 *  `dayFirst` decides 01/02/2026: 1 February — the app's own "Insert Date" order and
 *  the Russian one — unless the column is month-first (see isMonthFirstColumn). */
export function parseCellDate(text: string, dayFirst = true): number | null {
  const s = text.trim();
  let y: number, mo: number, d: number, h = 0, mi = 0;
  const iso = ISO_DATE_RE.exec(s);
  const dmy = iso ? null : matchDMY(s);
  if (iso) {
    [y, mo, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    if (iso[4] !== undefined) { h = Number(iso[4]); mi = Number(iso[5]); }
  } else if (dmy) {
    const [a, b] = [Number(dmy[1]), Number(dmy[2])];
    [d, mo] = dayFirst ? [a, b] : [b, a];
    y = Number(dmy[3]);
    if (dmy[3].length === 2) y += y < 70 ? 2000 : 1900;
    if (dmy[4] !== undefined) { h = Number(dmy[4]); mi = Number(dmy[5]); }
  } else {
    return null;
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  return ((y * 100 + mo) * 100 + d) * 10000 + h * 100 + mi;
}

/** A column is month-first (US 09/28/2026) when some date in it only makes sense that
 *  way — a middle number past 12 — and none reads day-first only. */
export function isMonthFirstColumn(cells: string[]): boolean {
  let monthFirst = false;
  for (const cell of cells) {
    const m = matchDMY(cell);
    if (!m) continue;
    const [a, b] = [Number(m[1]), Number(m[2])];
    if (a > 12 && b <= 12) return false;
    if (b > 12 && a <= 12) monthFirst = true;
  }
  return monthFirst;
}

/** Ordering key for one cell. `rank` pulls empties out of the sort entirely so they
 *  stay at the bottom in both directions; `num` orders configured options, numbers
 *  and checkboxes; `text` is the fallback. */
function sortKey(raw: string, options?: ColOption[], dayFirst = true, commaThousands = false): { rank: number; num: number | null; text: string } {
  const text = plainCellText(raw);
  if (!text) return { rank: 1, num: null, text: "" };

  // A configured column sorts in the order the options were defined — "todo,
  // doing, done" is the point of defining them, and alphabetical would scramble it.
  if (options && options.length > 0) {
    // By the cell as it's written first, as its chip and the window's count of other values
    // match it: the plain text drops "_", so "in_progress" read "inprogress", matched no
    // option and went after all of them. The plain text still lets "**done**" be "done".
    const written = raw.replace(/\\\|/g, "|").trim().toLowerCase();
    const at = (cell: string) => options.findIndex((o) => o.value.trim().toLowerCase() === cell);
    const byWritten = at(written);
    const idx = byWritten >= 0 ? byWritten : at(text.toLowerCase());
    if (idx >= 0) return { rank: 0, num: idx, text };
    // A value that isn't one of the options goes after all of them, still sorted.
    return { rank: 0, num: options.length, text };
  }

  const check = CHECK_CELL_RE.exec(text);
  if (check) return { rank: 0, num: check[1] === " " ? 0 : 1, text };

  const date = parseCellDate(text, dayFirst);
  if (date !== null) return { rank: 0, num: date, text };

  const num = parseCellNumber(text, commaThousands);
  if (num !== null) return { rank: 0, num, text };

  return { rank: 0, num: null, text };
}

/**
 * Reorder body rows by one column. Rows are returned untouched (never
 * re-serialized), so sorting a hand-spaced table doesn't reformat it.
 *
 * Dates sort by the day they name, in any of the usual spellings (see parseCellDate).
 * The sort is stable, so rows that tie keep the order they were dragged into.
 */
export function sortTableRows(rows: string[], colIndex: number, dir: SortDir, options?: ColOption[]): string[] {
  const sign = dir === "desc" ? -1 : 1;
  const cells = rows.map((line) => plainCellText(parseTableRow(line)[colIndex] ?? ""));
  const dayFirst = !isMonthFirstColumn(cells);
  const commaThousands = isCommaThousandsColumn(cells);
  return rows
    .map((line, i) => ({ line, i, key: sortKey(parseTableRow(line)[colIndex] ?? "", options, dayFirst, commaThousands) }))
    .sort((a, b) => {
      // Outside the direction flip on purpose: blanks belong at the bottom either way.
      if (a.key.rank !== b.key.rank) return a.key.rank - b.key.rank;
      if (a.key.num !== null && b.key.num !== null && a.key.num !== b.key.num) {
        return (a.key.num - b.key.num) * sign;
      }
      const byText = a.key.text.localeCompare(b.key.text, undefined, { numeric: true, sensitivity: "base" });
      return byText !== 0 ? byText * sign : a.i - b.i;
    })
    .map((e) => e.line);
}

// ── Checkbox columns ──────────────────────────────────────────────────────────
// Not a stored column type: a column "is" checkboxes when its cells are, so the
// markdown stays the truth and nothing can go stale against it. A cell keeps its
// text when the box is added or taken away, and every line of a multi-line cell
// gets its own box (that's how a cell with several lines already renders).

/** True when the column holds only checkbox lines (blank cells don't count against it). */
export function isCheckboxColumn(rows: string[], colIndex: number): boolean {
  const filled = rows
    .map((line) => parseTableRow(line)[colIndex] ?? "")
    .filter((cell) => cell.trim());
  if (filled.length === 0) return false;
  return filled.every((cell) => parseCellLines(cell).every((l) => l.kind === "check"));
}

/** `text` / `- text` → `- [ ] text`; an empty cell becomes an empty unticked box. */
function toCheckboxCell(raw: string): string {
  if (!raw.trim()) return "- [ ]";
  const lines = parseCellLines(raw).map((l) => {
    if (l.kind === "check") return `- [${l.checked ? "x" : " "}] ${l.content}`;
    return `- [ ] ${l.content}`;
  });
  return editTextToCell(lines.join("\n"));
}

/** Drop the boxes, keep the text. A box with nothing in it leaves an empty cell. */
function fromCheckboxCell(raw: string): string {
  const lines = parseCellLines(raw).map((l) => (l.kind === "check" ? l.content : l.kind === "bullet" ? `- ${l.content}` : l.content));
  return editTextToCell(lines.join("\n"));
}

/** Turn a whole column into checkboxes, or back into plain text. */
export function setCheckboxColumn(rows: string[], colIndex: number, on: boolean): string[] {
  return rows.map((line) => {
    // Unescaped going in, because setCellInRow escapes on the way out — handing it a
    // cell still holding `\|` escaped the backslash itself, and every on/off cycle
    // added another one (`[[Note\|alias]]` → `[[Note\\|alias]]` → …).
    const raw = (parseTableRow(line)[colIndex] ?? "").replace(/\\\|/g, "|");
    return setCellInRow(line, colIndex, on ? toCheckboxCell(raw) : fromCheckboxCell(raw));
  });
}

// ── Pasting a range ───────────────────────────────────────────────────────────

/** A delimiter row (`| --- | :---: |`): cells of dashes, a colon allowed at either side,
 *  between an optional pipe at each end. Split by hand: the regex it was,
 *  /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/, backtracked quadratically over a long
 *  run of blanks — on every line under a row, each time the editor looks for tables. */
export function isDelimiterRow(text: string): boolean {
  let s = text.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").every((cell) => /^:?-+:?$/.test(cell.trim()));
}

/** Split tab-separated text the way spreadsheets write it: a field with a tab, newline or
 *  quote inside is quoted, its quotes doubled ("a ""b""" → a "b"). A field is quoted only
 *  when its quote closes right before a tab, a line break or the end, as a spreadsheet
 *  writes it: a web page's table comes with such text too, and its cell `"Hello" she
 *  said` lost its quotes, while one that opened a quote and never closed it swallowed
 *  the lines after it. With `quotes` off a line is a row and a tab ends a cell, nothing
 *  else: the reading tried when the quoted one disagrees with the clipboard's HTML table. */
function parseTsv(text: string, quotes = true): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  const s = text.replace(/\r\n?/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const quoted = quotes && ch === '"' && field === "" ? quotedField(s, i) : null;
    if (quoted) { field = quoted.text; i = quoted.end; }
    else if (ch === "\t") { row.push(field); field = ""; }
    else if (ch === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/** The quoted field whose opening quote is `s[at]`: its text (doubled quotes undone) and
 *  where its closing quote is — null when none closes it before a tab, a line break or
 *  the end, and the quote is then just a character of the field. */
function quotedField(s: string, at: number): { text: string; end: number } | null {
  let text = "";
  for (let from = at + 1; ;) {
    const q = s.indexOf('"', from);
    if (q < 0) return null;
    text += s.slice(from, q);
    if (s[q + 1] === '"') { text += '"'; from = q + 2; continue; }
    const next = s[q + 1];
    return next === undefined || next === "\t" || next === "\n" ? { text, end: q } : null;
  }
}

/** Clipboard text that is a grid of cells: a spreadsheet range (tab-separated) or a
 *  markdown table (what "copy" in a table produces). Plain text — even over several
 *  lines — is not a grid: null, and it pastes into the one cell as before. Nor is text
 *  that merely holds a tab: a line from a code editor ("\tindented") emptied the cell and
 *  spilled into the next column. Tab-separated text is a grid when the clipboard carries
 *  an HTML table beside it (`htmlRows`, its row count from htmlTableRows — spreadsheets
 *  write one), or when it's several rows of the same two or more fields. */
export function parseClipboardGrid(text: string, htmlRows = 0): string[][] | null {
  const lines = trimNewlinesEnd(text.replace(/\r\n?/g, "\n")).split("\n");
  if (lines.length > 0 && lines.every((l) => l.trim().startsWith("|"))) {
    const rows = lines.filter((l) => !isDelimiterRow(l)).map((l) => parseTableRow(l).map((c) => c.replace(/\\\|/g, "|")));
    return rows.length > 0 ? rows : null;
  }
  if (!text.includes("\t")) return null;
  const body = trimNewlinesEnd(text);
  let rows = parseTsv(body);
  // A web table's cell that opens a quote closing some rows down (`"Hello` … `world"`)
  // read as one quoted field and merged those rows into one. When the HTML table has a
  // row for each line and not for each quoted row, the quotes are just characters; a
  // spreadsheet's quoted cell agrees with its HTML and keeps its reading.
  if (htmlRows > 0 && rows.length !== htmlRows && body.includes('"')) {
    const plain = parseTsv(body, false);
    if (plain.length === htmlRows) rows = plain;
  }
  if (rows.length === 0) return null;
  if (htmlRows > 0) return rows;
  const width = rows[0].length;
  return rows.length > 1 && width > 1 && rows.every((r) => r.length === width) ? rows : null;
}

/** `text` without the line breaks at its end: /\n+$/ went quadratic on a long run of them. */
function trimNewlinesEnd(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === "\n") end--;
  return text.slice(0, end);
}

/** One column copied from a spreadsheet (Excel, Numbers, Google Sheets, LibreOffice): its
 *  text has no tab, only a line per cell, so parseClipboardGrid takes it for plain text
 *  and it went into one cell. The clipboard's HTML holds the range as a table of
 *  `htmlRows` rows (htmlTableRows), and the text is that column only when it has a line
 *  for each of them — text copied around a table (a page's paragraphs and all) stays one
 *  cell's text. Empty cells at the bottom are lines of their own. Pure — see tests. */
export function parseClipboardColumn(text: string, htmlRows: number): string[][] | null {
  if (htmlRows < 2 || text.includes("\t")) return null;
  const s = text.replace(/\r\n?/g, "\n");
  // Quoted as a spreadsheet writes it first; then with quotes as plain characters, for a
  // web page's cell that opens a quote closing some lines down — read as one cell, the
  // column didn't match the table and the paste fell back to one cell.
  for (const quotes of [true, false]) {
    const rows = parseTsv(s, quotes);
    // The line break at the end closes the last cell (Excel) — or, empty, is that cell.
    if (rows.length + 1 === htmlRows && s.endsWith("\n")) rows.push([""]);
    if (rows.length === htmlRows) return rows;
    if (!s.includes('"')) break; // the same reading again
  }
  return null;
}

/** How many rows the table in clipboard HTML has — 0 with no table. Spreadsheets put a
 *  copied range there as a <table> beside its text. Counted, not parsed: it's only held
 *  against the text's lines (parseClipboardColumn). */
export function htmlTableRows(html: string): number {
  if (!/<table[\s>]/i.test(html)) return 0;
  return (html.match(/<tr[\s>]/gi) ?? []).length;
}

/** Put a grid into a table block (header, delimiter, body rows — the delimiter without
 *  its config comment) from cell (`startRow` line index, `startCol`) on. The table grows
 *  to fit: new columns get "---" in the delimiter, new rows come empty. A value's line
 *  breaks become `<br>`, pipes are escaped. Only what the paste changes is rewritten — a
 *  cell's own text (setCellText), a row that grows — and every row keeps its indent: a
 *  word pasted over one cell re-spaced the whole table and took it out of its list item. */
export function pasteGridIntoRows(lines: string[], startRow: number, startCol: number, grid: string[][]): string[] {
  const out = [...lines];
  const width = Math.max(...grid.map((r) => r.length));
  const cols = Math.max(parseTableRow(out[0] ?? "").length, startCol + width);
  const pad = (line: string, filler: string) => {
    const cells = parseTableRow(line);
    if (cells.length >= cols) return line;
    while (cells.length < cols) cells.push(filler);
    return rowIndent(line) + serializeRow(cells);
  };
  // Grid row r lands on line index: the header takes row 0, the delimiter is skipped.
  const lineOf = (r: number) => (startRow === 0 ? (r === 0 ? 0 : r + 1) : startRow + r);
  const lastLine = lineOf(grid.length - 1);
  const indent = rowIndent(out[0] ?? "");
  while (out.length <= lastLine) out.push(indent + serializeRow(Array(cols).fill("")));
  for (let i = 0; i < out.length; i++) out[i] = pad(out[i], i === 1 ? "---" : "");
  grid.forEach((cells, r) => {
    const li = lineOf(r);
    cells.forEach((value, c) => { out[li] = setCellText(out[li], startCol + c, editTextToCell(value)); });
  });
  return out;
}

// ── Copying a range ───────────────────────────────────────────────────────────

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Cells as an HTML table — the clipboard flavour spreadsheets read to spread a range
 *  into cells (Google Sheets puts markdown text one whole line per cell). A value is
 *  the cell's source text: pipes unescaped, `<br>` kept as a line break in the cell. */
export function gridToHtmlTable(rows: string[][]): string {
  const cell = (raw: string) => `<td>${raw.replace(/\\\|/g, "|").split(BR_RE).map(escapeHtml).join("<br>")}</td>`;
  return `<meta charset="utf-8"><table>${rows.map((r) => `<tr>${r.map(cell).join("")}</tr>`).join("")}</table>`;
}

// ── Moving between cells ──────────────────────────────────────────────────────

export type CellDir = "down" | "up" | "right" | "left";
export interface CellStep { row: number; col: number; insertRow: boolean; exit: "up" | "down" | null }

/** Where a move from a cell lands. Rows are table line indexes: 0 the header, 1 the
 *  delimiter (never a target), 2… the body; `lastRow` is the last body line (1 when there
 *  is none). `allowInsert`: Enter/Tab off the last cell appends a row. Arrows don't —
 *  ↓ off the bottom and ↑ off the header leave the table (`exit`) instead. */
export function stepCell(dir: CellDir, row: number, col: number, cols: number, lastRow: number, allowInsert: boolean): CellStep {
  const firstBody = 2;
  const stay: CellStep = { row, col, insertRow: false, exit: null };
  if (dir === "right" && col < cols - 1) return { ...stay, col: col + 1 };
  if (dir === "left" && col > 0) return { ...stay, col: col - 1 };
  if (dir === "left") {
    if (row > firstBody) return { ...stay, row: row - 1, col: cols - 1 };
    if (row === firstBody) return { ...stay, row: 0, col: cols - 1 };
    return stay; // header, first column: nowhere to go
  }
  if (dir === "up") {
    if (row > firstBody) return { ...stay, row: row - 1 };
    if (row === firstBody) return { ...stay, row: 0 };
    return { ...stay, exit: "up" };
  }
  // "down", or "right" wrapping off the last column → the next row.
  const next = { row: row === 0 ? firstBody : row + 1, col: dir === "right" ? 0 : col };
  if (next.row <= lastRow) return { ...stay, ...next };
  if (allowInsert) return { ...stay, row: lastRow + 1, col: next.col, insertRow: true };
  return dir === "down" ? { ...stay, exit: "down" } : stay;
}

/** stepCell, stepping on over the cells that open no editor (`closed`: one holding only
 *  checkboxes), as a spreadsheet's Tab skips a locked cell — landing on one closed the
 *  editor and left the focus nowhere. A new row or leaving the table ends the walk; a
 *  walk with nowhere further to go stays where it started. Leaving is from the cell the
 *  walk started at (`exit` with its row and column): the last box passed is no place to
 *  open, and the caller took a moved row for a cell to reopen. Enter down a column of
 *  boxes leaves the table below, as ↓ does, rather than adding a row there — Enter on a
 *  checkbox column's header (a rename) appended an empty row each time. Tab off the last
 *  cell that opens still adds one, as in a word processor's table. */
export function stepOpenCell(
  dir: CellDir, row: number, col: number, cols: number, lastRow: number, allowInsert: boolean,
  closed: (row: number, col: number) => boolean,
): CellStep {
  let step = stepCell(dir, row, col, cols, lastRow, allowInsert);
  let skipped = false;
  for (let n = 0; n <= cols * (lastRow + 1) && !step.insertRow && !step.exit && closed(step.row, step.col); n++) {
    const next = stepCell(dir, step.row, step.col, cols, lastRow, allowInsert);
    if (next.row === step.row && next.col === step.col && !next.insertRow && !next.exit) break;
    step = next;
    skipped = true;
  }
  if (step.exit) return { row, col, insertRow: false, exit: step.exit };
  if (step.insertRow && skipped && dir === "down") return { row, col, insertRow: false, exit: "down" };
  if (!step.insertRow && closed(step.row, step.col)) return { row, col, insertRow: false, exit: null };
  return step;
}

// ── Cell editing UI ───────────────────────────────────────────────────────────
// The decisions behind livePreview's table widget, kept here so they're testable
// without a DOM. All widths/positions are plain numbers the caller measured.

/** Width for the column a cell is being typed in: as wide as the text needs, never
 *  narrower than it was when editing began, and no wider than `room` — what's left
 *  before the table outgrows the page (null: no cap, for a header, which never
 *  wraps and pushes the table past the edge the same way once it's saved). */
export function editedColumnWidth(start: number, need: number, room: number | null): number {
  return Math.max(start, room === null ? need : Math.min(need, room));
}

/** Top edge of a tag column's option list: under the line the tag sits on, or under
 *  the pointer when the click landed lower in the cell. Never the cell's bottom
 *  edge — beside a neighbour's wrapped text a row is several lines tall, and the
 *  list opened a row or more below the click. */
export function tagMenuAnchorY(lineBottom: number, pointerY: number | null): number {
  return pointerY !== null && pointerY > lineBottom ? pointerY : lineBottom;
}

/** Whether a key pressed while a range of cells is selected is meant for the range.
 *  A text field outside the table (the sidebar's new-folder name, a modal, another
 *  note) keeps its own keys — Backspace there used to wipe the selected cells. */
export function keyBelongsToCellRange(
  target: { tagName: string; isContentEditable: boolean } | null,
  where: "table" | "editor" | "elsewhere",
): boolean {
  if (!target || where !== "elsewhere") return true;
  return !target.isContentEditable && !/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

/** A note the "[[" list of a cell offers: its name, the folder shown beside it (only
 *  when another note has the same name) and what goes between the brackets. */
export interface CellLinkChoice { name: string; folder: string; target: string }

/** The notes "[[`partial`" completes to in a cell, by name, at most `cap` (`root`: the
 *  vault, null when unknown). A name two notes share comes with its folder, shown and
 *  written ([[Work/Plan]]) as Link to page does it: both were listed as a bare "Plan",
 *  and either pick wrote [[Plan]], which resolves to the nearer one. */
export function cellLinkChoices(paths: string[], root: string | null, partial: string, cap = 8): CellLinkChoice[] {
  const base = (root ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const notes = paths.map((p) => {
    const norm = p.replace(/\\/g, "/");
    const rel = base && norm.startsWith(base + "/") ? norm.slice(base.length + 1) : null;
    const name = norm.slice(norm.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    // Outside the vault (or no vault known) there's no vault path to write: the name only.
    const folder = rel?.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    return { name, folder, path: rel === null ? null : rel.replace(/\.md$/i, "") };
  }).filter((n) => n.name);
  const count = new Map<string, number>();
  for (const n of notes) count.set(n.name, (count.get(n.name) ?? 0) + 1);
  const wanted = foldPath(partial);
  return notes.filter((n) => foldPath(n.name).includes(wanted)).slice(0, cap).map((n) => {
    const clash = (count.get(n.name) ?? 0) > 1 && n.path !== null;
    return { name: n.name, folder: clash ? n.folder : "", target: clash ? n.path! : n.name };
  });
}
