import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The dates journal's I/O (noteDatesStore.ts) runs on a fake disk here: reads through
// plugin-fs, writes through vaultFs → the backend's vault_write_text.
const fake = vi.hoisted(() => ({
  files: new Map<string, string>(),
  writes: [] as { path: string; contents: string }[],
  /** Reads of these never answer: an iCloud placeholder downloading while offline. */
  hang: new Set<string>(),
}));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  readTextFile: async (path: string) => {
    if (fake.hang.has(path)) return new Promise<string>(() => {});
    const text = fake.files.get(path);
    if (text === undefined) throw new Error("no such file");
    return text;
  },
  readDir: async (dir: string) => [...fake.files.keys()]
    .filter((p) => p.slice(0, p.lastIndexOf("/")) === dir)
    .map((p) => ({ name: p.slice(p.lastIndexOf("/") + 1), isDirectory: false, isFile: true, isSymlink: false })),
}));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { path: string; contents: string }) => {
    if (cmd !== "vault_write_text") throw new Error(`not a command here: ${cmd}`);
    fake.writes.push(args);
    fake.files.set(args.path, args.contents);
  },
}));

import {
  dayOf,
  dayStart,
  hashText,
  parseJournal,
  readJournal,
  serializeJournal,
  lastActivity,
  asKnownSince,
  mergeJournals,
  reconcileJournal,
  noteWritten,
  noteEdited,
  remapJournal,
  type DatesJournal,
} from "../../alt-text-editor/src/noteDates";

const T = "2026-10-17";
const texts = (o: Record<string, string>) => new Map(Object.entries(o));

