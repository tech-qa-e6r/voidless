import { describe, it, expect } from "vitest";
import { isLetterKey, isModLetter, noteTyping } from "../../alt-text-editor/src/letterKey";

const k = (key: string, code: string, altKey = false) => ({ key, code, altKey });
/** What a layout types with no modifier — noteTyping learns the layout from it. */
const typed = (key: string) => noteTyping({ key, metaKey: false, ctrlKey: false, altKey: false });

describe("isLetterKey — ⌘W and co. on any layout", () => {
  it("QWERTY: the letter and its key agree", () => {
    expect(isLetterKey(k("w", "KeyW"), "w")).toBe(true);
    expect(isLetterKey(k("W", "KeyW"), "w")).toBe(true); // Shift / Caps Lock
    expect(isLetterKey(k("q", "KeyQ"), "w")).toBe(false);
  });
  it("AZERTY: W is where QWERTY has Z — ⌘W is the letter, ⌘Z (on the KeyW key) is not", () => {
    expect(isLetterKey(k("w", "KeyZ"), "w")).toBe(true);
    expect(isLetterKey(k("z", "KeyW"), "w")).toBe(false);
  });
  it("Dvorak: ⌘Q sits on QWERTY's X, ⌘B on its N, ⌘P on its R", () => {
    expect(isLetterKey(k("q", "KeyX"), "x")).toBe(false);
    expect(isLetterKey(k("b", "KeyN"), "n")).toBe(false);
    expect(isLetterKey(k("n", "KeyL"), "n")).toBe(true);
    expect(isLetterKey(k("p", "KeyR"), "r")).toBe(false); // the palette, not a reload
    expect(isLetterKey(k("p", "KeyR"), "p")).toBe(true);
  });
  it("a layout with no Latin letter goes by the key: Russian ⌘Ц is ⌘W", () => {
    expect(isLetterKey(k("ц", "KeyW"), "w")).toBe(true);
    expect(isLetterKey(k("я", "KeyZ"), "w")).toBe(false);
  });
  it("an IME holding the key, a dead key under ⌥: by the key too", () => {
    expect(isLetterKey(k("Process", "KeyW"), "w")).toBe(true);
    expect(isLetterKey(k("Dead", "KeyI"), "i")).toBe(true);
    expect(isLetterKey(k("ˆ", "KeyI"), "i")).toBe(true);
  });
  it("punctuation the layout types is its own key: Dvorak ⌘, (QWERTY's W) doesn't close", () => {
    expect(isLetterKey(k(",", "KeyW"), "w")).toBe(false);
    expect(isLetterKey(k(".", "KeyE"), "e")).toBe(false);
    expect(isLetterKey(k("'", "KeyQ"), "q")).toBe(false);
    expect(isLetterKey(k(";", "KeyZ"), "z")).toBe(false);
  });
  it("a Latin letter of the layout's own is that letter: Turkish-F ⌘ı (QWERTY's R) doesn't reload", () => {
    expect(isLetterKey(k("ı", "KeyR"), "r")).toBe(false);
    expect(isLetterKey(k("ı", "KeyR"), "i")).toBe(false);
    expect(isLetterKey(k("ğ", "KeyE"), "e")).toBe(false);
    expect(isLetterKey(k("r", "KeyU"), "r")).toBe(true);
    expect(isLetterKey(k("Ç", "KeyC"), "c")).toBe(false); // ⇧ on a letter of its own
    expect(isLetterKey(k("R", "KeyU"), "r")).toBe(true);
  });
  it("Space is no letter", () => {
    expect(isLetterKey(k(" ", "Space"), "w")).toBe(false);
  });
  it("under ⌥ a Mac's keys type symbols — ⌘⌥I (devtools) and co. go by the key", () => {
    expect(isLetterKey(k("ˆ", "KeyI", true), "i")).toBe(true);
    expect(isLetterKey(k("Dead", "KeyI", true), "i")).toBe(true);
    expect(isLetterKey(k("∑", "KeyW", true), "w")).toBe(true);
    expect(isLetterKey(k("ß", "KeyS", true), "s")).toBe(true);
    expect(isLetterKey(k("ø", "KeyO", true), "o")).toBe(true);
    expect(isLetterKey(k("@", "KeyL", true), "l")).toBe(true); // German Mac's ⌥L
    // A letter still typed under ⌥ (Ctrl+Alt on Windows) is that letter.
    expect(isLetterKey(k("i", "KeyI", true), "i")).toBe(true);
    expect(isLetterKey(k("c", "KeyI", true), "i")).toBe(false);
  });
  it("Windows' AltGr (Ctrl+Alt) typing on a letter's key is text, not the letter's shortcut", () => {
    const altGr = (key: string, code: string, letter: string) => isLetterKey({ key, code, altKey: true, keyCode: code.charCodeAt(3) }, letter, true);
    expect(altGr("î", "KeyI", "i")).toBe(false); // Romanian (Programmers): not the devtools
    expect(altGr("Í", "KeyI", "i")).toBe(false); // Hungarian
    expect(altGr("[", "KeyF", "f")).toBe(false); // Hungarian's "["
    expect(altGr("€", "KeyE", "e")).toBe(false);
    expect(altGr("Dead", "KeyI", "i")).toBe(false);
    // Nothing on AltGr there: the key's own letter, Latin or not — Ctrl+Alt+I is the devtools.
    expect(altGr("i", "KeyI", "i")).toBe(true);
    expect(altGr("ш", "KeyI", "i")).toBe(true); // Russian
    expect(altGr("Process", "KeyI", "i")).toBe(true);
    // A Mac's ⌥ symbols stay its keys.
    expect(isLetterKey(k("ˆ", "KeyI", true), "i", false)).toBe(true);
    expect(isLetterKey(k("ø", "KeyO", true), "o", false)).toBe(true);
  });
  it("Windows: the key's virtual-key code says the letter, as Windows' own Ctrl shortcuts read it", () => {
    const w = (key: string, code: string, keyCode: number) => isLetterKey({ key, code, keyCode }, "w", true);
    expect(w("'", "KeyW", 87)).toBe(true); // Hebrew: the W key types "'"
    expect(w("ü", "KeyW", 87)).toBe(true); // Azerbaijani-Latin: no w on the layout
    expect(w("ц", "KeyW", 87)).toBe(true); // Russian
    expect(w(",", "KeyW", 188)).toBe(false); // Dvorak's ","
    expect(w("Process", "KeyW", 229)).toBe(true); // an IME holding it: by the key
    expect(isLetterKey({ key: "ı", code: "KeyR", keyCode: 73 }, "r", true)).toBe(false); // Turkish-F
    // A Mac's keyCode is the key's place for these — not asked there.
    expect(isLetterKey({ key: "ı", code: "KeyR", keyCode: 82 }, "r", false)).toBe(false);
    expect(isLetterKey({ key: ",", code: "KeyW", keyCode: 87 }, "w", false)).toBe(false);
  });
  // Last: it teaches the module the layout (noteTyping); the tests above run on a fresh one.
  it("punctuation on a non-Latin layout stands on a letter's key: Hebrew's ⌘W (\"'\") closes", () => {
    // Nothing typed yet: punctuation is its own key (Dvorak's ⌘, stays put).
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(false);
    typed("ש");
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(true);
    expect(isLetterKey(k("/", "KeyQ"), "q")).toBe(true); // Hebrew's Q key
    expect(isLetterKey(k(",", "KeyW"), "w")).toBe(false); // not a non-Latin layout's: Dvorak's
    expect(isLetterKey(k(".", "KeyE"), "w")).toBe(false);
    // Letters go as before.
    expect(isLetterKey(k("ц", "KeyW"), "w")).toBe(true);
    expect(isLetterKey(k("w", "KeyZ"), "w")).toBe(true);
    expect(isLetterKey(k("ı", "KeyR"), "r")).toBe(false);
    // Shortcuts and digits teach nothing.
    noteTyping({ key: "a", metaKey: true, ctrlKey: false, altKey: false });
    noteTyping({ key: "a", metaKey: false, ctrlKey: true, altKey: true });
    noteTyping({ key: "1", metaKey: false, ctrlKey: false, altKey: false });
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(true);
    // Back on a Latin layout: its "'" is a quote again.
    typed("a");
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(false);
    typed("Ж");
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(true);
    typed("ğ"); // Turkish: Latin too
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(false);
  });
  it("from Russian or Greek straight to Dvorak/Colemak: their punctuation stays theirs", () => {
    typed("ж"); // Russian typed last — the switch to Dvorak shows nothing until a letter
    expect(isLetterKey(k(",", "KeyW"), "w")).toBe(false); // Dvorak ⌘, — Settings, not Close
    expect(isLetterKey(k(";", "KeyP"), "p")).toBe(false); // Colemak ⌘; — not the palette
    expect(isLetterKey(k(";", "KeyZ"), "z")).toBe(false); // Dvorak ⌘;
    expect(isLetterKey(k(".", "KeyE"), "e")).toBe(false); // Dvorak ⌘.
    expect(isLetterKey(k("'", "KeyQ"), "q")).toBe(false); // Dvorak ⌘' — not Hebrew's "/"
    expect(isLetterKey(k("'", "KeyN"), "n")).toBe(false); // Bépo ⌘' — not New note
    typed("α"); // Greek
    expect(isLetterKey(k(",", "KeyW"), "w")).toBe(false);
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(true); // Hebrew's still, whatever was typed
    // Russian ⌘Ц is still ⌘W; a Latin letter typed shows the Latin layout at once.
    expect(isLetterKey(k("ц", "KeyW"), "w")).toBe(true);
    typed("o");
    expect(isLetterKey(k("'", "KeyW"), "w")).toBe(false);
    expect(isLetterKey(k("/", "KeyQ"), "q")).toBe(false);
  });
});

