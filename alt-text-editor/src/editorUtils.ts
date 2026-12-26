import { Annotation, ChangeSet, type EditorState, type TransactionSpec } from "@codemirror/state";
import { FmField } from "./FrontmatterPanel";
import { indentWidth } from "./listNumbering";
import { templateDefaultValue, type TemplateField } from "./templateFields";
import { keyBlockEnd } from "./base/frontmatter";
import { anchorInLine } from "./blockLinks";
import { foldPath } from "./vaultPath";

export const skipFmGuard = Annotation.define<true>();

// Marks transactions that replace the document programmatically (file open, tab
// switch, external reload, clear-on-close) rather than via user editing. The
// autosave listener uses this to avoid (a) saving freshly-loaded content back to
// disk and (b) cancelling a pending save for the file being switched away from.
export const programmaticLoad = Annotation.define<true>();

// Marks the YAML panel's own edits: the panel already shows what it wrote, and reading
// the value back would trim a space just typed at its end.
export const fmPanelEdit = Annotation.define<true>();

// "/" is the path separator (a name like "/" silently becomes a hidden ".md" file)
// and ":" is its Finder alias on macOS — both corrupt vault paths. Leading dots
// would create dotfiles invisible to the tree.
// "#", "^", "[" and "]" break every link to the name: [[C# tips]] reads as the heading
// "tips" of a note "C" (a click made an empty C.md), [[Plan [v2]]] isn't a link at all.
// Windows' rules too, as a vault syncs between computers: no control characters, and none
// of its device names (CON, NUL, COM1…, with any extension) — no file there can have one.
export function sanitizeFileName(raw: string): string {
  // Leading dots and spaces go together: ". ." left a "." (a folder named nothing once
  // nameOnDisk took its last dot).
  const name = raw.replace(/[/\\:*?"<>|#^[\]]/g, "-").replace(/\p{Cc}/gu, " ").replace(/^[.\s]+/, "").trim();
  return name.replace(/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\s*(\.|$))/i, "$1-");
}

/** A name as the disk keeps it: Windows drops a trailing dot or space, so a folder
 *  "Books etc." landed as "Books etc" while the app went on naming the other. A note's
 *  ".md" comes after its dots, so only folders and files without an extension lose one. */
export const nameOnDisk = (name: string): string => name.replace(/[. ]+$/, "");

/** A note name that a [[link]] can't spell: "#" starts a heading, "^" a block, "[" "]"
 *  and "|" end the link. Only a file made outside the app can still have one. */
export const unlinkableName = (name: string): boolean => /[#^[\]|]/.test(name);

/** The page link to `name` that takes the place of `raw` (✎ on a link; "" for a new one):
 *  the words written for it stay, with the bar as it was ("\|" in a table cell) —
 *  [[Ideas|the weekend list]] → [[Table|the weekend list]]. */
export function relinkedPage(raw: string, name: string): string {
  const label = /^\[\[[^[\]|\\]*(\\?\|[^[\]]*)\]\]$/.exec(raw)?.[1] ?? "";
  return `[[${name}${label}]]`;
}

// Find the last line that belongs to the list item at `idx` — its deeper-indented
// descendants (incl. blank lines between them). Returns -1 when the line isn't a list
// item (-, *, +, or "N.") or has no nested children, i.e. nothing to fold. Works on any
// kind of list/checklist. `lineText`/`total` are accessors so it's pure and testable
// without a CodeMirror document. All indices 0-based.
export function listFoldEndLine(
  lineText: (n: number) => string | undefined,
  total: number,
  idx: number,
): number {
  const m = lineText(idx)?.match(/^(\s*)([-*+]|\d+(?:\.\d+)*\.)\s+/);
  if (!m) return -1;
  // In columns, a tab to the next multiple of four — as the list is drawn.
  const indent = indentWidth(m[1]);
  let end = -1;
  for (let i = idx + 1; i < total; i++) {
    const t = lineText(i) ?? "";
    if (t.trim() === "") continue; // blank: kept only if a deeper line follows
    const childIndent = indentWidth(/^\s*/.exec(t)![0]);
    if (childIndent > indent) end = i;
    else break;
  }
  return end;
}

const BULLET_ITEM = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED_ITEM = /^(\s*)(\d+(?:\.\d+)*\.)\s+(.*)$/;
const TASK_BOX = /^\[[ xX]\](?=\s|$)/;

/** The lines after the bulleted ("- ") or numbered ("1. ") list command: all of that kind
 *  already → they lose their markers; else each gets one — the other kind's swapped, plain
 *  text given one, numbers running 1, 2, 3 (the caller puts them in step with the list).
 *  A task keeps its box: with the marker gone "[ ]" was plain text and the checklist with
 *  it, so a task that loses its number turns "- [ ]", and a bulleted one stays as it is.
 *  Pure — see tests. */
export function toggleListLines(texts: readonly string[], ordered: boolean): string[] {
  const kind = ordered ? ORDERED_ITEM : BULLET_ITEM;
  const strip = texts.every((t) => kind.test(t));
  return texts.map((text, i) => {
    const m = BULLET_ITEM.exec(text) ?? ORDERED_ITEM.exec(text);
    const indent = m ? m[1] : /^\s*/.exec(text)![0];
    const rest = m ? m[3] : text.trimStart();
    if (strip) return TASK_BOX.test(rest) ? `${indent}- ${rest}` : `${indent}${rest}`;
    return `${indent}${ordered ? `${i + 1}. ` : "- "}${rest}`;
  });
}

// PyCharm-style "skip out of brackets": given the line text on each side of the caret,
// return how many chars the caret should jump over a run of closing brackets that have a
// matching opener earlier on the line, or 0 to fall through to normal Tab/→ behaviour.
// `onlyWiki` restricts to the "]]" case (used for →, so single-char nav stays normal).
export function bracketSkipCount(before: string, after: string, onlyWiki: boolean): number {
  if (after.startsWith("]]") && before.includes("[[")) return 2;
  if (onlyWiki) return 0;
  if (after[0] === ")" && before.includes("(")) return 1;
  if (after[0] === "]" && before.includes("[")) return 1;
  return 0;
}

// What may follow the "/" of the slash menu: nothing yet, or a word and more words.
// Any script, not just Latin — the labels follow the interface language. A space
// straight after the slash is prose ("A / B"), not a query.
export const SLASH_QUERY = /^(?:[\p{L}\p{N}][\p{L}\p{N} ]*)?$/u;

// Where the slash menu's query starts in `before` (the line up to the caret): just past
// a "/" that begins a word — at the line start or after whitespace — or -1. A slash
// inside a word ("руб/мес", "и/или", "client/server") used to open the menu, the query
// fuzzy-matched a command, and the Enter that ended the line ran it.
export function slashQueryStart(before: string): number {
  const slash = before.lastIndexOf("/");
  if (slash < 0 || (slash > 0 && !/\s/.test(before[slash - 1]))) return -1;
  return SLASH_QUERY.test(before.slice(slash + 1)) ? slash + 1 : -1;
}

export type InlineMark = "**" | "*" | "~~";

// What opens a line and isn't its text: the indent, quote marks, a list or task marker, a
// heading's #s, a callout's hidden head mark. A mark put round them ("**- one**") turned
// the item into a paragraph.
const LINE_LEAD = /^[ \t]*(?:>[ \t]?)*[ \t]*(?:(?:[-*+]|\d+(?:\.\d+)*[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?|#{1,6}[ \t]+|<!-- callout #[0-9a-fA-F]{6} -->[ \t]?)?/;
// Lines a mark can't go on (read past a quote's "> "): a code fence, a table row, a rule, a
// comment line (a callout's foot, a table's options), a heading's "===" / "---" underline —
// wrapped, the heading above it turned to a paragraph.
const MARKLESS_LINE = /^\s*(?:`{3,}(?=[^`]*$)|~~~|\||<!--.*-->\s*$)|^\s{0,3}([-*_])(?:\s*\1){2,}\s*$|^\s{0,3}(?:=+|-+)\s*$/;
// A backtick fence's info string holds no backtick (CommonMark): "```x``` y" is inline code,
// and read as a fence it turned the lines after it, and the next real block, inside out.
const FENCE = /^\s*(`{3,}(?=[^`]*$)|~{3,})/;
// An item's code block opens on the item's own line ("- ```").
const ITEM_MARK = /^[ \t]*(?:[-*+]|\d+(?:\.\d+)*[.)])[ \t]+/;
const QUOTE_MARK = /[ \t]*>[ \t]?/y;