describe("days", () => {
  it("dayOf is the local calendar day, dayStart its midnight", () => {
    expect(dayOf(new Date(2026, 9, 17, 23, 59).getTime())).toBe("2026-10-17");
    expect(dayOf(new Date(2026, 0, 5, 0, 1).getTime())).toBe("2026-01-05");
    expect(dayStart("2026-10-17")).toBe(new Date(2026, 9, 17).getTime());
  });

  it("hashText tells texts apart and is stable", () => {
    expect(hashText("a")).toBe(hashText("a"));
    expect(hashText("a")).not.toBe(hashText("b"));
    expect(hashText("")).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("parse / serialize", () => {
  it("round-trips, keys sorted", () => {
    const j: DatesJournal = { "b.md": { c: "2026-10-01", h: "1" }, "a.md": { s: T, e: T, h: "2" } };
    const text = serializeJournal(j);
    expect(parseJournal(text)).toEqual(j);
    expect(text.indexOf("a.md")).toBeLessThan(text.indexOf("b.md"));
  });

  it("drops junk instead of guessing", () => {
    expect(parseJournal("")).toEqual({});
    expect(parseJournal("{oops")).toEqual({});
    // …while readJournal tells a text that isn't a journal file from an empty journal.
    for (const text of ["", "  \n", '{"version":1,"notes":{"a.md":{"c":"2026', "{oops", "{}", '{"notes":[]}', "null"]) {
      expect(readJournal(text)).toBeNull();
    }
    expect(readJournal(serializeJournal({}))).toEqual({});
    expect(parseJournal(JSON.stringify({ notes: { "a.md": { c: "yesterday", h: "1" }, "b.md": 5, "c.md": { e: T } } })))
      .toEqual({ "c.md": { e: T, h: "" } });
  });
});

describe("lastActivity", () => {
  it("edit, else creation, else known-since", () => {
    expect(lastActivity({ c: "2026-01-01", e: "2026-02-01", h: "" })).toBe("2026-02-01");
    expect(lastActivity({ c: "2026-01-01", h: "" })).toBe("2026-01-01");
    expect(lastActivity({ s: T, h: "" })).toBe(T);
    expect(lastActivity(undefined)).toBeUndefined();
  });
});

describe("reconcileJournal", () => {
  it("first run: every note is known since today, nothing invented", () => {
    const { journal } = reconcileJournal({}, texts({ "a.md": "x", "F/b.md": "y" }), T, true);
    expect(journal).toEqual({ "a.md": { s: T, h: hashText("x") }, "F/b.md": { s: T, h: hashText("y") } });
  });

  it("later: a new note was made today", () => {
    const { journal } = reconcileJournal({}, texts({ "a.md": "x" }), T, false);
    expect(journal["a.md"]).toEqual({ c: T, h: hashText("x") });
  });

  it("the same text re-downloaded is no edit; a different text is", () => {
    const j: DatesJournal = { "a.md": { c: "2026-08-01", h: hashText("x") }, "b.md": { s: "2026-09-01", h: hashText("y") } };
    const r = reconcileJournal(j, texts({ "a.md": "x", "b.md": "y2" }), T, false);
    expect(r.journal["a.md"]).toEqual({ c: "2026-08-01", h: hashText("x") });
    expect(r.journal["b.md"]).toEqual({ s: "2026-09-01", e: T, h: hashText("y2") });
    expect(r.changed).toBe(true);
  });

  it("nothing changed: the same object back", () => {
    const j: DatesJournal = { "a.md": { c: "2026-08-01", h: hashText("x") } };
    const r = reconcileJournal(j, texts({ "a.md": "x" }), T, false);
    expect(r.changed).toBe(false);
    expect(r.journal).toBe(j);
  });

  it("a note moved outside the app keeps its dates (matched by text)", () => {
    const j: DatesJournal = { "old/a.md": { c: "2026-08-01", e: "2026-09-01", h: hashText("x") } };
    const r = reconcileJournal(j, texts({ "new/a.md": "x" }), T, false);
    expect(r.journal).toEqual({ "new/a.md": { c: "2026-08-01", e: "2026-09-01", h: hashText("x") } });
  });

  it("a deleted note leaves; one iCloud holds but hasn't downloaded stays", () => {
    const j: DatesJournal = { "gone.md": { c: "2026-08-01", h: "1" }, "cloud.md": { c: "2026-08-02", h: "2" } };
    const r = reconcileJournal(j, texts({}), T, false, new Set(["cloud.md"]));
    expect(r.journal).toEqual({ "cloud.md": { c: "2026-08-02", h: "2" } });
  });
});

describe("app writes and user edits", () => {
  it("an app write records the text; a new note is made today; no edit day", () => {
    let j: DatesJournal = {};
    j = noteWritten(j, "a.md", "x", T).journal;
    expect(j["a.md"]).toEqual({ c: T, h: hashText("x") });
    const again = noteWritten(j, "a.md", "x", T);
    expect(again.changed).toBe(false);
    j = noteWritten({ "b.md": { s: "2026-09-01", h: "0" } }, "b.md", "links rewritten", T).journal;
    expect(j["b.md"]).toEqual({ s: "2026-09-01", h: hashText("links rewritten") });
  });

  it("a user edit sets the edit day; repeating it the same day with the same text changes nothing", () => {
    let j: DatesJournal = { "a.md": { s: "2026-09-01", h: "0" } };
    j = noteEdited(j, "a.md", "x", T).journal;
    expect(j["a.md"]).toEqual({ s: "2026-09-01", e: T, h: hashText("x") });
    expect(noteEdited(j, "a.md", "x", T).changed).toBe(false);
    expect(noteEdited({}, "n.md", "x", T).journal["n.md"]).toEqual({ c: T, e: T, h: hashText("x") });
  });
});

describe("remapJournal", () => {
  it("a note or a folder takes its dates along", () => {
    const j: DatesJournal = { "a.md": { c: T, h: "1" }, "F/b.md": { c: T, h: "2" }, "F2/c.md": { c: T, h: "3" } };
    expect(Object.keys(remapJournal(j, "a.md", "Archive/a.md").journal).sort()).toEqual(["Archive/a.md", "F/b.md", "F2/c.md"]);
    expect(Object.keys(remapJournal(j, "F", "G").journal).sort()).toEqual(["F2/c.md", "G/b.md", "a.md"]);
    expect(remapJournal(j, "nope.md", "x.md").changed).toBe(false);
  });
});

describe("asKnownSince", () => {
  it("what an unread journal took for made then was only known since then", () => {
    expect(asKnownSince({
      "a.md": { c: T, e: T, h: "1" },
      "b.md": { s: "2026-10-01", h: "2" },
      "c.md": { c: T, s: "2026-10-01", h: "3" },
    })).toEqual({
      "a.md": { s: T, e: T, h: "1" },
      "b.md": { s: "2026-10-01", h: "2" },
      "c.md": { s: "2026-10-01", h: "3" },
    });
  });
});

describe("mergeJournals", () => {
  it("later activity wins the edit, the earliest creation stays, gone notes drop", () => {
    const disk: DatesJournal = { "a.md": { c: "2026-08-01", e: "2026-10-16", h: "d" }, "gone.md": { c: T, h: "g" } };
    const mine: DatesJournal = { "a.md": { c: "2026-08-03", e: T, h: "m" }, "b.md": { s: T, h: "b" } };
    const out = mergeJournals(disk, mine, (rel) => rel !== "gone.md");
    expect(out).toEqual({ "a.md": { c: "2026-08-01", e: T, h: "m" }, "b.md": { s: T, h: "b" } });
  });

  it("known creation beats known-since", () => {
    const out = mergeJournals({ "a.md": { s: "2026-09-01", h: "1" } }, { "a.md": { c: "2026-08-01", h: "1" } }, () => true);
    expect(out["a.md"]).toEqual({ c: "2026-08-01", h: "1" });
  });

  it("a known-since day before a creation day stays: that side took an old note for new", () => {
    // The disk's journal knew the note since October; this device read it broken (or not
    // yet) and dated the note today. It wasn't made today.
    const out = mergeJournals({ "Old.md": { s: "2026-10-17", h: "1" } }, { "Old.md": { c: "2026-11-04", h: "1" } }, () => true);
    expect(out["Old.md"]).toEqual({ s: "2026-10-17", h: "1" });
    // Either way round, and the edit day still comes along.
    const back = mergeJournals({ "Old.md": { c: "2026-11-04", e: "2026-11-05", h: "2" } }, { "Old.md": { s: "2026-10-17", h: "1" } }, () => true);
    expect(back["Old.md"]).toEqual({ s: "2026-10-17", e: "2026-11-05", h: "2" });
  });
});

describe("noteDatesStore", () => {
  const ROOT = "/Users/me/Vault";
  const FILE = `${ROOT}/_vault-dates.json`;
  const TODAY = "2026-11-04";
  let store: typeof import("../../alt-text-editor/src/noteDatesStore");
  let vaultFs: typeof import("../../alt-text-editor/src/vaultFs");
  /** A full scan's texts (vault-relative names → absolute paths). */
  const scan = (o: Record<string, string>) => new Map(Object.entries(o).map(([rel, text]) => [`${ROOT}/${rel}`, text]));
  const onDisk = () => parseJournal(fake.files.get(FILE) ?? "");
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 4, 12));
    fake.files.clear();
    fake.writes.length = 0;
    fake.hang.clear();
    vi.resetModules(); // module-level state: a fresh store per test
    store = await import("../../alt-text-editor/src/noteDatesStore");
    vaultFs = await import("../../alt-text-editor/src/vaultFs");
  });
  afterEach(() => { vi.useRealTimers(); });

  it("a vault without the file: its first scan knows every note since today and writes it", async () => {
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    expect(store.noteDatesFor(`${ROOT}/a.md`)).toEqual({ s: TODAY, h: hashText("x") });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onDisk()).toEqual({ "a.md": { s: TODAY, h: hashText("x") } });
  });

  for (const [what, text] of [["emptied mid-download", ""], ["cut off by a sync client", '{"version":1,"notes":{"Old.md":{"s":"2026-10']] as const) {
    it(`a journal ${what} isn't an empty one: no note becomes new today, nothing goes over it, its dates come back once it reads`, async () => {
      fake.files.set(FILE, text);
      await store.reconcileDates(ROOT, scan({ "Old.md": "old", "Made.md": "made" }), new Set());
      expect(store.noteDatesFor(`${ROOT}/Old.md`)).toBeUndefined();
      // An edit meanwhile is kept in memory, not written over the file — within the minute
      // it's waited for (the same text after it is broken for good: see below).
      store.noteDatesEdited(`${ROOT}/Made.md`, "made, edited");
      await vi.advanceTimersByTimeAsync(50_000);
      await store.flushNoteDates();
      expect(fake.writes).toHaveLength(0);
      expect(fake.files.get(FILE)).toBe(text);
      // The download lands; the scan it brings takes the file in.
      fake.files.set(FILE, serializeJournal({ "Old.md": { s: "2026-10-17", h: hashText("old") }, "Made.md": { c: "2026-10-20", h: hashText("made") } }));
      await store.reconcileDates(ROOT, scan({ "Old.md": "old", "Made.md": "made, edited" }), new Set());
      expect(store.noteDatesFor(`${ROOT}/Old.md`)).toEqual({ s: "2026-10-17", h: hashText("old") });
      expect(store.noteDatesFor(`${ROOT}/Made.md`)).toEqual({ c: "2026-10-20", e: TODAY, h: hashText("made, edited") });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(onDisk()["Old.md"]).toEqual({ s: "2026-10-17", h: hashText("old") });
      expect(onDisk()["Made.md"]).toEqual({ c: "2026-10-20", e: TODAY, h: hashText("made, edited") });
    });
  }

  it("iCloud's stub of the file (not downloaded) isn't a first run: nothing is written where the real one lives", async () => {
    fake.files.set(`${ROOT}/._vault-dates.json.icloud`, "");
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(fake.writes).toHaveLength(0);
    expect(store.noteDatesFor(`${ROOT}/a.md`)).toBeUndefined();
  });

  it("a journal read here and broken later: waits, and the same broken text a minute on is kept aside", async () => {
    fake.files.set(FILE, serializeJournal({ "a.md": { c: "2026-10-01", h: hashText("x") } }));
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    const cut = '{"version":1,"notes":{"a.md":{';
    fake.files.set(FILE, cut);
    store.noteDatesEdited(`${ROOT}/a.md`, "x2");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fake.writes).toHaveLength(0); // half a file another computer is still writing
    await vi.advanceTimersByTimeAsync(60_000);
    const aside = fake.writes.find((w) => /\/_vault-dates\.broken-[\d-]+T[\d-]+\.json$/.test(w.path));
    expect(aside?.contents).toBe(cut);
    expect(onDisk()).toEqual({ "a.md": { c: "2026-10-01", e: TODAY, h: hashText("x2") } });
  });

  it("flushNoteDates writes what waits for its write at once (quit, reload, a vault switch)", async () => {
    fake.files.set(FILE, serializeJournal({ "a.md": { c: "2026-10-01", h: hashText("x") } }));
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    store.noteDatesEdited(`${ROOT}/a.md`, "x2");
    await settle();
    expect(fake.writes).toHaveLength(0);
    await store.flushNoteDates();
    expect(onDisk()["a.md"]).toEqual({ c: "2026-10-01", e: TODAY, h: hashText("x2") });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.writes).toHaveLength(1); // the timer it replaced doesn't write again
  });

  it("Undo of a delete gives the notes their dates back, after the journal was written without them", async () => {
    const keep = { c: "2025-03-01", h: hashText("k") };
    fake.files.set(FILE, serializeJournal({ "Ideas.md": { c: "2025-01-15", h: hashText("idea") }, "F/b.md": { c: "2025-02-01", h: hashText("b") }, "Keep.md": keep }));
    await store.reconcileDates(ROOT, scan({ "Ideas.md": "idea", "F/b.md": "b", "Keep.md": "k" }), new Set());
    const back = store.noteDatesBackup([`${ROOT}/Ideas.md`, `${ROOT}/F`]);
    expect(Object.keys(back?.entries ?? {}).sort()).toEqual(["F/b.md", "Ideas.md"]);
    // Deleted: the scan after it drops them, and the journal is written so.
    await store.reconcileDates(ROOT, scan({ "Keep.md": "k" }), new Set());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onDisk()).toEqual({ "Keep.md": keep });
    // Undo writes them back — "made today" by their writes — and gives the dates back.
    await vaultFs.writeTextFile(`${ROOT}/Ideas.md`, "idea");
    await vaultFs.writeTextFile(`${ROOT}/F/b.md`, "b");
    store.noteDatesRestore(back, new Set([`${ROOT}/Ideas.md`, `${ROOT}/F/b.md`]));
    await settle();
    await store.reconcileDates(ROOT, scan({ "Ideas.md": "idea", "F/b.md": "b", "Keep.md": "k" }), new Set());
    expect(store.noteDatesFor(`${ROOT}/Ideas.md`)).toEqual({ c: "2025-01-15", h: hashText("idea") });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onDisk()).toEqual({ "F/b.md": { c: "2025-02-01", h: hashText("b") }, "Ideas.md": { c: "2025-01-15", h: hashText("idea") }, "Keep.md": keep });
  });

  it("a folder the scan left out (it never lists) keeps its notes' dates, on disk too", async () => {
    const plan = { c: "2025-01-15", h: hashText("plan") };
    fake.files.set(FILE, serializeJournal({ "Locked/Plan.md": plan, "Locked notes/x.md": { c: "2025-02-01", h: hashText("x") }, "Ideas.md": { c: "2025-01-10", h: hashText("idea") } }));
    // A first scan: nothing of Locked in the texts, as it couldn't be listed.
    await store.reconcileDates(ROOT, scan({ "Ideas.md": "idea" }), new Set(), [`${ROOT}/Locked`]);
    expect(store.noteDatesFor(`${ROOT}/Locked/Plan.md`)).toEqual(plan);
    // A neighbour with a longer name isn't in it: gone is gone.
    expect(store.noteDatesFor(`${ROOT}/Locked notes/x.md`)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onDisk()["Locked/Plan.md"]).toEqual(plan);
    expect(onDisk()["Locked notes/x.md"]).toBeUndefined();
  });

  it("Undo doesn't give a deleted note's day to a new note made at its path meanwhile (not written back)", async () => {
    fake.files.set(FILE, serializeJournal({ "Ideas.md": { c: "2025-01-15", h: hashText("idea") } }));
    await store.reconcileDates(ROOT, scan({ "Ideas.md": "idea" }), new Set());
    const back = store.noteDatesBackup([`${ROOT}/Ideas.md`]);
    await store.reconcileDates(ROOT, scan({}), new Set());
    // A new "Ideas" within the toast's seconds; Undo leaves it alone (restoreBackup skips it).
    await vaultFs.writeTextFile(`${ROOT}/Ideas.md`, "a new idea");
    store.noteDatesRestore(back, new Set());
    await settle();
    expect(store.noteDatesFor(`${ROOT}/Ideas.md`)).toEqual({ c: TODAY, h: hashText("a new idea") });
  });

  it("while the file is unread, notes saved meanwhile show no dates and the automations see none", async () => {
    fake.files.set(FILE, "");
    await store.reconcileDates(ROOT, scan({ "Old.md": "old" }), new Set());
    let heard = 0;
    store.subscribeNoteDates(() => { heard++; });
    // An old note saved (the app's write, then the save's edit): not "created today".
    await vaultFs.writeTextFile(`${ROOT}/Old.md`, "old, saved");
    store.noteDatesEdited(`${ROOT}/Old.md`, "old, saved");
    await settle();
    expect(store.noteDatesFor(`${ROOT}/Old.md`)).toBeUndefined();
    expect(store.createdTimes().size).toBe(0); // a "New note" automation would run on it
    expect(store.lastChangeTimes().size).toBe(0);
    // The file lands: the note's history is under it, and the status bar hears of it.
    fake.files.set(FILE, serializeJournal({ "Old.md": { s: "2026-10-17", h: hashText("old") } }));
    heard = 0;
    await store.reconcileDates(ROOT, scan({ "Old.md": "old, saved" }), new Set());
    expect(store.noteDatesFor(`${ROOT}/Old.md`)).toEqual({ s: "2026-10-17", e: TODAY, h: hashText("old, saved") });
    expect(store.createdTimes().has(`${ROOT}/Old.md`)).toBe(false);
    expect(store.lastChangeTimes().get(`${ROOT}/Old.md`)).toBe(new Date(2026, 10, 4).getTime());
    expect(heard).toBeGreaterThan(0);
  });

  it("an unread file is read again when the watcher sees it land (no scan comes for it), not for other paths", async () => {
    fake.files.set(FILE, "");
    await store.reconcileDates(ROOT, scan({ "Old.md": "old" }), new Set());
    let heard = 0;
    store.subscribeNoteDates(() => { heard++; });
    fake.files.set(FILE, serializeJournal({ "Old.md": { s: "2026-10-17", h: hashText("old") } }));
    store.noteDatesDiskChanged([`${ROOT}/Old.md`]);
    await settle();
    expect(store.noteDatesFor(`${ROOT}/Old.md`)).toBeUndefined();
    // As Windows' watcher reports it: "\" only.
    store.noteDatesDiskChanged([`${ROOT}/_vault-dates.json`.replace(/\//g, "\\")]);
    await settle();
    expect(store.noteDatesFor(`${ROOT}/Old.md`)).toEqual({ s: "2026-10-17", h: hashText("old") });
    expect(heard).toBeGreaterThan(0);
    expect(fake.writes).toHaveLength(0); // nothing of ours to add: not written back
  });

  it("a broken file's minute counts from its first sight: the next save's 5 s write and a flush don't cut it short", async () => {
    fake.files.set(FILE, serializeJournal({ "a.md": { c: "2026-10-01", h: hashText("x") } }));
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    const cut = '{"version":1,"notes":{"a.md":{';
    fake.files.set(FILE, cut);
    store.noteDatesEdited(`${ROOT}/a.md`, "x2");
    await vi.advanceTimersByTimeAsync(5_000); // seen broken: a minute from now
    store.noteDatesEdited(`${ROOT}/a.md`, "x3");
    await vi.advanceTimersByTimeAsync(10_000); // that save's own 5 s write
    await store.flushNoteDates(); // a reload
    expect(fake.writes).toHaveLength(0);
    expect(fake.files.get(FILE)).toBe(cut);
    // The other computer finishes its write within the minute (it knew the note longer):
    // what it wrote is merged in, not written over.
    fake.files.set(FILE, serializeJournal({ "a.md": { c: "2026-09-01", h: hashText("x") } }));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fake.writes.some((w) => /\.broken-/.test(w.path))).toBe(false);
    expect(onDisk()).toEqual({ "a.md": { c: "2026-09-01", e: TODAY, h: hashText("x3") } });
  });

  it("…and the same broken text a full minute after its first sight is kept aside and written over", async () => {
    fake.files.set(FILE, serializeJournal({ "a.md": { c: "2026-10-01", h: hashText("x") } }));
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    const cut = '{"version":1,"notes":{"a.md":{';
    fake.files.set(FILE, cut);
    store.noteDatesEdited(`${ROOT}/a.md`, "x2");
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fake.writes).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fake.writes.find((w) => /\.broken-/.test(w.path))?.contents).toBe(cut);
    expect(onDisk()).toEqual({ "a.md": { c: "2026-10-01", e: TODAY, h: hashText("x2") } });
  });

  const journalWrites = () => fake.writes.filter((w) => /\/_vault-dates[^/]*\.json$/.test(w.path));

  for (const [what, text] of [["emptied", ""], ["cut off", '{"version":1,"notes":{"Old.md":{"s":"2026-10']] as const) {
    it(`a journal ${what} when the vault opens and the same a minute on is broken for good: kept aside, a journal starts afresh, no note new today`, async () => {
      fake.files.set(FILE, text);
      const contents = scan({ "Old.md": "old", "Other.md": "other" });
      await store.reconcileDates(ROOT, contents, new Set());
      // An old note saved meanwhile (the app's write, then the save's edit).
      contents.set(`${ROOT}/Old.md`, "old, saved");
      await vaultFs.writeTextFile(`${ROOT}/Old.md`, "old, saved");
      store.noteDatesEdited(`${ROOT}/Old.md`, "old, saved");
      await vi.advanceTimersByTimeAsync(59_000);
      expect(journalWrites()).toHaveLength(0);
      expect(store.noteDatesFor(`${ROOT}/Old.md`)).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1_000);
      // Its text kept aside (an empty one has none), ours over it.
      expect(journalWrites().find((w) => /\.broken-/.test(w.path))?.contents).toBe(text || undefined);
      const saved = { s: TODAY, e: TODAY, h: hashText("old, saved") };
      expect(onDisk()).toEqual({ "Old.md": saved, "Other.md": { s: TODAY, h: hashText("other") } });
      expect(store.noteDatesFor(`${ROOT}/Old.md`)).toEqual(saved);
      expect(store.createdTimes().size).toBe(0); // no "New note" automation runs on them
      expect(store.lastChangeTimes().get(`${ROOT}/Other.md`)).toBe(new Date(2026, 10, 4).getTime());
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(journalWrites()).toHaveLength(text ? 2 : 1); // written once
    });
  }

  it("…even with nothing written meanwhile (a session only reading): looked at again a minute on", async () => {
    const cut = '{"version":1,"notes":{"a.md":';
    fake.files.set(FILE, cut);
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(journalWrites().find((w) => /\.broken-/.test(w.path))?.contents).toBe(cut);
    expect(onDisk()).toEqual({ "a.md": { s: TODAY, h: hashText("x") } });
  });

  it("a file that never read, landing whole after ours went over it: its days come back with the next write", async () => {
    fake.files.set(FILE, "");
    const contents = scan({ "Old.md": "old" });
    await store.reconcileDates(ROOT, contents, new Set());
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onDisk()).toEqual({ "Old.md": { s: TODAY, h: hashText("old") } });
    // The other computer's whole file comes in over ours; the next save merges it.
    fake.files.set(FILE, serializeJournal({ "Old.md": { c: "2025-01-15", h: hashText("old") } }));
    store.noteDatesEdited(`${ROOT}/Old.md`, "old, edited");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onDisk()).toEqual({ "Old.md": { c: "2025-01-15", e: TODAY, h: hashText("old, edited") } });
  });

  it("an unread file deleted meanwhile: a journal starts afresh, a note saved meanwhile is only known since", async () => {
    fake.files.set(FILE, "");
    const contents = scan({ "Old.md": "old" });
    await store.reconcileDates(ROOT, contents, new Set());
    contents.set(`${ROOT}/Old.md`, "old, saved");
    await vaultFs.writeTextFile(`${ROOT}/Old.md`, "old, saved");
    store.noteDatesEdited(`${ROOT}/Old.md`, "old, saved");
    await settle();
    fake.files.delete(FILE);
    store.noteDatesDiskChanged([FILE]);
    await settle();
    const saved = { s: TODAY, e: TODAY, h: hashText("old, saved") };
    expect(store.noteDatesFor(`${ROOT}/Old.md`)).toEqual(saved);
    expect(store.createdTimes().size).toBe(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onDisk()).toEqual({ "Old.md": saved });
  });

  it("a read of the last vault's file that hangs doesn't hold the next vault's writes", async () => {
    fake.files.set(FILE, serializeJournal({ "a.md": { c: "2026-10-01", h: hashText("x") } }));
    await store.reconcileDates(ROOT, scan({ "a.md": "x" }), new Set());
    store.noteDatesEdited(`${ROOT}/a.md`, "x2");
    fake.hang.add(FILE);
    await vi.advanceTimersByTimeAsync(5_000); // its write reads the file, and waits for ever
    const other = "/Users/me/Other";
    await store.reconcileDates(other, new Map([[`${other}/b.md`, "y"]]), new Set());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(parseJournal(fake.files.get(`${other}/_vault-dates.json`) ?? "")).toEqual({ "b.md": { s: TODAY, h: hashText("y") } });
    store.noteDatesEdited(`${other}/b.md`, "y2");
    await settle();
    await store.flushNoteDates(); // a quit there doesn't wait on the old vault's read either
    expect(parseJournal(fake.files.get(`${other}/_vault-dates.json`) ?? "")["b.md"]).toEqual({ s: TODAY, e: TODAY, h: hashText("y2") });
  });
});
