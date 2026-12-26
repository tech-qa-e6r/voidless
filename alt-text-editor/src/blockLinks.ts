// ── Links to a spot inside a note: a block, a heading, or a phrase in a block ──
// Obsidian's format, so files stay portable:
//   [[Note#^id|label]]   a block (paragraph, list item, heading line…) marked " ^id" at its end
//   [[#^id|label]]       the same, in the note the link is in
//   [[Note#Heading]]     a heading, by its text — no mark needed
// A phrase rides along as an Obsidian comment glued to the link, [[Note#^id|label]]%%phrase%%:
// Obsidian hides it and still jumps to the block; here only that phrase lights up, and
// when it has since been rewritten the whole block does. People never type any of this —
// links come from "Link to block" and "Copy link to this block".
// Pure text in, positions out — see autotests/unit/blockLinks.test.ts.

import { findDescartes } from "./descartes";

export interface LinkTarget { note: string; block?: string; heading?: string }

/** "Note#^id" / "#^id" / "Note#Heading" / "Note" → its parts. */
export function splitLinkTarget(target: string): LinkTarget {
  const i = target.indexOf("#");
  if (i < 0) return { note: target.trim() };
  const note = target.slice(0, i).trim();
  const sub = target.slice(i + 1).trim();
  if (sub.startsWith("^")) return { note, block: sub.slice(1) };
  return { note, heading: sub };
}

/** A block's mark at the end of its last line: " ^id". */
const ANCHOR_RE = /[ \t]\^([A-Za-z0-9-]+)[ \t]*$/;

/** Where the " ^id" mark sits in a line, or null. Offsets are within the line. */
export function anchorInLine(text: string): { from: number; to: number; id: string } | null {
  const m = ANCHOR_RE.exec(text);
  return m ? { from: m.index, to: text.length, id: m[1] } : null;
}

interface Line { text: string; from: number; to: number }

function linesOf(doc: string): Line[] {
  const out: Line[] = [];
  let at = 0;
  // A file read from disk on Windows can keep "\r\n": the "\r" stays out of the text.
  for (const raw of doc.split("\n")) {
    const text = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    out.push({ text, from: at, to: at + text.length });
    at += raw.length + 1;
  }
  return out;
}

/** Lines that hold no linkable text: frontmatter, fenced code, and a Descartes square's —
 *  its window writes them anew, and a mark put on one broke it (on its foot line the whole
 *  square turned to raw text; on an answer, its rating was read as text). So nothing in a
 *  square is listed, found at the caret, marked or linked to. */
function literalMask(lines: Line[]): boolean[] {
  const mask = codeMask(lines);
  for (const { head, foot } of findDescartes((n) => lines[n - 1].text, lines.length)) {
    for (let n = head; n <= foot; n++) mask[n - 1] = true;
  }
  return mask;
}

