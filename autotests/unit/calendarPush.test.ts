import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { pushAlarmsToCalendar, type CalendarPushIO, type PushedByVault } from "../../alt-text-editor/src/calendarPush";
import type { PushedEvent } from "../../alt-text-editor/src/calendarSync";
import * as gcal from "../../alt-text-editor/src/googleCalendar";
import type { Alarm } from "../../alt-text-editor/src/alarms";

// The push swallows its errors after reporting them; keep that off the test output.
let err: ReturnType<typeof vi.spyOn>;
beforeEach(() => { err = vi.spyOn(console, "error").mockImplementation(() => {}); });
afterEach(() => { err.mockRestore(); });

const NOW = new Date(2026, 7, 22, 12, 0).getTime(); // Sat 22.08.2026 12:00
const HOUR = 60 * 60 * 1000;

const alarm = (key: string, time: number, text = "call mum"): Alarm => ({
  path: "notes/a.md",
  line: 1,
  time,
  text,
  key,
  seriesKey: key,
  spec: { date: "2026-08-25", time: "09:00", repeat: { kind: "once" } },
});

class FakeCalendar implements CalendarPushIO {
  pushed: { eventId: string; title: string; path?: string; rrule?: string | null }[] = [];
  deleted: string[] = [];
  saved: Record<string, PushedEvent> | null = null;
  savedByVault: PushedByVault | null = null;
  tokenError: Error | null = null;
  failPushOn: string | null = null; // eventId whose push blows up
  authLostCalls = 0;
  /** Ids standing in the calendar; null = everything this device recorded is still there. */
  live: Set<string> | null = null;
  onAuthLost = () => { this.authLostCalls++; };

  constructor(private mine: Record<string, PushedEvent> = {}) {}

  async token() { if (this.tokenError) throw this.tokenError; return "tok"; }
  async calendarId() { return "cal-1"; }
  // The real one is sha256(key); all that matters here is that it is derived.
  async eventIdFor(key: string) { return `ev:${key}`; }
  async pushEvent(_t: string, _c: string, ev: gcal.CalendarEventInput) {
    if (this.failPushOn === ev.eventId) throw new Error("push failed");
    this.pushed.push({ eventId: ev.eventId, title: ev.title, path: ev.path, rrule: ev.rrule });
  }
  async deleteEvent(_t: string, _c: string, eventId: string) { this.deleted.push(eventId); }
  async liveEventIds() { return this.live ?? new Set(Object.values(this.mine).map((e) => e.eventId)); }
  async loadPushed() { return { byVault: { "/vault": this.mine } as PushedByVault, mine: this.mine }; }
  async savePushed(byVault: PushedByVault, mine: Record<string, PushedEvent>) {
    this.savedByVault = byVault;
    this.saved = { ...mine };
  }
}

const run = (io: FakeCalendar, alarms: Alarm[], neutralTitles = false) =>
  pushAlarmsToCalendar({
    alarms, neutralTitles, now: NOW, timeZone: "Europe/Berlin", io,
    onAuthLost: io.onAuthLost,
  });

describe("pushAlarmsToCalendar — creating", () => {
  it("records an event only under the id it was actually created with", async () => {
    const io = new FakeCalendar();
    await run(io, [alarm("a", NOW + 2 * HOUR), alarm("b", NOW + 3 * HOUR, "dentist")]);

    expect(io.pushed.map((p) => p.eventId)).toEqual(["ev:a", "ev:b"]);
    expect(io.pushed.map((p) => p.title)).toEqual(["call mum", "dentist"]);
    expect(io.saved).toEqual({
      a: { eventId: "ev:a", time: NOW + 2 * HOUR, recurring: false },
      b: { eventId: "ev:b", time: NOW + 3 * HOUR, recurring: false },
    });
  });

  // The map reaches disk only if the whole run succeeds, so a half-finished push
  // leaves nothing behind to be believed next time. Re-creating on the next run
  // is harmless: the event id is derived from the alarm key, so the retry lands
  // on the same event instead of a duplicate.
  it("saves nothing when a push fails partway", async () => {
    const io = new FakeCalendar();
    io.failPushOn = "ev:b";
    await run(io, [alarm("a", NOW + 2 * HOUR), alarm("b", NOW + 3 * HOUR)]);

    expect(io.pushed.map((p) => p.eventId)).toEqual(["ev:a"]);
    expect(io.saved).toBeNull();
    expect(io.deleted).toEqual([]);
  });

  it("hides the alarm text and the note path when neutral titles are on", async () => {
    const io = new FakeCalendar();
    await run(io, [alarm("a", NOW + 2 * HOUR)], true);

    expect(io.pushed[0].title).toBe(gcal.NEUTRAL_TITLE);
    expect(io.pushed[0].path).toBeUndefined();
  });

  it("touches nothing when the plan is empty", async () => {
    const io = new FakeCalendar({ a: { eventId: "ev:a", time: NOW + 2 * HOUR } });
    await run(io, [alarm("a", NOW + 2 * HOUR)]);

    expect(io.pushed).toEqual([]);
    expect(io.saved).toBeNull();
  });
});

