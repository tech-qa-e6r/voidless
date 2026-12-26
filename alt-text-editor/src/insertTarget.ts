// Where an insert from ⌘P or "/" goes: a pane's note, while it's on screen (insertTargetId
// picks which). A board, a canvas, habits or a picture over the notes hides the panes
// (display: none) but leaves one of them active, and with no note open the editor is an
// empty buffer under the start screen — an insert went into the hidden note (and was saved
// there, unseen) or into nothing. Which editor has the keys (typesIn, pinCommands). And
// where a note opens from a kanban card (layoutPaneFor).

import type { EditorView } from "@codemirror/view";

interface Pane {
  getActiveFile(): string | null;
  getEditorView(): EditorView | null;
}

/** `pane`'s editor when an insert into it would be seen, else null. */
export function insertableView(pane: Pane | null | undefined): EditorView | null {
  const view = pane?.getEditorView() ?? null;
  return view && pane?.getActiveFile() && view.dom.getClientRects().length ? view : null;
}

/** The pane an insert goes into: the first of `order` (pane ids, the most wanted first)
 *  whose note is on screen, else null. App asks in this order: the editor with the keys,
 *  the one that had them last, the active pane, a kanban card beside its board — a card's
 *  editor reached by a click on the board, Space or the arrows is never the active pane
 *  (making it one sent the next note opened, ⌘O, beside the board). */
export function insertTargetId(panes: ReadonlyMap<string, Pane>, order: readonly (string | null | undefined)[]): string | null {
  for (const id of order) if (id && insertableView(panes.get(id))) return id;
  return null;
}

/** `e` (a keydown or a beforeinput) is typing in the editor it's aimed at — App takes that
 *  editor for the one with the keys, whatever was pressed since: a checkbox, a copy button,
 *  a link's ✎ in the other pane take the press (and make it the active one) but leave the
 *  focus where it was, and "/"'s pickers (a template, a page link, an alarm) take the focus
 *  before their insert, which went to the pressed pane. A key, or text put in with no key
 *  (AltGr's characters come with Ctrl, dictation with none) — not a ⌘/Ctrl shortcut (⌘P
 *  after such a press still means the pressed pane). */
export function typesIn(e: { type: string; metaKey?: boolean; ctrlKey?: boolean }): boolean {
  return e.type === "beforeinput" || (e.type === "keydown" && !e.metaKey && !e.ctrlKey);
}

/** "/"'s commands as one pane's editor runs them: each first takes that editor for the one
 *  with the keys (`pin`) — the "/" was typed there, whatever was pressed since (a checkbox
 *  in the other pane with the menu still open), and a picker's insert comes after the
 *  picker took the focus. */
export function pinCommands<C extends { callback: () => void }>(cmds: readonly C[], pin: () => void): C[] {
  return cmds.map((c) => ({ ...c, callback: () => { pin(); c.callback(); } }));
}

/** The layout pane standing for `active` where a note opens and back/forward step: itself —
 *  or, for the kanban card's pane (`card`: outside the layout, gone with its board, no
 *  history of its own), the pane the card was opened over, else the first. */
export function layoutPaneFor(active: string, card: string, preCard: string | null, leaves: readonly string[]): string {
  if (active !== card) return active;
  return preCard && leaves.includes(preCard) ? preCard : leaves[0];
}
