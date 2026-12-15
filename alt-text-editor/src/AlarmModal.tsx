// ── Alarm editor: the single place where an alarm is created or changed ──
// The chip in the text is read-only on purpose, so everything (date, time,
// repeat rule, deletion) happens here.

import { useEffect, useRef, useState } from "react";
import { WEEKDAYS, DEFAULT_DURATION_MIN, MAX_DURATION_MIN, type AlarmSpec, type Repeat, type Weekday, toDateStr } from "./alarms";
import "./alarmModal.css";
import { monthName, t, tk } from "./i18n";
import { Popover, TimeField } from "./pickers";

const DAY_LABELS: Record<Weekday, string> = {
  mo: tk("Mon"), tu: tk("Tue"), we: tk("Wed"), th: tk("Thu"), fr: tk("Fri"), sa: tk("Sat"), su: tk("Sun"),
};

type Mode = Repeat["kind"];

interface Props {
  /** null → creating a new alarm */
  initial: AlarmSpec | null;
  onSave: (spec: AlarmSpec) => void;
  onDelete?: () => void;
  onClose: () => void;
}

/** Default for a brand-new alarm: the next round hour, today. */
function defaultSpec(): AlarmSpec {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return { date: toDateStr(d), time: `${String(d.getHours()).padStart(2, "0")}:00`, repeat: { kind: "once" } };
}

