// ── Alarms: "@⏰[YYYY-MM-DD HH:MM]" with an optional repeat rule ──
// Pure parsing / scheduling logic. The chip widget lives in livePreview.ts, the
// editor modal in AlarmModal.tsx, the firing loop in useAlarms.ts.
//
// The token is a single atomic unit on purpose: it is written and rewritten by
// the modal, never edited by hand, so the format optimises for unambiguous
// parsing rather than for typing it out.

import { t, tk } from "./i18n";
import { conflictOriginalName } from "./conflictCopies";

export const WEEKDAYS = ["mo", "tu", "we", "th", "fr", "sa", "su"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

export type Repeat =
  | { kind: "once" }
  | { kind: "daily" }
  | { kind: "weekly"; days: Weekday[] }
  | { kind: "monthly" };

export interface AlarmSpec {
  /** Anchor date — the first occurrence, and for monthly the day of month */
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  repeat: Repeat;
  /** How long the calendar event lasts, minutes. Omitted means DEFAULT_DURATION_MIN. */
  durationMin?: number;
}

/** Long enough to be visible in a day view, short enough not to block the calendar. */
export const DEFAULT_DURATION_MIN = 15;
export const MAX_DURATION_MIN = 24 * 60;

export interface Alarm {
  path: string;
  /** 1-based line number (for context, not identity) */
  line: number;
  /** The occurrence this alarm is currently waiting on, ms epoch */
  time: number;
  /** The line text without the alarm token — notification body */
  text: string;
  /** Identity of one occurrence — the fired-registry key */
  key: string;
  /** Identity of the alarm itself, stable across occurrences (calendar events) */
  seriesKey: string;
  spec: AlarmSpec;
}

/** Matches the current format and the legacy "@⏰ [DD.MM[.YYYY] ]HH:MM" one. The body
 *  stops at the next "[" and is at most 200 long (a token is ~50): when it ran over "[",
 *  every "@⏰[" with no "]" after it read the line to its end — a crafted note of
 *  "@⏰[@⏰[…" held up every alarm check, and a body is never valid with a "[" in it. */
const TOKEN_RE = /@⏰(?:\[([^[\]\n]{0,200})\]|\s*(?:(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s+)?(\d{1,2}):(\d{2}))/g;

const pad = (n: number) => String(n).padStart(2, "0");

export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function formatAlarmToken(spec: AlarmSpec): string {
  const r = spec.repeat;
  const repeat =
    r.kind === "once" ? ""
    : r.kind === "weekly" ? ` weekly:${r.days.join(",")}`
    : ` ${r.kind}`;
  // The default is left out so the common token stays short.
  const duration =
    spec.durationMin && spec.durationMin !== DEFAULT_DURATION_MIN ? ` ${spec.durationMin}m` : "";
  return `@⏰[${spec.date} ${spec.time}${repeat}${duration}]`;
}

/** Parse the inside of "@⏰[...]". Returns null when it is not a valid spec. */
export function parseAlarmBody(body: string): AlarmSpec | null {
  const parts = body.trim().split(/\s+/);
  const m = `${parts[0] ?? ""} ${parts[1] ?? ""}`.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const hour = parseInt(h, 10);
  const min = parseInt(mi, 10);
  const month = parseInt(mo, 10);
  const day = parseInt(d, 10);
  if (hour > 23 || min > 59 || month < 1 || month > 12 || day < 1 || day > 31) return null;

  // Everything after date and time is a flag, in any order: the repeat rule and
  // the duration. Unknown flags invalidate the token rather than being ignored —
  // silently dropping part of an alarm is worse than showing it as raw text.
  let repeat: Repeat = { kind: "once" };
  let durationMin: number | undefined;
  for (const flag of parts.slice(2)) {
    if (flag === "daily" || flag === "monthly") { repeat = { kind: flag }; continue; }
    if (flag.startsWith("weekly:")) {
      const days = flag.slice(7).split(",").filter((x): x is Weekday => (WEEKDAYS as readonly string[]).includes(x));
      // A weekly rule with no valid day would never fire — treat it as malformed.
      if (days.length === 0) return null;
      repeat = { kind: "weekly", days };
      continue;
    }
    const dur = flag.match(/^(\d{1,4})m$/);
    if (dur) {
      const value = parseInt(dur[1], 10);
      if (value < 1 || value > MAX_DURATION_MIN) return null;
      durationMin = value;
      continue;
    }
    return null;
  }

  const spec: AlarmSpec = { date: `${y}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(min)}`, repeat };
  if (durationMin !== undefined) spec.durationMin = durationMin;
  return spec;
}

function specFromLegacy(dayStr: string | undefined, monthStr: string | undefined, yearStr: string | undefined,
                        hourStr: string, minStr: string, now: Date): AlarmSpec | null {
  const hour = parseInt(hourStr, 10);
  const min = parseInt(minStr, 10);
  if (hour > 23 || min > 59) return null;
  const day = dayStr ? parseInt(dayStr, 10) : now.getDate();
  const month = monthStr ? parseInt(monthStr, 10) - 1 : now.getMonth();
  const year = yearStr ? parseInt(yearStr, 10) : now.getFullYear();
  const d = new Date(year, month, day, hour, min, 0, 0);
  // Reject invalid dates like 32.13 (Date would silently roll them over)
  if (d.getDate() !== day || d.getMonth() !== month) return null;
  return { date: toDateStr(d), time: `${pad(hour)}:${pad(min)}`, repeat: { kind: "once" } };
}

export interface AlarmToken {
  /** Character offset of "@" within the searched text */
  index: number;
  raw: string;
  spec: AlarmSpec;
  /** True when written in the pre-modal format — rewritten on the next save */
  legacy: boolean;
}

/** Every alarm token in a string, in document order. */
export function findAlarmTokens(text: string, now: Date = new Date()): AlarmToken[] {
  const out: AlarmToken[] = [];
  TOKEN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TOKEN_RE.exec(text)) !== null) {
    const [raw, body, d, mo, y, h, mi] = m;
    const spec = body !== undefined ? parseAlarmBody(body) : specFromLegacy(d, mo, y, h, mi, now);
    if (!spec) continue;
    out.push({ index: m.index, raw, spec, legacy: body === undefined });
  }
  return out;
}

