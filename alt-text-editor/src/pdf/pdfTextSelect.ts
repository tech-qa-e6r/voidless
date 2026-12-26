// Selecting text over the reader's text layers, ported from pdf.js
// web/text_layer_builder.js (Apache-2.0). The text layer is transparent spans laid over
// the canvas; between them is empty page. Dragging over that emptiness, WebKit (and
// Chromium before 148) extends the selection to everything up to the layer's end — a
// line became the rest of the page. So each layer ends in an .endOfContent block, moved
// next to the span the selection is changing while a selection is made: the jump is at
// most that span. Copying gives the text as read, not as the PDF encodes it (ligatures
// opened, no NUL characters).
//
// A drag that starts on empty page (a margin, between paragraphs, between pages) is ours:
// WebKit anchored it at the layer's first text, so a highlight from the left margin ran
// from the top of the page. It's anchored at the text nearest the press and followed to
// the text nearest the pointer, as Preview does.

import { rangeText } from "./pdfDom";

/** Text layer → its .endOfContent. */
const layers = new Map<HTMLElement, HTMLElement>();
let listening: AbortController | null = null;

/** pdf.js web/ui_utils.js removeNullCharacters (the default form). */
const removeNullCharacters = (s: string) => s.replaceAll("\x00", "");

function reset(end: HTMLElement, layer: HTMLElement) {
  layer.append(end);
  end.style.width = "";
  end.style.height = "";
  layer.classList.remove("selecting");
}

type Caret = { node: Node; offset: number };

function caretFromPoint(x: number, y: number): Caret | null {
  const d = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  if (typeof d.caretPositionFromPoint === "function") {
    const p = d.caretPositionFromPoint(x, y);
    return p ? { node: p.offsetNode, offset: p.offset } : null;
  }
  const r = d.caretRangeFromPoint?.(x, y);
  return r ? { node: r.startContainer, offset: r.startOffset } : null;
}

/** The text position nearest a point over the pages: under it, or at the near end of the
 *  closest run of text (its own line first) on the rendered pages. */
function caretNear(x: number, y: number): Caret | null {
  let best: { span: HTMLElement; text: Text; r: DOMRect } | null = null, bestScore = Infinity;
  for (const layer of layers.keys()) {
    const lr = layer.getBoundingClientRect();
    const ly = y < lr.top ? lr.top - y : y > lr.bottom ? y - lr.bottom : 0;
    if (ly * 1e4 >= bestScore) continue;
    for (const span of layer.querySelectorAll("span")) {
      const text = span.firstChild;
      if (!(text instanceof Text) || !text.length) continue;
      const r = span.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
      const score = dy * 1e4 + dx;
      if (score < bestScore) { bestScore = score; best = { span, text, r }; }
    }
  }
  if (!best) return null;
  const { span, text, r } = best;
  // A right-to-left run (pdf.js sets its dir) starts on the right: Hebrew, Arabic.
  const rtl = getComputedStyle(span).direction === "rtl";
  const leftEnd = rtl ? text.length : 0, rightEnd = rtl ? 0 : text.length;
  if (x <= r.left) return { node: text, offset: leftEnd };
  if (x >= r.right) return { node: text, offset: rightEnd };
  const c = caretFromPoint(x, Math.min(Math.max(y, r.top + 1), r.bottom - 1));
  if (c?.node === text) return c;
  return { node: text, offset: x - r.left < r.right - x ? leftEnd : rightEnd };
}

/** A press on the pages but not on their text (nor a link or the reader's popover). */
function onEmptyPage(t: Element): boolean {
  if (!t.closest(".pdfv-strip") || t.closest(".pdfv-link, .pdfv-pop")) return false;
  return !(t.tagName === "SPAN" && t.closest(".textLayer") && t.firstChild instanceof Text);
}

function dragFromEmptyPage(down: MouseEvent, target: Element) {
  down.preventDefault(); // no selection of the browser's own
  target.closest<HTMLElement>(".pdfv")?.focus({ preventScroll: true });
  const sel = document.getSelection();
  if (!sel) return;
  // ⇧ extends the selection there is, as on text.
  const keep = down.shiftKey && !!sel.anchorNode?.parentElement?.closest(".textLayer");
  const anchor = keep ? { node: sel.anchorNode as Node, offset: sel.anchorOffset } : caretNear(down.clientX, down.clientY);
  if (!keep) sel.removeAllRanges();
  if (!anchor) return;
  const scroller = target.closest<HTMLElement>(".pdfv-scroll");
  let moved = keep;
  const move = (e: MouseEvent) => {
    if (!moved && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 3) return;
    moved = true;
    // Past the view's edge, it scrolls on.
    const sr = scroller?.getBoundingClientRect();
    if (scroller && sr) {
      if (e.clientY > sr.bottom) scroller.scrollTop += Math.min(40, e.clientY - sr.bottom);
      else if (e.clientY < sr.top) scroller.scrollTop -= Math.min(40, sr.top - e.clientY);
    }
    const focus = caretNear(e.clientX, e.clientY);
    if (focus) sel.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  };
  const end = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", end, true);
    window.removeEventListener("blur", end);
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", end, true);
  window.addEventListener("blur", end);
  if (keep) move(down);
}

