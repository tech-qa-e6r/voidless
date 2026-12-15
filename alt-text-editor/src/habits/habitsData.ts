// Data model + pure logic for .habits files (habit tracker).
// A .habits file is a JSON document:
//   {
//     "habits": [{ "id": 1, "name": "Exercise" }],
//     "nextId": 2,
//     "checks": { "2026-07": { "1": [3, 5, 12] } }   // monthKey → habitId → checked days
//   }

export interface Habit {
  id: number;
  name: string;
}

export interface HabitsData {
  habits: Habit[];
  nextId: number;
  checks: Record<string, Record<string, number[]>>;
}

export const emptyHabitsData = (): HabitsData => ({ habits: [], nextId: 1, checks: {} });

// Throws on unparseable non-empty input so the caller can show the raw text
// instead of mounting an empty tracker that would overwrite the file on save.
export function parseHabits(source: string): HabitsData {
  if (!source.trim()) return emptyHabitsData();
  const raw = JSON.parse(source) as Partial<HabitsData>;
  const habits = Array.isArray(raw.habits)
    ? raw.habits.filter((h): h is Habit => typeof h?.id === "number" && typeof h?.name === "string")
    : [];
  const maxId = habits.reduce((m, h) => Math.max(m, h.id), 0);
  const checks: HabitsData["checks"] = {};
  if (raw.checks && typeof raw.checks === "object") {
    for (const [mk, byHabit] of Object.entries(raw.checks)) {
      if (!byHabit || typeof byHabit !== "object") continue;
      const clean: Record<string, number[]> = {};
      for (const [hid, days] of Object.entries(byHabit)) {
        if (Array.isArray(days)) {
          const nums = [...new Set(days.filter((d) => typeof d === "number" && d >= 1 && d <= 31))].sort((a, b) => a - b);
          if (nums.length) clean[hid] = nums;
        }
      }
      if (Object.keys(clean).length) checks[mk] = clean;
    }
  }
  return {
    habits,
    nextId: typeof raw.nextId === "number" && raw.nextId > maxId ? raw.nextId : maxId + 1,
    checks,
  };
}

export function serializeHabits(data: HabitsData): string {
  return JSON.stringify(data, null, 2);
}

// "2026-07" for July 2026. month0 is 0-based (JS Date convention).
export const monthKey = (year: number, month0: number): string =>
  `${year}-${String(month0 + 1).padStart(2, "0")}`;

export const daysInMonth = (year: number, month0: number): number =>
  new Date(year, month0 + 1, 0).getDate();

export function isChecked(data: HabitsData, mk: string, habitId: number, day: number): boolean {
  return data.checks[mk]?.[String(habitId)]?.includes(day) ?? false;
}

export function toggleDay(data: HabitsData, mk: string, habitId: number, day: number): HabitsData {
  const key = String(habitId);
  const month = { ...(data.checks[mk] ?? {}) };
  const days = month[key] ?? [];
  const next = days.includes(day)
    ? days.filter((d) => d !== day)
    : [...days, day].sort((a, b) => a - b);
  if (next.length) month[key] = next;
  else delete month[key];
  const checks = { ...data.checks };
  if (Object.keys(month).length) checks[mk] = month;
  else delete checks[mk];
  return { ...data, checks };
}

export function addHabit(data: HabitsData, name: string): HabitsData {
  const trimmed = name.trim();
  if (!trimmed) return data;
  return {
    ...data,
    habits: [...data.habits, { id: data.nextId, name: trimmed }],
    nextId: data.nextId + 1,
  };
}

export function renameHabit(data: HabitsData, habitId: number, name: string): HabitsData {
  const trimmed = name.trim();
  if (!trimmed) return data;
  return {
    ...data,
    habits: data.habits.map((h) => (h.id === habitId ? { ...h, name: trimmed } : h)),
  };
}

// Removes the habit and all its checks (history is gone — caller confirms).
export function removeHabit(data: HabitsData, habitId: number): HabitsData {
  const key = String(habitId);
  const checks: HabitsData["checks"] = {};
  for (const [mk, byHabit] of Object.entries(data.checks)) {
    const rest = Object.fromEntries(Object.entries(byHabit).filter(([hid]) => hid !== key));
    if (Object.keys(rest).length) checks[mk] = rest;
  }
  return { ...data, habits: data.habits.filter((h) => h.id !== habitId), checks };
}

// Completion ratio 0..1 for one habit in one month.
export function monthRatio(data: HabitsData, mk: string, habitId: number, days: number): number {
  if (days <= 0) return 0;
  const checked = data.checks[mk]?.[String(habitId)]?.length ?? 0;
  return Math.min(1, checked / days);
}

// Ratio 0..1 for one habit over a whole year (checked days / days in year).
export function yearRatio(data: HabitsData, year: number, habitId: number): number {
  let checked = 0;
  let total = 0;
  for (let m = 0; m < 12; m++) {
    checked += data.checks[monthKey(year, m)]?.[String(habitId)]?.length ?? 0;
    total += daysInMonth(year, m);
  }
  return total ? Math.min(1, checked / total) : 0;
}

// SVG path for a pie sector: circle segment from angle a0 to a1 (radians,
// 0 = 12 o'clock, clockwise), radius r around (cx, cy).
export function sectorPath(cx: number, cy: number, r: number, a0: number, a1: number): string {
  const x = (a: number) => cx + r * Math.sin(a);
  const y = (a: number) => cy - r * Math.cos(a);
  const large = a1 - a0 > Math.PI ? 1 : 0;
  return `M ${cx} ${cy} L ${x(a0).toFixed(3)} ${y(a0).toFixed(3)} A ${r} ${r} 0 ${large} 1 ${x(a1).toFixed(3)} ${y(a1).toFixed(3)} Z`;
}

// Stable per-habit palette (by id, not list position, so colors survive reorder).
export const HABIT_COLORS = [
  "#e0a458", "#7fb069", "#6494aa", "#c17c74",
  "#9d8cd6", "#d4b483", "#5fa8a0", "#c86b98",
];

export const habitColor = (habitId: number): string =>
  HABIT_COLORS[Math.abs(habitId) % HABIT_COLORS.length];
