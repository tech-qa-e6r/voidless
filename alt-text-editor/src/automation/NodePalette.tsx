// The blocks on the right of a .node canvas: drag one onto the canvas, or click it to
// drop one in the middle. Draws the block following the pointer and the tooltips;
// where a dropped block lands is the canvas's business (onDrop).

import React from "react";
import { t } from "../i18n";
import { matchScore } from "../fuzzyMatch";
import { toCssPx } from "../uiZoom";
import { KIND_ORDER, NODE_KINDS, type NodeKind } from "./nodeGraph";
import { KindIcon } from "./KindIcon";
import { categoryHint, categoryTitle, kindHint, kindTitle } from "./nodeLabels";

/** A block being dragged out of the palette (`moved` once it left its spot). */
type PaletteDrag = { kind: NodeKind; sx: number; sy: number; x: number; y: number; moved: boolean };

interface NodePaletteProps {
  /** The view the block and the tooltips are drawn in (they sit absolute in it). */
  viewRef: React.RefObject<HTMLDivElement | null>;
  /** A block let go: `at` is where (client px), null for a click. */
  onDrop: (kind: NodeKind, at: { clientX: number; clientY: number } | null) => void;
}

export function NodePalette({ viewRef, onDrop }: NodePaletteProps) {
  const [drag, setDrag] = React.useState<PaletteDrag | null>(null);
  const [tip, setTip] = React.useState<{ text: string; x: number; y: number; up: boolean } | null>(null);

  /** Client coordinates → CSS px inside the view. */
  const inView = (clientX: number, clientY: number) => {
    const r = viewRef.current!.getBoundingClientRect();
    return { x: toCssPx(clientX - r.left), y: toCssPx(clientY - r.top) };
  };

  const showTip = (e: React.MouseEvent, text: string) => {
    if (drag) return;
    // The palette is at the window's right edge: the tip opens to its left — and, for
    // the blocks in the lower half, upwards from the block's bottom, or the long hints
    // ran out of the window.
    const item = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const at = inView(item.left, item.top);
    const bottom = inView(item.left, item.bottom).y;
    const up = !!viewRef.current && bottom > toCssPx(viewRef.current.getBoundingClientRect().height) / 2;
    setTip({ text, x: at.x - 8, y: up ? bottom : at.y, up });
  };

  // Escape mid-drag drops the block back — the canvas doesn't take it, and Focus mode
  // leaves it be (data-esc on the ghost).
  const dragging = drag !== null;
  React.useEffect(() => {
    if (!dragging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setDrag(null);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dragging]);

  const onDown = (e: React.PointerEvent, kind: NodeKind) => {
    // ⌃-click on a Mac is a right click: WebKit's own menu would swallow the release
    // and leave the block stuck to the pointer.
    if (e.button !== 0 || e.ctrlKey) return;
    e.preventDefault();
    setTip(null);
    try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* pointer gone */ }
    const at = inView(e.clientX, e.clientY);
    setDrag({ kind, sx: e.clientX, sy: e.clientY, x: at.x, y: at.y, moved: false });
  };

  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    // The release went somewhere else (a system menu, another window): let go.
    if (!(e.buttons & 1)) { setDrag(null); return; }
    const at = inView(e.clientX, e.clientY);
    const moved = drag.moved || Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 4;
    setDrag({ ...drag, x: at.x, y: at.y, moved });
  };

  const onUp = (e: React.PointerEvent) => {
    const done = drag;
    setDrag(null);
    if (done) onDrop(done.kind, done.moved ? { clientX: e.clientX, clientY: e.clientY } : null);
  };

  return (
    <>
      <aside
        className="nv-palette"
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={() => setDrag(null)}
        onScroll={() => setTip(null)}
        onContextMenu={(e) => e.preventDefault()}
      >
        {(["source", "filter", "action"] as const).map((cat) => (
          <div key={cat} className={`nv-pal-group nv-cat--${cat}`}>
            <div className="nv-pal-title" onMouseEnter={(e) => showTip(e, categoryHint(cat))} onMouseLeave={() => setTip(null)}>
              {categoryTitle(cat)}
            </div>
            {KIND_ORDER.filter((k) => NODE_KINDS[k].category === cat).map((k) => (
              <div
                key={k}
                className="nv-pal-item"
                onPointerDown={(e) => onDown(e, k)}
                onMouseEnter={(e) => showTip(e, kindHint(k))}
                onMouseLeave={() => setTip(null)}
              >
                <KindIcon kind={k} />
                <span className="nv-pal-name">{kindTitle(k)}</span>
              </div>
            ))}
          </div>
        ))}
      </aside>
      {drag?.moved && (
        <div className="nv-pal-item nv-pal-ghost" data-esc="" style={{ left: drag.x, top: drag.y }}>
          <KindIcon kind={drag.kind} />
          <span className="nv-pal-name">{kindTitle(drag.kind)}</span>
        </div>
      )}
      {tip && <div className="nv-tip" style={{ left: tip.x, top: tip.y, transform: tip.up ? "translate(-100%, -100%)" : "translateX(-100%)" }}>{tip.text}</div>}
    </>
  );
}

// ── A block picked by name where it's wanted ──

