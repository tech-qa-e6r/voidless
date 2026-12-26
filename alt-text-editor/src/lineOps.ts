// Line commands that know about collapsed items: the move on ⌥↑/↓ and ⌃↑/↓, the copy
// on ⇧⌥↑/↓, and the deletion of a collapsed item on ⌘⌫/⌘⌦.
//
// A collapsed item is one line on screen and a whole block in the document, and the
// stock command only ever sees the one line: it walked the moved line into the hidden
// children of its neighbour, and its rewrite killed every fold it touched, springing the
// neighbours open. Here the move works on whole blocks — same cure as `sortTasks`.
//
// A list item is such a block open or collapsed: its nested items are part of it. The
// stock move took the item's line alone — under its own child, which then sat orphaned
// above it — and a neighbour's children were stepped into one line at a time.

import { EditorView } from "@codemirror/view";
import { ChangeSet, EditorSelection, EditorState, Facet, type StateEffect, type TransactionSpec } from "@codemirror/state";
import { moveLineUp, moveLineDown, copyLineUp, copyLineDown } from "@codemirror/commands";
import { foldedRanges, foldEffect, syntaxTree } from "@codemirror/language";
import { renumberChanges } from "./listNumbering";
import { getFmEnd } from "./editorUtils";

/** A collapsed range as line indices: the line that heads it and its last hidden line. */
export type FoldSpan = { head: number; end: number; /** a block drawn as one, not a fold */ atomic?: boolean };

/** Blocks drawn as one over their lines (a Descartes square, a table): moved, copied and
 *  stepped over whole, as a collapsed section is — a line move took one hidden line of
 *  one. `keepOnDelete`: ⌘⌫ with the caret at its edge keeps its platform meaning rather
 *  than taking the whole block (a table's end is where the caret rests after one). */
export const atomicLineBlocks = Facet.define<(state: EditorState) => readonly { from: number; to: number; keepOnDelete?: boolean }[]>();

const span = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

/** Widen a line range until no fold straddles its edges: a fold that starts inside it
 *  pulls its hidden lines in, and one that swallows the start pulls the range up to the
 *  fold's own head. Folds nest, so repeat until it settles. */
function growOverFolds(folds: FoldSpan[], start: number, end: number): [number, number] {
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folds) {
      if (f.head >= start && f.head <= end && f.end > end) { end = f.end; grew = true; }
      if (f.head < start && f.end >= start) { start = f.head; grew = true; }
    }
  }
  return [start, end];
}


/** The lines a delete-line should take: the selected ones plus everything folded under
 *  them, so a collapsed item goes whole instead of spilling its children. 0-based
 *  inclusive. Pure — see tests. */
export function planLineDelete(
  folds: FoldSpan[], selStart: number, selEnd: number,
): { from: number; to: number } {
  const [from, to] = growOverFolds(folds, Math.min(selStart, selEnd), Math.max(selStart, selEnd));
  return { from, to };
}

/**
 * Which lines a Ctrl-↑/↓ move rewrites, and in which order they end up. `order[k]` is
 * the original index of the line that lands at `from + k`, so the caller can follow
 * folds (and the caret) to their new place. A fold welds its lines into one block: the
 * moved item carries the children it hides, and a collapsed neighbour is stepped over
 * whole instead of being entered. All indices 0-based and inclusive; null at the
 * document edge, where nothing moves. Pure — see tests.
 */
export function planLineMove(
  total: number,
  folds: FoldSpan[],
  selStart: number,
  selEnd: number,
  forward: boolean,
): { from: number; to: number; order: number[] } | null {
  const [start, end] = growOverFolds(folds, Math.min(selStart, selEnd), Math.max(selStart, selEnd));

  if (forward) {
    if (end >= total - 1) return null;
    let nEnd = end + 1;
    for (let grew = true; grew; ) {
      grew = false;
      for (const f of folds) {
        if (f.head >= end + 1 && f.head <= nEnd && f.end > nEnd) { nEnd = f.end; grew = true; }
      }
    }
    return { from: start, to: nEnd, order: [...span(end + 1, nEnd), ...span(start, end)] };
  }

  if (start === 0) return null;
  let nStart = start - 1;
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folds) {
      if (f.head < nStart && f.end >= nStart) { nStart = f.head; grew = true; }
    }
  }
  return { from: nStart, to: end, order: [...span(start, end), ...span(nStart, start - 1)] };
}