describe("isModLetter — ⌘/Ctrl + a letter, not AltGr", () => {
  const ev = (key: string, code: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean } = {}) =>
    ({ key, code, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt });
  it("⌘O and ⌘Ц on a Mac, Ctrl+O on Windows", () => {
    expect(isModLetter(ev("o", "KeyO", { meta: true }), "o", true)).toBe(true);
    expect(isModLetter(ev("o", "KeyO", { ctrl: true }), "o", false)).toBe(true);
    expect(isModLetter(ev("ц", "KeyW", { meta: true }), "w", true)).toBe(true);
    expect(isModLetter(ev("o", "KeyO"), "o", true)).toBe(false);
    expect(isModLetter(ev("o", "KeyO"), "o", false)).toBe(false);
  });
  it("a Mac's ⌃ letters are the text's (⌃N a line down, ⌃F a character on) — no New note, no Find", () => {
    for (const l of ["n", "p", "f", "o", "r", "w", "x"]) {
      expect(isModLetter(ev(l, "Key" + l.toUpperCase(), { ctrl: true }), l, true)).toBe(false);
    }
    // ⌃⌘F is the system's Full Screen, not the find bar.
    expect(isModLetter(ev("f", "KeyF", { ctrl: true, meta: true }), "f", true)).toBe(false);
    // The Windows key with a letter is the system's too.
    expect(isModLetter(ev("w", "KeyW", { meta: true }), "w", false)).toBe(false);
  });
  it("Windows AltGr (Ctrl+Alt) types: Polish ó and ń, Hungarian [ and | — no Quick open, New note, Find, Close", () => {
    expect(isModLetter(ev("ó", "KeyO", { ctrl: true, alt: true }), "o", false)).toBe(false);
    expect(isModLetter(ev("ń", "KeyN", { ctrl: true, alt: true }), "n", false)).toBe(false);
    expect(isModLetter(ev("[", "KeyF", { ctrl: true, alt: true }), "f", false)).toBe(false);
    expect(isModLetter(ev("|", "KeyW", { ctrl: true, alt: true }), "w", false)).toBe(false);
    expect(isModLetter(ev("o", "KeyO", { ctrl: true, alt: true }), "o", false)).toBe(false);
  });
});