export function AlarmModal({ initial, onSave, onDelete, onClose }: Props) {
  const base = initial ?? defaultSpec();
  const [date, setDate] = useState(base.date);
  const [time, setTime] = useState(base.time);
  const [mode, setMode] = useState<Mode>(base.repeat.kind);
  const [days, setDays] = useState<Weekday[]>(
    base.repeat.kind === "weekly" ? base.repeat.days : [todayWeekday()]
  );
  const [duration, setDuration] = useState(base.durationMin ?? DEFAULT_DURATION_MIN);
  const timeRef = useRef<HTMLInputElement>(null);
  // The fields write what's typed on the Enter that also saves (the hours typed, then
  // Enter): their onChange is a state update React applies after this keydown, so save()
  // read the time and date from before it — "14", "37", Enter saved 14:00. What they
  // wrote is kept here at once; a render brings it in step with the state again.
  const latest = useRef({ date, time });
  latest.current = { date, time };
  const changeDate = (v: string) => { latest.current = { ...latest.current, date: v }; setDate(v); };
  const changeTime = (v: string) => { latest.current = { ...latest.current, time: v }; setTime(v); };

  useEffect(() => { timeRef.current?.focus(); }, []);

  const shift = (deltaDays: number) => {
    const d = new Date(`${date}T00:00:00`);
    d.setDate(d.getDate() + deltaDays);
    setDate(toDateStr(d));
  };

  const buildRepeat = (): Repeat =>
    mode === "weekly" ? { kind: "weekly", days: [...days].sort(byWeekOrder) } : { kind: mode } as Repeat;

  const save = () => {
    const { date, time } = latest.current;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{1,2}:\d{2}$/.test(time)) return;
    if (mode === "weekly" && days.length === 0) return;
    const minutes = Math.min(MAX_DURATION_MIN, Math.max(1, Math.round(duration) || DEFAULT_DURATION_MIN));
    onSave({ date, time, repeat: buildRepeat(), durationMin: minutes });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") onClose();
    // Enter saves, as a dialog's main button does; on a focused button it presses that
    // button instead, and mid-composition (an IME) it's the IME's.
    const onButton = (e.target as HTMLElement).tagName === "BUTTON";
    if (e.key === "Enter" && !e.nativeEvent.isComposing && (!onButton || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      save();
    }
  };

  return (
    <div className="alarm-overlay" onMouseDown={onClose}>
      {/* tabIndex: a click on a blank part keeps the focus in here (it went to the page, and
          then Esc and ⌘W, heard on this div, didn't close the window). */}
      <div className="alarm-modal" tabIndex={-1} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="alarm-modal-head">
          <span className="alarm-modal-title">{initial ? t("Edit alarm") : t("New alarm")}</span>
          <button className="alarm-modal-close" onClick={onClose} title={t("Close")}>✕</button>
        </div>

        <div className="alarm-modal-body">
          <div className="alarm-field">
            <label className="alarm-label">{t("When")}</label>
            <div className="alarm-row">
              <DateField value={date} onChange={changeDate} />
              <TimeField ref={timeRef} value={time} onChange={changeTime} />
            </div>
            <div className="alarm-row alarm-row--quick">
              <button className="alarm-quick" onClick={() => setDate(toDateStr(new Date()))}>{t("Today")}</button>
              <button className="alarm-quick" onClick={() => { const d = new Date(); d.setDate(d.getDate() + 1); setDate(toDateStr(d)); }}>{t("Tomorrow")}</button>
              <button className="alarm-quick" onClick={() => shift(7)}>{t("+1 week")}</button>
            </div>
          </div>

          <div className="alarm-field">
            <label className="alarm-label">{t("Length in the calendar")}</label>
            <div className="alarm-row">
              {[15, 30, 60, 120].map((m) => (
                <button
                  key={m}
                  className={`alarm-quick ${duration === m ? "alarm-mode--on" : ""}`}
                  onClick={() => setDuration(m)}
                >
                  {m < 60 ? t("{m} min", { m }) : t("{h} h", { h: m / 60 })}
                </button>
              ))}
              <input
                type="number"
                className="alarm-input alarm-input--dur"
                min={1}
                max={MAX_DURATION_MIN}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
              />
              <span className="alarm-unit">{t("min")}</span>
            </div>
          </div>

          <div className="alarm-field">
            <label className="alarm-label">{t("Repeat")}</label>
            <div className="alarm-modes">
              {(["once", "daily", "weekly", "monthly"] as Mode[]).map((m) => (
                <button
                  key={m}
                  className={`alarm-mode ${mode === m ? "alarm-mode--on" : ""}`}
                  onClick={() => setMode(m)}
                >
                  {{ once: t("Once"), daily: t("Daily"), weekly: t("Weekly"), monthly: t("Monthly") }[m]}
                </button>
              ))}
            </div>
            {mode === "weekly" && (
              <div className="alarm-days">
                {WEEKDAYS.map((w) => (
                  <button
                    key={w}
                    className={`alarm-day ${days.includes(w) ? "alarm-day--on" : ""}`}
                    onClick={() => setDays((prev) => prev.includes(w) ? prev.filter((x) => x !== w) : [...prev, w])}
                  >
                    {t(DAY_LABELS[w])}
                  </button>
                ))}
              </div>
            )}
            {mode === "monthly" && (
              <div className="alarm-hint">{t("Every month on day {day}. Months without that day are skipped.", { day: Number(date.slice(8, 10)) })}</div>
            )}
            {mode === "weekly" && days.length === 0 && (
              <div className="alarm-hint alarm-hint--warn">{t("Pick at least one day.")}</div>
            )}
          </div>
        </div>

        <div className="alarm-modal-foot">
          {onDelete && <button className="alarm-btn alarm-btn--danger" onClick={onDelete}>{t("Delete")}</button>}
          <span className="alarm-foot-spacer" />
          <button className="alarm-btn" onClick={onClose}>{t("Cancel")}</button>
          <button className="alarm-btn alarm-btn--primary" onClick={save}>{t("Save")}</button>
        </div>
      </div>
    </div>
  );
}

type DatePart = "d" | "m" | "y";

/**
 * A native <input type="date"> is laid out by the OS locale: an en-US Mac writes
 * MM/DD/YYYY, and neither `lang` nor the region override moves it — WebKit reads the
 * system language, not the page. Dates are day-first everywhere else in the app (the
 * alarm token itself is DD.MM.YYYY), so the field is three plain numbers, the same
 * shape as the time field (pickers.tsx), holding a draft until the box is left.
 */
