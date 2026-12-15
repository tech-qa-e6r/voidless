// Where live preview shows a mark's raw text (`**`, `# `, `---`, a link's address, a list
// number): around one position, revealPos(state), which follows the caret but not a
// selection. Revealing moves text: `**` shifts the rest of the line by ~40px, a raw `---`
// changed the row's height. Read straight from the selection's head, a drag flipped marks
// under the still pointer on every move: the text slid, CodeMirror read the pointer at
// another spot, the head left the mark, it hid again, and so on — the note jerked.
// So a selection is only drawn over what's on screen:
// - a range (drag, ⇧-arrows, double click, ⌘A, find) never moves the reveal: what the last
//   caret revealed stays, nothing new opens;
// - during a left press nothing moves either, even the caret a press first puts down. It
//   thaws after the release, once the double-click window is over, so the second and
//   third presses of a series land on the same layout as the first.
// Any other user action during the hold (typing, a key, a drop) ends it at once.

import { MapMode, StateEffect, StateField, Transaction, type EditorState, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { CLICK_INTERVAL_MS } from "./clickSelect";

/** true: a left press began (hold the reveal); false: it's over. */
export const holdReveal = StateEffect.define<boolean>();

/** pos -1: nothing revealed. */
interface Reveal { pos: number; held: boolean }

export const revealField = StateField.define<Reveal>({
  create: (s) => ({ pos: s.selection.main.empty ? s.selection.main.head : -1, held: false }),
  update(v, tr) {
    // A revealed spot that's gone (a note loaded during a press) reveals nothing.
    let pos = v.pos >= 0 && tr.docChanged ? tr.changes.mapPos(v.pos, -1, MapMode.TrackDel) ?? -1 : v.pos;
    let held = v.held;
    for (const e of tr.effects) if (e.is(holdReveal)) held = e.value;
    if (held && tr.annotation(Transaction.userEvent) !== undefined && !tr.isUserEvent("select.pointer")) held = false;
    const sel = tr.state.selection.main;
    if (!held && sel.empty) pos = sel.head;
    return pos === v.pos && held === v.held ? v : { pos, held };
  },
});

/** The position whose marks are shown raw, or -1. Without the field: the caret, as before. */
export function revealPos(state: EditorState): number {
  const f = state.field(revealField, false);
  if (f) return f.pos;
  const sel = state.selection.main;
  return sel.empty ? sel.head : -1;
}

/** The reveal moved in this update: decorations that depend on it must be rebuilt. */
export const revealMoved = (u: ViewUpdate): boolean => revealPos(u.startState) !== revealPos(u.state);

const revealHoldPlugin = ViewPlugin.fromClass(class {
  timer = -1;
  pressAt = 0;
  off: (() => void) | null = null;
  constructor(readonly view: EditorView) {}
  // An observer runs before CodeMirror's own mousedown handler and only where it would
  // run (not on a widget that ignores the event, not on the scrollbar), so the hold is in
  // place before the press selects anything. The effect alone moves nothing on screen.
  press(e: MouseEvent) {
    if (e.button !== 0) return;
    clearTimeout(this.timer);
    this.pressAt = performance.now();
    if (!this.view.state.field(revealField).held) this.view.dispatch({ effects: holdReveal.of(true) });
    if (this.off) return;
    const win = this.view.dom.ownerDocument.defaultView ?? window;
    const up = () => this.release();
    const types = ["mouseup", "dragend", "blur"];
    for (const type of types) win.addEventListener(type, up);
    this.off = () => { for (const type of types) win.removeEventListener(type, up); };
  }
  // On the window, after the document's mouseup where CodeMirror ends the press (and may
  // select once more); then the rest of the double-click window.
  release() {
    this.off?.();
    this.off = null;
    const wait = Math.max(0, this.pressAt + CLICK_INTERVAL_MS - performance.now());
    this.timer = window.setTimeout(() => {
      if (this.view.state.field(revealField).held) this.view.dispatch({ effects: holdReveal.of(false) });
    }, wait);
  }
  destroy() {
    clearTimeout(this.timer);
    this.off?.();
  }
}, { eventObservers: { mousedown(e) { this.press(e); } } });

export const revealHold: Extension = [revealField, revealHoldPlugin];
