import { describe, it, expect, vi, afterEach } from "vitest";
import { NoteSaves, RETRY_MS, FLUSH_RETRY_GAP_MS, type KeptSave } from "../../alt-text-editor/src/noteSaves";
import { keepConflictCopy } from "../../alt-text-editor/src/editorUtils";

const A = "/v/A.md";
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A disk whose note writes wait till the test lets each through or fails it (a Windows
 *  lock holding the rename); conflict copies are written at once. */
function makeDisk(files: Record<string, string>) {
  const disk = new Map(Object.entries(files));
  const held: { path: string; content: string; settle: (ok: boolean) => void }[] = [];
  const fs = {
    readTextFile: async (p: string) => { const text = disk.get(p); if (text === undefined) throw new Error("not found"); return text; },
    writeTextFile: async (p: string, c: string) => { disk.set(p, c); },
    exists: async (p: string) => disk.has(p),
  };
  const write = (path: string, content: string) => new Promise<void>((resolve, reject) => {
    held.push({ path, content, settle: (ok) => { if (ok) { disk.set(path, content); resolve(); } else reject(new Error("Access is denied. (os error 5)")); } });
  });
  /** The next held write through (or failed). */
  const settle = async (ok: boolean) => { await tick(); const w = held.shift(); if (!w) throw new Error("no write held"); w.settle(ok); await tick(); return w.content; };
  return { disk, held, fs, write, settle };
}

/** What EditorPane's writeSave does with a snapshot, in its turn: over the kept base for a
 *  save written again, else over the text a write before it kept as a copy, else over the
 *  disk text this pane last knew; a conflict copy first if the disk changed elsewhere; kept
 *  for a retry if the write fails. `retry` is the timer's, `flush` a flush's (flushSave). */
function pane(saves: NoteSaves, d: ReturnType<typeof makeDisk>) {
  const lastSaved = new Map<string, string>();
  const conflicts: string[] = [];
  const write = (snap: { path: string; content: string; gen: number }, kept?: KeptSave) =>
    saves.inTurn(snap.path, snap.gen, async () => {
      let base = kept ? kept.base : saves.baseOf(snap.path, lastSaved.get(snap.path));
      try {
        const theirs = await keepConflictCopy(snap.path, snap.content, base, d.fs);
        if (theirs !== null) { base = theirs; saves.copied(snap.path, theirs); conflicts.push(theirs); }
        await d.write(snap.path, snap.content);
        lastSaved.set(snap.path, snap.content);
        saves.written(snap.path, snap.gen, snap.content);
      } catch {
        saves.failed(snap.path, { content: snap.content, base, gen: snap.gen });
      }
    });
  const typed = (content: string, path = A) => ({ path, content, gen: saves.typed(path) });
  const again = (all: [string, KeptSave][]) => Promise.all(all.map(([path, k]) => write({ path, content: k.content, gen: k.gen }, k)));
  const retry = () => again(saves.takeAll());
  const flush = (now?: number) => again(saves.takeStale(now));
  return { lastSaved, conflicts, write, typed, retry, flush };
}

const copiesOf = (d: ReturnType<typeof makeDisk>) => [...d.disk.keys()].filter((k) => k.includes("conflict"));

