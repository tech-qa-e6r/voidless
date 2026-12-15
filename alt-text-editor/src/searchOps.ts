// Find and replace inside one note: the matcher that the find field, the highlighter
// and the replace buttons all share, so what is counted, what is lit up and what gets
// rewritten is always the same set of spans.
//
// Matching is plain text, case-insensitive and non-overlapping — the query is never a
// pattern. The scan runs over the document itself through a case-insensitive RegExp,
// NOT over `doc.toLowerCase()`: lowercasing can change a string's length ("İ" → "i̇"),
// which shifts every position after it. Harmless for a highlight, but a replace would
// then rewrite the wrong characters.

/**
 * How many matches the find bar counts and the highlighter lights up before it gives
 * up (the count then reads "1000+"). Replace-all is deliberately uncapped — it is
 * asked for the whole file, and half a file replaced would be worse than slow.
 */
export const MATCH_CAP = 1000;

/** Everything that would otherwise turn the user's query into a pattern. */
function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Start offsets of every match of `query` in `doc`, scanning from `from` on and
 * stopping after `limit` of them, or at the first one starting at `to` or past it. A
 * match is always `query.length` long: the pattern is a literal, and case folding never
 * changes a character count.
 */
export function findMatches(doc: string, query: string, from = 0, limit = Infinity, to = Infinity): number[] {
  const out: number[] = [];
  if (!query) return out;
  const re = new RegExp(escapeRe(query), "gi");
  re.lastIndex = Math.max(0, from);
  let m: RegExpExecArray | null;
  while (out.length < limit && (m = re.exec(doc)) !== null && m.index < to) {
    out.push(m.index);
    re.lastIndex = m.index + m[0].length; // non-overlapping, like the highlighter
  }
  return out;
}

/**
 * The match to jump to from `pos`, wrapping around the ends of the document, or -1
 * when there are none. Forward takes the first match at or after `pos` (so the caret
 * sitting at the end of the current match lands on the next one); backward takes the
 * last one that starts before it.
 */
export function pickMatch(matches: number[], pos: number, forward: boolean): number {
  if (matches.length === 0) return -1;
  if (forward) return matches.find((p) => p >= pos) ?? matches[0];
  for (let i = matches.length - 1; i >= 0; i--) if (matches[i] < pos) return matches[i];
  return matches[matches.length - 1];
}

/**
 * pickMatch over every match from `from` on, without listing them all: one letter in a
 * long note is hundreds of thousands, listed again on every Enter, ⇧Enter, ⌘G and
 * Replace. `counted` is the find bar's own findMatches(doc, query, from, MATCH_CAP + 1),
 * when the caller has it. Exact while `pos` is within the counted matches. Past them the
 * match is looked for near `pos` — forward from it, back in a stretch before it (before
 * the note's end, going round from the first match) that doubles until one turns up; for
 * a query that overlaps itself ("aa" in "aaa") that one can start inside a match the full
 * list would have stepped over.
 */
export function nextMatch(
  doc: string,
  query: string,
  from: number,
  pos: number,
  forward: boolean,
  counted = findMatches(doc, query, from, MATCH_CAP + 1),
): number {
  const last = counted[counted.length - 1];
  if (counted.length <= MATCH_CAP || (pos <= last && (forward || pos > counted[0]))) return pickMatch(counted, pos, forward);
  if (forward) return findMatches(doc, query, pos, 1)[0] ?? counted[0];
  const to = pos > last ? pos : doc.length;
  // Ends by the stretch from `last`, a match before `to`, at the latest.
  for (let span = 1024; ; span *= 2) {
    const near = findMatches(doc, query, Math.max(last, to - span), Infinity, to);
    if (near.length) return near[near.length - 1];
  }
}

/**
 * One CodeMirror changeset for every match from `from` on — dispatched together it is
 * a single undo step for the whole file. `from` is how the frontmatter is left alone:
 * it is edited through the panel above the note, and the editor's transaction filter
 * clips an edit reaching into it anyway.
 */
export function planReplaceAll(
  doc: string,
  query: string,
  replacement: string,
  from = 0,
): { from: number; to: number; insert: string }[] {
  return findMatches(doc, query, from).map((at) => ({
    from: at,
    to: at + query.length,
    insert: replacement,
  }));
}