describe("pushAlarmsToCalendar — events gone from the calendar", () => {
  // Deleted on the phone, or by another device that pushed the same id: the map
  // still said "sent", so the alarm never reached the calendar again.
  it("recreates an event recorded as sent but no longer in the calendar", async () => {
    const io = new FakeCalendar({
      kept: { eventId: "ev:kept", time: NOW + 2 * HOUR, recurring: false },
      lost: { eventId: "ev:lost", time: NOW + 3 * HOUR, recurring: false },
    });
    io.live = new Set(["ev:kept"]);
    await run(io, [alarm("kept", NOW + 2 * HOUR), alarm("lost", NOW + 3 * HOUR)]);

    expect(io.pushed.map((p) => p.eventId)).toEqual(["ev:lost"]);
    expect(io.deleted).toEqual([]);
    expect(Object.keys(io.saved ?? {}).sort()).toEqual(["kept", "lost"]);
  });

  it("drops a lost event whose alarm is gone too, without a delete call", async () => {
    const io = new FakeCalendar({ lost: { eventId: "ev:lost", time: NOW + 3 * HOUR, recurring: false } });
    io.live = new Set();
    await run(io, []);

    expect(io.pushed).toEqual([]);
    expect(io.deleted).toEqual([]);
    expect(io.saved).toEqual({});
  });

  it("does not resurrect an event that already rang — the list only covers what is ahead", async () => {
    const io = new FakeCalendar({ rang: { eventId: "ev:rang", time: NOW - HOUR, recurring: false } });
    io.live = new Set();
    await run(io, [alarm("rang", NOW - HOUR)]);

    expect(io.pushed).toEqual([]);
    expect(io.saved).toEqual({});
  });
});

describe("pushAlarmsToCalendar — forgetting vs deleting", () => {
  it("deletes events still ahead, forgets ones that already rang", async () => {
    const io = new FakeCalendar({
      rang: { eventId: "ev:rang", time: NOW - HOUR, recurring: false },
      gone: { eventId: "ev:gone", time: NOW + 2 * HOUR, recurring: false },
      repeating: { eventId: "ev:rep", time: NOW - HOUR, recurring: true },
    });

    await run(io, []); // every tracked alarm is gone from the vault

    // The one that already fired keeps its calendar entry — the user may still
    // want to see it — while the future orphan and the series are pulled.
    expect(io.deleted.sort()).toEqual(["ev:gone", "ev:rep"]);
    expect(io.saved).toEqual({});
  });
});

describe("pushAlarmsToCalendar — a dead grant", () => {
  it("reports the lost grant and does nothing else", async () => {
    const io = new FakeCalendar();
    io.tokenError = new gcal.CalendarAuthError("revoked");

    await run(io, [alarm("a", NOW + 2 * HOUR)]);

    expect(io.authLostCalls).toBe(1);
    expect(io.pushed).toEqual([]);
    expect(io.saved).toBeNull();
  });

  it("leaves the grant alone when the failure is not an auth one", async () => {
    const io = new FakeCalendar();
    io.tokenError = new Error("offline");

    await expect(run(io, [alarm("a", NOW + 2 * HOUR)])).resolves.toBeUndefined();
    expect(io.authLostCalls).toBe(0);
  });
});
