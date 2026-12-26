// Numbers of an ordered list kept in step with its structure when an edit adds or moves
// an item. The editor draws positional labels ("2.1.") over the raw numbers, but the
// file is what Obsidian, GitHub and every other app show: an item indented under "2."
// kept its "3." (a sublist starting at 3 there), a dedented one always came out "1.",
// and an item added in the middle left two "2."s. Pure — see tests.

/** The lines an edit touched, numbered in the document after it (1-based). */
export interface NumberingEdit {
  /** Items added, indented or dedented: each takes the number after its previous
   *  sibling, or the first number of its level, and the siblings after it follow. */
  touched: number[];
  /** Items that took the place a moved one left: they count on from whatever precedes
   *  them now, or start their level over. */
  followers?: number[];
  /** A follower that opens a top-level list keeps this start (the moved item's number) —
   *  a top-level list may start anywhere, so there's nothing to derive it from. */
  startFor?: Map<number, string>;
}

/** The slice of CodeMirror's `Text` this needs. */
export interface LinesLike {
  lines: number;
  line(n: number): { from: number; text: string };
}

const ITEM_RE = /^(\s*)([-*+]|\d+(?:\.\d+)*\.)(?=\s)/;

interface Item { indent: number; ordered: boolean; marker: string; markerFrom: number; markerTo: number }

/** Columns of leading whitespace, a tab reaching the next multiple of four. */
export function indentWidth(ws: string): number {
  let w = 0;
  for (const c of ws) w += c === "\t" ? 4 - (w % 4) : 1;
  return w;
}

function readItem(text: string): Item | null {
  const m = ITEM_RE.exec(text);
  if (!m) return null;
  return { indent: indentWidth(m[1]), ordered: /\d/.test(m[2]), marker: m[2], markerFrom: m[1].length, markerTo: m[1].length + m[2].length };
}

/** "2." → "3.", "1.2." → "1.3.". */
export function nextNumber(marker: string): string {
  const parts = marker.split(".").filter(Boolean);
  parts[parts.length - 1] = String(Number(parts[parts.length - 1]) + 1);
  return `${parts.join(".")}.`;
}

/** A list runs until a line of text that is neither an item nor indented under one —
 *  blank lines don't end it, as they don't in the labels the editor draws. */
const endsList = (text: string) => text.trim() !== "" && !/^\s/.test(text) && !readItem(text);

/** The next item at `indent` after line `n` among its siblings (children skipped), or
 *  null when the level ends first. */
export function nextSiblingLine(doc: LinesLike, n: number, indent: number, skip?: Set<number>): number | null {
  for (let k = n + 1; k <= doc.lines; k++) {
    const text = doc.line(k).text;
    if (skip?.has(k) || text.trim() === "") continue;
    const it = readItem(text);
    const w = it ? it.indent : indentWidth(/^\s*/.exec(text)![0]);
    if (w > indent) continue;
    if (it && w === indent) return k;
    return null;
  }
  return null;
}

interface Level { indent: number; ordered: boolean; last: string; dirty: boolean; lastChanged: boolean }

/** The marker fixes the edit calls for, as document changes. */
export function renumberChanges(doc: LinesLike, edit: NumberingEdit): { from: number; to: number; insert: string }[] {
  const touched = new Set(edit.touched);
  const followers = new Set(edit.followers ?? []);
  const marks = [...touched, ...followers].filter((n) => n >= 1 && n <= doc.lines);
  if (marks.length === 0) return [];

  let top = Math.min(...marks);
  while (top > 1 && !endsList(doc.line(top - 1).text)) top--;
  let bottom = Math.max(...marks);
  while (bottom < doc.lines && !endsList(doc.line(bottom + 1).text)) bottom++;

  // Outline numbering ("1.2.") anywhere in the list: a new sublist continues it ("2.1.").
  let dotted = false;
  for (let n = top; n <= bottom && !dotted; n++) {
    const it = readItem(doc.line(n).text);
    dotted = !!it?.ordered && it.marker.split(".").filter(Boolean).length > 1;
  }

  const out: { from: number; to: number; insert: string }[] = [];
  const stack: Level[] = [];
  for (let n = top; n <= bottom; n++) {
    const line = doc.line(n);
    const it = readItem(line.text);
    if (!it) continue;
    while (stack.length && stack[stack.length - 1].indent > it.indent) stack.pop();
    const set = (marker: string) => {
      if (marker === it.marker) return false;
      out.push({ from: line.from + it.markerFrom, to: line.from + it.markerTo, insert: marker });
      return true;
    };
    const marked = touched.has(n) || followers.has(n);
    const level = stack[stack.length - 1];
    if (level && level.indent === it.indent && level.ordered === it.ordered) {
      // A sibling: it follows the item before it once anything above it was renumbered.
      if (it.ordered && (level.dirty || marked)) {
        level.dirty = true;
        const want = nextNumber(level.last);
        level.lastChanged = set(want);
        level.last = want;
      } else {
        level.last = it.marker;
        level.lastChanged = false;
      }
      continue;
    }
    // The first item of its level: another kind at the same indent starts a new list.
    if (level && level.indent === it.indent) stack.pop();
    const parent = stack[stack.length - 1] ?? null;
    let marker = it.marker;
    let changed = false;
    // Under a parent whose outline number changed, the sublist's prefix changes with it.
    const parentMoved = dotted && !!parent?.lastChanged;
    if (it.ordered && (marked || parentMoved)) {
      const start = parent
        ? (parent.ordered && dotted ? `${parent.last}1.` : "1.")
        : (followers.has(n) ? edit.startFor?.get(n) : undefined) ?? it.marker;
      changed = set(start);
      marker = start;
    }
    stack.push({ indent: it.indent, ordered: it.ordered, last: marker, dirty: it.ordered && (marked || parentMoved), lastChanged: changed });
  }
  return out;
}