const HEADING_RE = /^(#{1,6})\s/;
const ITEM_RE = /^(\s*)(?:[-*+]|\d+(?:\.\d+)*\.)\s/;
const indentOf = (text: string) => {
  let w = 0;
  for (const c of /^\s*/.exec(text)![0]) w += c === "\t" ? 4 - (w % 4) : 1;
  return w;
};

/** Line `idx` (0-based) as a list item to move or copy whole: not inside a code block,
 *  where "1. step" or a diff's "- old" is literal text — moved as a line, never renumbered. */
function isItemLine(state: EditorState, lines: string[], idx: number): boolean {
  if (!ITEM_RE.test(lines[idx])) return false;
  const line = state.doc.line(idx + 1);
  for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(line.from + /^\s*/.exec(line.text)![0].length, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText)$/.test(n.name)) return false;
  }
  return true;
}

/** The last line of the item on line `idx` with everything nested under it — blank
 *  lines inside count once a deeper line follows them. `idx` for a line with nothing
 *  under it, or one that isn't an item. */
export function itemEnd(lines: string[], idx: number): number {
  if (!ITEM_RE.test(lines[idx])) return idx;
  const indent = indentOf(lines[idx]);
  let end = idx;
  for (let k = idx + 1; k < lines.length; k++) {
    if (lines[k].trim() === "") continue;
    if (indentOf(lines[k]) <= indent) break;
    end = k;
  }
  return end;
}

/** A line range grown until every item in it has its children and no fold straddles
 *  an edge. Pure — see tests. */
export function growOverItems(lines: string[], folds: FoldSpan[], start: number, end: number): [number, number] {
  for (let grew = true; grew; ) {
    grew = false;
    [start, end] = growOverFolds(folds, start, end);
    for (let k = start; k <= end; k++) {
      const e = itemEnd(lines, k);
      if (e > end) { end = e; grew = true; }
    }
  }
  return [start, end];
}

/** Whether a nested item (indent > 0) landing on line `at` of `lines` still has a list
 *  above it to belong to: the nearest line with text above must be an item. Moved
 *  under a heading or a paragraph, or to the top of the note, it would sit there
 *  indented with no parent. */
function hasListAbove(lines: string[], at: number): boolean {
  let k = at - 1;
  while (k >= 0 && lines[k].trim() === "") k--;
  return k >= 0 && ITEM_RE.test(lines[k]);
}

/** The marker fixes an ordered list needs after the lines `from..to` (0-based, in the
 *  new document) were rewritten: the items there at `indent` count on from what
 *  precedes them, and the first of a list keeps the number its first line had. */
function numberingFixes(doc: EditorState["doc"], from: number, to: number, indent: number, firstMarker: string | null) {
  const followers: number[] = [];
  for (let n = from + 1; n <= to + 1; n++) {
    const text = doc.line(n).text;
    if (/^\s*\d+(?:\.\d+)*\.\s/.test(text) && indentOf(text) === indent) followers.push(n);
  }
  if (followers.length === 0) return [];
  const startFor = new Map<number, string>();
  if (firstMarker) startFor.set(followers[0], firstMarker);
  return renumberChanges(doc, { touched: [], followers, startFor });
}

/** `spec` with the ordered-list numbers fixed in the same transaction (see
 *  `numberingFixes`); the selection and the fold effects follow the fixes. */
function withNumbers(state: EditorState, spec: TransactionSpec & { effects: StateEffect<unknown>[] }, from: number, to: number, indent: number, firstMarker: string | null): TransactionSpec {
  const tr = state.update({ changes: spec.changes, filter: false });
  const fixes = numberingFixes(tr.newDoc, from, to, indent, firstMarker);
  if (fixes.length === 0) return spec;
  const fixSet = ChangeSet.of(fixes, tr.newDoc.length);
  const sel = spec.selection as EditorSelection;
  return {
    ...spec,
    changes: tr.changes.compose(fixSet),
    selection: sel.map(fixSet),
    effects: spec.effects.map((e) => {
      if (!e.is(foldEffect)) return e;
      const r = e.value as { from: number; to: number };
      return foldEffect.of({ from: fixSet.mapPos(r.from), to: fixSet.mapPos(r.to) });
    }),
  };
}

