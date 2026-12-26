// A code block is drawn without its ``` lines (plugins/codeBlockCopy.ts). The caret could
// still stop on them unseen — at the end of the closing fence, after Backspace on the empty
// line under a block — and the next Backspace ate a backtick nobody saw. The block was left
// open and swallowed everything below it; in a callout, the callout's closing mark too,
// which then showed up as text. So, as with a callout's marks: the caret stays off the
// fence lines, an edit can't change them, and Backspace on the line under a block goes
// back into the code.

import { ChangeSet, EditorSelection, EditorState, Facet, MapMode, Prec, StateEffect, StateField, Text, Transaction, type Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { completionStatus } from "@codemirror/autocomplete";
import { languages } from "@codemirror/language-data";

/** A closed code block by its two fence lines (1-based). `drawn`: shown as one widget in
 *  place of its text (drawnBlockKinds), so it has no code a caret can go into. */
export interface Fence { open: number; close: number; drawn?: true }

/** The kinds of block drawn in place of their text (plugins/markdownBlocks.ts: a drawing, a
 *  sheet, a plugin's diagram), as the editor's renderers name them. Such a block is one
 *  atomic widget: a caret put in its code was drawn elsewhere — before the widget, or at the
 *  note's top — and what was typed went there. */
export const drawnBlockKinds = Facet.define<() => { has(kind: string): boolean } | null | undefined>();

/** Whether `kind` (a fence's info word) is drawn in place of its text. */
function isDrawnKind(state: EditorState, kind: string): boolean {
  return kind !== "" && state.facet(drawnBlockKinds).some((get) => get()?.has(kind) === true);
}

/** The closed code blocks in the parsed part of the note — the ones drawn without fences. */
export function closedFences(state: EditorState): Fence[] {
  const out: Fence[] = [];
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== "FencedCode") return;
      const last = n.node.lastChild;
      const open = doc.lineAt(n.from).number;
      if (last?.name === "CodeMark") {
        const close = doc.lineAt(last.from).number;
        // The info word as markdownBlocks reads it (a ``` fence, no quote marks before it).
        if (close > open) out.push(isDrawnKind(state, doc.line(open).text.replace(/^\s*`{3,}/, "").trim()) ? { open, close, drawn: true } : { open, close });
      }
      return false;
    },
  });
  return out;
}

/** Whether an edit leaves each code block's fences as they were — every fence line still
 *  a line of its own, with the same text — or takes both of a block's fences away at once.
 *  Pure — see tests. */
export function fencesKept(oldDoc: Text, newDoc: Text, fences: Fence[], changes: ChangeSet): boolean {
  for (const f of fences) {
    let gone = 0;
    for (const n of [f.open, f.close]) {
      const line = oldDoc.line(n);
      const from = changes.mapPos(line.from, 1, MapMode.TrackAfter);
      const to = changes.mapPos(line.to, -1, MapMode.TrackBefore);
      if (from === null && to === null) { gone++; continue; }
      if (from === null || to === null) return false;
      const now = newDoc.lineAt(from);
      if (now.from !== from || now.to !== to || now.text !== line.text) return false;
    }
    if (gone === 1) return false;
  }
  return true;
}

/** An edit that takes one of a block's fence lines whole, with text round it — a
 *  selection from a paragraph into the code, or from the code out, deleted, typed or
 *  pasted over: the same edit with that fence line left standing, so the text the user
 *  saw selected goes and the block stays closed. Refused whole, the key did nothing.
 *  The edit's own text goes where its range starts; `caret` is after it. Null when that
 *  doesn't leave every fence as it was (a fence's text cut into stays refused). Pure —
 *  see tests. */
export function clipFenceEdit(doc: Text, fences: Fence[], changes: ChangeSet): { changes: { from: number; to: number; insert: string }[]; caret: number } | null {
  const whole = (n: number) => {
    const l = doc.line(n);
    return changes.mapPos(l.from, 1, MapMode.TrackAfter) === null && changes.mapPos(l.to, -1, MapMode.TrackBefore) === null;
  };
  // The fence lines to keep: the one of a block that would lose only one.
  const keep: { from: number; to: number }[] = [];
  for (const f of fences) {
    const open = whole(f.open), close = whole(f.close);
    if (open !== close) keep.push(doc.line(open ? f.open : f.close));
  }
  if (keep.length === 0) return null;
  const out: { from: number; to: number; insert: string }[] = [];
  let typed: { from: number; insert: string } | null = null, clipped = 0;
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    let at = fromA, insert = inserted.toString();
    for (const l of keep) {
      if (l.from < fromA || l.to > toA) continue;
      // The fence line stays with the line breaks round it, so it's still a line of its own.
      // Not before `at`: two blocks back to back share the line break between their
      // fences, and the second fence's span started one before the first one's end.
      const from = Math.max(at, l.from - 1), to = Math.min(toA, l.to + 1);
      out.push({ from: at, to: from, insert });
      typed ??= { from: at, insert };
      insert = "";
      at = to;
      clipped++;
    }
    if (toA > at || insert) out.push({ from: at, to: toA, insert });
  });
  if (clipped !== keep.length || !typed) return null; // a fence taken by two edits, not inside one
  const set = ChangeSet.of(out, doc.length);
  if (!fencesKept(doc, set.apply(doc), fences, set)) return null;
  const { from, insert } = typed as { from: number; insert: string };
  return { changes: out.filter((c) => c.to > c.from || c.insert), caret: set.mapPos(from, -1) + insert.length };
}

/** Where a caret the user put at `head` goes when it lands on a fence line: into the code
 *  beside it, or on past the block the way it was going — "pad" past a block that ends
 *  the note, where a line has to be made. A click goes into the code — but one on the
 *  closing fence of a block that ends the note is a click in the space under it, to
 *  write on: it went to the end of the code, and the text typed there became code.
 *  A drawn block's code is out of reach: the caret goes past it, as past an empty block.
 *  Null where it is. Pure — see tests. */
export function fenceCaretTarget(doc: Text, fences: Fence[], head: number, oldHead: number, click: boolean): number | "pad" | null {
  const line = doc.lineAt(head);
  for (const f of fences) {
    if (line.number !== f.open && line.number !== f.close) continue;
    const hasCode = f.close - f.open > 1 && !f.drawn;
    const before = f.open > 1 ? doc.line(f.open - 1).to : null;
    const after: number | "pad" = f.close < doc.lines ? doc.line(f.close + 1).from : "pad";
    if (line.number === f.close) {
      if (click && after === "pad") return "pad";
      if (!click && oldHead >= 0 && oldHead < line.from) return after;
      return hasCode ? doc.line(f.close - 1).to : before ?? after;
    }
    if (!click && oldHead > line.to) return before ?? (hasCode ? doc.line(f.open + 1).from : after);
    return hasCode ? doc.line(f.open + 1).from : after;
  }
  return null;
}

/** Backspace at the start of the line under a code block: an empty line goes and the
 *  caret goes to the end of the code; a line with text stays — joined to the closing
 *  fence it would break the block — and the caret goes there all the same. Under a drawn
 *  block the caret goes above it instead (into its code, it was drawn elsewhere), and with
 *  nothing above, the empty line stays. Null elsewhere. Pure — see tests. */
export function planFenceBackspace(doc: Text, fences: Fence[], pos: number): { changes: { from: number; to: number } | null; caret: number } | null {
  const line = doc.lineAt(pos);
  if (pos !== line.from || line.number === 1) return null;
  const f = fences.find((k) => k.close === line.number - 1);
  if (!f) return null;
  const close = doc.line(f.close);
  const code = f.close - f.open > 1 && !f.drawn ? doc.line(f.close - 1).to : null;
  if (line.text.trim() === "") {
    const back = code ?? (f.open > 1 ? doc.line(f.open - 1).to : null);
    if (back === null && f.drawn) return { changes: null, caret: pos };
    return back === null ? null : { changes: { from: close.to, to: line.to }, caret: back };
  }
  return code === null ? null : { changes: null, caret: code };
}

/** Backspace at the start of the first line of a code block with nothing typed in it:
 *  the whole block goes, leaving an empty line (in a callout, its "> " stays) with the
 *  caret on it — joined to the opening fence the line would break the block, so
 *  Backspace did nothing and an empty block couldn't be removed. Null elsewhere.
 *  Pure — see tests. */
export function planEmptyBlockBackspace(doc: Text, fences: Fence[], pos: number): { changes: { from: number; to: number }; caret: number } | null {
  const line = doc.lineAt(pos);
  const f = fences.find((k) => line.number === k.open + 1 && k.close > line.number);
  if (!f) return null;
  const prefix = (text: string) => /^(?:[\t ]*>[\t ]?)*/.exec(text)?.[0].length ?? 0;
  if (pos !== line.from + prefix(line.text)) return null;
  for (let n = f.open + 1; n < f.close; n++) {
    const t = doc.line(n).text;
    if (t.slice(prefix(t)).trim() !== "") return null;
  }
  const open = doc.line(f.open);
  const from = open.from + prefix(open.text);
  return { changes: { from, to: doc.line(f.close).to }, caret: from };
}

/** Enter on the second empty line in a row at the end of a code block (the third Enter
 *  after the code): the empty lines go, and the caret goes on to a new line under the
 *  block — as in a callout. Null where Enter is just Enter. Pure — see tests. */
export function planFenceExit(doc: Text, fences: Fence[], pos: number): { changes: { from: number; to?: number; insert?: string }[]; caret: number } | null {
  const line = doc.lineAt(pos);
  const f = fences.find((k) => line.number === k.close - 1 && line.number - 1 > k.open);
  if (!f || line.text.trim() !== "" || doc.line(line.number - 1).text.trim() !== "") return null;
  const from = doc.line(line.number - 1).from - 1;
  const close = doc.line(f.close);
  return { changes: [{ from, to: line.to }, { from: close.to, insert: "\n" }], caret: close.to - (line.to - from) + 1 };
}

// Typing a block. Three backticks alone on a line make it at once, closed, the caret
// inside: left open, a fence turned the rest of the note into code, or paired with the
// next block's fence below and broke that block. Not mid-line (it split "say|hi" round a
// fence nobody meant), not with text after the caret, not in code (that's a closing
// fence). The fence line is hidden, so a language typed straight after ("```python")
// lands on the block's first line: Enter there moves it up onto the fence.

/** The quote marks and indent a fence line starts with. */
const FENCE_PREFIX = /^((?:[ \t]*>[ \t]?)*[ \t]*)/;

/** A third backtick typed at the end of `before` (the line's text up to the caret;
 *  `after`, the rest of it): what to insert for the whole block — its lines carry the
 *  line's quote marks and indent — and the caret's offset into it, on the empty line.
 *  Null where the backtick is just a backtick. Pure — see tests. */
export function planFenceTyping(before: string, after: string, br: string): { insert: string; caret: number } | null {
  const prefix = FENCE_PREFIX.exec(before)![1];
  if (before.slice(prefix.length) !== "``" || after.trim() !== "") return null;
  // One position per line break, whatever it's made of (CRLF on a Windows note).
  return { insert: "`" + br + prefix + br + prefix + "```", caret: 2 + prefix.length };
}

/** A line's quote marks, with the space each may have after it. */
const QUOTE_MARKS = /^(?:[ \t]*>[ \t]?)*/;

/** Columns an indent takes, a tab to the next multiple of four. */
function indentColumns(indent: string): number {
  let col = 0;
  for (const ch of indent) col = ch === "\t" ? col + 4 - (col % 4) : col + 1;
  return col;
}

/** Whether ``` after `typed` (a line's quote marks and indent) closes a block whose closing
 *  fence starts with `close`: the same quote marks, and at most three columns further in —
 *  CommonMark takes a closing fence indented up to three spaces. Enter in a block keeps the
 *  line's indent, so after "  sub: 1" the habit ``` came indented, and stayed text that
 *  closed the block there all the same. */
function closesLikeFence(typed: string, close: string): boolean {
  const q = QUOTE_MARKS.exec(typed)![0], c = QUOTE_MARKS.exec(close)![0];
  return q.replace(/[ \t]/g, "") === c.replace(/[ \t]/g, "") && indentColumns(typed.slice(q.length)) <= indentColumns(close.slice(c.length)) + 3;
}

/** A third backtick typed alone on a line inside a closed block, nothing but blank lines
 *  under it to the block's end: the closing fence, typed by habit — the block was closed
 *  when it was made. As text it closed the block there, and the real closing fence below
 *  opened a new one that turned the rest of the note into code. The line goes, with the
 *  blank ones under it, and the caret goes on under the block: onto the line there when
 *  it's empty, a new one otherwise (with the closing fence's quote marks and indent).
 *  Typed right under the opening fence ("```js", Enter, "```"), the line stays, emptied:
 *  a block with no code line can't be got into. Null where the backtick is just a
 *  backtick: code below the caret, indented too far to close the block, a ```` or ~~~
 *  block (``` is code in those). Pure — see tests. */
export function planFenceCloseTyped(doc: Text, fences: Fence[], pos: number, br: string): { changes: { from: number; to?: number; insert?: string }[]; caret: number } | null {
  const line = doc.lineAt(pos);
  const before = line.text.slice(0, pos - line.from);
  const typed = FENCE_PREFIX.exec(before)![1];
  if (before.slice(typed.length) !== "``" || line.text.slice(pos - line.from).trim() !== "") return null;
  const f = fences.find((k) => line.number > k.open && line.number < k.close);
  if (!f) return null;
  const open = doc.line(f.open), close = doc.line(f.close);
  const prefix = FENCE_PREFIX.exec(close.text)![1];
  if (!/^```(?!`)/.test(open.text.slice(FENCE_PREFIX.exec(open.text)![1].length)) || !closesLikeFence(typed, prefix)) return null;
  const blank = (text: string) => text.trim() === prefix.trim();
  for (let n = line.number + 1; n < f.close; n++) if (!blank(doc.line(n).text)) return null;
  const cut = { from: line.number === f.open + 1 ? line.from + typed.length : doc.line(line.number - 1).to, to: doc.line(f.close - 1).to };
  const shift = cut.to - cut.from;
  const next = f.close < doc.lines ? doc.line(f.close + 1) : null;
  if (next && blank(next.text)) {
    // Its quote marks or indent made whole, so what's typed there stays in the callout or item.
    const fill = next.text === prefix ? [] : [{ from: next.from, to: next.to, insert: prefix }];
    return { changes: [cut, ...fill], caret: next.from - shift + prefix.length };
  }
  // One position per line break, whatever it's made of (CRLF on a Windows note).
  return { changes: [cut, { from: close.to, insert: br + prefix }], caret: close.to - shift + 1 + prefix.length };
}

/** Enter at the end of the first line of a block just typed, nothing else typed since
 *  (`open`: its fence line, `code`: that first line): the word on it is the block's
 *  language, to go up onto the fence; "" — Enter right after the backticks, and the caret
 *  is in the new block already. Null: not a language — a first line like "ls", "make" or
 *  "42" went up onto the hidden fence and out of sight — so Enter is just Enter. Pure —
 *  see tests. */
export function planFenceLanguage(open: string, code: string, isLanguage: (word: string) => boolean = isFenceLanguage): { word: string; prefix: number } | null {
  const prefix = FENCE_PREFIX.exec(open)![1];
  if (open.slice(prefix.length) !== "```" || !code.startsWith(prefix)) return null;
  const word = code.slice(prefix.length);
  return word === "" || (/^[\w#+.-]+$/.test(word) && isLanguage(word)) ? { word, prefix: prefix.length } : null;
}

/** Info words GitHub or Obsidian read as a block's kind that CodeMirror has no name for. */
const PLAIN_FENCE_WORDS = ["text", "txt", "plain", "plaintext", "mermaid", "math", "dataview", "dataviewjs",
  "console", "shell-session", "makefile", "csv", "tsv", "graphql", "svelte", "jsonc", "hcl", "terraform", "bat", "pwsh", "elixir", "zig", "nix", "log"];
/** File extensions written as a block's language ("py" for Python) — a short list: every
 *  extension CodeMirror knows took words like "build", "spec", "patch", "map", "in", "for"
 *  and digits, a one-word first line that then went up onto the hidden fence. */
const EXTENSION_WORDS = ["py", "rs", "kt", "kts", "hs", "pl", "pm", "md", "htm", "hpp", "cc", "cxx", "mjs", "cjs", "mts", "cts",
  "clj", "cljs", "erl", "jl", "ps1", "vb", "vbs", "proto", "gradle", "hbs", "scm", "ml", "fs", "pas", "styl", "svg", "xsl", "f90", "sv", "vhd", "cr"];
/** Names far more often a block's first line than its language: "ls" is LiveScript's. One
 *  letter isn't a language, but for C's and R's. */
const isCommandWord = (w: string) => w === "ls" || (w.length === 1 && w !== "c" && w !== "r");
let fenceWords: Set<string> | null = null;

/** Whether `word` names a code block's language: one CodeMirror knows by name or alias
 *  ("python", "c++"), a common extension ("py"), or a kind like "text" or "mermaid". */
export function isFenceLanguage(word: string): boolean {
  fenceWords ??= new Set([...PLAIN_FENCE_WORDS, ...EXTENSION_WORDS, ...languages.flatMap((d) => d.alias)]);
  const w = word.toLowerCase();
  return fenceWords.has(w) && !isCommandWord(w);
}

const setTypedFence = StateEffect.define<number | null>();

/** The fence line (its start) of a block the third backtick has just made, while the
 *  caret stays on its first line and nothing is typed anywhere else. */
const typedFence = StateField.define<number | null>({
  create: () => null,
  update(open, tr) {
    for (const e of tr.effects) if (e.is(setTypedFence)) return e.value;
    if (open === null || (!tr.docChanged && !tr.selection)) return open;
    const at = tr.changes.mapPos(open);
    const doc = tr.newDoc;
    const fence = doc.lineAt(at);
    if (fence.from !== at || fence.number >= doc.lines) return null;
    const code = doc.line(fence.number + 1);
    const sel = tr.newSelection;
    if (sel.ranges.length > 1 || sel.main.head < code.from || sel.main.head > code.to) return null;
    let inside = true;
    tr.changes.iterChangedRanges((_a, _b, fromB, toB) => { if (fromB < code.from || toB > code.to) inside = false; });
    return inside ? at : null;
  },
});

/** In code, where a third backtick is code too, or closes the block it's typed in. */
function inCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|InlineCode)$/.test(n.name)) return true;
  }
  return false;
}

const fenceTyping = EditorView.inputHandler.of((view, from, to, text) => {
  const { state } = view;
  // Not mid-composition: where ` is a dead key (German, French, Swiss layouts on macOS) the
  // third one comes as marked text, and the IME's commit then put a stray backtick in the
  // new block. The backtick stays a backtick, as closeBrackets leaves a composed bracket.
  if (text !== "`" || from !== to || view.composing || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(from);
  const plan = planFenceTyping(line.text.slice(0, from - line.from), line.text.slice(from - line.from), state.lineBreak);
  if (!plan) return false;
  if (inCode(state, from - 2)) {
    const close = planFenceCloseTyped(state.doc, closedFences(state), from, state.lineBreak);
    if (!close) return false;
    view.dispatch({ changes: close.changes, selection: { anchor: close.caret }, effects: setTypedFence.of(null), userEvent: "input.type", scrollIntoView: true });
    return true;
  }
  view.dispatch({ changes: { from, insert: plan.insert }, selection: { anchor: from + plan.caret }, effects: setTypedFence.of(line.from), userEvent: "input", scrollIntoView: true });
  return true;
});

/** Enter on a just-typed block's first line (planFenceLanguage). Ahead of Markdown's own
 *  Enter, which in a callout would carry the "> " on and leave the word as code. */
function typedFenceEnter(view: EditorView): boolean {
  const { state } = view;
  const open = state.field(typedFence, false);
  const sel = state.selection.main;
  if (open == null || view.composing || !sel.empty || state.selection.ranges.length > 1 || completionStatus(state) === "active") return false;
  const fence = state.doc.lineAt(open);
  if (fence.number >= state.doc.lines) return false;
  const code = state.doc.line(fence.number + 1);
  const plan = sel.head === code.to ? planFenceLanguage(fence.text, code.text, (w) => isFenceLanguage(w) || isDrawnKind(state, w)) : null;
  if (!plan) return false;
  if (plan.word === "") {
    view.dispatch({ effects: setTypedFence.of(null) });
    return true;
  }
  const changes: { from: number; to?: number; insert?: string }[] = [{ from: fence.to, insert: plan.word }, { from: code.from + plan.prefix, to: code.to }];
  // The word moves up whole, so what's below the code line keeps its offsets.
  let anchor = code.from + plan.word.length + plan.prefix;
  const close = fence.number + 2 <= state.doc.lines ? state.doc.line(fence.number + 2) : null;
  // Not in a callout: markdownBlocks draws a block only at a line's start.
  if (isDrawnKind(state, plan.word) && close?.text === fence.text && !fence.text.includes(">")) {
    // "```excalidraw": drawn in place of its text, the block has nothing to type in, so the
    // caret goes on under it (onto an empty line there, or a new one). Left in its code, it
    // was drawn elsewhere, and what was typed went there.
    const next = close.number < state.doc.lines ? state.doc.line(close.number + 1) : null;
    if (next && next.text === "") anchor = next.from;
    else {
      changes.push({ from: close.to, insert: state.lineBreak + fence.text.slice(0, plan.prefix) });
      anchor = close.to + 1 + plan.prefix;
    }
  }
  view.dispatch({
    changes,
    selection: { anchor },
    effects: setTypedFence.of(null),
    // Not "input": editGuard keeps a fence line as it is, and this one is meant to change.
    userEvent: "edit.codeLanguage",
    scrollIntoView: true,
  });
  return true;
}

const editGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const fences = closedFences(tr.startState);
  if (fences.length === 0) return tr;
  if (fencesKept(tr.startState.doc, tr.newDoc, fences, tr.changes)) return tr;
  // A selection over one fence, typed over, pasted over, cut or deleted: the text round
  // it goes, the fence stays. Only those: a command that rewrites the selection's own
  // text ("input" — Insert Code Block) came out garbled clipped, the old fence's text
  // copied into its new block; it's refused, as before.
  const direct = tr.isUserEvent("input.type") || tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop") || tr.isUserEvent("delete");
  let clip: ReturnType<typeof clipFenceEdit> = null;
  try {
    if (direct && tr.startState.selection.ranges.length === 1) clip = clipFenceEdit(tr.startState.doc, fences, tr.changes);
  } catch (e) {
    // A filter that throws breaks the key (it falls through to the browser's own edit)
    // or typing (the DOM is left out of step with the text): refuse instead.
    console.warn("fenceGuard: clip failed", e);
  }
  if (!clip) return [];
  return { changes: clip.changes, selection: { anchor: clip.caret }, userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true };
});

const setPadPending = StateEffect.define<number | null>();

/** A click under a code block that ends the note: the caret is parked at the end of the
 *  code (here), and what's typed there next goes on a new line under the block. The line
 *  used to be made at the click — the note changed for a click: saved, its date
 *  journaled, its on-save automations run. Let go by any other edit or caret move. */
const padPending = StateField.define<number | null>({
  create: () => null,
  update(at, tr) {
    for (const e of tr.effects) if (e.is(setPadPending)) return e.value;
    return at !== null && (tr.docChanged || tr.selection) ? null : at;
  },
});

const caretGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select")) return tr;
  let sel = tr.selection.main;
  if (tr.selection.ranges.length > 1) return tr;
  const click = tr.isUserEvent("select.pointer");
  const fences = closedFences(tr.startState);
  if (fences.length === 0 || (!sel.empty && !click)) return tr;
  const doc = tr.startState.doc;
  if (!sel.empty) {
    // A double or triple click on a hidden fence line (under a block that ends the note,
    // the second click lands where the first one did) selected its backticks — the word
    // or the line there — and what was typed over them was refused: nothing showed. Taken
    // as a click there.
    const line = doc.lineAt(sel.head).number;
    if (doc.lineAt(sel.anchor).number !== line || !fences.some((f) => f.open === line || f.close === line)) return tr;
    sel = EditorSelection.cursor(sel.head);
  }
  const old = tr.startState.selection.main;
  const to = fenceCaretTarget(doc, fences, sel.head, old.empty ? old.head : -1, click);
  if (to === "pad") {
    // A click: the line waits for what's typed (padPending). ↓ at the note's edge asks
    // for it, so it's made at once — and under a drawn block, whose code the caret can't
    // be parked in.
    const last = click ? fences.find((f) => f.close === doc.lines && f.close - f.open > 1 && !f.drawn) : undefined;
    if (last) {
      const park = doc.line(last.close - 1).to;
      // A block ``` has just made is let go too: Enter here makes the line under it.
      return [tr, { selection: { anchor: park }, effects: [setPadPending.of(park), setTypedFence.of(null)], sequential: true }];
    }
    return [tr, { changes: { from: doc.length, insert: "\n" }, selection: { anchor: doc.length + 1 }, sequential: true }];
  }
  return to === null ? tr : [tr, { selection: { anchor: to }, sequential: true }];
});

