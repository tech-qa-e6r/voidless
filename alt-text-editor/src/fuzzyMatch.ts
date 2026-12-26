// How well a name answers what's typed in ⌘P and ⌘O. Plain "contains" missed the ways
// people type there: the starts of words ("ins tab" → Insert Table) and a few letters
// of a name in order ("tbl" → Table).

/** Higher is better; -1 — no match. 4: the text starts with the query; 3: every word of
 *  the query starts a word of the text, in order; 2: the query is somewhere in it; 1 to
 *  just under 2: its letters are in it, in order — highest when each starts a word ("cb":
 *  Code Block), then when they stay inside the word the first one starts ("tbl": Table
 *  over Link To BLock, whose t is a filler word's), and the more of them start a word or
 *  follow one another, the higher ("tbl": Table over inserT BulLet). Case doesn't matter,
 *  nor how a letter is encoded (a name from an old Mac disk or a zip spells й as и and a
 *  combining breve), nor ё typed as е. Pure — see tests. */
export function matchScore(text: string, query: string): number {
  const q = fold(query.trim());
  if (!q) return 0;
  const s = fold(text);
  if (s.startsWith(q)) return 4;
  const words = s.split(/[\s/._\-–—(),:]+/).filter(Boolean);
  let w = 0;
  let inOrder = true;
  for (const part of q.split(/\s+/)) {
    while (w < words.length && !words[w].startsWith(part)) w++;
    if (w === words.length) { inOrder = false; break; }
    w++;
  }
  if (inOrder) return 3;
  if (s.includes(q)) return 2;
  const letters = q.replace(/\s+/g, "");
  const wordStart = (k: number) => k === 0 || SEP.test(s[k - 1]);
  let best = -1;
  // Each place the first letter occurs is a try; the rest follow greedily from there.
  for (let start = s.indexOf(letters[0]); start >= 0; start = s.indexOf(letters[0], start + 1)) {
    let at = start;
    let good = wordStart(start) ? 1 : 0;
    let starts = good;
    // The first letter starts a word and the rest stay in it.
    let oneWord = good === 1;
    let matched = 1;
    for (let k = 1; k < letters.length; k++) {
      const next = s.indexOf(letters[k], at + 1);
      if (next < 0) break;
      if (wordStart(next)) starts++;
      if (next === at + 1 || wordStart(next)) good++;
      if (oneWord && SEP.test(s.slice(at + 1, next + 1))) oneWord = false;
      at = next;
      matched++;
    }
    if (matched === letters.length) {
      const score = starts === letters.length ? 1.9 : 1 + (oneWord ? 0.5 : 0) + (0.4 * good) / letters.length;
      best = Math.max(best, score);
    }
  }
  return best;
}

// What parts words in a name.
const SEP = /[\s/._\-–—(),:]/;

// A combining mark: what a decomposed letter (é as e + ´, й as и + ˘, が as か + ゛) is
// spelled with, or a Hangul syllable's vowel/final jamo. Only a string holding one can
// change under NFC, and most names hold none: matchScore runs on every note per keystroke.
const COMBINING = /[\p{M}\u1160-\u11ff]/u;

/** `s` in NFC — the form a keyboard types — so a name stored decomposed (an old Mac
 *  disk, a zip, some sync clients) compares equal to the same name typed. */
const toNfc = (s: string): string => (COMBINING.test(s) ? s.normalize("NFC") : s);

const fold = (x: string) => toNfc(x).toLowerCase().replace(/ё/g, "е");
