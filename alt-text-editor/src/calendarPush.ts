// ── Acting on the calendar plan ──
// planCalendarSync (calendarSync.ts) decides what to create, delete and forget;
// this is what carries it out, and the carrying out is where the damage lives:
// an event recorded but never created, a key deleted when it should have been
// forgotten, a dead grant left switched on. Every side effect — the token, the
// calendar id, the three Calendar calls and the stored event map — arrives
// through CalendarPushIO, so those orders can be replayed against fakes.

import type { Alarm } from "./alarms";
import { planCalendarSync, keysForEventIds, calendarTitle, type PushedEvent } from "./calendarSync";
import * as gcal from "./googleCalendar";

export type PushedByVault = Record<string, Record<string, PushedEvent>>;

export interface CalendarPushIO {
  /** A usable access token. Throws CalendarAuthError once the grant is gone. */
  token(): Promise<string>;
  calendarId(token: string): Promise<string>;
  /** Derived from the alarm key, so two devices converge on one event. */
  eventIdFor(key: string): Promise<string>;
  pushEvent(token: string, calendarId: string, ev: gcal.CalendarEventInput): Promise<void>;
  deleteEvent(token: string, calendarId: string, eventId: string): Promise<void>;
  /** Events still standing in the calendar from `timeMin` on (deleted ones left out). */
  liveEventIds(token: string, calendarId: string, timeMin: number): Promise<Set<string>>;
  /** The whole stored map, plus this vault's slice of it. */
  loadPushed(): Promise<{ byVault: PushedByVault; mine: Record<string, PushedEvent> }>;
  savePushed(byVault: PushedByVault, mine: Record<string, PushedEvent>): Promise<void>;
}

export interface CalendarPushOptions {
  alarms: Alarm[];
  /** Titles read "Voidless reminder" instead of the alarm's own text. */
  neutralTitles: boolean;
  now: number;
  timeZone: string;
  io: CalendarPushIO;
  /** The grant is dead — the caller switches the feature off and forgets it. */
  onAuthLost(): void;
  /** An alarm key whose note lies in a folder the vault scan couldn't list
   *  (vaultFiles' inUnreadFolder): its event stays. */
  unread?: (key: string) => boolean;
}

export async function pushAlarmsToCalendar({
  alarms, neutralTitles, now, timeZone, io, onAuthLost, unread,
}: CalendarPushOptions): Promise<void> {
  try {
    const token = await io.token();
    const calendarId = await io.calendarId(token);
    const { byVault, mine: pushed } = await io.loadPushed();
    // The map is only a receipt of what this device sent. An event deleted since —
    // on the phone, or by another device that pushed the same id — stayed "sent"
    // here forever, and its alarm never reached the calendar again. Whatever is
    // still ahead but no longer in the calendar is dropped from the receipt, so the
    // plan below creates it anew.
    const live = await io.liveEventIds(token, calendarId, now);
    let lost = false;
    for (const [key, sent] of Object.entries(pushed)) {
      if ((sent.recurring || sent.time > now) && !live.has(sent.eventId)) { delete pushed[key]; lost = true; }
    }
    const plan = planCalendarSync(alarms, pushed, now, undefined, unread);
    if (!lost && plan.create.length === 0 && plan.remove.length === 0 && plan.forget.length === 0) return;

    for (const ev of plan.create) {
      const eventId = await io.eventIdFor(ev.key);
      await io.pushEvent(token, calendarId, {
        eventId,
        // An alarm line can be empty (just "@⏰ 09:00") — fall back to the neutral title.
        title: neutralTitles || !calendarTitle(ev.title) ? gcal.NEUTRAL_TITLE : calendarTitle(ev.title),
        time: ev.time,
        timeZone,
        path: neutralTitles ? undefined : ev.path,
        rrule: ev.rrule,
        durationMin: ev.durationMin,
      });
      // Recorded only after the event exists: a failed push must never leave the
      // map pointing at an event nobody created.
      pushed[ev.key] = { eventId, time: ev.time, recurring: ev.rrule !== null };
    }
    // `remove` is for events whose alarm is still ahead but gone from the vault;
    // `forget` is for ones that already rang — those keep their calendar entry
    // and only stop being tracked.
    for (const eventId of plan.remove) await io.deleteEvent(token, calendarId, eventId);
    for (const key of keysForEventIds(pushed, plan.remove)) delete pushed[key];
    for (const key of plan.forget) delete pushed[key];
    await io.savePushed(byVault, pushed);
  } catch (e) {
    if (e instanceof gcal.CalendarAuthError) {
      onAuthLost();
      console.error("[calendar] sync failed", e);
      return;
    }
    // Anything else is transient — offline, a 5xx at Google — and the next tick retries.
    // Warn keeps it in the in-memory ring (and in a Report) without writing an error to
    // the vault log every hour the laptop happened to be off the network.
    console.warn("[calendar] sync failed, will retry", e);
  }
}