/** A line without its quote marks ("> > "), at most `max` of them, and how many it had. */
function unquote(text: string, max = Infinity): { body: string; depth: number } {
  let at = 0;
  let depth = 0;
  for (; depth < max; depth++) {
    QUOTE_MARK.lastIndex = at;
    if (!QUOTE_MARK.test(text)) break;
    at = QUOTE_MARK.lastIndex;
  }
  return { body: at ? text.slice(at) : text, depth };
}

const flanks = (next: string, prev: string) => !/\s/.test(next) && (!/[\p{P}\p{S}]/u.test(next) || /[\s\p{P}\p{S}]/u.test(prev));

// What holds no marks: a code span (its backticks a run closed only by one as long), an
// escaped punctuation character, a link's target. Their "*" were read as marks, so ⌘B on
// "**Use `**kwargs` here**" took the two in the code instead of the outer pair. A target
// stops at a bracket or parenthesis: running on to the line's end from every "](" of a
// crafted line was quadratic.
const NO_MARKS = /(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)|\\[!-/:-@[-`{-~]|\]\([^()[\]\n]*\)/g;
/** `text` with what holds no marks blanked, at the same length: a code span's and a link
 *  target's insides become "x"s, an escaped character a second "\" (still punctuation for
 *  the neighbours' flanking). */
const maskNoMarks = (text: string) => text.replace(NO_MARKS, (m: string, ticks?: string) =>
  ticks ? ticks + "x".repeat(m.length - 2 * ticks.length) + ticks
  : m[0] === "\\" ? "\\\\"
  : "](" + "x".repeat(m.length - 3) + ")");

/** A pair of marks: [o0, o1) opens it, [c0, c1) closes it. */
interface MarkPair { o0: number; o1: number; c0: number; c1: number }
type MarkChange = { from: number; to: number; insert: string };

/**
 * The pairs of `mark` in `text` (a line's) as the editor's markdown parser pairs them
 * (@lezer/markdown, after CommonMark), so they are what live preview draws bold, italic or
 * struck. A run of "*" or "_" opens or closes by its neighbours — one after a word closes,
 * one before a word only opens, a "_" inside a word does neither ("snake_case") — and a
 * closer takes the nearest opener of its character, the marks between them left as text
 * ("**Name**: x **y**" is two pairs). The pair takes two of each run's characters when both
 * have two, else one: "***x***" is a bold pair inside an italic one. "~~" (the last two of a
 * longer run; a lone "~" is no mark) pairs with "~~". Code, escapes and link targets hold
 * no marks. Not read here, rare round marks: the parser pairs the marks inside "[…]" among
 * themselves, and a "~sub~" or "^sup^" hides the ones in it. Offsets are into `text`, in
 * order of the opening marks.
 */
function markPairs(text: string, mark: InlineMark): MarkPair[] {
  type Delim = { ch: string; from: number; to: number; open: boolean; close: boolean };
  const t = maskNoMarks(text);
  const punct = (c: string) => /[\p{P}\p{S}]/u.test(c);
  const delims: Delim[] = [];
  for (let i = 0, j: number; i < t.length; i = j) {
    const ch = t[i];
    j = i + 1;
    if (ch !== "*" && ch !== "_" && ch !== "~") continue;
    while (t[j] === ch) j++;
    const from = ch === "~" ? j - 2 : i;
    if (from < i) continue;
    const before = t[from - 1] ?? " ";
    const after = t[j] ?? " ";
    const left = flanks(after, before);
    const right = flanks(before, after);
    delims.push({
      ch, from, to: j,
      open: left && (ch !== "_" || !right || punct(before)),
      close: right && (ch !== "_" || !left || punct(after)),
    });
  }
  const len = (d: Delim) => d.to - d.from;
  // The runs still open, by character, in order. Walking back over every mark before a
  // closer, the paired ones too, was quadratic on a long line of them.
  const waiting: Record<string, Delim[]> = { "*": [], _: [], "~": [] };
  const pairs: MarkPair[] = [];
  for (const close of delims) {
    const stack = waiting[close.ch];
    const emphasis = close.ch !== "~";
    while (close.close && len(close)) {
      // CommonMark's rule of three: a run that both opens and closes doesn't pair with one whose
      // length adds up with its own to a multiple of three, unless both lengths are.
      let k = stack.length - 1;
      for (; k >= 0; k--) {
        const d = stack[k];
        if (!(emphasis && (close.open || d.close) && (len(d) + len(close)) % 3 === 0 && (len(d) % 3 || len(close) % 3))) break;
      }
      if (k < 0) break;
      const open = stack[k];
      const size = emphasis ? Math.min(2, len(open), len(close)) : 2;
      if (mark === "~~" ? !emphasis : emphasis && size === mark.length) {
        pairs.push({ o0: open.to - size, o1: open.to, c0: close.from, c1: close.from + size });
      }
      // The marks between the two are text now.
      for (const runs of Object.values(waiting)) while (runs.length && runs[runs.length - 1].from > open.from) runs.pop();
      open.to -= size;
      if (!len(open)) stack.pop();
      close.from += size; // the rest of the run closes another pair, or waits to open one
    }
    if (close.open && len(close)) stack.push(close);
  }
  return pairs.sort((p, q) => p.o0 - q.o0);
}

/**
 * The toggle on [from, to) — from a non-space to a non-space — of one line whose text runs
 * [lead, stop). `carried`: the selected text has the mark already — every letter of it inside
 * a pair, only spaces and marks between the pairs ("**a** **b**" is bold all through), however
 * much of the marks round it is selected too: live preview hides them, so a selection over a
 * bold word takes in both, one, half of one ("*[*word**]") or none, and another mark's
 * ("[***word***]" for bold). `off` takes away the pairs round it, all of each even round a
 * part of its text ("**a [b] c**" → "a b c"), as a caret in a word does; of pairs inside pairs
 * ("**a **b** c**"), those round all of the selected text in them, or it stayed bold. Otherwise
 * `on` gives it the mark: a pair round it, or — where it holds marked text or runs up against
 * a pair — one pair round all of it, the marks inside gone ("[**a** b]" → "**a b**", as
 * Obsidian does; a new pair inside or beside the old one made "****" — "**a****b**" reads as
 * one run with stars in it). `inner`: what the new pair holds, for the selection.
 */
function lineToggle(doc: string, lead: number, stop: number, from: number, to: number, mark: InlineMark):
  { carried: boolean; off: MarkChange[]; on: MarkChange[]; inner: [number, number] } {
  const pairs = markPairs(doc.slice(lead, stop), mark)
    .map((p) => ({ o0: lead + p.o0, o1: lead + p.o1, c0: lead + p.c0, c1: lead + p.c1 }));
  const byPos = (x: MarkChange, y: MarkChange) => x.from - y.from;
  const bare = (x: number, y: number) => /^[\s*_~=]*$/.test(doc.slice(x, y));
  /** [x, y) without the marks and spaces at its ends: the letters that have to be inside. */
  const letters = (x: number, y: number): [number, number] => {
    while (x < y && bare(x, x + 1)) x++;
    while (y > x && bare(y - 1, y)) y--;
    return [x, y];
  };
  const [a, b] = letters(from, to);
  // The pairs over those letters — or round the selection, when it's only marks ("**word[**]").
  // Same-mark pairs nest or keep apart, and come in order: a pair starting past the last
  // outermost one's end is the next outermost.
  const over = pairs.filter((p) => (a < b ? p.o1 < b && a < p.c0 : p.o0 <= from && to <= p.c1));
  const tops: MarkPair[] = [];
  for (const p of over) if (!tops.length || p.o0 >= tops[tops.length - 1].c1) tops.push(p);
  let at = a;
  let carried = tops.length > 0;
  for (const t of tops) {
    if (!bare(at, t.o1)) carried = false;
    at = Math.max(at, t.c0);
  }
  if (!bare(at, b)) carried = false;
  const off: MarkChange[] = [];
  if (carried) {
    // Each outermost pair holds a stretch of the letters; it goes with the pairs inside it
    // round all of that stretch.
    let top = -1;
    let [x, y] = [0, 0];
    for (const p of over) {
      if (p === tops[top + 1]) {
        top++;
        [x, y] = a < b ? letters(Math.max(a, p.o1), Math.min(b, p.c0)) : [p.o1, p.o1];
      }
      if (p.o1 <= x && y <= p.c0) off.push({ from: p.o0, to: p.o1, insert: "" }, { from: p.c0, to: p.c1, insert: "" });
    }
    off.sort(byPos);
  }
  const touched = pairs.filter((p) => p.o0 <= to && from <= p.c1);
  if (!touched.length) {
    return { carried, off, on: [{ from, to: from, insert: mark }, { from: to, to, insert: mark }], inner: [from, to] };
  }
  const u0 = Math.min(from, touched[0].o0);
  const u1 = touched.reduce((end, p) => Math.max(end, p.c1), to);
  const on: MarkChange[] = [];
  const inner: [number, number] = [u0, u1];
  // The marks at the new pair's ends stay where they are (a "__" turns "**", as ⌘B writes it).
  for (const p of touched) {
    if (p.o0 === u0) inner[0] = p.o1;
    if (p.o0 !== u0 || doc.slice(p.o0, p.o1) !== mark) on.push({ from: p.o0, to: p.o1, insert: p.o0 === u0 ? mark : "" });
    if (p.c1 === u1) inner[1] = p.c0;
    if (p.c1 !== u1 || doc.slice(p.c0, p.c1) !== mark) on.push({ from: p.c0, to: p.c1, insert: p.c1 === u1 ? mark : "" });
  }
  if (inner[0] === u0) on.push({ from: u0, to: u0, insert: mark });
  if (inner[1] === u1) on.push({ from: u1, to: u1, insert: mark });
  return { carried, off, on: on.sort(byPos), inner };
}

/**
 * What a bold / italic / strikethrough toggle does to the selection [from, to) of `doc`:
 * the changes and the selection after them. Within a line see `toggleMarkRange`; the
 * selection starts after the line's list, quote or heading marker. Over several lines each
 * line gets its own pair — emphasis can't cross a line break, so one pair round them all
 * ("**one\n- two**") was neither bold and left stray marks — on the text after its marker;
 * blank lines, code, table rows and the like are left alone. They all lose the mark when
 * every one of them carries it, else those without it get it.
 * `blockMarks`: `doc` is a note, whose lines can end in a block's hidden mark " ^id"
 * (blockLinks) — it stays out of the pair, or every link to the block lost it (the mark
 * counts only at the very end of its line). A table cell has none: there it is text.
 */
export function toggleInlineMark(doc: string, from: number, to: number, mark: InlineMark, blockMarks = false):
  { changes: { from: number; to: number; insert: string }[]; anchor: number; head: number } {
  const lineStart = (pos: number) => doc.lastIndexOf("\n", pos - 1) + 1;
  const lineEnd = (start: number) => { const nl = doc.indexOf("\n", start); return nl < 0 ? doc.length : nl; };
  const leadEnd = (start: number) => start + LINE_LEAD.exec(doc.slice(start, lineEnd(start)))![0].length;
  // Where a line's text ends: before its block mark, if it has one.
  const textEnd = (start: number, end: number) => {
    const a = blockMarks ? anchorInLine(doc.slice(start, end)) : null;
    return a ? start + a.from : end;
  };
  if (from === to || !doc.slice(from, to).includes("\n")) {
    const start = lineStart(from);
    const lead = leadEnd(start);
    const stop = textEnd(start, lineEnd(start));
    // Nothing goes into or behind the (hidden) mark: a selection running on over it stops
    // before it, and so does a caret past it — one the app put there (a note opened at that
    // spot, an undo; caretBeforeMark moves only the user's) had "****" land behind the mark.
    const begin = Math.min(from, stop);
    const end = Math.min(to, stop);
    const r = toggleMarkRange(doc, begin < lead && end > lead ? lead : begin, end, mark, lead, stop);
    return { changes: [{ from: r.from, to: r.to, insert: r.insert }], anchor: r.anchor, head: r.head };
  }
  const fmEnd = getFmEnd(doc);
  const lines: { off: MarkChange[]; on: MarkChange[]; carried: boolean }[] = [];
  // The open code fence, and in how many quotes it sits: "> ```" fences too, and a quote
  // that ends ends its code with it.
  let fence: { mark: string; depth: number } | null = null;
  for (let start = 0; start <= to;) {
    const nl = doc.indexOf("\n", start);
    const end = nl < 0 ? doc.length : nl;
    const text = doc.slice(start, end);
    let inCode = false;
    if (fence) {
      const q = unquote(text, fence.depth);
      if (q.depth < fence.depth) fence = null;
      else {
        inCode = true;
        const f = FENCE.exec(q.body)?.[1];
        if (f && f[0] === fence.mark[0] && f.length >= fence.mark.length && !q.body.trim().slice(f.length).trim()) fence = null;
      }
    }
    const { body, depth } = unquote(text);
    if (!inCode) {
      const f = FENCE.exec(body.replace(ITEM_MARK, ""))?.[1];
      if (f) { fence = { mark: f, depth }; inCode = true; }
    }
    if (end >= from && start >= fmEnd && !inCode && !MARKLESS_LINE.test(body)) {
      const lead = leadEnd(start);
      const stop = textEnd(start, end);
      let a = Math.max(from, lead);
      let b = Math.min(to, stop);
      while (a < b && /\s/.test(doc[a])) a++;
      while (b > a && /\s/.test(doc[b - 1])) b--;
      // A selection that stops by the marks round a line's text (hidden while the caret is
      // elsewhere) takes them in: half a pair left inside the new one broke both.
      const tail = doc.slice(b, stop).trimEnd();
      if (a < b && /^[*_~=`]+$/.test(doc.slice(lead, a))) a = lead;
      if (a < b && /^[*_~=`]+$/.test(tail)) b += tail.length;
      if (a < b) {
        // Whether the line's selected text has the mark, wherever the selection starts and ends
        // among the hidden marks ("**on[e**\n**tw]o**"): see lineToggle.
        const { carried, off, on } = lineToggle(doc, lead, stop, a, b, mark);
        lines.push({ carried, off, on });
      }
    }
    if (nl < 0) break;
    start = nl + 1;
  }
  const off = lines.every((l) => l.carried);
  const changes = lines.filter((l) => l.carried === off).flatMap((l) => (off ? l.off : l.on));
  const set = ChangeSet.of(changes, doc.length);
  return { changes, anchor: set.mapPos(from, -1), head: set.mapPos(to, 1) };
}

/**
 * The toggle on [from, to) within one line, whose text runs [lead, stop): one change and the
 * selection after it. The mark comes off text that has it, however much of the hidden marks
 * the selection holds, and goes on otherwise — around the text without its edge spaces, since
 * `**word **` would not close (see lineToggle). The selection stays on the same text, the
 * marks at its ends left out. An empty selection inside a word takes the word; between an
 * empty pair it removes the pair; anywhere else it leaves an empty pair with the caret inside,
 * ready for typing (the "/" menu always lands here). `*` and `**` share a character, so a run
 * of asterisks round the caret is counted: an odd run carries italic (`*`, `***`), a run of two
 * or more carries bold.
 */
function toggleMarkRange(doc: string, from: number, to: number, mark: InlineMark, lead: number, stop: number):
  { from: number; to: number; insert: string; anchor: number; head: number } {
  const n = mark.length;
  const ch = mark[0];
  const carries = (run: number) => (mark === "*" ? run % 2 === 1 : run >= n);
  const runBefore = (pos: number) => { let k = 0; while (pos - k > 0 && doc[pos - k - 1] === ch) k++; return k; };
  const runAfter = (pos: number) => { let k = 0; while (pos + k < doc.length && doc[pos + k] === ch) k++; return k; };
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}_]/u.test(c);

  if (from === to) {
    if (carries(Math.min(runBefore(from), runAfter(from)))) {
      return { from: from - n, to: to + n, insert: "", anchor: from - n, head: from - n };
    }
    // At the end of marked words, right before the pair's closing mark (⌘B, the words
    // typed, ⌘B): the caret steps out past the mark, as in Obsidian. A second, empty pair
    // went in there ("**bold****|**").
    const ends = markPairs(doc.slice(lead, stop), mark).find((p) => lead + p.c0 === from && lead + p.o1 < from);
    if (ends) return { from, to, insert: "", anchor: lead + ends.c1, head: lead + ends.c1 };
    if (isWord(doc[from - 1]) && isWord(doc[from])) {
      while (isWord(doc[from - 1])) from--;
      while (isWord(doc[to])) to++;
    } else {
      return { from, to, insert: mark + mark, anchor: from + n, head: from + n };
    }
  }

  const text = doc.slice(from, to);
  const start = from + (text.length - text.trimStart().length);
  const end = to - (text.length - text.trimEnd().length);
  if (start >= end) return { from, to, insert: mark + text + mark, anchor: from + n, head: from + n + text.length };
  const r = lineToggle(doc, lead, stop, start, end, mark);
  const changes = r.carried ? r.off : r.on;
  const set = ChangeSet.of(changes, doc.length);
  let anchor = set.mapPos(start, 1);
  let head = set.mapPos(end, -1);
  if (!r.carried) {
    anchor = Math.max(anchor, set.mapPos(r.inner[0], 1));
    head = Math.min(head, set.mapPos(r.inner[1], -1));
  }
  // As one change: a table cell types it in, so that its own ⌘Z takes it back (livePreview).
  const lo = changes[0].from;
  const hi = changes[changes.length - 1].to;
  let insert = "";
  let at = lo;
  for (const c of changes) {
    insert += doc.slice(at, c.from) + c.insert;
    at = c.to;
  }
  return { from: lo, to: hi, insert, anchor, head: Math.max(anchor, head) };
}

