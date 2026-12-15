// Folds and the editor's state: the caret kept out of a fold, the tree a saved fold is
// found by, and the window the line-number fold markers are built for. Pure — see tests.

import { EditorState, type ChangeSet } from "@codemirror/state";
import { ensureSyntaxTree, foldEffect, syntaxTreeAvailable } from "@codemirror/language";

/** The caret is never left inside a fold. CodeMirror reads no typing inside a fold's
 *  placeholder (a widget): the keys showed up there, backwards, and never reached the
 *  note — nor the disk. A fold closed over the caret (its line number clicked, a saved
 *  fold put back on open, fold all) takes the caret to the end of the fold's head line,
 *  as VS Code does. CodeMirror itself only opens a fold the caret is moved into. */
export const caretOutOfNewFolds = EditorState.transactionFilter.of((tr) => {
  const head = tr.newSelection.main.head;
  let to = -1;
  for (const e of tr.effects) {
    // Of folds one inside another (fold all), the outermost: its start is in none of them.
    if (e.is(foldEffect) && e.value.from < head && e.value.to > head && (to < 0 || e.value.from < to)) to = e.value.from;
  }
  return to < 0 ? tr : [tr, { selection: { anchor: to }, sequential: true }];
});

/** `state` with its syntax tree parsed to the end of the note (for at most `ms`). The
 *  background parser stops some 100 000 characters past the screen, and a heading's fold
 *  is found by the tree: a saved fold deep in a long journal wasn't foldable on reopen,
 *  and the next keystroke dropped it from the store. A state of its own, as
 *  ensureSyntaxTree doesn't renew the tree of the state it's given; the view takes the
 *  new tree with its next transaction — the folds' own. */
export function parsedToEnd(state: EditorState, ms = 200): EditorState {
  if (syntaxTreeAvailable(state, state.doc.length)) return state;
  ensureSyntaxTree(state, state.doc.length, ms);
  return state.update({ filter: false }).state;
}

/** A stretch of the doc, by character offsets. */
export interface DocWindow { from: number; to: number }

/** The window EditorPane builds the line-number fold markers for, through a change: mapped,
 *  and cut to `max` characters only when the doc was swapped whole (a note opened, which
 *  maps it to all of the new text) — till the follower moves it to the screen. Cut on every
 *  edit, a window as wide as a big fold on screen (the viewport holds the folded text) was
 *  narrowed each keystroke and widened again by the follower: two builds and a second
 *  update a key. */
export function mapMarkerWindow(win: DocWindow, changes: ChangeSet, max: number): DocWindow {
  let whole = false;
  changes.iterChangedRanges((fromA, toA) => { if (fromA === 0 && toA === changes.length) whole = true; });
  const from = changes.mapPos(win.from, -1);
  const to = changes.mapPos(win.to, 1);
  return { from, to: whole ? Math.min(to, from + max) : to };
}

/** Whether the markers' window has to move to the screen: the viewport left it, or it grew
 *  far wider than the screen and its `margin` each way need (a long paste mapped into it) —
 *  each edit builds all of it. */
export function markerWindowStale(win: DocWindow, viewport: DocWindow, margin: number): boolean {
  return viewport.from < win.from || viewport.to > win.to
    || win.to - win.from > viewport.to - viewport.from + 4 * margin;
}
