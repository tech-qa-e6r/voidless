import { describe, it, expect } from "vitest";
import { windowKey as windowKeyOn } from "../../alt-text-editor/src/DescartesModal";
import { noteTyping } from "../../alt-text-editor/src/letterKey";

type Mods = Partial<{ meta: boolean; ctrl: boolean; alt: boolean; shift: boolean; composing: boolean }>;
const k = (key: string, code: string, mods: Mods = {}) => ({
  key, code,
  metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, shiftKey: !!mods.shift,
  isComposing: !!mods.composing, keyCode: mods.composing ? 229 : 0,
});
/** ⌘ is a Mac's, Ctrl Windows'. */
const windowKey = (e: ReturnType<typeof k>) => windowKeyOn(e, !(e.ctrlKey && !e.metaKey));

describe("windowKey — the Descartes square's window keys", () => {
  it("Esc, ⌘Enter and ⌘W close it; Tab goes round its fields", () => {
    expect(windowKey(k("Escape", "Escape"))).toBe("close");
    expect(windowKey(k("Enter", "Enter", { meta: true }))).toBe("close");
    expect(windowKey(k("w", "KeyW", { meta: true }))).toBe("close");
    expect(windowKey(k("w", "KeyW", { ctrl: true }))).toBe("close");
    expect(windowKey(k("Tab", "Tab"))).toBe("tab");
    expect(windowKey(k("Tab", "Tab", { shift: true }))).toBe("tab");
  });
  it("other keys are the fields'", () => {
    expect(windowKey(k("Enter", "Enter"))).toBeNull();
    expect(windowKey(k("w", "KeyW"))).toBeNull();
    expect(windowKey(k("w", "KeyW", { meta: true, alt: true }))).toBeNull();
    expect(windowKey(k("z", "KeyZ", { meta: true }))).toBeNull();
  });
  it("⌘W by the letter: AZERTY's ⌘W (QWERTY's Z key) closes, its ⌘Z (the W key) undoes", () => {
    expect(windowKey(k("w", "KeyZ", { meta: true }))).toBe("close");
    expect(windowKey(k("z", "KeyW", { meta: true }))).toBeNull();
  });
  it("Russian ⌘Ц is ⌘W", () => {
    expect(windowKey(k("ц", "KeyW", { meta: true }))).toBe("close");
  });
  it("Dvorak's ⌘, (on QWERTY's W) is not ⌘W — the window stays", () => {
    expect(windowKey(k(",", "KeyW", { meta: true }))).toBeNull();
    expect(windowKey(k("w", "Comma", { meta: true }))).toBe("close"); // Dvorak's own ⌘W
  });
  it("⌘W while an IME composes still closes the window — else the menu's Close Window quit the app", () => {
    expect(windowKey(k("w", "KeyW", { meta: true, composing: true }))).toBe("close");
    expect(windowKey(k("Process", "KeyW", { meta: true, composing: true }))).toBe("close");
  });
  it("the IME's own Esc, Enter and Tab stay the IME's", () => {
    expect(windowKey(k("Escape", "Escape", { composing: true }))).toBeNull();
    expect(windowKey(k("Enter", "Enter", { meta: true, composing: true }))).toBeNull();
    expect(windowKey(k("Tab", "Tab", { composing: true }))).toBeNull();
    // WebKit's candidate-picking Enter: not composing, but keyCode 229.
    expect(windowKey({ ...k("Enter", "Enter", { meta: true }), keyCode: 229 })).toBeNull();
  });
  it("a Mac's ⌃W is the field's, not the window's", () => {
    expect(windowKeyOn(k("w", "KeyW", { ctrl: true }), true)).toBeNull();
    expect(windowKeyOn(k("w", "KeyW", { meta: true }), false)).toBeNull();
  });
  it("Windows AltGr (Ctrl+Alt) typing \"|\" on the W key doesn't close it", () => {
    expect(windowKey(k("|", "KeyW", { ctrl: true, alt: true }))).toBeNull();
    expect(windowKey(k("w", "KeyW", { ctrl: true, alt: true }))).toBeNull();
  });
  // Last: it teaches letterKey the layout in use.
  it("Hebrew's ⌘W (its W key types \"'\") closes it, once typing showed the layout", () => {
    noteTyping({ key: "ש", metaKey: false, ctrlKey: false, altKey: false });
    expect(windowKey(k("'", "KeyW", { meta: true }))).toBe("close");
    expect(windowKey(k("'", "KeyW", { ctrl: true }))).toBe("close");
  });
});
