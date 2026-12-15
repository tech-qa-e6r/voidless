// Drawing a PDF's pages for the reader, outside React: canvases and text layers are heavy
// DOM that must outlive a page box scrolled out of the window and back, and only so many
// may exist at once. One render runs at a time, by priority (pdfRenderQueue.ts): pages in
// view, then the next one each way, then the sidebar's thumbnails. A re-render (zoom, a
// screen with another pixel ratio) draws into a new canvas and swaps it in when done — a
// canvas is never in two renders at once, and the old one stays shown (stretched) until
// then. Drawn pages beyond MAX_RENDERED, least recently seen first, give their memory back.
// A page too big for one canvas at the screen's pixel ratio (zoomed in, a large drawing) is
// drawn coarser, and once the view stops moving the part of it in view is drawn sharp on a
// second canvas over it (pdf.js web/pdf_page_detail_view.js), again when the view leaves
// that part; it goes when the page leaves the view or is drawn at another scale.

import { isAbort, isRenderCancelled } from "./pdfjs";
import { bindTextLayer } from "./pdfTextSelect";
import {
  canvasRatio, detailPlan, nextPageToRender, pagesToKeep, pagesToRelease, rectCovers, visiblePart, type DetailPlan,
} from "./pdfRenderQueue";
import { pdfRectToPage, type PageSize } from "./pdfGeometry";
import { safeLinkUrl } from "./pdfNav";
import type { FindRun } from "./pdfFind";
import type { PdfRect } from "./pdfMarks";
import type {
  PdfDocumentProxy, PdfExplicitDest, PdfjsLib, PdfPageProxy, PdfPageViewport, PdfRenderTask, PdfTextLayer,
} from "./pdfjs-types";

/** pdf.js's 100 %: a PDF point is 96/72 CSS px (display_utils.js PixelsPerInch). */
export const PDF_TO_CSS = 96 / 72;
/** Thumbnails' width in CSS px (the sidebar shows them at this size). */
export const THUMB_WIDTH = 116;
/** How long the view stays still before parts in view are drawn sharp (pdf.js waits as
 *  long after a scroll). */
const DETAIL_SETTLE_MS = 100;

/** A link on a page: where it is (fractions of the page) and what it leads to — a web or
 *  mail address that may open in the browser (safeLinkUrl), or a place in the file. */
export interface PdfLink { rect: PdfRect; url: string | null; dest: string | PdfExplicitDest | null }

interface TextSlot { div: HTMLElement; layer: PdfTextLayer; scale: number; ready: boolean; unbind: () => void }

/** The part of a page drawn sharp over its canvas: where (fractions of the page) and its
 *  canvas (null: pdf.js couldn't draw it — not tried again until the view leaves it). */
interface Detail { canvas: HTMLCanvasElement | null; area: PdfRect }

interface Slot {
  canvas: HTMLCanvasElement | null;
  /** The scale key the canvas was drawn at ("" = nothing drawn). */
  drawnAt: string;
  /** The page's CSS size at that scale (the canvas has fewer px per CSS px if capped). */
  w: number;
  h: number;
  task: PdfRenderTask | null;
  detail: Detail | null;
  /** A sharp part being drawn; whoever stops it clears this. */
  detailTask: { task: PdfRenderTask; area: PdfRect } | null;
  text: TextSlot | null;
  /** Where the page box shows it, while the box is in the DOM. */
  hosts: { canvas: HTMLElement; text: HTMLElement } | null;
}

export interface PdfRendererEvents {
  /** A page's text layer is in place (find boxes its matches, a selection can start). */
  onText(page: number): void;
  /** A page's thumbnail (a blob: URL) is ready. */
  onThumb(page: number, url: string): void;
}

/** What the view showed of a page box when it last stopped moving, and the box's width
 *  (CSS px) then. */
interface ViewPart { area: PdfRect; boxW: number }

/** A canvas's pixels go back to the system now, not when it's collected (WebKit holds on). */
function freeCanvas(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  canvas.width = canvas.height = 0;
  canvas.remove();
}

/** A page's text as runs, in the order its text layer makes spans (marked content left
 *  out, as text_layer.js leaves it out of textContentItemsStr). Read by hand rather than
 *  getTextContent's `for await`, which WebKit's streams don't support. */
export async function readTextRuns(page: PdfPageProxy): Promise<FindRun[]> {
  const reader = page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }).getReader();
  const runs: FindRun[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return runs;
    for (const item of value.items) if ("str" in item) runs.push({ str: item.str, hasEOL: item.hasEOL });
  }
}

