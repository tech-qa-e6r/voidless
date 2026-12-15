// The PDF reader for one open document: a continuous strip of pages (only those near the
// view are in the DOM, only those in view and next to it are drawn — pdfRenderQueue.ts),
// the toolbar, the sidebar, highlights and bookmarks (pdfMarksStore.ts), find, and the
// keyboard. Zoom scales the pages with CSS at once and draws them sharp again once it
// settles; the point under the pointer stays put. The place read last is kept in the
// marks file and opened again, on this computer and the others.

import React from "react";
import { exists } from "@tauri-apps/plugin-fs";
import { openUrl } from "@tauri-apps/plugin-opener";
import { t, tk } from "../i18n";
import { isModLetter } from "../letterKey";
import { showToast } from "../toast";
import { cssZoomFactor, toCssPx } from "../uiZoom";
import { arrowsGoAcross, isZoomKey, pdfHasKeys, pdfOwnsKey, scrollChord } from "./pdfKeys";
import { pdfFileName } from "./pdfDock";
import { PDF_MARK_COLORS, findDocByFingerprint, newMarkId, type PdfBookmark, type PdfHighlight, type PdfMarkColor, type PdfRect } from "./pdfMarks";
import { flushPdfMarks, getPdfDocMarks, getPdfMarksFile, pdfMarksDo, pdfMarksLoaded, usePdfDocMarks } from "./pdfMarksStore";
import { layoutStrip, pageLeft, rectsHit, spotAt, stripY, toPageRects, withPageSizes, type PageSize, type PdfSpot, type StripLayout } from "./pdfGeometry";
import { pagesInView, pagesToMount } from "./pdfRenderQueue";
import { scrollAfterZoom, stepZoom, zoomBy, zoomScale, ZOOM_MAX, ZOOM_MIN, type PdfZoomMode } from "./pdfZoom";
import { destPage, destTop, flattenOutline, outlineTitleFor, pageLabel, safeLinkUrl } from "./pdfNav";
import { findHits } from "./pdfFind";
import { PDF_TO_CSS, PdfRenderer, type PdfLink } from "./pdfRenderer";
import { boxOf, clipRange, hitTextBoxes, rangeTextBoxes, snapRangeToWords } from "./pdfDom";
import { selectionText } from "./pdfTextSelect";
import { cachedPdfSettings, savePdfSetting, type PdfSidebarState } from "./pdfSettings";
import { usePdfFind, type FindSpot } from "./usePdfFind";
import PdfPage from "./PdfPage";
import { PdfFindBar, PdfToolbar } from "./PdfToolbar";
import { PdfSidebar, type OutlineItem } from "./PdfSidebar";
import { PdfIconCopy, PdfIconTrash } from "./pdfIcons";
import type { PdfDocumentProxy, PdfExplicitDest, PdfjsLib } from "./pdfjs-types";

interface PdfReaderProps {
  lib: PdfjsLib;
  doc: PdfDocumentProxy;
  path: string;
  /** The PDF's path in the vault (its marks' key); null outside one — no marks then. */
  rel: string | null;
  vaultRoot: string;
  /** Where to open (the file was reloaded); else the marks' last spot. */
  startSpot: PdfSpot | null;
  /** The place read now, as it changes. */
  onSpot: (spot: PdfSpot) => void;
  /** Beside the notes, and its toolbar's dock and close buttons (PdfViewer). */
  docked?: boolean;
  onToggleDock?: () => void;
  onClose?: () => void;
}

/** A zoom settles this long before the pages are drawn again at the new size. */
const ZOOM_SETTLE_MS = 220;
/** The reading spot is noted this long after the scrolling stops. */
const SPOT_SAVE_MS = 1000;
/** Page sizes are asked for this many at a time. */
const SIZE_BATCH = 32;
/** Past this many pages only those near the view are asked for their size: each one asked
 *  stays in memory, and a file of a few KB can claim millions (pdf.js's viewer goes lazy
 *  at the same count, PagesCountLimit.FORCE_LAZY_PAGE_INIT). */
const EAGER_SIZES_MAX = 5_000;
/** The pages' scrollbar (pdfViewer.css .pdfv-scroll::-webkit-scrollbar): a fit leaves room
 *  for it. */
const SCROLLBAR = 8;
/** ↑ / ↓ scroll this far; Space and Page Down a view less this. */
const LINE = 40;
/** A page reached by a link, the contents or a bookmark shows this much of the gap above. */
const GO_MARGIN = 6;
/** Restore the last spot without waiting longer than this for the page sizes before it. */
const RESTORE_WAIT_MS = 2500;
/** A US Letter page at 100 %: the size used when not even page 1 gives one. */
const FALLBACK_SIZE: PageSize = { w: 816, h: 1056 };

/** A popover anchored on a page: under (or over) a line of a selection or a highlight;
 *  `x`, `top`, `bottom` are fractions of the page. */
type Pop =
  | { kind: "select"; page: number; x: number; top: number; bottom: number }
  | { kind: "mark"; id: string; page: number; x: number; top: number; bottom: number };

const round4 = (v: number) => Math.round(v * 10_000) / 10_000;

