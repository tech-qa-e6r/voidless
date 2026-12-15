// The PDF reader's sidebar: Pages (thumbnails, only those in view are made), Contents (the
// PDF's own outline, when it has one) and Marks (bookmarks, then highlights by page).

import React from "react";
import { t } from "../i18n";
import { IconChevronRight } from "../icons";
import { toCssPx } from "../uiZoom";
import type { PageSize } from "./pdfGeometry";
import type { PdfBookmark, PdfDocMarks, PdfHighlight } from "./pdfMarks";
import { outlineIndexFor, pageLabel, type OutlineEntry } from "./pdfNav";
import type { PdfOutlineNode } from "./pdfjs-types";
import { THUMB_WIDTH, type PdfRenderer } from "./pdfRenderer";
import type { PdfSidebarTab } from "./pdfSettings";
import { PdfIconClose } from "./pdfIcons";
import { keyHint } from "./PdfToolbar";

export interface OutlineItem { node: PdfOutlineNode; entry: OutlineEntry }

interface PdfSidebarProps {
  tab: PdfSidebarTab;
  onTab: (tab: PdfSidebarTab) => void;
  renderer: PdfRenderer;
  /** Bumps as thumbnails come in. */
  thumbsVersion: number;
  sizes: PageSize[];
  numPages: number;
  current: number;
  labels: string[] | null;
  outline: OutlineItem[] | null;
  onOutline: (item: OutlineItem) => void;
  marks: PdfDocMarks | undefined;
  onGo: (page: number, y?: number) => void;
  onRenameBookmark: (b: PdfBookmark, label: string) => void;
  onRemoveBookmark: (b: PdfBookmark) => void;
  onRemoveHighlight: (h: PdfHighlight) => void;
}

export function PdfSidebar(props: PdfSidebarProps) {
  const hasOutline = !!props.outline?.length;
  const tab = props.tab === "contents" && !hasOutline ? "pages" : props.tab;
  const tabs: { id: PdfSidebarTab; label: string }[] = [
    { id: "pages", label: t("Pages") },
    ...(hasOutline ? [{ id: "contents" as const, label: t("Contents") }] : []),
    { id: "marks", label: t("Marks") },
  ];
  return (
    <div className="pdfv-side">
      <div className="pdfv-side-tabs" role="tablist">
        {tabs.map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={tab === x.id}
            className={`pdfv-side-tab${tab === x.id ? " pdfv-side-tab--on" : ""}`}
            onClick={() => props.onTab(x.id)}
          >
            {x.label}
          </button>
        ))}
      </div>
      {tab === "pages" && <Thumbnails {...props} />}
      {tab === "contents" && props.outline && <Contents items={props.outline} current={props.current} labels={props.labels} onOutline={props.onOutline} />}
      {tab === "marks" && <Marks {...props} />}
    </div>
  );
}

// ── Pages ──

const THUMB_LABEL = 18;
const THUMB_GAP = 12;
const THUMB_PAD = 10;