function codeMask(lines: Line[]): boolean[] {
  const mask = lines.map(() => false);
  let i = 0;
  if (lines[0]?.text.trim() === "---") {
    const end = lines.findIndex((l, k) => k > 0 && l.text.trim() === "---");
    if (end > 0) { for (; i <= end; i++) mask[i] = true; }
  }
  let fence: string | null = null;
  for (; i < lines.length; i++) {
    const m = /^\s*(`{3,}|~{3,})/.exec(lines[i].text);
    if (fence) {
      mask[i] = true;
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
    } else if (m) {
      fence = m[1];
      mask[i] = true;
    }
  }
  return mask;
}

type Kind = "blank" | "heading" | "item" | "row" | "rule" | "comment" | "text" | "calloutHead" | "calloutFoot";

// A callout's comment lines (see callouts.ts — kept here so this module stays pure text).
const CALLOUT_HEAD_RE = /^<!-- callout #[0-9a-fA-F]{6} -->/;
const CALLOUT_FOOT_RE = /^<!-- \/callout -->\s*$/;
/** A line that is one HTML comment and nothing else — a table's hidden settings line
 *  (`<!-- table-columns: {…} -->`) among them. Not text: a mark on it broke the settings,
 *  and it ends a paragraph above it, as it does in Markdown. */
const COMMENT_LINE_RE = /^\s*<!--(?:(?!-->).)*-->\s*$/;

function kindOf(text: string): Kind {
  if (!text.trim()) return "blank";
  if (CALLOUT_HEAD_RE.test(text)) return "calloutHead";
  if (CALLOUT_FOOT_RE.test(text)) return "calloutFoot";
  if (COMMENT_LINE_RE.test(text)) return "comment";
  if (/^#{1,6}\s/.test(text)) return "heading";
  // Outline numbers ("1.1. Sub") too, as the editor draws them.
  if (/^\s*([-*+]|\d+(?:\.\d+)*[.)])\s/.test(text)) return "item";
  if (/^\s*\|/.test(text)) return "row";
  if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(text)) return "rule";
  return "text";
}

export interface Block {
  kind: "heading" | "block";
  /** Whole lines the block covers. */
  from: number;
  to: number;
  /** The last line — where the mark goes. */
  lastFrom: number;
  lastTo: number;
  /** Its mark, if it has one. */
  id?: string;
  /** Readable text: no list/heading markers, no mark. */
  text: string;
}

/** Index of the line holding `pos`. */
function lineIndexAt(lines: Line[], pos: number): number {
  let idx = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i].from <= pos) idx = i;
  return idx;
}

const EMPHASIS_RE = /\*\*|__|==|~~|`/g;
const LINE_BREAK_RE = /[\n\r\u2028\u2029]/;

/** The first of `sorted` (ascending) at or after `x`, or -1. */
function firstFrom(sorted: number[], x: number): number {
  let lo = 0, hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo < sorted.length ? sorted[lo] : -1;
}

/** *italic* and _italic_ as their words; a lone * (2 * 3) and snake_case stay. What
 *  `(^|[^\w*\\])([*_])(?=[^\s*_])(.*?[^\s\\])\2(?![\w*])` → "$1$3" read, by hand: finding
 *  no closing mark, that regex read the rest of the line from every opening one (" *a" over
 *  and over hung the links to a note's headings). A mark opens at the start or after a
 *  character that isn't a word one, "*" or "\", before one that isn't a space, "*" or "_";
 *  it closes at the first mark of its kind after a character that isn't a space or "\",
 *  before none that's a word one or "*", with no line break in between. */
function withoutItalic(s: string): string {
  const closing: Record<string, number[]> = { "*": [], _: [] };
  const breaks: number[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (LINE_BREAK_RE.test(c)) breaks.push(i);
    else if ((c === "*" || c === "_") && i > 0 && !/[\s\\]/.test(s[i - 1]) && !(i + 1 < s.length && /[\w*]/.test(s[i + 1]))) closing[c].push(i);
  }
  /** Where the mark at `q` closes, or -1. */
  const closeOf = (q: number): number => {
    const mark = s[q];
    if ((mark !== "*" && mark !== "_") || q + 1 >= s.length || /[\s*_]/.test(s[q + 1])) return -1;
    const end = firstFrom(closing[mark], q + 2);
    const lineEnd = firstFrom(breaks, q + 1);
    return end >= 0 && (lineEnd < 0 || end < lineEnd) ? end : -1;
  };
  let out = "", copied = 0;
  for (let at = 0; at < s.length; ) {
    let open = at === 0 ? 0 : -1;
    let end = open === 0 ? closeOf(0) : -1;
    if (end < 0 && !/[\w*\\]/.test(s[at])) { open = at + 1; end = closeOf(open); }
    if (end < 0) { at++; continue; }
    out += s.slice(copied, open) + s.slice(open + 1, end);
    copied = at = end + 1;
  }
  return out + s.slice(copied);
}

/** Text without its emphasis markers — how a heading is matched to a link naming it,
 *  whether the link was written with the markers or without. */
const unemphasized = (s: string) => withoutItalic(s.replace(EMPHASIS_RE, ""));

/** A link's target without its "#heading" / "#^id" part — the part after the last line
 *  break, as `/#.*$/` cut it (`.` stops at one). By hand: tried from every "#" of a long
 *  run before a break, that regex read the run to the break each time. */
function withoutSub(target: string): string {
  let lastBreak = -1;
  for (let i = target.length - 1; i >= 0; i--) {
    if (LINE_BREAK_RE.test(target[i])) { lastBreak = i; break; }
  }
  const at = target.indexOf("#", lastBreak + 1);
  return at < 0 ? target : target.slice(0, at);
}

/** `re` (a link or a picture: it ends with ")") replaced only up to the line's last ")":
 *  none ends after it, and one left open (`[a](` over and over) read to the line's end. */
const replaceUpToParen = (s: string, re: RegExp, by: string) => {
  const end = s.lastIndexOf(")") + 1;
  return s.slice(0, end).replace(re, by) + s.slice(end);
};

/** A line as it reads on screen: no list/heading markers, no mark, links as their words
 *  (`[[Plan#^x|the goal]]` → "the goal"), no pictures, comments or emphasis markers. It
 *  names the block in the picker and becomes a link's default text. No "[" inside a link's
 *  name or label (the app never writes one): when there could be, every "[" of a long run
 *  read the rest of the line. */
function readable(text: string): string {
  const a = anchorInLine(text);
  let s = (a ? text.slice(0, a.from) : text)
    .replace(CALLOUT_HEAD_RE, "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/^\s*([-*+]|\d+(?:\.\d+)*[.)])\s+(\[[ xX]\]\s+)?/, "")
    .replace(/^>\s?/, "")
    .replace(/!\[\[[^[\]\n]*\]\]/g, "")
    .replace(/\[\[([^[\]|\n]+?)(?:\\?\|([^[\]\n]+))?\]\](?:%%[^%\n]*%%)?/g, (_m, target: string, alias?: string) =>
      (alias ?? withoutSub(target).split("/").pop() ?? "").trim());
  s = replaceUpToParen(s, /!\[[^[\]\n]*\]\([^)\n]*\)/g, "");
  s = replaceUpToParen(s, /\[([^[\]\n]*)\]\([^)\n]*\)/g, "$1");
  s = s.replace(/%%[^%\n]*%%/g, "").replace(/@⏰\[[^[\]\n]*\]/g, "⏰");
  return unemphasized(s).replace(/\s+/g, " ").trim();
}

/** A callout, linked from its head line: the whole callout is the block, the mark goes
 *  on the head line (the foot line must stay bare, or it stops closing the callout). It
 *  reads as its title — or, untitled, as its first line of text. */
function calloutBlock(lines: Line[], mask: boolean[], idx: number): Block {
  let foot = idx + 1;
  while (foot < lines.length && (mask[foot] || kindOf(lines[foot].text) !== "calloutFoot")) foot++;
  const end = foot < lines.length ? foot : idx; // unclosed: just its head line
  let text = readable(lines[idx].text);
  for (let k = idx + 1; !text && k < end; k++) if (!mask[k]) text = readable(lines[k].text);
  const id = anchorInLine(lines[idx].text)?.id;
  return {
    kind: "block",
    from: lines[idx].from, to: lines[end].to,
    lastFrom: lines[idx].from, lastTo: lines[idx].to,
    ...(id ? { id } : {}),
    text,
  };
}

/** The block line `idx` belongs to. A heading or list item is a block of its own; a
 *  paragraph is its run of plain lines (the mark goes on the last one). */
function blockOfLine(lines: Line[], mask: boolean[], idx: number): Block | null {
  const kind = kindOf(lines[idx].text);
  if (mask[idx] || kind === "blank" || kind === "row" || kind === "rule" || kind === "comment" || kind === "calloutFoot") return null;
  if (kind === "calloutHead") return calloutBlock(lines, mask, idx);
  let first = idx;
  let last = idx;
  if (kind === "text") {
    const plain = (k: number) => !mask[k] && kindOf(lines[k].text) === "text";
    while (first > 0 && plain(first - 1)) first--;
    while (last + 1 < lines.length && plain(last + 1)) last++;
  }
  const id = anchorInLine(lines[last].text)?.id;
  const text = lines.slice(first, last + 1).map((l) => readable(l.text)).join(" ").trim();
  return {
    kind: kind === "heading" ? "heading" : "block",
    from: lines[first].from, to: lines[last].to,
    lastFrom: lines[last].from, lastTo: lines[last].to,
    ...(id ? { id } : {}),
    text,
  };
}

/** The block the caret is in, or null on a blank line, a table, code or frontmatter. */
export function blockAt(doc: string, pos: number): Block | null {
  const lines = linesOf(doc);
  return blockOfLine(lines, literalMask(lines), lineIndexAt(lines, pos));
}

/** The last note findBlock and findHeading read, indexed: every link to a spot in the open
 *  note asks as it's drawn, and each read the whole note again — every heading anew for
 *  every link. Each index is built on its first use, all kept until another text comes. */
interface ReadNote {
  doc: string;
  lines: Line[];
  mask: boolean[];
  /** A mark's id, lower-cased → the first line marked so. */
  marks?: Map<string, number>;
  /** A heading as it reads (cleanLabel, lower-cased) → the first heading reading so. */
  headings?: Map<string, number>;
  /** Every heading's line and how it reads, in order — for the slugs. */
  headingKeys?: [number, string][];
  /** A heading's slug ("setup-guide", see headingSlug) → that heading. */
  slugs?: Map<string, number>;
  /** The block of a line, once worked out. */
  blocks: Map<number, Block | null>;
}
let lastRead: ReadNote | null = null;

function readNote(doc: string): ReadNote {
  if (lastRead?.doc !== doc) {
    const lines = linesOf(doc);
    lastRead = { doc, lines, mask: literalMask(lines), blocks: new Map() };
  }
  return lastRead;
}

/** The block of line `idx` (none for none), a copy: callers get their own. */
function blockOfRead(note: ReadNote, idx: number | undefined): Block | null {
  if (idx === undefined) return null;
  if (!note.blocks.has(idx)) {
    const b = blockOfLine(note.lines, note.mask, idx);
    note.blocks.set(idx, b);
    // A paragraph is the same block from each of its lines (a mark can sit on any).
    if (b && kindOf(note.lines[idx].text) === "text") {
      for (let k = idx - 1; k >= 0 && note.lines[k].from >= b.from; k--) note.blocks.set(k, b);
      for (let k = idx + 1; k < note.lines.length && note.lines[k].to <= b.to; k++) note.blocks.set(k, b);
    }
  }
  const b = note.blocks.get(idx);
  return b ? { ...b } : null;
}

/** The block marked `^id`. */
export function findBlock(doc: string, id: string): Block | null {
  const note = readNote(doc);
  if (!note.marks) {
    const marks = new Map<string, number>();
    for (let i = 0; i < note.lines.length; i++) {
      // A link to a spot in the open note asks on every keystroke: the "^" test spares the
      // end-anchored mark regex a walk through every line that can't hold a mark.
      if (note.mask[i] || !note.lines[i].text.includes("^")) continue;
      const key = anchorInLine(note.lines[i].text)?.id.toLowerCase();
      if (key !== undefined && !marks.has(key)) marks.set(key, i);
    }
    note.marks = marks;
  }
  return blockOfRead(note, note.marks.get(id.toLowerCase()));
}

/** Where the block's " ^id" mark is, as document positions — on the line that holds it,
 *  which isn't the paragraph's last once a line was written below it (Enter after the
 *  mark): looked for on the last line only, it could be neither removed nor cleaned up. */
export function findAnchor(doc: string, id: string): { from: number; to: number } | null {
  if (!findBlock(doc, id)) return null;
  const note = readNote(doc);
  const line = note.lines[note.marks!.get(id.toLowerCase())!];
  const a = anchorInLine(line.text);
  return a ? { from: line.from + a.from, to: line.from + a.to } : null;
}

/** The first heading whose text is `heading` (case and spacing aside), or whose slug it is. */
export function findHeading(doc: string, heading: string): Block | null {
  const note = readNote(doc);
  if (!note.headings) {
    const headings = new Map<string, number>();
    const keys: [number, string][] = [];
    for (let i = 0; i < note.lines.length; i++) {
      // A heading starts with "#": the test spares the other lines kindOf's regexes.
      if (note.mask[i] || note.lines[i].text[0] !== "#" || kindOf(note.lines[i].text) !== "heading") continue;
      const key = cleanLabel(readable(note.lines[i].text)).toLowerCase();
      if (!headings.has(key)) headings.set(key, i);
      keys.push([i, key]);
    }
    note.headings = headings;
    note.headingKeys = keys;
  }
  const hit = note.headings.get(cleanLabel(unemphasized(heading)).toLowerCase());
  if (hit !== undefined || !heading.trim() || /\s/.test(heading.trim())) return blockOfRead(note, hit);
  // `[Setup](#setup-guide)`: GitHub, GitLab and most exporters link a heading by its
  // slug. Such a link said "This spot is gone" for a heading right there.
  if (!note.slugs) {
    const slugs = new Map<string, number>();
    const seen = new Map<string, number>();
    for (const [i, key] of note.headingKeys!) {
      // A repeated one is "-1", "-2"… on, as GitHub numbers them.
      const base = headingSlug(key);
      const n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      const slug = n ? `${base}-${n}` : base;
      if (!slugs.has(slug)) slugs.set(slug, i);
      // Reading drops a leading "1. ", which the slug keeps ("1-intro").
      const text = note.lines[i].text;
      const num = /^#{1,6}\s+(\d+(?:\.\d+)*[.)]\s+)/.exec(text);
      if (num) {
        const raw = headingSlug(`${num[1]}${key}`);
        if (!slugs.has(raw)) slugs.set(raw, i);
      }
    }
    note.slugs = slugs;
  }
  return blockOfRead(note, note.slugs.get(heading.trim().toLowerCase()));
}

/** A heading's anchor as GitHub writes it: lower case, punctuation dropped, a space a
 *  "-" ("What's new?" → "whats-new"). Exported for tests. */
export function headingSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "").replace(/ /g, "-");
}

