// ── Pure diff between the vault's @⏰ alarms and what we already pushed ──
// The vault is the source of truth; the pushed map (alarm key → event id) is
// just a receipt of what this device sent. Kept free of network/Tauri calls so
// the tricky part — what to delete and what to merely forget — is testable.

import { alarmRrule, seriesStart, DEFAULT_DURATION_MIN, type Alarm } from "./alarms";

export interface PlannedEvent {
  key: string;
  title: string;
  /** When the event starts — the anchored first occurrence for repeating alarms */
  time: number;
  path: string;
  /** Google RRULE for repeating alarms; null for one-offs */
  rrule: string | null;
  /** Event length in minutes */
  durationMin: number;
}

/** What we sent for one alarm. The time is stored, not re-parsed out of the key —
 *  a file path or an alarm line may itself contain "|". */
export interface PushedEvent {
  eventId: string;
  time: number;
  /** Repeating events never fall out of date, so they are deleted, never forgotten. */
  recurring?: boolean;
}

export interface CalendarPlan {
  /** Alarms in the future that this device has not pushed yet */
  create: PlannedEvent[];
  /** Event ids to delete: their alarm is still in the future but gone from the vault */
  remove: string[];
  /** Keys to drop from the map without touching the calendar — already in the past */
  forget: string[];
}

/**
 * Past alarms are deliberately not deleted: the event already rang (or the phone
 * was off and the user still wants to see it), so we only stop tracking them.
 * `horizonDays` keeps a note full of far-future dates from flooding the calendar.
 * `unread(key)`: the alarm's note lies in a folder the vault scan couldn't list — its
 * alarms are unknown, not gone, so its events are neither deleted nor forgotten.
 */
export function planCalendarSync(
  alarms: Alarm[],
  pushed: Record<string, PushedEvent>,
  nowMs: number,
  horizonDays = 400,
  unread: (key: string) => boolean = () => false,
): CalendarPlan {
  const horizon = nowMs + horizonDays * 24 * 60 * 60_000;
  const wanted = new Map<string, Alarm>();
  for (const a of alarms) {
    if (a.time <= nowMs || a.time > horizon) continue;
    // Keyed by the series, so a daily alarm is one calendar event with an RRULE
    // instead of a fresh event every morning.
    wanted.set(a.seriesKey, a);
  }

  const create: PlannedEvent[] = [];
  for (const [key, a] of wanted) {
    if (pushed[key] !== undefined) continue;
    const rrule = alarmRrule(a.spec);
    // Repeats start at their anchored first occurrence; one-offs at their moment.
    const start = rrule ? seriesStart(a.spec) ?? a.time : a.time;
    create.push({
      key, title: a.text, time: start, path: a.path, rrule,
      durationMin: a.spec.durationMin ?? DEFAULT_DURATION_MIN,
    });
  }

  const remove: string[] = [];
  const forget: string[] = [];
  for (const [key, sent] of Object.entries(pushed)) {
    if (wanted.has(key) || unread(key)) continue;
    // Already rang → stop tracking it. Still ahead → the alarm was edited or
    // deleted in the vault, so the stale event has to go.
    if (!sent.recurring && sent.time <= nowMs) forget.push(key);
    else remove.push(sent.eventId);
  }

  return { create, remove, forget };
}

/** Map an event id back to its alarm key, so a delete can clear the right entry. */
export function keysForEventIds(pushed: Record<string, PushedEvent>, eventIds: string[]): string[] {
  const ids = new Set(eventIds);
  return Object.entries(pushed).filter(([, sent]) => ids.has(sent.eventId)).map(([key]) => key);
}

/** The alarm line as the phone should show it: the note's inline markdown taken off
 *  (a `**bold**` title came through to the calendar with its asterisks). */
export function calendarTitle(text: string): string {
  return text
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2")
    .replace(/!?\[\[([^\]]*)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2")
    .replace(/`([^`]+)`/g, "$1")
    // Single * and _ only as emphasis around a word: snake_case names keep theirs.
    .replace(/(^|\W)([*_])(\S(?:.*?\S)?)\2(?=\W|$)/g, "$1$3")
    .trim();
}