function Thumbnails({ renderer, sizes, numPages, current, labels, marks, onGo, thumbsVersion }: PdfSidebarProps) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [range, setRange] = React.useState<[number, number]>([1, 0]);
  const { tops, heights, total } = React.useMemo(() => {
    const tops: number[] = [], heights: number[] = [];
    let y = THUMB_PAD;
    for (let i = 0; i < numPages; i++) {
      const s = sizes[i] ?? sizes[0];
      const h = s && s.w > 0 ? Math.round((THUMB_WIDTH * s.h) / s.w) : THUMB_WIDTH;
      tops.push(y);
      heights.push(h);
      y += h + THUMB_LABEL + THUMB_GAP;
    }
    return { tops, heights, total: y - THUMB_GAP + THUMB_PAD };
  }, [sizes, numPages]);

  const marked = React.useMemo(() => {
    const out = new Set<number>();
    for (const b of marks?.bookmarks ?? []) out.add(b.page);
    for (const h of marks?.highlights ?? []) out.add(h.page);
    return out;
  }, [marks]);

  const measure = React.useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    // Half a view more each way is laid out already when it scrolls in.
    const top = el.scrollTop - el.clientHeight / 2, bottom = el.scrollTop + el.clientHeight * 1.5;
    let i = 0;
    while (i < numPages - 1 && tops[i] + heights[i] + THUMB_LABEL < top) i++;
    let j = i;
    while (j < numPages - 1 && tops[j + 1] < bottom) j++;
    const first = i + 1, last = Math.min(numPages, j + 1);
    setRange((r) => (r[0] === first && r[1] === last ? r : [first, last]));
    // The ones actually in view first.
    const want: number[] = [];
    for (let p = first; p <= last; p++) if (tops[p - 1] + heights[p - 1] > el.scrollTop && tops[p - 1] < el.scrollTop + el.clientHeight) want.push(p);
    for (let p = first; p <= last; p++) if (!want.includes(p)) want.push(p);
    renderer.wantThumbs(want);
  }, [numPages, tops, heights, renderer]);

  const raf = React.useRef(0);
  const measureSoon = React.useCallback(() => {
    cancelAnimationFrame(raf.current);
    raf.current = requestAnimationFrame(measure);
  }, [measure]);
  React.useLayoutEffect(() => { measure(); }, [measure]);
  // A taller sidebar (the window made bigger) shows thumbnails no scroll asked for.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(measureSoon);
    ro.observe(el);
    return () => { ro.disconnect(); cancelAnimationFrame(raf.current); };
  }, [measureSoon]);
  React.useEffect(() => () => renderer.wantThumbs([]), [renderer]);

  // The current page stays in sight, scrolled to by the least amount.
  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el || current < 1 || current > numPages) return;
    const top = tops[current - 1] - THUMB_PAD, bottom = tops[current - 1] + heights[current - 1] + THUMB_LABEL + THUMB_PAD;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [current, tops, heights, numPages]);

  const items: React.ReactNode[] = [];
  for (let p = range[0]; p <= range[1]; p++) {
    const url = renderer.thumb(p);
    const label = pageLabel(labels, p);
    items.push(
      <button
        key={p}
        className={`pdfv-thumb${p === current ? " pdfv-thumb--current" : ""}`}
        style={{ top: tops[p - 1], height: heights[p - 1] + THUMB_LABEL }}
        title={t("Page {n}", { n: label })}
        onClick={() => onGo(p)}
      >
        <span className="pdfv-thumb-box" style={{ width: THUMB_WIDTH, height: heights[p - 1] }}>
          {/* The paper alone takes the dark pages' filter, not the mark on it. */}
          <span className="pdfv-thumb-img">{url && <img src={url} alt="" draggable={false} />}</span>
          {marked.has(p) && <span className="pdfv-thumb-mark" />}
        </span>
        <span className="pdfv-thumb-label">{label}</span>
      </button>,
    );
  }
  // thumbsVersion: a thumbnail that came in shows (renderer.thumb reads it).
  void thumbsVersion;

  return (
    <div
      className="pdfv-side-scroll"
      ref={scrollRef}
      onScroll={measureSoon}
    >
      <div className="pdfv-thumbs" style={{ height: total }}>{items}</div>
    </div>
  );
}

// ── Contents ──