/** `block`, read from the note a while ago (from `source`, when known), in its text now —
 *  among the blocks of the same kind and text, as the first of them was the wrong one when
 *  it repeats ("- Call mom" on Monday and on Friday): the link jumped to the other. The same
 *  copy (the second of two) while there are as many as `source` had: text written above
 *  them all (a sync since the picker read the note) moves them all, and the one nearest
 *  where it was could be the other. Else, or without `source`, the one nearest where it was. */
export function refindBlock(doc: string, block: Block, source?: string): Block | null {
  const same = (b: Block) => b.kind === block.kind && b.text === block.text;
  const copies = listBlocks(doc).filter(same);
  if (source !== undefined && source !== doc) {
    const before = listBlocks(source).filter(same);
    const nth = before.findIndex((b) => b.from === block.from);
    if (nth >= 0 && before.length === copies.length) return copies[nth];
  }
  let best: Block | null = null;
  for (const b of copies) {
    if (!best || Math.abs(b.from - block.from) < Math.abs(best.from - block.from)) best = b;
  }
  return best;
}

/** Whether a link naming `heading` by its text reaches it: not when an earlier heading
 *  reads the same (a week of "### Done" — every link went to Monday's; Obsidian's
 *  resolveSubpath takes the first one too). Such a heading is linked by a " ^id" mark on
 *  its line instead, which Obsidian reads as well (checked in 1.9's parser: a ^id inside a
 *  heading gives its section that id, and [[Note#^id]] looks it up there). The price: its
 *  outline shows that heading as "Done ^id". */