describe("NoteSaves: the writes of a note, one after another", () => {
  it("two saves overlap and the first fails: the newer text lands, the older never comes back, no conflict copy", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p = pane(saves, d);
    p.lastSaved.set(A, "B");
    const first = p.write(p.typed("C1"));
    await tick();
    const second = p.write(p.typed("C2")); // the autosave delay is over while the first is held
    await tick();
    expect(d.held.map((w) => w.content)).toEqual(["C1"]); // the second waits for its turn
    await d.settle(false); // the lock: the first gives up
    expect(saves.kept(A)).toBeUndefined(); // newer text holds it — not kept for a retry
    expect(await d.settle(true)).toBe("C2");
    await Promise.all([first, second]);
    await p.retry();
    expect(d.held).toEqual([]);
    expect(d.disk.get(A)).toBe("C2");
    expect([...d.disk.keys()]).toEqual([A]);
    expect(p.conflicts).toEqual([]);
  });

  it("both go through, the first slowly: the disk ends with the newer text", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p = pane(saves, d);
    p.lastSaved.set(A, "B");
    void p.write(p.typed("C1"));
    await tick();
    void p.write(p.typed("C2"));
    expect(await d.settle(true)).toBe("C1");
    expect(await d.settle(true)).toBe("C2");
    expect(d.disk.get(A)).toBe("C2");
    expect(p.conflicts).toEqual([]); // the second compares with the first, written just before it
  });

  it("a snapshot replaced while it waits for its turn isn't written", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p = pane(saves, d);
    void p.write(p.typed("C1"));
    await tick();
    const second = p.write(p.typed("C2"));
    p.typed("C3"); // typed on: queued, its own save comes later
    await d.settle(true);
    expect(await second).toBe(false);
    expect(d.held).toEqual([]);
    expect(d.disk.get(A)).toBe("C1");
  });

  it("a save that fails while it's the newest is kept, and a retry writes it", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p = pane(saves, d);
    p.lastSaved.set(A, "B");
    void p.write(p.typed("C1"));
    await d.settle(false);
    expect(saves.kept(A)).toMatchObject({ content: "C1", base: "B" });
    expect(saves.keptPaths()).toEqual([A]);
    void p.retry();
    expect(saves.busy(A)).toBe(true); // taken out to be written: still not on disk
    await d.settle(true);
    expect(saves.kept(A)).toBeUndefined();
    expect(d.disk.get(A)).toBe("C1");
  });

  it("typing in the note again, in any pane, supersedes a kept save: its text holds it", () => {
    const saves = new NoteSaves();
    const gen = saves.typed(A);
    expect(saves.failed(A, { content: "C1", base: "B", gen })).toBe(true);
    saves.typed(A);
    expect(saves.kept(A)).toBeUndefined();
  });

  it("a retry while the disk changed elsewhere makes one conflict copy, not one per retry", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p = pane(saves, d);
    p.lastSaved.set(A, "B");
    void p.write(p.typed("OURS"));
    await d.settle(false);
    d.disk.set(A, "THEIRS"); // a sync lands while the note is locked for us
    for (let i = 0; i < 3; i++) { void p.retry(); await d.settle(false); }
    expect(p.conflicts).toEqual(["THEIRS"]);
    expect(saves.kept(A)?.base).toBe("THEIRS");
    void p.retry();
    await d.settle(true);
    expect(d.disk.get(A)).toBe("OURS");
    expect([...d.disk.keys()].filter((k) => k.includes("conflict"))).toHaveLength(1);
  });

  it("typing on after a conflict copy while the lock holds makes no more copies, in any pane", async () => {
    // A sync changed the note, Defender then holds it: the first save keeps their text as a
    // copy and fails; each autosave after it (the typing on, the other pane's) compared with
    // the text from before the sync and made one more.
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p1 = pane(saves, d);
    const p2 = pane(saves, d);
    p1.lastSaved.set(A, "B");
    p2.lastSaved.set(A, "B");
    d.disk.set(A, "THEIRS");
    void p1.write(p1.typed("OURS"));
    await d.settle(false);
    void p1.write(p1.typed("OURS MORE"));
    await d.settle(false);
    void p2.write(p2.typed("OURS MORE AGAIN"));
    await d.settle(false);
    expect(copiesOf(d)).toHaveLength(1);
    expect([...p1.conflicts, ...p2.conflicts]).toEqual(["THEIRS"]);
    // The lock goes: ours lands over their text without another copy.
    void p1.write(p1.typed("OURS MORE AGAIN DONE"));
    await d.settle(true);
    expect(d.disk.get(A)).toBe("OURS MORE AGAIN DONE");
    expect(copiesOf(d)).toHaveLength(1);
    // Once ours is on disk the copied text is no base any more: a new change elsewhere
    // still gets its own copy.
    d.disk.set(A, "THEIRS AGAIN");
    void p1.write(p1.typed("NEXT"));
    await d.settle(true);
    expect(p1.conflicts).toEqual(["THEIRS", "THEIRS AGAIN"]);
  });

  it("two saves overlap over a changed disk and the first fails: one copy, not two", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p = pane(saves, d);
    p.lastSaved.set(A, "B");
    d.disk.set(A, "THEIRS");
    void p.write(p.typed("C1"));
    await tick();
    void p.write(p.typed("C2"));
    await d.settle(false); // copied, then failed — and not kept: C2 holds it
    expect(saves.kept(A)).toBeUndefined();
    expect(await d.settle(true)).toBe("C2");
    expect(p.conflicts).toEqual(["THEIRS"]);
    expect(copiesOf(d)).toHaveLength(1);
  });

  it("the copied text follows a rename and goes with a deleted note", () => {
    const saves = new NoteSaves();
    saves.copied("/v/Old.md", "THEIRS");
    saves.retarget((p) => (p === "/v/Old.md" ? "/v/New.md" : p));
    expect(saves.baseOf("/v/New.md", "B")).toBe("THEIRS");
    expect(saves.baseOf("/v/Old.md", "B")).toBe("B");
    saves.forget("/v/New.md");
    expect(saves.baseOf("/v/New.md", "B")).toBe("B");
  });
});

