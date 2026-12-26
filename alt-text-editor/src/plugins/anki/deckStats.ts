// Pure stats for the trainer. History stats (streak/retention/ratings/heatmap)
// come from our own review log — the SR `.md` format stores only the current
// schedule, not past events. Schedule stats (intervals/difficulty/difficult
// cards) are derived from the cards' current FSRS state. The log is written only
// by this app, so history reflects reviews done in Voidless, not in Obsidian.

import { ReviewItem } from "./review";

/** One logged review event (rating index 0=Again,1=Hard,2=Good,3=Easy). */
export interface LogEntry {
  ts: string;
  rating: number;
  deckPath: string;
  front: string;
  dir: number;
}

/** Local-time YYYY-MM-DD key for day bucketing. */
export function dayKey(ts: string | Date): string {
  const d = typeof ts === "string" ? new Date(ts) : ts;
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function reviewsByDay(log: LogEntry[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const e of log) m.set(dayKey(e.ts), (m.get(dayKey(e.ts)) ?? 0) + 1);
  return m;
}

export function currentStreak(log: LogEntry[], now: Date = new Date()): number {
  const byDay = reviewsByDay(log);
  let streak = 0;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  // Today not counted as a break if empty; start from today and walk back.
  if (!byDay.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (byDay.has(dayKey(d))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

export function retention(log: LogEntry[]): { total: number; passed: number; rate: number } {
  const total = log.length;
  const passed = log.filter((e) => e.rating >= 1).length; // Again = lapse
  return { total, passed, rate: total ? passed / total : 0 };
}

/** Counts per rating: [Again, Hard, Good, Easy]. */
export function ratingCounts(log: LogEntry[]): [number, number, number, number] {
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (const e of log) if (e.rating >= 0 && e.rating <= 3) out[e.rating]++;
  return out;
}

export function reviewsToday(log: LogEntry[], now: Date = new Date()): number {
  const k = dayKey(now);
  return log.filter((e) => dayKey(e.ts) === k).length;
}

export interface Bin { label: string; count: number; }

/** Distribution of current intervals across review items (new = no schedule). */
export function intervalBins(items: ReviewItem[]): Bin[] {
  const bins: Bin[] = [
    { label: "New", count: 0 },
    { label: "1d", count: 0 },
    { label: "2–6d", count: 0 },
    { label: "1–4w", count: 0 },
    { label: ">30d", count: 0 },
  ];
  for (const it of items) {
    const iv = it.schedule?.interval;
    if (iv == null || it.schedule == null) bins[0].count++;
    else if (iv <= 1) bins[1].count++;
    else if (iv <= 6) bins[2].count++;
    else if (iv <= 30) bins[3].count++;
    else bins[4].count++;
  }
  return bins;
}

/** Distribution of FSRS difficulty (1 easy … 10 hard) across review items. */
export function difficultyBins(items: ReviewItem[]): Bin[] {
  const bins: Bin[] = [
    { label: "easy", count: 0 },
    { label: "mid", count: 0 },
    { label: "hard", count: 0 },
    { label: "max", count: 0 },
  ];
  for (const it of items) {
    const d = it.schedule?.difficulty;
    if (d == null) continue;
    if (d < 3.5) bins[0].count++;
    else if (d < 6) bins[1].count++;
    else if (d < 8.5) bins[2].count++;
    else bins[3].count++;
  }
  return bins;
}

export interface Problem { front: string; back: string; lapses: number; }

/** Cards with the most lapses (FSRS), worst first. One entry per note-block. */
export function difficultCards(items: ReviewItem[], limit = 8): Problem[] {
  const byCard = new Map<string, Problem>();
  for (const it of items) {
    const lapses = it.schedule?.lapses ?? 0;
    if (lapses <= 0) continue;
    const key = `${it.deckPath}:${it.card.front}`;
    const prev = byCard.get(key);
    if (!prev || lapses > prev.lapses) {
      byCard.set(key, { front: it.card.front, back: it.card.back, lapses });
    }
  }
  return [...byCard.values()].sort((a, b) => b.lapses - a.lapses).slice(0, limit);
}