export function headingLinkReaches(doc: string, heading: Block): boolean {
  return findHeading(doc, cleanLabel(heading.text))?.from === heading.from;
}

/** Every heading and block in the note, top to bottom — what "Link to block" offers. */
export function listBlocks(doc: string): Block[] {
  const lines = linesOf(doc);
  const mask = literalMask(lines);
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const b = blockOfLine(lines, mask, i);
    if (!b) continue;
    if (b.text) out.push(b);
    // Skip the rest of a paragraph — up to its mark's line, so a callout's own lines stay listed.
    while (i + 1 < lines.length && lines[i + 1].from <= b.lastTo) i++;
  }
  return out;
}

/** Where `phrase` is inside the block — as written first, then ignoring case. */
export function findPhrase(doc: string, block: { from: number; to: number }, phrase: string): { from: number; to: number } | null {
  const p = phrase.trim();
  if (!p) return null;
  const slice = doc.slice(block.from, block.to);
  let at = slice.indexOf(p);
  if (at < 0) at = slice.toLowerCase().indexOf(p.toLowerCase());
  return at < 0 ? null : { from: block.from + at, to: block.from + at + p.length };
}

/** Every mark used in the note, lower-cased. */
function idsIn(doc: string): Set<string> {
  const ids = new Set<string>();
  for (const line of doc.split(/\r?\n/)) {
    const a = anchorInLine(line);
    if (a) ids.add(a.id.toLowerCase());
  }
  return ids;
}

