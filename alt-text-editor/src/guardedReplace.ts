// Replace against the editor's guards. A match on text the editor keeps whole — a code
// block's hidden fence line ("```python"), a callout's hidden mark, an answer inside a
// Descartes square — is refused by that guard's transaction filter, and one refused
// change took every other one in its transaction down with it: Replace all replaced
// nothing while the find bar counted the matches.

import { ChangeSet, type EditorState, type Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { findCallouts, guardedRanges } from "./callouts";
import { descartesBlocks } from "./descartesBlock";
import { getFmEnd } from "./editorUtils";
import { closedFences } from "./fenceGuard";
import { tablesIn } from "./livePreview";

export interface PlannedChange { from: number; to: number; insert: string }

/** Whether `tr` made `changes` (in order, not overlapping) as planned: its note is the
 *  planned one. A guard refusing leaves it unchanged; one taking back part of it (a
 *  square's guard, with several carets) leaves it otherwise — a deletion taken back too,
 *  which a look at each change's spot took for made. Line breaks a filter adds after the
 *  note's end (under a callout or a square ending it, under YAML left with no body)
 *  don't count against it. */
export function madeAsPlanned(tr: Transaction, changes: PlannedChange[]): boolean {
  if (!tr.docChanged || !changes.length) return false;
  const start = tr.startState.doc, now = tr.newDoc;
  const planned = ChangeSet.of(changes, start.length).apply(start);
  if (now.length < planned.length || !/^\n*$/.test(now.sliceString(planned.length))) return false;
  return (now.length > planned.length ? now.slice(0, planned.length) : now).eq(planned);
}

/** Where a change (`from` < `to`) is refused, as [a, b]: one with from < b && to > a. */
type Span = [number, number];

/** Whether `changes` (in order, not overlapping) take the character at `pos` away — a
 *  halving search for the first one ending past it. */
function takes(changes: PlannedChange[], pos: number): boolean {
  let lo = 0, hi = changes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (changes[mid].to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo < changes.length && changes[lo].from <= pos;
}

/** Where in a table's column-config line (`text`, starting at `at`) a match may be
 *  replaced: a column's name — a key of the top object — and an option's "value", as
 *  their JSON strings hold them between the quotes and any escapes ("Say \"hi\"" → "Say ",
 *  "hi"). So a tag or a column renames with its cells, while the line's keys, colours,
 *  punctuation and "<!-- table-columns:" mark stay what they are. In order. */
function configNames(text: string, at: number): Span[] {
  const out: Span[] = [];
  const stack: { obj: boolean; key: string | null }[] = [];
  for (let i = text.indexOf("{"); i >= 0 && i < text.length; i++) {
    const ch = text[i], top = stack[stack.length - 1];
    if (ch === "{" || ch === "[") stack.push({ obj: ch === "{", key: null });
    else if (ch === "}" || ch === "]") { stack.pop(); if (!stack.length) break; }
    else if (ch === ",") { if (top?.obj) top.key = null; }
    else if (ch === '"') {
      const runs: Span[] = [];
      let s = i + 1, j = i + 1;
      for (; j < text.length && text[j] !== '"'; j++) {
        if (text[j] !== "\\") continue;
        if (j > s) runs.push([at + s, at + j]);
        j += text[j + 1] === "u" ? 5 : 1;
        s = j + 1;
      }
      if (j > s) runs.push([at + s, at + j]);
      const isKey = !!top?.obj && top.key === null;
      if (isKey ? stack.length === 1 : top?.obj && stack.length === 3 && top.key === "value") out.push(...runs);
      if (isKey) top.key = text.slice(i + 1, j);
      i = j;
    }
  }
  return out;
}

/** The text the guards keep whole, worked out once: a closed code block's fence lines
 *  (fenceGuard — touched at either end too), unless `changes` take both of them away at
 *  once, first and last character each — gone, which that guard lets through ("```" → ""
 *  unwraps a block, "```" → "~~~" switches it); a callout's marks (callouts.ts, as its
 *  guard reads them), a Descartes square (its window edits it: the integrity guard,
 *  touched at either end too), the YAML (EditorPane's guard clips an edit reaching into
 *  it). And what no guard keeps but nobody sees: a table's column-config line, hidden
 *  above it (by the decoration marked tableConfig, livePreview) — "color" → "colour" took
 *  its tag colours, "table" → "chart" the whole config, and the toast counted them. All
 *  of it but its names (configNames): kept whole, "todo" → "backlog" renamed the cells
 *  but not the tag (they lost its colour), "Status" → "State" the header but not its key
 *  (no longer a tag column). Whole again when `changes` write a quote, a backslash or a
 *  line break — JSON would have to escape them. The drawings' guard in EditorPane (an
 *  excalidraw fence kept at its line's start) can't refuse a match, which never holds a
 *  line break. A table's structure, which no guard keeps either: its delimiter row (hidden
 *  — "--" → "—" made its "| --- |" text, and the table fell apart into raw pipes) and the
 *  unescaped pipes between its cells ("|" → "/" took them all). Sorted, merged. */
function guardedSpans(state: EditorState, changes: PlannedChange[]): Span[] {
  const doc = state.doc;
  const spans: Span[] = [];
  const fm = getFmEnd(doc.sliceString(0, Math.min(8000, doc.length)));
  if (fm) spans.push([0, fm]);
  for (const f of closedFences(state)) {
    const lines = [doc.line(f.open), doc.line(f.close)];
    if (lines.every((l) => takes(changes, l.from) && takes(changes, l.to - 1))) continue;
    for (const l of lines) spans.push([l.from - 1, l.to + 1]);
  }
  for (const c of findCallouts((n) => doc.line(n).text, doc.lines)) {
    const g = guardedRanges(doc, c);
    spans.push(g.head, g.foot);
  }
  for (const b of descartesBlocks(state)) spans.push([b.from - 1, b.to + 1]);
  for (const set of state.facet(EditorView.decorations)) {
    if (typeof set === "function") continue;
    set.between(0, doc.length, (from, to, deco) => {
      if (!deco.spec.tableConfig) return;
      // Only what's written into this line: a cell's pipe escaped (tablePipesEscaped) is
      // no quote or backslash here.
      const escaped = changes.some((c) => c.from >= from && c.to <= to && JSON.stringify(c.insert) !== `"${c.insert}"`);
      let a = from;
      for (const [s, e] of escaped ? [] : configNames(doc.sliceString(from, to), from)) { spans.push([a, s]); a = e; }
      spans.push([a, to]);
    });
  }
  for (const tb of tablesIn(state)) {
    for (let n = tb.fromLine; n <= tb.toLine; n++) {
      const line = doc.line(n);
      if (n === tb.fromLine + 1) { spans.push([line.from, line.to]); continue; }
      for (const m of line.text.matchAll(/(?<!\\)\|/g)) spans.push([line.from + m.index, line.from + m.index + 1]);
    }
  }
  spans.sort((x, y) => x[0] - y[0]);
  const merged: Span[] = [];
  for (const [a, b] of spans) {
    const last = merged[merged.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** Whether `c` lies inside one of `tables` (in order, apart) — a halving search for the
 *  last one starting at or before it. `tables.some` for every match, here and in
 *  wallsKept, made Replace all quadratic: 2,000 tables and 28,000 matches took 0.3 s in
 *  tablePipesEscaped alone. */
function inTable(tables: readonly { from: number; to: number }[], c: PlannedChange): boolean {
  let lo = 0, hi = tables.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tables[mid].from <= c.from) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && c.to <= tables[lo - 1].to;
}

/** `changes` (in order) written into a table row as a cell writes it: a pipe in what each
 *  writes escaped — raw, "a | b" split the cell and the row got a cell more than its
 *  header; a backslash it ends with kept off the cell's wall by a space ('| C:\ |') — the
 *  table reads any "\" before a pipe as an escape, and '|a|X|', "a" → "C:\" made one cell
 *  of two. A match starting on an escaped pipe takes its backslash along: "|" → "/" left
 *  'x \/ y', the backslash shown. Pure — see tests. */
export function tablePipesEscaped(state: EditorState, changes: PlannedChange[]): PlannedChange[] {
  const tables = tablesIn(state);
  if (!tables.length) return changes;
  const doc = state.doc;
  const at = (pos: number) => (pos < 0 || pos >= doc.length ? "" : doc.sliceString(pos, pos + 1));
  return changes.map((c, i) => {
    if (!inTable(tables, c)) return c;
    let from = c.from, insert = c.insert.replace(/(?<!\\)\|/g, "\\|");
    if (at(from) === "|" && at(from - 1) === "\\" && (i === 0 || changes[i - 1].to < from)) from--;
    if (insert.endsWith("\\") && at(c.to) === "|" && at(c.to - 1) !== "\\") insert += " ";
    return from === c.from && insert === c.insert ? c : { from, to: c.to, insert };
  });
}

/** How many pipes in `s` divide cells — the unescaped ones, as parseTableRow splits a row —
 *  past its first character, which is only what comes before (read as an escape or not). */
function walls(s: string): number {
  let n = 0;
  for (let i = 1; i < s.length; i++) if (s[i] === "|" && s[i - 1] !== "\\") n++;
  return n;
}

/** `changes` (in order, clear of the guarded spans) less any that would change which pipes
 *  of a table row divide its cells — a backslash left right before a wall ('|a\b|', "b" →
 *  "" made one cell of two), or one taken off an escaped pipe ("\" → "" on 'x \| y': a cell
 *  more, and "Replaced 1"). A change reaches only the pipe right after it (the ones it
 *  writes are escaped, the walls it would cover are guarded), so each is checked there,
 *  in the text the changes kept before it leave. */
function wallsKept(state: EditorState, changes: PlannedChange[]): PlannedChange[] {
  const tables = tablesIn(state);
  if (!tables.length) return changes;
  const doc = state.doc;
  const out: PlannedChange[] = [];
  // Where the last change kept ends, and the character it leaves before that spot.
  let end = -1, tail = "";
  for (const c of changes) {
    const line = doc.lineAt(c.from);
    const before = end === c.from ? tail : c.from > line.from ? doc.sliceString(c.from - 1, c.from) : "";
    if (c.to <= line.to && inTable(tables, c)) {
      const pre = before || " ", after = doc.sliceString(c.to, Math.min(c.to + 1, line.to));
      if (walls(pre + doc.sliceString(c.from, c.to) + after) !== walls(pre + c.insert + after)) continue;
    }
    out.push(c);
    end = c.to;
    tail = c.insert ? c.insert[c.insert.length - 1] : before;
  }
  return out;
}

/** Whether `c` stays clear of every span — a halving search for the first one ending
 *  past its start. */
function clear(spans: Span[], c: PlannedChange): boolean {
  let lo = 0, hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (spans[mid][1] <= c.from) lo = mid + 1;
    else hi = mid;
  }
  return lo === spans.length || spans[lo][0] >= c.to;
}

/** How many tries passingChanges gets when a guard it doesn't know refuses: each runs
 *  every filter over the whole note. */
export const BISECT_TRIES = 32;

function bisect(state: EditorState, changes: PlannedChange[], userEvent: string, budget: { tries: number }): PlannedChange[] {
  if (!changes.length || budget.tries === 0) return [];
  budget.tries--;
  if (madeAsPlanned(state.update({ changes, userEvent }), changes)) return changes;
  if (changes.length === 1) return [];
  const half = changes.length >> 1;
  return [...bisect(state, changes.slice(0, half), userEvent, budget), ...bisect(state, changes.slice(half), userEvent, budget)];
}

/** The planned changes (in order, not overlapping) the state's filters let through. The
 *  ones on text a guard keeps whole, or on a hidden table config line (but for a name in
 *  it), and the ones that would move a table row's cell walls (wallsKept), are left out
 *  up front, and the rest tried at once — one try. Found by halves, one
 *  try for a match, a note with a thousand code blocks froze for seconds (every filter
 *  walks the whole note on each). Only a guard not known here still gets tried by halves,
 *  up to BISECT_TRIES; what they don't reach is left. Dispatched together they're one ⌘Z
 *  step. Pure — see tests. */
export function passingChanges(state: EditorState, changes: PlannedChange[], userEvent: string): PlannedChange[] {
  const spans = guardedSpans(state, changes);
  return bisect(state, wallsKept(state, changes.filter((c) => clear(spans, c))), userEvent, { tries: BISECT_TRIES });
}
