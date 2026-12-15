import React from "react";
import { ask } from "../dialogs";
import { getLang, monthName, t } from "../i18n";
import "./habits.css";
import {
  HabitsData,
  parseHabits,
  serializeHabits,
  monthKey,
  daysInMonth,
  isChecked,
  toggleDay,
  addHabit,
  renameHabit,
  removeHabit,
  monthRatio,
  yearRatio,
  sectorPath,
  habitColor,
} from "./habitsData";

const MONTH_INDEXES = Array.from({ length: 12 }, (_, i) => i);

interface HabitsViewProps {
  path: string;
  content: string;
  onSave: (content: string) => void;
}

// Radial chart: one sector per habit, fill radius ∝ completion ratio.
function HabitsChart({ ratios, size = 220 }: { ratios: { id: number; name: string; ratio: number }[]; size?: number }) {
  const c = size / 2;
  const rOuter = c - 6;
  const rHole = rOuter * 0.22;
  const n = ratios.length;
  const overall = n ? ratios.reduce((s, r) => s + r.ratio, 0) / n : 0;
  const step = (2 * Math.PI) / Math.max(1, n);
  const GAP = n > 1 ? 0.03 : 0; // radians between sectors
  return (
    <svg className="habits-chart" width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
      <circle cx={c} cy={c} r={rOuter} className="habits-chart-outline" />
      {ratios.map((r, i) => {
        const a0 = i * step + GAP;
        const a1 = (i + 1) * step - GAP;
        // Ring is a donut (hole at rHole), not a full disc from center — so the fill
        // area between rHole and rr must be a `ratio` fraction of the WHOLE ring area
        // (rHole..rOuter), not of the outer disc. Solving π(rr²-rHole²) = ratio·π(rOuter²-rHole²)
        // for rr gives the formula below — this is what makes 3% look like ~3% of the ring.
        const rr = r.ratio > 0 ? Math.sqrt(rHole * rHole + r.ratio * (rOuter * rOuter - rHole * rHole)) : 0;
        return (
          <g key={r.id}>
            <path d={sectorPath(c, c, rOuter, a0, a1)} className="habits-sector-bg" />
            {rr > 0 && (
              <path d={sectorPath(c, c, rr, a0, a1)} fill={habitColor(r.id)} className="habits-sector-fill">
                <title>{`${r.name} — ${Math.round(r.ratio * 100)}%`}</title>
              </path>
            )}
          </g>
        );
      })}
      <circle cx={c} cy={c} r={rHole} className="habits-chart-hole" />
      <text x={c} y={c} className="habits-chart-total" dominantBaseline="central" textAnchor="middle">
        {Math.round(overall * 100)}%
      </text>
    </svg>
  );
}