describe("NoteSaves: a flush round over the panes", () => {
  it("each pane's flush in turn tries a kept save once in all, not once per pane", async () => {
    // App flushes the panes one after another (a rename, a quit). A lock holds the note:
    // each pane's flush took the kept save again, ~1.3 s a try on Windows.
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const panes = [pane(saves, d), pane(saves, d), pane(saves, d)];
    panes[0].lastSaved.set(A, "B");
    void panes[0].write(panes[0].typed("C1"));
    await d.settle(false);
    let tries = 0;
    for (const [i, p] of panes.entries()) {
      // The first flush comes a while after the autosave failed; the others right after it.
      const round = p.flush(i === 0 ? Date.now() + FLUSH_RETRY_GAP_MS : undefined);
      await tick();
      if (d.held.length) { tries++; await d.settle(false); }
      await round;
    }
    expect(tries).toBe(1);
    expect(saves.kept(A)?.content).toBe("C1"); // still kept: the timer writes it once the lock goes
    void panes[2].retry(); // the timer's retry takes it, tried a moment ago or not
    expect(await d.settle(true)).toBe("C1");
    expect(saves.keptPaths()).toEqual([]);
  });

  it("a flush skips only saves tried within the gap; the time follows a rename", () => {
    const saves = new NoteSaves();
    saves.failed("/v/Old.md", { content: "x", base: "B", gen: saves.typed("/v/Old.md") }, 1000);
    saves.failed("/v/Other.md", { content: "y", base: "B", gen: saves.typed("/v/Other.md") }, 1000 - FLUSH_RETRY_GAP_MS);
    saves.retarget((p) => (p === "/v/Old.md" ? "/v/New.md" : p));
    expect(saves.takeStale(1000 + FLUSH_RETRY_GAP_MS - 1).map(([p]) => p)).toEqual(["/v/Other.md"]);
    expect(saves.keptPaths()).toEqual(["/v/New.md"]);
    expect(saves.takeStale(1000 + FLUSH_RETRY_GAP_MS).map(([p]) => p)).toEqual(["/v/New.md"]);
    expect(saves.keptPaths()).toEqual([]);
  });
});

describe("NoteSaves: panes", () => {
  it("a pane's retry doesn't write its older text over what another pane typed since", async () => {
    // A in two panes. P1's save fails, P1 goes to another note; the user types in P2, whose
    // save fails too; the lock clears and P1's timer runs first.
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const p1 = pane(saves, d);
    const p2 = pane(saves, d);
    p1.lastSaved.set(A, "B");
    p2.lastSaved.set(A, "B");
    void p1.write(p1.typed("C1"));
    await d.settle(false);
    void p2.write(p2.typed("C1 C2")); // P2 holds P1's typing (mirrored)
    await d.settle(false);
    expect(saves.kept(A)?.content).toBe("C1 C2");
    void p1.retry();
    expect(await d.settle(true)).toBe("C1 C2");
    expect(d.disk.get(A)).toBe("C1 C2");
    expect(saves.keptPaths()).toEqual([]);
    expect(p1.conflicts).toEqual([]);
  });

  it("a pane closed with a failed save leaves it to the others: they open the note with it, and typing there supersedes it", async () => {
    const saves = new NoteSaves();
    const d = makeDisk({ [A]: "B" });
    const closed = pane(saves, d);
    closed.lastSaved.set(A, "B");
    void closed.write(closed.typed("C1"));
    await d.settle(false); // its last flush fails as the split closes
    // The pane left opens A: the text not written yet, not the disk's.
    expect(saves.kept(A)?.content ?? d.disk.get(A)).toBe("C1");
    const left = pane(saves, d);
    left.lastSaved.set(A, "B");
    void left.write(left.typed("C1 C2"));
    await d.settle(true);
    await closed.retry(); // the app's retry timer, later
    expect(d.held).toEqual([]);
    expect(d.disk.get(A)).toBe("C1 C2");
    expect(closed.conflicts).toEqual([]);
  });

  it("an older write landing doesn't drop a newer kept save: that one stands on the written text", () => {
    const saves = new NoteSaves();
    const older = saves.typed(A);
    const newer = saves.typed(A);
    saves.failed(A, { content: "C2", base: "B", gen: newer });
    saves.written(A, older, "C1");
    expect(saves.kept(A)).toEqual({ content: "C2", base: "C1", gen: newer });
    saves.written(A, newer, "C2");
    expect(saves.kept(A)).toBeUndefined();
  });

  it("a mirrored snapshot is as new as the one typed", () => {
    const saves = new NoteSaves();
    const gen = saves.typed(A);
    expect(saves.current(A)).toBe(gen);
    expect(saves.isNewest(A, saves.current(A))).toBe(true);
    expect(saves.isNewest(A, gen - 1)).toBe(false);
    expect(saves.current("/v/never.md")).toBe(0);
  });
});

