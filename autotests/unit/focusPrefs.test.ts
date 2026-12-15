import { describe, it, expect, vi } from "vitest";
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { cleanFocusPrefs, minutesLeft, DEFAULT_FOCUS_PREFS } from "../../alt-text-editor/src/useFocus";

describe("Focus prefs", () => {
  it("falls back to the defaults for anything not stored right", () => {
    expect(cleanFocusPrefs(undefined)).toEqual(DEFAULT_FOCUS_PREFS);
    expect(cleanFocusPrefs({ mute: "yes", minutes: "30" })).toEqual(DEFAULT_FOCUS_PREFS);
  });
  it("keeps minutes on the 10-minute grid, 0 = no timer, at most 4 hours", () => {
    expect(cleanFocusPrefs({ minutes: 24 }).minutes).toBe(20);
    expect(cleanFocusPrefs({ minutes: 0 }).minutes).toBe(0);
    expect(cleanFocusPrefs({ minutes: 999 }).minutes).toBe(240);
    expect(cleanFocusPrefs({ minutes: -5 }).minutes).toBe(0);
  });
  it("minutes left round up until the last second", () => {
    expect(minutesLeft(60_000 * 10, 0)).toBe(10);
    expect(minutesLeft(60_000 * 10, 1)).toBe(10);
    expect(minutesLeft(60_000, 59_999)).toBe(1);
    expect(minutesLeft(60_000, 60_000)).toBe(0);
  });
});