export function HabitsView({ path, content, onSave }: HabitsViewProps) {
  const now = new Date();
  const [year, setYear] = React.useState(now.getFullYear());
  const [month0, setMonth0] = React.useState(now.getMonth());
  const [mode, setMode] = React.useState<"month" | "year">("month");
  const [newName, setNewName] = React.useState("");
  const [editingId, setEditingId] = React.useState<number | null>(null);
  const [editValue, setEditValue] = React.useState("");

  const [data, setData] = React.useState<HabitsData | null>(() => {
    try { return parseHabits(content); } catch { return null; }
  });
  // The file changed on disk (the other computer's ticks, synced in): the view takes it,
  // or the next tick here would write the old state over them. Our own writes come back
  // as this same prop and are skipped — re-read, quick ticks would roll back.
  const ownTextRef = React.useRef(content);
  React.useEffect(() => {
    if (content === ownTextRef.current) return;
    ownTextRef.current = content;
    try { setData(parseHabits(content)); } catch { setData(null); }
  }, [content]);

  // Corrupted JSON: show the raw text read-only instead of clobbering the file.
  if (data === null) {
    return (
      <div className="habits-view">
        <div className="habits-error">
          ⚠ {t("Couldn't parse the tracker file (broken JSON). Editing disabled to avoid losing data.")}
          <pre>{content}</pre>
        </div>
      </div>
    );
  }

  const apply = (next: HabitsData) => {
    setData(next);
    const text = serializeHabits(next);
    ownTextRef.current = text;
    onSave(text);
  };

  const mk = monthKey(year, month0);
  const days = daysInMonth(year, month0);
  const today = new Date();
  const isThisMonth = today.getFullYear() === year && today.getMonth() === month0;

  const prevMonth = () => {
    if (mode === "year") { setYear(year - 1); return; }
    if (month0 === 0) { setYear(year - 1); setMonth0(11); } else setMonth0(month0 - 1);
  };
  const nextMonth = () => {
    if (mode === "year") { setYear(year + 1); return; }
    if (month0 === 11) { setYear(year + 1); setMonth0(0); } else setMonth0(month0 + 1);
  };
  const goToday = () => { setYear(today.getFullYear()); setMonth0(today.getMonth()); setMode("month"); };

  const ratios = data.habits.map((h) => ({
    id: h.id,
    name: h.name,
    ratio: mode === "month" ? monthRatio(data, mk, h.id, days) : yearRatio(data, year, h.id),
  }));

  const submitAdd = () => {
    if (!newName.trim()) return;
    apply(addHabit(data, newName));
    setNewName("");
  };

  const startEdit = (id: number, name: string) => { setEditingId(id); setEditValue(name); };
  const submitEdit = () => {
    if (editingId !== null) apply(renameHabit(data, editingId, editValue));
    setEditingId(null);
  };

  const nameCell = (h: { id: number; name: string }) => (
    <div className="habits-name" title={h.name}>
      <span className="habits-dot" style={{ background: habitColor(h.id) }} />
      {editingId === h.id ? (
        <input
          className="habits-name-input"
          value={editValue}
          autoFocus
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={submitEdit}
          onKeyDown={(e) => {
            // The Enter that picks an IME candidate is the IME's: WebKit sends it with
            // isComposing already false, hence keyCode 229 too.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") submitEdit();
            if (e.key === "Escape") setEditingId(null);
          }}
        />
      ) : (
        <span className="habits-name-label" onDoubleClick={() => startEdit(h.id, h.name)}>{h.name}</span>
      )}
      <button
        className="habits-del"
        title={t("Delete habit (with full history)")}
        onClick={async () => {
          if (await ask(t("Delete \"{name}\" and all its check history?", { name: h.name }), { title: t("Habits"), kind: "warning" })) {
            apply(removeHabit(data, h.id));
          }
        }}
      >×</button>
    </div>
  );

  return (
    <div className="habits-view" data-path={path}>
      <div className="habits-toolbar">
        <button className="habits-nav-btn" onClick={prevMonth} title={mode === "year" ? t("Previous year") : t("Previous month")}>‹</button>
        <span className="habits-title">{mode === "month" ? `${monthName(month0)} ${year}` : year}</span>
        <button className="habits-nav-btn" onClick={nextMonth} title={mode === "year" ? t("Next year") : t("Next month")}>›</button>
        <button className="habits-today-btn" onClick={goToday}>{t("Today")}</button>
        <div className="habits-mode">
          <button className={mode === "month" ? "active" : ""} onClick={() => setMode("month")}>{t("Month")}</button>
          <button className={mode === "year" ? "active" : ""} onClick={() => setMode("year")}>{t("Year")}</button>
        </div>
      </div>

      <div className="habits-body">
        <div className="habits-chart-panel">
          <HabitsChart ratios={ratios} />
          <div className="habits-legend">
            {ratios.map((r) => (
              <div key={r.id} className="habits-legend-item" title={r.name}>
                <span className="habits-dot" style={{ background: habitColor(r.id) }} />
                <span className="habits-legend-name">{r.name}</span>
                <span className="habits-legend-pct">{Math.round(r.ratio * 100)}%</span>
              </div>
            ))}
            {ratios.length === 0 && <div className="habits-empty-hint">{t("Add your first habit →")}</div>}
          </div>
        </div>

        <div className="habits-grid-panel">
          {mode === "month" ? (
            <div className="habits-grid" style={{ gridTemplateColumns: `minmax(120px, 180px) repeat(${days}, 22px)` }}>
              <div className="habits-corner" />
              {Array.from({ length: days }, (_, i) => (
                <div key={i} className={`habits-day-head${isThisMonth && i + 1 === today.getDate() ? " today" : ""}`}>
                  {i + 1}
                </div>
              ))}
              {data.habits.map((h) => (
                <React.Fragment key={h.id}>
                  {nameCell(h)}
                  {Array.from({ length: days }, (_, i) => {
                    const day = i + 1;
                    const on = isChecked(data, mk, h.id, day);
                    return (
                      <button
                        key={day}
                        className={`habits-cell${on ? " on" : ""}${isThisMonth && day === today.getDate() ? " today" : ""}`}
                        style={on ? { background: habitColor(h.id) } : undefined}
                        title={`${h.name} — ${new Intl.DateTimeFormat(getLang(), { day: "numeric", month: "short" }).format(new Date(year, month0, day))}`}
                        onClick={() => apply(toggleDay(data, mk, h.id, day))}
                      />
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
          ) : (
            <div className="habits-grid habits-grid-year" style={{ gridTemplateColumns: `minmax(120px, 180px) repeat(12, 44px)` }}>
              <div className="habits-corner" />
              {MONTH_INDEXES.map((i) => (
                <button
                  key={i}
                  className={`habits-day-head habits-month-head${today.getFullYear() === year && i === today.getMonth() ? " today" : ""}`}
                  title={t("Open {month}", { month: monthName(i) })}
                  onClick={() => { setMonth0(i); setMode("month"); }}
                >
                  {monthName(i, "short")}
                </button>
              ))}
              {data.habits.map((h) => (
                <React.Fragment key={h.id}>
                  {nameCell(h)}
                  {Array.from({ length: 12 }, (_, m) => {
                    const ratio = monthRatio(data, monthKey(year, m), h.id, daysInMonth(year, m));
                    return (
                      <button
                        key={m}
                        className="habits-cell habits-cell-month"
                        style={ratio > 0 ? { background: habitColor(h.id), opacity: 0.25 + ratio * 0.75 } : undefined}
                        title={`${h.name} — ${monthName(m)}: ${Math.round(ratio * 100)}%`}
                        onClick={() => { setMonth0(m); setMode("month"); }}
                      >
                        {ratio > 0 ? Math.round(ratio * 100) : ""}
                      </button>
                    );
                  })}
                </React.Fragment>
              ))}
            </div>
          )}

          <div className="habits-add">
            <input
              value={newName}
              placeholder={t("+ new habit")}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !(e.nativeEvent.isComposing || e.keyCode === 229)) submitAdd(); }}
            />
            {newName.trim() && <button onClick={submitAdd}>{t("Add")}</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