export default function PdfReader({ lib, doc, path, rel, vaultRoot, startSpot, onSpot, docked = false, onToggleDock, onClose }: PdfReaderProps) {
  const numPages = doc.numPages;
  const rootRef = React.useRef<HTMLDivElement>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const findInputRef = React.useRef<HTMLInputElement>(null);
  // For the keyboard's listeners, set up once (the reader moves across without remounting).
  const dockedRef = React.useRef(docked);
  dockedRef.current = docked;

  // ── Settings (the app's, not the file's) ──
  const initial = cachedPdfSettings();
  const [zoomMode, setZoomMode] = React.useState<PdfZoomMode>(initial?.zoom ?? "width");
  const [dark, setDark] = React.useState(initial?.dark ?? false);
  // The sidebar over the whole area, and its own beside the notes (closed at first: the
  // dock is narrow) — each as last left, switched as the reader moves across.
  const [fullSidebar, setFullSidebar] = React.useState<PdfSidebarState>(initial?.sidebar ?? { open: true, tab: "pages" });
  const [dockSidebar, setDockSidebar] = React.useState<PdfSidebarState>(initial?.dockSidebar ?? { open: false, tab: "pages" });
  const sidebar = docked ? dockSidebar : fullSidebar;
  const setSidebar = (next: PdfSidebarState) => {
    if (docked) { setDockSidebar(next); savePdfSetting("dockSidebar", next); }
    else { setFullSidebar(next); savePdfSetting("sidebar", next); }
  };

  // ── The renderer: canvases and text layers, outside React ──
  const [renderer, setRenderer] = React.useState<PdfRenderer | null>(null);
  const rendererRef = React.useRef<PdfRenderer | null>(null);
  rendererRef.current = renderer;
  const [textVersion, setTextVersion] = React.useState(0);
  const [thumbsVersion, setThumbsVersion] = React.useState(0);
  const onTextRef = React.useRef<(page: number) => void>(() => {});
  React.useEffect(() => {
    let thumbTimer = 0;
    const r = new PdfRenderer(lib, doc, {
      onText: (n) => onTextRef.current(n),
      // Thumbnails come in bursts: the sidebar re-renders once per burst.
      onThumb: () => {
        if (!thumbTimer) thumbTimer = window.setTimeout(() => { thumbTimer = 0; setThumbsVersion((v) => v + 1); }, 60);
      },
    });
    setRenderer(r);
    return () => { clearTimeout(thumbTimer); r.destroy(); };
  }, [lib, doc]);

  // ── Page sizes: page 1's for all at first, the real ones fetched in the background ──
  const sizesRef = React.useRef<PageSize[]>([]);
  const knownRef = React.useRef(0); // pages 1…known have their real size
  const [sizesVersion, setSizesVersion] = React.useState(0);
  /** The spot to open at, once the sizes up to it are known. */
  const pendingSpotRef = React.useRef<PdfSpot | null>(null);
  const restoreAnywayRef = React.useRef(false);
  const lazySizes = numPages > EAGER_SIZES_MAX;
  React.useEffect(() => {
    if (!renderer) return;
    let live = true;
    (async () => {
      const first = await renderer.pageSize(1).catch(() => FALLBACK_SIZE);
      if (!live) return;
      sizesRef.current = Array.from({ length: numPages }, () => first);
      knownRef.current = 1;
      // A long book: the sizes before the last spot never all come — open there at once.
      if (lazySizes) restoreAnywayRef.current = true;
      setSizesVersion((v) => v + 1);
      if (lazySizes) return;
      for (let from = 2; from <= numPages; from += SIZE_BATCH) {
        const pages = Array.from({ length: Math.min(SIZE_BATCH, numPages - from + 1) }, (_, i) => from + i);
        const got = await Promise.all(pages.map((p) => renderer.pageSize(p).catch(() => first)));
        if (!live) return;
        const had = sizesRef.current;
        sizesRef.current = withPageSizes(had, pages, got);
        const changed = sizesRef.current !== had;
        const waiting = pendingSpotRef.current;
        const reached = !!waiting && knownRef.current < waiting.page && pages[pages.length - 1] >= waiting.page;
        knownRef.current = pages[pages.length - 1];
        if (changed || reached) setSizesVersion((v) => v + 1);
      }
    })();
    return () => { live = false; };
  }, [renderer, numPages, lazySizes]);

  // ── The view: its size, the pixel ratio canvases are drawn at ──
  /** What shows of it (w, h: less the scrollbars), and its whole box (fullW, fullH). */
  const [view, setView] = React.useState({ w: 0, h: 0, fullW: 0, fullH: 0 });
  const [output, setOutput] = React.useState(1);
  React.useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const measure = () => {
      const next = { w: el.clientWidth, h: el.clientHeight, fullW: el.offsetWidth, fullH: el.offsetHeight };
      setView((v) => (v.w === next.w && v.h === next.h && v.fullW === next.fullW && v.fullH === next.fullH ? v : next));
      // The interface zoom (⌘⇧+) resizes the view too: the canvases follow it.
      setOutput(Math.round(window.devicePixelRatio * cssZoomFactor() * 100) / 100);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The window moved to a screen with another pixel ratio: the pages are drawn for it.
    let mq: MediaQueryList | null = null;
    const onRatio = () => { measure(); watch(); };
    const watch = () => {
      mq?.removeEventListener("change", onRatio);
      mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      mq.addEventListener("change", onRatio);
    };
    watch();
    return () => { ro.disconnect(); mq?.removeEventListener("change", onRatio); };
  }, []);

  // ── Zoom ──
  const currentRef = React.useRef(1);
  const scale = React.useMemo(() => {
    // A fit fits the page being read (pdf.js does the same), in the whole box less room
    // for a scrollbar: by what shows, a scrollbar the fit brings in would narrow the fit,
    // which takes the scrollbar away again — for ever.
    const ref = sizesRef.current[currentRef.current - 1] ?? sizesRef.current[0];
    return ref && view.w > 0 ? zoomScale(zoomMode, ref, { w: view.fullW, h: view.fullH }, SCROLLBAR) : 1;
    // sizesVersion: the page sizes changed (sizesRef).
  }, [zoomMode, view, sizesVersion]);
  const scaleRef = React.useRef(scale);
  scaleRef.current = scale;
  const [renderScale, setRenderScale] = React.useState(scale);
  const drawnOnceRef = React.useRef(false);
  React.useEffect(() => {
    if (renderScale === scale) return;
    // The first size is drawn at once; later ones after the zoom (or a resize) settles.
    if (!drawnOnceRef.current) { setRenderScale(scale); return; }
    const timer = setTimeout(() => setRenderScale(scale), ZOOM_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [scale, renderScale]);
  React.useEffect(() => {
    if (!renderer || !sizesRef.current.length || view.w <= 0) return;
    // The first drawing waits for the first real scale (the fit, once the view is measured).
    if (!drawnOnceRef.current && renderScale !== scale) return;
    drawnOnceRef.current = true;
    renderer.setScale(renderScale, output);
  }, [renderer, renderScale, scale, output, sizesVersion, view.w]);

  const layout = React.useMemo(() => layoutStrip(sizesRef.current, scale), [sizesVersion, scale]);
  const layoutRef = React.useRef<StripLayout>(layout);
  layoutRef.current = layout;
  /** Where in the view (CSS px) a zoom keeps its point; null: the top of the view. */
  const zoomAnchorRef = React.useRef<{ x: number; y: number } | null>(null);

  const zoomTo = (to: PdfZoomMode | "in" | "out", at?: { x: number; y: number }) => {
    const el = scrollRef.current;
    if (!el) return;
    const mode = to === "in" || to === "out" ? stepZoom(scaleRef.current, to) : to;
    if (mode === zoomMode) return;
    zoomAnchorRef.current = at ?? { x: el.clientWidth / 2, y: el.clientHeight / 2 };
    setZoomMode(mode);
    savePdfSetting("zoom", mode);
  };
  const zoomRef = React.useRef(zoomTo);
  zoomRef.current = zoomTo;

  // Pinch (⌃wheel in both engines) and WebKit's gesture events zoom round the pointer.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const at = (cx: number, cy: number) => {
      const r = el.getBoundingClientRect();
      return { x: toCssPx(cx - r.left), y: toCssPx(cy - r.top) };
    };
    // The unrounded scale of a pinch in progress: steps under 1 % add up.
    let pinch = 0, pinchAt = 0, gesture = false, gestureFrom = 1;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      if (gesture) return; // WebKit's gesture events have this pinch
      const now = performance.now();
      if (now - pinchAt > 300) pinch = scaleRef.current;
      pinchAt = now;
      // A mouse wheel's notch (100 px) is a step of some 15 %, not a jump to the end.
      const dy = Math.max(-15, Math.min(15, e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY));
      pinch = Math.min(ZOOM_MAX / 100, Math.max(ZOOM_MIN / 100, pinch * Math.exp(-dy * 0.01)));
      zoomRef.current(zoomBy(pinch, 1), at(e.clientX, e.clientY));
    };
    const onGestureStart = (e: Event) => { e.preventDefault(); gesture = true; gestureFrom = scaleRef.current; };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & { scale: number; clientX: number; clientY: number };
      zoomRef.current(zoomBy(gestureFrom, g.scale), at(g.clientX, g.clientY));
    };
    const onGestureEnd = () => { gesture = false; };
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("gesturestart", onGestureStart);
    el.addEventListener("gesturechange", onGestureChange);
    el.addEventListener("gestureend", onGestureEnd);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
    };
  }, []);

  // ── Marks ──
  const marks = usePdfDocMarks(rel);
  const highlightsByPage = React.useMemo(() => {
    const out = new Map<number, PdfHighlight[]>();
    for (const h of marks?.highlights ?? []) out.set(h.page, [...(out.get(h.page) ?? []), h]);
    return out;
  }, [marks?.highlights]);
  const highlightsRef = React.useRef(highlightsByPage);
  highlightsRef.current = highlightsByPage;

  // ── Outline, page labels ──
  const [labels, setLabels] = React.useState<string[] | null>(null);
  const [outline, setOutline] = React.useState<OutlineItem[] | null>(null);

  /** A destination as a spot: its page, and how far down when it says (`withTop`). */
  const resolveDest = React.useCallback(async (dest: string | PdfExplicitDest | null, withTop: boolean): Promise<PdfSpot | null> => {
    const explicit = typeof dest === "string" ? await doc.getDestination(dest).catch(() => null) : dest;
    const target = destPage(explicit);
    if (!target) return null;
    let index: number;
    if ("ref" in target) {
      try { index = await doc.getPageIndex(target.ref); } catch { return null; }
    } else index = target.index;
    const page = index + 1;
    if (page < 1 || page > numPages) return null;
    if (!withTop) return { page, y: 0 };
    const vp = await rendererRef.current?.viewport(page).catch(() => null);
    return { page, y: (vp && destTop(explicit, vp)) ?? 0 };
  }, [doc, numPages]);

  React.useEffect(() => {
    let live = true;
    doc.getPageLabels().then((l) => {
      // Labels that are just the page numbers say nothing (pdf.js's viewer drops them too).
      if (live && l && l.length === numPages && !l.every((x, i) => x === String(i + 1))) setLabels(l);
    }, () => {});
    doc.getOutline().then(async (nodes) => {
      if (!live || !nodes?.length) return;
      const items = flattenOutline(nodes);
      setOutline(items);
      // The pages entries lead to, for their labels and a new bookmark's name.
      for (let i = 0; i < items.length && live; i += 16) {
        await Promise.all(items.slice(i, i + 16).map(async (it) => { it.entry.page = (await resolveDest(it.node.dest, false))?.page ?? null; }));
      }
      if (live) setOutline([...items]);
    }, () => {});
    return () => { live = false; };
  }, [doc, numPages, resolveDest]);

  // ── Scrolling: what's mounted, drawn, current ──
  const [mounted, setMounted] = React.useState<number[]>([]);
  const [current, setCurrent] = React.useState(1);
  const [restoring, setRestoring] = React.useState(true);
  const restoringRef = React.useRef(true);
  const lastTopRef = React.useRef(0);
  const downRef = React.useRef(true);
  /** Pages a text selection runs through: kept in the DOM and drawn. */
  const selPagesRef = React.useRef<Set<number>>(new Set());
  /** The view's top as a spot; saved as the last read spot. */
  const spotRef = React.useRef<PdfSpot>({ page: 1, y: 0 });
  const savedSpotRef = React.useRef<PdfSpot | null>(null);
  const saveTimerRef = React.useRef(0);

  const saveSpot = () => {
    if (restoringRef.current) return;
    const spot = spotRef.current;
    onSpot(spot);
    const was = savedSpotRef.current;
    if (!rel || (was && was.page === spot.page && Math.abs(was.y - spot.y) < 0.005)) return;
    savedSpotRef.current = spot;
    pdfMarksDo({ kind: "setLast", doc: rel, last: { page: spot.page, y: round4(spot.y), at: new Date().toISOString() } });
  };
  const saveSpotRef = React.useRef(saveSpot);
  saveSpotRef.current = saveSpot;

  const sync = () => {
    const el = scrollRef.current, lay = layoutRef.current;
    if (!el || !lay.tops.length) return;
    const top = el.scrollTop, bottom = top + el.clientHeight;
    const seen = pagesInView(lay, top, bottom).map((s) => s.page);
    const cur = seen[0] ?? currentRef.current;
    if (cur !== currentRef.current) { currentRef.current = cur; setCurrent(cur); }
    if (top !== lastTopRef.current) downRef.current = top > lastTopRef.current;
    lastTopRef.current = top;
    const m = pagesToMount(lay, top, bottom, selPagesRef.current);
    setMounted((prev) => (prev.length === m.length && prev.every((p, i) => p === m[i]) ? prev : m));
    if (restoringRef.current) return;
    spotRef.current = spotAt(lay, top);
    rendererRef.current?.view(seen, downRef.current, selPagesRef.current);
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => saveSpotRef.current(), SPOT_SAVE_MS);
  };
  const syncRef = React.useRef(sync);
  syncRef.current = sync;
  const rafRef = React.useRef(0);
  const onScroll = () => {
    if (!rafRef.current) rafRef.current = requestAnimationFrame(() => { rafRef.current = 0; syncRef.current(); });
  };
  React.useEffect(() => () => cancelAnimationFrame(rafRef.current), []);
  React.useEffect(() => { syncRef.current(); }, [renderer]);

  // A long book (lazySizes): the real sizes of the pages near the view, as they come in.
  const sizedRef = React.useRef<{ renderer: PdfRenderer | null; pages: Set<number> }>({ renderer: null, pages: new Set() });
  React.useEffect(() => {
    if (!renderer || !lazySizes) return;
    if (sizedRef.current.renderer !== renderer) sizedRef.current = { renderer, pages: new Set([1]) };
    const { pages } = sizedRef.current;
    const ask = mounted.filter((p) => !pages.has(p));
    if (!ask.length) return;
    for (const p of ask) pages.add(p);
    void Promise.all(ask.map((p) => renderer.pageSize(p).catch(() => null))).then((got) => {
      if (sizedRef.current.renderer !== renderer) return;
      const had = sizesRef.current;
      sizesRef.current = withPageSizes(had, ask, got);
      if (sizesRef.current !== had) setSizesVersion((v) => v + 1);
    });
  }, [renderer, lazySizes, mounted]);

  // ── Opening: marks of a file moved outside the app, then the last spot ──
  // Once per document: moved or renamed in the app, the file keeps this reader and its
  // marks were moved for it — only `rel` changes.
  const relRef = React.useRef(rel);
  relRef.current = rel;
  const [spotDecided, setSpotDecided] = React.useState(false);
  React.useEffect(() => {
    let live = true;
    (async () => {
      const fp = doc.fingerprints[0];
      if (relRef.current && fp) {
        await pdfMarksLoaded();
        if (!live) return;
        const rel = relRef.current;
        // No marks under this path, but some for the same file whose path is gone: the
        // PDF was moved or renamed outside the app — its marks come along.
        if (!getPdfDocMarks(rel)) {
          const file = getPdfMarksFile();
          const gone = new Set<string>();
          const folded = (p: string) => p.normalize("NFC").toLowerCase();
          for (const key of Object.keys(file.docs)) {
            if (key === rel || file.docs[key].fingerprint !== fp) continue;
            // Renamed in case only (in Finder, Explorer): on a disk that ignores case the old
            // name still exists — it's this very file.
            if (folded(key) === folded(rel) || !(await exists(`${vaultRoot}/${key}`).catch(() => true))) gone.add(key);
          }
          if (!live) return;
          // The page count tells a part split off a book (same fingerprint) from the book.
          const from = findDocByFingerprint(getPdfMarksFile(), fp, (key) => !gone.has(key), numPages);
          if (from) pdfMarksDo({ kind: "move", from, to: rel });
        }
        pdfMarksDo({ kind: "setFingerprint", doc: rel, fingerprint: fp, pages: numPages });
      }
      const last = relRef.current ? getPdfDocMarks(relRef.current)?.last : undefined;
      const spot = startSpot ?? (last ? { page: last.page, y: last.y } : null);
      pendingSpotRef.current = spot && spot.page <= numPages && (spot.page > 1 || spot.y > 0) ? spot : null;
      if (live) setSpotDecided(true);
    })();
    // Sizes still coming after a while: open there anyway (later sizes keep the page in place).
    const timer = setTimeout(() => { restoreAnywayRef.current = true; setSizesVersion((v) => v + 1); }, RESTORE_WAIT_MS);
    return () => { live = false; clearTimeout(timer); };
    // startSpot and vaultRoot are read once, when the file opens.
  }, [doc, numPages]);

  // A new layout: open at the spot; or keep the place across a zoom or new page sizes. A
  // new view size alone: what's in view is looked at again.
  const stripRef = React.useRef<HTMLDivElement>(null);
  const prevLayoutRef = React.useRef<StripLayout | null>(null);
  React.useLayoutEffect(() => {
    const el = scrollRef.current, strip = stripRef.current;
    if (!el || !strip) return;
    // The place is read before the strip takes its new size, here rather than in the
    // render: a smaller strip clamps the scroll, and the place kept would be pages back.
    const scroll = { top: el.scrollTop, left: el.scrollLeft };
    strip.style.width = `${Math.max(view.w, layout.width)}px`;
    strip.style.height = `${layout.height}px`;
    const prev = prevLayoutRef.current;
    prevLayoutRef.current = layout;
    if (!layout.tops.length) return;
    if (restoringRef.current) {
      const pending = pendingSpotRef.current;
      if (!spotDecided || (pending && knownRef.current < pending.page && !restoreAnywayRef.current)) return;
      if (pending) el.scrollTop = Math.max(0, stripY(layout, pending) - (pending.y > 0 ? 0 : GO_MARGIN));
      el.scrollLeft = Math.max(0, (el.scrollWidth - el.clientWidth) / 2);
      savedSpotRef.current = pending ?? { page: 1, y: 0 };
      pendingSpotRef.current = null;
      restoringRef.current = false;
      setRestoring(false);
    } else if (prev && prev !== layout) {
      const next = scrollAfterZoom(prev, layout, scroll, zoomAnchorRef.current ?? { x: el.clientWidth / 2, y: 0 }, el.clientWidth);
      el.scrollTop = next.top;
      el.scrollLeft = next.left;
    }
    zoomAnchorRef.current = null;
    sync();
  }, [layout, spotDecided, view]);

  // Leaving the file (or the app quitting): the spot read last goes to the marks at once.
  React.useEffect(() => {
    const onFlush = () => saveSpotRef.current();
    window.addEventListener("voidless:flush", onFlush);
    return () => {
      window.removeEventListener("voidless:flush", onFlush);
      clearTimeout(saveTimerRef.current);
      saveSpotRef.current();
      void flushPdfMarks();
    };
  }, []);

  // ── Going places ──
  const goToSpot = (spot: PdfSpot, margin = GO_MARGIN) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = Math.max(0, stripY(layoutRef.current, spot) - margin);
  };
  const goToPage = (page: number) => goToSpot({ page: Math.min(numPages, Math.max(1, page)), y: 0 });
  const goDest = async (dest: string | PdfExplicitDest | null) => {
    const spot = await resolveDest(dest, true);
    if (spot) goToSpot(spot);
  };
  const goRef = React.useRef(goDest);
  goRef.current = goDest;
  const onLink = React.useCallback((link: PdfLink) => {
    if (link.url) void openUrl(link.url).catch((e) => console.error("PDF: couldn't open a link:", e));
    else if (link.dest) void goRef.current(link.dest);
  }, []);
  const onOutline = (item: OutlineItem) => {
    if (item.node.dest) void goDest(item.node.dest);
    else {
      const url = safeLinkUrl(item.node.url);
      if (url) void openUrl(url).catch((e) => console.error("PDF: couldn't open a link:", e));
    }
  };

  // ── Find ──
  const pendingRevealRef = React.useRef<FindSpot | null>(null);
  const findRef = React.useRef<ReturnType<typeof usePdfFind> | null>(null);
  /** Scrolls a match into view (a third down the view); false when its page's text isn't
   *  laid out yet. */
  const revealMatch = (spot: FindSpot): boolean => {
    const r = rendererRef.current, el = scrollRef.current, f = findRef.current;
    const divs = r?.textDivs(spot.page), runs = f?.runs(spot.page);
    if (!el || !f || !divs || !runs) return false;
    const hit = findHits(runs, f.folded)[spot.index];
    const boxes = hit ? hitTextBoxes(divs, hit) : [];
    if (!boxes.length) return false;
    const v = boxOf(el), b = boxes[0];
    if (b.top < v.top || b.top + b.height > v.top + v.height) el.scrollTop += toCssPx(b.top - v.top) - el.clientHeight / 3;
    if (b.left < v.left || b.left + b.width > v.left + v.width) el.scrollLeft += toCssPx(b.left - v.left) - el.clientWidth / 2;
    return true;
  };
  const reveal = (spot: FindSpot) => {
    if (revealMatch(spot)) { pendingRevealRef.current = null; return; }
    // Its page isn't drawn yet: there first, the match itself once its text is in.
    pendingRevealRef.current = spot;
    const el = scrollRef.current;
    const lay = layoutRef.current;
    const i = spot.page - 1;
    if (el && lay.tops[i] !== undefined && (lay.tops[i] + lay.heights[i] < el.scrollTop || lay.tops[i] > el.scrollTop + el.clientHeight)) goToPage(spot.page);
  };
  const find = usePdfFind(renderer, numPages, () => currentRef.current, reveal);
  findRef.current = find;
  onTextRef.current = (n) => {
    setTextVersion((v) => v + 1);
    const p = pendingRevealRef.current;
    if (p && p.page === n && revealMatch(p)) pendingRevealRef.current = null;
  };
  const openFind = () => {
    find.setOpen(true);
    requestAnimationFrame(() => { findInputRef.current?.focus(); findInputRef.current?.select(); });
  };
  const closeFind = () => {
    find.setOpen(false);
    pendingRevealRef.current = null;
    rootRef.current?.focus({ preventScroll: true });
  };

  // Matches boxed on the pages in the DOM whose text is laid out.
  const [found, setFound] = React.useState<Map<number, PdfRect[][]>>(new Map());
  React.useEffect(() => {
    if (!renderer || !find.open || !find.folded) {
      setFound((m) => (m.size ? new Map() : m));
      return;
    }
    const next = new Map<number, PdfRect[][]>();
    for (const p of mounted) {
      const divs = renderer.textDivs(p), runs = find.runs(p), layer = renderer.textLayer(p);
      const pageEl = layer?.closest(".pdfv-page");
      if (!find.counts[p] || !divs || !runs || !pageEl) continue;
      const box = boxOf(pageEl);
      next.set(p, findHits(runs, find.folded).map((hit) => toPageRects(hitTextBoxes(divs, hit), box)));
    }
    setFound(next);
  }, [renderer, find.open, find.folded, find.counts, find.runs, mounted, textVersion, renderScale]);

  // ── Links of the pages in the DOM ──
  const [links, setLinks] = React.useState<Map<number, PdfLink[]>>(new Map());
  const linksAskedRef = React.useRef<{ renderer: PdfRenderer | null; pages: Set<number> }>({ renderer: null, pages: new Set() });
  React.useEffect(() => {
    if (!renderer) return;
    const asked = linksAskedRef.current;
    if (asked.renderer !== renderer) linksAskedRef.current = { renderer, pages: new Set() };
    const { pages } = linksAskedRef.current;
    for (const p of mounted) {
      if (pages.has(p)) continue;
      pages.add(p);
      renderer.pageLinks(p).then((list) => {
        if (list.length && linksAskedRef.current.renderer === renderer) setLinks((m) => new Map(m).set(p, list));
      }, () => {});
    }
  }, [renderer, mounted]);

  // ── Selection, highlights ──
  const [pop, setPop] = React.useState<Pop | null>(null);
  const strokeRef = React.useRef(false); // a press started on the pages

  React.useEffect(() => {
    const onSelection = () => {
      const sel = document.getSelection(), r = rendererRef.current;
      const held = new Set<number>();
      if (sel && !sel.isCollapsed && sel.rangeCount && r) {
        const range = sel.getRangeAt(0);
        for (const [p, div] of r.textLayers()) if (range.intersectsNode(div)) held.add(p);
      }
      const had = selPagesRef.current;
      if (held.size !== had.size || [...held].some((p) => !had.has(p))) {
        selPagesRef.current = held;
        syncRef.current();
      }
      if (!held.size) setPop((p) => (p?.kind === "select" ? null : p));
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, []);

  /** After a press on the pages ends: a selection gets the colours, a click on a
   *  highlight its popover. */
  const afterPress = (x: number, y: number, target: Element) => {
    const r = rendererRef.current;
    if (!r || !rel) return;
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      let page = 0, layer: HTMLElement | null = null;
      for (const [p, div] of r.textLayers()) if (p > page && range.intersectsNode(div)) { page = p; layer = div; }
      const pageEl = layer?.closest(".pdfv-page");
      const boxes = layer ? rangeTextBoxes(range, layer) : [];
      if (!pageEl || !boxes.length) return;
      const pb = boxOf(pageEl), b = boxes[boxes.length - 1];
      setPop({ kind: "select", page, x: (b.left + b.width - pb.left) / pb.width, top: (b.top - pb.top) / pb.height, bottom: (b.top + b.height - pb.top) / pb.height });
      return;
    }
    const pageEl = target.closest<HTMLElement>(".pdfv-page");
    if (!pageEl || target.closest(".pdfv-link")) return;
    const page = Number(pageEl.dataset.page), pb = boxOf(pageEl);
    const fx = (x - pb.left) / pb.width, fy = (y - pb.top) / pb.height;
    const list = highlightsRef.current.get(page) ?? [];
    for (let i = list.length - 1; i >= 0; i--) {
      const hit = list[i].rects.find((rect) => rectsHit([rect], fx, fy));
      if (hit) {
        setPop({ kind: "mark", id: list[i].id, page, x: fx, top: hit.y, bottom: hit.y + hit.h });
        return;
      }
    }
  };
  React.useEffect(() => {
    const up = (e: PointerEvent) => {
      if (!strokeRef.current || e.button !== 0) return;
      strokeRef.current = false;
      const target = e.target instanceof Element ? e.target : null;
      // The selection settles after the event.
      if (target) setTimeout(() => afterPressRef.current(e.clientX, e.clientY, target), 0);
    };
    window.addEventListener("pointerup", up);
    return () => window.removeEventListener("pointerup", up);
  }, []);
  const afterPressRef = React.useRef(afterPress);
  afterPressRef.current = afterPress;

  const addHighlight = (color: PdfMarkColor) => {
    const r = rendererRef.current, sel = document.getSelection();
    if (!r || !rel || !sel || sel.isCollapsed || !sel.rangeCount) return;
    const range = snapRangeToWords(sel.getRangeAt(0));
    const created = new Date().toISOString();
    // One highlight per page the selection runs through.
    for (const [page, layer] of r.textLayers()) {
      const part = clipRange(range, layer);
      const pageEl = layer.closest(".pdfv-page");
      if (!part || !pageEl) continue;
      const rects = toPageRects(rangeTextBoxes(part, layer), boxOf(pageEl));
      if (!rects.length) continue;
      const text = selectionText(part, lib.normalizeUnicode).replace(/\s+/g, " ");
      pdfMarksDo({ kind: "addHighlight", doc: rel, h: { id: newMarkId(), page, rects, text, color, created } });
    }
    sel.removeAllRanges();
    setPop(null);
  };
  const removeHighlight = (h: PdfHighlight) => {
    if (!rel) return;
    pdfMarksDo({ kind: "removeHighlight", doc: rel, id: h.id });
    setPop(null);
    showToast(t("Highlight removed"), "info", undefined, { label: t("Undo"), run: () => pdfMarksDo({ kind: "addHighlight", doc: rel, h }) });
  };
  const copyText = (text: string) => { void navigator.clipboard.writeText(text).catch(() => {}); };

  // ── Bookmarks ──
  const bookmarkedPages = React.useMemo(() => new Set((marks?.bookmarks ?? []).map((b) => b.page)), [marks?.bookmarks]);
  const toggleBookmark = () => {
    if (!rel) return;
    const page = currentRef.current;
    const here = (marks?.bookmarks ?? []).filter((b) => b.page === page);
    if (here.length) {
      for (const b of here) pdfMarksDo({ kind: "removeBookmark", doc: rel, id: b.id });
      // A name typed for one would be gone for good: Undo, as the sidebar's × has.
      showToast(t("Bookmark removed"), "info", undefined, { label: t("Undo"), run: () => { for (const b of here) pdfMarksDo({ kind: "addBookmark", doc: rel, b }); } });
      return;
    }
    const spot = spotRef.current;
    // Named after the contents entry the page is under; with none, it's shown as "Page N"
    // in the reader's language (an empty label).
    const label = outlineTitleFor((outline ?? []).map((it) => it.entry), page) ?? "";
    pdfMarksDo({ kind: "addBookmark", doc: rel, b: { id: newMarkId(), page, y: spot.page === page ? round4(spot.y) : 0, label, created: new Date().toISOString() } });
  };
  const removeBookmark = (b: PdfBookmark) => {
    if (!rel) return;
    pdfMarksDo({ kind: "removeBookmark", doc: rel, id: b.id });
    showToast(t("Bookmark removed"), "info", undefined, { label: t("Undo"), run: () => pdfMarksDo({ kind: "addBookmark", doc: rel, b }) });
  };

  // ── Keyboard ──
  // The reader has the keys while the focus is in it, or on <body> after a press in it
  // (WebKit doesn't focus a clicked button) — data-keys tells App (pdfKeys.ts).
  // A layout effect: when PdfViewer's focused stand-in has just left the page, the focus is
  // still on <body> here — focusReturn moves it on only after this.
  React.useLayoutEffect(() => {
    // Opened from the tree (the focus on the list itself), the reader takes the keyboard at
    // once, as a note does; reloaded, it takes it back (PdfViewer's stand-in held it). Not
    // from a field that took it while the file was loading: Quick Open, the sidebar's
    // search, a rename or a new item's name in the tree.
    const a = document.activeElement;
    let ours = !a || a === document.body || !!a.closest(".pdfv") || a.classList.contains("file-list");
    const mark = () => rootRef.current?.toggleAttribute("data-keys", ours);
    mark();
    const claim = (e: Event) => {
      // The reader's own toasts (Undo of a removed mark) leave it the keys: WebKit doesn't
      // focus the clicked button, so nothing would give them back. A drag of the divider
      // beside a docked reader leaves them wherever they were.
      if (e.target instanceof Element && e.target.closest(".toast-host, .pdf-dock-divider")) return;
      ours = e.target instanceof Node && !!rootRef.current?.contains(e.target);
      if (e.type === "pointerdown" && ours && e.target instanceof Element && e.target.closest(".pdfv-strip") && !e.target.closest(".pdfv-pop")) {
        strokeRef.current = true;
        setPop(null);
      }
      // Beside the notes, a press in a note lets go of the focus too: a note's tab, a task's
      // checkbox, its find bar's arrows keep the focus where it was (preventDefault), which
      // left the reader with it — ⌘W closed the PDF, the arrows scrolled it. Blurred before
      // the press's own focus, which still lands as usual.
      if (e.type === "pointerdown" && !ours && dockedRef.current) {
        const a = document.activeElement;
        if (a instanceof HTMLElement && rootRef.current?.contains(a)) a.blur();
      }
      mark();
    };
    document.addEventListener("pointerdown", claim, true);
    document.addEventListener("focusin", claim, true);
    if (ours) rootRef.current?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", claim, true);
      document.removeEventListener("focusin", claim, true);
    };
  }, []);

  /** Esc: a popover, then the find bar, then a selection. Whether it took the key. */
  const escape = (): boolean => {
    if (pop) {
      if (pop.kind === "select") document.getSelection()?.removeAllRanges();
      setPop(null);
      return true;
    }
    if (find.open) { closeFind(); return true; }
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed && selPagesRef.current.size) { sel.removeAllRanges(); return true; }
    return false;
  };

  /** ⌘A: the text of the page being read, not the whole app. */
  const selectPage = () => {
    const layer = rendererRef.current?.textLayer(currentRef.current);
    const sel = document.getSelection();
    if (!layer || !sel) return;
    const range = document.createRange();
    range.selectNodeContents(layer);
    sel.removeAllRanges();
    sel.addRange(range);
  };

  /** The page at the view's top (and how far into it the view starts). */
  const topSpot = () => spotAt(layoutRef.current, (scrollRef.current?.scrollTop ?? 0) + 1);

  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !pdfHasKeys() || !pdfOwnsKey(e)) return;
    const el = scrollRef.current;
    if (!el) return;
    const target = e.target instanceof HTMLElement ? e.target : null;
    const typing = !!target?.closest("input, textarea, [contenteditable='true']");
    const zoom = isZoomKey(e);
    if (zoom) { e.preventDefault(); zoomTo(zoom === "reset" ? "width" : zoom); return; }
    if (isModLetter(e, "f")) { e.preventDefault(); openFind(); return; }
    if (isModLetter(e, "g")) {
      e.preventDefault();
      if (!find.open) openFind();
      find.step(e.shiftKey ? -1 : 1);
      return;
    }
    if (e.key === "Escape") { if (escape()) e.preventDefault(); return; }
    if (typing) return;
    if (isModLetter(e, "d")) { e.preventDefault(); toggleBookmark(); return; }
    if (isModLetter(e, "a")) { e.preventDefault(); selectPage(); return; }
    // ⌘↑/⌘↓, ⌥↑/⌥↓, Ctrl+Home/End: the plain keys they stand for.
    const chord = scrollChord(e);
    // ⌘C: the webview copies the selection — the text layer's copy handler cleans it.
    if (!chord && (e.metaKey || e.ctrlKey || e.altKey)) return;
    // A focused button takes its own Space and Enter.
    if ((e.key === " " || e.key === "Enter") && target?.closest("button, a, [role='tab']")) return;
    const screen = Math.max(LINE, el.clientHeight - LINE);
    const across = () => arrowsGoAcross(zoomMode, el.scrollWidth, el.clientWidth);
    switch (chord ?? e.key) {
      case "ArrowDown": el.scrollTop += LINE; break;
      case "ArrowUp": el.scrollTop -= LINE; break;
      case "PageDown": el.scrollTop += screen; break;
      case "PageUp": el.scrollTop -= screen; break;
      case " ": el.scrollTop += e.shiftKey ? -screen : screen; break;
      case "ArrowRight":
        if (across()) el.scrollLeft += LINE;
        else goToPage(topSpot().page + 1);
        break;
      case "ArrowLeft": {
        if (across()) { el.scrollLeft -= LINE; break; }
        // Into a page, ← goes to its top first, as a book's previous page would.
        const s = topSpot();
        goToPage(s.y > 0.02 ? s.page : s.page - 1);
        break;
      }
      case "Home": el.scrollTop = 0; break;
      case "End": el.scrollTop = el.scrollHeight; break;
      default: return;
    }
    e.preventDefault();
  };
  const keyRef = React.useRef(onKey);
  keyRef.current = onKey;
  React.useEffect(() => {
    const listener = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // ── Render ──
  const cssScale = scale * PDF_TO_CSS;
  const findStatus = !find.folded ? "" : find.done && find.total === 0 ? t("No matches") : `${find.current ? `${find.ordinal ?? "?"} / ` : ""}${find.total}${find.done ? "" : "+"}`;
  const activeMark = pop?.kind === "mark" ? (marks?.highlights.find((h) => h.id === pop.id) ?? null) : null;

  return (
    <div ref={rootRef} className={`pdfv${dark ? " pdfv--dark" : ""}`} tabIndex={-1}>
      <PdfToolbar
        sidebarOpen={sidebar.open}
        onToggleSidebar={() => setSidebar({ ...sidebar, open: !sidebar.open })}
        page={current}
        numPages={numPages}
        labels={labels}
        onGoToPage={goToPage}
        scale={scale}
        zoomMode={zoomMode}
        onZoom={(to) => zoomTo(to)}
        canMark={!!rel}
        bookmarked={bookmarkedPages.has(current)}
        onToggleBookmark={toggleBookmark}
        dark={dark}
        onToggleDark={() => { setDark(!dark); savePdfSetting("dark", !dark); }}
        findOpen={find.open}
        onFind={() => (find.open ? closeFind() : openFind())}
        onDone={() => rootRef.current?.focus({ preventScroll: true })}
        docked={docked}
        onToggleDock={onToggleDock}
        onClose={onClose}
        fileName={pdfFileName(path)}
      />
      {find.open && (
        <PdfFindBar
          query={find.query}
          onQuery={find.setQuery}
          status={findStatus}
          notFound={!!find.folded && find.done && find.total === 0}
          onStep={find.step}
          onClose={closeFind}
          inputRef={findInputRef}
        />
      )}
      <div className="pdfv-body">
        {sidebar.open && renderer && (
          <PdfSidebar
            tab={sidebar.tab}
            onTab={(tab) => setSidebar({ ...sidebar, tab })}
            renderer={renderer}
            thumbsVersion={thumbsVersion}
            sizes={sizesRef.current}
            numPages={numPages}
            current={current}
            labels={labels}
            outline={outline}
            onOutline={onOutline}
            marks={marks}
            onGo={(page, y) => goToSpot({ page, y: y ?? 0 }, y ? (scrollRef.current?.clientHeight ?? 0) / 5 : GO_MARGIN)}
            onRenameBookmark={(b, label) => rel && pdfMarksDo({ kind: "renameBookmark", doc: rel, id: b.id, label })}
            onRemoveBookmark={removeBookmark}
            onRemoveHighlight={removeHighlight}
          />
        )}
        <div className="pdfv-scroll" ref={scrollRef} onScroll={onScroll}>
          {/* Sized by the layout effect, once it has read the scroll. */}
          <div ref={stripRef} className={`pdfv-strip${restoring ? " pdfv-strip--hidden" : ""}`}>
            {renderer && mounted.map((p) => {
              const i = p - 1;
              if (layout.tops[i] === undefined) return null;
              const label = pageLabel(labels, p);
              return (
                <PdfPage
                  key={p}
                  renderer={renderer}
                  page={p}
                  top={layout.tops[i]}
                  left={pageLeft(layout, layout.widths[i], view.w)}
                  width={layout.widths[i]}
                  height={layout.heights[i]}
                  cssScale={cssScale}
                  highlights={highlightsByPage.get(p)}
                  activeHighlight={pop?.kind === "mark" && pop.page === p ? pop.id : null}
                  found={found.get(p)}
                  foundCurrent={find.current?.page === p ? find.current.index : -1}
                  links={links.get(p)}
                  onLink={onLink}
                  ariaLabel={t("Page {n}", { n: label })}
                >
                  {pop && pop.page === p && (
                    <MarkPopover
                      key={`${pop.kind}:${pop.x}:${pop.bottom}`}
                      pop={pop}
                      color={activeMark?.color ?? null}
                      onColor={(c) => {
                        if (pop.kind === "select") addHighlight(c);
                        else if (rel) pdfMarksDo({ kind: "setHighlightColor", doc: rel, id: pop.id, color: c });
                      }}
                      onCopy={() => {
                        const sel = document.getSelection();
                        if (pop.kind === "select" && sel?.rangeCount) copyText(selectionText(sel.getRangeAt(0), lib.normalizeUnicode));
                        else if (activeMark) copyText(activeMark.text);
                        setPop(null);
                      }}
                      onDelete={activeMark ? () => removeHighlight(activeMark) : undefined}
                    />
                  )}
                </PdfPage>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

const COLOR_NAMES: Record<PdfMarkColor, string> = { yellow: tk("Yellow"), green: tk("Green"), blue: tk("Blue"), pink: tk("Pink") };

/** The colours (and Copy, and Delete for a highlight) by a selection or a highlight. Kept
 *  inside the view: moved in from a side, or above the line when there's no room below. */
function MarkPopover({ pop, color, onColor, onCopy, onDelete }: {
  pop: Pop;
  color: PdfMarkColor | null;
  onColor: (c: PdfMarkColor) => void;
  onCopy: () => void;
  onDelete?: () => void;
}) {
  const place = React.useCallback((el: HTMLDivElement | null) => {
    const view = el?.closest(".pdfv-scroll");
    if (!el || !view) return;
    const v = view.getBoundingClientRect();
    let r = el.getBoundingClientRect();
    if (r.bottom > v.bottom - 6) {
      el.classList.add("pdfv-pop--above");
      el.style.top = `${(pop.top * 100).toFixed(4)}%`;
      r = el.getBoundingClientRect();
    }
    if (r.right > v.right - 6) el.style.marginLeft = `${toCssPx(v.right - 6 - r.right)}px`;
    else if (r.left < v.left + 6) el.style.marginLeft = `${toCssPx(v.left + 6 - r.left)}px`;
  }, [pop]);
  return (
    <div
      ref={place}
      className={`pdfv-pop ${pop.kind === "select" ? "pdfv-sel-popover" : "pdfv-hl-popover"}`}
      style={{ left: `${(pop.x * 100).toFixed(4)}%`, top: `${(pop.bottom * 100).toFixed(4)}%` }}
      // A press here keeps the selection it's for.
      onMouseDown={(e) => e.preventDefault()}
    >
      {PDF_MARK_COLORS.map((c) => (
        <button
          key={c}
          className={`pdfv-dot pdfv-dot--${c}${color === c ? " pdfv-dot--on" : ""}`}
          title={t(COLOR_NAMES[c])}
          aria-label={t(COLOR_NAMES[c])}
          onClick={() => onColor(c)}
        />
      ))}
      <span className="pdfv-pop-sep" />
      <button className="pdfv-pop-btn" title={t("Copy")} onClick={onCopy}><PdfIconCopy /></button>
      {onDelete && <button className="pdfv-pop-btn pdfv-pop-btn--delete" title={t("Delete")} onClick={onDelete}><PdfIconTrash /></button>}
    </div>
  );
}
