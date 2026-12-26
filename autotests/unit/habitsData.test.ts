import { describe, it, expect } from "vitest";
import {
  parseHabits,
  serializeHabits,
  emptyHabitsData,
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
  HABIT_COLORS,
} from "../../alt-text-editor/src/habits/habitsData";

describe("parseHabits", () => {
  it("empty source → empty data", () => {
    expect(parseHabits("")).toEqual(emptyHabitsData());
    expect(parseHabits("  \n ")).toEqual(emptyHabitsData());
  });

  it("throws on invalid JSON (caller must not clobber the file)", () => {
    expect(() => parseHabits("{oops")).toThrow();
  });

  it("roundtrips through serialize", () => {
    let d = addHabit(emptyHabitsData(), "Спорт");
    d = addHabit(d, "Чтение");
    d = toggleDay(d, "2026-07", 1, 3);
    d = toggleDay(d, "2026-07", 2, 15);
    expect(parseHabits(serializeHabits(d))).toEqual(d);
  });

  it("drops malformed habits and out-of-range days", () => {
    const d = parseHabits(JSON.stringify({
      habits: [{ id: 1, name: "ok" }, { id: "x", name: 5 }, null],
      checks: { "2026-01": { "1": [0, 1, 31, 32, "3"], "2": [] } },
    }));
    expect(d.habits).toEqual([{ id: 1, name: "ok" }]);
    expect(d.checks["2026-01"]).toEqual({ "1": [1, 31] });
  });

  it("recovers nextId from max habit id", () => {
    const d = parseHabits(JSON.stringify({ habits: [{ id: 7, name: "a" }] }));
    expect(d.nextId).toBe(8);
  });

  it("keeps an explicit nextId when it is ahead of max id (deleted habits don't recycle ids)", () => {
    const d = parseHabits(JSON.stringify({ habits: [{ id: 3, name: "a" }], nextId: 10 }));
    expect(d.nextId).toBe(10);
  });

  it("dedupes and sorts checked days", () => {
    const d = parseHabits(JSON.stringify({
      habits: [{ id: 1, name: "a" }],
      checks: { "2026-01": { "1": [5, 3, 5, 1] } },
    }));
    expect(d.checks["2026-01"]["1"]).toEqual([1, 3, 5]);
  });
});

describe("month helpers", () => {
  it("monthKey pads the month", () => {
    expect(monthKey(2026, 0)).toBe("2026-01");
    expect(monthKey(2026, 11)).toBe("2026-12");
  });

  it("daysInMonth handles leap years", () => {
    expect(daysInMonth(2026, 1)).toBe(28);
    expect(daysInMonth(2028, 1)).toBe(29);
    expect(daysInMonth(2026, 6)).toBe(31);
  });
});

describe("toggleDay", () => {
  const base = addHabit(emptyHabitsData(), "Спорт"); // id 1

  it("checks and unchecks", () => {
    const on = toggleDay(base, "2026-07", 1, 10);
    expect(isChecked(on, "2026-07", 1, 10)).toBe(true);
    const off = toggleDay(on, "2026-07", 1, 10);
    expect(isChecked(off, "2026-07", 1, 10)).toBe(false);
    // empty month entries are pruned so files don't accumulate husks
    expect(off.checks["2026-07"]).toBeUndefined();
  });

  it("keeps days sorted and does not mutate the input", () => {
    const a = toggleDay(base, "2026-07", 1, 20);
    const b = toggleDay(a, "2026-07", 1, 5);
    expect(b.checks["2026-07"]["1"]).toEqual([5, 20]);
    expect(a.checks["2026-07"]["1"]).toEqual([20]);
  });
});

describe("habit CRUD", () => {
  it("addHabit assigns sequential ids and trims", () => {
    let d = addHabit(emptyHabitsData(), "  Спорт  ");
    d = addHabit(d, "Чтение");
    expect(d.habits).toEqual([{ id: 1, name: "Спорт" }, { id: 2, name: "Чтение" }]);
    expect(d.nextId).toBe(3);
  });

  it("addHabit ignores blank names", () => {
    const d = emptyHabitsData();
    expect(addHabit(d, "   ")).toBe(d);
  });

  it("renameHabit renames only the target", () => {
    let d = addHabit(addHabit(emptyHabitsData(), "a"), "b");
    d = renameHabit(d, 2, "c");
    expect(d.habits.map((h) => h.name)).toEqual(["a", "c"]);
  });

  it("removeHabit drops the habit and its checks everywhere", () => {
    let d = addHabit(addHabit(emptyHabitsData(), "a"), "b");
    d = toggleDay(d, "2026-01", 1, 1);
    d = toggleDay(d, "2026-01", 2, 2);
    d = toggleDay(d, "2026-02", 1, 3);
    d = removeHabit(d, 1);
    expect(d.habits).toEqual([{ id: 2, name: "b" }]);
    expect(d.checks["2026-01"]).toEqual({ "2": [2] });
    expect(d.checks["2026-02"]).toBeUndefined();
  });
});

describe("ratios", () => {
  it("monthRatio = checked / days in month", () => {
    let d = addHabit(emptyHabitsData(), "a");
    for (const day of [1, 2, 3]) d = toggleDay(d, "2026-07", 1, day);
    expect(monthRatio(d, "2026-07", 1, 31)).toBeCloseTo(3 / 31);
    expect(monthRatio(d, "2026-08", 1, 31)).toBe(0);
  });

  it("yearRatio aggregates across months", () => {
    let d = addHabit(emptyHabitsData(), "a");
    d = toggleDay(d, "2026-01", 1, 1);
    d = toggleDay(d, "2026-12", 1, 25);
    expect(yearRatio(d, 2026, 1)).toBeCloseTo(2 / 365);
    expect(yearRatio(d, 2027, 1)).toBe(0);
  });
});

describe("sectorPath", () => {
  it("builds a closed wedge from the center", () => {
    const p = sectorPath(50, 50, 40, 0, Math.PI / 2);
    expect(p.startsWith("M 50 50 L ")).toBe(true);
    expect(p.endsWith("Z")).toBe(true);
    // 0 rad = 12 o'clock → first point (50, 10); π/2 → 3 o'clock (90, 50)
    expect(p).toContain("L 50.000 10.000");
    expect(p).toContain("90.000 50.000");
    expect(p).toContain("A 40 40 0 0 1");
  });

  it("uses the large-arc flag past 180°", () => {
    expect(sectorPath(0, 0, 10, 0, Math.PI * 1.5)).toContain("A 10 10 0 1 1");
  });
});

describe("habitColor", () => {
  it("is stable by id and cycles the palette", () => {
    expect(habitColor(1)).toBe(HABIT_COLORS[1]);
    expect(habitColor(1 + HABIT_COLORS.length)).toBe(HABIT_COLORS[1]);
  });
});
