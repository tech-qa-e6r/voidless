import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { resolve } from "path";
import { createSettingsStore, load, STORE_FILE, AUTO_SAVE_MS } from "../../alt-text-editor/src/settingsStore";

// The settings store over the backend's settings_* commands (src-tauri/src/settings.rs),
// in place of the store plugin, whose load took any path. A fake backend stands in.
function fakeBackend(initial: Record<string, unknown> = {}) {
  const data = new Map(Object.entries(initial));
  const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
  let saves = 0;
  const call = async <T,>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    calls.push({ cmd, args });
    const key = args?.key as string;
    switch (cmd) {
      case "settings_get": return (data.has(key) ? [data.get(key), true] : [null, false]) as T;
      case "settings_set": data.set(key, args?.value); return undefined as T;
      case "settings_delete": return data.delete(key) as T;
      case "settings_save": saves++; return undefined as T;
      default: throw new Error(`unknown command ${cmd}`);
    }
  };
  return { call, data, calls, saves: () => saves };
}

describe("settings store", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("reads what's there, undefined for a missing key, and keeps a stored null", async () => {
    const b = fakeBackend({ uiZoom: 1.2, pinnedTabs: ["/v/a.md"], gone: null });
    const store = createSettingsStore(b.call);
    expect(await store.get<number>("uiZoom")).toBe(1.2);
    expect(await store.get<string[]>("pinnedTabs")).toEqual(["/v/a.md"]);
    expect(await store.get("nothing")).toBeUndefined();
    expect(await store.get("gone")).toBeNull();
  });

  it("writes through the backend; save() writes now", async () => {
    const b = fakeBackend();
    const store = createSettingsStore(b.call);
    await store.set("vaultPath", "/v");
    expect(b.data.get("vaultPath")).toBe("/v");
    await store.save();
    expect(b.saves()).toBe(1);
    // The auto-save that set() scheduled was folded into that save.
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_MS * 2);
    expect(b.saves()).toBe(1);
  });

  it("saves by itself shortly after the last change, once for a burst", async () => {
    const b = fakeBackend();
    const store = createSettingsStore(b.call);
    await store.set("a", 1);
    await store.set("b", 2);
    expect(await store.delete("a")).toBe(true);
    expect(b.saves()).toBe(0);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_MS);
    expect(b.saves()).toBe(1);
    // Deleting a key that isn't there changes nothing, so nothing is written.
    expect(await store.delete("a")).toBe(false);
    await vi.advanceTimersByTimeAsync(AUTO_SAVE_MS);
    expect(b.saves()).toBe(1);
  });

  it("names only the backend's settings commands — never a path", async () => {
    const b = fakeBackend();
    const store = createSettingsStore(b.call);
    await store.set("k", { nested: [1] });
    await store.get("k");
    await store.delete("k");
    await store.save();
    expect(b.calls.map((c) => c.cmd)).toEqual(["settings_set", "settings_get", "settings_delete", "settings_save"]);
    expect(b.calls.every((c) => !c.args || Object.keys(c.args).every((k) => k === "key" || k === "value"))).toBe(true);
  });

  it("opens only the settings file, the same store every time", async () => {
    expect(await load(STORE_FILE)).toBe(await load(STORE_FILE));
    await expect(load("../../.zshrc")).rejects.toThrow();
    await expect(load("/Users/me/.zshenv")).rejects.toThrow();
  });
});

describe("page code reaches the settings only through settingsStore", () => {
  // The store plugin's Rust half is gone: its load() fails at run time, so whatever kept
  // its state through it (automation approvals, plugins turned on) silently kept nothing.
  it("no source file imports @tauri-apps/plugin-store", () => {
    const src = resolve(__dirname, "../../alt-text-editor/src");
    const files = readdirSync(src, { recursive: true, encoding: "utf-8" }).filter((f) => /\.(ts|tsx)$/.test(f));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => readFileSync(resolve(src, f), "utf-8").includes("@tauri-apps/plugin-store"))).toEqual([]);
  });
});