export class PdfRenderer {
  private slots = new Map<number, Slot>();
  private proxies = new Map<number, Promise<PdfPageProxy>>();
  private links = new Map<number, Promise<PdfLink[]>>();
  /** Drawn pages, least recently seen first. */
  private drawn: number[] = [];
  private inView: number[] = [];
  private scrolledDown = true;
  private scale = 1;
  private output = 1;
  private key = "";
  private busy = false;
  private destroyed = false;
  private thumbs = new Map<number, string>();
  private thumbsWanted: number[] = [];
  private thumbsFailed = new Set<number>();
  /** Parts of the pages in view, by page; null while the view moves. */
  private parts: Map<number, ViewPart> | null = null;
  private settleTimer = 0;

  constructor(private lib: PdfjsLib, private doc: PdfDocumentProxy, private events: PdfRendererEvents) {}

  get numPages(): number { return this.doc.numPages; }

  page(n: number): Promise<PdfPageProxy> {
    let p = this.proxies.get(n);
    if (!p) {
      p = this.doc.getPage(n);
      this.proxies.set(n, p);
      p.catch(() => this.proxies.delete(n));
    }
    return p;
  }

  /** A page's size at 100 % (CSS px, its /Rotate applied). */
  async pageSize(n: number): Promise<PageSize> {
    const vp = (await this.page(n)).getViewport({ scale: PDF_TO_CSS });
    return { w: vp.width, h: vp.height };
  }

  /** The page's viewport at 100 %. */
  async viewport(n: number): Promise<PdfPageViewport> {
    return (await this.page(n)).getViewport({ scale: PDF_TO_CSS });
  }

  /** The page's links: web/mail addresses and places in the file. Every other action
   *  (launch a file, run a script, a form reset, another scheme) isn't a link here. */
  pageLinks(n: number): Promise<PdfLink[]> {
    let p = this.links.get(n);
    if (!p) {
      p = (async () => {
        const page = await this.page(n);
        const vp = page.getViewport({ scale: 1 });
        const out: PdfLink[] = [];
        for (const a of await page.getAnnotations({ intent: "display" })) {
          if (a.subtype !== "Link") continue;
          const rect = pdfRectToPage(a.rect, vp.transform, vp.width, vp.height);
          const url = safeLinkUrl(a.url);
          const dest = a.dest ?? null;
          if (rect && (url || dest)) out.push({ rect, url, dest });
        }
        return out;
      })();
      this.links.set(n, p);
      p.catch(() => this.links.delete(n));
    }
    return p;
  }

  /** The scale pages are drawn at (1 = 100 %) and canvas pixels per CSS px (the screen's
   *  pixel ratio times the interface zoom). Pages drawn otherwise are drawn again. */
  setScale(scale: number, output: number): void {
    const key = `${scale}:${output}`;
    if (key === this.key) return;
    this.scale = scale;
    this.output = output;
    this.key = key;
    for (const s of this.slots.values()) {
      s.task?.cancel();
      s.task = null;
      // A sharp part drawn at the old scale stays (stretched) until the page is drawn again.
      s.detailTask?.task.cancel();
      s.detailTask = null;
    }
    this.pump();
  }

  /** The page box of `n` is in the DOM: show what's drawn there. */
  attach(n: number, canvasHost: HTMLElement, textHost: HTMLElement): void {
    const s = this.slot(n);
    s.hosts = { canvas: canvasHost, text: textHost };
    if (s.canvas) canvasHost.replaceChildren(s.canvas);
    if (s.detail?.canvas) canvasHost.append(s.detail.canvas);
    if (s.text) textHost.replaceChildren(s.text.div);
    // A page drawn earlier is back with its text: find can now scroll to a match on it
    // (its spans measure nothing out of the DOM).
    if (s.text?.ready) this.events.onText(n);
    this.pump();
  }

  /** …and left it (scrolled far away); what's drawn stays for when it's back. */
  detach(n: number): void {
    const s = this.slots.get(n);
    if (s) s.hosts = null;
  }

