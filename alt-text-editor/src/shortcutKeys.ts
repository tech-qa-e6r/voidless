// A user-recorded keyboard shortcut, stored and matched by `KeyboardEvent.code`
// rather than `key`: `code` is the physical key, so a combo recorded on a Latin
// layout still fires while typing in Cyrillic (where `key` would be "т", not "t").

export type KeyCombo = {
  code: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  shift: boolean;
  /** The letter the layout typed on that key when it was recorded, when it isn't the
   *  key's QWERTY name (AZERTY's A is on QWERTY's Q) — the label shows it. */
  key?: string;
};

/** F1 is what templates were bound to before the shortcut became recordable. */
export const DEFAULT_TEMPLATE_SHORTCUT: KeyCombo = {
  code: "F1",
  ctrl: false,
  meta: false,
  alt: false,
  shift: false,
};

const MODIFIER_CODES = new Set([
  "ControlLeft", "ControlRight",
  "MetaLeft", "MetaRight",
  "AltLeft", "AltRight",
  "ShiftLeft", "ShiftRight",
  "CapsLock",
]);

const isFunctionKey = (code: string) => /^F([1-9]|1[0-9]|2[0-4])$/.test(code);

/** The layout's letter on a letter key, when it isn't the key's QWERTY name: an AZERTY
 *  ⌘A was labelled ⌘Q, a QWERTZ Ctrl+Z Ctrl+Y. A non-Latin layout's letter isn't kept —
 *  menus name those keys by Latin letters (⌘C on Russian too) — nor one typed under ⌥,
 *  a symbol on a Mac. */
function layoutLetter(e: Partial<Pick<KeyboardEvent, "key" | "altKey">>, code: string): string | undefined {
  if (!/^Key[A-Z]$/.test(code) || e.altKey || !e.key) return undefined;
  const k = e.key.toLowerCase();
  return /^[a-z]$/.test(k) && k !== code.slice(3).toLowerCase() ? k : undefined;
}

export function comboFromEvent(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey"> & Partial<Pick<KeyboardEvent, "key">>): KeyCombo {
  const key = layoutLetter(e, e.code);
  return { code: e.code, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, ...(key ? { key } : {}) };
}

/** A lone modifier is not a shortcut, and a bare letter would swallow typing. */
export function isRecordableCombo(combo: KeyCombo): boolean {
  if (!combo.code || MODIFIER_CODES.has(combo.code)) return false;
  if (isFunctionKey(combo.code)) return true;
  return combo.ctrl || combo.meta || combo.alt;
}

/** Keys that type a character: a letter, a digit, punctuation, the space bar. */
const TYPING_KEY = /^(?:Key[A-Z]|Digit\d|Space|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|IntlBackslash|IntlRo|IntlYen|Semicolon|Quote|Comma|Period|Slash)$/;

/** A combo that types a character on this system, so taking it would eat that character:
 *  Ctrl+Alt on Windows is AltGr (a German Ctrl+Alt+Q is "@", a Polish Ctrl+Alt+A "ą"), and
 *  ⌥ without ⌘ or ⌃ on a Mac types a symbol or a dead key (⌥E, then e, is "é"). Refused
 *  when recorded; one stored before still works. */
export function typesCharacter(combo: KeyCombo, platform: "mac" | "win"): boolean {
  if (!TYPING_KEY.test(combo.code)) return false;
  return platform === "win" ? combo.ctrl && combo.alt && !combo.meta : combo.alt && !combo.ctrl && !combo.meta;
}

export function matchesCombo(
  e: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
  combo: KeyCombo,
): boolean {
  return (
    e.code === combo.code &&
    e.ctrlKey === combo.ctrl &&
    e.metaKey === combo.meta &&
    e.altKey === combo.alt &&
    e.shiftKey === combo.shift
  );
}

export function serializeCombo(combo: KeyCombo): string {
  const parts: string[] = [];
  if (combo.ctrl) parts.push("ctrl");
  if (combo.meta) parts.push("meta");
  if (combo.alt) parts.push("alt");
  if (combo.shift) parts.push("shift");
  // The layout's letter rides on the key ("meta+KeyQ=a"); a QWERTY combo reads as before.
  parts.push(combo.key ? `${combo.code}=${combo.key}` : combo.code);
  return parts.join("+");
}

export function parseCombo(raw: unknown): KeyCombo | null {
  if (typeof raw !== "string" || !raw) return null;
  const parts = raw.split("+");
  const [code, key] = (parts.pop() ?? "").split("=");
  if (!code) return null;
  const combo: KeyCombo = {
    code,
    ctrl: parts.includes("ctrl"),
    meta: parts.includes("meta"),
    alt: parts.includes("alt"),
    shift: parts.includes("shift"),
    ...(key && /^[a-z]$/.test(key) ? { key } : {}),
  };
  return isRecordableCombo(combo) ? combo : null;
}

/** The printable name of the key itself, without modifiers. */
export function keyLabel(code: string): string {
  if (isFunctionKey(code)) return code;
  const named: Record<string, string> = {
    Space: "Space", Enter: "Enter", Tab: "Tab", Backspace: "Backspace", Delete: "Delete",
    Escape: "Esc", Home: "Home", End: "End", PageUp: "PgUp", PageDown: "PgDn",
    ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→",
    Backquote: "`", Minus: "−", Equal: "=", BracketLeft: "[", BracketRight: "]",
    Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".", Slash: "/",
  };
  if (named[code]) return named[code];
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  if (code.startsWith("Numpad")) return `Num ${code.slice(6)}`;
  return code;
}

/** macOS spells modifiers as symbols in Apple's own order: ⌃ ⌥ ⇧ ⌘. A letter key is
 *  named by the layout's letter it was recorded with. */
export function formatCombo(combo: KeyCombo, platform: "mac" | "win"): string {
  const label = combo.key ? combo.key.toUpperCase() : keyLabel(combo.code);
  if (platform === "mac") {
    let out = "";
    if (combo.ctrl) out += "⌃";
    if (combo.alt) out += "⌥";
    if (combo.shift) out += "⇧";
    if (combo.meta) out += "⌘";
    return out + label;
  }
  const parts: string[] = [];
  if (combo.ctrl) parts.push("Ctrl");
  if (combo.meta) parts.push("Win");
  if (combo.alt) parts.push("Alt");
  if (combo.shift) parts.push("Shift");
  parts.push(label);
  return parts.join("+");
}