/** The marker an ordered item's line starts with ("3."), or null. */
const orderedMarker = (text: string) => /^\s*(\d+(?:\.\d+)*\.)\s/.exec(text)?.[1] ?? null;

/**
 * A collapsed heading or list item stepping past an open neighbour: the step is the
 * neighbour's whole section (or item with its children), not one line — a line at a
 * time walked the block into the middle of that section, and its body then sat under the
 * moved heading. The step ends where something of the block's own rank or higher starts,
 * so a section moving past a higher heading becomes its first subsection rather than
 * cutting its text off. `[start, end]` is the block (folds grown), 0-based. Null: not a
 * heading or an item, or nothing to step past. Pure — see tests.
 */
export function planStructuralMove(
  lines: string[], folds: FoldSpan[], start: number, end: number, forward: boolean, code: FoldSpan[] = [],
): { from: number; to: number; order: number[] } | null {
  const heading = HEADING_RE.exec(lines[start]);
  if (!heading && !ITEM_RE.test(lines[start])) return null;
  const level = heading ? heading[1].length : 0;
  const indent = indentOf(lines[start]);
  // Where a unit of the block's rank (or higher) starts. Never inside a code block (`code`:
  // its opening fence line to its last line): a bash or python "# comment" read as a
  // heading, and a collapsed section stepped into the code, landing under "```bash". A
  // block that is itself code (a YAML "- item") moves among its own lines as before.
  const inCode = (k: number) => (c: FoldSpan) => k > c.head && k <= c.end;
  const others = code.filter((c) => !inCode(start)(c));
  const startsUnit = (k: number) => {
    if (others.some(inCode(k))) return false;
    if (heading) { const m = HEADING_RE.exec(lines[k]); return !!m && m[1].length <= level; }
    return lines[k].trim() !== "" && indentOf(lines[k]) <= indent;
  };
  // Blank lines between the block and its neighbour stay between them, and those past
  // the neighbour's far side aren't its — the neighbour took the note's last empty line
  // along, and the block landed under a blank line it never had.
  const blank = (k: number) => lines[k].trim() === "";
  if (forward) {
    if (end >= lines.length - 1) return null;
    let gapEnd = end;
    while (gapEnd + 1 < lines.length && blank(gapEnd + 1)) gapEnd++;
    if (gapEnd >= lines.length - 1) return null;
    let k = gapEnd + 2;
    while (k < lines.length && !startsUnit(k)) k++;
    let [, unitEnd] = growOverFolds(folds, gapEnd + 1, k - 1);
    while (unitEnd > gapEnd + 1 && blank(unitEnd)) unitEnd--;
    return { from: start, to: unitEnd, order: [...span(gapEnd + 1, unitEnd), ...span(end + 1, gapEnd), ...span(start, end)] };
  }
  if (start === 0) return null;
  let gapStart = start;
  while (gapStart > 0 && blank(gapStart - 1)) gapStart--;
  if (gapStart === 0) return null;
  let k = gapStart - 1;
  while (k > 0 && !startsUnit(k)) k--;
  const [unitStart] = growOverFolds(folds, k, gapStart - 1);
  return { from: unitStart, to: end, order: [...span(start, end), ...span(gapStart, start - 1), ...span(unitStart, gapStart - 1)] };
}

/** Collapsed ranges as line indices. Every fold here runs end-of-line to end-of-line;
 *  one that doesn't was mangled by an earlier edit mapping it (the stock move left `to`
 *  on the *start* of the next line, which glues that line onto the head's row) — snap it
 *  back instead of carrying the damage along, so the next command heals it. */
