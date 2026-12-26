// CodeMirror looks away from a change of its size that comes within 75 ms of an update (its
// DOMObserver, against loops). A window opened beside the note by the very click that
// selected the text ("✨ AI…", "/" → AI) is such a change: the lines wrapped anew, while the
// selection, the caret and the line numbers stayed where they had been. The editor's width
// never follows from what's in it, so there's no loop to fear: here it's always measured.

import { ViewPlugin, type EditorView } from "@codemirror/view";

/** `view` measures itself on every new width; what stops it. */
export function watchWidth(view: Pick<EditorView, "scrollDOM" | "requestMeasure">): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let width = view.scrollDOM.clientWidth;
  const observer = new ResizeObserver(() => {
    if (view.scrollDOM.clientWidth === width) return;
    width = view.scrollDOM.clientWidth;
    view.requestMeasure();
  });
  observer.observe(view.scrollDOM);
  return () => observer.disconnect();
}

export const measureOnWidth = ViewPlugin.define((view) => ({ destroy: watchWidth(view) }));
