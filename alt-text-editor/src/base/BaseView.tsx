import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BaseConfig, BaseRecord } from "./types";
import {
  FolderFilterMode,
  deriveFolders,
  recordPassesFolderFilter,
} from "./folderFilter";
import { TemplateField, parseFieldOptions, valueChoiceColor } from "../templateFields";
import { boardColumns, boardField, fieldOptions, groupValue, recordMatches, reorderCards, sameGroup, sortCards, sortRecords, withoutForeignFields } from "./boardState";
import { getChipStyle } from "../tableOps";
import { centredScroll } from "./cardSplit";
import "./base.css";
import { t, tp } from "../i18n";
import { ItemIcon, Lucide } from "../icons";
import { toCssPx } from "../uiZoom";

interface Props {
  config: BaseConfig;
  /** What the toolbar calls the folder the board covers (the vault's name for its root). */
  folderLabel?: string;
  records: BaseRecord[];
  /** Every folder under the board's folder, notes or not (the scan's): the folder filter
   *  lists them beside the notes' own. */
  folders?: string[];
  /** Show a card beside the board. `toggle`: the open card again closes it; `focus`:
   *  its editor takes the keyboard. Both default to true (a click). */
  onOpenFile: (path: string, how?: { toggle?: boolean; focus?: boolean }) => void;
  groupBy: string;
  onGroupByChange: (val: string) => void;
  view: "table" | "cards";
  onViewChange: (val: "table" | "cards") => void;
  filter: string;
  onFilterChange: (val: string) => void;
  sortKey: string;
  sortDir: "asc" | "desc";
  onSortChange: (key: string, dir: "asc" | "desc") => void;
  folderFilterMode: FolderFilterMode;
  folderFilter: string[];
  onFolderFilterChange: (mode: FolderFilterMode, folders: string[]) => void;
  activeFilePath: string | null;
  templateFields?: TemplateField[];
  /** The fields a note's own folder template defines (it may be another folder's). */
  templateFieldsFor?: (notePath: string) => TemplateField[];
  onBulkFill?: (col: string, value: string, paths: string[]) => void;
  /** Card order inside columns: a field, or "" = manual. */
  sortBy: string;
  onSortByChange: (val: string) => void;
  /** Its direction: "desc" puts the last option (High, a blocker) on top. */
  sortByDir: "asc" | "desc";
  onSortByDirChange: (dir: "asc" | "desc") => void;
  /** Manual card order (absolute paths). */
  cardOrder: string[];
  onCardOrderChange?: (order: string[]) => void;
  /** A card was dropped into another column: set its grouping field to that column. */
  onMoveCard?: (path: string, field: string, value: string) => void;
  /** "+ New card" in a column: make the note, return its path (null = nothing made). */
  onCreateCard?: (title: string, field: string, value: string) => Promise<string | null>;
  /** A card's right-click menu: what the app does with the note itself. */
  onCardAction?: (action: CardAction, path: string) => void;
  /** A note's colour and icon as the sidebar has them; shown, not edited, on the board. */
  lookOf?: NoteLookOf;
}

export type CardAction = "tab" | "reveal" | "rename" | "delete";

/** A note's colour and icon (an emoji or a Lucide one, itemIcon.ts), set in the sidebar (right-click → Color / Icon). */
export interface NoteLook { color?: string; icon?: string }
type NoteLookOf = (path: string) => NoteLook | undefined;

/** A note's name as the sidebar shows it: its icon before it, the name in its colour. */
export function NoteName({ name, look }: { name: string; look?: NoteLook }) {
  return (
    <>
      {look?.icon && <span className="base-note-icon" aria-hidden="true"><ItemIcon value={look.icon} /></span>}
      <span style={look?.color ? { color: look.color } : undefined}>{name}</span>
    </>
  );
}

function deriveColumns(records: BaseRecord[]): string[] {
  const keys = new Set<string>();
  for (const r of records) {
    for (const k of Object.keys(r)) {
      if (!k.startsWith("_")) keys.add(k);
    }
  }
  return Array.from(keys);
}

function renderCell(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

/** The colour of a field's value when it's one of the field's choices (the YAML window's
 *  colours), else null. */
type ChoiceColorOf = (field: string, value: unknown) => string | null;

/** A value as the board shows it: a chip in its choice's colour, or plain text. */
function CellValue({ field, value, colorOf, chipClass }: { field: string; value: unknown; colorOf?: ChoiceColorOf; chipClass: string }) {
  const color = colorOf?.(field, value) ?? null;
  return color ? <span className={chipClass} style={getChipStyle(color)}>{renderCell(value)}</span> : <>{renderCell(value)}</>;
}

// ── ColFillPopover ────────────────────────────────────────────────────────────

interface ColFillPopoverProps {
  col: string;
  options: string[];
  records: BaseRecord[];
  onFill: (col: string, value: string, paths: string[]) => void;
}

function ColFillPopover({ col, options, records, onFill }: ColFillPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span className="base-fill-wrap" ref={wrapRef} onClick={(e) => e.stopPropagation()}>
      <button
        className="base-fill-btn"
        title={t("Fill all \"{col}\" for visible records", { col })}
        onClick={() => setOpen((o) => !o)}
      >▾</button>
      {open && (
        <div className="base-fill-popover">
          {options.map((opt) => (
            <div
              key={opt}
              className="base-fill-option"
              onClick={() => { onFill(col, opt, records.map((r) => r._path)); setOpen(false); }}
            >{opt}</div>
          ))}
          <div className="base-fill-divider" />
          <div
            className="base-fill-option base-fill-clear"
            onClick={() => { onFill(col, "", records.map((r) => r._path)); setOpen(false); }}
          >{t("— Clear —")}</div>
        </div>
      )}
    </span>
  );
}

