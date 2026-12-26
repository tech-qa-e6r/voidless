import { describe, it, expect } from "vitest";
import {
  DEFAULT_TEMPLATE_SHORTCUT,
  type KeyCombo,
  comboFromEvent,
  isRecordableCombo,
  matchesCombo,
  serializeCombo,
  parseCombo,
  keyLabel,
  formatCombo,
  typesCharacter,
} from "../../alt-text-editor/src/shortcutKeys";

const ev = (code: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>> = {}) => ({
  code,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...mods,
});

const combo = (code: string, p: Partial<KeyCombo> = {}): KeyCombo => ({
  code, ctrl: false, meta: false, alt: false, shift: false, ...p,
});

describe("recording a combo", () => {
  it("reads the physical key and the modifiers off the event", () => {
    expect(comboFromEvent(ev("KeyT", { metaKey: true, shiftKey: true })))
      .toEqual(combo("KeyT", { meta: true, shift: true }));
  });

  it("rejects a lone modifier", () => {
    for (const code of ["ControlLeft", "MetaRight", "AltLeft", "ShiftRight", "CapsLock"]) {
      expect(isRecordableCombo(combo(code))).toBe(false);
    }
  });

  it("rejects a bare letter or digit — it would swallow typing", () => {
    expect(isRecordableCombo(combo("KeyT"))).toBe(false);
    expect(isRecordableCombo(combo("Digit1"))).toBe(false);
    expect(isRecordableCombo(combo("Space"))).toBe(false);
  });

  it("accepts a function key on its own, and any key with a modifier", () => {
    expect(isRecordableCombo(combo("F1"))).toBe(true);
    expect(isRecordableCombo(combo("F12"))).toBe(true);
    expect(isRecordableCombo(combo("KeyT", { meta: true }))).toBe(true);
    expect(isRecordableCombo(combo("Space", { ctrl: true }))).toBe(true);
    expect(isRecordableCombo(combo("KeyT", { alt: true }))).toBe(true);
  });

  it("does not count shift alone as a modifier", () => {
    expect(isRecordableCombo(combo("KeyT", { shift: true }))).toBe(false);
  });
});

describe("matching", () => {
  it("fires only on the exact modifier set", () => {
    const c = combo("KeyT", { meta: true, shift: true });
    expect(matchesCombo(ev("KeyT", { metaKey: true, shiftKey: true }), c)).toBe(true);
    expect(matchesCombo(ev("KeyT", { metaKey: true }), c)).toBe(false);
    expect(matchesCombo(ev("KeyT", { metaKey: true, shiftKey: true, altKey: true }), c)).toBe(false);
    expect(matchesCombo(ev("KeyR", { metaKey: true, shiftKey: true }), c)).toBe(false);
  });

  it("matches by physical key, so a Cyrillic layout still fires it", () => {
    // Typing on a Russian layout: e.key would be "т", e.code stays "KeyT".
    expect(matchesCombo(ev("KeyT", { ctrlKey: true }), combo("KeyT", { ctrl: true }))).toBe(true);
  });

  it("matches the F1 default", () => {
    expect(matchesCombo(ev("F1"), DEFAULT_TEMPLATE_SHORTCUT)).toBe(true);
    expect(matchesCombo(ev("F1", { shiftKey: true }), DEFAULT_TEMPLATE_SHORTCUT)).toBe(false);
  });
});

describe("storage round-trip", () => {
  it("survives serialize → parse", () => {
    for (const c of [
      DEFAULT_TEMPLATE_SHORTCUT,
      combo("KeyT", { meta: true, shift: true }),
      combo("Slash", { ctrl: true, alt: true }),
      combo("F9", { shift: true }),
    ]) {
      expect(parseCombo(serializeCombo(c))).toEqual(c);
    }
  });

  it("writes the modifiers in a fixed order", () => {
    expect(serializeCombo(combo("KeyT", { shift: true, meta: true, ctrl: true, alt: true })))
      .toBe("ctrl+meta+alt+shift+KeyT");
  });

  it("returns null for junk or for a combo that is no longer allowed", () => {
    expect(parseCombo(undefined)).toBeNull();
    expect(parseCombo("")).toBeNull();
    expect(parseCombo(42)).toBeNull();
    expect(parseCombo("KeyT")).toBeNull();          // bare letter, rejected on read too
    expect(parseCombo("shift+ShiftLeft")).toBeNull();
  });
});