function atDate(dateStr: string, time: string): Date {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  return new Date(y, mo - 1, d, h, mi, 0, 0);
}

/**
 * First occurrence at or after `fromMs`. Callers pass a slightly-past `from` so a
 * missed alarm can still be caught up (see CATCH_UP_MS); null when the alarm is a
 * one-off that has already gone by.
 */
export function nextOccurrence(spec: AlarmSpec, fromMs: number): number | null {
  const anchor = atDate(spec.date, spec.time);
  if (Number.isNaN(anchor.getTime())) return null;
  if (spec.repeat.kind === "once") return anchor.getTime() >= fromMs ? anchor.getTime() : null;

  // Repeats never fire before their anchor date, and the anchor itself is only a
  // lower bound — for a weekly rule its own weekday may not even be selected.
  const lower = Math.max(fromMs, anchor.getTime());
  const from = new Date(lower);
  const [h, mi] = spec.time.split(":").map(Number);

  switch (spec.repeat.kind) {
    case "daily": {
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, mi, 0, 0);
      if (d.getTime() < lower) d.setDate(d.getDate() + 1);
      return d.getTime();
    }
    case "weekly": {
      // JS getDay(): 0=Sun. WEEKDAYS is Monday-first.
      const wanted = new Set(spec.repeat.days.map((w) => (WEEKDAYS.indexOf(w) + 1) % 7));
      const d = new Date(from.getFullYear(), from.getMonth(), from.getDate(), h, mi, 0, 0);
      for (let i = 0; i < 8; i++) {
        if (wanted.has(d.getDay()) && d.getTime() >= lower) return d.getTime();
        d.setDate(d.getDate() + 1);
      }
      return null;
    }
    case "monthly": {
      const day = anchor.getDate();
      // Walk month slots rather than adding days: Date rolls "31 Feb" over into
      // March, which would silently skip the real March occurrence. Months without
      // that day are skipped rather than clamped — a "31st" alarm firing on the
      // 28th would be a different appointment.
      let year = from.getFullYear();
      let month = from.getMonth();
      for (let i = 0; i < 14; i++) {
        const d = new Date(year, month, day, h, mi, 0, 0);
        if (d.getMonth() === month && d.getTime() >= lower) return d.getTime();
        month += 1;
        if (month > 11) { month = 0; year += 1; }
      }
      return null;
    }
  }
}

