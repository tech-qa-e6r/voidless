// CodeMirror draws a selection's whole rows from the content box's left edge plus a line's
// padding (drawSelection → RectangleMarker.forRange): it expects the side margins on the
// lines, as its own theme has them. Ours are on .cm-content (20px, EditorPane's theme), so
// every row after a selection's first stuck out 20px left of the text — past the boxes of
// a checklist and the numbers of a list — while the first row began at the text. This is
// the same layer with each rectangle cut to the text column, put where basicSetup has
// CodeMirror's.

import { drawSelection, layer, RectangleMarker, type EditorView } from "@codemirror/view";
import type { Extension } from "@codemirror/state";

/** CodeMirror's own .cm-line padding (its base theme): an unindented line's text starts
 *  this far in from the content's padding, and wraps this far short of it. */
const LINE_PAD_LEFT = 6;
const LINE_PAD_RIGHT = 2;

/** The part of `left`…`left + width` inside the column `colLeft`…`colRight`, or null when
 *  under half a pixel of it is — the stub a selection ending at a line's start leaves in
 *  the margin. Pure — see tests. */
export function clipToColumn(left: number, width: number, colLeft: number, colRight: number): { left: number; width: number } | null {
  const from = Math.max(left, colLeft);
  const to = Math.min(left + width, colRight);
  return to - from >= 0.5 ? { left: from, width: to - from } : null;
}

/** The text column in the coordinates of a layer's markers: from the scroller's corner,
 *  as CodeMirror measures them. */
function textColumn(view: EditorView): { left: number; right: number } {
  const base = view.scrollDOM.getBoundingClientRect().left - view.scrollDOM.scrollLeft * view.scaleX;
  const content = view.contentDOM.getBoundingClientRect();
  const style = getComputedStyle(view.contentDOM);
  return {
    left: content.left + (parseFloat(style.paddingLeft) + LINE_PAD_LEFT) * view.scaleX - base,
    right: content.right - (parseFloat(style.paddingRight) + LINE_PAD_RIGHT) * view.scaleX - base,
  };
}

const columnSelectionLayer = layer({
  above: false,
  class: "cm-selectionLayer",
  markers(view) {
    const col = textColumn(view);
    const out: RectangleMarker[] = [];
    for (const r of view.state.selection.ranges) {
      if (r.empty) continue;
      for (const m of RectangleMarker.forRange(view, "cm-selectionBackground", r)) {
        if (m.width === null) { out.push(m); continue; }
        const cut = clipToColumn(m.left, m.width, col.left, col.right);
        if (cut) out.push(new RectangleMarker("cm-selectionBackground", cut.left, m.top, cut.width, m.height));
      }
    }
    return out;
  },
  update: (u) => u.docChanged || u.selectionSet || u.viewportChanged,
});

/** CodeMirror's selection layer as drawSelection() gives it (basicSetup has that): the
 *  layer — [its plugin, its config] — whose config has the class "cm-selectionLayer". */
const cmSelectionLayer = (drawSelection() as readonly Extension[]).find(
  (e) => Array.isArray(e) && (e[1] as { value?: { class?: string } } | undefined)?.value?.class === "cm-selectionLayer",
);

/** `setup` (basicSetup's parts) with CodeMirror's selection layer swapped for ours. Not
 *  found — a CodeMirror built otherwise — it stays as it was; the tests say so. */
export function withColumnSelection(setup: readonly Extension[]): Extension[] {
  const cm = cmSelectionLayer;
  if (!cm) return [...setup];
  return setup.map((e) => (Array.isArray(e) && e.includes(cm)
    ? e.map((x: Extension) => (x === cm ? columnSelectionLayer : x))
    : e));
}