function listen() {
  if (listening) return;
  listening = new AbortController();
  const { signal } = listening;
  document.addEventListener("mousedown", (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (e.button === 0 && t && onEmptyPage(t)) dragFromEmptyPage(e, t);
  }, { capture: true, signal });
  let pointerDown = false;
  document.addEventListener("pointerdown", () => { pointerDown = true; }, { signal });
  document.addEventListener("pointerup", () => { pointerDown = false; layers.forEach(reset); }, { signal });
  window.addEventListener("blur", () => { pointerDown = false; layers.forEach(reset); }, { signal });
  document.addEventListener("keyup", () => { if (!pointerDown) layers.forEach(reset); }, { signal });

  let modern: boolean | undefined;
  let prevRange: Range | null = null;
  document.addEventListener("selectionchange", () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0) {
      layers.forEach(reset);
      return;
    }
    // Every layer the selection runs through is "selecting" (Firefox makes a range per page).
    const active = new Set<HTMLElement>();
    for (let i = 0; i < selection.rangeCount; i++) {
      const range = selection.getRangeAt(i);
      for (const layer of layers.keys()) if (!active.has(layer) && range.intersectsNode(layer)) active.add(layer);
    }
    for (const [layer, end] of layers) {
      if (active.has(layer)) layer.classList.add("selecting");
      else reset(end, layer);
    }

    if (modern === undefined) {
      const first = layers.keys().next().value;
      modern = !!first && getComputedStyle(first).getPropertyValue("-moz-user-select") === "none";
      if (!modern) {
        const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands;
        const chromium = brands ? brands.find((b) => b.brand === "Chromium")?.version : /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
        modern = !!chromium && parseInt(chromium, 10) >= 148;
      }
    }
    if (modern) return; // Firefox and Chromium 148+ don't jump

    const range = selection.getRangeAt(0);
    const modifyStart = !!prevRange && (
      range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 ||
      range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
    let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
    if (anchor?.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (anchor instanceof Element && anchor.classList.contains("highlight")) anchor = anchor.parentNode;
    if (!modifyStart && range.endOffset === 0 && anchor) {
      do {
        while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
        anchor = anchor?.previousSibling ?? null;
      } while (anchor && !anchor.childNodes.length);
    }
    const parentLayer = anchor?.parentElement?.closest<HTMLElement>(".textLayer");
    const end = parentLayer ? layers.get(parentLayer) : undefined;
    if (anchor && parentLayer && end) {
      end.style.width = parentLayer.style.width;
      end.style.height = parentLayer.style.height;
      end.style.userSelect = "text";
      anchor.parentElement?.insertBefore(end, modifyStart ? anchor : anchor.nextSibling);
    }
    prevRange = range.cloneRange();
  }, { signal });
}

/**
 * Wires a rendered text layer: its .endOfContent (appended here), the copy handler, the
 * shared listeners (installed with the first layer, removed with the last). Returns the
 * unbinding. `normalizeUnicode`: pdf.js's own (lib.normalizeUnicode).
 */
export function bindTextLayer(div: HTMLElement, normalizeUnicode: (s: string) => string): () => void {
  const end = document.createElement("div");
  end.className = "endOfContent";
  div.append(end);
  const ac = new AbortController();
  div.addEventListener("mousedown", () => div.classList.add("selecting"), { signal: ac.signal });
  div.addEventListener("copy", (e) => {
    const text = document.getSelection()?.toString() ?? "";
    e.clipboardData?.setData("text/plain", removeNullCharacters(normalizeUnicode(text)));
    e.preventDefault();
    e.stopPropagation();
  }, { signal: ac.signal });
  layers.set(div, end);
  listen();
  return () => {
    ac.abort();
    layers.delete(div);
    end.remove();
    div.classList.remove("selecting");
    if (!layers.size) {
      listening?.abort();
      listening = null;
    }
  };
}

/** The selection's text as copying gives it, one line per line. */
export function selectionText(range: Range, normalizeUnicode: (s: string) => string): string {
  return removeNullCharacters(normalizeUnicode(rangeText(range))).replace(/[ \t]*\n[ \t]*/g, "\n").trim();
}
