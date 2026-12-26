// ── Google Calendar push for @⏰ alarms ──
// Alarms fire in-app only while Voidless runs. Mirroring them into a Google
// Calendar hands the schedule to Google: the phone rings even with the laptop
// closed, and no server of ours has to stay alive for it.
//
// Scope: `calendar.app.created`. It can only touch secondary calendars this app
// created, so we never see the user's real calendar and stay on the
// least-privilege side of Google's review.

const CAL_API = "https://www.googleapis.com/calendar/v3";

/** The one scope that actually matters — Google's consent screen lets the user
 *  untick it while still granting the email one, which then fails as a 403. */
export const CALENDAR_SCOPE_ID = "https://www.googleapis.com/auth/calendar.app.created";

// userinfo.email rides along so the settings row can show which account the
// reminders go to.
export const CALENDAR_SCOPE = `${CALENDAR_SCOPE_ID} https://www.googleapis.com/auth/userinfo.email`;
/** Summary of the secondary calendar we own. Users can hide it without touching their own. */
export const CALENDAR_NAME = "Voidless";

/**
 * One calendar per vault. Two vaults on the same Google account would otherwise
 * land in two identically named calendars — indistinguishable on the phone.
 */
export function calendarNameFor(vaultPath: string | null): string {
  const folder = vaultPath?.split(/[\\/]/).filter(Boolean).pop();
  return folder ? `${CALENDAR_NAME} — ${folder}` : CALENDAR_NAME;
}
/** Shown instead of the alarm text when the user opts out of sending note content. */
export const NEUTRAL_TITLE = "Voidless reminder";

async function calFetch(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${CAL_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(init.headers ?? {}),
    },
  });
}

/** Raised on 401/403 so the caller can ask for consent again instead of retrying blindly. */
export class CalendarAuthError extends Error {
  constructor(message: string, options?: ErrorOptions) { super(message, options); }
}

async function failed(res: Response, what: string): Promise<never> {
  const body = await res.text();
  // 403 covers both "you were never allowed" and "you are going too fast". Only the
  // former is an auth problem; treating a rate limit as one would throw away a
  // perfectly good grant and make the user reconnect.
  const scopeProblem = /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|forbidden/i.test(body);
  if (res.status === 401 || (res.status === 403 && scopeProblem)) {
    throw new CalendarAuthError(`${what}: ${res.status} ${body}`);
  }
  throw new Error(`${what}: ${res.status} ${body}`);
}

/**
 * Event ids must be base32hex (digits + a–v), 5–1024 chars — a hex digest already
 * fits that alphabet. Deriving the id from the alarm key makes the push idempotent:
 * the same alarm pushed from a second device collides (409) instead of doubling up,
 * which is what keeps a vault synced across machines from ringing twice.
 */
export async function eventIdFor(key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 40);
}

/**
 * Return the id of our calendar, creating it if needed.
 *
 * `calendar.app.created` deliberately cannot list the account's calendars
 * (calendarList.list answers 403 ACCESS_TOKEN_SCOPE_INSUFFICIENT), so there is no
 * "find by name" — the id has to be remembered by the caller. A cached id is
 * verified first; if that calendar was deleted by hand, a new one is created.
 */
export async function ensureCalendar(token: string, cachedId: string | null | undefined, name: string): Promise<string> {
  if (cachedId) {
    const res = await calFetch(token, `/calendars/${encodeURIComponent(cachedId)}`);
    if (res.ok) return cachedId;
    // Only "it is gone" justifies making a new one. A bad token, a rate limit or a
    // network hiccup must raise, or every such blip would litter the account with
    // another "Voidless" calendar.
    if (res.status !== 404 && res.status !== 410) await failed(res, "Check calendar");
  }

  const created = await calFetch(token, "/calendars", {
    method: "POST",
    body: JSON.stringify({ summary: name }),
  });
  if (!created.ok) await failed(created, "Create calendar");
  return (await created.json()).id as string;
}

export interface CalendarEventInput {
  eventId: string;
  title: string;
  /** Alarm moment, ms epoch */
  time: number;
  /** IANA zone the alarm was written in */
  timeZone: string;
  /** Vault-relative path, kept in the description so the event is traceable back */
  path?: string;
  /** e.g. "RRULE:FREQ=WEEKLY;BYDAY=MO,WE" — omitted for one-offs */
  rrule?: string | null;
  /** Event length in minutes */
  durationMin: number;
}

/**
 * Create the event. A 409 means the id is taken: pushed from another device, or —
 * the case that left a whole month of alarms off the phone — deleted earlier. Google
 * keeps a deleted event as "cancelled" under its id for good, and the id here is
 * derived from the alarm, so the same alarm can never be created again. The event
 * is overwritten in place instead, with its status put back to confirmed.
 */
export async function pushEvent(token: string, calendarId: string, ev: CalendarEventInput): Promise<void> {
  const start = new Date(ev.time);
  const end = new Date(ev.time + ev.durationMin * 60_000);
  const body = {
    id: ev.eventId,
    status: "confirmed",
    summary: ev.title,
    description: ev.path ? `Voidless · ${ev.path}` : "Voidless",
    start: { dateTime: start.toISOString(), timeZone: ev.timeZone },
    end: { dateTime: end.toISOString(), timeZone: ev.timeZone },
    ...(ev.rrule ? { recurrence: [ev.rrule] } : {}),
    // Ring at the alarm moment itself, not at Google's default lead time.
    reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 0 }] },
  };
  const events = `/calendars/${encodeURIComponent(calendarId)}/events`;
  const res = await calFetch(token, events, { method: "POST", body: JSON.stringify(body) });
  if (res.status === 409) {
    const put = await calFetch(token, `${events}/${encodeURIComponent(ev.eventId)}`, { method: "PUT", body: JSON.stringify(body) });
    if (!put.ok) await failed(put, "Restore event");
    return;
  }
  if (!res.ok) await failed(res, "Create event");
}

/**
 * Ids of the events that still stand in the calendar from `timeMin` on. Deleted ones
 * (status "cancelled", which a list without showDeleted leaves out) are not in it —
 * that is the point: the caller recreates whatever it thinks it sent but is gone.
 */
export async function liveEventIds(token: string, calendarId: string, timeMin: number): Promise<Set<string>> {
  const ids = new Set<string>();
  let pageToken: string | undefined;
  do {
    const q = new URLSearchParams({ timeMin: new Date(timeMin).toISOString(), maxResults: "2500" });
    if (pageToken) q.set("pageToken", pageToken);
    const res = await calFetch(token, `/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
    if (!res.ok) await failed(res, "List events");
    const page = await res.json() as { items?: { id: string; status?: string }[]; nextPageToken?: string };
    for (const ev of page.items ?? []) if (ev.status !== "cancelled") ids.add(ev.id);
    pageToken = page.nextPageToken;
  } while (pageToken);
  return ids;
}

/** Delete the event. Already-gone (404/410) counts as success. */
export async function deleteEvent(token: string, calendarId: string, eventId: string): Promise<void> {
  const res = await calFetch(token, `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, {
    method: "DELETE",
  });
  if (res.status === 404 || res.status === 410) return;
  if (!res.ok) await failed(res, "Delete event");
}
