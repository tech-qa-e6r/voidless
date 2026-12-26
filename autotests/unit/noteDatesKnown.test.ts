import { describe, it, expect, vi } from "vitest";

// The vault's files as the dates store reads them, and a write that goes nowhere.
const fs = vi.hoisted(() => ({ files: new Map<string, string>() }));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  readTextFile: async (p: string) => {
    const text = fs.files.get(p);
    if (text === undefined) throw new Error(`not there: ${p}`);
    return text;
  },
  readDir: async (dir: string) => [...fs.files.keys()].filter((p) => p.startsWith(`${dir}/`)).map((p) => ({ name: p.slice(dir.length + 1) })),
}));
vi.mock("../../alt-text-editor/src/vaultFs", () => ({ setVaultWriteListener: () => {}, writeTextFile: async () => {} }));

import {
  createdTimes, datesKnown, knownSinceTimes, lastChangeTimes, openDatesJournal, reconcileDates, subscribeNoteDates,
} from "../../alt-text-editor/src/noteDatesStore";

// The automations' Date blocks wait until the dates are known (nodeRun's datesReady): an
// unread journal is every note "without a date", and "no" to "changed lately" moved them all.

const journal = (notes: Record<string, Record<string, string>>) => JSON.stringify({ version: 1, notes });

describe("datesKnown — the open vault's note dates can be gone by", () => {
  it("once the journal is read and a scan dated the notes — not before", async () => {
    fs.files.set("/a/_vault-dates.json", journal({ "x.md": { c: "2026-01-02", h: "1" }, "old.md": { s: "2025-05-01", h: "2" } }));
    expect(datesKnown()).toBe(false);
    await openDatesJournal("/a");
    expect(datesKnown()).toBe(false); // read, but the scan hasn't landed yet
    await reconcileDates("/a", new Map([["/a/x.md", "x"], ["/a/old.md", "y"]]), new Set());
    expect(datesKnown()).toBe(true);
    expect([...createdTimes().keys()]).toEqual(["/a/x.md"]);
    expect([...knownSinceTimes().keys()]).toEqual(["/a/old.md"]);
  });

  it("a journal there but not readable (half synced): not known", async () => {
    fs.files.set("/b/_vault-dates.json", "{ \"notes\": ");
    await reconcileDates("/b", new Map([["/b/x.md", "x"]]), new Set());
    expect(datesKnown()).toBe(false);
  });

  it("no journal yet: the first scan dates the notes — known", async () => {
    fs.files.set("/c/x.md", "x");
    await reconcileDates("/c", new Map([["/c/x.md", "x"]]), new Set());
    expect(datesKnown()).toBe(true);
  });

  it("known after a scan that moved no date: said all the same, so a canvas counts again (runtime-5)", async () => {
    fs.files.set("/d/_vault-dates.json", journal({}));
    await openDatesJournal("/d");
    let told = 0;
    const stop = subscribeNoteDates(() => { told++; });
    await reconcileDates("/d", new Map(), new Set());
    stop();
    expect(datesKnown()).toBe(true);
    expect(told).toBeGreaterThan(0);
  });

  it("the day maps are built once per journal, not on every ask (runtime-9)", async () => {
    fs.files.set("/e/_vault-dates.json", journal({ "x.md": { c: "2026-01-02", h: "1" } }));
    await reconcileDates("/e", new Map([["/e/x.md", "x"]]), new Set());
    expect(lastChangeTimes()).toBe(lastChangeTimes());
    expect(createdTimes()).toBe(createdTimes());
    expect(knownSinceTimes()).toBe(knownSinceTimes());
    expect([...createdTimes().keys()]).toEqual(["/e/x.md"]);
  });
});