/** One line break, as a Text (one position, whatever the note's line breaks are made of). */
const LINE_BREAK = Text.of(["", ""]);

/** The line under the block a click asked for (padPending), made by what's typed or pasted
 *  at the parked caret: that text goes there, not at the end of the code. Not a
 *  composition (the IME's text would land away from where it's being composed), Tab or
 *  a command: those act on the code the caret is drawn in. */
const padTyping = EditorState.transactionFilter.of((tr) => {
  const park = tr.startState.field(padPending, false);
  if (park == null || !tr.docChanged || !(tr.isUserEvent("input.type") || tr.isUserEvent("input.paste")) || tr.isUserEvent("input.type.compose")) return tr;
  const sel = tr.startState.selection;
  if (sel.ranges.length > 1 || !sel.main.empty || sel.main.head !== park) return tr;
  // A line copied whole (⌘C with nothing selected) is pasted above the caret's line — here
  // the code's last line, so it went into the code.
  const lineStart = tr.startState.doc.lineAt(park).from;
  let typed: Text | null = null, linewise = false, other = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const wholeLine = fromA === lineStart && tr.isUserEvent("input.paste") && inserted.lines > 1 && inserted.line(inserted.lines).length === 0;
    if (fromA === toA && !typed && (fromA === park || wholeLine)) { typed = inserted; linewise = fromA !== park; } else other = true;
  });
  if (!typed || other) return tr;
  const text = typed as Text;
  const end = tr.startState.doc.length;
  // Where the caret lands in what was typed: after it, or between a pair closeBrackets put
  // in. After a whole line, on the line under it, as CodeMirror leaves it.
  const head = tr.newSelection.main.head - park;
  const caret = end + 1 + (!linewise && head >= 0 && head <= text.length ? head : text.length);
  return { changes: { from: end, insert: LINE_BREAK.append(text) }, selection: { anchor: caret }, effects: setPadPending.of(null), userEvent: tr.annotation(Transaction.userEvent), scrollIntoView: true };
});

