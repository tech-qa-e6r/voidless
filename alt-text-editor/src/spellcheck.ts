// Misspelled words are underlined by the system (macOS / Windows dictionaries, through
// the webview), and only in prose: code, web addresses and HTML would be all red. On
// macOS WebKit also needs the app's continuous-spellchecking default — set in lib.rs.

import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { Extension, Range } from "@codemirror/state";
import { markDrawn, viewportMoved } from "./viewportRedraw";

const off = { spellcheck: "false" };
const offMark = Decoration.mark({ attributes: off });
const offLine = Decoration.line({ attributes: off });

// Spans that aren't words to check, and blocks whose every line isn't.
const MARK_NODES = new Set(["InlineCode", "URL", "Autolink", "HTMLTag", "Comment"]);
const LINE_NODES = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock"]);

function build(view: EditorView): DecorationSet {
  const { state } = view;
  const ranges: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter: (n) => {
        if (LINE_NODES.has(n.name)) {
          const last = state.doc.lineAt(Math.min(n.to, to)).number;
          for (let k = state.doc.lineAt(Math.max(n.from, from)).number; k <= last; k++) ranges.push(offLine.range(state.doc.line(k).from));
          return false;
        }
        if (MARK_NODES.has(n.name)) {
          if (n.to > n.from) ranges.push(offMark.range(n.from, n.to));
          return false;
        }
        return undefined;
      },
    });
  }
  return Decoration.set(ranges, true);
}

const proseOnly = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = build(view); markDrawn(this, view); }
  update(u: ViewUpdate) {
    if (u.docChanged || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) {
      this.decorations = build(u.view);
      markDrawn(this, u.view);
    }
  }
}, { decorations: (v) => v.decorations });

/** The editor's spelling: checked in prose when `on`, nowhere when not (CodeMirror's own
 *  default). Autocorrection stays off either way — in Markdown it rewrites markup. */
export function spellcheckExtension(on: boolean): Extension {
  return on ? [EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "off", autocapitalize: "off" }), proseOnly] : [];
}
