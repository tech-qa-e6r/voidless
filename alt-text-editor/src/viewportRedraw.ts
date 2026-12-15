import type { EditorView, ViewUpdate } from "@codemirror/view";

// Redraw when the visible part moved, reported or not.
//
// The editor's decoration plugins draw only what is on screen and redraw on
// `viewportChanged`. CodeMirror doesn't always report it: when line heights keep changing
// while it measures (tall pictures settling after a note opens at a remembered caret), its
// measure loop gives up after a few rounds ("Viewport failed to stabilize") with the new
// visible ranges already in place but never reported. The text there stayed raw —
// headings, bold, checkboxes — until a click happened to redraw. So a plugin remembers the
// ranges it drew for and also redraws when they differ from the current ones.
const _drawnFor = new WeakMap<object, readonly { from: number; to: number }[]>();

/** Record that `owner` just drew its decorations for the view's visible ranges. */
export function markDrawn(owner: object, view: EditorView): void {
  _drawnFor.set(owner, view.visibleRanges.map((r) => ({ from: r.from, to: r.to })));
}

/** The visible ranges moved since `owner` last drew — whether or not the update says so. */
export function viewportMoved(owner: object, u: ViewUpdate): boolean {
  if (u.viewportChanged) return true;
  const was = _drawnFor.get(owner);
  const now = u.view.visibleRanges;
  if (!was || was.length !== now.length) return true;
  return now.some((r, i) => r.from !== was[i].from || r.to !== was[i].to);
}
