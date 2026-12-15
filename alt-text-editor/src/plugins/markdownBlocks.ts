import { Decoration, DecorationSet, EditorView, WidgetType, ViewPlugin, ViewUpdate } from "@codemirror/view";
import { Annotation, StateField, StateEffect, Extension, EditorState, Range, Text } from "@codemirror/state";
import { skipFmGuard } from "../editorUtils";
import { t } from "../i18n";

type Renderer = (source: string, el: HTMLElement, onSave?: (newSource: string) => void) => void;

export const blockCleanupRegistry = new WeakMap<HTMLElement, () => void>();

// A renderer whose edits wait in a save delay (a drawing 0.8 s, a sheet 1 s) says here,
// by the container it was given, how to write them now — see flushBlockSaves.
export const blockFlushRegistry = new WeakMap<HTMLElement, () => void>();

/** Writes into the doc every block edit still waiting in its renderer's save delay. Called
 *  while the view still holds the note (the pane's flush: a switch, a close, a move,
 *  quit) — a delay cancelled when the block unmounted lost a stroke made just before. */
export function flushBlockSaves(view: EditorView): void {
  for (const el of Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-custom-block"))) {
    try { blockFlushRegistry.get(el)?.(); } catch (e) { console.error("[markdownBlocks] flush failed:", e); }
  }
}

// Marks a block's save of its own embed: the widget already shows that text. Any other
// change inside a block (⌘Z in the note, a sync, the same note's other pane) renders it
// anew — kept, the embed showed the old drawing and its next save wrote it back.
export const ownBlockSave = Annotation.define<true>();

// Dispatched (with no doc change) when a new block renderer is registered, so the
// field re-scans the current document and renders the freshly-added language —
// without a no-op full-document replace (which fired autosave, dirtied undo and
// could jump the cursor).
export const rebuildBlocksEffect = StateEffect.define<null>();

// Per-widget-DOM side data, keyed off the outer element so toDOM/destroy share it
// without stashing fields on the node via `as any`.
const blockContainers = new WeakMap<HTMLElement, HTMLElement>();
const blockObservers = new WeakMap<HTMLElement, ResizeObserver>();

// CommonMark fence helpers. A block opens with N (≥3) backticks + optional info
// string. It closes only on a BARE run of ≥N backticks (no info string). Tracking
// the opener length lets a block body contain shorter ``` fences without ending the
// block early — to embed ``` inside, the author uses a longer outer fence (````).
export const fenceOpenLen = (text: string): number => {
  const m = /^\s*(`{3,})/.exec(text);
  return m ? m[1].length : 0;
};
export const isFenceCloser = (text: string, openLen: number): boolean => {
  const m = /^\s*(`{3,})[ \t]*$/.exec(text);
  return m !== null && m[1].length >= openLen;
};

class CustomBlockWidget extends WidgetType {
  source: string;
  readonly lang: string;
  readonly renderer: Renderer;
  readonly viewRef: { current: EditorView | null };

  constructor(
    source: string,
    lang: string,
    renderer: Renderer,
    viewRef: { current: EditorView | null },
  ) {
    super();
    this.source = source;
    this.lang = lang;
    this.renderer = renderer;
    this.viewRef = viewRef;
  }

  // Equal only to itself. CM hands a dropped widget's DOM to any new widget it finds equal
  // (TileCache.findWidget), and that DOM's save and ✕ stay bound to the old instance: a
  // drawing in a note opened after one with the same block text (two empty "/" drawings)
  // set the old instance's source, the next keystroke found the block's text differing
  // from the shown widget's and remounted the canvas, dropping a stroke still in its save
  // delay. A block left as it was keeps its instance (buildDecorations), so its embed
  // stays mounted all the same.
  eq(other: CustomBlockWidget) {
    return other === this;
  }

  // Locate this block's current range: by where its DOM stands in the editor when it's
  // on screen (the block's start), else by the text — see pickBlock.
  private locate(view: EditorView, dom?: HTMLElement): { from: number; to: number } | null {
    const at = dom && view.contentDOM.contains(dom) ? view.posAtDOM(dom) : null;
    return pickBlock(langBlocks(view.state.doc, this.lang), this.source, at);
  }

