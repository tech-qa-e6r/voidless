import { describe, it, expect, vi } from "vitest";

// The settings store, in memory: what reached it.
const store = vi.hoisted(() => ({ sets: [] as [string, unknown][] }));
vi.mock("../../alt-text-editor/src/settingsStore", () => ({
  STORE_FILE: "settings.json",
  load: async () => ({
    get: async () => undefined,
    set: async (key: string, value: unknown) => { store.sets.push([key, value]); },
    save: async () => {},
  }),
}));

import { rememberCaret, flushCaretStore } from "../../alt-text-editor/src/caretPersist";

describe("flushCaretStore", () => {
  it("writes a spot still waiting for its write at once (quit, reload), and only once", async () => {
    vi.useFakeTimers();
    try {
      rememberCaret("/v/a.md", 7, 2);
      expect(store.sets).toEqual([]);
      await flushCaretStore();
      expect(store.sets).toEqual([["caretPositions", expect.objectContaining({ "/v/a.md": expect.objectContaining({ line: 7, ch: 2 }) })]]);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.sets).toHaveLength(1);
      await flushCaretStore(); // nothing waits: nothing written
      expect(store.sets).toHaveLength(1);
    } finally { vi.useRealTimers(); }
  });
});