/** A short mark not used in the note yet. */
export function newBlockId(doc: string, random: () => number = Math.random): string {
  const used = idsIn(doc);
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  for (;;) {
    let id = "";
    for (let i = 0; i < 6; i++) id += abc[Math.floor(random() * abc.length)];
    if (!used.has(id) && /[a-z]/.test(id)) return id;
  }
}

/** The insert that marks `block`: " ^id" at the end of its last line (trailing spaces kept out). */
export function anchorInsert(doc: string, block: Block, id: string): { from: number; to: number; insert: string } {
  const line = doc.slice(block.lastFrom, block.lastTo);
  const end = block.lastFrom + line.replace(/[ \t]+$/, "").length;
  return { from: end, to: block.lastTo, insert: ` ^${id}` };
}

/** Text that is safe as a link label or a heading in [[…]]: one line, no brackets or pipes. */
export function cleanLabel(s: string): string {
  return s.replace(/[[\]|#^]/g, " ").replace(/\s+/g, " ").trim();
}

/** A label short enough for the middle of a sentence. */
export function shortLabel(s: string, max = 40): string {
  const c = cleanLabel(readable(s).replace(/(^|\s)[*_]+|[*_]+(?=\s|$)/g, "$1"));
  if (c.length <= max) return c;
  const cut = c.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max / 2 ? cut.slice(0, sp) : cut).trim()}…`;
}

/** [[note#sub|label]] plus the phrase comment. `note` is "" for a link inside the same note. */
export function makeBlockLink(note: string, sub: string, label: string, phrase?: string): string {
  const p = (phrase ?? "").replace(/%/g, "").replace(/\s+/g, " ").trim();
  return `[[${note}#${sub}|${cleanLabel(label) || sub}]]${p ? `%%${p}%%` : ""}`;
}
