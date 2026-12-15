import { EditorView, Decoration, WidgetType, ViewPlugin, ViewUpdate, DecorationSet } from "@codemirror/view";
import { markDrawn, viewportMoved } from "../viewportRedraw";
import { syntaxTree } from "@codemirror/language";
import { Range, Extension } from "@codemirror/state";
import { t } from "../i18n";

// Zero-width replacement for hidden fence lines. A `Decoration.mark({display:none})`
// over the line leaves a display:none text node that makes CM6's scanTile dereference
// an undefined child → TypeError crash on click. A replace-with-widget keeps a real
// (hidden) DOM node instead, so coordinate scanning stays valid.
class HiddenFenceWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement("span");
    // No display:none — that leaves no layout box, so coordsAtPos returns null at
    // the fence-line start and drawSelection drops the line's selection rectangle
    // (Cmd+A looks empty). And no font-size:0 either: a zero-height box makes the
    // caret next to the conceal measure zero-height, i.e. invisible. Zero width,
    // full height — same shape as HiddenWidget in livePreview.
    span.style.cssText = "display:inline-block;width:0;line-height:normal";
    span.textContent = "​";
    return span;
  }
  ignoreEvent() { return true; }
}
const hiddenFenceWidget = new HiddenFenceWidget();

class CopyButtonWidget extends WidgetType {
  constructor(readonly text: string) { super(); }

  eq(other: CopyButtonWidget) { return other.text === this.text; }

  toDOM() {
    const btn = document.createElement("button");
    btn.className = "cm-codeblock-copy-btn";
    btn.textContent = t("Copy");
    btn.title = t("Copy code");
    // The caret is what un-hides a fence: the line shows its ``` while the cursor sits
    // on it. CM6 places the caret on mousedown, and this button lives on the opening
    // fence line — so copying used to drop the cursor right there and expose the
    // backticks. Swallow the mousedown (the click still fires) and let CM6 ignore the
    // widget's events entirely, the way the inline code copy glyph already does.
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      void navigator.clipboard.writeText(this.text).catch(() => {});
      btn.textContent = t("Copied!");
      btn.classList.add("copied");
      setTimeout(() => {
        btn.textContent = t("Copy");
        btn.classList.remove("copied");
      }, 2000);
    };
    return btn;
  }

  get estimatedHeight() { return 0; }
  ignoreEvent() { return true; }
}

export function codeBlockCopyExtension(
  getRenderers: () => ReadonlyMap<string, unknown>
): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.buildDecorations(view);
      markDrawn(this, view);
    }
    update(update: ViewUpdate) {
      // No selectionSet: the fences don't depend on where the caret is any more, so
      // moving through a block doesn't rebuild these decorations either. The tree does:
      // it is parsed in slices after a note opens (see viewportRedraw.ts for the rest).
      if (update.docChanged || viewportMoved(this, update) || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = this.buildDecorations(update.view);
        markDrawn(this, update.view);
      }
    }
    buildDecorations(view: EditorView) {
      const builder: Range<Decoration>[] = [];
      const renderers = getRenderers();

      syntaxTree(view.state).iterate({
        from: view.viewport.from,
        to: view.viewport.to,
        enter(node) {
          if (node.name === "FencedCode") {
            const startLine = view.state.doc.lineAt(node.from);
            const endLine = view.state.doc.lineAt(node.to);

            const firstLineText = startLine.text.trim();
            const lang = firstLineText.replace(/^`{3,}/, "").trim();
            if (renderers.has(lang)) return;

            const text = view.state.doc.sliceString(node.from, node.to);
            const lines = text.split("\n");
            if (lines.length < 2) return;
            
            // Not closed yet (typing on, or a fence deleted): the block runs to the note's
            // end, and its last line is code, not a fence to hide — it vanished.
            const closed = endLine.number > startLine.number && /^\s*(`{3,}|~{3,})/.test(endLine.text);
            const content = lines.slice(1, closed ? -1 : undefined).join("\n");

            for (let i = startLine.number; i <= endLine.number; i++) {
              const line = view.state.doc.line(i);
              let cls = "cm-codeblock-container";
              const isStart = i === startLine.number;
              const isEnd = closed && i === endLine.number;
              // Both fences stay concealed whatever the caret does. They used to
              // reappear while the cursor sat on their line, so arrowing through a
              // block flashed its opening ``` — and the closing one behaved as if it
              // were a different rule, because the caret rarely stops there.
              const isHidden = isStart || isEnd;
              
              if (isStart) cls += " cm-codeblock-first";
              if (isEnd) cls += " cm-codeblock-last";
              if (isHidden) cls += " cm-codeblock-hidden";
              
              builder.push(Decoration.line({ class: cls }).range(line.from));
              
              if (isHidden && line.to > line.from) {
                // Replace the fence text with a hidden widget (not a display:none mark,
                // which crashes scanTile on click). The line box/height stays via the
                // .cm-codeblock-hidden line class above.
                builder.push(Decoration.replace({ widget: hiddenFenceWidget }).range(line.from, line.to));
              }
            }

            // Always attach the copy button to the first line.
            // Using side: -1 to stay to the left of cursor/text
            builder.push(Decoration.widget({
              widget: new CopyButtonWidget(content),
              side: -1 
            }).range(startLine.from));
          }
        }
      });
      return Decoration.set(builder, true);
    }
  }, {
    decorations: v => v.decorations
  });
}