function Contents({ items, current, labels, onOutline }: { items: OutlineItem[]; current: number; labels: string[] | null; onOutline: (item: OutlineItem) => void }) {
  // Closed at first: the entries the PDF itself keeps closed (a negative /Count).
  const [closed, setClosed] = React.useState(() => {
    const out = new Set<number>();
    items.forEach((it, i) => { if ((it.node.count ?? 0) < 0) out.add(i); });
    return out;
  });
  const here = React.useMemo(() => outlineIndexFor(items.map((it) => it.entry), current), [items, current]);
  const toggle = (i: number) => setClosed((s) => {
    const next = new Set(s);
    if (!next.delete(i)) next.add(i);
    return next;
  });

  const rows: React.ReactNode[] = [];
  let hideBelow = Infinity; // entries deeper than this are inside a closed one
  items.forEach((it, i) => {
    const { depth, title, page } = it.entry;
    if (depth > hideBelow) return;
    hideBelow = Infinity;
    const parent = i + 1 < items.length && items[i + 1].entry.depth > depth;
    const isClosed = parent && closed.has(i);
    if (isClosed) hideBelow = depth;
    rows.push(
      <div key={i} className={`pdfv-toc-row${i === here ? " pdfv-toc-row--here" : ""}`} style={{ paddingLeft: 4 + depth * 12 }}>
        {parent
          ? <button className={`pdfv-twisty${isClosed ? "" : " pdfv-twisty--open"}`} tabIndex={-1} aria-label={isClosed ? t("Expand") : t("Collapse")} onClick={() => toggle(i)}><IconChevronRight /></button>
          : <span className="pdfv-twisty" />}
        <button
          className="pdfv-toc-title"
          title={title}
          onClick={() => onOutline(it)}
          onKeyDown={(e) => {
            if (!parent) return;
            if ((e.key === "ArrowRight" && isClosed) || (e.key === "ArrowLeft" && !isClosed)) { e.preventDefault(); e.stopPropagation(); toggle(i); }
          }}
        >
          {title || "—"}
        </button>
        {page !== null && <span className="pdfv-toc-page">{pageLabel(labels, page)}</span>}
      </div>,
    );
  });
  return <div className="pdfv-side-scroll pdfv-toc">{rows}</div>;
}

// ── Marks ──

