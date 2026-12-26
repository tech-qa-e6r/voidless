// macOS WebKit selects the word under a right-click (past a line's end: the line break)
// before the contextmenu event, and CodeMirror reads that DOM selection back a moment
// later. For that moment the caret stays where the click put it.

import { EditorState, type Extension } from "@codemirror/state";

const HOLD_MS = 400;

export interface CaretHold {
  /** A right-click put the caret at `pos`. */
  hold(pos: number): void;
  extension: Extension;
}

export function createCaretHold(): CaretHold {
  let held: { anchor: number; head: number; until: number } | null = null;
  return {
    hold: (pos) => { held = { anchor: pos, head: pos, until: Date.now() + HOLD_MS }; },
    extension: EditorState.transactionFilter.of((tr) => {
      if (!held || tr.docChanged || !tr.selection) return tr;
      if (Date.now() > held.until) { held = null; return tr; }
      const { anchor, head } = tr.selection.main;
      // The app's own — "✨ AI…" picked at once takes the paragraph — is what stays from now
      // on; what CodeMirror read from the page comes as "select".
      if (!tr.isUserEvent("select")) { held = { ...held, anchor, head }; return tr; }
      if (anchor === held.anchor && head === held.head) return tr;
      const end = tr.startState.doc.length;
      return { selection: { anchor: Math.min(held.anchor, end), head: Math.min(held.head, end) } };
    }),
  };
}