/** How long after its moment an alarm can still fire (app was closed, laptop asleep). */
export const CATCH_UP_MS = 60 * 60_000;

/** A ticked task: done, so its one-off alarm has nothing left to remind of. */
const DONE_TASK_RE = /^\s*(?:[-*+]|\d+(?:\.\d+)*\.)\s+\[[xX]\]/;

/** Extract all alarms from one file, each resolved to the occurrence it now waits on.
 *  A one-off alarm on a ticked task is left out — it neither rings nor stays in the
 *  calendar (ticking it before the time used to leave both on). A repeating one keeps
 *  going: its next time comes round again whatever happened to this one. */
export function parseAlarms(path: string, content: string, now: Date = new Date()): Alarm[] {
  const alarms: Alarm[] = [];
  const lines = content.split("\n");
  const nowMs = now.getTime();
  for (let i = 0; i < lines.length; i++) {
    const done = DONE_TASK_RE.test(lines[i]);
    for (const tok of findAlarmTokens(lines[i], now)) {
      if (done && tok.spec.repeat.kind === "once") continue;
      const time = nextOccurrence(tok.spec, nowMs - CATCH_UP_MS);
      if (time === null) continue;
      const text = lines[i].replace(tok.raw, "").replace(/^\s*(?:[-*+]|\d+(?:\.\d+)*\.)\s+(\[[ xX]\]\s*)?/, "").trim();
      alarms.push({
        path,
        line: i + 1,
        time,
        text,
        key: `${path}|${time}|${text}`,
        seriesKey: `${path}|${formatAlarmToken(tok.spec)}|${text}`,
        spec: tok.spec,
      });
    }
  }
  return alarms;
}

/**
 * Every alarm in the vault's in-memory files, in one pass.
 *
 * The `@⏰` prefilter is what makes a per-tick scan cheap: without it every note
 * gets split into lines and regex-scanned on every timer tick, and almost none of
 * them hold an alarm. The emoji is mandatory in both the current and the legacy
 * token, so the guard can never skip a file `parseAlarms` would have found one in.
 *
 * A sync's conflict copy of a note (ours, Dropbox's, Syncthing's) holds the same alarms
 * until it's merged: they'd ring twice and go to the calendar as a second event (the
 * series is keyed by the path). Only the note itself counts.
 */
export function collectVaultAlarms(
  files: Iterable<[string, string]>,
  now: Date = new Date(),
): Alarm[] {
  const alarms: Alarm[] = [];
  for (const [path, content] of files) {
    if (!path.endsWith(".md") || !content.includes("@⏰")) continue;
    if (conflictOriginalName(path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1)) !== null) continue;
    alarms.push(...parseAlarms(path, content, now));
  }
  return alarms;
}

const WEEKDAY_LABELS: Record<Weekday, string> = {
  mo: tk("Mon"), tu: tk("Tue"), we: tk("Wed"), th: tk("Thu"), fr: tk("Fri"), sa: tk("Sat"), su: tk("Sun"),
};