/** Enter at the caret a click parked (padPending): the line under the block, the caret on it. */
function padEnter(view: EditorView): boolean {
  const { state } = view;
  const park = state.field(padPending, false);
  const sel = state.selection;
  if (park == null || view.composing || sel.ranges.length > 1 || !sel.main.empty || sel.main.head !== park || completionStatus(state) === "active") return false;
  const end = state.doc.length;
  view.dispatch({ changes: { from: end, insert: state.lineBreak }, selection: { anchor: end + 1 }, effects: setPadPending.of(null), userEvent: "input", scrollIntoView: true });
  return true;
}

/** ↑/↓ onto a hidden fence line: on again from there, keeping the caret's column. Sent
 *  to a fixed spot instead (caretGuard: the code's first line start, its last line's
 *  end), every pass through a code block snapped the caret to a line's start or end. */
function verticalPastFence(view: EditorView, forward: boolean): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const fences = closedFences(state);
  if (fences.length === 0) return false;
  const onFence = (pos: number) => { const n = state.doc.lineAt(pos).number; return fences.some((f) => n === f.open || n === f.close); };
  let next = view.moveVertically(sel, forward);
  if (!onFence(next.head)) return false;
  // Two blocks back to back put two fence lines in a row.
  for (let i = 0; i < 4 && onFence(next.head); i++) {
    const further = view.moveVertically(next, forward);
    if (further.head === next.head) break;
    next = further;
  }
  // Stuck on one at the note's edge: the plain move, and caretGuard makes the line there.
  if (onFence(next.head)) return false;
  view.dispatch({ selection: EditorSelection.create([next]), scrollIntoView: true, userEvent: "select" });
  return true;
}

