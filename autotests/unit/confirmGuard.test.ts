import { describe, it, expect } from "vitest";
import { CONFIRM_ARM_MS, tooSoonToConfirm } from "../../alt-text-editor/src/plugins/confirmGuard";

// Settings → Plugins: "Turn on" shows "Run its code" — a double-click's second press
// must not be what runs a plugin's code.
describe("tooSoonToConfirm — a confirm button that just appeared ignores clicks a moment", () => {
  it("the second press of a double-click (well under half a second) is ignored", () => {
    expect(CONFIRM_ARM_MS).toBeGreaterThanOrEqual(400);
    expect(tooSoonToConfirm(1000, 1000)).toBe(true);
    expect(tooSoonToConfirm(1000, 1000 + 120)).toBe(true);
    expect(tooSoonToConfirm(1000, 1000 + CONFIRM_ARM_MS - 1)).toBe(true);
  });
  it("a click after it: taken", () => {
    expect(tooSoonToConfirm(1000, 1000 + CONFIRM_ARM_MS)).toBe(false);
    expect(tooSoonToConfirm(1000, 60_000)).toBe(false);
  });
  it("a clock that went back doesn't leave the button dead", () => {
    expect(tooSoonToConfirm(5000, 1000)).toBe(false);
  });
});