  /**
   * What the reader shows: the pages in view (most seen first), the last scroll's
   * direction, pages not to let go of whatever happens (a selection runs through them).
   */
  view(inView: number[], scrolledDown: boolean, hold: Set<number>): void {
    this.inView = inView;
    this.scrolledDown = scrolledDown;
    const seen = new Set(inView);
    this.drawn = [...this.drawn.filter((p) => !seen.has(p)), ...this.drawn.filter((p) => seen.has(p))];
    const keep = pagesToKeep(inView, this.numPages);
    for (const p of hold) keep.add(p);
    for (const p of pagesToRelease(this.drawn, keep)) this.release(p);
    // Sharp parts: gone with their page from the view, stopped once the view leaves the
    // part being drawn; new ones wait until the view stops moving.
    for (const [p, s] of this.slots) {
      if (!s.detail && !s.detailTask) continue;
      if (!seen.has(p)) this.dropDetail(s);
      else if (s.detailTask) {
        const now = this.visibleArea(s);
        if (!now || !rectCovers(s.detailTask.area, now)) {
          s.detailTask.task.cancel();
          s.detailTask = null;
        }
      }
    }
    this.parts = null;
    clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => this.settle(), DETAIL_SETTLE_MS);
    this.pump();
  }

  /** Thumbnails the sidebar shows now (drawn when no page waits). */
  wantThumbs(pages: number[]): void {
    this.thumbsWanted = pages;
    this.pump();
  }

  thumb(n: number): string | undefined {
    return this.thumbs.get(n);
  }

  /** The page's text layer, once its text is in. */
  textLayer(n: number): HTMLElement | null {
    const t = this.slots.get(n)?.text;
    return t?.ready ? t.div : null;
  }

  /** The text layer's spans, one per run of readTextRuns (an empty run has one too, not in
   *  the DOM). */
  textDivs(n: number): HTMLElement[] | null {
    const t = this.slots.get(n)?.text;
    return t?.ready ? t.layer.textDivs : null;
  }

  /** Text layers in place, by page. */
  textLayers(): Map<number, HTMLElement> {
    const out = new Map<number, HTMLElement>();
    for (const [n, s] of this.slots) if (s.text?.ready) out.set(n, s.text.div);
    return out;
  }

  destroy(): void {
    this.destroyed = true;
    clearTimeout(this.settleTimer);
    for (const n of [...this.slots.keys()]) this.release(n);
    this.slots.clear();
    for (const url of this.thumbs.values()) URL.revokeObjectURL(url);
    this.thumbs.clear();
    this.lib.TextLayer.cleanup();
  }

  private slot(n: number): Slot {
    let s = this.slots.get(n);
    if (!s) {
      s = { canvas: null, drawnAt: "", w: 0, h: 0, task: null, detail: null, detailTask: null, text: null, hosts: null };
      this.slots.set(n, s);
    }
    return s;
  }

  private isDrawn = (n: number) => this.slots.get(n)?.drawnAt === this.key;

  private pump(): void {
    if (this.busy || this.destroyed || !this.key) return;
    const next = nextPageToRender(this.inView, this.isDrawn, this.scrolledDown, this.numPages, this.detailDue);
    let job: Promise<void> | null = null;
    if (next) job = next.detail ? this.drawDetail(next.page) : this.draw(next.page);
    else {
      const t = this.thumbsWanted.find((p) => !this.thumbs.has(p) && !this.thumbsFailed.has(p));
      if (t !== undefined) job = this.drawThumb(t);
    }
    if (!job) return;
    this.busy = true;
    void job.catch((e) => console.error("PDF: couldn't draw a page:", e)).finally(() => {
      this.busy = false;
      this.pump();
    });
  }

  private async draw(n: number): Promise<void> {
    const key = this.key, scale = this.scale, output = this.output;
    const s = this.slot(n);
    let page: PdfPageProxy;
    try {
      page = await this.page(n);
    } catch (e) {
      s.drawnAt = key;
      throw e;
    }
    if (this.destroyed || key !== this.key) return;
    const viewport = page.getViewport({ scale: scale * PDF_TO_CSS });
    // The CSS size as the layout rounds it, times the pixel ratio — less for a canvas the
    // webview won't draw (pdf.js display_utils.js OutputScale.limitCanvas).
    const w = Math.max(1, Math.floor(viewport.width)), h = Math.max(1, Math.floor(viewport.height));
    const ratio = canvasRatio(w, h, output);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(w * ratio));
    canvas.height = Math.max(1, Math.floor(h * ratio));
    canvas.setAttribute("role", "presentation");
    const task = page.render({
      canvas,
      viewport,
      transform: [canvas.width / viewport.width, 0, 0, canvas.height / viewport.height, 0, 0],
    });
    s.task = task;
    try {
      await task.promise;
    } catch (e) {
      freeCanvas(canvas);
      if (isRenderCancelled(e)) return;
      // A page pdf.js can't draw stays blank at this scale rather than being tried forever.
      if (key === this.key) s.drawnAt = key;
      throw e;
    } finally {
      if (s.task === task) s.task = null;
    }
    if (this.destroyed || key !== this.key || this.slots.get(n) !== s) { freeCanvas(canvas); return; }
    const old = s.canvas;
    this.dropDetail(s);
    s.canvas = canvas;
    s.drawnAt = key;
    s.w = w;
    s.h = h;
    s.hosts?.canvas.replaceChildren(canvas);
    if (old !== canvas) freeCanvas(old);
    this.drawn = [...this.drawn.filter((p) => p !== n), n];
    if (!s.text) this.makeText(n, s, page, viewport, scale);
    else if (s.text.scale !== scale) {
      // The spans' widths are measured at a scale (text_layer.js): measure again.
      s.text.layer.update({ viewport });
      s.text.scale = scale;
    }
    if (!this.thumbs.has(n)) void this.thumbFrom(n, canvas);
  }

  private makeText(n: number, s: Slot, page: PdfPageProxy, viewport: PdfPageViewport, scale: number) {
    const div = document.createElement("div");
    div.className = "textLayer";
    // A PDF 2.0 page with its own unit (pdf.js sets it on its page box).
    if (page.userUnit !== 1) div.style.setProperty("--user-unit", String(page.userUnit));
    const layer = new this.lib.TextLayer({
      textContentSource: page.streamTextContent({ includeMarkedContent: true, disableNormalization: true }),
      container: div,
      viewport,
    });
    const text: TextSlot = { div, layer, scale, ready: false, unbind: () => {} };
    s.text = text;
    s.hosts?.text.replaceChildren(div);
    layer.render().then(() => {
      if (s.text !== text || this.destroyed) return;
      text.unbind = bindTextLayer(div, this.lib.normalizeUnicode);
      text.ready = true;
      this.events.onText(n);
    }, (e: unknown) => {
      if (!isAbort(e)) console.error("PDF: couldn't lay out a page's text:", e);
    });
  }

  /** What the view shows of the page box now (fractions of the page), if it's in the DOM. */
  private visibleArea(s: Slot): PdfRect | null {
    const host = s.hosts?.canvas;
    if (!host) return null;
    const scroller = host.closest(".pdfv-scroll");
    const view = scroller ? scroller.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    return visiblePart(host.getBoundingClientRect(), view);
  }

  /** The view stopped moving: what it shows of each page is measured, sharp parts can go. */
  private settle(): void {
    if (this.destroyed) return;
    const parts = new Map<number, ViewPart>();
    for (const p of this.inView) {
      const s = this.slots.get(p), area = s && this.visibleArea(s);
      if (s?.hosts && area) parts.set(p, { area, boxW: s.hosts.canvas.offsetWidth });
    }
    this.parts = parts;
    this.pump();
  }

  /** The sharp part page `n` wants drawn now, if any: the view is still, the page drawn at
   *  this scale on a capped canvas, and what's in view not drawn sharp yet. */
  private detailFor(n: number): DetailPlan | null {
    const s = this.slots.get(n), part = this.parts?.get(n);
    if (!s?.canvas || !s.hosts || !part || s.drawnAt !== this.key || s.detailTask) return null;
    // The box is zoomed past what's drawn: the new scale comes once the zoom settles.
    if (Math.abs(part.boxW - s.w) > 1) return null;
    if (s.detail && rectCovers(s.detail.area, part.area)) return null;
    return detailPlan(part.area, s.w, s.h, this.output, s.canvas.width / s.w);
  }

  private detailDue = (n: number) => this.detailFor(n) !== null;

  /** Draws the part of page `n` in view sharp (pdf.js PDFPageDetailView.draw); the part
   *  drawn before stays shown until it's done. */
  private async drawDetail(n: number): Promise<void> {
    const page = await this.page(n);
    // Checked again: the view may have moved meanwhile.
    const plan = this.detailFor(n), s = this.slots.get(n);
    if (this.destroyed || !plan || !s) return;
    const { area, ratio } = plan;
    const viewport = page.getViewport({ scale: this.scale * PDF_TO_CSS });
    const canvas = document.createElement("canvas");
    // Sized by the CSS size the plan was capped for, as the page's canvas is.
    canvas.width = Math.max(1, Math.floor(area.w * s.w * ratio));
    canvas.height = Math.max(1, Math.floor(area.h * s.h * ratio));
    canvas.setAttribute("role", "presentation");
    // Placed in fractions of the page, so a zoom stretches it with the canvas under it.
    const pct = (v: number) => `${v * 100}%`;
    Object.assign(canvas.style, { left: pct(area.x), top: pct(area.y), width: pct(area.w), height: pct(area.h) });
    const sx = canvas.width / (area.w * viewport.width), sy = canvas.height / (area.h * viewport.height);
    const task = page.render({
      canvas,
      viewport,
      transform: [sx, 0, 0, sy, -area.x * viewport.width * sx, -area.y * viewport.height * sy],
    });
    const job = { task, area };
    s.detailTask = job;
    try {
      await task.promise;
    } catch (e) {
      freeCanvas(canvas);
      // Stopped: the view moved, the scale changed, the page went.
      if (s.detailTask !== job) return;
      s.detailTask = null;
      freeCanvas(s.detail?.canvas ?? null);
      s.detail = { canvas: null, area };
      if (!isRenderCancelled(e)) throw e;
      return;
    }
    if (s.detailTask !== job) { freeCanvas(canvas); return; }
    s.detailTask = null;
    const old = s.detail?.canvas ?? null;
    s.detail = { canvas, area };
    s.hosts?.canvas.append(canvas);
    freeCanvas(old);
  }

  /** Stops and frees a page's sharp part. */
  private dropDetail(s: Slot): void {
    s.detailTask?.task.cancel();
    s.detailTask = null;
    freeCanvas(s.detail?.canvas ?? null);
    s.detail = null;
  }

  private release(n: number): void {
    const s = this.slots.get(n);
    if (!s) return;
    s.task?.cancel();
    s.task = null;
    this.dropDetail(s);
    freeCanvas(s.canvas);
    s.canvas = null;
    s.drawnAt = "";
    if (s.text) {
      s.text.layer.cancel();
      s.text.unbind();
      s.text.div.remove();
      s.text = null;
    }
    this.drawn = this.drawn.filter((p) => p !== n);
    // The page's parsed resources go too; pdf.js waits for a render still running.
    void this.proxies.get(n)?.then((p) => p.cleanup()).catch(() => {});
  }

  /** The thumbnail made from the page as drawn: no second render. */
  private async thumbFrom(n: number, canvas: HTMLCanvasElement): Promise<void> {
    // Capped like a page: a very tall, narrow page would make a canvas too tall to encode.
    const cssH = (THUMB_WIDTH * canvas.height) / canvas.width;
    const ratio = canvasRatio(THUMB_WIDTH, cssH, this.output);
    const w = Math.max(1, Math.round(THUMB_WIDTH * ratio)), h = Math.max(1, Math.round(cssH * ratio));
    const small = document.createElement("canvas");
    small.width = w;
    small.height = h;
    const ctx = small.getContext("2d");
    if (!ctx) return;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, w, h);
    await this.keepThumb(n, small);
  }

  private async drawThumb(n: number): Promise<void> {
    try {
      const page = await this.page(n);
      if (this.destroyed) return;
      const base = page.getViewport({ scale: 1 });
      const ratio = canvasRatio(THUMB_WIDTH, (THUMB_WIDTH * base.height) / base.width, this.output);
      const viewport = page.getViewport({ scale: (THUMB_WIDTH * ratio) / base.width });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      await page.render({ canvas, viewport }).promise;
      if (!this.destroyed) await this.keepThumb(n, canvas);
      else freeCanvas(canvas);
    } catch (e) {
      // A page that can't be drawn isn't tried again and again.
      this.thumbsFailed.add(n);
      if (!isRenderCancelled(e)) throw e;
    }
  }

  /** Keeps a thumbnail as a JPEG blob (an <img> costs far less than a live canvas). */
  private async keepThumb(n: number, canvas: HTMLCanvasElement): Promise<void> {
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    freeCanvas(canvas);
    // Not encoded: not tried again (the queue would pick this page forever).
    if (!blob) { this.thumbsFailed.add(n); return; }
    if (this.destroyed || this.thumbs.has(n)) return;
    const url = URL.createObjectURL(blob);
    this.thumbs.set(n, url);
    this.events.onThumb(n, url);
  }
}
