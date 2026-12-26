import { describe, it, expect } from "vitest";
import { arrowsGoAcross, isZoomKey, pdfOwnsKey, scrollChord } from "../../alt-text-editor/src/pdf/pdfKeys";

// The PDF reader's keys: what it takes from App while it has the keyboard, and a system's
// document-scroll chords as the plain keys they stand for.

type Keys = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;
const key = (k: string, mods: Partial<Keys> = {}): KeyboardEvent =>
  ({ key: k, code: "", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent;

describe("scrollChord", () => {
  it("a Mac's ⌘↑/⌘↓ go to the top and the end, ⌥↑/⌥↓ a view up and down", () => {
    expect(scrollChord(key("ArrowUp", { metaKey: true }))).toBe("Home");
    expect(scrollChord(key("ArrowDown", { metaKey: true }))).toBe("End");
    expect(scrollChord(key("ArrowUp", { altKey: true }))).toBe("PageUp");
    expect(scrollChord(key("ArrowDown", { altKey: true }))).toBe("PageDown");
  });

  it("Windows' Ctrl+Home/End go to the top and the end", () => {
    expect(scrollChord(key("Home", { ctrlKey: true }))).toBe("Home");
    expect(scrollChord(key("End", { ctrlKey: true }))).toBe("End");
  });

  it("is nothing for plain keys, ⇧ (selecting), other chords", () => {
    expect(scrollChord(key("ArrowDown"))).toBeNull();
    expect(scrollChord(key("End"))).toBeNull();
    expect(scrollChord(key("ArrowDown", { metaKey: true, shiftKey: true }))).toBeNull();
    expect(scrollChord(key("ArrowDown", { metaKey: true, altKey: true }))).toBeNull();
    expect(scrollChord(key("ArrowDown", { ctrlKey: true }))).toBeNull();
    expect(scrollChord(key("ArrowLeft", { metaKey: true }))).toBeNull();
    expect(scrollChord(key("Home", { metaKey: true }))).toBeNull();
  });
});

describe("pdfOwnsKey", () => {
  it("takes the scroll keys, plain or as a system's chord", () => {
    for (const k of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " "]) {
      expect(pdfOwnsKey(key(k))).toBe(true);
    }
    expect(pdfOwnsKey(key("ArrowDown", { metaKey: true }))).toBe(true);
    expect(pdfOwnsKey(key("ArrowUp", { altKey: true }))).toBe(true);
    expect(pdfOwnsKey(key("End", { ctrlKey: true }))).toBe(true);
  });

  it("takes zoom and its own letters, leaves the app's shortcuts global", () => {
    expect(isZoomKey(key("=", { metaKey: true, code: "Equal" }))).toBe("in");
    expect(pdfOwnsKey(key("=", { metaKey: true, code: "Equal" }))).toBe(true);
    expect(pdfOwnsKey(key("d", { metaKey: true, code: "KeyD" }), true)).toBe(true);
    expect(pdfOwnsKey(key("d", { ctrlKey: true, code: "KeyD" }), false)).toBe(true);
    expect(pdfOwnsKey(key("p", { metaKey: true, code: "KeyP" }), true)).toBe(false);
    expect(pdfOwnsKey(key("w", { ctrlKey: true, code: "KeyW" }), false)).toBe(false);
    // A Mac's ⌃F is no find bar there (letterKey.ts).
    expect(pdfOwnsKey(key("f", { ctrlKey: true, code: "KeyF" }), true)).toBe(false);
    // ⌘⌥← / → is App's back and forward.
    expect(pdfOwnsKey(key("ArrowLeft", { metaKey: true, altKey: true }))).toBe(false);
    expect(pdfOwnsKey(key("ArrowDown", { shiftKey: true, metaKey: true }))).toBe(false);
  });
});

describe("arrowsGoAcross", () => {
  it("pages wider than the view: ← / → move across them at a set zoom or fit width", () => {
    expect(arrowsGoAcross(200, 1600, 800)).toBe(true);
    expect(arrowsGoAcross("width", 1200, 800)).toBe(true);
  });

  it("they turn the page when nothing is cut off, or in fit page (a wide page among others)", () => {
    expect(arrowsGoAcross(100, 800, 800)).toBe(false);
    expect(arrowsGoAcross(100, 801, 800)).toBe(false); // a rounding pixel isn't a page cut off
    expect(arrowsGoAcross("page", 1200, 800)).toBe(false);
  });
});
