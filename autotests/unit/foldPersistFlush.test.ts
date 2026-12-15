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

import { rememberFolds, flushFoldStore } from "../../alt-text-editor/src/foldPersist";

describe("flushFoldStore", () => {
  it("writes folds still waiting for their write at once (quit, reload), and only once", async () => {
    vi.useFakeTimers();
    try {
      rememberFolds("/v/a.md", [3], { 3: "## Head" }, 0);
      expect(store.sets).toEqual([]);
      await flushFoldStore();
      expect(store.sets.map(([k]) => k)).toEqual(["foldedLines", "foldedYamlLines", "foldedHeads"]);
      expect(store.sets[0][1]).toEqual({ "/v/a.md": [3] });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(store.sets).toHaveLength(3);
      await flushFoldStore(); // nothing waits: nothing written
      expect(store.sets).toHaveLength(3);
    } finally { vi.useRealTimers(); }
  });
});