// A typed note name may contain dots that are part of the name ("Тех.Долг"), not an
// extension. The editor only lists .md/.base files, so anything else would be created
// on disk yet stay invisible. Force .md unless the name already ends with .md.
export function ensureNoteExtension(name: string): string {
  return name.endsWith(".md") ? name : `${name}.md`;
}

/** The note a template's `_fileName` names, relative to the folder the note is made in:
 *  each part a file name as a typed one is (":" from a {{time}} — not a name character on
 *  Windows — and leading dots out; "/" between parts makes folders), and ".md" added even
 *  to a name with a dot of its own ("Ch. 1 draft"), which was taken for an extension: the
 *  file was made, but the tree, ⌘O and links didn't see it. null — nothing left. Pure. */
export function templateNotePath(fileName: string): string | null {
  const parts = fileName.split(/[\\/]/).map(sanitizeFileName).filter(Boolean);
  return parts.length ? ensureNoteExtension(parts.join("/")) : null;
}

/** A vault-relative note path ("/" between parts) with its folder parts spelled as the
 *  tree spells them, where such a folder is there. The disks of macOS and Windows ignore
 *  case (and macOS the Unicode form), so "projects/Idea" typed lands in Projects — but
 *  the tab, the tree, retargetTab and the vault map compare paths exactly: the note was
 *  open as a second, unsynced copy of the tree's one, its tab missed a rename, and the
 *  folder's fields weren't applied. A folder spelled exactly wins over one matching only
 *  folded; from the first part that isn't there on, as typed. Pure — see tests. */
