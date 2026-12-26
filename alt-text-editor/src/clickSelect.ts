// Click counting for the editor: 1 click puts the caret, 2 select the word, 3 the paragraph.
// CodeMirror takes the count from the browser's event.detail, which follows the system's
// double-click interval (long on macOS) and never stops at 3 — so a few unhurried clicks on
// one word already lit up the row. And its "row" was the screen row: in a wrapped
// paragraph, only the visible piece. Here the count is our own: a press joins the series
// only when it comes soon after the previous one and close to it, and the fourth press of
// a series starts a new one.

import { CharCategory, EditorSelection, findClusterBreak, Prec, type EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

/** A press joins the series only within this time after the previous press… */
export const CLICK_INTERVAL_MS = 350;
/** …and this close to it, in pixels on either axis. */
export const CLICK_DISTANCE_PX = 4;

export interface ClickRecord { time: number; x: number; y: number; count: number }

/** The count of a press at `time`, (`x`, `y`) after the press `prev`: 1, 2 or 3, then 1
 *  again. Pure — see tests. */
export function nextClickCount(prev: ClickRecord | null, time: number, x: number, y: number): number {
  if (!prev) return 1;
  const joins = time - prev.time <= CLICK_INTERVAL_MS &&
    Math.abs(x - prev.x) <= CLICK_DISTANCE_PX && Math.abs(y - prev.y) <= CLICK_DISTANCE_PX;
  return joins ? (prev.count % 3) + 1 : 1;
}

let last: ClickRecord | null = null;
const counted = new WeakMap<MouseEvent, number>();

/** The click count of this left-button press. Counted once per event, whoever asks first. */
export function clickCount(event: MouseEvent): number {
  const known = counted.get(event);
  if (known !== undefined) return known;
  const now = event.timeStamp || Date.now();
  const count = nextClickCount(last, now, event.clientX, event.clientY);
  last = { time: now, x: event.clientX, y: event.clientY, count };
  counted.set(event, count);
  return count;
}

/** The word (or run of spaces, or of punctuation) at `pos` — CodeMirror's double-click
 *  group, which it doesn't export. An apostrophe between letters is part of the word, as
 *  on macOS: "don't" and "won’t" were selected as "don" and "won". Exported for tests. */
export function groupAt(state: EditorState, pos: number, bias: number): SelectionRange {
  const categorize = state.charCategorizer(pos);
  const line = state.doc.lineAt(pos), linePos = pos - line.from;
  if (line.length === 0) return EditorSelection.cursor(pos);
  if (linePos === 0) bias = 1;
  else if (linePos === line.length) bias = -1;
  let from = linePos, to = linePos;
  if (bias < 0) from = findClusterBreak(line.text, linePos, false);
  else to = findClusterBreak(line.text, linePos);
  const isWord = (a: number, b: number) => a >= 0 && b <= line.length && a < b && categorize(line.text.slice(a, b)) === CharCategory.Word;
  const inWord = (a: number, b: number) => /^['’]$/.test(line.text.slice(a, b)) &&
    isWord(findClusterBreak(line.text, a, false), a) && isWord(b, findClusterBreak(line.text, b));
  const cat = inWord(from, to) ? CharCategory.Word : categorize(line.text.slice(from, to));
  const joins = (a: number, b: number) => categorize(line.text.slice(a, b)) === cat || (cat === CharCategory.Word && inWord(a, b));
  while (from > 0) {
    const prev = findClusterBreak(line.text, from, false);
    if (!joins(prev, from)) break;
    from = prev;
  }
  while (to < line.length) {
    const next = findClusterBreak(line.text, to);
    if (!joins(to, next)) break;
    to = next;
  }
  return EditorSelection.range(from + line.from, to + line.from);
}

function rangeFor(state: EditorState, pos: number, assoc: number, count: number): SelectionRange {
  if (count === 1) return EditorSelection.cursor(pos, assoc as -1 | 1);
  if (count === 2) return groupAt(state, pos, assoc);
  const line = state.doc.lineAt(pos); // the paragraph: the whole line, however it wraps
  return EditorSelection.range(line.from, line.to);
}

/** CodeMirror's basic mouse selection with our count: a drag after a double or triple
 *  click grows by words or paragraphs; Shift extends, ⌘/Ctrl adds a range. */
const clickSelectionStyle = EditorView.mouseSelectionStyle.of((view, event) => {
  if (event.button !== 0 || event.altKey) return null; // Alt-drag: rectangular selection
  const count = clickCount(event);
  const start = view.posAndSideAtCoords({ x: event.clientX, y: event.clientY }, false);
  if (!start) return null;
  let startSel = view.state.selection;
  return {
    update(update) {
      if (update.docChanged) {
        start.pos = update.changes.mapPos(start.pos);
        startSel = startSel.map(update.changes);
      }
    },
    get(curEvent, extend, multiple) {
      const cur = view.posAndSideAtCoords({ x: curEvent.clientX, y: curEvent.clientY }, false) ?? start;
      let range = rangeFor(view.state, cur.pos, cur.assoc, count);
      if (start.pos !== cur.pos && !extend) {
        const startRange = rangeFor(view.state, start.pos, start.assoc, count);
        const from = Math.min(startRange.from, range.from), to = Math.max(startRange.to, range.to);
        range = from < range.from ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
      }
      if (extend) return startSel.replaceRange(startSel.main.extend(range.from, range.to));
      if (multiple) return startSel.addRange(range);
      return EditorSelection.create([range]);
    },
  };
});

/** Our click count for the editor. The observer counts every left press — even one a
 *  handler takes over (a link, the caret fix) — so the next press counts from it. */
export const clickSelection: Extension = [
  EditorView.domEventObservers({ mousedown: (event) => { if (event.button === 0) clickCount(event); } }),
  Prec.high(clickSelectionStyle),
];