interface BlockSearchProps {
  /** Where it opens: CSS px inside the canvas. */
  x: number;
  y: number;
  /** What it offers (a link let go: the blocks that take one). */
  kinds: NodeKind[];
  /** A link let go: the blocks it can't go into (`refused`, and why) — shown off, skipped
   *  by the keys — and those whose card would warn once linked (`warn`), dimmed. */
  marks?: ReadonlyMap<NodeKind, { refused?: string; warn?: string }>;
  onPick: (kind: NodeKind) => void;
  onClose: () => void;
}

/** A warning's first part, for a row of the list or a card ("… — use On schedule" → "…"); the whole is its tooltip. */
export const gist = (text: string) => text.split(" — ")[0].replace(/[,;:]\s*$/, "");

/** The row ↑ / ↓ go to from row `from` of `count`, `step` at a time round the list, past
 *  the rows that are `off`; `from` itself when no other can be picked. */
export function searchStep(count: number, off: (i: number) => boolean, from: number, step: number): number {
  for (let i = 1; i <= count; i++) {
    const j = (((from + step * i) % count) + count) % count;
    if (!off(j)) return j;
  }
  return from;
}

/** The blocks to add right here — where a link was let go, at "/" or a double click on
 *  the canvas: type to narrow them, ↑ ↓ and Enter, Esc or a click elsewhere closes. As in
 *  Blender, Unreal, n8n; a link let go used to just vanish. */
export function BlockSearch({ x, y, kinds, marks, onPick, onClose }: BlockSearchProps) {
  const [query, setQuery] = React.useState("");
  const [hi, setHi] = React.useState(0);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const onCloseRef = React.useRef(onClose);
  onCloseRef.current = onClose;
  const q = query.trim();
  const found = q
    ? kinds.map((k) => ({ k, s: matchScore(kindTitle(k), q) })).filter((m) => m.s >= 0).sort((a, b) => b.s - a.s).map((m) => m.k)
    : kinds;
  const off = (k: NodeKind) => marks?.get(k)?.refused !== undefined;
  /** The highlighted row: the one the keys or the pointer chose, or the first that can be picked. */
  const at = found[hi] && !off(found[hi]) ? hi : found.findIndex((k) => !off(k));
  const next = (from: number, step: number) => searchStep(found.length, (i) => off(found[i]), from, step);
  // A click anywhere else closes it, like any menu.
  React.useEffect(() => {
    const close = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) onCloseRef.current(); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, []);
  // Kept on the canvas: near its right or bottom edge it opens to the left or upwards.
  React.useLayoutEffect(() => {
    const el = rootRef.current;
    const canvas = el?.parentElement;
    if (!el || !canvas) return;
    const w = el.offsetWidth, h = el.offsetHeight;
    el.style.left = `${x + w > canvas.clientWidth - 8 ? Math.max(8, x - w) : x}px`;
    el.style.top = `${y + h > canvas.clientHeight - 8 ? Math.max(8, y - h) : y}px`;
    // Focused once in place, without scrolling: autoFocus came first, at the edge, and
    // the clipped canvas scrolled — every card jumped aside.
    inputRef.current?.focus({ preventScroll: true });
  }, [x, y]);
  React.useEffect(() => {
    const item = rootRef.current?.querySelector<HTMLElement>(".nv-search-item.on");
    const list = item?.parentElement;
    if (!item || !list) return;
    // The list is positioned (CSS): offsets are from its top. A section's first block
    // brings its heading along.
    const head = item.previousElementSibling?.classList.contains("nv-search-cat") ? (item.previousElementSibling as HTMLElement) : item;
    if (head.offsetTop < list.scrollTop) list.scrollTop = head.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [at]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (at >= 0) setHi(next(at, e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (at >= 0) onPick(found[at]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };
  return (
    <div className="nv-search" ref={rootRef} style={{ left: x, top: y }} data-esc="" onPointerDown={(e) => e.stopPropagation()}
      // A right-click (or the Menu key) in the box is the system's Cut / Copy / Paste — the
      // canvas's menu closed the search, and the link let go with it.
      onContextMenu={(e) => e.stopPropagation()}>
      <input
        ref={inputRef}
        className="nv-input"
        value={query}
        placeholder={t("Find a block")}
        spellCheck={false}
        onChange={(e) => { setQuery(e.target.value); setHi(0); }}
        onKeyDown={onKey}
      />
      <div className="nv-search-list">
        {found.map((k, i) => {
          const cat = NODE_KINDS[k].category;
          // Unfiltered, the sections are named as on the palette.
          const head = !q && (i === 0 || NODE_KINDS[found[i - 1]].category !== cat);
          const mark = marks?.get(k);
          const why = mark?.refused || mark?.warn;
          return (
            <React.Fragment key={k}>
              {head && <div className="nv-search-cat">{categoryTitle(cat)}</div>}
              <div
                className={`nv-suggest-item nv-search-item${i === at ? " on" : ""}${off(k) ? " nv-search-item--off" : mark?.warn ? " nv-search-item--warn" : ""}`}
                title={why || kindHint(k)}
                aria-disabled={off(k) || undefined}
                onMouseEnter={() => { if (!off(k)) setHi(i); }}
                onMouseDown={(e) => { e.preventDefault(); if (!off(k)) onPick(k); }}
              >
                <KindIcon kind={k} />
                <span className="nv-search-name">
                  {kindTitle(k)}
                  {why && <span className="nv-search-why">{gist(why)}</span>}
                </span>
              </div>
            </React.Fragment>
          );
        })}
        {!found.length && <div className="nv-search-none">{t("No such block")}</div>}
      </div>
    </div>
  );
}