  toDOM() {
    const outer = document.createElement("div");
    outer.className = "cm-custom-block-outer";

    // Header toolbar sits ABOVE the block content — no z-index conflict with renderers
    const header = document.createElement("div");
    header.className = "cm-block-header";

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "cm-block-delete-btn";
    deleteBtn.title = t("Delete block");
    deleteBtn.textContent = "✕";
    deleteBtn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const view = this.viewRef.current;
      if (!view) { console.warn("[markdownBlocks] delete: no view"); return; }

      const range = this.locate(view, outer);
      if (!range) {
        console.warn("[markdownBlocks] delete: block not found", { lang: this.lang });
        return;
      }

      const doc = view.state.doc;
      let { from, to } = range;
      if (from > 0 && doc.sliceString(from - 1, from) === "\n") from--;
      else if (to < doc.length && doc.sliceString(to, to + 1) === "\n") to++;
      view.dispatch({
        changes: { from, to, insert: "" },
        userEvent: "delete",
        annotations: skipFmGuard.of(true),
      });
    });
    header.appendChild(deleteBtn);
    outer.appendChild(header);

    // Inner container is what the renderer receives — keeps cleanup registry intact
    const container = document.createElement("div");
    container.className = "cm-custom-block";
    outer.appendChild(container);
    // Bridge for destroy()
    blockContainers.set(outer, container);

    // Persist edits made inside the embedded view back into the document.
    // The block is located by DOM position, so this stays correct even if the
    // widget instance's `source` drifts or identical blocks exist elsewhere.
    const onSave = (newSource: string) => {
      const view = this.viewRef.current;
      if (!view) return;
      const range = this.locate(view, outer);
      if (!range) return;
      const newBlock = `\`\`\`${this.lang}\n${newSource}\n\`\`\``;
      // No-op if the serialized block is byte-identical to what's already in the doc —
      // stops embeds from marking the file dirty (autosave/sync) on a re-render echo.
      if (view.state.doc.sliceString(range.from, range.to) === newBlock) return;
      this.source = newSource;
      view.dispatch({
        changes: { from: range.from, to: range.to, insert: newBlock },
        annotations: [skipFmGuard.of(true), ownBlockSave.of(true)],
      });
    };

    try {
      this.renderer(this.source, container, onSave);
    } catch (e) {
      container.innerText = t("Renderer error: {error}", { error: String(e) });
      container.style.color = "red";
    }

    // Async renderers (Excalidraw/mermaid/markmap) change height after mount.
    // Tell CM6 to re-measure when that happens, otherwise its height map stays
    // stale and posAtCoords / vertical cursor motion get offset below the block.
    if (typeof ResizeObserver !== "undefined") {
      let lastH = 0;
      const ro = new ResizeObserver(() => {
        const h = outer.offsetHeight;
        if (h !== lastH) {
          lastH = h;
          this.viewRef.current?.requestMeasure();
        }
      });
      ro.observe(outer);
      blockObservers.set(outer, ro);
    }

    return outer;
  }

  destroy(dom: HTMLElement) {
    blockObservers.get(dom)?.disconnect();
    const container = blockContainers.get(dom) ?? dom;
    blockCleanupRegistry.get(container)?.();
  }

  // Let the embedded view handle its own events. Returning false would route
  // events (incl. Backspace/Delete keydowns) into CodeMirror's keymap, which
  // then swallowed them — so you couldn't delete elements drawn on the canvas.
  ignoreEvent() { return true; }
}

/** The ```lang blocks of a document, in order: range and body. Scanned in the text — the
 *  doc is always fully there, unlike the lazily parsed syntax tree, which misses large
 *  collapsed blocks past the viewport. */