function DateField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [y, m, d] = value.split("-");
  const [draft, setDraft] = useState<Record<DatePart, string> | null>(null);
  const shown = draft ?? { d, m, y };
  const monthRef = useRef<HTMLInputElement>(null);
  const yearRef = useRef<HTMLInputElement>(null);
  // Same reason as the time field: focus moves before React re-renders, so the blur
  // handler reads the draft through a ref rather than the rendered state.
  const draftRef = useRef<Record<DatePart, string> | null>(null);
  draftRef.current = draft;

  const current = (part: DatePart) => draftRef.current?.[part] ?? { d, m, y }[part];

  /** Last day of that month, so 31.01 stays a real date when the month becomes 02. */
  const daysIn = (year: number, month: number) => new Date(year, month, 0).getDate();
  const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

  const commit = (part: DatePart, raw: string) => {
    const parts = { d: current("d"), m: current("m"), y: current("y") };
    parts[part] = raw;
    // A half-typed year ("202") keeps the year that was already there.
    const year = /^\d{4}$/.test(parts.y) ? Number(parts.y) : Number(y);
    const month = clamp(parseInt(parts.m, 10) || 1, 1, 12);
    const day = clamp(parseInt(parts.d, 10) || 1, 1, daysIn(year, month));
    draftRef.current = null;
    setDraft(null);
    onChange(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
  };

  const field = (part: DatePart, len: number, own?: React.RefObject<HTMLInputElement | null>, next?: React.RefObject<HTMLInputElement | null>) => (
    <input
      ref={own}
      type="text"
      inputMode="numeric"
      maxLength={len}
      className={`alarm-date-part ${len === 4 ? "alarm-date-part--year" : ""}`}
      value={shown[part]}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => {
        const digits = e.target.value.replace(/\D/g, "").slice(0, len);
        const parts = { ...shown };
        parts[part] = digits;
        draftRef.current = parts;
        setDraft(parts);
        // A full box means the user is done with it.
        if (digits.length === len) next?.current?.focus();
      }}
      onBlur={() => commit(part, current(part))}
      onKeyDown={(e) => {
        if (e.key === "Enter") { commit(part, current(part)); return; }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        commit(part, String((parseInt(current(part), 10) || 0) + (e.key === "ArrowUp" ? 1 : -1)));
      }}
    />
  );

  return (
    <Popover
      className="alarm-date"
      icon="📅"
      title={t("Pick a date")}
      render={(close) => <MonthCalendar value={value} onPick={(v) => { onChange(v); close(); }} />}
    >
      {field("d", 2, undefined, monthRef)}
      <span className="alarm-date-sep">/</span>
      {field("m", 2, monthRef, yearRef)}
      <span className="alarm-date-sep">/</span>
      {field("y", 4, yearRef)}
    </Popover>
  );
}

/** Monday-first month grid; ‹ › flip months, a click picks the day. */
function MonthCalendar({ value, onPick }: { value: string; onPick: (v: string) => void }) {
  const [vy, vm] = value.split("-").map(Number);
  const [view, setView] = useState({ y: vy, m: vm - 1 }); // m is 0-based here
  const today = toDateStr(new Date());

  const first = new Date(view.y, view.m, 1);
  const lead = (first.getDay() + 6) % 7; // blanks before the 1st, Monday-first
  const count = new Date(view.y, view.m + 1, 0).getDate();
  const cells: (number | null)[] = [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];

  const flip = (delta: number) => setView(({ y, m }) => {
    const d = new Date(y, m + delta, 1);
    return { y: d.getFullYear(), m: d.getMonth() };
  });

  return (
    <div className="alarm-cal">
      <div className="alarm-cal-head">
        <button type="button" className="alarm-cal-nav" onClick={() => flip(-1)}>‹</button>
        <span className="alarm-cal-title">{monthName(view.m)} {view.y}</span>
        <button type="button" className="alarm-cal-nav" onClick={() => flip(1)}>›</button>
      </div>
      <div className="alarm-cal-grid">
        {WEEKDAYS.map((w) => <span key={w} className="alarm-cal-wd">{t(DAY_LABELS[w]).slice(0, 2)}</span>)}
        {cells.map((day, i) => {
          if (day === null) return <span key={`b${i}`} />;
          const str = toDateStr(new Date(view.y, view.m, day));
          return (
            <button
              key={str}
              type="button"
              className={`alarm-cal-day ${str === value ? "alarm-cal-day--on" : ""} ${str === today ? "alarm-cal-day--today" : ""}`}
              onClick={() => onPick(str)}
            >
              {day}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function todayWeekday(): Weekday {
  // getDay(): 0=Sun; WEEKDAYS is Monday-first.
  return WEEKDAYS[(new Date().getDay() + 6) % 7];
}

function byWeekOrder(a: Weekday, b: Weekday): number {
  return WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b);
}