function readFolds(state: EditorState, forDelete = false): FoldSpan[] {
  const folds: FoldSpan[] = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => {
    const a = state.doc.lineAt(from);
    let b = state.doc.lineAt(to);
    if (to === b.from && b.number > 1) b = state.doc.line(b.number - 1);
    if (b.number > a.number) folds.push({ head: a.number - 1, end: b.number - 1 });
  });
  const atomic: FoldSpan[] = [];
  for (const blocks of state.facet(atomicLineBlocks)) {
    for (const { from, to, keepOnDelete } of blocks(state)) {
      if (forDelete && keepOnDelete) continue;
      atomic.push({ head: state.doc.lineAt(from).number - 1, end: state.doc.lineAt(to).number - 1, atomic: true });
    }
  }
  // A fold that ends inside such a block (one folded before it was drawn as one) stops
  // above it — grown over it, ⌘⌫ on the fold's head took the block along.
  for (const f of folds) {
    const inside = atomic.find((a) => a.head <= f.end && f.end < a.end && f.head < a.head);
    if (inside) f.end = inside.head - 1;
  }
  return [...folds.filter((f) => f.end > f.head), ...atomic].sort((x, y) => x.head - y.head);
}

/** The note's fenced code blocks as line spans (0-based): the opening fence line to the
 *  closing one — or to the note's end, for a block nothing closes yet. */
function codeSpans(state: EditorState): FoldSpan[] {
  const out: FoldSpan[] = [];
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== "FencedCode") return;
      out.push({ head: state.doc.lineAt(n.from).number - 1, end: state.doc.lineAt(n.to).number - 1 });
      return false;
    },
  });
  return out;
}

/** The first line under the note's YAML (0-based), 0 without YAML. */
function bodyStartLine(state: EditorState): number {
  const fmEnd = getFmEnd(state.doc.sliceString(0, Math.min(8000, state.doc.length)));
  if (fmEnd === 0) return 0;
  const line = state.doc.lineAt(fmEnd);
  return line.from === fmEnd ? line.number - 1 : state.doc.lines;
}

/** The lines the caret's selection owns, as CodeMirror's own line commands count them:
 *  a selection that ends on a line's start doesn't own that line. 0-based inclusive. */
function selectedLines(state: EditorState): [number, number] {
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from);
  let last = state.doc.lineAt(sel.to);
  if (!sel.empty && sel.to === last.from) last = state.doc.lineAt(sel.to - 1);
  return [first.number - 1, last.number - 1];
}

/**
 * The whole move as one transaction — text, caret, the folds put back and an ordered
 * list's numbers kept in step. "stock" means a plain line with nothing collapsed in the
 * way, so CodeMirror's own command should answer; null means the block sits at the
 * document edge and nothing moves; "none" — a nested item would leave its list, and the
 * key is spent doing nothing. Split out from the command so a test can run it on a real
 * state.
 */