const keys = Prec.high(keymap.of([{
  key: "ArrowDown",
  run: (view) => verticalPastFence(view, true),
}, {
  key: "ArrowUp",
  run: (view) => verticalPastFence(view, false),
}, {
  key: "Enter",
  run: (view) => {
    const sel = view.state.selection.main;
    if (!sel.empty || view.state.selection.ranges.length > 1) return false;
    const plan = planFenceExit(view.state.doc, closedFences(view.state), sel.head);
    if (!plan) return false;
    view.dispatch({ changes: plan.changes, selection: { anchor: plan.caret }, userEvent: "input", scrollIntoView: true });
    return true;
  },
}, {
  key: "Backspace",
  run: (view) => {
    const sel = view.state.selection.main;
    if (!sel.empty || view.state.selection.ranges.length > 1) return false;
    const fences = closedFences(view.state);
    const empty = planEmptyBlockBackspace(view.state.doc, fences, sel.head);
    if (empty) {
      // Not a "delete" event: editGuard would refuse it — in a callout the fences'
      // "> " stays, so they read as cut, not gone.
      view.dispatch({ changes: empty.changes, selection: { anchor: empty.caret }, userEvent: "remove.codeBlock", scrollIntoView: true });
      return true;
    }
    const plan = planFenceBackspace(view.state.doc, fences, sel.head);
    if (!plan) return false;
    view.dispatch(plan.changes
      ? { changes: plan.changes, selection: { anchor: plan.caret }, userEvent: "delete", scrollIntoView: true }
      : { selection: { anchor: plan.caret }, scrollIntoView: true });
    return true;
  },
}]));

/** Everything that keeps code block fences out of reach, the way out of a block, and
 *  typing one in. */
// padTyping after editGuard: filters run last-registered first, so editGuard checks the
// text where padTyping put it.
export const fenceGuardExtension: Extension = [editGuard, caretGuard, padPending, padTyping, keys, typedFence, fenceTyping, Prec.highest(keymap.of([{ key: "Enter", run: typedFenceEnter }, { key: "Enter", run: padEnter }]))];