export function folderSpelledAsTree(rel: string, tree: readonly TreeFolder[]): string {
  const parts = rel.split("/");
  let level: readonly TreeFolder[] = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    const dirs = level.filter((e) => e.isDirectory);
    const hit = dirs.find((e) => e.name === parts[i]) ?? dirs.find((e) => foldPath(e.name) === foldPath(parts[i]));
    if (!hit) break;
    parts[i] = hit.name;
    level = hit.children ?? [];
  }
  return parts.join("/");
}
type TreeFolder = { name: string; isDirectory: boolean; children?: readonly TreeFolder[] };

// Collision-free path (Finder-style): returns `full` if it doesn't exist, else
// "<base> 1.<ext>", "<base> 2.<ext>", … The existence check is injected so this stays
// pure and unit-testable; callers pass an fs-backed predicate. Never overwrites.
// A folder has no extension: a second "2026.11" is "2026.11 1", as Finder and Explorer
// name it, not "2026 1.11".
export async function uniquePath(
  full: string,
  exists: (p: string) => Promise<boolean>,
  folder = false,
): Promise<string> {
  if (!(await exists(full))) return full;
  const slash = full.lastIndexOf("/");
  const dir = full.slice(0, slash);
  const fname = full.slice(slash + 1);
  const dot = folder ? -1 : fname.lastIndexOf(".");
  const base = dot > 0 ? fname.slice(0, dot) : fname;
  const ext = dot > 0 ? fname.slice(dot) : "";
  let n = 1;
  let candidate: string;
  do { candidate = `${dir}/${base} ${n}${ext}`; n++; } while (await exists(candidate));
  return candidate;
}

