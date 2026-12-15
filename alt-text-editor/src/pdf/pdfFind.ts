// Find in a PDF. A page's text runs — the text layer's spans, one per run, in the same
// order — are joined into one searchable string, and a match in it maps back to runs and
// offsets, so the reader can box it in the spans. Case and accents don't count (ё finds е,
// é finds e, the ﬁ ligature finds fi — but й isn't и), any run of spaces or a line break is
// one space (a break after Chinese or Japanese is none), and a word hyphenated at a line's
// end is found whole. Pure — see tests.

/** A text run as the text layer gets it: its text and whether a line ends after it. */
export interface FindRun { str: string; hasEOL: boolean }
/** A place in the runs: the run and a UTF-16 offset in its text. */
export interface RunPos { run: number; offset: number }
/** A match, `end` exclusive. */
export interface FindHit { start: RunPos; end: RunPos }

const SPACE = /\s/;
// Soft hyphen, zero-width space/joiners, BOM: in the text, not in what's read.
const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/;
const HYPHEN = /[-\u2010\u00ad]$/;
const LETTER = /\p{L}/u;
const LOWER = /^\p{Ll}/u;
// Written without spaces: a line break there joins, as in pdf.js's find.
const CJK = /[\p{Ideographic}\u3040-\u30ff]/u;
// NFKD writes й as и and a breve, but it's a letter of its own, as browsers' find keeps it:
// мой isn't мои. ё is е all the same — Russian often writes it so.
const SHORT_I = /[йЙ]/;

/** One character as find compares it: compatibility-decomposed, accents off, lower case. */
function fold(ch: string): string {
  const code = ch.charCodeAt(0);
  if (code < 0x80) return code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : ch;
  if (INVISIBLE.test(ch)) return "";
  if (SHORT_I.test(ch)) return "й";
  return ch.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
}

/** The first visible character after run `i` (across empty runs), "" at the end. */
function nextChar(runs: FindRun[], i: number): string {
  for (let j = i + 1; j < runs.length; j++) if (runs[j].str) return runs[j].str[0];
  return "";
}

/** A line ends after run `i`: on it, or on the empty runs after it (a tagged PDF's marked
 *  content gives the break a run of its own). */
function endsLine(runs: FindRun[], i: number): boolean {
  if (runs[i].hasEOL) return true;
  for (let j = i + 1; j < runs.length && !runs[j].str; j++) if (runs[j].hasEOL) return true;
  return false;
}

/** A line ending in a hyphen inside a word ("exam-" / "ple"): the hyphen and the break go. */
function hyphenated(runs: FindRun[], i: number): boolean {
  const { str } = runs[i];
  return HYPHEN.test(str) && str.length > 1 && LETTER.test(str[str.length - 2]) && endsLine(runs, i) && LOWER.test(nextChar(runs, i));
}

interface Folded { text: string; run: number[]; from: number[]; to: number[] }

function foldRuns(runs: FindRun[], withMap: boolean): Folded {
  const out: Folded = { text: "", run: [], from: [], to: [] };
  const chars: string[] = [];
  let space = true; // no space at the start
  const emit = (s: string, run: number, from: number, to: number) => {
    // A character that folds to nothing (a combining accent, a soft hyphen) belongs to the
    // one before it: a match ending there covers it too.
    const last = out.run.length - 1;
    if (!s && withMap && last >= 0 && out.run[last] === run && out.to[last] === from) out.to[last] = to;
    for (const c of s) {
      if (c === " ") {
        if (space) continue;
        space = true;
      } else space = false;
      chars.push(c);
      if (withMap) { out.run.push(run); out.from.push(from); out.to.push(to); }
    }
  };
  let join = false; // the last run with text ends in a hyphenated word: its breaks go
  runs.forEach(({ str, hasEOL }, i) => {
    if (str) join = hyphenated(runs, i);
    for (let off = 0; off < str.length;) {
      let ch = String.fromCodePoint(str.codePointAt(off) as number);
      let to = off + ch.length;
      // й written as и and a breve is й too.
      if (str[to] === "\u0306" && (ch === "и" || ch === "И")) { ch = "й"; to++; }
      if (!(join && to === str.length)) emit(SPACE.test(ch) ? " " : fold(ch), i, off, to);
      off = to;
    }
    if (hasEOL && !join && !CJK.test(chars[chars.length - 1] ?? "")) emit(" ", i, str.length, str.length);
  });
  if (chars[chars.length - 1] === " ") {
    chars.pop();
    if (withMap) { out.run.pop(); out.from.pop(); out.to.pop(); }
  }
  out.text = chars.join("");
  return out;
}

/** What a typed query looks for. Empty: nothing to find. */
export const foldQuery = (query: string): string => foldRuns([{ str: query, hasEOL: false }], false).text;

/** A page's searchable text (keep it per page: finding a new query in it is a scan). */
export const pageFindText = (runs: FindRun[]): string => foldRuns(runs, false).text;

/** Where a folded query starts in a page's folded text, matches not overlapping. */
export function findOffsets(text: string, query: string): number[] {
  const out: number[] = [];
  if (!query) return out;
  for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) out.push(at);
  return out;
}

/** The page's matches of a folded query, as places in its runs — in the order of
 *  findOffsets over pageFindText of the same runs. */
export function findHits(runs: FindRun[], query: string): FindHit[] {
  const f = foldRuns(runs, true);
  return findOffsets(f.text, query).map((at) => {
    const last = at + query.length - 1;
    return { start: { run: f.run[at], offset: f.from[at] }, end: { run: f.run[last], offset: f.to[last] } };
  });
}
