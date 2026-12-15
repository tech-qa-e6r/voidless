// Pickers shared by the alarm window and the cards of the automation canvas: a field
// with a button that opens our own list under it, a list of options, and the time field
// built on them (two boxes HH and MM, with times every 15 minutes in the list).
// The look is the caller's: alarmModal.css for the alarm window, nodeView.css on a card.

import { forwardRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "./i18n";
import { useFitPopup } from "./automation/PathPicker";
import { TIME_SLOTS, joinTime, listStart, nearestSlot, splitTime } from "./pickerValues";

/** Whose look and manners: the alarm window's, or a canvas card's ("nv"). */
export type PickerSkin = "alarm" | "nv";

const CLS = {
  alarm: {
    anchor: "alarm-pop-anchor", btn: "alarm-pop-btn", btnOn: "alarm-pop-btn--on", pop: "alarm-pop",
    list: "alarm-time-list", opt: "alarm-time-opt", optOn: "alarm-time-opt--on", optNear: "alarm-time-opt--near",
    part: "alarm-time-part", colon: "alarm-time-colon",
  },
  nv: {
    anchor: "nv-pop-anchor", btn: "nv-pop-btn", btnOn: "nv-pop-btn--on", pop: "nv-suggest nv-pop",
    list: "nv-pop-list", opt: "nv-suggest-item", optOn: "nv-choice-item--current", optNear: "nv-pop-near",
    part: "nv-time-part", colon: "nv-time-colon",
  },
} as const;

/** A list a Popover opens: its entries, the value, and what picking one does. */
export interface PopList<T extends string | number> {
  options: readonly (readonly [T, string])[];
  value: T;
  /** Where the list opens when the value isn't one of the options exactly. */
  near?: T | null;
  onPick: (v: T) => void;
}

/** An open card list's keys, for the box's own fields to try first: true when the key
 *  was the list's (the field leaves it alone). */
export type ListKey = (e: React.KeyboardEvent) => boolean;

/**
 * A field box with a trailing button that opens a picker under it. The picker is ours,
 * not the OS one: WebView2 on Windows and WebKit on the Mac each draw (or don't draw)
 * their own, so the same popup is used on both. Esc and an outside click close it —
 * Esc stops here so it doesn't close the whole alarm window (or, on a card, reach the
 * canvas, which would take the selection away).
 *
 * On a card ("nv") the list is the canvas's: screen-sized at any zoom and turned up where
 * there's no room below (useFitPopup), the button keeps the keys off the canvas while
 * it's open (WebKit doesn't focus a clicked button: Backspace deleted the block), and a
 * pick, Enter, or a second press hands them back (`onDone`), the list closed first. Its
 * keys are the canvas dropdown's (Choice in NodeFields): ↑/↓ move a highlight — on the
 * button, and in the box's fields while the list is open (`children` as a function gets
 * them) — Enter or Space take it, Esc closes the list. Focus gone elsewhere (Tab) closes
 * it too: no key reaches the canvas with a list on screen.
 */
export function Popover<T extends string | number = string>({ className, icon, title, list, render, children, skin = "alarm", boxTitle, onDone }: {
  className: string;
  icon: React.ReactNode;
  title: string;
  /** What opens: a list of options… */
  list?: PopList<T>;
  /** …or anything else (the alarm window's calendar). */
  render?: (close: () => void) => React.ReactNode;
  /** The box's fields; as a function, they get the open list's keys (`ListKey`). */
  children: React.ReactNode | ((listKey: ListKey) => React.ReactNode);
  skin?: PickerSkin;
  /** The box's own tooltip (what's wrong with its value). */
  boxTitle?: string;
  /** After a pick, or the button pressed again to close the list. */
  onDone?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const k = CLS[skin];
  const onCard = skin === "nv";
  const keyed = onCard && !!list;
  // Read by the Esc listener: a card's onDone is a new function on every canvas render.
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  useFitPopup(popRef, open && onCard);

  // The entry the keys are on (a card's list only).
  const [hi, setHiState] = useState(0);
  /** The arrows moved it: Enter in a field takes it — otherwise Enter is the field's (what's typed). */
  const navRef = useRef(false);
  /** Keep it in view — not when the pointer moved it. */
  const revealRef = useRef(false);
  const setHi = (next: number | ((h: number) => number), nav: boolean, reveal: boolean) => {
    navRef.current = nav;
    revealRef.current = reveal;
    setHiState(next);
  };
  const start = list ? listStart(list.options, list.value, list.near) : 0;
  const last = list ? list.options.length - 1 : 0;

  // The value changed under the open list (the hours typed, an undo): the highlight goes with it.
  useEffect(() => { if (open) setHi(start, false, true); }, [start]);

  // Kept in view by scrolling the list alone: scrollIntoView scrolled the canvas too
  // (overflow: hidden scrolls all the same), and every pointer position on it was off.
  // After useFitPopup's effect, which puts the scroll back after measuring.
  useLayoutEffect(() => {
    const pop = popRef.current;
    if (!revealRef.current || !pop) return;
    revealRef.current = false;
    const item = pop.querySelectorAll<HTMLElement>("[role=option]")[hi];
    if (!item) return;
    if (item.offsetTop < pop.scrollTop) pop.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > pop.scrollTop + pop.clientHeight) pop.scrollTop = item.offsetTop + item.offsetHeight - pop.clientHeight;
  }, [hi]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      if (!boxRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // Capture on the document: the button click can leave the focus on <body>, where
    // the modal's own Esc handler never sees the key.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault(); e.stopPropagation(); setOpen(false);
      // On a card, from the button the keys go back to the canvas, as from its dropdown;
      // in a field the caret stays (a second Esc leaves the field).
      const active = document.activeElement;
      if (onCard && !(active instanceof HTMLInputElement && boxRef.current?.contains(active))) doneRef.current?.();
    };
    // On a card, the press itself (as the canvas's other lists): the canvas captures the pointer.
    const down = onCard ? "pointerdown" : "mousedown";
    document.addEventListener(down, onDown, true);
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener(down, onDown, true);
      document.removeEventListener("keydown", onKey, true);
    };
  }, [open, onCard]);

  const show = () => { setHi(start, false, false); setOpen(true); };
  const close = () => { setOpen(false); onDone?.(); };
  const pick = (v: T) => { list?.onPick(v); close(); };

  /** ↑/↓ move the highlight, Enter or Space take it — in a field only once the arrows
   *  moved it (typing undoes that). Enter in a field otherwise closes the list and is
   *  left to the field: it writes what's typed, then hands the keys back. */
  const listKey = (e: React.KeyboardEvent, onButton = false): boolean => {
    if (!keyed || !open || !list) return false;
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) {
      e.preventDefault(); e.stopPropagation();
      setHi((h) => Math.max(0, Math.min(last, h + step)), true, true);
      return true;
    }
    if ((e.key === "Enter" || e.key === " ") && (onButton || navRef.current)) {
      e.preventDefault(); e.stopPropagation();
      pick(list.options[Math.min(hi, last)][0]);
      return true;
    }
    if (e.key === "Enter") setOpen(false);
    else if (e.key.length === 1 || e.key === "Backspace" || e.key === "Delete") navRef.current = false;
    return false;
  };

  return (
    <div
      ref={boxRef}
      className={`${className} ${k.anchor}`}
      title={boxTitle}
      // On a card a press between the boxes (the colon, the padding) puts the caret in the
      // field, as in any text box — otherwise the focus would go to the canvas, where
      // Backspace deletes the block.
      onMouseDown={onCard ? (e) => {
        if ((e.target as Element).closest("input, button")) return;
        e.preventDefault();
        if (!(e.target as Element).closest(".nv-pop") && !boxRef.current?.contains(document.activeElement)) {
          boxRef.current?.querySelector("input")?.focus({ preventScroll: true });
        }
      } : undefined}
      // Tabbed away from: the list goes (the keys are elsewhere now, a card's Delete among them).
      // A focus gone nowhere (WebKit's clicked button, another window) leaves it.
      onBlur={onCard ? (e) => {
        if (open && e.relatedTarget instanceof Node && !boxRef.current?.contains(e.relatedTarget)) setOpen(false);
      } : undefined}
    >
      {typeof children === "function" ? children((e) => listKey(e)) : children}
      <button
        type="button"
        className={`${k.btn} ${open ? k.btnOn : ""}`}
        title={title}
        tabIndex={-1}
        aria-haspopup={onCard ? "listbox" : undefined}
        aria-expanded={onCard ? open : undefined}
        onClick={(e) => {
          if (!onCard) { setOpen((o) => !o); return; }
          if (open) { close(); return; }
          show();
          e.currentTarget.focus({ preventScroll: true });
        }}
        // An open list has the keys, as a system menu does: none reaches the canvas (⌘Z
        // undid under it). Tab is left to move the focus on.
        onKeyDown={keyed ? (e) => { if (!listKey(e, true) && open && e.key !== "Tab") e.stopPropagation(); } : undefined}
      >
        {icon}
      </button>
      {open && (onCard
        // data-esc: App's Focus mode doesn't count this Esc as one of its two. Out of the
        // Tab order: Chromium (WebView2) makes a scrolling box a Tab stop, and Tab from the
        // minutes went into the list instead of on, with the list left open.
        ? (
          <div ref={popRef} className={k.pop} role="listbox" tabIndex={-1} data-esc>
            {list
              ? <OptionList skin={skin} options={list.options} value={list.value} near={list.near} onPick={pick} hi={hi} onHover={(i) => setHi(i, false, false)} />
              : render?.(close)}
          </div>
        )
        : (
          <div className="alarm-pop">
            {list ? <OptionList skin={skin} options={list.options} value={list.value} near={list.near} onPick={pick} /> : render?.(close)}
          </div>
        ))}
    </div>
  );
}