// ── Table View ────────────────────────────────────────────────────────────────

interface TableProps {
  records: BaseRecord[];
  columns: string[];
  sortKey: string;
  sortDir: "asc" | "desc";
  onSort: (key: string) => void;
  onOpenFile: (path: string) => void;
  activeFilePath: string | null;
  templateFields?: TemplateField[];
  onBulkFill?: (col: string, value: string, paths: string[]) => void;
  colorOf?: ChoiceColorOf;
  lookOf?: NoteLookOf;
}

function TableView({ records, columns, sortKey, sortDir, onSort, onOpenFile, activeFilePath, templateFields, onBulkFill, colorOf, lookOf }: TableProps) {
  const colOptions = useMemo(() => {
    const map = new Map<string, string[]>();
    if (!templateFields) return map;
    for (const f of templateFields) {
      const opts = parseFieldOptions(f.value);
      if (opts && f.key) map.set(f.key, opts);
    }
    return map;
  }, [templateFields]);

  return (
    <div className="base-table-wrapper">
      <table className="base-table">
        <thead>
          <tr>
            {columns.map((col) => {
              const opts = col !== "_name" ? colOptions.get(col) : undefined;
              return (
                <th key={col} onClick={() => onSort(col)} className="base-th">
                  <span>{col === "_name" ? t("Title") : col}</span>
                  {sortKey === col && (
                    <span className="sort-arrow">{sortDir === "asc" ? " ↑" : " ↓"}</span>
                  )}
                  {opts && onBulkFill && (
                    <ColFillPopover col={col} options={opts} records={records} onFill={onBulkFill} />
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {records.map((rec) => (
            <tr
              key={rec._path}
              className={`base-row ${rec._path === activeFilePath ? "active" : ""}`}
              onClick={() => onOpenFile(rec._path)}
            >
              {columns.map((col) => (
                <td key={col} className="base-td">
                  {col === "_name" ? (
                    <span className="base-title-cell"><NoteName name={String(rec._name)} look={lookOf?.(rec._path)} /></span>
                  ) : (
                    <CellValue field={col} value={rec[col]} colorOf={colorOf} chipClass="base-chip" />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {records.length === 0 && (
        <div className="base-empty">{t("No notes found in this folder.")}</div>
      )}
    </div>
  );
}

// ── Cards View ────────────────────────────────────────────────────────────────

interface CardsProps {
  records: BaseRecord[];
  groupBy: string;
  columnsOrder: string[];
  sortBy: string;
  sortOptions: string[] | null;
  sortDir: "asc" | "desc";
  manualOrder: string[];
  columns: string[];
  onOpenFile: (path: string, how?: { toggle?: boolean; focus?: boolean }) => void;
  activeFilePath: string | null;
  onMoveCard?: (path: string, toGroup: string) => void;
  onReorder?: (order: string[]) => void;
  onCreateCard?: (title: string, group: string) => Promise<string | null>;
  onCardAction?: (action: CardAction, path: string) => void;
  colorOf?: ChoiceColorOf;
  lookOf?: NoteLookOf;
}

// ── Card menu ────────────────────────────────────────────────────────────────

interface CardMenuProps {
  x: number;
  y: number;
  /** Columns the card can move to (empty = it can't be moved). */
  moveTo: string[];
  onMove: (group: string) => void;
  onAction: (action: CardAction) => void;
  onClose: () => void;
}

function CardMenu({ x, y, moveTo, onMove, onAction, onClose }: CardMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);
  // Inside the window near its bottom/right edge. Measured in client px, written in
  // CSS px — the interface zoom would push it off otherwise.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.bottom > window.innerHeight - 8) el.style.top = `${toCssPx(Math.max(8, window.innerHeight - r.height - 8))}px`;
    if (r.right > window.innerWidth - 8) el.style.left = `${toCssPx(Math.max(8, window.innerWidth - r.width - 8))}px`;
  }, []);
  const act = (a: CardAction) => { onClose(); onAction(a); };
  return (
    <div className="context-menu base-card-menu" ref={ref} style={{ top: toCssPx(y), left: toCssPx(x) }}>
      <div className="context-menu-item" onClick={() => act("tab")}><Lucide name="square-plus" />{t("Open in a new tab")}</div>
      {moveTo.length > 0 && (
        <>
          <div className="context-menu-sep" />
          <div className="base-card-menu-label">{t("Move to")}</div>
          {moveTo.map((g) => (
            <div key={g} className="context-menu-item base-card-menu-col" onClick={() => { onClose(); onMove(g); }}>{g}</div>
          ))}
        </>
      )}
      <div className="context-menu-sep" />
      <div className="context-menu-item" onClick={() => act("reveal")}><Lucide name="folder-search" />{t("Show in the sidebar")}</div>
      <div className="context-menu-item" onClick={() => act("rename")}><Lucide name="pencil" />{t("Rename")}</div>
      <div className="context-menu-sep" />
      <div className="context-menu-item delete" onClick={() => act("delete")}><Lucide name="trash-2" />{t("Delete")}</div>
    </div>
  );
}

interface CardDrag {
  path: string;
  title: string;
  fromGroup: string;
  x: number;
  y: number;
  /** Column under the pointer, and the card the drop goes before (null = column end). */
  overGroup: string | null;
  before: string | null;
}

// Auto-scroll while dragging: within EDGE px of the board's side or a column's top or
// bottom the view scrolls, faster the closer the pointer (and at full speed past it).
const EDGE = 56;
const MAX_STEP = 18;
const edgeStep = (dist: number) => (dist >= EDGE ? 0 : Math.ceil(MAX_STEP * (1 - Math.max(0, dist) / EDGE)));

function CardsView({
  records, groupBy, columnsOrder, sortBy, sortOptions, sortDir, manualOrder, columns, onOpenFile, activeFilePath, onMoveCard, onReorder,
  onCreateCard, onCardAction, colorOf, lookOf,
}: CardsProps) {
  const [drag, setDrag] = useState<CardDrag | null>(null);
  const dragRef = useRef<CardDrag | null>(null);
  const suppressClickRef = useRef(false);
  const boardRef = useRef<HTMLDivElement>(null);

  const grouped = new Map<string, BaseRecord[]>(columnsOrder.map((g) => [g, []]));
  for (const rec of records) {
    const g = groupValue(rec, groupBy);
    const key = columnsOrder.find((c) => sameGroup(c, g)) ?? g;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(rec);
  }
  for (const [g, recs] of grouped) grouped.set(g, sortCards(recs, sortBy, sortOptions, manualOrder, sortDir));
  const displayCols = columns.filter((c) => c !== groupBy);
  const manual = !sortBy;
  const displayed = [...grouped.values()].flat().map((r) => r._path);

  // ── Keyboard ──
  // One card is the board's tab stop (the last one focused, else the open one, else
  // the first); arrows walk the cards, Enter opens one with its editor focused, Space
  // shows or hides it like Quick Look, and while one is shown it follows the arrows.
  // ⌥←/→ moves a card to the next column, ⌥↑/↓ reorders it (Sort by → Manual).
  const [focusPath, setFocusPath] = useState<string | null>(null);
  const openCard = activeFilePath && displayed.includes(activeFilePath) ? activeFilePath : null;
  const tabStop = focusPath && displayed.includes(focusPath) ? focusPath : openCard ?? displayed[0] ?? null;
  const pendingFocusRef = useRef<string | null>(null);

  // Scroll the least distance that shows the card: its column's list, then the board.
  const reveal = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const list = el.closest<HTMLElement>(".base-cards-list");
    if (list) {
      const l = list.getBoundingClientRect();
      if (r.top < l.top) list.scrollTop -= toCssPx(l.top - r.top + 8);
      else if (r.bottom > l.bottom) list.scrollTop += toCssPx(r.bottom - l.bottom + 8);
    }
    const board = boardRef.current;
    const col = el.closest<HTMLElement>("[data-board-col]");
    if (board && col) {
      const c = col.getBoundingClientRect(), b = board.getBoundingClientRect();
      if (c.left < b.left) board.scrollLeft -= toCssPx(b.left - c.left + 16);
      else if (c.right > b.right) board.scrollLeft += toCssPx(c.right - b.right + 16);
    }
  };
  const applyFocus = (path: string) => {
    const el = boardRef.current?.querySelector<HTMLElement>(`[data-card-path="${CSS.escape(path)}"]`);
    if (!el) return;
    el.focus({ preventScroll: true }); // WebKit centres an element focused past the edge
    reveal(el);
  };
  // Now — no render may follow when the card already was the tab stop — and again
  // after the next render, which re-creates a card that moved to another column.
  const focusCard = (path: string) => {
    setFocusPath(path);
    pendingFocusRef.current = path;
    applyFocus(path);
  };
  useEffect(() => {
    const path = pendingFocusRef.current;
    if (!path) return;
    pendingFocusRef.current = null;
    if (document.activeElement?.getAttribute("data-card-path") !== path) applyFocus(path);
  });
  // The shown card closed from its editor (Esc, a second click): the keyboard comes
  // back to that card on the board instead of falling out to the page.
  const prevOpenRef = useRef<string | null>(null);
  useEffect(() => {
    const was = prevOpenRef.current;
    prevOpenRef.current = openCard;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (was && !openCard && lost && displayed.includes(was)) focusCard(was);
  });

  // ── New card ── the "+" under a column turns into a title field: Enter makes the
  // card (at the end of the column when sorted by hand) and keeps the field for the
  // next one, Esc or leaving it empty closes it.
  const [adding, setAdding] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const revealRef = useRef<string | null>(null);
  const createCard = async (group: string) => {
    const title = draft.trim();
    if (!title || !onCreateCard) return;
    setDraft("");
    const column = (grouped.get(group) ?? []).map((r) => r._path);
    const path = await onCreateCard(title, group);
    if (!path) { setDraft(title); return; }
    if (manual && onReorder) onReorder(reorderCards(manualOrder, displayed, path, null, column));
    revealRef.current = path;
  };
  // Scroll the new card into view once it's on the board.
  useEffect(() => {
    const path = revealRef.current;
    const el = path && boardRef.current?.querySelector<HTMLElement>(`[data-card-path="${CSS.escape(path)}"]`);
    if (!el) return;
    revealRef.current = null;
    reveal(el);
  });

  // ── Card menu ── (right-click, or the keyboard's menu key / Shift+F10 on a card)
  const [menu, setMenu] = useState<{ path: string; group: string; x: number; y: number } | null>(null);
  const closeMenu = useRef(() => setMenu(null)).current;
  const openMenu = (e: React.MouseEvent<HTMLElement>, rec: BaseRecord, group: string) => {
    if (!onCardAction) return;
    e.preventDefault();
    // From the keyboard the event has no pointer position: under the card instead.
    const r = e.currentTarget.getBoundingClientRect();
    const byKeyboard = e.clientX === 0 && e.clientY === 0;
    setFocusPath(rec._path);
    setMenu({ path: rec._path, group, x: byKeyboard ? r.left + 12 : e.clientX, y: byKeyboard ? r.bottom - 4 : e.clientY });
  };
  // To the end of the chosen column.
  const moveFromMenu = (path: string, to: string) => {
    if (!onMoveCard) return;
    onMoveCard(path, to);
    const column = (grouped.get(to) ?? []).map((r) => r._path);
    if (manual && onReorder) onReorder(reorderCards(manualOrder, displayed, path, null, column));
  };

  const onCardKey = (e: React.KeyboardEvent<HTMLElement>, rec: BaseRecord, group: string) => {
    if (e.metaKey || e.ctrlKey) return; // ⌘-shortcuts stay the app's (⌘⌥←/→ is history)
    const cols = [...grouped.entries()].map(([g, recs]) => ({ g, paths: recs.map((r) => r._path) }));
    const ci = cols.findIndex((c) => c.g === group);
    const col = cols[ci]?.paths ?? [];
    const ri = col.indexOf(rec._path);
    if (ci === -1 || ri === -1) return;
    if (e.altKey) {
      if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && onMoveCard) {
        e.preventDefault();
        const to = cols[ci + (e.key === "ArrowRight" ? 1 : -1)];
        if (!to) return;
        onMoveCard(rec._path, to.g);
        // Level with where it was, among the cards already there.
        if (manual && onReorder) onReorder(reorderCards(manualOrder, displayed, rec._path, to.paths[ri] ?? null, to.paths));
        focusCard(rec._path);
      } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && manual && onReorder) {
        e.preventDefault();
        const up = e.key === "ArrowUp";
        if (up ? ri === 0 : ri === col.length - 1) return;
        onReorder(reorderCards(manualOrder, displayed, rec._path, up ? col[ri - 1] : col[ri + 2] ?? null, col));
        focusCard(rec._path);
      }
      return;
    }
    let to: string | undefined;
    switch (e.key) {
      case "ArrowDown": to = col[ri + 1]; break;
      case "ArrowUp": to = col[ri - 1]; break;
      case "Home": to = col[0]; break;
      case "End": to = col[col.length - 1]; break;
      case "ArrowLeft":
      case "ArrowRight": {
        // The next column with cards, on the card nearest this one's height.
        const dir = e.key === "ArrowRight" ? 1 : -1;
        let j = ci + dir;
        while (j >= 0 && j < cols.length && cols[j].paths.length === 0) j += dir;
        if (j < 0 || j >= cols.length) break;
        const y = e.currentTarget.getBoundingClientRect().top;
        let best = Infinity;
        for (const p of cols[j].paths) {
          const el = boardRef.current?.querySelector<HTMLElement>(`[data-card-path="${CSS.escape(p)}"]`);
          const d = el ? Math.abs(el.getBoundingClientRect().top - y) : Infinity;
          if (d < best) { best = d; to = p; }
        }
        to ??= cols[j].paths[0];
        break;
      }
      case "Enter":
        e.preventDefault();
        onOpenFile(rec._path, { toggle: false, focus: true });
        return;
      case " ":
        e.preventDefault();
        onOpenFile(rec._path, { toggle: true, focus: false });
        return;
      default:
        return;
    }
    e.preventDefault(); // an arrow at the end of a column doesn't scroll the list either
    if (!to) return;
    focusCard(to);
    if (openCard) onOpenFile(to, { toggle: false, focus: false });
  };

  // Pointer-driven drag (HTML5 drag-and-drop fights the webview's own file drop on
  // Windows): past a small threshold the card follows the cursor; the column and gap
  // under it come from hit-testing, drop moves/reorders. Near an edge the board or the
  // column scrolls (a column off to the side, a card below the fold); Esc cancels.
  const startDrag = (e: React.MouseEvent, rec: BaseRecord, fromGroup: string) => {
    if (e.button !== 0 || (!onMoveCard && !onReorder)) return;
    // A press that turns into a drag must not also sweep a text selection over the
    // card titles it passes (the click that opens a card still fires).
    e.preventDefault();
    window.getSelection()?.removeAllRanges();
    const sx = e.clientX, sy = e.clientY;
    let started = false;
    let raf = 0;
    const pointer = { x: sx, y: sy };

    const hitTest = (x: number, y: number) => {
      const els = document.elementsFromPoint(x, y) as HTMLElement[];
      let col = els.find((el) => el.dataset?.boardCol !== undefined);
      // Over the board but between columns, past the last one or under a short one:
      // the nearest column takes the drop instead of the card flying back.
      const board = boardRef.current;
      const b = board?.getBoundingClientRect();
      if (!col && board && b && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) {
        let bestDist = Infinity;
        for (const c of board.querySelectorAll<HTMLElement>("[data-board-col]")) {
          const r = c.getBoundingClientRect();
          const dist = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
          if (dist < bestDist) { bestDist = dist; col = c; }
        }
      }
      let before: string | null = null;
      if (col) {
        const cards = [...col.querySelectorAll<HTMLElement>("[data-card-path]")]
          .filter((c) => c.dataset.cardPath !== rec._path);
        const next = cards.find((c) => { const r = c.getBoundingClientRect(); return y < r.top + r.height / 2; });
        before = next?.dataset.cardPath ?? null;
      }
      const d: CardDrag = {
        path: rec._path, title: String(rec._name), fromGroup,
        x, y, overGroup: col?.dataset.boardCol ?? null, before,
      };
      dragRef.current = d;
      setDrag(d);
    };

    const autoScroll = () => {
      raf = requestAnimationFrame(autoScroll);
      const board = boardRef.current;
      if (!board) return;
      const { x, y } = pointer;
      const b = board.getBoundingClientRect();
      let moved = false;
      if (y >= b.top && y <= b.bottom && board.scrollWidth > board.clientWidth) {
        const dx = x < b.left + EDGE ? -edgeStep(x - b.left) : x > b.right - EDGE ? edgeStep(b.right - x) : 0;
        if (dx) { const was = board.scrollLeft; board.scrollLeft += dx; moved ||= board.scrollLeft !== was; }
      }
      // The column under the pointer by its horizontal span, so the gap below a
      // short column still scrolls a long one.
      const col = [...board.querySelectorAll<HTMLElement>("[data-board-col]")]
        .find((c) => { const r = c.getBoundingClientRect(); return x >= r.left && x <= r.right; });
      const list = col?.querySelector<HTMLElement>(".base-cards-list");
      if (list && list.scrollHeight > list.clientHeight) {
        const l = list.getBoundingClientRect();
        const dy = y < l.top + EDGE ? -edgeStep(y - l.top) : y > l.bottom - EDGE ? edgeStep(l.bottom - y) : 0;
        if (dy) { const was = list.scrollTop; list.scrollTop += dy; moved ||= list.scrollTop !== was; }
      }
      // The cards moved under a still pointer: the gap it points at changed.
      if (moved) hitTest(x, y);
    };

    const finish = (drop: boolean) => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      window.removeEventListener("keydown", onKey, true);
      cancelAnimationFrame(raf);
      document.body.style.userSelect = "";
      document.body.style.cursor = "";
      const d = dragRef.current;
      dragRef.current = null;
      setDrag(null);
      if (!started || !d || !drop || d.overGroup === null) return;
      if (!sameGroup(d.overGroup, d.fromGroup)) onMoveCard?.(d.path, d.overGroup);
      if (manual && onReorder) {
        const target = (grouped.get(d.overGroup) ?? []).map((r) => r._path);
        onReorder(reorderCards(manualOrder, displayed, d.path, d.before, target));
      }
    };
    // The click that ends a drag (or a cancelled one) must not open the card.
    const swallowClick = () => {
      suppressClickRef.current = true;
      setTimeout(() => { suppressClickRef.current = false; }, 0);
    };

    const onMove = (ev: MouseEvent) => {
      pointer.x = ev.clientX; pointer.y = ev.clientY;
      if (!started) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 5) return;
        started = true;
        document.body.style.userSelect = "none";
        document.body.style.cursor = "grabbing";
        raf = requestAnimationFrame(autoScroll);
      }
      hitTest(ev.clientX, ev.clientY);
    };
    const onUp = () => {
      if (started) swallowClick();
      finish(true);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape" || !started) return;
      // Ours alone: the same Esc must not also close the open card.
      ev.preventDefault();
      ev.stopPropagation();
      finish(false);
      window.addEventListener("mouseup", swallowClick, { once: true, capture: true });
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    window.addEventListener("keydown", onKey, true);
  };

  // A mouse wheel only scrolls up and down: over the board's background, a column's
  // header or a column too short to scroll, it moves the board sideways (Windows mice
  // had no way to reach the far columns but Shift or the scrollbar).
  const onWheel = (e: React.WheelEvent) => {
    const board = boardRef.current;
    if (!board || board.scrollWidth <= board.clientWidth) return;
    if (Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return; // a sideways swipe scrolls by itself
    const list = (e.target as HTMLElement).closest<HTMLElement>(".base-cards-list");
    if (list && list.scrollHeight > list.clientHeight) return; // the column's own scroll
    board.scrollLeft += e.deltaY;
  };

  // The open card's column in the middle of the board whenever the board's width changes:
  // the card opened beside it (the board halved, and a card clicked in a right-hand column
  // ended up past its edge), the divider between them dragged, the window resized.
  // Scrolling by hand is left alone, as is a card being dragged.
  const openCardRef = useRef(openCard);
  useLayoutEffect(() => { openCardRef.current = openCard; });
  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board || typeof ResizeObserver === "undefined") return;
    let width = -1;
    const observer = new ResizeObserver(() => {
      if (board.clientWidth === width) return;
      width = board.clientWidth;
      const path = openCardRef.current;
      const card = path && !dragRef.current ? board.querySelector<HTMLElement>(`[data-card-path="${CSS.escape(path)}"]`) : null;
      const col = card?.closest<HTMLElement>("[data-board-col]");
      if (!col) return;
      // The column's place in the board's content: client px (zoomed) → CSS px, as scrollLeft.
      const left = board.scrollLeft + toCssPx(col.getBoundingClientRect().left - board.getBoundingClientRect().left);
      board.scrollLeft = centredScroll(left, col.offsetWidth, board.clientWidth, board.scrollWidth);
    });
    observer.observe(board);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="base-cards-board" ref={boardRef} onWheel={onWheel}>
      {[...grouped.entries()].map(([group, recs]) => {
        const isTarget = drag && drag.overGroup === group;
        return (
          <div
            key={group}
            className={`base-cards-column${isTarget ? " base-cards-column--drop" : ""}`}
            data-board-col={group}
          >
            <div className="base-cards-column-header">
              {/* The column's choice in its colour, as the note's fields panel shows it. */}
              <span className="base-cards-column-name"><CellValue field={groupBy} value={group} colorOf={colorOf} chipClass="base-chip" /></span>
              <span className="base-cards-count">{recs.length}</span>
            </div>
            <div className="base-cards-list">
              {recs.map((rec) => (
                <div key={rec._path} className="base-card-slot">
                  {isTarget && manual && drag.before === rec._path && <div className="base-card-drop-line" />}
                  <div
                    data-card-path={rec._path}
                    className={`base-card ${rec._path === activeFilePath ? "active" : ""}${drag?.path === rec._path ? " base-card--dragging" : ""}`}
                    tabIndex={rec._path === tabStop ? 0 : -1}
                    onFocus={() => setFocusPath(rec._path)}
                    onKeyDown={(e) => onCardKey(e, rec, group)}
                    onContextMenu={(e) => openMenu(e, rec, group)}
                    onMouseDown={(e) => startDrag(e, rec, group)}
                    onClick={() => {
                      if (suppressClickRef.current) return;
                      setFocusPath(rec._path);
                      onOpenFile(rec._path);
                    }}
                  >
                    <div className="base-card-title"><NoteName name={String(rec._name)} look={lookOf?.(rec._path)} /></div>
                    {displayCols.map((col) => {
                      const val = rec[col];
                      if (val === undefined || val === null || val === "") return null;
                      return (
                        <div key={col} className="base-card-field">
                          <span className="base-card-key">{col}</span>
                          <span className="base-card-val"><CellValue field={col} value={val} colorOf={colorOf} chipClass="base-chip base-chip--card" /></span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
              {isTarget && manual && drag.before === null && <div className="base-card-drop-line" />}
              {recs.length === 0 && <div className="base-cards-empty">{onMoveCard ? t("Drop a card here") : t("No cards")}</div>}
            </div>
            {onCreateCard && (adding === group ? (
              <div className="base-card-new">
                <input
                  className="base-card-new-input"
                  autoFocus
                  placeholder={t("Card title")}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      // Enter that confirms an IME composition isn't the end of the title.
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      void createCard(group);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setAdding(null);
                      setDraft("");
                    }
                  }}
                  onBlur={() => { if (!draft.trim()) setAdding(null); }}
                />
              </div>
            ) : (
              <button className="base-card-add" onClick={() => { setAdding(group); setDraft(""); }}>
                + {t("New card")}
              </button>
            ))}
          </div>
        );
      })}
      {menu && (
        <CardMenu
          x={menu.x}
          y={menu.y}
          moveTo={onMoveCard ? [...grouped.keys()].filter((g) => !sameGroup(g, menu.group)) : []}
          onMove={(to) => moveFromMenu(menu.path, to)}
          onAction={(a) => onCardAction?.(a, menu.path)}
          onClose={closeMenu}
        />
      )}
      {drag && (
        // Fixed-position under the interface zoom: client px → CSS px, or it drifts off.
        <div className="base-card base-card--ghost" style={{ left: toCssPx(drag.x) + 8, top: toCssPx(drag.y) + 8 }}>
          <div className="base-card-title"><NoteName name={drag.title} look={lookOf?.(drag.path)} /></div>
        </div>
      )}
    </div>
  );
}

// ── Folder filter popover ─────────────────────────────────────────────────────

interface FolderFilterPopoverProps {
  folders: string[];
  mode: FolderFilterMode;
  selected: string[];
  onChange: (mode: FolderFilterMode, folders: string[]) => void;
}

function FolderFilterPopover({ folders, mode, selected, onChange }: FolderFilterPopoverProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selectedSet = new Set(selected);
  const toggle = (f: string) => {
    const next = new Set(selectedSet);
    if (next.has(f)) next.delete(f); else next.add(f);
    onChange(mode, Array.from(next));
  };
  const depth = (f: string) => (f === "" ? 0 : f.split("/").length - 1);

  return (
    <div className="base-folder-filter" ref={wrapRef}>
      <button
        className={`base-folder-btn ${selected.length > 0 ? "active" : ""}`}
        onClick={() => setOpen((o) => !o)}
      >
        {t("Folders")}{selected.length > 0 ? ` · ${selected.length}` : ""}
        <span className="base-folder-caret">▾</span>
      </button>
      {selected.length > 0 && (
        <button
          className="base-folder-clear"
          title={t("Clear folder filter")}
          onClick={() => onChange(mode, [])}
        >×</button>
      )}
      {open && (
        <div className="base-folder-popover">
          <div className="base-folder-modes">
            <label className={mode === "include" ? "active" : ""}>
              <input type="radio" checked={mode === "include"} onChange={() => onChange("include", selected)} />
              {t("Include only")}
            </label>
            <label className={mode === "exclude" ? "active" : ""}>
              <input type="radio" checked={mode === "exclude"} onChange={() => onChange("exclude", selected)} />
              {t("Exclude selected")}
            </label>
          </div>
          <div className="base-folder-list">
            {folders.length === 0 && <div className="base-folder-empty">{t("No subfolders")}</div>}
            {folders.map((f) => (
              <label key={f} className="base-folder-item" style={{ paddingLeft: 10 + depth(f) * 14 }}>
                <input type="checkbox" checked={selectedSet.has(f)} onChange={() => toggle(f)} />
                <span>{f === "" ? t("(base root)") : f}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── BaseView (orchestrator) ───────────────────────────────────────────────────

export function BaseView({
  config, folderLabel, records, folders, onOpenFile,
  groupBy, onGroupByChange,
  view, onViewChange,
  filter, onFilterChange,
  sortKey, sortDir, onSortChange,
  folderFilterMode, folderFilter, onFolderFilterChange,
  activeFilePath,
  templateFields,
  templateFieldsFor,
  onBulkFill,
  sortBy, onSortByChange, sortByDir, onSortByDirChange,
  cardOrder, onCardOrderChange,
  onMoveCard,
  onCreateCard,
  onCardAction,
  lookOf,
}: Props) {
  // The notes on the board: the folder filter first (include/exclude selected folders),
  // then the fields another folder's template gives them taken out; the text filter
  // comes after. Fields — table columns, card lines, Group by / Sort by — come from
  // these: a board over the vault root showing only its top-level notes listed every
  // field of every folder below it, and a templated folder's board showed the
  // statuses of its subfolders' own templates.
  const shown = useMemo(
    () => withoutForeignFields(
      records.filter((r) => recordPassesFolderFilter(r._folder ?? "", folderFilterMode, folderFilter)),
      (templateFields ?? []).map((f) => f.key),
      (rec) => (templateFieldsFor?.(rec._path) ?? []).map((f) => f.key),
    ),
    [records, folderFilterMode, folderFilter, templateFields, templateFieldsFor],
  );
  const derivedCols = useMemo(() => deriveColumns(shown), [shown]);
  const configuredCols = config.columns ?? [];
  // Configured cols that have data come first (preserves user order),
  // then any extra frontmatter fields not mentioned in config
  const columns = [
    ...configuredCols.filter((c) => derivedCols.includes(c)),
    ...derivedCols.filter((c) => !configuredCols.includes(c)),
  ];
  const allColumns: string[] = ["_name", ...columns];

  // Group by / Sort by offer the fields notes have, then the template's (a fresh board
  // is grouped by a template field no note has yet), and whatever is chosen now — a
  // select whose value isn't among its options shows the first one instead.
  const availableFields = useMemo(() => {
    const out = [...derivedCols];
    for (const k of [...(templateFields ?? []).map((f) => f.key), groupBy, sortBy]) {
      if (k && !k.startsWith("_") && !out.includes(k)) out.push(k);
    }
    return out;
  }, [derivedCols, templateFields, groupBy, sortBy]);
  // Every folder under the board, filtered or not — the picker is where they're chosen.
  const availableFolders = useMemo(() => deriveFolders(records, folders), [records, folders]);

  const filtered = shown.filter((r) => recordMatches(r, filter));

  const optionsOf = (field: string) => fieldOptions(field, templateFields ?? [], shown, (p) => templateFieldsFor?.(p) ?? []);
  // A choice's colour on the board, as in the note's fields panel: the field looked up
  // once per field (the notes' own templates are searched for a board without one).
  const colorOf = useMemo<ChoiceColorOf>(() => {
    const fields = new Map<string, TemplateField | null>();
    return (field, value) => {
      if (typeof value !== "string" && typeof value !== "number") return null;
      if (!fields.has(field)) fields.set(field, boardField(field, templateFields ?? [], shown, (p) => templateFieldsFor?.(p) ?? []));
      return valueChoiceColor(fields.get(field), String(value));
    };
  }, [templateFields, templateFieldsFor, shown]);
  const sorted = sortRecords(filtered, sortKey, sortDir, optionsOf(sortKey));

  const handleSort = (key: string) => {
    if (sortKey === key) onSortChange(key, sortDir === "asc" ? "desc" : "asc");
    else onSortChange(key, "asc");
  };

  // Card columns follow, in priority: the user's saved column order, else the order the
  // grouped field's options are declared in the file template (settings), else found order.
  const groupOrder = config.groupOrder ?? optionsOf(groupBy);
  const columnsOrder = boardColumns(sorted, groupBy, groupOrder);

  return (
    <div className="base-view">
      <div className="base-toolbar">
        <span className="base-folder-label">{config.title ?? folderLabel ?? config.folder}</span>
        <input
          className="base-filter-input"
          placeholder={t("Filter...")}
          value={filter}
          onChange={(e) => onFilterChange(e.target.value)}
          // Esc clears the filter, then leaves it — like the sidebar search.
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            if (filter) onFilterChange("");
            else e.currentTarget.blur();
          }}
        />
        <FolderFilterPopover
          folders={availableFolders}
          mode={folderFilterMode}
          selected={folderFilter}
          onChange={onFolderFilterChange}
        />
        {view === "cards" && (
          <div className="base-groupby">
            {/* Nothing to group by on a board whose notes have no fields; Sort by stays
                (Manual / Title), or a board sorted by title couldn't go back to Manual. */}
            {availableFields.length > 0 && (
              <>
                <span className="base-groupby-label">{t("Group by")}</span>
                <select
                  className="base-groupby-select"
                  value={groupBy}
                  onChange={(e) => onGroupByChange(e.target.value)}
                >
                  <option value="">{t("— none —")}</option>
                  {/* Not list fields (tags): a card dropped into a column would have the
                      whole list replaced by that one value. */}
                  {availableFields.filter((f) => f === groupBy || !shown.some((r) => Array.isArray(r[f]))).map((f) => (
                    <option key={f} value={f}>{f}</option>
                  ))}
                </select>
              </>
            )}
            <span className="base-groupby-label">{t("Sort by")}</span>
            <select
              className="base-groupby-select"
              value={sortBy}
              onChange={(e) => onSortByChange(e.target.value)}
              title={t("Order of cards inside a column — Manual lets you drag them")}
            >
              <option value="">{t("Manual")}</option>
              <option value="_name">{t("Title")}</option>
              {/* Not the grouping field (one value per column) — unless it's what's chosen. */}
              {availableFields.filter((f) => f !== groupBy || f === sortBy).map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
            {/* Manual has no direction. A field with options says which one is on top. */}
            {sortBy && (() => {
              const opts = sortBy === "_name" ? null : optionsOf(sortBy);
              const top = opts?.length ? (sortByDir === "desc" ? opts[opts.length - 1] : opts[0]) : null;
              const tip = top ? t("{first} on top — click to reverse", { first: top })
                : sortByDir === "desc" ? t("Descending — click to reverse") : t("Ascending — click to reverse");
              return (
                <button className="base-sort-dir" title={tip} aria-label={tip} onClick={() => onSortByDirChange(sortByDir === "desc" ? "asc" : "desc")}>
                  {sortByDir === "desc" ? "↓" : "↑"}
                </button>
              );
            })()}
          </div>
        )}
        <div className="base-view-toggle">
          <button className={view === "table" ? "active" : ""} onClick={() => onViewChange("table")}>
            {t("Table")}
          </button>
          <button className={view === "cards" ? "active" : ""} onClick={() => onViewChange("cards")}>
            {t("Cards")}
          </button>
        </div>
        <span className="base-record-count">{tp("{n} note|{n} notes", sorted.length)}</span>
      </div>

      {view === "table" ? (
        <TableView
          records={sorted}
          columns={allColumns}
          sortKey={sortKey}
          sortDir={sortDir}
          onSort={handleSort}
          onOpenFile={onOpenFile}
          activeFilePath={activeFilePath}
          templateFields={templateFields}
          onBulkFill={onBulkFill}
          colorOf={colorOf}
          lookOf={lookOf}
        />
      ) : (
        <CardsView
          records={sorted}
          groupBy={groupBy}
          columnsOrder={columnsOrder}
          sortBy={sortBy}
          sortOptions={sortBy ? optionsOf(sortBy) : null}
          sortDir={sortByDir}
          manualOrder={cardOrder}
          columns={columns}
          onOpenFile={onOpenFile}
          activeFilePath={activeFilePath}
          onMoveCard={groupBy && onMoveCard ? (path, toGroup) => onMoveCard(path, groupBy, toGroup) : undefined}
          onReorder={onCardOrderChange}
          onCreateCard={onCreateCard ? (title, group) => onCreateCard(title, groupBy, group) : undefined}
          onCardAction={onCardAction}
          colorOf={colorOf}
          lookOf={lookOf}
        />
      )}
    </div>
  );
}
