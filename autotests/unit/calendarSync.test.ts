import { describe, it, expect } from "vitest";
import { planCalendarSync, keysForEventIds, calendarTitle } from "../../alt-text-editor/src/calendarSync";
import type { Alarm, AlarmSpec } from "../../alt-text-editor/src/alarms";

const NOW = new Date("2026-08-21T12:00:00Z").getTime();
const HOUR = 60 * 60_000;

function alarm(path: string, time: number, text: string, repeat: AlarmSpec["repeat"] = { kind: "once" }): Alarm {
  const d = new Date(time);
  const spec: AlarmSpec = {
    date: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`,
    time: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
    repeat,
  };
  return {
    path, line: 1, time, text, spec,
    key: `${path}|${time}|${text}`,
    seriesKey: `${path}|${JSON.stringify(spec)}|${text}`,
  };
}

describe("planCalendarSync", () => {
  it("creates events for future alarms that were never pushed", () => {
    const a = alarm("n.md", NOW + HOUR, "call mom");
    const plan = planCalendarSync([a], {}, NOW);
    expect(plan.create).toEqual([{ key: a.seriesKey, title: "call mom", time: a.time, path: "n.md", rrule: null, durationMin: 15 }]);
    expect(plan.remove).toEqual([]);
  });

  it("skips alarms already pushed", () => {
    const a = alarm("n.md", NOW + HOUR, "call mom");
    const plan = planCalendarSync([a], { [a.seriesKey]: { eventId: "ev1", time: a.time } }, NOW);
    expect(plan.create).toEqual([]);
    expect(plan.remove).toEqual([]);
    expect(plan.forget).toEqual([]);
  });

  it("ignores alarms in the past", () => {
    const plan = planCalendarSync([alarm("n.md", NOW - HOUR, "gone")], {}, NOW);
    expect(plan.create).toEqual([]);
  });

  it("ignores alarms beyond the horizon", () => {
    const far = alarm("n.md", NOW + 500 * 24 * HOUR, "someday");
    expect(planCalendarSync([far], {}, NOW).create).toEqual([]);
  });

  it("deletes events whose alarm vanished from the vault while still in the future", () => {
    const a = alarm("n.md", NOW + HOUR, "call mom");
    const plan = planCalendarSync([], { [a.seriesKey]: { eventId: "ev1", time: a.time } }, NOW);
    expect(plan.remove).toEqual(["ev1"]);
    expect(plan.forget).toEqual([]);
  });

  it("forgets past events instead of deleting them — they already rang", () => {
    const a = alarm("n.md", NOW - 2 * HOUR, "old");
    const plan = planCalendarSync([], { [a.seriesKey]: { eventId: "ev1", time: a.time } }, NOW);
    expect(plan.remove).toEqual([]);
    expect(plan.forget).toEqual([a.seriesKey]);
  });

  it("treats an edited alarm as delete + create (the key carries time and text)", () => {
    const before = alarm("n.md", NOW + HOUR, "call mom");
    const after = alarm("n.md", NOW + 2 * HOUR, "call mom");
    const plan = planCalendarSync([after], { [before.seriesKey]: { eventId: "ev1", time: before.time } }, NOW);
    expect(plan.create.map((c) => c.key)).toEqual([after.seriesKey]);
    expect(plan.remove).toEqual(["ev1"]);
  });

  it("handles keys containing '|' (paths and note lines may have one)", () => {
    const a = alarm("a|b.md", NOW + HOUR, "ship | done");
    const plan = planCalendarSync([], { [a.seriesKey]: { eventId: "ev1", time: a.time } }, NOW);
    expect(plan.remove).toEqual(["ev1"]);
    expect(plan.forget).toEqual([]);
  });

  it("keeps the events of notes in a folder the vault scan couldn't list — unknown, not gone", () => {
    const locked = alarm("/v/Locked/Plan.md", NOW + HOUR, "call them");
    const past = alarm("/v/Locked/Old.md", NOW - 2 * HOUR, "rang");
    const gone = alarm("/v/Work/a.md", NOW + HOUR, "deleted");
    const pushed = {
      [locked.seriesKey]: { eventId: "ev1", time: locked.time },
      [past.seriesKey]: { eventId: "ev2", time: past.time },
      [gone.seriesKey]: { eventId: "ev3", time: gone.time },
    };
    const plan = planCalendarSync([], pushed, NOW, undefined, (key) => key.startsWith("/v/Locked/"));
    expect(plan.remove).toEqual(["ev3"]);
    expect(plan.forget).toEqual([]);
    expect(plan.create).toEqual([]);
  });
});

describe("repeating alarms", () => {
  it("carries the RRULE and survives past its first occurrence", () => {
    const a = alarm("n.md", NOW + HOUR, "zaryadka", { kind: "weekly", days: ["mo", "we"] });
    const plan = planCalendarSync([a], {}, NOW);
    expect(plan.create[0].rrule).toBe("RRULE:FREQ=WEEKLY;BYDAY=MO,WE");
  });

  it("starts a repeat on a day the rule actually names", () => {
    // Anchor is a Friday; Google would otherwise add that Friday to a Mon/Wed rule.
    const friday = new Date(2026, 7, 21, 21, 0).getTime();
    const a = alarm("n.md", friday, "kino", { kind: "weekly", days: ["mo", "we"] });
    const plan = planCalendarSync([a], {}, friday - HOUR);
    expect(new Date(plan.create[0].time).getDay()).toBe(1); // Monday
  });

  it("deletes a vanished repeating event instead of forgetting it", () => {
    const plan = planCalendarSync([], { "gone": { eventId: "ev1", time: NOW - HOUR, recurring: true } }, NOW);
    expect(plan.remove).toEqual(["ev1"]);
    expect(plan.forget).toEqual([]);
  });
});

describe("duration", () => {
  it("passes an explicit length through and defaults the rest", () => {
    const a = alarm("n.md", NOW + HOUR, "call");
    expect(planCalendarSync([a], {}, NOW).create[0].durationMin).toBe(15);
    const b = { ...a, spec: { ...a.spec, durationMin: 90 } };
    expect(planCalendarSync([b], {}, NOW).create[0].durationMin).toBe(90);
  });
});

describe("keysForEventIds", () => {
  it("maps event ids back to alarm keys", () => {
    const pushed = {
      "a|1|x": { eventId: "ev1", time: 1 },
      "b|2|y": { eventId: "ev2", time: 2 },
      "c|3|z": { eventId: "ev3", time: 3 },
    };
    expect(keysForEventIds(pushed, ["ev1", "ev3"])).toEqual(["a|1|x", "c|3|z"]);
  });
});

describe("calendarTitle", () => {
  it("takes the inline markdown off", () => {
    expect(calendarTitle("8/10/2026 Чт — **Gym**")).toBe("8/10/2026 Чт — Gym");
    expect(calendarTitle("Тяжёлый *лёгкий* ~~день~~ `код` ==мark==")).toBe("Тяжёлый лёгкий день код мark");
    expect(calendarTitle("see [[Notes/Plan|the plan]] and [[Diet]]")).toBe("see the plan and Diet");
    expect(calendarTitle("[site](https://x.y) now")).toBe("site now");
  });

  it("leaves snake_case and a lone star alone", () => {
    expect(calendarTitle("rename file_name_here")).toBe("rename file_name_here");
    expect(calendarTitle("2 * 3 = 6")).toBe("2 * 3 = 6");
  });
});