/** "<dir>/<stem>.conflict<ext>" for a path — the conflict-copy name the merge UI recognizes.
 *  From the second copy on the number is part of that name ("<stem>.conflict 2<ext>"), which
 *  the merge UI still pairs back to the original. */
export function conflictPathFor(path: string, n = 1): string {
  const slash = path.lastIndexOf("/");
  const dot = path.lastIndexOf(".");
  // dot must be PAST the first char of the basename — a leading dot is a dotfile, not an ext.
  const hasExt = dot > slash + 1;
  const stem = hasExt ? path.slice(0, dot) : path;
  const ext = hasExt ? path.slice(dot) : "";
  return `${stem}.conflict${n > 1 ? ` ${n}` : ""}${ext}`;
}

/**
 * The first conflict-copy path that is still free. A conflict copy is the only record of
 * what the other side wrote, so it must never land on top of an earlier one the user has
 * not merged yet — nor on a note they happen to have named that way. Existence is injected
 * like uniquePath's, so this stays testable.
 */
export async function freeConflictPath(
  path: string,
  exists: (p: string) => Promise<boolean>,
): Promise<string> {
  for (let n = 1; n < 100; n++) {
    const candidate = conflictPathFor(path, n);
    if (!(await exists(candidate))) return candidate;
  }
  // 99 unmerged conflicts on one note is not a situation to keep counting through — and a
  // failing `exists` must not spin here forever.
  return conflictPathFor(path, Date.now());
}

// Guard against silently clobbering a concurrent external edit (C5): before overwriting
// `path` with our `ourContent`, check what's actually on disk. If it diverged from both
// what we last knew (`lastKnown`) AND from what we're about to write, the file was changed
// underneath us (another pane, Obsidian on a shared vault, a sync download) — preserve that
// version as a `.conflict` copy first. Returns true iff a conflict copy was written (so the
// caller can notify). fs is injected to keep this unit-testable.
export async function preserveConflictIfDiverged(
  path: string,
  ourContent: string,
  lastKnown: string | undefined,
  fs: {
    readTextFile: (p: string) => Promise<string>;
    writeTextFile: (p: string, c: string) => Promise<void>;
    exists: (p: string) => Promise<boolean>;
  },
): Promise<boolean> {
  return (await keepConflictCopy(path, ourContent, lastKnown, fs)) !== null;
}

/** preserveConflictIfDiverged, saying what it kept: the disk text found instead of
 *  `lastKnown`, now in the .conflict copy — or null when nothing was copied. A save written
 *  again later compares with that text: compared with the old one, every retry of a write
 *  that kept failing made one more copy (and said so). */
export async function keepConflictCopy(
  path: string,
  ourContent: string,
  lastKnown: string | undefined,
  fs: Parameters<typeof preserveConflictIfDiverged>[3],
): Promise<string | null> {
  if (lastKnown === undefined) return null; // never loaded/saved → nothing to compare against
  let onDisk: string | null;
  try { onDisk = await fs.readTextFile(path); } catch { return null; }
  if (onDisk === lastKnown || onDisk === ourContent) return null; // no external divergence
  await fs.writeTextFile(await freeConflictPath(path, fs.exists), onDisk);
  return onDisk;
}

export function getFmEnd(content: string): number {
  const match = content.match(/^(\uFEFF)?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n)?/);
  return match ? match[0].length : 0;
}

/** How many lines the YAML block takes, both "---" lines counted; 0 without one. */
export function yamlLineCount(content: string): number {
  const end = getFmEnd(content);
  if (!end) return 0;
  const block = content.slice(0, end);
  return block.split("\n").length - (block.endsWith("\n") ? 1 : 0);
}

/**
 * What to append so a note keeps a body line under its frontmatter — "" when it has
 * one (or no frontmatter). The editor hides the YAML block only while there's a line
 * below it for the caret; an edit that deletes the last body line would otherwise
 * leave the YAML shown raw.
 */
export function emptyBodyPad(content: string): string {
  const end = getFmEnd(content);
  if (!end || end < content.length) return "";
  return content.endsWith("\n") ? "\n" : "\n\n";
}

/**
 * Where an F1 template goes into `doc`, replacing `from`–`to`. Its YAML goes to the top
 * of a note that has none — below the first line YAML is plain text; into a note with
 * its own, only the keys it lacks go, at the end of it (the note's values stay — all the
 * template's fields used to be dropped). A body of several lines, or one that opens a
 * heading, list, quote, table or code block, gets lines of its own: dropped mid-sentence,
 * "# Meeting" was no heading. A one-line snippet still goes in where the caret is.
 * `cursor` is where the caret ends: after the template. `intoYaml`: a change is inside the
 * note's YAML, which the editor's YAML guard drops unless the dispatch says skipFmGuard.
 */
