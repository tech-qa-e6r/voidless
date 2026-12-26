import { describe, it, expect, vi, afterEach } from "vitest";
import { createRestoreGuard, RESTORING_KEY, RESTORE_SETTLE_MS } from "../../alt-text-editor/src/sessionRestoreGuard";

/** The settings store as the guard uses it, in memory; `saved` is what reached the disk. */
function memoryStore(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  let saved: Record<string, unknown> = { ...initial };
  return {
    data,
    saved: () => saved,
    store: {
      get: async <T,>(key: string) => data.get(key) as T | undefined,
      set: async (key: string, value: unknown) => { data.set(key, value); },
      delete: async (key: string) => data.delete(key),
      save: async () => { saved = Object.fromEntries(data); },
    },
  };
}

/** A start of the app: a guard of its own (frames drawn at once), over the same store. */
const start = () => createRestoreGuard((cb) => cb());
const never = new Promise<void>(() => {});

afterEach(() => { vi.useRealTimers(); });

describe("session restore guard", () => {
  it("a start after a clean one reopens, the flag on disk before the notes open", async () => {
    const s = memoryStore();
    expect(await start().begin(s.store)).toBe(true);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
  });

  it("the flag goes only once the reopened window has stayed drawn, unfrozen", async () => {
    vi.useFakeTimers();
    const s = memoryStore();
    let drawFrame: () => void = () => {};
    const guard = createRestoreGuard((cb) => { drawFrame = cb; });
    await guard.begin(s.store);
    let reopened: () => void = () => {};
    const done = guard.end(s.store, new Promise<void>((r) => { reopened = r; }));
    // Still reopening — the flag stays, however long it takes (a frozen page runs no timer).
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 5);
    expect(s.data.get(RESTORING_KEY)).toBe(true);
    reopened();
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS - 1);
    expect(s.data.get(RESTORING_KEY)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.data.get(RESTORING_KEY)).toBe(true); // waits for a frame
    drawFrame();
    await done;
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
  });

  it("a hidden window that draws no frame drops the flag a little later", async () => {
    vi.useFakeTimers();
    const s = memoryStore();
    const guard = createRestoreGuard(() => {});
    await guard.begin(s.store);
    const done = guard.end(s.store, Promise.resolve());
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 2);
    await done;
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
  });

  it("a reopen that failed still drops the flag", async () => {
    vi.useFakeTimers();
    const s = memoryStore();
    const guard = start();
    await guard.begin(s.store);
    const done = guard.end(s.store, Promise.reject(new Error("gone")));
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS);
    await done;
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
  });

  it("the flag still set at start (the reopen froze, the app was killed): no reopen, at this start or the next while nothing new is saved", async () => {
    vi.useFakeTimers();
    const s = memoryStore({ [RESTORING_KEY]: true, lastSession: { panes: [] } });
    expect(await start().begin(s.store)).toBe(false);
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 3);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
    expect(s.saved()).toHaveProperty("lastSession");
    // Quit without opening anything: the next start still doesn't reopen the same session.
    expect(await start().begin(s.store)).toBe(false);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
  });

  it("after such a start, a new session saved drops the flag once drawn: the next start reopens it", async () => {
    vi.useFakeTimers();
    const s = memoryStore({ [RESTORING_KEY]: true });
    const guard = start();
    expect(await guard.begin(s.store)).toBe(false);
    const dropped = guard.saved(s.store);
    await guard.saved(s.store); // once is enough
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS - 1);
    expect(s.data.get(RESTORING_KEY)).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    await dropped;
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
    expect(await start().begin(s.store)).toBe(true);
  });

  it("a save during an ordinary reopen leaves the flag to that reopen", async () => {
    vi.useFakeTimers();
    const s = memoryStore();
    const guard = start();
    expect(await guard.begin(s.store)).toBe(true);
    void guard.end(s.store, never); // the reopen froze as the notes were drawn
    guard.saved(s.store); // its tabs coming back saved the session
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 3);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
    expect(await start().begin(s.store)).toBe(false);
  });

  it("the toast's reopen keeps the flag until it's drawn — one that freezes again is caught too", async () => {
    vi.useFakeTimers();
    const s = memoryStore({ [RESTORING_KEY]: true });
    const frozen = start();
    expect(await frozen.begin(s.store)).toBe(false);
    await frozen.beginByHand(s.store);
    void frozen.end(s.store, never);
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 3);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
    expect(await start().begin(s.store)).toBe(false);

    const fine = start();
    expect(await fine.begin(s.store)).toBe(false);
    await fine.beginByHand(s.store);
    const done = fine.end(s.store, Promise.resolve());
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS);
    await done;
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
  });

  it("a save's drop doesn't take the flag from the toast's reopen that came after it", async () => {
    vi.useFakeTimers();
    const s = memoryStore({ [RESTORING_KEY]: true });
    const guard = start();
    expect(await guard.begin(s.store)).toBe(false);
    void guard.saved(s.store); // a note opened: its drop is under way
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS / 2);
    await guard.beginByHand(s.store);
    void guard.end(s.store, never);
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 3);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
    // One that comes after the drop sets the flag again.
    const later = start();
    expect(await later.begin(s.store)).toBe(false);
    const dropped = later.saved(s.store);
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS);
    await dropped;
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
    await later.beginByHand(s.store);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
  });

  it("quitting or reloading soon after a reopen resolved drops the flag then: the next start reopens", async () => {
    vi.useFakeTimers();
    const s = memoryStore();
    const guard = start();
    expect(await guard.begin(s.store)).toBe(true);
    const done = guard.end(s.store, Promise.resolve());
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS / 3); // ⌘Q a second after the start
    expect(s.saved()[RESTORING_KEY]).toBe(true);
    await guard.leaving(s.store); // the page wrote everything and still answers
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
    // The settle timers still running don't touch the store again.
    s.data.set("lastSession", 1);
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS * 2);
    await done;
    expect(s.data.get("lastSession")).toBe(1);
    expect(await start().begin(s.store)).toBe(true);
  });

  it("…but not while the reopen is still under way, nor after a start that skipped it", async () => {
    vi.useFakeTimers();
    const s = memoryStore();
    const reopening = start();
    expect(await reopening.begin(s.store)).toBe(true);
    void reopening.end(s.store, never);
    await reopening.leaving(s.store);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
    const skipped = start();
    expect(await skipped.begin(s.store)).toBe(false);
    await skipped.leaving(s.store);
    expect(s.saved()[RESTORING_KEY]).toBe(true);
  });

  it("a start with nothing to reopen drops a flag left over", async () => {
    const s = memoryStore({ [RESTORING_KEY]: true });
    await start().forget(s.store);
    expect(s.saved()).not.toHaveProperty(RESTORING_KEY);
    await start().forget(s.store); // none there: nothing written
  });

  it("a store that fails reopens as before", async () => {
    const broken = {
      get: async () => { throw new Error("no backend"); },
      set: async () => {},
      delete: async () => { throw new Error("x"); },
      save: async () => {},
    };
    const guard = start();
    expect(await guard.begin(broken)).toBe(true);
    await expect(guard.forget(broken)).resolves.toBeUndefined();
    vi.useFakeTimers();
    const done = guard.end(broken, Promise.resolve());
    await vi.advanceTimersByTimeAsync(RESTORE_SETTLE_MS);
    await expect(done).resolves.toBeUndefined();
  });
});