/** Chip label: "today 15:11", "tomorrow 09:00", "10/06/2026 09:00" (the app's dates), plus the repeat rule. */
export function alarmChipLabel(spec: AlarmSpec, timeMs: number, now: Date = new Date()): string {
  const d = new Date(timeMs);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);

  let when: string;
  if (spec.repeat.kind === "daily") when = t("every day");
  else if (spec.repeat.kind === "weekly") when = spec.repeat.days.map((w) => t(WEEKDAY_LABELS[w])).join(" ");
  else if (spec.repeat.kind === "monthly") when = t("{day} of each month", { day: d.getDate() });
  else if (sameDay(d, now)) when = t("today");
  else if (sameDay(d, tomorrow)) when = t("tomorrow");
  else when = `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;

  return `${when} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The label for when it rings next, or rang if it's gone by. */
export function alarmWords(spec: AlarmSpec, now: Date = new Date()): string {
  return alarmChipLabel(spec, nextOccurrence(spec, now.getTime() - CATCH_UP_MS) ?? atDate(spec.date, spec.time).getTime(), now);
}

/** "23:30" for today's alarms, "10/06 09:00" otherwise — banner label. */
export function formatAlarmTime(timeMs: number, now: Date = new Date()): string {
  const d = new Date(timeMs);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const sameDay = d.getDate() === now.getDate() && d.getMonth() === now.getMonth() && d.getFullYear() === now.getFullYear();
  if (sameDay) return hm;
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)} ${hm}`;
}

/**
 * Snoozed alarms whose time has come, removed from `snoozed`. An entry whose alarm
 * is no longer in the vault (token deleted or edited) is dropped without ringing —
 * the snooze lives in memory and would otherwise ring a line that isn't there.
 */
export function takeDueSnoozes(
  snoozed: Map<string, { alarm: Alarm; fireAt: number }>,
  live: Alarm[],
  nowMs: number,
): Alarm[] {
  const liveSeries = new Set(live.map((a) => a.seriesKey));
  const due: Alarm[] = [];
  for (const [key, s] of snoozed) {
    if (!liveSeries.has(s.alarm.seriesKey)) { snoozed.delete(key); continue; }
    if (nowMs >= s.fireAt) { snoozed.delete(key); due.push(s.alarm); }
  }
  return due;
}

/** Fire window: due now, but not older than the catch-up window. */
export function isDue(alarm: Alarm, nowMs: number): boolean {
  return alarm.time <= nowMs && nowMs - alarm.time <= CATCH_UP_MS;
}

/** Drop fired-registry entries older than 7 days so the store doesn't grow forever. */
export function pruneFired(fired: Record<string, number>, nowMs: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, ts] of Object.entries(fired)) {
    if (nowMs - ts <= 7 * 24 * 60 * 60_000) out[k] = ts;
  }
  return out;
}

/**
 * The occurrence a repeating alarm starts from, derived only from the token.
 * Google's RRULE always includes its own start date, so starting a "Mon, Wed"
 * rule at whatever day it happened to be created on adds a phantom occurrence —
 * and a start that depends on "now" would also differ between devices.
 */
export function seriesStart(spec: AlarmSpec): number | null {
  const anchor = atDate(spec.date, spec.time);
  if (Number.isNaN(anchor.getTime())) return null;
  return nextOccurrence(spec, anchor.getTime());
}

/** RRULE for Google Calendar; null for one-offs. */
export function alarmRrule(spec: AlarmSpec): string | null {
  switch (spec.repeat.kind) {
    case "once": return null;
    case "daily": return "RRULE:FREQ=DAILY";
    case "weekly": return `RRULE:FREQ=WEEKLY;BYDAY=${spec.repeat.days.map((d) => d.toUpperCase()).join(",")}`;
    case "monthly": return `RRULE:FREQ=MONTHLY;BYMONTHDAY=${atDate(spec.date, spec.time).getDate()}`;
  }
}
