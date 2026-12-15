import { describe, it, expect } from "vitest";
import { reviewKey } from "../../alt-text-editor/src/AiDiffView";

type Mods = Partial<{ meta: boolean; ctrl: boolean; alt: boolean; composing: boolean; ime: boolean }>;
const k = (key: string, mods: Mods = {}) => ({
  key,
  metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt,
  isComposing: !!mods.composing, keyCode: mods.composing || mods.ime ? 229 : 0,
});

describe("reviewKey — the AI review's keys", () => {
  it("Esc closes, ⌘Enter and Ctrl+Enter apply", () => {
    expect(reviewKey(k("Escape"))).toBe("close");
    expect(reviewKey(k("Enter", { meta: true }))).toBe("apply");
    expect(reviewKey(k("Enter", { ctrl: true }))).toBe("apply");
  });

  it("leaves plain Enter and other keys to the page", () => {
    expect(reviewKey(k("Enter"))).toBeNull();
    expect(reviewKey(k("a", { meta: true }))).toBeNull();
  });

  // WebKit sends the key that ends a composition with isComposing false and keyCode 229:
  // Esc dropping a candidate closed the review.
  it("leaves an IME's keys to the IME, WebKit's keyCode 229 too", () => {
    expect(reviewKey(k("Escape", { composing: true }))).toBeNull();
    expect(reviewKey(k("Escape", { ime: true }))).toBeNull();
    expect(reviewKey(k("Enter", { meta: true, ime: true }))).toBeNull();
  });

  it("Ctrl+Alt+Enter (AltGr on Windows) doesn't apply", () => {
    expect(reviewKey(k("Enter", { ctrl: true, alt: true }))).toBeNull();
  });
});