function Marks({ marks, labels, onGo, onRenameBookmark, onRemoveBookmark, onRemoveHighlight }: PdfSidebarProps) {
  const [editing, setEditing] = React.useState<string | null>(null);
  /** A bookmark renamed with the keyboard: its row takes the focus back, so Enter, F2 and
   *  Delete go on working there — focusReturn gave it to the tab above. */
  const refocusRef = React.useRef<string | null>(null);
  const bookmarks = marks?.bookmarks ?? [];
  const highlights = marks?.highlights ?? [];
  const byPage = React.useMemo(() => {
    const out: [number, PdfHighlight[]][] = [];
    for (const h of highlights) {
      const last = out[out.length - 1];
      if (last && last[0] === h.page) last[1].push(h);
      else out.push([h.page, [h]]);
    }
    return out;
  }, [highlights]);

  if (!bookmarks.length && !highlights.length) {
    return (
      <div className="pdfv-side-scroll">
        <div className="pdfv-side-empty">{t("Select text to highlight it; {key} bookmarks the page.", { key: keyHint("D") })}</div>
      </div>
    );
  }

  /** Delete / Backspace on a row removes it, as in a list of files. */
  const removeKey = (e: React.KeyboardEvent, remove: () => void) => {
    if (e.key !== "Delete" && e.key !== "Backspace") return false;
    e.preventDefault();
    // The row after it in the list, past the headings between them (the last bookmark is
    // followed by "Highlights", a page's last highlight by the next page), or the one before
    // at the end. No row left: the reader, or the focus would be left on nothing.
    const row = e.currentTarget as HTMLElement;
    const rows = [...(row.closest(".pdfv-marks-list")?.querySelectorAll<HTMLElement>(".pdfv-mark-main") ?? [])];
    const at = rows.indexOf(row);
    const next = rows[at + 1] ?? rows[at - 1] ?? row.closest<HTMLElement>(".pdfv");
    remove();
    next?.focus({ preventScroll: true });
    // Past a heading, that row can be below the list's edge — more Deletes would remove rows
    // nobody sees. The list alone scrolls to it, by the least amount, once the removed row
    // has left (focus() would scroll the reader around it too, and WebKit centres a row
    // that's fully out of sight). Boxes are client px under the UI zoom, scrollTop CSS px.
    const list = next?.closest<HTMLElement>(".pdfv-marks-list");
    if (next && list) requestAnimationFrame(() => {
      if (!next.isConnected) return;
      const r = next.getBoundingClientRect(), v = list.getBoundingClientRect();
      if (r.top < v.top) list.scrollTop -= toCssPx(v.top - r.top);
      else if (r.bottom > v.bottom) list.scrollTop += toCssPx(r.bottom - v.bottom);
    });
    return true;
  };

  return (
    <div className="pdfv-side-scroll pdfv-marks-list">
      {!!bookmarks.length && <div className="pdfv-side-head">{t("Bookmarks")}</div>}
      {bookmarks.map((b) => {
        const name = b.label || t("Page {n}", { n: pageLabel(labels, b.page) });
        return (
          <div key={b.id} className="pdfv-mark-row">
            {editing === b.id ? (
              <BookmarkField
                initial={name}
                onDone={(label, byKey) => {
                  if (byKey) refocusRef.current = b.id;
                  setEditing(null);
                  if (label !== null && label !== name) onRenameBookmark(b, label);
                }}
              />
            ) : (
              <button
                ref={(el) => {
                  // In the commit, before focusReturn's observer sees the field gone.
                  if (el && refocusRef.current === b.id) { refocusRef.current = null; el.focus({ preventScroll: true }); }
                }}
                className="pdfv-mark-main"
                title={t("Double-click or Enter to rename")}
                onClick={() => onGo(b.page, b.y)}
                onDoubleClick={() => setEditing(b.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === "F2") { e.preventDefault(); setEditing(b.id); return; }
                  removeKey(e, () => onRemoveBookmark(b));
                }}
              >
                <span className="pdfv-mark-text">{name}</span>
                {/* A name of its own says nothing of the page; "Page N" does. */}
                {b.label && <span className="pdfv-mark-page">{pageLabel(labels, b.page)}</span>}
              </button>
            )}
            <button className="pdfv-mark-remove" tabIndex={-1} title={t("Remove the bookmark")} onClick={() => onRemoveBookmark(b)}><PdfIconClose /></button>
          </div>
        );
      })}
      {!!byPage.length && <div className="pdfv-side-head">{t("Highlights")}</div>}
      {byPage.map(([page, list]) => (
        <React.Fragment key={page}>
          <div className="pdfv-side-sub">{t("Page {n}", { n: pageLabel(labels, page) })}</div>
          {list.map((h) => (
            <div key={h.id} className="pdfv-mark-row">
              <button
                className="pdfv-mark-main"
                onClick={() => onGo(h.page, Math.min(...h.rects.map((r) => r.y)))}
                onKeyDown={(e) => { removeKey(e, () => onRemoveHighlight(h)); }}
              >
                <span className={`pdfv-swatch pdfv-swatch--${h.color}`} />
                <span className="pdfv-mark-text pdfv-mark-text--quote">{h.text || "…"}</span>
              </button>
              <button className="pdfv-mark-remove" tabIndex={-1} title={t("Remove the highlight")} onClick={() => onRemoveHighlight(h)}><PdfIconClose /></button>
            </div>
          ))}
        </React.Fragment>
      ))}
    </div>
  );
}

function BookmarkField({ initial, onDone }: { initial: string; onDone: (label: string | null, byKey: boolean) => void }) {
  const [value, setValue] = React.useState(initial);
  const done = React.useRef(false);
  /** byKey: Enter or Esc — a click elsewhere (the blur) took the focus where it wanted. */
  const finish = (label: string | null, byKey = false) => {
    if (done.current) return;
    done.current = true;
    onDone(label, byKey);
  };
  return (
    <input
      className="pdfv-field pdfv-mark-field"
      autoFocus
      value={value}
      aria-label={t("Bookmark name")}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => finish(value.trim() || null)}
      onKeyDown={(e) => {
        if (e.key === "Enter") { e.preventDefault(); finish(value.trim() || null, true); }
        else if (e.key === "Escape") { e.preventDefault(); finish(null, true); }
      }}
    />
  );
}