export function planMoveTransaction(
  state: EditorState, forward: boolean,
): TransactionSpec | "stock" | "none" | null {
  if (state.readOnly) return null;
  // Several carets to juggle — the stock command already gets it right.
  if (state.selection.ranges.length > 1) return "stock";

  const folds = readFolds(state);
  const sel = state.selection.main;
  const [firstLine, lastLine] = selectedLines(state);
  const lineTexts = state.doc.toJSON();
  // The YAML on top is a wall. The line under it took the closing "---" for a neighbour
  // and swapped with it; the YAML guard then cut the swap down to its body half, and
  // every press wrote one more "---" under the line.
  const top = bodyStartLine(state);
  if (top > 0 && !forward && firstLine <= top) return "none";
  // A list item goes with its children and a collapsed block steps past whole sections;
  // anything else line by line, hopping collapsed neighbours whole.
  let [blockStart, blockEnd] = growOverFolds(folds, firstLine, lastLine);
  const isItem = isItemLine(state, lineTexts, blockStart);
  if (!isItem && folds.length === 0) return "stock";
  if (isItem) [blockStart, blockEnd] = growOverItems(lineTexts, folds, blockStart, blockEnd);
  const collapsed = folds.some((f) => f.head === blockStart);
  // An open item steps one line, like any line, unless the line next to it is another
  // item (or a line of one) — that one it steps past whole, children and all. As a
  // section it jumped "Today:" and the blank line under it in one press. Only blank
  // lines up to the note's end (or the YAML) stay put: the last empty line stays last.
  const inBody = (k: number) => k >= top && k < lineTexts.length;
  const adjacent = forward ? blockEnd + 1 : blockStart - 1;
  let far = adjacent;
  while (inBody(far) && lineTexts[far].trim() === "") far += forward ? 1 : -1;
  const plainNeighbour = isItem && !collapsed && inBody(adjacent) && inBody(far)
    && (lineTexts[adjacent].trim() === ""
      || (!ITEM_RE.test(lineTexts[adjacent]) && indentOf(lineTexts[adjacent]) <= indentOf(lineTexts[blockStart])));
  // A block drawn as one steps a line at a time, whole — it's no heading or list item.
  const atomic = folds.some((f) => f.atomic && f.head === blockStart);
  const plan = (isItem || collapsed) && !plainNeighbour && !atomic
    ? planStructuralMove(lineTexts, folds, blockStart, blockEnd, forward, codeSpans(state))
    : planLineMove(state.doc.lines, folds, isItem ? blockStart : firstLine, isItem ? blockEnd : lastLine, forward);
  if (!plan) return null;
  if (top > 0 && plan.from < top) return "none";

  const blockIndent = indentOf(lineTexts[blockStart]);
  if (isItem && blockIndent > 0) {
    const size = blockEnd - blockStart + 1;
    const landing = forward ? plan.to - size + 1 : plan.from;
    const after = [...lineTexts.slice(0, plan.from), ...plan.order.map((i) => lineTexts[i])];
    if (!hasListAbove(after, landing)) return "none";
  }

  const text = plan.order.map((i) => state.doc.line(i + 1).text);
  const br = state.lineBreak; // CRLF on a Windows note — joining with a hard "\n" would corrupt it
  const from = state.doc.line(plan.from + 1).from;
  const to = state.doc.line(plan.to + 1).to;

  // Where each rewritten line starts once the block is in place — lets the folds and the
  // caret be expressed in the new document without reading it back.
  const movedTo = new Map<number, number>();
  let at = from;
  // One position per line break, whatever `br` is made of — CodeMirror counts it that way.
  plan.order.forEach((oldIdx, k) => { movedTo.set(oldIdx, at); at += text[k].length + 1; });
  const mapPos = (pos: number) => {
    const line = state.doc.lineAt(pos);
    // A selection ending on the next line's start (⇧↓) ends after the moved last line:
    // left where it was, it took in what the move put under the block, and the next
    // press carried those lines along.
    if (!sel.empty && pos === sel.to && pos === line.from && line.number > 1) {
      const prev = state.doc.line(line.number - 1);
      const moved = movedTo.get(prev.number - 1);
      // Moved to the note's very end, it has no next line: the end of the note, then
      // (one past it was outside the document — a RangeError, and no move).
      if (moved !== undefined) return Math.min(moved + prev.length + 1, state.doc.length);
    }
    const moved = movedTo.get(line.number - 1);
    return moved === undefined ? pos : moved + (pos - line.from);
  };

  // Replacing the block drops every fold inside it — re-add them where their lines went.
  // Folds outside it are mapped by CodeMirror itself and must not be touched.
  const lineLen = (i: number) => state.doc.line(i + 1).length;
  const effects = folds
    .filter((f) => !f.atomic && f.head >= plan.from && f.end <= plan.to)
    .map((f) => foldEffect.of({
      from: movedTo.get(f.head)! + lineLen(f.head),
      to: movedTo.get(f.end)! + lineLen(f.end),
    }));

  const spec = {
    changes: { from, to, insert: text.join(br) },
    selection: EditorSelection.create([EditorSelection.range(mapPos(sel.anchor), mapPos(sel.head))]),
    effects,
    scrollIntoView: true,
    userEvent: "move.line",
  };
  return isItem ? withNumbers(state, spec, plan.from, plan.to, blockIndent, orderedMarker(lineTexts[plan.from])) : spec;
}

function moveWithFolds(view: EditorView, forward: boolean): boolean {
  const spec = planMoveTransaction(view.state, forward);
  if (spec === null) return false;
  if (spec === "none") return true;
  if (spec === "stock") return forward ? moveLineDown(view) : moveLineUp(view);
  view.dispatch(spec);
  return true;
}

export const moveLineUpKeepingFolds = (view: EditorView) => moveWithFolds(view, false);
export const moveLineDownKeepingFolds = (view: EditorView) => moveWithFolds(view, true);

/**
 * The copy on ⇧⌥↑/↓ as one transaction: the selected lines and everything folded under
 * them go whole — the stock command copied a collapsed item's head and left the children
 * it hides behind — and a list item goes with its children, open or not. Like the stock
 * command, the copy lands above the block going down (the caret rides down with the
 * original) and below it going up (the caret stays); the copy's folds are made again, so
 * a collapsed item is copied as one collapsed line, and an ordered list counts on past
 * the copy. "stock" means a plain line with nothing collapsed involved. Split out so a
 * test can run it.
 */
