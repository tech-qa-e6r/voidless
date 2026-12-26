// Fields of the cards on a .node canvas: a path with suggestions (folders or notes,
// matched like ⌘O) and a count.

import React from "react";
import { t } from "../i18n";
import { matchScore } from "../fuzzyMatch";
import { foldPath } from "../vaultPath";
import { cssZoomFactor } from "../uiZoom";

// ── A field with suggestions (folders or notes), matched like ⌘O ──

interface PickerProps {
  value: string;
  options: string[];
  placeholder: string;
  /** Shown for the empty value and offered first ("/" = the whole vault). */
  rootLabel?: string;
  /** Typed text that matches nothing well is offered as a new name (made on first use). */
  allowNew?: boolean;
  /** The typed name stays first even when an existing entry is close: Enter makes what
   *  was typed (a list note — Enter must never land on someone's note). */
  typedFirst?: boolean;
  /** The options are folders or notes: shown name first, the folders they're in after —
   *  not a value or a tag with a "/" in it ("https://…", "27/10/2026"). */
  paths?: boolean;
  onChange: (value: string) => void;
}

type Suggestion = { value: string; isNew: boolean };

/** Hands the keyboard back to the canvas when a field is done (a pick, Enter, Escape):
 *  a plain blur left focus on the page body, out of the canvas's reach, and ⌘Z / Delete
 *  went nowhere until the grid was clicked. */
export const CanvasFocus = React.createContext<(() => void) | null>(null);

/** The canvas's zoom — a field's list is drawn at screen size whatever it is. */
export const CanvasZoom = React.createContext(1);

/**
 * A field's list (suggestions, a dropdown's options), kept readable and on the canvas:
 * scaled back to screen size (at 40% its items were 5px), opened upwards where there's
 * no room below, pulled left at the right edge, never taller than the room it has.
 * Measured after every render while open — before the paint, so it never flickers.
 */
export function useFitPopup(ref: React.RefObject<HTMLElement | null>, open: boolean) {
  const zoom = React.useContext(CanvasZoom);
  React.useLayoutEffect(() => {
    const el = ref.current;
    const anchor = el?.parentElement;
    const canvas = el?.closest(".nv-canvas");
    if (!open || !el || !anchor || !canvas) return;
    // Measured afresh, the list is briefly as tall as CSS lets it — its scroll is kept
    // (a hover re-renders: a list scrolled down jumped under the pointer).
    const scrolled = el.scrollTop;
    el.classList.remove("nv-suggest--up", "nv-suggest--left", "nv-suggest--start");
    el.style.maxHeight = "";
    el.style.transform = "";
    const a = anchor.getBoundingClientRect();
    // A list that hangs from its anchor's right edge (the "{ }" of the variables) grows
    // from there when scaled.
    const r0 = el.getBoundingClientRect();
    const fromRight = r0.left < a.left - 2 && Math.abs(r0.right - a.right) < 2;
    el.style.transformOrigin = `${fromRight ? "100%" : "0"} 0`;
    el.style.transform = zoom === 1 ? "" : `scale(${1 / zoom})`;
    const r = el.getBoundingClientRect();
    const c = canvas.getBoundingClientRect();
    const below = c.bottom - a.bottom - 6, above = a.top - c.top - 6;
    const up = r.height > below && above > below;
    const left = !fromRight && r.right > c.right - 6 && a.right - r.width >= c.left;
    // Hanging from the right but cut by the canvas's left edge: it hangs from the left.
    const start = fromRight && r.left < c.left + 6 && a.left + r.width <= c.right;
    if (up) el.classList.add("nv-suggest--up");
    if (left) el.classList.add("nv-suggest--left");
    if (start) el.classList.add("nv-suggest--start");
    el.style.transformOrigin = `${(left || fromRight) && !start ? "100%" : "0"} ${up ? "100%" : "0"}`;
    // The room it has, in its own (screen-sized) pixels.
    const room = (up ? above : below) / cssZoomFactor();
    if (r.height / cssZoomFactor() > room) el.style.maxHeight = `${Math.max(72, room)}px`;
    el.scrollTop = scrolled;
  });
}

/** A path as a list shows it: the name first, the folders it's in after it, dimmed and
 *  cut first — "Projects/2026/Client A/Archive" lost the very "Archive" paths differ by. */
export function PathLabel({ path }: { path: string }) {
  const at = path.lastIndexOf("/");
  if (at <= 0 || at === path.length - 1) return <>{path}</>;
  return (
    <>
      <span className="nv-suggest-name">{path.slice(at + 1)}</span>
      <span className="nv-suggest-dir">{path.slice(0, at)}</span>
    </>
  );
}