export function langBlocks(doc: Text, lang: string): { from: number; to: number; body: string }[] {
  const blocks: { from: number; to: number; body: string }[] = [];
  let n = 1;
  while (n <= doc.lines) {
    const openText = doc.line(n).text;
    const openLen = fenceOpenLen(openText);
    if (openLen > 0 && openText.replace(/^\s*`{3,}/, "").trim() === lang) {
      let close = -1;
      for (let m = n + 1; m <= doc.lines; m++) {
        if (isFenceCloser(doc.line(m).text, openLen)) { close = m; break; }
      }
      if (close !== -1) {
        const body = close - 1 >= n + 1
          ? doc.sliceString(doc.line(n + 1).from, doc.line(close - 1).to)
          : "";
        blocks.push({ from: doc.line(n).from, to: doc.line(close).to, body });
        n = close + 1;
        continue;
      }
    }
    n++;
  }
  return blocks;
}

/** Which of the blocks a widget stands for. `at`: its DOM's position in the editor, when
 *  on screen — the only sure way: two blocks with the same text (two fresh drawings, a
 *  copied diagram) told apart by text sent one's save into the other, and ✕ removed the
 *  other one. Off screen, the one whose body matches `source` best. */
export function pickBlock<B extends { from: number; to: number; body: string }>(blocks: B[], source: string, at: number | null): B | null {
  if (blocks.length === 0) return null;
  if (at !== null) {
    const hit = blocks.find((b) => b.from <= at && at <= b.to);
    if (hit) return hit;
  }
  if (blocks.length === 1) return blocks[0];
  let best = blocks[0];
  let bestScore = -1;
  for (const c of blocks) {
    if (c.body === source) return c; // exact match wins
    let score = 0;
    const max = Math.min(c.body.length, source.length);
    while (score < max && c.body[score] === source[score]) score++;
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best;
}

/** Where the embedded blocks (a drawing, a sheet) stand in `state` between `from` and `to`,
 *  as their widgets hold them. Text from outside is cut around the ones it leaves as they
 *  were (outsideChanges): a change spanning a block drops its widget, and the embed
 *  remounted — a stroke in its save delay, its ⌘Z steps and its zoom gone. */
export function embedRanges(state: EditorState, from = 0, to = state.doc.length): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const src of state.facet(EditorView.decorations)) {
    if (typeof src === "function") continue;
    src.between(from, to, (f, t, v) => {
      if ((v.spec as { widget?: unknown } | undefined)?.widget instanceof CustomBlockWidget) out.push({ from: f, to: t });
    });
  }
  return out;
}

export function markdownBlocksExtension(
  getRenderers: () => Map<string, Renderer>
): Extension {
  const viewRef: { current: EditorView | null } = { current: null };

  const viewPlugin = ViewPlugin.fromClass(
    class {
      constructor(view: EditorView) { viewRef.current = view; }
      update(update: ViewUpdate) { viewRef.current = update.view; }
      destroy() { viewRef.current = null; }
    }
  );

  const stateField = StateField.define<DecorationSet>({
    create(state) {
      return buildDecorations(state, getRenderers(), viewRef);
    },
    update(deco, tr) {
      // A new renderer was registered — re-scan the (unchanged) doc, reusing the
      // existing widget instances so already-rendered embeds aren't remounted.
      if (tr.effects.some((e) => e.is(rebuildBlocksEffect))) {
        return buildDecorations(tr.state, getRenderers(), viewRef, deco.map(tr.changes));
      }
      if (!tr.docChanged) return deco;
      // The whole text replaced — the pane opened another note: its blocks get embeds of
      // their own. A block at the old note's very start or end outlived the replace's
      // mapping, overlapped the new note's block and, with the same text (two fresh
      // drawings), lent it the old note's canvas, its undo steps and zoom included.
      // (Not an embed's own save: a note that is just the block is replaced whole by it.)
      let whole = false;
      tr.changes.iterChanges((fromA, toA) => { if (fromA === 0 && toA === tr.startState.doc.length) whole = true; });
      if (whole && !tr.annotation(ownBlockSave)) return buildDecorations(tr.state, getRenderers(), viewRef);
      let allInsideBlocks = deco.size > 0;
      tr.changes.iterChanges((fromA, toA) => {
        let covered = false;
        deco.between(fromA, toA, (dFrom, dTo) => {
          if (dFrom <= fromA && toA <= dTo) covered = true;
        });
        if (!covered) allInsideBlocks = false;
      });
      const mapped = deco.map(tr.changes);
      // An embed saving itself keeps the mapped decorations — the widget instances,
      // and their live DOM, are preserved untouched. Any other edit inside a block
      // goes through the rebuild, which renders a block whose text changed anew.
      if (allInsideBlocks && tr.annotation(ownBlockSave)) return mapped;
      // Otherwise rebuild, but reuse the previous (mapped) widget instances so
      // embeds aren't torn down and remounted by an unrelated edit.
      return buildDecorations(tr.state, getRenderers(), viewRef, mapped);
    },
    provide: (f) => EditorView.decorations.from(f),
  });

  // Treat rendered blocks as atomic: the cursor can't land inside/beside the
  // embedded drawing, and arrow keys step over the block as a single unit.
  const atomicBlocks = EditorView.atomicRanges.of(
    (view) => view.state.field(stateField, false) ?? Decoration.none
  );

  return [viewPlugin, stateField, atomicBlocks];
}

function buildDecorations(
  state: EditorState,
  renderers: Map<string, Renderer>,
  viewRef: { current: EditorView | null },
  prev?: DecorationSet
): DecorationSet {
  const decos: Range<Decoration>[] = [];

  // Collect reusable widget instances from the previous (already mapped to the
  // current state) decoration set. Reusing the SAME instance for a block keeps
  // its rendered DOM mounted across rebuilds — without this, every keystroke
  // outside a block remounted the embedded view and reset it.
  const prevWidgets: { from: number; to: number; widget: CustomBlockWidget; used: boolean }[] = [];
  if (prev) {
    prev.between(0, state.doc.length, (from, to, value) => {
      const w = (value.spec as { widget?: unknown } | undefined)?.widget;
      if (w instanceof CustomBlockWidget) prevWidgets.push({ from, to, widget: w, used: false });
    });
  }

  // Scan the document text directly instead of relying on the syntax tree.
  // The tree is parsed lazily/async, so a freshly inserted ```excalidraw block
  // wasn't in it yet and rendered as raw text until the next edit. Text scanning
  // (same approach as locate()) makes a block render immediately and keeps it
  // rendered regardless of the parser's state.
  const doc = state.doc;
  let n = 1;
  while (n <= doc.lines) {
    const openText = doc.line(n).text;
    const openLen = fenceOpenLen(openText);
    if (openLen > 0) {
      const lang = openText.replace(/^\s*`{3,}/, "").trim();
      const renderer = renderers.get(lang);
      if (renderer) {
        let close = -1;
        for (let m = n + 1; m <= doc.lines; m++) {
          if (isFenceCloser(doc.line(m).text, openLen)) { close = m; break; }
        }
        if (close !== -1) {
          const from = doc.line(n).from;
          const to = doc.line(close).to;
          const source = close - 1 >= n + 1
            ? doc.sliceString(doc.line(n + 1).from, doc.line(close - 1).to)
            : "";

          // Reuse an existing widget for this block (matched by overlapping range
          // + same renderer + same text) instead of creating a fresh one. A block
          // whose text changed from outside its embed (an embed's own save already
          // set its source) gets a fresh widget: the embed renders the new text, not
          // its old state over it.
          let widget: CustomBlockWidget | null = null;
          for (const pw of prevWidgets) {
            if (pw.used || pw.widget.lang !== lang || pw.widget.renderer !== renderer) continue;
            if (pw.from <= to && pw.to >= from) {
              pw.used = true;
              if (pw.widget.source === source) widget = pw.widget;
              break;
            }
          }
          if (!widget) widget = new CustomBlockWidget(source, lang, renderer, viewRef);

          decos.push(Decoration.replace({ widget, block: true }).range(from, to));
          n = close + 1;
          continue;
        }
      }
    }
    n++;
  }

  return Decoration.set(decos, true);
}
