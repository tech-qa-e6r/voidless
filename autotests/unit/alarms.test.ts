import { describe, it, expect } from "vitest";
import {
  parseAlarms, isDue, pruneFired, formatAlarmTime, parseAlarmBody, formatAlarmToken,
  nextOccurrence, findAlarmTokens, alarmRrule, alarmChipLabel, collectVaultAlarms, takeDueSnoozes, type AlarmSpec,
} from "../../alt-text-editor/src/alarms";

const NOW = new Date(2026, 5, 9, 12, 0); // Tue 09.06.2026 12:00
const spec = (over: Partial<AlarmSpec> = {}): AlarmSpec =>
  ({ date: "2026-06-09", time: "18:30", repeat: { kind: "once" }, ...over });

describe("parseAlarmBody / formatAlarmToken", () => {
  it("round-trips a one-off", () => {
    const s = parseAlarmBody("2026-06-09 18:30")!;
    expect(s.repeat).toEqual({ kind: "once" });
    expect(formatAlarmToken(s)).toBe("@⏰[2026-06-09 18:30]");
  });

  it("round-trips daily, weekly and monthly", () => {
    expect(formatAlarmToken(parseAlarmBody("2026-06-09 07:00 daily")!)).toBe("@⏰[2026-06-09 07:00 daily]");
    expect(formatAlarmToken(parseAlarmBody("2026-06-09 07:00 weekly:mo,we,fr")!)).toBe("@⏰[2026-06-09 07:00 weekly:mo,we,fr]");
    expect(formatAlarmToken(parseAlarmBody("2026-06-09 07:00 monthly")!)).toBe("@⏰[2026-06-09 07:00 monthly]");
  });

  it("carries an explicit duration and leaves the default implicit", () => {
    expect(parseAlarmBody("2026-06-09 18:30 90m")!.durationMin).toBe(90);
    expect(parseAlarmBody("2026-06-09 18:30")!.durationMin).toBeUndefined();
    expect(formatAlarmToken({ date: "2026-06-09", time: "18:30", repeat: { kind: "once" }, durationMin: 90 }))
      .toBe("@⏰[2026-06-09 18:30 90m]");
    expect(formatAlarmToken({ date: "2026-06-09", time: "18:30", repeat: { kind: "once" }, durationMin: 15 }))
      .toBe("@⏰[2026-06-09 18:30]");
    expect(formatAlarmToken({ date: "2026-06-09", time: "07:00", repeat: { kind: "daily" }, durationMin: 45 }))
      .toBe("@⏰[2026-06-09 07:00 daily 45m]");
  });

  it("rejects nonsense", () => {
    expect(parseAlarmBody("2026-06-09 25:00")).toBeNull();
    expect(parseAlarmBody("2026-13-09 10:00")).toBeNull();
    expect(parseAlarmBody("2026-06-09 10:00 yearly")).toBeNull();
    expect(parseAlarmBody("2026-06-09 10:00 weekly:xx")).toBeNull();
    expect(parseAlarmBody("tomorrow 10:00")).toBeNull();
    expect(parseAlarmBody("2026-06-09 10:00 0m")).toBeNull();
    expect(parseAlarmBody("2026-06-09 10:00 2000m")).toBeNull();
    expect(parseAlarmBody("2026-06-09 10:00 loud")).toBeNull();
  });
});

describe("findAlarmTokens", () => {
  it("reads the current format", () => {
    const [t] = findAlarmTokens("- [ ] зарядка @⏰[2026-06-09 07:00 daily]", NOW);
    expect(t.legacy).toBe(false);
    expect(t.spec.repeat).toEqual({ kind: "daily" });
  });

  it("still reads the legacy format so old notes keep working", () => {
    const [a, b, c] = findAlarmTokens("@⏰ 18:30 / @⏰ 10.06 09:00 / @⏰ 31.12.2026 23:59", NOW);
    expect(a.legacy).toBe(true);
    expect(a.spec.date).toBe("2026-06-09"); // bare time means today
    expect(b.spec.date).toBe("2026-06-10");
    expect(c.spec).toEqual({ date: "2026-12-31", time: "23:59", repeat: { kind: "once" } });
  });

  it("ignores invalid legacy times and dates", () => {
    expect(findAlarmTokens("@⏰ 25:00 @⏰ 32.13 10:00", NOW)).toHaveLength(0);
  });

  it("finds several tokens on one line", () => {
    expect(findAlarmTokens("@⏰[2026-06-09 10:00] и @⏰[2026-06-09 11:00]", NOW)).toHaveLength(2);
  });
});