/** A list of options, the current one (or the one nearest it) scrolled into view. */
function OptionList<T extends string | number>({ options, value, near, onPick, skin = "alarm", hi, onHover }: {
  options: readonly (readonly [T, string])[];
  value: T;
  /** Where the list opens when the value isn't one of the options exactly. */
  near?: T | null;
  onPick: (v: T) => void;
  skin?: PickerSkin;
  /** On a card: the entry the keys are on, and the pointer moving onto one (Popover holds it). */
  hi?: number;
  onHover?: (i: number) => void;
}) {
  const k = CLS[skin];
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`.${k.optNear}`) ?? list.querySelector<HTMLElement>(`.${k.optOn}`);
    // What scrolls: the list itself, or on a card the popup round it (as tall as the
    // room the canvas leaves it).
    const box = skin === "nv" ? list.parentElement : list;
    if (el && box) box.scrollTop = el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2;
  }, []);

  return (
    <div ref={listRef} className={k.list}>
      {options.map(([v, label], i) => {
        const cls = [k.opt, v === value ? k.optOn : "", v === near ? k.optNear : ""].filter(Boolean).join(" ");
        const key = v === "" ? "—" : String(v);
        return skin === "alarm" ? (
          <button key={key} type="button" className={cls} onClick={() => onPick(v)}>{label}</button>
        ) : (
          // The press keeps the focus where it is (the field, the button) — the click picks.
          // The pointer takes the highlight only when it moves: the keys scroll the list
          // under a still pointer, which mustn't take it back.
          <div key={key} role="option" aria-selected={v === value} className={`${cls}${i === hi ? " on" : ""}`}
            onMouseMove={(e) => { if (e.movementX || e.movementY) onHover?.(i); }}
            onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(v)}>
            {label}
          </div>
        );
      })}
    </div>
  );
}

