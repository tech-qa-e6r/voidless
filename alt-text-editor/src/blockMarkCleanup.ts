// ── A block's mark goes with its last link ──
// A link to a block is [[Note#^id|…]] and the block carries " ^id" (blockLinks.ts), drawn
// as a 🔗. When an edit takes the last link to a mark away, the mark is deleted from its
// note too, so no stray 🔗 is left behind. Undo puts the link back — and the mark with it:
// the app keeps what it deleted and writes it back once a link to it shows up again.
// A mark that never had a link ("Copy link to this block", not pasted yet) is left alone.
// Pure text in, edits out — see autotests/unit/blockMarkCleanup.test.ts.

import { anchorInLine, findAnchor, findBlock } from "./blockLinks";

export interface BlockRef { note: string; id: string }

/** [[Note#^id…]], [[#^id…]] and the ![[…]] embed: the note part (may be "") and the mark. */
const REF_RE = /\[\[([^[\]\n|#]*)#\^([A-Za-z0-9-]+)/g;

/** The links to blocks in `text`. */
export function blockRefsIn(text: string): BlockRef[] {
  return [...text.matchAll(REF_RE)].map((m) => ({ note: m[1].trim(), id: m[2] }));
}

const refKey = (r: BlockRef) => `${r.note.toLowerCase()}#^${r.id.toLowerCase()}`;

/** `a` without the links also in `b`, counted: two links to one block, one deleted → one left. */
function minus(a: BlockRef[], b: BlockRef[]): BlockRef[] {
  const left = new Map<string, number>();
  for (const r of b) left.set(refKey(r), (left.get(refKey(r)) ?? 0) + 1);
  return a.filter((r) => {
    const n = left.get(refKey(r)) ?? 0;
    if (n > 0) left.set(refKey(r), n - 1);
    return n === 0;
  });
}

/** The links an edit took away and put in, from the changed lines before and after it. */
export function blockRefDiff(before: string, after: string): { removed: BlockRef[]; added: BlockRef[] } {
  const a = blockRefsIn(before);
  const b = blockRefsIn(after);
  return { removed: minus(a, b), added: minus(b, a) };
}

/** Whether `text` still points at mark `id` in any form — a link, an embed, a Markdown
 *  link, in any note. Loose on purpose: a mark kept for nothing is a stray 🔗, a mark
 *  deleted by mistake is a broken link. */
export function mentionsMark(text: string, id: string): boolean {
  return new RegExp(`#\\^${id}(?![A-Za-z0-9-])`, "i").test(text);
}

/** A deleted mark, enough to put it back: its line (0-based) and that line's text without it. */
export interface RemovedMark { id: string; line: number; text: string }

/** The edit that deletes mark `id` from `doc`, and what it takes to undo it. */
export function markRemoval(doc: string, id: string): { change: { from: number; to: number; insert: string }; removed: RemovedMark } | null {
  const at = findAnchor(doc, id);
  if (!at) return null;
  const lineStart = doc.lastIndexOf("\n", at.from - 1) + 1;
  const line = doc.slice(0, lineStart).split("\n").length - 1;
  return { change: { from: at.from, to: at.to, insert: "" }, removed: { id, line, text: doc.slice(lineStart, at.from) } };
}

/** `s` without the spaces and tabs at its end — by hand: /[ \t]+$/ went quadratic on a
 *  long run of them inside a line, and this runs over every line of the note. */
function trimSpacesEnd(s: string): string {
  let end = s.length;
  while (end > 0 && (s[end - 1] === " " || s[end - 1] === "\t")) end--;
  return s.slice(0, end);
}

/** The edit that puts a deleted mark back: on the line that reads as it did, the one
 *  nearest its old place. None when the mark is back already, or the line was rewritten. */
export function markRestore(doc: string, mark: RemovedMark): { from: number; to: number; insert: string } | null {
  const want = trimSpacesEnd(mark.text);
  if (!want.trim() || findBlock(doc, mark.id)) return null;
  let best: { line: number; from: number; to: number } | null = null;
  const lines = doc.split("\n");
  for (let i = 0, at = 0; i < lines.length; at += lines[i].length + 1, i++) {
    // A file read from disk on Windows can keep "\r\n": the "\r" stays where it is.
    const text = lines[i].endsWith("\r") ? lines[i].slice(0, -1) : lines[i];
    const bare = trimSpacesEnd(text);
    if (bare !== want || anchorInLine(text)) continue;
    if (!best || Math.abs(i - mark.line) < Math.abs(best.line - mark.line)) best = { line: i, from: at + bare.length, to: at + text.length };
  }
  return best ? { from: best.from, to: best.to, insert: ` ^${mark.id}` } : null;
}