describe("findAlarmTokens: a crafted note is read in linear time, ordinary text as before", () => {
  // The token regex as it read before: its body ran over "[", so every "@⏰[" with no "]"
  // after it read the line to its end (a 200 KB line held up every alarm check).
  const OLD_TOKEN_RE = /@⏰(?:\[([^\]\n]*)\]|\s*(?:(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s+)?(\d{1,2}):(\d{2}))/g;
  const oldTokens = (text: string) => {
    const out: { index: number; raw: string; legacy: boolean }[] = [];
    for (const m of text.matchAll(OLD_TOKEN_RE)) {
      // A legacy token (that part of the regex didn't change) is valid as findAlarmTokens reads it alone.
      const valid = m[1] !== undefined ? parseAlarmBody(m[1]) !== null : findAlarmTokens(m[0], NOW).length === 1;
      if (valid) out.push({ index: m.index, raw: m[0], legacy: m[1] === undefined });
    }
    return out;
  };

  it("ordinary lines give the same tokens", () => {
    const parts = [
      "@⏰[2026-06-09 10:00]", "@⏰[2026-06-09 07:00 daily]", "@⏰[2026-06-09 07:00 weekly:mo,we 30m]", "@⏰[2026-06-09  7:05 monthly ]",
      "@⏰[2026-13-09 10:00]", "@⏰[soon]", "@⏰ 18:30", "@⏰ 10.06 09:00", "@⏰ 25:00", "@⏰", "]", " ", "text", "- [ ] ", "[x]", "[[link]]", "2026-06-09 10:00",
    ];
    let seed = 5;
    const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
    let found = 0;
    for (let n = 0; n < 4000; n++) {
      let line = "";
      for (let k = 1 + Math.floor(next() * 8); k > 0; k--) line += parts[Math.floor(next() * parts.length)];
      const got = findAlarmTokens(line, NOW).map(({ index, raw, legacy }) => ({ index, raw, legacy }));
      expect(got, line).toEqual(oldTokens(line));
      found += got.length;
    }
    expect(found).toBeGreaterThan(2000);
  });

  it("an unclosed '@⏰[' no longer swallows the alarm after it", () => {
    const line = "typed by hand @⏰[ then @⏰[2026-06-09 10:00]";
    expect(findAlarmTokens(line, NOW).map((x) => x.index)).toEqual([line.lastIndexOf("@⏰[")]);
  });

  it("'@⏰[' over and over doesn't hold up the alarm check", () => {
    const crafted = "@⏰[".repeat(40_000);
    const t0 = performance.now();
    expect(collectVaultAlarms([["/v/a.md", crafted], ["/v/b.md", `${crafted}\n- [ ] call @⏰[2026-06-10 09:30]`]], NOW)).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe("nextOccurrence", () => {
  const at = (y: number, m: number, d: number, h: number, mi = 0) => new Date(y, m - 1, d, h, mi).getTime();

  it("one-off: itself when ahead, null once past", () => {
    expect(nextOccurrence(spec(), at(2026, 6, 9, 12))).toBe(at(2026, 6, 9, 18, 30));
    expect(nextOccurrence(spec(), at(2026, 6, 9, 19))).toBeNull();
  });

  it("daily: today if still ahead, otherwise tomorrow", () => {
    const s = spec({ time: "07:00", repeat: { kind: "daily" } });
    expect(nextOccurrence(s, at(2026, 6, 10, 6))).toBe(at(2026, 6, 10, 7));
    expect(nextOccurrence(s, at(2026, 6, 10, 8))).toBe(at(2026, 6, 11, 7));
  });

  it("daily: never fires before the anchor date", () => {
    const s = spec({ date: "2026-06-20", time: "07:00", repeat: { kind: "daily" } });
    expect(nextOccurrence(s, at(2026, 6, 10, 8))).toBe(at(2026, 6, 20, 7));
  });

  it("weekly: picks the next selected weekday", () => {
    const s = spec({ time: "09:00", repeat: { kind: "weekly", days: ["mo", "we", "fr"] } });
    // Tue 09.06 → Wed 10.06
    expect(nextOccurrence(s, at(2026, 6, 9, 12))).toBe(at(2026, 6, 10, 9));
    // Fri 12.06 after the time → Mon 15.06
    expect(nextOccurrence(s, at(2026, 6, 12, 10))).toBe(at(2026, 6, 15, 9));
  });

  it("weekly: an anchor on an unselected weekday is only a lower bound", () => {
    // Anchor Fri 12.06, but the rule says Mon/Wed — Friday must not fire.
    const s = spec({ date: "2026-06-12", time: "09:00", repeat: { kind: "weekly", days: ["mo", "we"] } });
    expect(nextOccurrence(s, at(2026, 6, 9, 12))).toBe(at(2026, 6, 15, 9));
  });

  it("weekly: never fires before the anchor date", () => {
    const s = spec({ date: "2026-06-17", time: "09:00", repeat: { kind: "weekly", days: ["mo", "we"] } });
    expect(nextOccurrence(s, at(2026, 6, 9, 12))).toBe(at(2026, 6, 17, 9));
  });

  it("monthly: same day next month, skipping months without it", () => {
    const s = spec({ date: "2026-01-31", time: "09:00", repeat: { kind: "monthly" } });
    expect(nextOccurrence(s, at(2026, 2, 1, 0))).toBe(at(2026, 3, 31, 9)); // February skipped
  });
});

describe("parseAlarms", () => {
  it("resolves to the occurrence being waited on", () => {
    const [a] = parseAlarms("/v/f.md", "- [ ] позвонить @⏰[2026-06-09 18:30]", NOW);
    expect(new Date(a.time).getHours()).toBe(18);
    expect(a.text).toBe("позвонить");
  });

  it("strips the list/checkbox prefix from the text", () => {
    const [a] = parseAlarms("/v/f.md", "  - [ ] зарядка @⏰[2026-06-09 13:00]", NOW);
    expect(a.text).toBe("зарядка");
  });

  it("a ticked task's one-off alarm is done with — it neither rings nor goes to the calendar", () => {
    expect(parseAlarms("/v/f.md", "- [x] позвонить @⏰[2026-06-09 18:30]", NOW)).toHaveLength(0);
    expect(parseAlarms("/v/f.md", "1. [X] позвонить @⏰[2026-06-09 18:30]", NOW)).toHaveLength(0);
    // Unticked again, it's back.
    expect(parseAlarms("/v/f.md", "- [ ] позвонить @⏰[2026-06-09 18:30]", NOW)).toHaveLength(1);
  });

  it("a ticked task's repeating alarm keeps going", () => {
    const [a] = parseAlarms("/v/f.md", "  - [x] зарядка @⏰[2026-06-09 13:00 daily]", NOW);
    expect(a.text).toBe("зарядка");
  });

  it("strips an outline-numbered task's prefix too", () => {
    const [a] = parseAlarms("/v/f.md", "  1.2. [ ] позвонить @⏰[2026-06-09 18:30]", NOW);
    expect(a.text).toBe("позвонить");
  });

  it("reports line numbers, occurrence keys and a stable series key", () => {
    const out = parseAlarms("/v/f.md", "x\n@⏰[2026-06-09 13:00 daily] встреча", NOW);
    expect(out[0].line).toBe(2);
    expect(out[0].key).toContain("/v/f.md|");
    expect(out[0].seriesKey).toBe("/v/f.md|@⏰[2026-06-09 13:00 daily]|встреча");
  });

  it("keeps a repeating alarm alive after its first occurrence passed", () => {
    const later = new Date(2026, 5, 20, 12, 0);
    const [a] = parseAlarms("/v/f.md", "@⏰[2026-06-09 07:00 daily]", later);
    expect(new Date(a.time).getDate()).toBe(21); // tomorrow morning
  });

  it("drops a one-off that is more than the catch-up window old", () => {
    expect(parseAlarms("/v/f.md", "@⏰[2026-06-09 07:00]", NOW)).toHaveLength(0);
  });

  it("still catches an alarm missed within the last hour", () => {
    expect(parseAlarms("/v/f.md", "@⏰[2026-06-09 11:30]", NOW)).toHaveLength(1);
  });
});

describe("isDue", () => {
  const [a] = parseAlarms("/v/f.md", "@⏰[2026-06-09 12:00]", NOW);
  it("due at the exact minute and within an hour after", () => {
    expect(isDue(a, NOW.getTime())).toBe(true);
    expect(isDue(a, NOW.getTime() + 59 * 60_000)).toBe(true);
  });
  it("not due before or more than an hour later", () => {
    expect(isDue(a, NOW.getTime() - 60_000)).toBe(false);
    expect(isDue(a, NOW.getTime() + 61 * 60_000)).toBe(false);
  });
});

describe("alarmRrule", () => {
  it("maps repeat modes to Google rules", () => {
    expect(alarmRrule(spec())).toBeNull();
    expect(alarmRrule(spec({ repeat: { kind: "daily" } }))).toBe("RRULE:FREQ=DAILY");
    expect(alarmRrule(spec({ repeat: { kind: "weekly", days: ["mo", "fr"] } }))).toBe("RRULE:FREQ=WEEKLY;BYDAY=MO,FR");
    expect(alarmRrule(spec({ date: "2026-06-15", repeat: { kind: "monthly" } }))).toBe("RRULE:FREQ=MONTHLY;BYMONTHDAY=15");
  });
});

describe("alarmChipLabel", () => {
  const t = (y: number, m: number, d: number, h: number, mi: number) => new Date(y, m - 1, d, h, mi).getTime();
  it("says today / tomorrow / the date for one-offs", () => {
    expect(alarmChipLabel(spec(), t(2026, 6, 9, 18, 30), NOW)).toBe("today 18:30");
    expect(alarmChipLabel(spec({ date: "2026-06-10" }), t(2026, 6, 10, 18, 30), NOW)).toBe("tomorrow 18:30");
    expect(alarmChipLabel(spec({ date: "2026-06-20" }), t(2026, 6, 20, 18, 30), NOW)).toBe("20/06/2026 18:30");
  });
  it("describes the repeat rule instead of a date", () => {
    expect(alarmChipLabel(spec({ repeat: { kind: "daily" } }), t(2026, 6, 10, 7, 0), NOW)).toBe("every day 07:00");
    expect(alarmChipLabel(spec({ repeat: { kind: "weekly", days: ["mo", "we"] } }), t(2026, 6, 10, 7, 0), NOW)).toBe("Mon Wed 07:00");
    expect(alarmChipLabel(spec({ date: "2026-06-15", repeat: { kind: "monthly" } }), t(2026, 6, 15, 7, 0), NOW)).toBe("15 of each month 07:00");
  });
});

describe("formatAlarmTime", () => {
  it("shows only HH:MM for today, zero-padded", () => {
    expect(formatAlarmTime(new Date(2026, 5, 9, 9, 5).getTime(), NOW)).toBe("09:05");
  });
  it("prefixes DD/MM for other days", () => {
    expect(formatAlarmTime(new Date(2026, 5, 10, 23, 30).getTime(), NOW)).toBe("10/06 23:30");
  });
});

describe("pruneFired", () => {
  it("keeps entries under 7 days, drops older", () => {
    const now = NOW.getTime();
    const out = pruneFired({ fresh: now - 1000, old: now - 8 * 24 * 60 * 60_000 }, now);
    expect(Object.keys(out)).toEqual(["fresh"]);
  });
});

describe("collectVaultAlarms", () => {
  const files = (o: Record<string, string>) => Object.entries(o);

  it("collects alarms from every .md file in one pass", () => {
    const got = collectVaultAlarms(files({
      "/v/a.md": "morning @⏰[2026-06-10 07:00]",
      "/v/sub/b.md": "- [ ] call @⏰[2026-06-11 09:30]\nnothing here",
    }), NOW);
    expect(got.map((a) => a.path)).toEqual(["/v/a.md", "/v/sub/b.md"]);
    expect(got[1].text).toBe("call");
  });

  it("skips notes without the alarm marker and non-.md files", () => {
    expect(collectVaultAlarms(files({
      "/v/plain.md": "just a note, no alarm at all",
      "/v/tracker.habits": "@⏰[2026-06-10 07:00]",
      "/v/table.base": "@⏰[2026-06-10 07:00]",
    }), NOW)).toEqual([]);
  });

  // The prefilter must not hide alarms the parser would have found.
  it("keeps the legacy '@⏰ 18:30' token", () => {
    const got = collectVaultAlarms(files({ "/v/old.md": "standup @⏰ 18:30" }), NOW);
    expect(got).toHaveLength(1);
    expect(got[0].spec.time).toBe("18:30");
  });

  it("finds several alarms in one note", () => {
    const got = collectVaultAlarms(files({
      "/v/day.md": "@⏰[2026-06-10 07:00] wake\n\n@⏰[2026-06-10 22:00] sleep",
    }), NOW);
    expect(got).toHaveLength(2);
    expect(got.map((a) => a.line)).toEqual([1, 3]);
  });

  // A sync's conflict copy holds the same alarm until merged: it rang twice and went to
  // the calendar as a second event.
  it("skips conflict copies (ours, Dropbox's, Syncthing's), Windows paths too", () => {
    const alarm = "dentist @⏰[2026-06-10 10:00]";
    const got = collectVaultAlarms(files({
      "/v/Dentist.md": alarm,
      "/v/Dentist.conflict.md": alarm,
      "/v/Dentist.conflict 2.md": alarm,
      "/v/Dentist (John's conflicted copy 2026-06-08).md": alarm,
      "/v/Dentist.sync-conflict-20260608-101500-ABCDEFG.md": alarm,
      "C:\\Users\\me\\Vault/Dentist.conflict.md": alarm,
      "C:\\Users\\me\\Vault\\Dentist.conflict.md": alarm,
      // iCloud's "name 2" reads exactly like a note named so: kept.
      "/v/Dentist 2.md": alarm,
    }), NOW);
    expect(got.map((a) => a.path)).toEqual(["/v/Dentist.md", "/v/Dentist 2.md"]);
  });
});

describe("takeDueSnoozes", () => {
  const note = (body: string) => new Map([["/v/n.md", body]]);
  const [alarm] = collectVaultAlarms(note("call mom @⏰[2026-06-09 12:30]"), NOW);
  const snoozed = () => new Map([[alarm.key, { alarm, fireAt: NOW.getTime() + 10 * 60_000 }]]);

  it("rings a snooze whose alarm is still in the vault once its time comes", () => {
    const s = snoozed();
    expect(takeDueSnoozes(s, [alarm], NOW.getTime())).toEqual([]);
    expect(s.size).toBe(1);
    expect(takeDueSnoozes(s, [alarm], NOW.getTime() + 10 * 60_000)).toEqual([alarm]);
    expect(s.size).toBe(0);
  });

  it("drops a snooze whose alarm was deleted from the note", () => {
    const s = snoozed();
    const live = collectVaultAlarms(note("call mom"), NOW);
    expect(takeDueSnoozes(s, live, NOW.getTime() + 10 * 60_000)).toEqual([]);
    expect(s.size).toBe(0);
  });
});
