// Where a block (a table, a drawing, a sheet) goes in the text, and what goes with it when
// it leaves. Pure — no CodeMirror — so it's unit-testable.
//
// Each insert used to add a fixed template, "\n…\n" around it. On an empty line between
// blank lines that left two blank lines on each side; mid-line the rest of the line ran on
// under a table, where GitHub and Obsidian (GFM) read it as one more row of it; an empty
// note started with an empty line. A table deleted from between blank lines left two.

export interface BlockInsert {
  /** The change: replaces `from`–`to` (the selection, widened over blanks around it). */
  from: number;
  to: number;
  insert: string;
  /** Where the block's own text starts, in the document after the change. */
  blockFrom: number;
  /** The start of the line under the block, in the document after the change. */
  after: number;
}

const isBlank = (s: string) => s.trim() === "";

/** The line of `doc` that starts at `start`, without its line break. */
const lineFrom = (doc: string, start: number) => {
  const end = doc.indexOf("\n", start);
  return doc.slice(start, end < 0 ? doc.length : end);
};

/** The start of the line `pos` is on. */
const lineStartOf = (doc: string, pos: number) => (pos > 0 ? doc.lastIndexOf("\n", pos - 1) + 1 : 0);

/** The line above the one that starts at `lineStart` (> 0). */
const lineAbove = (doc: string, lineStart: number) => lineFrom(doc, lineStartOf(doc, lineStart - 1));

/** `block` (its lines, without line breaks at its ends) in place of `from`–`to` of
 *  `doc`, on lines of its own with one blank line between it and the text around it:
 *  text before the caret on its line stays a line above it, text after the caret goes
 *  under it as its own paragraph. Blank lines already there are used, not added to; at
 *  the very top of the note nothing goes above it. The block always has a line under it
 *  (the caret's place when the block is done). */
export function planBlockInsert(doc: string, from: number, to: number, block: string): BlockInsert {
  const lineStart = lineStartOf(doc, from);
  const nl = doc.indexOf("\n", to);
  const lineEnd = nl < 0 ? doc.length : nl;
  const before = doc.slice(lineStart, from);
  const rest = doc.slice(to, lineEnd);

  let lead: string;
  if (!isBlank(before)) {
    // The text before stays a line of its own, without the spaces it ended in.
    from -= before.length - before.trimEnd().length;
    lead = "\n\n";
  } else {
    // Only spaces before the caret: the block starts the line (four of them would have
    // made a fence or a table an indented code block).
    from = lineStart;
    lead = lineStart === 0 || isBlank(lineAbove(doc, lineStart)) ? "" : "\n";
  }

  let tail: string;
  if (!isBlank(rest)) {
    // The rest of the line, its leading spaces dropped, becomes the paragraph under it.
    to += rest.length - rest.trimStart().length;
    tail = "\n\n";
  } else {
    to = lineEnd;
    // The note ends here: a line under the block for the caret. Text right below: a blank
    // line between. A blank line below: it's the one.
    const next = nl < 0 ? null : lineFrom(doc, nl + 1);
    tail = next === null || !isBlank(next) ? "\n" : "";
  }

  const insert = lead + block + tail;
  const blockFrom = from + lead.length;
  return { from, to, insert, blockFrom, after: blockFrom + block.length + 1 };
}

/** What to delete to take a block (`from`: the start of its first line, `to`: the end of
 *  its last) out of `doc`: its lines and one line break, so no empty line is left in its
 *  place — and, when it stood between blank lines (or at the top of the note over one),
 *  one of those too, so one blank line is left between the text before and after it, not
 *  two. */
export function blockRemoval(doc: string, from: number, to: number): { from: number; to: number } {
  const nl = doc.indexOf("\n", to);
  const below = nl < 0 ? null : lineFrom(doc, nl + 1);
  const belowEnd = nl < 0 ? to : nl + 1 + (below?.length ?? 0);
  if (from === 0) {
    // At the top: the line break after it, and a blank line under it with its own.
    if (below !== null && isBlank(below)) return { from, to: Math.min(belowEnd + 1, doc.length) };
    return { from, to: Math.min(to + 1, doc.length) };
  }
  if (below !== null && isBlank(below) && isBlank(lineAbove(doc, from))) return { from: from - 1, to: belowEnd };
  return { from: from - 1, to };
}