export function planTemplateInsert(doc: string, from: number, to: number, template: string): {
  changes: { from: number; to: number; insert: string }[];
  cursor: number;
  intoYaml?: true;
} {
  const tplFmEnd = getFmEnd(template);
  const docFmEnd = getFmEnd(doc);
  const yaml = tplFmEnd > 0 && docFmEnd === 0
    ? template.slice(0, tplFmEnd) + (/\n$/.test(template.slice(0, tplFmEnd)) ? "" : "\n")
    : "";
  // At the very top the template goes in whole, the blank line under its YAML kept.
  const whole = yaml !== "" && from === 0;
  let body = tplFmEnd > 0 ? template.slice(tplFmEnd) : template;
  if (tplFmEnd > 0 && !whole) body = body.replace(/^\r?\n/, "");
  const isBlock = /\n\s*\S/.test(body.trim()) || /^\s*(#{1,6}\s|[-*+]\s|\d+\.\s|>|\||```|~~~)/.test(body);
  let lead = "";
  let tail = "";
  if (isBlock && body.trim()) {
    const lineStart = doc.lastIndexOf("\n", from - 1) + 1;
    const nl = doc.indexOf("\n", to);
    if (doc.slice(lineStart, from).trim()) lead = "\n";
    if (doc.slice(to, nl < 0 ? doc.length : nl).trim() && !/\n$/.test(body)) tail = "\n";
  }
  const text = lead + body + tail;
  const caret = lead.length + body.length;
  // Below the note's YAML only: a caret inside it gets the body alone, as before.
  const extra = tplFmEnd > 0 && docFmEnd > 0 && from >= docFmEnd ? missingFmKeys(doc, template) : null;
  if (extra) {
    return {
      changes: [{ from: extra.at, to: extra.at, insert: extra.text }, { from, to, insert: text }],
      cursor: extra.text.length + from + caret,
      intoYaml: true,
    };
  }
  if (!yaml) return { changes: [{ from, to, insert: text }], cursor: from + caret };
  if (whole) return { changes: [{ from: 0, to, insert: yaml + text }], cursor: yaml.length + caret };
  return {
    changes: [{ from: 0, to: 0, insert: yaml }, { from, to, insert: text }],
    cursor: yaml.length + from + caret,
  };
}

/** The top-level keys of `template`'s YAML that `doc`'s YAML lacks, each with the lines
 *  under it (a list stays a list), as the text that goes in just above the closing "---"
 *  of `doc`'s YAML (`at`), in its line breaks. null — none, or one of them has no YAML. */
function missingFmKeys(doc: string, template: string): { at: number; text: string } | null {
  const own = splitFm(doc), tpl = splitFm(template);
  if (!own.hasFm || !tpl.hasFm) return null;
  const lines: string[] = [];
  for (let i = 0; i < tpl.inner.length; i++) {
    const key = topKey(tpl.inner[i]);
    if (key === null) continue;
    const end = keyBlockEnd(tpl.inner, i);
    if (!keyBlock(own.inner, key)) lines.push(...tpl.inner.slice(i, end));
    i = end - 1;
  }
  if (!lines.length) return null;
  const block = doc.match(FM_BLOCK_RE)![0];
  let at = block.lastIndexOf("---") - 1;
  const nl = doc[at - 1] === "\r" ? "\r\n" : "\n";
  if (nl === "\r\n") at--;
  return { at, text: nl + lines.join(nl) };
}

export function parseFmFields(content: string): { fields: FmField[]; body: string } {
  const match = content.match(/^(\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n)?/);
  if (!match) return { fields: [], body: content };
  const yaml = match[2].trim();
  const body = content.slice(match[0].length);
  const fields: FmField[] = [];
  for (const line of yaml.split("\n")) {
    if (/^\s*#/.test(line)) continue; // a comment ("# status: a | b" too)
    // "  - a" (or "- a" at column 0) under a key with no value of its own (or a comment):
    // an item of its list, a ":" in it or not ("- https://x.com"). Never a key.
    if (/^\s*-(\s|$)/.test(line)) {
      const item = line.replace(/^\s*-/, "").trim();
      const last = fields[fields.length - 1];
      if (item && last && (!last.value || last.value.startsWith("#"))) {
        last.value = "";
        (last.list ??= []).push(item);
      }
      continue;
    }
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const value = line.slice(colon + 1).trim();
    // "[a, b]" as the file has it: the panel's choices while the value is still it.
    fields.push({ key: line.slice(0, colon).trim(), value, ...(/^\[.+\]$/.test(value) ? { choices: value } : {}) });
  }
  return { fields, body };
}

// ── Non-destructive frontmatter field editing ────────────────────────────────
// parseFmFields flattens YAML: list values (`tags:\n  - a`), multiline values and
// comments are lost. Fine for reading; a file rewritten from it was silently
// corrupted, many at once (bulk fill, template sync).
// These helpers edit only the targeted top-level scalar key — line by line —
// leaving every other line (including list/multiline values of OTHER keys) intact.

const FM_BLOCK_RE = /^(\uFEFF)?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n)?/;

interface FmSplit { bom: string; inner: string[]; body: string; hasFm: boolean; }

function splitFm(content: string): FmSplit {
  const m = content.match(FM_BLOCK_RE);
  if (!m) {
    const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
    return { bom, inner: [], body: bom ? content.slice(1) : content, hasFm: false };
  }
  return { bom: m[1] ?? "", inner: m[2].split(/\r?\n/), body: content.slice(m[0].length), hasFm: true };
}

function joinFm(s: FmSplit): string {
  return `${s.bom}---\n${s.inner.join("\n")}\n---\n${s.body}`;
}

// Top-level key of a frontmatter line, or null for indented children / blanks / comments /
// list items ("- https://x.com" is an item, not a key "- https").
function topKey(line: string): string | null {
  if (line === "" || /^(\s|#|-(\s|$))/.test(line)) return null;
  const i = line.indexOf(":");
  if (i <= 0) return null;
  return line.slice(0, i).trim();
}

// [start, end) of a key's block: the key line + its child lines, read as parseFrontmatter
// reads them (keyBlockEnd: a column-0 list only under a key without a value, blank and
// comment lines only between children).
function keyBlock(inner: string[], key: string): [number, number] | null {
  const start = inner.findIndex((l) => topKey(l) === key);
  return start === -1 ? null : [start, keyBlockEnd(inner, start)];
}

/** Whether a top-level key's value is on lines under it — a list ("tags:\n- a"), a "|"
 *  text, a map — where getFmFieldRaw reads only its key line ("" or "|"). */
export function fmFieldHasLines(content: string, rawKey: string): boolean {
  const range = keyBlock(splitFm(content).inner, rawKey.trim());
  return !!range && range[1] - range[0] > 1;
}

const bodyAfterStrip = (s: FmSplit): string =>
  s.bom + (s.body.startsWith("\n") ? s.body.slice(1) : s.body || "\n");

/** Set (or insert) a top-level scalar key, preserving all other frontmatter lines. */
export function setFmField(content: string, rawKey: string, value: string): string {
  const key = rawKey.trim(); // topKey() trims, so an untrimmed key would never match
  const s = splitFm(content);
  const line = `${key}: ${value}`;
  if (!s.hasFm) return `${s.bom}---\n${line}\n---\n${s.body || "\n"}`;
  const range = keyBlock(s.inner, key);
  if (range) s.inner.splice(range[0], range[1] - range[0], line);
  else s.inner.push(line);
  return joinFm(s);
}

/** Remove a top-level key (and its child lines); strips the whole block if it empties. */
export function removeFmField(content: string, rawKey: string): string {
  const key = rawKey.trim();
  const s = splitFm(content);
  if (!s.hasFm) return content;
  const range = keyBlock(s.inner, key);
  if (!range) return content;
  const [start, end] = range;
  s.inner.splice(start, end - start);
  // Column-0 "- …" lines under it weren't its own (it had a value), but with it gone a
  // list key above would take them ("tags:\n  - a" + "- bought milk" read [a, bought
  // milk]): then they go with it. Under a key with a value, or none, they stay.
  let above = start - 1;
  while (above >= 0 && topKey(s.inner[above]) === null) above--;
  const taken = above >= 0 ? keyBlockEnd(s.inner, above) : start;
  if (taken > start) s.inner.splice(start, taken - start);
  if (s.inner.every((l) => l.trim() === "")) return bodyAfterStrip(s);
  return joinFm(s);
}

/** A new note's text with the folder's YAML fields it doesn't have yet added at their
 *  defaults — a note template (F1) mapped to the folder keeps its own values and body. */
export function addMissingFields(content: string, fields: TemplateField[]): string {
  let out = content;
  for (const f of fields) {
    if (f.key.trim() && getFmFieldRaw(out, f.key) === undefined) out = setFmField(out, f.key, templateDefaultValue(f.value));
  }
  return out;
}

/** The inline scalar value of a top-level key, or undefined if the key is absent. */
export function getFmFieldRaw(content: string, rawKey: string): string | undefined {
  const key = rawKey.trim();
  const s = splitFm(content);
  if (!s.hasFm) return undefined;
  const line = s.inner.find((l) => topKey(l) === key);
  return line === undefined ? undefined : line.slice(line.indexOf(":") + 1).trim();
}

/**
 * The one slice where `next` differs from `prev`, common prefix and suffix trimmed.
 * Dispatched as the edit, it leaves everything around it alone — collapsed sections,
 * the caret, the scroll — where a whole-document replace drops every fold.
 */
export function changedSlice(prev: string, next: string): { from: number; to: number; insert: string } {
  let from = 0;
  const minLen = Math.min(prev.length, next.length);
  while (from < minLen && prev[from] === next[from]) from++;
  let prevEnd = prev.length, nextEnd = next.length;
  while (prevEnd > from && nextEnd > from && prev[prevEnd - 1] === next[nextEnd - 1]) { prevEnd--; nextEnd--; }
  return { from, to: prevEnd, insert: next.slice(from, nextEnd) };
}

/** A file's text with the line breaks CodeMirror gives its doc — "\n" for "\r\n" and a
 *  lone "\r" alike — so it can be compared with the doc and diffed against it: a CRLF
 *  note (Notepad, git's autocrlf on Windows) diffed raw differed from its first line
 *  break on. Pure — see tests. */
export function asEditorText(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

/** A read failed because the file isn't there (moved, renamed, deleted): "No such file
 *  or directory (os error 2)" on macOS, "cannot find the file/path specified (os error
 *  2/3)" on Windows — not a lock or a missing permission. Pure — see tests. */
export function isNotFoundError(e: unknown): boolean {
  return /os error [23]\b|no such file|cannot find the (?:file|path)|not found/i.test(e instanceof Error ? e.message : String(e));
}

/**
 * A YAML-panel edit of one key as a transaction, null when the text stays the same.
 * Only the changed slice is written: replacing the whole document unfolded every
 * collapsed section and threw the caret up to the top. The selection is left out
 * unless the caret would land inside the YAML — a selection in the transaction
 * springs open the fold the caret sits in.
 */
export function fmFieldEdit(state: EditorState, key: string, value: string): TransactionSpec | null {
  const doc = state.doc.toString();
  const next = setFmField(doc, key, value);
  if (next === doc) return null;
  const changes = state.changes(changedSlice(doc, next));
  const fmEnd = getFmEnd(next);
  const { anchor, head } = state.selection.main;
  const inYaml = Math.min(changes.mapPos(anchor), changes.mapPos(head)) < fmEnd;
  return {
    changes,
    ...(inYaml ? { selection: { anchor: fmEnd } } : {}),
    annotations: [skipFmGuard.of(true), fmPanelEdit.of(true)],
  };
}

/** The YAML block at the top of a note, both "---" lines included; "" without one. */
export function yamlBlock(content: string): string {
  return content.slice(0, getFmEnd(content));
}

// Resolve a [[wiki link]] to an actual vault path. Beats the old "first basename match"
// (which opened a random file when two notes share a name) by: (1) honouring a path in
// the link, (2) on a bare-name collision, preferring the note in the SAME folder as the
// file the link is in, then falling back to a deterministic first match.
// Return the trimmed name of the [[wiki-link]] whose span (including the closing
// "]]") contains `relPos`, or null. Scanning whole spans — instead of
// lastIndexOf("[[")/indexOf("]]") around the click — makes the boundary robust:
// a click that lands right on/after the trailing "]]" of the last link on a line
// still resolves, rather than missing the closer and opening nothing.
// The spans are what /\[\[(.*?)\]\]/g found — `.` stops at a line break, and a line here
// can hold U+2028 — walked by index: the regex read from every "[" of a long run to the
// line's end, quadratic in its length.
export function wikiNameAt(text: string, relPos: number): string | null {
  let close = -1;
  for (let start = text.indexOf("[["); start >= 0; ) {
    if (close < start + 2) close = text.indexOf("]]", start + 2); // still the first one after this start otherwise
    if (close < 0) return null;
    let lineBreak = start + 2;
    while (lineBreak < close && !/[\n\r\u2028\u2029]/.test(text[lineBreak])) lineBreak++;
    if (lineBreak < close) { start = text.indexOf("[[", lineBreak + 1); continue; }
    const end = close + 2;
    if (relPos >= start && relPos <= end) {
      const name = text.slice(start + 2, close).trim();
      return name || null;
    }
    start = text.indexOf("[[", end);
  }
  return null;
}

/** The file a `[[link]]` names. Spelled exactly as the file first; failing that, as the
 *  Mac's disk compares names (foldPath): `[[ideas]]` is `Ideas.md`, as in Obsidian, and a
 *  typed `[[Чай]]` is the note Finder named, its "й" in two characters. */
export function resolveWikiLink(paths: string[], link: string, fromPath: string | null): string | undefined {
  const index = wikiIndexFor(paths);
  return resolveWikiLinkBy(index, index.exact, link, fromPath, (p) => p) ?? resolveWikiLinkBy(index, index.folded, link, fromPath, foldPath);
}

/** The paths by file name — exactly as written and folded (foldPath) — each to its positions in
 *  `paths`, in order. Every link drawn asks resolveWikiLink on every keystroke, and each ask
 *  went over every path of the vault twice (4,000 notes and 30 links: 100 ms a key). */
interface WikiIndex { paths: string[]; norm: string[]; exact: Map<string, number[]>; folded: Map<string, number[]> }
const wikiIndexes: WikiIndex[] = [];

/** The index of `paths`, built once per list: callers pass a fresh copy of the same keys
 *  each time, so a list is matched by its contents — a pass of compares, not of string work.
 *  A few are kept: a rename asks of the paths before and after it in turn. */
function wikiIndexFor(paths: string[]): WikiIndex {
  const same = (a: string[]) => a.length === paths.length && a.every((p, i) => p === paths[i]);
  const hit = wikiIndexes.findIndex((x) => same(x.paths));
  if (hit >= 0) {
    const [found] = wikiIndexes.splice(hit, 1);
    wikiIndexes.unshift(found);
    return found;
  }
  const index: WikiIndex = { paths: paths.slice(), norm: [], exact: new Map(), folded: new Map() };
  const add = (map: Map<string, number[]>, key: string, i: number) => {
    const at = map.get(key);
    if (at) at.push(i);
    else map.set(key, [i]);
  };
  paths.forEach((p, i) => {
    const n = p.replace(/\\/g, "/");
    index.norm.push(n);
    const base = n.slice(n.lastIndexOf("/") + 1);
    add(index.exact, base, i);
    add(index.folded, foldPath(base), i);
  });
  wikiIndexes.unshift(index);
  wikiIndexes.length = Math.min(wikiIndexes.length, 4);
  return index;
}

/** "." and ".." taken out of a path ("/v/Other/../Work/Note" → "/v/Work/Note"). */
function collapseDots(p: string): string {
  const out: string[] = [];
  for (const seg of p.split("/")) {
    if (seg === ".") continue;
    if (seg === ".." && out.length > 1) out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

function resolveWikiLinkBy(index: WikiIndex, byName: Map<string, number[]>, link: string, fromPath: string | null, fold: (p: string) => string): string | undefined {
  const norm = (p: string) => fold(p.replace(/\\/g, "/"));
  const wanted = norm(link);
  const wantedMd = wanted.endsWith(".md") ? wanted : `${wanted}.md`;
  const baseOf = (s: string) => s.slice(s.lastIndexOf("/") + 1);
  /** Positions of the paths named `a` or `b` (file names), in order. */
  const named = (a: string, b: string): number[] => {
    const x = byName.get(a) ?? [];
    if (a === b) return x;
    return [...x, ...(byName.get(b) ?? [])].sort((i, j) => i - j);
  };
  const fromDir = fromPath ? norm(fromPath).slice(0, norm(fromPath).lastIndexOf("/")) : null;

  // [[../Work/Note]], [[./Note]]: from the folder of the note the link is in — the way
  // Obsidian writes links with "Relative path to file" on.
  if (fromDir !== null && /^\.\.?\//.test(wanted)) {
    const abs = collapseDots(`${fromDir}/${wanted}`);
    const absMd = abs.endsWith(".md") ? abs : `${abs}.md`;
    const hit = named(baseOf(abs), baseOf(absMd)).find((i) => { const n = fold(index.norm[i]); return n === abs || n === absMd; });
    if (hit !== undefined) return index.paths[hit];
  }

  // A path that ends with what the link spells has the link's file name.
  if (wanted.includes("/")) {
    const bySuffix = named(baseOf(wanted), baseOf(wantedMd)).find((i) => {
      const n = fold(index.norm[i]);
      return n === wanted || n === wantedMd || n.endsWith(`/${wanted}`) || n.endsWith(`/${wantedMd}`);
    });
    if (bySuffix !== undefined) return index.paths[bySuffix];
  }

  // A file name never holds "/": a link with one matches no name here, as before.
  const matches = named(wanted, wantedMd);
  if (matches.length <= 1) return matches.length ? index.paths[matches[0]] : undefined;

  if (fromDir !== null) {
    const sameDir = matches.find((i) => { const n = fold(index.norm[i]); return n.slice(0, n.lastIndexOf("/")) === fromDir; });
    if (sameDir !== undefined) return index.paths[sameDir];
  }
  return index.paths[matches[0]];
}

// ── What an AI edit works on when nothing is selected ──
// Typing "/" is how the menu is opened, and typing over a selection destroys it —
// so an AI action reached through "/" would never see selected text. It works off
// the caret instead, at whichever of the two scales the caret points at:
//
//   in the text  → the block around it, the run of consecutive non-empty lines.
//                  Rules and headings end a block rather than belong to one, so
//                  "fix this list" doesn't also rewrite the heading above it. A
//                  caret on a blank line takes the block that ends just above —
//                  "/" on a fresh line under a list is still about that list.
//   on a heading → everything under it, down to the next heading of the same or a
//                  higher level. That is the answer to "my text is several
//                  paragraphs": point at the heading instead of a paragraph.
//
// Anything else — a stretch that is neither — is what selecting is for; a
// selection is used as it is and never comes here. Null when there is no text.
const isBlankLine = (s: string) => s.trim() === "";
const headingLevel = (s: string) => /^(#{1,6})\s/.exec(s)?.[1].length ?? 0;
const isBlockBoundary = (s: string) => headingLevel(s) > 0 || /^(-{3,}|\*{3,}|_{3,})\s*$/.test(s);

export function editBlockAt(doc: string, pos: number): { from: number; to: number } | null {
  const lines = doc.split("\n");
  const starts: number[] = [];
  for (let i = 0, at = 0; i < lines.length; i++) {
    starts[i] = at;
    at += lines[i].length + 1;
  }
  const caret = Math.max(0, Math.min(pos, doc.length));
  let idx = 0;
  for (let i = 0; i < lines.length; i++) if (starts[i] <= caret) idx = i;

  while (idx >= 0 && isBlankLine(lines[idx])) idx--;
  if (idx < 0) return null;
  const lineRange = (first: number, last: number) => ({ from: starts[first], to: starts[last] + lines[last].length });

  const level = headingLevel(lines[idx]);
  if (level > 0) {
    let end = idx;
    for (let i = idx + 1; i < lines.length; i++) {
      const next = headingLevel(lines[i]);
      if (next > 0 && next <= level) break; // a deeper heading is part of this section
      end = i;
    }
    while (end > idx && isBlankLine(lines[end])) end--; // don't hand over trailing blanks
    return lineRange(idx, end);
  }
  if (isBlockBoundary(lines[idx])) return lineRange(idx, idx); // a rule: nothing to gather

  let first = idx;
  let last = idx;
  while (first > 0 && !isBlankLine(lines[first - 1]) && !isBlockBoundary(lines[first - 1])) first--;
  while (last + 1 < lines.length && !isBlankLine(lines[last + 1]) && !isBlockBoundary(lines[last + 1])) last++;
  return lineRange(first, last);
}