export function PathPicker({ value, options, placeholder, rootLabel, allowNew = false, typedFirst = false, paths = false, onChange }: PickerProps) {
  // null: not being edited, the field shows the value. Mirrored in a ref: blur reads
  // it after a pick or Escape already ended the edit in the same tick.
  const [query, setQueryState] = React.useState<string | null>(null);
  const queryRef = React.useRef<string | null>(null);
  const setQuery = (q: string | null) => { queryRef.current = q; setQueryState(q); };
  const [hi, setHiState] = React.useState(0);
  // Moved through the list with the arrows (Enter then means that item even with nothing typed).
  const navRef = React.useRef(false);
  const setHi = (next: number | ((h: number) => number), nav = false) => { navRef.current = nav; setHiState(next); };
  const inputRef = React.useRef<HTMLInputElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  useFitPopup(listRef, query !== null);
  // The arrows walk past what the list shows: it scrolls along — the list alone.
  // scrollIntoView scrolled the canvas too (overflow: hidden scrolls all the same), and
  // every pointer position on it was off from then on.
  React.useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>(".nv-suggest-item.on");
    if (!navRef.current || !list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [hi]);
  const focusCanvas = React.useContext(CanvasFocus);
  const done = () => { if (focusCanvas) focusCanvas(); else inputRef.current?.blur(); };
  const shown = value === "" && rootLabel ? rootLabel : value;
  const pool = React.useMemo(() => (rootLabel ? [rootLabel, ...options] : options), [options, rootLabel]);
  const suggestions = React.useMemo((): Suggestion[] => {
    if (query === null) return [];
    // Not typed in yet (the field still shows its value): every option, not only the
    // ones like the value — "Done" in the field hid "BL" and "Failed".
    const q = query.trim() === shown.trim() ? "" : query.trim();
    const scored = pool
      .map((o) => ({ o, s: q ? matchScore(o, q) : 0 }))
      .filter((m) => m.s >= 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, q ? 8 : 50);
    const out: Suggestion[] = scored.map((m) => ({ value: m.o, isNew: false }));
    if (allowNew && q && !pool.some((o) => foldPath(o) === foldPath(q))) {
      // A close match goes first (Enter takes it); letters merely in order don't beat the typed name.
      const close = !typedFirst && (scored[0]?.s ?? -1) >= 2;
      out.splice(close ? out.length : 0, 0, { value: q, isNew: true });
    }
    return out;
  }, [query, shown, pool, allowNew, typedFirst]);
  const pick = (v: string) => {
    setQuery(null);
    // Typed in another case, an existing name is that name — stored as the disk spells it.
    const typed = v.trim();
    const known = pool.find((o) => foldPath(o) === foldPath(typed)) ?? typed;
    const next = rootLabel && known === rootLabel ? "" : known;
    if (next !== value) onChange(next);
  };
  return (
    <div className="nv-picker">
      <input
        ref={inputRef}
        className="nv-input"
        value={query ?? shown}
        placeholder={placeholder}
        spellCheck={false}
        // A value not in the list (none yet): nothing lit — Enter keeps it, ↓ starts at the top.
        onFocus={() => { setQuery(shown); setHi(pool.indexOf(shown)); }}
        onChange={(e) => { setQuery(e.target.value); setHi(0); }}
        onBlur={() => {
          // Typed and left: the text is the value — emptied, no value; a name that's
          // there (or, where new names go, any name) as if picked. Typed and dropped,
          // "Temp" put back the whole vault the field had before.
          const q = queryRef.current;
          const typed = q?.trim() ?? "";
          if (q !== null && typed !== shown.trim()) {
            if (!typed || allowNew || pool.some((o) => foldPath(o) === foldPath(typed))) pick(typed);
          }
          setQuery(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(h + 1, suggestions.length - 1), true); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(h - 1, 0), true); }
          else if (e.key === "Enter") {
            e.preventDefault();
            // Nothing typed (the field still holds its value): Enter keeps it, unless an item
            // was picked with the arrows — a close match must not replace a folder or note
            // that isn't there yet.
            const q = (query ?? "").trim();
            if (q === shown.trim() && !navRef.current) { setQuery(null); done(); return; }
            // Emptied: no value — not the first suggestion under it.
            if (!q && !navRef.current) { pick(""); done(); return; }
            const s = suggestions[hi];
            if (s) pick(s.value);
            else if (allowNew && q) pick(q);
            done();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setQuery(null);
            done();
          }
        }}
      />
      {query !== null && suggestions.length > 0 && (
        <div className="nv-suggest" ref={listRef}>
          {suggestions.map((s, i) => (
            <div
              key={`${s.isNew ? "+" : ""}${s.value}`}
              className={`nv-suggest-item${i === hi ? " on" : ""}${s.isNew ? " nv-suggest-item--new" : ""}`}
              title={paths && s.value.includes("/") ? s.value : undefined}
              onMouseDown={(e) => { e.preventDefault(); pick(s.value); done(); }}
            >
              {s.isNew ? t("New: {name}", { name: s.value }) : paths ? <PathLabel path={s.value} /> : s.value}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ── A count (days, words, notes) ──
// Its own draft, so the field can be emptied while retyping: a controlled number that
// refused "" put the old digit back and "30" → ⌫⌫ → "14" came out as 314.
export function NumberInput({ value, onCommit, onKeyDown }: { value: number; onCommit: (n: number) => void; onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void }) {
  const [draft, setDraft] = React.useState(String(value));
  // Follows a change from outside (the file reloaded) without stepping on a draft.
  React.useEffect(() => { setDraft((d) => (parseInt(d, 10) === value ? d : String(value))); }, [value]);
  return (
    <input
      className="nv-input nv-number"
      type="number"
      min={1}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const n = parseInt(e.target.value, 10);
        if (n > 0) onCommit(n);
      }}
      onBlur={() => { if (!(parseInt(draft, 10) > 0)) setDraft(String(value)); }}
      onKeyDown={onKeyDown}
    />
  );
}