interface TimeFieldProps {
  value: string;
  onChange: (v: string) => void;
  skin?: PickerSkin;
  /** No time is a value too (a schedule's "as soon as the app is open"): the boxes can
   *  be left empty, and the list starts with an entry that empties them. */
  optional?: boolean;
  /** What the two boxes show while empty — for a required time, also where its list opens. */
  placeholder?: readonly [string, string];
  /** The value isn't a time (half typed, out of range): the box says so, `title` why. */
  bad?: boolean;
  title?: string;
  /** After a pick or Enter (a card hands the keys back to the canvas). */
  onDone?: () => void;
}

/**
 * A native <input type="time"> follows the OS locale and shows AM/PM on a US
 * system — alarms are 24h everywhere else in the app, so the field is two plain
 * numbers instead. What is typed is held as a draft until the field is left:
 * padding "2" to "02" straight away would fill the two-character field and make
 * the second digit impossible to type.
 */
export const TimeField = forwardRef<HTMLInputElement, TimeFieldProps>(
  ({ value, onChange, skin = "alarm", optional = false, placeholder, bad = false, title, onDone }, ref) => {
    const k = CLS[skin];
    const { h, m } = splitTime(value);
    const [draft, setDraft] = useState<{ h: string; m: string } | null>(null);
    const shown = draft ?? { h, m };
    const minRef = useRef<HTMLInputElement>(null);
    // Moving focus fires blur inside the same keystroke, before React re-renders,
    // so the blur handler would still see the pre-keystroke draft and write the old
    // hours back. The ref is what the handlers actually read.
    const draftRef = useRef<{ h: string; m: string } | null>(null);
    draftRef.current = draft;
    const holder = placeholder ?? (optional ? ["--", "--"] : undefined);

    // Times every 15 minutes; with `optional`, first an entry for no time at all.
    const options: [string, string][] = TIME_SLOTS.map((s) => [s, s]);
    if (optional) options.unshift(["", t("As soon as Voidless is open")]);
    // An empty required time is its placeholder (a reminder's 09:00): the list opens there.
    const near = nearestSlot(value || (!optional && placeholder ? placeholder.join(":") : ""));

    const current = (part: "h" | "m") => draftRef.current?.[part] ?? (part === "h" ? h : m);

    const commit = (part: "h" | "m", raw: string) => {
      // The other half is read through the ref too — it may hold an uncommitted draft.
      const next = part === "h"
        ? joinTime(raw, current("m"), "h", optional)
        : joinTime(current("h"), raw, "m", optional);
      draftRef.current = null;
      setDraft(null);
      if (next !== value) onChange(next);
    };

    const field = (part: "h" | "m", listKey: ListKey, innerRef?: React.Ref<HTMLInputElement>) => (
      <input
        ref={innerRef}
        type="text"
        inputMode="numeric"
        maxLength={2}
        className={k.part}
        value={shown[part]}
        placeholder={holder?.[part === "h" ? 0 : 1]}
        spellCheck={skin === "nv" ? false : undefined}
        onFocus={(e) => {
          const el = e.currentTarget;
          el.select();
          // Moved here by two digits in the hours box, the focus comes inside that keystroke,
          // before React draws what the hours' blur wrote: an empty minutes box turning "00"
          // after this select() put the caret at its end, and the full box took no more
          // digits ("0930" into no time made 09:00). Once drawn, select again. A microtask,
          // not a frame: the next key may come first.
          queueMicrotask(() => { if (document.activeElement === el) el.select(); });
        }}
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, "").slice(0, 2);
          const next = { ...shown, [part]: digits };
          draftRef.current = next;
          setDraft(next);
          // Two digits in the hours box means the user is done with it.
          if (part === "h" && digits.length === 2) minRef.current?.focus();
        }}
        // Left untouched, nothing is written: a pick or Enter that already wrote the time
        // (and handed the focus away) would have the old one written back.
        onBlur={() => { if (draftRef.current) commit(part, current(part)); }}
        onKeyDown={(e) => {
          // A card's open list first: its arrows, and Enter on the entry they moved to.
          if (listKey(e)) return;
          if (e.key === "Enter") { commit(part, current(part)); onDone?.(); return; }
          if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
          e.preventDefault();
          const max = part === "h" ? 24 : 60;
          const step = e.key === "ArrowUp" ? 1 : max - 1;
          commit(part, String(((parseInt(current(part), 10) || 0) + step) % max));
        }}
      />
    );

    return (
      <Popover
        skin={skin}
        className={skin === "alarm" ? "alarm-time" : `nv-time-box${bad ? " nv-input--bad" : ""}`}
        boxTitle={title}
        icon="🕒"
        title={t("Pick a time")}
        onDone={onDone}
        list={{ options, value, near, onPick: (v) => { draftRef.current = null; setDraft(null); if (v !== value) onChange(v); } }}
      >
        {(listKey) => (
          <>
            {field("h", listKey, ref)}
            <span className={k.colon}>:</span>
            {field("m", listKey, minRef)}
          </>
        )}
      </Popover>
    );
  }
);
TimeField.displayName = "TimeField";
