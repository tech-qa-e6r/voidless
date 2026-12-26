import { describe, it, expect } from "vitest";
import { tabKeyTarget } from "../../alt-text-editor/src/tabKeys";

const k = (code: string, mods: Partial<{ ctrl: boolean; meta: boolean; shift: boolean; alt: boolean }> = {}) =>
  ({ code, ctrlKey: !!mods.ctrl, metaKey: !!mods.meta, shiftKey: !!mods.shift, altKey: !!mods.alt });

describe("tabKeyTarget", () => {
  it("⌃Tab / ⌃⇧Tab step round the ends", () => {
    expect(tabKeyTarget(k("Tab", { ctrl: true }), 3, 2, true)).toBe(0);
    expect(tabKeyTarget(k("Tab", { ctrl: true, shift: true }), 3, 0, true)).toBe(2);
  });
  it("⇧⌘] / ⇧⌘[ on a Mac, Ctrl+PgDn / Ctrl+PgUp on Windows", () => {
    expect(tabKeyTarget(k("BracketRight", { meta: true, shift: true }), 3, 0, true)).toBe(1);
    expect(tabKeyTarget(k("BracketLeft", { meta: true, shift: true }), 3, 0, true)).toBe(2);
    expect(tabKeyTarget(k("BracketLeft", { ctrl: true, shift: true }), 3, 0, true)).toBeNull();
    expect(tabKeyTarget(k("PageDown", { ctrl: true }), 3, 2, false)).toBe(0);
    expect(tabKeyTarget(k("PageUp", { ctrl: true }), 3, 0, false)).toBe(2);
    // Not a Mac's, nor with Shift (Ctrl+Shift+PgDn moves a tab in browsers).
    expect(tabKeyTarget(k("PageDown", { meta: true }), 3, 0, true)).toBeNull();
    expect(tabKeyTarget(k("PageDown", { ctrl: true, shift: true }), 3, 0, false)).toBeNull();
  });
  it("Windows' Ctrl+Shift+[ / ] are the editor's fold / unfold, not tabs", () => {
    expect(tabKeyTarget(k("BracketLeft", { ctrl: true, shift: true }), 3, 0, false)).toBeNull();
    expect(tabKeyTarget(k("BracketRight", { ctrl: true, shift: true }), 3, 0, false)).toBeNull();
  });
  it("⌘1…⌘8 jump to that tab, ⌘9 to the last; a missing one is nothing", () => {
    expect(tabKeyTarget(k("Digit1", { meta: true }), 3, 2, true)).toBe(0);
    expect(tabKeyTarget(k("Digit9", { meta: true }), 5, 0, true)).toBe(4);
    expect(tabKeyTarget(k("Digit5", { meta: true }), 3, 0, true)).toBeNull();
    expect(tabKeyTarget(k("Digit2", { ctrl: true }), 3, 0, false)).toBe(1);
  });
  it("other keys and no tabs: nothing", () => {
    expect(tabKeyTarget(k("Tab"), 3, 0, true)).toBeNull();
    expect(tabKeyTarget(k("Digit1", { meta: true, alt: true }), 3, 0, true)).toBeNull();
    expect(tabKeyTarget(k("Tab", { ctrl: true }), 0, -1, true)).toBeNull();
  });
});
