import { describe, it, expect } from "vitest";
import {
  DAY_PRESETS,
  TIME_SLOTS,
  dayOptions,
  joinTime,
  listStart,
  nearestDays,
  nearestSlot,
  padTimePart,
  splitTime,
} from "../../alt-text-editor/src/pickerValues";
import { NODE_KINDS } from "../../alt-text-editor/src/automation/nodeGraph";
import { scheduleTime } from "../../alt-text-editor/src/automation/nodeRun";

describe("splitTime", () => {
  it("splits a time into its two boxes", () => {
    expect(splitTime("09:30")).toEqual({ h: "09", m: "30" });
  });

  it("no time and a half-typed one leave the boxes empty, not undefined", () => {
    expect(splitTime("")).toEqual({ h: "", m: "" });
    expect(splitTime("9")).toEqual({ h: "9", m: "" });
    expect(splitTime("9:")).toEqual({ h: "9", m: "" });
  });
});

describe("padTimePart", () => {
  it("pads, clamps and reads nothing as 00", () => {
    expect(padTimePart("h", "3")).toBe("03");
    expect(padTimePart("h", "27")).toBe("23");
    expect(padTimePart("m", "75")).toBe("59");
    expect(padTimePart("m", "")).toBe("00");
    expect(padTimePart("h", "x")).toBe("00");
  });
});

describe("joinTime", () => {
  it("a required time (the alarm window, a reminder): an empty box is 00", () => {
    expect(joinTime("9", "5", "m")).toBe("09:05");
    expect(joinTime("", "30", "h")).toBe("00:30");
    expect(joinTime("", "", "m")).toBe("00:00");
    expect(joinTime("25", "61", "h")).toBe("23:59");
  });

  it("an optional time (a schedule): the hours left empty, or both boxes, clear it", () => {
    expect(joinTime("", "30", "h", true)).toBe("");
    expect(joinTime(" ", "", "h", true)).toBe("");
    expect(joinTime("", "", "m", true)).toBe("");
    expect(joinTime("", " ", "m", true)).toBe("");
  });

  it("an optional time with hours: the minutes emptied are :00, not no time", () => {
    // Wiping only the minutes of 09:30 used to clear the whole time.
    expect(joinTime("09", "", "m", true)).toBe("09:00");
    expect(joinTime("09", " ", "m", true)).toBe("09:00");
    expect(joinTime("7", "", "h", true)).toBe("07:00");
    expect(joinTime("18", "40", "m", true)).toBe("18:40");
  });

  it("an optional time: minutes typed before any hours are 00:MM", () => {
    expect(joinTime("", "45", "m", true)).toBe("00:45");
  });

  it("what it gives is what the schedule and the reminder take as it is", () => {
    for (const [h, m, left, optional] of [["9", "5", "m", false], ["", "", "h", true], ["09", "", "m", true], ["23", "59", "h", true]] as const) {
      const v = joinTime(h, m, left, optional);
      expect(scheduleTime(v)).toBe(v);
    }
  });
});

describe("time list", () => {
  it("every 15 minutes, a whole day, each a valid time", () => {
    expect(TIME_SLOTS).toHaveLength(96);
    expect(TIME_SLOTS[0]).toBe("00:00");
    expect(TIME_SLOTS[1]).toBe("00:15");
    expect(TIME_SLOTS[95]).toBe("23:45");
    for (const s of TIME_SLOTS) expect(scheduleTime(s)).toBe(s);
  });

  it("opens at the slot at or before the time", () => {
    expect(nearestSlot("18:40")).toBe("18:30");
    expect(nearestSlot("09:00")).toBe("09:00");
    expect(nearestSlot("23:59")).toBe("23:45");
    // Half typed: the hour it has.
    expect(nearestSlot("9")).toBe("09:00");
  });

  it("no time (or no number): no slot — the list opens at its top", () => {
    expect(nearestSlot("")).toBeNull();
    expect(nearestSlot("  ")).toBeNull();
    expect(nearestSlot("ab")).toBeNull();
  });
});

describe("day presets", () => {
  it("whole days, growing, none twice", () => {
    expect(DAY_PRESETS.length).toBeGreaterThan(0);
    for (const [i, n] of DAY_PRESETS.entries()) {
      expect(Number.isInteger(n) && n >= 1).toBe(true);
      if (i) expect(n).toBeGreaterThan(DAY_PRESETS[i - 1]);
    }
  });

  it("hold what a new day field starts with", () => {
    for (const kind of ["date", "stale", "alarm"] as const) {
      const days = NODE_KINDS[kind].defaults().days;
      expect(DAY_PRESETS).toContain(days);
    }
  });

  it("entries are the count and the row's own unit", () => {
    const unit = (n: number) => (n === 1 ? "day ago" : "days ago");
    const options = dayOptions(unit);
    expect(options.map(([n]) => n)).toEqual([...DAY_PRESETS]);
    expect(options[0]).toEqual([1, "1 day ago"]);
    expect(options.find(([n]) => n === 30)).toEqual([30, "30 days ago"]);
  });

  it("a typed count lands next to the preset at or below it", () => {
    expect(nearestDays(30)).toBe(30);
    expect(nearestDays(45)).toBe(30);
    expect(nearestDays(1000)).toBe(365);
    expect(nearestDays(0)).toBeNull();
  });
});

describe("where a list's highlight opens", () => {
  const times: [string, string][] = [["", "no time"], ...TIME_SLOTS.map((s): [string, string] => [s, s])];

  it("at the value when it's an entry", () => {
    expect(listStart(times, "18:30", nearestSlot("18:30"))).toBe(times.findIndex(([v]) => v === "18:30"));
    // No time is an entry of a schedule's list.
    expect(listStart(times, "", nearestSlot(""))).toBe(0);
    expect(listStart(dayOptions(String), 30)).toBe(DAY_PRESETS.indexOf(30));
  });

  it("else at the entry nearest it", () => {
    expect(listStart(times, "18:40", nearestSlot("18:40"))).toBe(times.findIndex(([v]) => v === "18:30"));
    expect(listStart(dayOptions(String), 45, nearestDays(45))).toBe(DAY_PRESETS.indexOf(30));
  });

  it("else at the top", () => {
    expect(listStart(times.slice(1), "ab", nearestSlot("ab"))).toBe(0);
    expect(listStart(dayOptions(String), 0, nearestDays(0))).toBe(0);
  });
});