describe("NoteSaves: bookkeeping", () => {
  it("busy, settled and idle follow the writes under way", async () => {
    const saves = new NoteSaves();
    let release = () => {};
    const held = new Promise<void>((r) => { release = r; });
    void saves.inTurn(A, saves.typed(A), () => held);
    expect(saves.busy(A)).toBe(true);
    expect(saves.busy("/v/B.md")).toBe(false);
    expect(saves.busyPaths()).toEqual([A]); // a quit cut short names it
    let idle = false;
    void saves.idle().then(() => { idle = true; });
    let settled = false;
    void saves.settled(A).then(() => { settled = true; });
    await tick();
    expect(idle || settled).toBe(false);
    release();
    await tick();
    expect(idle && settled).toBe(true);
    expect(saves.busy(A)).toBe(false);
    expect(saves.busyPaths()).toEqual([]);
  });

  it("a write the autosave timer starts while a flush waits isn't in that wait, but in the next one (flushSave waits again at its end)", async () => {
    const saves = new NoteSaves();
    let releaseFirst = () => {}, releaseSecond = () => {};
    void saves.inTurn(A, saves.typed(A), () => new Promise<void>((r) => { releaseFirst = r; }));
    let first = false;
    void saves.idle().then(() => { first = true; });
    void saves.inTurn(A, saves.typed(A), () => new Promise<void>((r) => { releaseSecond = r; }));
    releaseFirst();
    await tick();
    expect(first).toBe(true);
    let last = false;
    void saves.idle().then(() => { last = true; });
    await tick();
    expect(last).toBe(false); // the second write is still under way
    releaseSecond();
    await tick();
    expect(last).toBe(true);
  });

  it("a write that throws doesn't stop the next one", async () => {
    const saves = new NoteSaves();
    const first = saves.inTurn(A, saves.typed(A), async () => { throw new Error("boom"); });
    await expect(first).rejects.toThrow("boom");
    expect(await saves.inTurn(A, saves.typed(A), async () => {})).toBe(true);
  });

  it("kept saves follow a rename, and go with a deleted folder", () => {
    const saves = new NoteSaves();
    const gen = saves.typed("/v/Old/A.md");
    saves.failed("/v/Old/A.md", { content: "x", base: undefined, gen });
    saves.failed("/v/Oldies.md", { content: "y", base: undefined, gen: saves.typed("/v/Oldies.md") });
    const remap = (p: string) => (p.startsWith("/v/Old/") ? "/v/New/" + p.slice("/v/Old/".length) : p);
    saves.retarget(remap);
    saves.retarget(remap); // every pane calls it
    expect(saves.keptPaths().sort()).toEqual(["/v/New/A.md", "/v/Oldies.md"]);
    expect(saves.isNewest("/v/New/A.md", gen)).toBe(true);
    saves.forget("/v/New");
    expect(saves.keptPaths()).toEqual(["/v/Oldies.md"]);
  });
});

describe("NoteSaves: the retry timer", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("one timer for the app, the waits growing; the newest retry asked for runs", () => {
    vi.useFakeTimers();
    const saves = new NoteSaves();
    const first = vi.fn();
    const second = vi.fn();
    saves.retryLater(first);
    saves.retryLater(second); // one timer: the newer pane's retry runs on it
    vi.advanceTimersByTime(RETRY_MS[0]);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    saves.retryLater(second);
    vi.advanceTimersByTime(RETRY_MS[0]);
    expect(second).toHaveBeenCalledTimes(1); // the second wait is longer
    vi.advanceTimersByTime(RETRY_MS[1] - RETRY_MS[0]);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it("a write that goes through starts the waits over; a retry made now cancels the timer's", () => {
    vi.useFakeTimers();
    const saves = new NoteSaves();
    const retry = vi.fn();
    for (let i = 0; i < 3; i++) { saves.retryLater(retry); vi.advanceTimersByTime(RETRY_MS[4]); }
    expect(retry).toHaveBeenCalledTimes(3);
    saves.written(A, saves.typed(A), "x");
    saves.retryLater(retry);
    vi.advanceTimersByTime(RETRY_MS[0]);
    expect(retry).toHaveBeenCalledTimes(4);
    saves.retryLater(retry);
    saves.cancelRetry();
    vi.advanceTimersByTime(RETRY_MS[4]);
    expect(retry).toHaveBeenCalledTimes(4);
  });
});