describe("labels", () => {
  it("names the key without its code prefix", () => {
    expect(keyLabel("KeyT")).toBe("T");
    expect(keyLabel("Digit7")).toBe("7");
    expect(keyLabel("F1")).toBe("F1");
    expect(keyLabel("Escape")).toBe("Esc");
    expect(keyLabel("ArrowUp")).toBe("↑");
    expect(keyLabel("Numpad5")).toBe("Num 5");
    expect(keyLabel("Period")).toBe(".");
  });

  it("spells macOS modifiers as symbols in Apple's order", () => {
    expect(formatCombo(combo("KeyT", { meta: true, shift: true, alt: true, ctrl: true }), "mac"))
      .toBe("⌃⌥⇧⌘T");
    expect(formatCombo(combo("F1"), "mac")).toBe("F1");
  });

  it("spells Windows modifiers as words", () => {
    expect(formatCombo(combo("KeyT", { ctrl: true, shift: true }), "win")).toBe("Ctrl+Shift+T");
    expect(formatCombo(combo("KeyT", { meta: true }), "win")).toBe("Win+T");
  });
});

// An AZERTY ⌘A — QWERTY's Q key — showed as ⌘Q, a QWERTZ Ctrl+Z as Ctrl+Y.
describe("the layout's letter", () => {
  const key = (code: string, k: string, mods: Parameters<typeof ev>[1] = {}) => ({ ...ev(code, mods), key: k });

  it("labels a letter key by what the layout typed, and still matches by the key", () => {
    const azerty = comboFromEvent(key("KeyQ", "a", { metaKey: true }));
    expect(azerty).toEqual(combo("KeyQ", { meta: true, key: "a" }));
    expect(formatCombo(azerty, "mac")).toBe("⌘A");
    expect(formatCombo(comboFromEvent(key("KeyY", "Z", { ctrlKey: true, shiftKey: true })), "win")).toBe("Ctrl+Shift+Z");
    expect(matchesCombo(ev("KeyQ", { metaKey: true }), azerty)).toBe(true);
  });

  it("keeps QWERTY's, a non-Latin layout's and an ⌥ symbol's key by its Latin name", () => {
    expect(comboFromEvent(key("KeyT", "t", { metaKey: true }))).toEqual(combo("KeyT", { meta: true }));
    expect(formatCombo(comboFromEvent(key("KeyC", "с", { metaKey: true })), "mac")).toBe("⌘C");
    expect(formatCombo(comboFromEvent(key("KeyQ", "æ", { metaKey: true, altKey: true })), "mac")).toBe("⌥⌘Q");
    expect(comboFromEvent(key("Digit1", "&", { ctrlKey: true }))).toEqual(combo("Digit1", { ctrl: true }));
  });

  it("is stored with the key, and an old stored combo reads as before", () => {
    const c = combo("KeyQ", { meta: true, key: "a" });
    expect(serializeCombo(c)).toBe("meta+KeyQ=a");
    expect(parseCombo("meta+KeyQ=a")).toEqual(c);
    expect(parseCombo("meta+KeyQ")).toEqual(combo("KeyQ", { meta: true }));
    expect(parseCombo("meta+KeyQ=??")).toEqual(combo("KeyQ", { meta: true }));
  });
});

// Ctrl+Alt on Windows is AltGr: a German Ctrl+Alt+Q taken for templates ate every "@".
describe("typesCharacter", () => {
  it("Ctrl+Alt with a typing key on Windows, ⌥ alone with one on a Mac", () => {
    expect(typesCharacter(combo("KeyQ", { ctrl: true, alt: true }), "win")).toBe(true);
    expect(typesCharacter(combo("KeyA", { ctrl: true, alt: true, shift: true }), "win")).toBe(true);
    expect(typesCharacter(combo("KeyE", { alt: true }), "mac")).toBe(true);
    expect(typesCharacter(combo("Digit2", { alt: true, shift: true }), "mac")).toBe(true);
  });

  it("not with ⌘, Ctrl alone, ⌃⌥, or a key that types nothing", () => {
    expect(typesCharacter(combo("KeyQ", { ctrl: true }), "win")).toBe(false);
    expect(typesCharacter(combo("KeyQ", { alt: true }), "win")).toBe(false);
    expect(typesCharacter(combo("KeyQ", { ctrl: true, alt: true }), "mac")).toBe(false);
    expect(typesCharacter(combo("KeyE", { alt: true, meta: true }), "mac")).toBe(false);
    expect(typesCharacter(combo("F5", { ctrl: true, alt: true }), "win")).toBe(false);
    expect(typesCharacter(combo("ArrowLeft", { alt: true }), "mac")).toBe(false);
  });
});