export function planCopyTransaction(
  state: EditorState, forward: boolean,
): TransactionSpec | "stock" | null {
  if (state.readOnly) return null;
  if (state.selection.ranges.length > 1) return "stock";
  const folds = readFolds(state);
  const lineTexts = state.doc.toJSON();

  const [firstLine, lastLine] = selectedLines(state);
  let [start, end] = growOverFolds(folds, firstLine, lastLine);
  const isItem = isItemLine(state, lineTexts, start);
  if (isItem) [start, end] = growOverItems(lineTexts, folds, start, end);
  const inside = folds.filter((f) => f.head >= start && f.end <= end);
  if (inside.length === 0 && !isItem) return "stock";

  const from = state.doc.line(start + 1).from;
  const to = state.doc.line(end + 1).to;
  const block = state.doc.sliceString(from, to);
  const br = state.lineBreak;
  const changes = state.changes(forward
    ? { from, insert: block + br }
    : { from: to, insert: br + block });
  // The copy above sits where the block stood, so its folds keep the old positions; the
  // copy below starts one line break after the block's end.
  const shift = forward ? 0 : to - from + 1;
  const effects = inside.filter((f) => !f.atomic).map((f) => foldEffect.of({
    from: state.doc.line(f.head + 1).to + shift,
    to: state.doc.line(f.end + 1).to + shift,
  }));
  const spec = {
    changes,
    selection: state.selection.map(changes, forward ? 1 : -1),
    effects,
    scrollIntoView: true,
    userEvent: "input.copyline",
  };
  // The two copies sit on lines start..start + 2 × size − 1 of the new document.
  const size = end - start + 1;
  return isItem ? withNumbers(state, spec, start, start + 2 * size - 1, indentOf(lineTexts[start]), orderedMarker(lineTexts[start])) : spec;
}

function copyWithFolds(view: EditorView, forward: boolean): boolean {
  const spec = planCopyTransaction(view.state, forward);
  if (spec === null) return false;
  if (spec === "stock") return forward ? copyLineDown(view) : copyLineUp(view);
  view.dispatch(spec);
  return true;
}

export const copyLineUpKeepingFolds = (view: EditorView) => copyWithFolds(view, false);
export const copyLineDownKeepingFolds = (view: EditorView) => copyWithFolds(view, true);

/** The character range that deleting the caret's line should remove — its own line plus
 *  everything a fold hides under it — or null when nothing is collapsed there and the
 *  key should keep its platform meaning (delete to the line boundary on macOS, delete a
 *  word on Windows). Split out from the command so a test can run it on a real state. */
export function deleteRangeFor(state: EditorState): { from: number; to: number } | null {
  if (state.readOnly) return null;
  const folds = readFolds(state, true);
  if (folds.length === 0 || state.selection.ranges.length > 1) return null;

  const [firstLine, lastLine] = selectedLines(state);
  const plan = planLineDelete(folds, firstLine, lastLine);
  if (plan.from === firstLine && plan.to === lastLine) return null; // nothing hidden to take

  // Take a line break with the block, so no blank line is left where it stood.
  let from = state.doc.line(plan.from + 1).from;
  let to = state.doc.line(plan.to + 1).to;
  if (from > 0) from--;
  else if (to < state.doc.length) to++;
  return { from, to };
}

/**
 * ⌘⌫ / ⌘⌦ on a collapsed item deletes it whole, children and all. Anywhere else it
 * returns false, so the key falls through to CodeMirror's platform binding and keeps
 * doing what the OS says it does.
 */
export function deleteCollapsedItem(view: EditorView): boolean {
  const range = deleteRangeFor(view.state);
  if (!range) return false;
  const changes = view.state.changes(range);
  // Follow the caret down a visual line first, as CodeMirror's own delete-line does, so it
  // lands on what took the block's place rather than at the seam.
  const selection = EditorSelection.create([view.moveVertically(view.state.selection.main, true)]).map(changes);
  view.dispatch({ changes, selection, scrollIntoView: true, userEvent: "delete.line" });
  return true;
}
