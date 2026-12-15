// Text someone else wrote, shown in our own words (a plugin's name in Settings, an
// automation's file name in a dialog): one line, nothing invisible — a name like
// "Spellcheck\n\nThis is part of Voidless" is shown as what it is. The same characters
// as the backend's own dialogs hide (is_hidden, src-tauri/src/trust.rs).

/** Code point ranges of line breaks, control, invisible and direction-changing characters,
 *  and of blank-looking letters (the Hangul fillers, the blank Braille cell). */
const HIDDEN: [number, number][] = [
  [0x00, 0x1f], [0x7f, 0x9f], [0xad, 0xad], [0x34f, 0x34f], [0x61c, 0x61c],
  [0x115f, 0x1160], [0x17b4, 0x17b5], [0x180b, 0x180f], [0x200b, 0x200f],
  [0x2028, 0x202e], [0x2060, 0x206f], [0x2800, 0x2800], [0x3164, 0x3164],
  [0xfe00, 0xfe0f], [0xfeff, 0xfeff], [0xffa0, 0xffa0], [0xfff9, 0xfffb],
  [0xe0000, 0xe007f],
];

export function isHidden(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return HIDDEN.some(([a, b]) => c >= a && c <= b);
}

/** `s` as one line: no line breaks, no control, invisible or direction-changing
 *  characters, at most `max` characters (an ellipsis when cut). */
export function oneLine(s: unknown, max = 60): string {
  const text = [...(typeof s === "string" ? s : "")].map((ch) => (isHidden(ch) ? " " : ch)).join("")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : text;
}
