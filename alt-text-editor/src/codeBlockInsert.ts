// "Insert Code Block" ("/" menu, ⌘P). It put "```\n\n```" over the selection wherever the
// caret was: mid-line, the text before stayed on the opening fence's line ("see ```"),
// which no longer opened a block — the closing fence then opened one that ran to the end
// of the note; and a selection was deleted, not put in the block.

import type { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";

/** A line's quote marks and indent ("> ", "  "), as a fence line may start with them. */
const LINE_PREFIX = /^((?:[ \t]*>[ \t]?)*[ \t]*)/;
/** A list item's marker with the spaces after it: the item's text starts past it. */
const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/;
/** A task's box after the marker, with its space: an empty task is "- [ ] ". */
const TASK_BOX = /^\[[ xX]\][ \t]+$/;

/** The edit for a code block at the selection: on lines of its own (the text before and
 *  after it on its lines broken off, the spaces at the break dropped), the selected text
 *  inside it. `before` is the line's text up to the selection, `after` the text from its
 *  end to the end of that line. Every new line carries the line's quote marks and indent,
 *  so in a callout the block stays in it; after a list item's text (one line), the item's
 *  text column, so the block is the item's. With only marks before the caret ("> |") the
 *  block starts there — the "> " was taken for text, and an empty ">" line was left over
 *  a block outside the callout. The caret goes into the code: on the empty line, or after
 *  the wrapped text. `listItem`: the line is a list item by the parse — "1984. A cold
 *  day" under a paragraph's line looks like one but is the paragraph's text, and a block
 *  at its "text column" was more of that paragraph. Offsets are from the start of the
 *  replaced range, `from - trimBefore` .. `to + trimAfter`. Pure — see tests. */
export function planCodeBlockInsert(before: string, selected: string, after: string, listItem: boolean): { insert: string; trimBefore: number; trimAfter: number; caret: number } {
  const lead = LINE_PREFIX.exec(before)![1];
  const breakBefore = before !== lead;
  const breakAfter = after.trim() !== "";
  // Several lines selected in a list keep their own markers: inside the item's column
  // the second "- b" would end the item, and the block with it.
  const marker = listItem && breakBefore && !selected.includes("\n") ? LIST_MARKER.exec(before.slice(lead.length)) : null;
  // An empty item's "- " (or a task's "- [ ] ") keeps its space: it's the item the block
  // goes in — "- [ ]" is no task any more, its box turned into text.
  const rest = marker ? before.slice(lead.length + marker[0].length) : null;
  const markerOnly = rest === "" || (rest !== null && TASK_BOX.test(rest));
  const trimBefore = breakBefore && !markerOnly ? before.length - before.trimEnd().length : 0;
  const trimAfter = breakAfter ? after.length - after.trimStart().length : 0;
  const prefix = lead + (marker ? " ".repeat(marker[0].length) : "");
  const open = (breakBefore ? "\n" + prefix : "") + "```\n" + prefix;
  return {
    insert: open + selected + "\n" + prefix + "```" + (breakAfter ? "\n" + prefix : ""),
    trimBefore,
    trimAfter,
    caret: open.length + selected.length,
  };
}

/** Insert Code Block over the selection `from`–`to` of `state`: the change and where the
 *  caret goes. A selection ending at a line's start (⇧↓) leaves that line out. */
export function codeBlockInsertAt(state: EditorState, from: number, to: number): { changes: { from: number; to: number; insert: string }; caret: number } {
  const doc = state.doc;
  const end = to > from && doc.lineAt(to).from === to ? to - 1 : to;
  const first = doc.lineAt(from), last = doc.lineAt(end);
  const before = doc.sliceString(first.from, from);
  // A list marker where the line's text starts, as the parser reads the line.
  const tree = ensureSyntaxTree(state, first.to, 50) ?? syntaxTree(state);
  const listItem = tree.resolveInner(first.from + LINE_PREFIX.exec(before)![1].length, 1).name === "ListMark";
  const plan = planCodeBlockInsert(before, doc.sliceString(from, end), doc.sliceString(end, last.to), listItem);
  const start = from - plan.trimBefore;
  return { changes: { from: start, to: end + plan.trimAfter, insert: plan.insert }, caret: start + plan.caret };
}
