// Words and characters for the status bar — of the note, and of the selection when
// there is one. The YAML on top isn't the note's text and doesn't count, nor does what
// the editor hides or draws in the text's place: a drawing's or a sheet's JSON (a pasted
// picture made one note "109,000 words"), a table's column options, a block's " ^id"
// mark, a link's phrase, an alarm, an embedded picture.

import { getFmEnd } from "./editorUtils";
import { fenceOpenLen, isFenceCloser } from "./plugins/markdownBlocks";

/** A word: letters with their marks (a vowel sign, a virama, harakat, niqqud, an accent
 *  typed apart) or digits, any alphabet, with an inner apostrophe, hyphen, geresh or
 *  joiner ("don't", "e-mail", "из-за", צה״ל, Persian's half-space) kept in one; a
 *  number's "3.14", "1,000" or "10:00" is one too. Markup around it doesn't count. */
const WORD = /\p{N}+(?:[.,:]\p{N}+)+|[\p{L}\p{M}\p{N}]+(?:(?:['’\u2010\u2011\u05F3\u05F4-]|\u200C|\u200D)[\p{L}\p{M}\p{N}]+)*/gu;

/** Chinese and Japanese leave no space between words: each character is one, as Word
 *  and Obsidian count them (the kana length mark too). */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u30FC\uFF70]/gu;

/** Thai, Lao, Myanmar and Khmer leave none either, and a character isn't a word there:
 *  the system's word breaker (a dictionary) finds them. */
const UNSPACED = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF]/u;

/** What can make several code points one character on screen: marks, joiners, variation
 *  selectors, Hangul jamo, Thai/Lao am, prepended signs, and anything past the BMP
 *  (emoji, flags, skin tones). Text without any is counted by its length. */
const CLUSTERS = /[\p{M}\uFF9E\uFF9F\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF\u0E33\u0EB3\u0600-\u0605\u06DD\u070F\u08E2\u{10000}-\u{10FFFF}]|\u200C|\u200D/u;

/** The languages the editor draws as a block instead of showing their text. */
export const BLOCK_LANGS: ReadonlySet<string> = new Set(["excalidraw", "univer"]);

/** An alarm token (alarms.ts TOKEN_RE): drawn as a chip, not text. */
const ALARM = /@⏰(?:\[[^[\]\n]{0,200}\]|\s*(?:\d{1,2}\.\d{1,2}(?:\.\d{4})?\s+)?\d{1,2}:\d{2})/g;

/** A block's " ^id" mark at the end of a line (blockLinks.ts ANCHOR_RE), hidden. */
const ANCHOR = /[ \t]\^[A-Za-z0-9-]+[ \t]*$/;

/** `%%progress%%` ending a line is drawn as a bar. Found by hand, as livePreview does: a
 *  regex with blanks before it, unanchored, went quadratic over a long run of blanks. */
const PROGRESS = "%%progress%%";
const dropProgress = (line: string) => {
  const s = line.trimEnd();
  return s.endsWith(PROGRESS) ? s.slice(0, -PROGRESS.length).trimEnd() : line;
};

/** `<!-- table-columns: {…} -->` alone on its line: the table's options, hidden. */
const isTableConfig = (line: string) => {
  const s = line.trim();
  return s.startsWith("<!--") && s.endsWith("-->") && /^<!--\s*table-columns:/.test(s);
};

/** The text the editor shows as text, line breaks kept. A drawing's or a sheet's fence
 *  goes whole, but only once closed — an open one is drawn as code, so it's text. Inside
 *  code, a " ^id" is just text. */
function shownText(text: string, blockLangs: { has(lang: string): boolean }): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, "");
    const open = fenceOpenLen(line);
    if (open > 0) {
      let close = i + 1;
      while (close < lines.length && !isFenceCloser(lines[close].replace(/\r$/, ""), open)) close++;
      const closed = close < lines.length;
      if (!(closed && blockLangs.has(line.replace(/^\s*`{3,}/, "").trim()))) out.push(...lines.slice(i, close + 1));
      i = close;
      continue;
    }
    if (isTableConfig(line)) continue;
    out.push(/^\s*\|/.test(line) ? line : dropProgress(line.replace(ANCHOR, "")));
  }
  return out.join("\n")
    // A block link's phrase rides on it as a comment the link hides (blockLinks.ts); only
    // a link into a note carries one, after a page link it's text. Up to its first "#"
    // the link can't hold another: with it, one "[[" on a long line of "#" was quadratic.
    .replace(/(\[\[[^[\]\n#]*#[^[\]\n]*\]\])%%[^%\n]+%%/g, "$1")
    .replace(ALARM, "")
    // A picture or an embedded note shows in place of its markup.
    .replace(/!\[\[[^[\]\n]*\]\]/g, "")
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "");
}

/** The words a reader sees: a link's text, not its address; a page link's label (or the
 *  note's name, without its folder); no task boxes or list numbers (the editor draws its
 *  own labels over them); a bare web address is one word; a table cell's <br> breaks. */
const readerWords = (text: string) => text
  .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
  .replace(/\[\[([^\]|\n]+?)(?:\\?\|([^\]\n]+))?\]\]/g, (_m, target: string, label?: string) => label ?? target.split("/").pop() ?? target)
  .replace(/^[ \t]*(?:[-*+]|\d+(?:\.\d+)*\.)[ \t]+\[[ xX]\]/gm, "")
  .replace(/^[ \t]*\d+(?:\.\d+)*[.)](?=\s)/gm, "")
  .replace(/https?:\/\/\S+/g, "url")
  .replace(/<br\s*\/?>/gi, " ");

let wordBreaker: Intl.Segmenter | null | undefined;
let charBreaker: Intl.Segmenter | null | undefined;
const segmenter = (granularity: "word" | "grapheme"): Intl.Segmenter | null => {
  try { return typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity }) : null; }
  catch { return null; }
};

function countWords(text: string): number {
  // Each Chinese or Japanese character is a word of its own; the rest, by WORD.
  let n = 0;
  const words = readerWords(text).replace(CJK, () => { n++; return " "; });
  if (!UNSPACED.test(words)) return n + (words.match(WORD)?.length ?? 0);
  for (const m of words.matchAll(WORD)) {
    if (!UNSPACED.test(m[0])) { n++; continue; }
    wordBreaker ??= segmenter("word");
    if (!wordBreaker) { n++; continue; }
    let k = 0;
    for (const s of wordBreaker.segment(m[0])) if (s.isWordLike) k++;
    n += Math.max(1, k);
  }
  return n;
}

/** Non-ASCII runs of a line, closer than three ASCII characters joined into one. */
const NON_ASCII = /[\u0080-\uFFFF]+(?:[^\u0080-\uFFFF]{1,2}[\u0080-\uFFFF]+)*/g;

/** Between two pieces given to the breaker at once: a control character, a break on
 *  either side whatever is next to it (a line break isn't one after a carriage return). */
const SEP = "\u0001";

/** Characters as the eye counts them, line breaks aside: an emoji family or a flag is
 *  one, an accent typed apart joins its letter. Only lines that can hold such a cluster
 *  go through the (slower) breaker, and of them only the non-ASCII runs, each with an
 *  ASCII neighbour on either side (a keycap's digit, an "e" and its accent, a prepended
 *  sign's letter) — two ASCII characters side by side are always two — all in one call:
 *  each call has its own cost, and a long note with an emoji on every line, each line
 *  broken whole, took several times as long to count. */
function countChars(text: string): number {
  let n = 0;
  const pieces: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!CLUSTERS.test(line)) { n += line.length; continue; }
    let at = 0;
    for (const m of line.matchAll(NON_ASCII)) {
      const from = Math.max(at, m.index - 1);
      const to = Math.min(line.length, m.index + m[0].length + 1);
      n += from - at;
      pieces.push(line.slice(from, to));
      at = to;
    }
    n += line.length - at;
  }
  if (pieces.length === 0) return n;
  charBreaker ??= segmenter("grapheme");
  if (!charBreaker) {
    for (const piece of pieces) for (const _ of piece) n++;
    return n;
  }
  for (const _ of charBreaker.segment(pieces.join(SEP))) n++;
  return n - (pieces.length - 1);
}

export interface TextStats { words: number; chars: number }

/** Words and characters of `text` (line breaks aren't characters). `blockLangs`: the
 *  fence languages drawn as a block (vault plugins add theirs). Pure — see tests. */
export function textStats(text: string, blockLangs: { has(lang: string): boolean } = BLOCK_LANGS): TextStats {
  const shown = shownText(text, blockLangs);
  return { words: countWords(shown), chars: countChars(shown) };
}

/** The same for a note's text, without its frontmatter. */
export function noteStats(doc: string, blockLangs: { has(lang: string): boolean } = BLOCK_LANGS): TextStats {
  return textStats(doc.slice(getFmEnd(doc)), blockLangs);
}
