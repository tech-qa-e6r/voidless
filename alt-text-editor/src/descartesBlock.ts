// The Descartes square in the editor (the format: descartes.ts). The block's lines are
// drawn as one square — the four questions, their answers with ratings, the sums and
// which way it leans — and edited in a window (DescartesModal.tsx), opened by a click:
// typing in a 2D layout inside CodeMirror isn't possible (its widgets are leaves), and
// the window is the alarm's proven way. Like a table, the block is atomic: the caret
// steps over it, a deletion can't eat into it, a keystroke at its edge starts a line of
// its own instead of gluing onto a marker.

import { Annotation, ChangeSet, EditorSelection, EditorState, Prec, StateEffect, StateField, Transaction, type ChangeDesc, type Extension, type Range, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { foldService, syntaxTree } from "@codemirror/language";
import { invertedEffects, isolateHistory, undo } from "@codemirror/commands";
import { DESCARTES_FOOT, DESCARTES_HEAD, findDescartes, parseDescartes, scoreSquare, serializeDescartes, type DescartesLabels, type DescartesSquare } from "./descartes";
import { t } from "./i18n";
import { isTableBoundaryDelete } from "./livePreview";
import { atomicLineBlocks } from "./lineOps";
import { changedSlice } from "./editorUtils";
import { embedRanges } from "./plugins/markdownBlocks";
import "./descartes.css";

/** The words a square is written with — the UI's language (never at module level). */
export function descartesLabels(): DescartesLabels {
  return {
    decision: t("Decision:"),
    titles: [t("What will happen if I do it?"), t("What will happen if I don't?"), t("What won't happen if I do it?"), t("What won't happen if I don't?")],
    result: t("Result:"),
    pro: t("for"),
    con: t("against"),
    verdicts: { doIt: t("do it"), leave: t("leave it as it is"), draw: t("a draw") },
  };
}

/** What each question is after — under an empty one, and as its field's placeholder. */
export function descartesHints(): [string, string, string, string] {
  return [
    t("What doing it brings — your motivation"),
    t("What things as they are keep — what you have now"),
    t("What doing it takes away — what you'd lose"),
    t("What not doing it costs — the chances you'd miss"),
  ];
}

/** For (1, 4) or against (2, 3): how each question counts. */
export const PRO_QUADRANTS = [true, false, false, true] as const;

export interface DescartesBlock { from: number; to: number }

const scan = (doc: Text): DescartesBlock[] =>
  findDescartes((n) => doc.line(n).text, doc.lines).map((b) => ({ from: doc.line(b.head).from, to: doc.line(b.foot).to }));

/** Could this change make or unmake a square — a marker line, or a code fence that hid
 *  one, typed, pasted or taken out? (The lines it touched, before and after.) */
function touchesMarkers(tr: Transaction): boolean {
  let hit = false;
  const near = (doc: Text, from: number, to: number) => doc.sliceString(doc.lineAt(from).from, doc.lineAt(to).to);
  tr.changes.iterChanges((fromA, toA, fromB, toB) => {
    if (hit) return;
    const text = near(tr.startState.doc, fromA, toA) + "\n" + near(tr.newDoc, fromB, toB);
    hit = text.includes("descartes") || text.includes("```") || text.includes("~~~");
  });
  return hit;
}

const blocksField = StateField.define<DescartesBlock[]>({
  create: (state) => scan(state.doc),
  // A note with no square isn't scanned whole on every keystroke — only when a change
  // could make one (a 20,000-line note slowed down for squares it didn't have).
  update: (value, tr) => (!tr.docChanged || (!value.length && !touchesMarkers(tr)) ? value : scan(tr.newDoc)),
});

/** The squares of a note, by position. */
export const descartesBlocks = (state: EditorState): DescartesBlock[] => state.field(blocksField, false) ?? [];

/** The square `pos` is in (its marker lines included) — a halving search, they're sorted. */
function squareAt(blocks: readonly DescartesBlock[], pos: number): DescartesBlock | null {
  let lo = 0, hi = blocks.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1, b = blocks[mid];
    if (pos < b.from) hi = mid - 1;
    else if (pos > b.to) lo = mid + 1;
    else return b;
  }
  return null;
}

/** The square in a block's text (markers included). */
export function squareOf(raw: string): DescartesSquare {
  return parseDescartes(raw.split("\n").slice(1, -1), descartesLabels());
}

// ── Opening the window ───────────────────────────────────────────────────────

/** Which part of the square a click was on: the decision, or a question (0–3). */
export type DescartesFocus = "decision" | 0 | 1 | 2 | 3;
const editRegistry = new WeakMap<EditorView, (block: DescartesBlock, focus: DescartesFocus) => void>();

/** EditorPane hands the editor the callback that opens the window for a block. */
export function registerDescartesEdit(view: EditorView, fn: (block: DescartesBlock, focus: DescartesFocus) => void): void {
  editRegistry.set(view, fn);
}

function openAt(view: EditorView, dom: HTMLElement, focus: DescartesFocus) {
  // Where the block is now — positions move with every edit above it.
  let pos: number;
  try { pos = view.posAtDOM(dom); } catch { return; }
  const block = descartesBlocks(view.state).find((b) => b.from <= pos && pos <= b.to);
  if (block) editRegistry.get(view)?.(block, focus);
}

// ── Drawing ──────────────────────────────────────────────────────────────────

class SquareWidget extends WidgetType {
  constructor(readonly raw: string, readonly hit: boolean) { super(); }
  eq(other: SquareWidget) { return other.raw === this.raw && other.hit === this.hit; }
  // Lit or let go by ⌘F: the same square — only its class changes.
  updateDOM(dom: HTMLElement, _view: EditorView, from: this) {
    if (from.raw !== this.raw) return false;
    dom.classList.toggle("cm-descartes--hit", this.hit);
    return true;
  }

  toDOM(view: EditorView): HTMLElement {
    const sq = squareOf(this.raw);
    const { sums, pro, con, verdict } = scoreSquare(sq);
    const hints = descartesHints();
    const el = (tag: string, cls: string, text?: string) => {
      const e = document.createElement(tag);
      e.className = cls;
      if (text !== undefined) e.textContent = text;
      return e;
    };
    const wrap = el("div", this.hit ? "cm-descartes cm-descartes--hit" : "cm-descartes");
    wrap.title = t("Click to edit");
    const opener = (focus: DescartesFocus) => (e: MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      openAt(view, wrap, focus);
    };

    const head = wrap.appendChild(el("div", "cm-descartes-head"));
    head.appendChild(el("span", "cm-descartes-kind", t("Descartes square")));
    head.appendChild(el("span", `cm-descartes-decision${sq.decision ? "" : " cm-descartes-dim"}`, sq.decision || t("Name the decision")));
    head.addEventListener("mousedown", opener("decision"));

    const grid = wrap.appendChild(el("div", "cm-descartes-grid"));
    sq.titles.forEach((title, q) => {
      const cell = grid.appendChild(el("div", `cm-descartes-q cm-descartes-q--${PRO_QUADRANTS[q] ? "pro" : "con"}`));
      const top = cell.appendChild(el("div", "cm-descartes-q-head"));
      top.appendChild(el("span", "cm-descartes-q-title", `${q + 1}. ${title}`));
      top.appendChild(el("span", "cm-descartes-q-sum", sums[q] ? String(sums[q]) : ""));
      const items = sq.items[q];
      if (!items.length) cell.appendChild(el("div", "cm-descartes-dim cm-descartes-hint", hints[q]));
      for (const item of items) {
        const row = cell.appendChild(el("div", "cm-descartes-item"));
        row.appendChild(el("span", "cm-descartes-item-text", item.text));
        row.appendChild(el("span", `cm-descartes-score${item.score ? "" : " cm-descartes-dim"}`, item.score ? String(item.score) : "–"));
      }
      cell.addEventListener("mousedown", opener(q as DescartesFocus));
    });

    const foot = wrap.appendChild(el("div", "cm-descartes-foot"));
    foot.addEventListener("mousedown", opener("decision"));
    if (!verdict) {
      foot.appendChild(el("span", "cm-descartes-dim", t("Rate the answers 1–10 — the sums and the verdict appear here")));
      return wrap;
    }
    foot.appendChild(el("span", "cm-descartes-tally cm-descartes-tally--pro", `${t("For")} ${pro}`));
    const bar = foot.appendChild(el("span", "cm-descartes-bar"));
    const fill = bar.appendChild(el("span", "cm-descartes-bar-pro"));
    fill.style.width = `${Math.round((pro / (pro + con)) * 100)}%`;
    foot.appendChild(el("span", "cm-descartes-tally cm-descartes-tally--con", `${t("Against")} ${con}`));
    const words = { doIt: t("Do it"), leave: t("Leave it as it is"), draw: t("A draw") };
    foot.appendChild(el("span", `cm-descartes-verdict cm-descartes-verdict--${verdict}`, words[verdict]));
    return wrap;
  }

  // The window edits it: a click must not put the caret into the hidden lines.
  ignoreEvent() { return true; }
}

/** The square lit for ⌘F (its start), or none. Kept in the state, not put on the
 *  widget's DOM: a square scrolled to wasn't drawn yet (and is drawn anew as it scrolls
 *  in and out), so the one ⌘F went to never lit. Follows edits; one that takes the
 *  square away lets it go — the square after it, now starting where it started, isn't
 *  lit in its place (it's lit only while its edges are still the lit one's). */
const litEffect = StateEffect.define<number | null>();
const litField = StateField.define<number | null>({
  create: () => null,
  update(lit, tr) {
    for (const e of tr.effects) if (e.is(litEffect)) return e.value;
    if (lit === null || !tr.docChanged) return lit;
    const was = squareAt(descartesBlocks(tr.startState), lit);
    if (!was || was.from !== lit) return null;
    const from = tr.changes.mapPos(was.from, 1), to = tr.changes.mapPos(was.to, -1);
    return descartesBlocks(tr.state).some((b) => b.from === from && b.to === to) ? from : null;
  },
});

const decoField = StateField.define<DecorationSet>({
  create: (state) => build(state),
  update: (deco, tr) => (tr.docChanged || tr.state.field(litField) !== tr.startState.field(litField) ? build(tr.state) : deco),
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((view) => view.state.field(f))],
});

function build(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const lit = state.field(litField);
  for (const b of descartesBlocks(state)) {
    decos.push(Decoration.replace({ block: true, widget: new SquareWidget(state.doc.sliceString(b.from, b.to), b.from === lit) }).range(b.from, b.to));
  }
  return Decoration.set(decos);
}

// ── Guards (as a table's) ────────────────────────────────────────────────────

/** `tr` without the edits `bad` picks. With several carets only the edits of a caret that
 *  made one are left out (a wrap's two brackets go together) and the other carets edit
 *  on — one caret by a square made the whole keystroke bounce for all of them. With one
 *  caret, a move (taken from one spot, put in another) or an edit no caret made: nothing
 *  happens. */
function dropEdits(tr: Transaction, bad: (fromA: number, toA: number, inserted: Text) => boolean): TransactionSpec | readonly TransactionSpec[] {
  const edits: { fromA: number; toA: number; fromB: number; toB: number; bad: boolean }[] = [];
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => { edits.push({ fromA, toA, fromB, toB, bad: bad(fromA, toA, inserted) }); });
  if (!edits.some((e) => e.bad)) return tr;
  const ranges = tr.startState.selection.ranges;
  if (ranges.length < 2 || tr.isUserEvent("move")) return [];
  const owner = (e: { fromA: number; toA: number }) => ranges.findIndex((r) => e.fromA <= r.to && e.toA >= r.from);
  const spoilt = new Set<number>();
  for (const e of edits) {
    if (!e.bad) continue;
    const i = owner(e);
    if (i < 0) return [];
    spoilt.add(i);
  }
  const undone = edits.filter((e) => spoilt.has(owner(e)));
  if (undone.length === edits.length) return [];
  // Taken back in the same transaction, so it stays one ⌘Z step carrying all it carried;
  // those carets stay where they were.
  const revert = ChangeSet.of(undone.map((e) => ({ from: e.fromB, to: e.toB, insert: tr.startState.doc.sliceString(e.fromA, e.toA) })), tr.newDoc.length);
  return [tr, { changes: revert, selection: tr.newSelection.map(revert, 1), sequential: true }];
}

/** Which of a square's marker lines a change (`fromA`–`toA` before it, `inserted` put in)
 *  leaves sharing its line with other text: the head, with something right before it, or
 *  the foot, with something right after it. */
function gluedMarker(doc: Text, b: DescartesBlock, fromA: number, toA: number, inserted: Text): "head" | "foot" | null {
  const beforeHead = toA === b.from && fromA <= b.from ? (inserted.length ? inserted.sliceString(inserted.length - 1) : fromA > 0 ? doc.sliceString(fromA - 1, fromA) : "\n") : "\n";
  if (beforeHead !== "\n") return "head";
  const afterFoot = fromA === b.to && toA >= b.to ? (inserted.length ? inserted.sliceString(0, 1) : toA < doc.length ? doc.sliceString(toA, toA + 1) : "\n") : "\n";
  return afterFoot !== "\n" ? "foot" : null;
}

/** A deletion that eats into a square, or glues a line onto one of its marker lines, is
 *  dropped — the whole square selected and deleted goes, as anything else. So is the line
 *  under a square ending the note (lineAfter's): taken, it came straight back outside
 *  ⌘Z — ⌫ there seemed to do nothing, and ⌘Z then added blank lines. */
const deleteGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("delete")) return tr;
  const blocks = descartesBlocks(tr.startState);
  if (!blocks.length) return tr;
  const doc = tr.startState.doc, last = blocks[blocks.length - 1];
  const lineAt = (pos: number) => doc.lineAt(pos);
  return dropEdits(tr, (fromA, toA, inserted) => !inserted.length
    && (isTableBoundaryDelete(blocks, fromA, toA, lineAt) || (fromA === last.to && toA === last.to + 1 && toA === doc.length)));
});

/** Typed or pasted right at a square's edge — over a selection ending there too: on a
 *  line of its own (after its foot, or above its head). On the marker line it broke the
 *  square open into raw text. */
const edgeInsert = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input") || tr.isUserEvent("input.type.compose")) return tr;
  const changes: { fromA: number; toA: number; inserted: Text }[] = [];
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => changes.push({ fromA, toA, inserted }));
  if (changes.length !== 1) return tr;
  const { fromA, toA, inserted } = changes[0];
  for (const b of descartesBlocks(tr.startState)) {
    const glued = gluedMarker(tr.startState.doc, b, fromA, toA, inserted);
    if (!glued) continue;
    const text = inserted.toString();
    return glued === "head"
      ? { changes: { from: fromA, to: toA, insert: `${text}\n` }, selection: { anchor: fromA + text.length }, scrollIntoView: true, userEvent: tr.annotation(Transaction.userEvent) }
      : { changes: { from: fromA, to: toA, insert: `\n${text}` }, selection: { anchor: fromA + 1 + text.length }, scrollIntoView: true, userEvent: tr.annotation(Transaction.userEvent) };
  }
  return tr;
});

/** Whatever else would leave a square changed inside, or a marker line sharing its line
 *  with other text (a drop with two changes, a replace into it), doesn't happen — unless
 *  the whole square is taken (selected and replaced, moved, or by its window). */
const integrityGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
  const blocks = descartesBlocks(tr.startState);
  if (!blocks.length) return tr;
  const doc = tr.startState.doc;
  return dropEdits(tr, (fromA, toA, inserted) => blocks.some((b) => !(fromA <= b.from && toA >= b.to)
    && ((fromA < b.to && toA > b.from) || gluedMarker(doc, b, fromA, toA, inserted) !== null)));
});

/** The caret never rests in a square's hidden lines (code put it there): to its end. Of
 *  several carets (⌘D, ⌘⇧L) the ones that landed there drop out, and the rest stay. */
const caretOut = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection) return tr;
  const blocks = descartesBlocks(tr.state);
  if (!blocks.length) return tr;
  const inside = (pos: number) => blocks.find((b) => b.from < pos && pos < b.to);
  const sel = tr.selection;
  if (sel.ranges.length > 1) {
    const kept = sel.ranges.filter((r) => !inside(r.head) && !inside(r.anchor));
    if (kept.length === sel.ranges.length) return tr;
    const main = kept.indexOf(sel.main);
    if (kept.length) return [tr, { selection: EditorSelection.create(kept, main < 0 ? kept.length - 1 : main), sequential: true }];
  }
  const square = inside(sel.main.head);
  return square ? [tr, { selection: { anchor: square.to }, sequential: true }] : tr;
});

const headingLevel = (name: string): number | null => {
  const m = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
  return m ? Number(m[1]) : null;
};

/** A heading's section, folded, runs to the next heading of its rank outside a square:
 *  the square's own "###" questions ended a "###" section above it halfway through the
 *  square — half of it folded, and ⌘⌫ on the heading took the square along. Read off the
 *  syntax tree as markdown's own heading folding reads it (a scan of the lines took "#"
 *  lines in code or comments for headings, missed indented ones, folded away the blank
 *  lines under the section, and walked the note on every keystroke). Only for a section
 *  with a square in it — elsewhere markdown's fold is the same. Ahead of markdown's own
 *  (the first service with an answer wins). */
const headingFold = Prec.high(foldService.of((state, lineStart, lineEnd) => {
  const blocks = descartesBlocks(state);
  // Below the last square, or in one: nothing to walk.
  if (!blocks.length || blocks[blocks.length - 1].from < lineStart || squareAt(blocks, lineStart)) return null;
  const inner = syntaxTree(state).resolveInner(lineEnd, -1);
  for (let node: typeof inner | null = inner; node && node.from >= lineStart; node = node.parent) {
    const level = headingLevel(node.name);
    if (level === null) continue;
    let last = node, square = false;
    for (let next = node.nextSibling; next; next = next.nextSibling) {
      if (squareAt(blocks, next.from)) square = true;
      else {
        const rank = headingLevel(next.name);
        if (rank !== null && rank <= level) break;
      }
      last = next;
    }
    if (!square) return null;
    // A tree not parsed that far yet stops inside a square: it goes whole.
    let end = squareAt(blocks, last.to)?.to ?? last.to;
    // Blank lines under the section stay out: folded, text typed below it went onto the
    // heading's line.
    while (end > lineEnd && !state.doc.lineAt(end).text.trim()) end = state.doc.lineAt(end).from - 1;
    return end > lineEnd ? { from: lineEnd, to: end } : null;
  }
  return null;
}));

/** A square ending the note gets a line after it: with none, typing "after" it went to
 *  the start of the line above it (the browser's caret sits in a real line), and a note
 *  holding only a square took no typing at all. Put in by the very transaction that leaves
 *  the square last: a load stays a load (put in a moment later, on its own, it was an edit
 *  to save — opening such a note rewrote it), an edit takes it into its own ⌘Z step (put
 *  in outside history, ⌘Z then added blank lines). The last filter of all (filters run
 *  from the highest precedence last): run before a table's edge fix-up, a square pasted
 *  right after a table ending the note was moved onto a line of its own after this had
 *  looked — and kept no line after it. */
const lineAfter = Prec.highest(EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  const doc = tr.newDoc;
  if (!doc.line(doc.lines).text.startsWith(DESCARTES_FOOT)) return tr;
  const blocks = descartesBlocks(tr.state);
  const last = blocks[blocks.length - 1];
  if (!last || last.to !== doc.length) return tr;
  const sel = tr.newSelection;
  const caretAtIt = sel.ranges.length === 1 && sel.main.empty && sel.main.head === last.to;
  return [tr, { changes: { from: doc.length, insert: "\n" }, ...(caretAtIt ? { selection: { anchor: last.to + 1 } } : {}), sequential: true }];
}));

/** `text` as the editor holds it: a square ending it gets its line after (lineAfter). Text
 *  from outside (a sync, an automation, a card moved on a board) is diffed with the
 *  editor's this way: a file ending right at a square (Obsidian, a template) had no line
 *  the editor's did, so the diff ran from the first change to the note's end — folds
 *  lost, the caret thrown into the YAML. Pure — see tests. */
export function padDescartesEnd(text: string): string {
  if (!text.slice(text.lastIndexOf("\n") + 1).startsWith(DESCARTES_FOOT)) return text;
  const lines = text.split(/\r\n?|\n/);
  const last = findDescartes((n) => lines[n - 1], lines.length).pop();
  return last && last.foot === lines.length ? `${text}\n` : text;
}

// ── The window's ⌘Z step ─────────────────────────────────────────────────────

/** An open window's session: where its square is — followed through every change since
 *  it opened, so the write finds that very square (by its place it was once found by its
 *  text, and of two alike — two fresh ones — the first was taken, the window's edit written
 *  into the wrong one, once text above them changed) —, how many ⌘Z steps its background
 *  saves made (EditorPane's landDescartes, a step apiece), and whether nothing else made
 *  one since it opened. Kept here, where every transaction passes: ⌘Z's depth said it
 *  wrongly once the history was trimmed at its cap. */
interface Session { at: DescartesBlock; steps: number; clean: boolean }
const sessionEffect = StateEffect.define<Session>();
/** A background save of the open window's square. */
const landMark = Annotation.define<boolean>();

/** A square's range through a change: text put in at its edges stays out. Taken away
 *  whole, it ends empty; run over by a change with text of its own (the edges inside it),
 *  it ends turned inside out — the change's new text, `to` to `from`. */
const mapSquare = (changes: ChangeDesc, b: DescartesBlock): DescartesBlock => ({ from: changes.mapPos(b.from, 1), to: changes.mapPos(b.to, -1) });

const sessionField = StateField.define<Session | null>({
  create: () => null,
  update(s, tr) {
    for (const e of tr.effects) if (e.is(sessionEffect)) return e.value;
    if (!s || !tr.docChanged) return s;
    const at = mapSquare(tr.changes, s.at);
    if (tr.annotation(landMark)) return { at, steps: s.steps + 1, clean: s.clean };
    // Text from outside (a load, a sync, the other pane) makes no step.
    return { at, steps: s.steps, clean: s.clean && tr.annotation(Transaction.addToHistory) === false };
  },
});

/** Where the open window's square is in `state` — `block` with no window open. */
const windowAt = (state: EditorState, block: DescartesBlock): DescartesBlock => state.field(sessionField, false)?.at ?? block;

/** The window opens on `block` (or goes on from text an outside change put in its
 *  square): what background saves write from now on is folded into its one ⌘Z step when
 *  it closes. */
export function startDescartesSession(view: EditorView, block: DescartesBlock): void {
  view.dispatch({ effects: sessionEffect.of({ at: block, steps: 0, clean: true }) });
}

/** Rides on the ⌘Z step before a window that closed as it opened (writeDescartes): an
 *  effect with nothing to do, kept by ⌘Z and ⌘⇧Z along with that step. */
const quietStep = StateEffect.define<null>();
const quietInverted = invertedEffects.of((tr) => (tr.effects.some((e) => e.is(quietStep)) ? [quietStep.of(null)] : []));

// CodeMirror runs transaction filters last-registered first: the edge fix-up, then the
// integrity check (of the fixed-up change), then the delete guard, the caret, and — the
// last of all the editor's, by its precedence — the line after a square ending the note.
export const descartesExtension: Extension = [
  blocksField, litField, decoField, sessionField, quietInverted, lineAfter, caretOut, deleteGuard, integrityGuard, edgeInsert,
  atomicLineBlocks.of(descartesBlocks), headingFold,
];

/** ⌘F: a match inside a square lights the square (the caret can't go in) — EditorPane
 *  keeps the match as the selection's stand-in, as for a table's cell. Null: none there,
 *  and any square lit before goes dark. */
export function markDescartesHit(view: EditorView, at: number | null): DescartesBlock | null {
  const block = at === null ? null : descartesBlocks(view.state).find((b) => b.from <= at && at < b.to) ?? null;
  const lit = block ? block.from : null, now = view.state.field(litField, false);
  if (now !== undefined && now !== lit) view.dispatch({ effects: litEffect.of(lit) });
  return block;
}

// ── Inserting ────────────────────────────────────────────────────────────────

/** A new, empty square at the caret — kept apart from text around it by a blank line —
 *  and its window opened on the decision. */
export function insertDescartes(view: EditorView): void {
  const { state } = view;
  const { from, to } = state.selection.main;
  const first = state.doc.lineAt(from), last = state.doc.lineAt(to);
  const before = first.text.slice(0, from - first.from), after = last.text.slice(to - last.from);
  const above = first.number > 1 ? state.doc.line(first.number - 1).text : "";
  const labels = descartesLabels();
  const block = serializeDescartes(parseDescartes([], labels), labels);
  const lead = before.trim() ? "\n\n" : above.trim() ? "\n" : "";
  const insert = `${lead}${block}\n${after.trim() ? "\n" : ""}`;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + lead.length + block.length + 1 },
    userEvent: "input",
    scrollIntoView: true,
  });
  const start = from + lead.length;
  editRegistry.get(view)?.({ from: start, to: start + block.length }, "decision");
}

const sameSquare = (sq: DescartesSquare, raw: string) => JSON.stringify(sq) === JSON.stringify(squareOf(raw));

/** The square at `near` (its range followed through changes, mapSquare), if its text is
 *  still `raw` — none when it reads otherwise (a sync changed it) or a change took it
 *  away: an identical square elsewhere (two fresh ones are) isn't it. By its text alone —
 *  the first that reads `raw` in the text of a change that ran over the whole of it — only
 *  when there's no telling where it went; one out of that text isn't it either (the
 *  window's square taken away by a sync, Done wrote into an identical one above). */
function findSquare(state: EditorState, raw: string, near: DescartesBlock): DescartesBlock | undefined {
  const doc = state.doc, blocks = descartesBlocks(state);
  const reads = (b: DescartesBlock) => doc.sliceString(b.from, b.to) === raw;
  if (near.from < near.to) return blocks.find((b) => b.from < near.to && b.to > near.from && reads(b));
  if (near.from === near.to) return undefined;
  return blocks.find((b) => b.from >= near.to && b.to <= near.from && reads(b));
}

/** `text` written over the square `target` (null: the square taken out) — tried on
 *  `state`, not dispatched. With the square's block after it; null when the editor's
 *  guards turn it down. */
function plannedWrite(state: EditorState, target: DescartesBlock, text: string | null, annotations: TransactionSpec["annotations"]): { tr: Transaction; block: DescartesBlock } | null {
  // Not a "delete" event: a table's guard would take a removal for one eating into the table.
  const spec = { userEvent: "input.descartes", annotations };
  if (text !== null) {
    const tr = state.update({ changes: { from: target.from, to: target.to, insert: text }, ...spec });
    const made = tr.docChanged && tr.newDoc.sliceString(target.from, target.from + text.length) === text;
    return made ? { tr, block: { from: target.from, to: target.from + text.length } } : null;
  }
  // Removed with a line break, so no empty line is left behind — the one above it when
  // text follows right below (a table there refused to lose the line above its head),
  // else the one below. A guard against both (a callout's mark right above and below):
  // just its lines go, an empty line is left.
  const doc = state.doc, count = descartesBlocks(state).length;
  const below = { from: target.from, to: Math.min(target.to + 1, doc.length) };
  const textBelow = target.to < doc.length && doc.lineAt(target.to + 1).length > 0;
  const ranges = textBelow && target.from > 0 ? [{ from: target.from - 1, to: target.to }, below, target] : [below, target];
  for (const range of ranges) {
    const tr = state.update({ changes: range, selection: { anchor: range.from }, ...spec });
    if (tr.docChanged && descartesBlocks(tr.state).length === count - 1) return { tr, block: { from: range.from, to: range.from } };
  }
  return null;
}

/** The open window's background saves taken back — tried on `state`, nothing dispatched:
 *  the transactions, what they changed, the state after them, the square there and its
 *  text then. Null when there's nothing to take back or it can't be done cleanly:
 *  something else made a ⌘Z step since the window opened, a step taken back changes
 *  anything but the square (and the line a save gave it after, ending the note, or a
 *  callout ending it — calloutPad) — an outside change over the whole square mapped a
 *  save's step away, and the one below it, the user's own, came up in its place — or the
 *  square isn't there whole after it. */
function foldLands(state: EditorState, target: DescartesBlock) {
  const session = state.field(sessionField, false);
  if (!session?.clean || !session.steps) return null;
  const undos: Transaction[] = [];
  let at = state;
  for (let i = 0; i < session.steps; i++) {
    if (!undo({ state: at, dispatch: (tr) => { undos.push(tr); at = tr.state; } })) return null;
  }
  const changes = undos.reduce((c, tr) => c.compose(tr.changes), ChangeSet.empty(state.doc.length));
  const end = state.doc.length;
  /** The note's last line break, put in or taken out at its very end. */
  const endBreak = (fromA: number, toA: number, inserted: Text) => toA === end
    && (fromA === toA ? inserted.toString() === "\n" : fromA === end - 1 && !inserted.length && state.doc.sliceString(fromA, toA) === "\n");
  let outside = false;
  changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if ((fromA < target.from || toA > target.to + 1) && !endBreak(fromA, toA, inserted)) outside = true;
  });
  const from = changes.mapPos(target.from, -1);
  const block = descartesBlocks(at).find((b) => b.from === from);
  return outside || !block ? null : { undos, changes, state: at, block, orig: at.doc.sliceString(block.from, block.to) };
}

/** Writes an edited square over the block it came from (`raw` — its text when the window
 *  opened, or when a background save last wrote it; found again if text above it moved
 *  it). `land`: a background save, the window staying open. Else the window closes, in
 *  one ⌘Z step: those saves' steps are taken back first — tried on a copy before anything
 *  is dispatched, so it all happens or none of it does. (Out of the history, a land was
 *  mapped over the step before it — the square's insertion, the window before — and ⌘Z
 *  of that one left the square, or put in a second.) The block as it stands now — null
 *  when it's gone, or the editor's guards turned the write down (the note left as is). */
export function writeDescartes(view: EditorView, block: DescartesBlock, raw: string, sq: DescartesSquare | null, land = false): DescartesBlock | null {
  const state = view.state;
  const target = findSquare(state, raw, windowAt(state, block));
  if (!target) return null;
  // Each a ⌘Z event of its own: an edit made right before or after it (an anchor put in
  // by code, typing after Done) joined it, and was taken back with it.
  const annotations = land ? [landMark.of(true), isolateHistory.of("full")] : isolateHistory.of("full");
  const text = sq && serializeDescartes(sq, descartesLabels());
  const fold = land ? null : foldLands(state, target);
  // A step taken back puts the caret where it was then and scrolls to it — the note
  // jumped away from the square: the caret and the scroll stay as they are.
  const settle = (from: EditorState, net: ChangeSet) => {
    const scroll = view.scrollSnapshot().map(net);
    return from.update({
      ...(sq ? { selection: state.selection.map(net) } : {}),
      effects: scroll ? [scroll] : [],
      annotations: Transaction.addToHistory.of(false),
    });
  };
  if (fold && sq && sameSquare(sq, fold.orig)) {
    // Back as it opened: the saves' steps taken back, nothing written after them. Written
    // back as a step of its own, the first ⌘Z brought the erased answers back (and saved
    // them); left at that, ⌘⇧Z did. So their redo is let go — by an empty edit joined to
    // the step before the window (an IME's composition joins whatever it follows): ⌘Z
    // goes straight on to that step, ⌘⇧Z has nothing. With no step before it, it's a step
    // of its own that changes nothing. (The settling after it puts back to sleep the "/"
    // menu an IME's edit wakes.)
    const forget = fold.state.update({ effects: quietStep.of(null), userEvent: "input.type.compose", annotations: isolateHistory.of("full") });
    view.dispatch([...fold.undos, forget, settle(forget.state, fold.changes)]);
    return fold.block;
  }
  const folded = fold && plannedWrite(fold.state, fold.block, text, annotations);
  if (fold && folded) {
    view.dispatch([...fold.undos, folded.tr, settle(folded.tr.state, fold.changes.compose(folded.tr.changes))]);
    return folded.block;
  }
  // Opened and closed without a change: the note is left as it is (it was rewritten in
  // our spelling — a square edited in Obsidian changed by merely looking at it).
  if (sq && (sameSquare(sq, raw) || text === raw)) return target;
  const planned = plannedWrite(state, target, text, annotations);
  if (!planned) return null;
  view.dispatch(planned.tr);
  return planned.block;
}

/** Where the open window's square is after an outside change `tr` (a sync, an automation
 *  rewriting its links after a move, the other pane), and its text now — `raw` its text
 *  before, `block` where it was (with the window open, its session knows). Null when it's
 *  gone: taken away (the next one, now where it started, isn't it), its markers broken, or
 *  run over by a change with text of its own (a sync, links rewritten above and below it)
 *  with no square in that text to be it — as many squares as before: the one at its place
 *  among them; else only one reading as it did. Never one just for being the only square
 *  left there: the window's square taken away and the next one changed, the window's
 *  typing was written over that one. */
export function squareAfter(tr: Transaction, block: DescartesBlock, raw: string): { block: DescartesBlock; raw: string } | null {
  const was = findSquare(tr.startState, raw, windowAt(tr.startState, block));
  if (!was) return null;
  const near = mapSquare(tr.changes, was), doc = tr.state.doc, blocks = descartesBlocks(tr.state);
  let now: DescartesBlock | undefined;
  if (near.from < near.to) now = blocks.find((b) => b.from < near.to && b.to > near.from);
  else if (near.from > near.to) {
    const inside = (b: DescartesBlock) => b.from >= near.to && b.to <= near.from;
    const before = descartesBlocks(tr.startState);
    if (before.length === blocks.length) {
      const same = blocks[before.indexOf(was)];
      if (inside(same)) now = same;
    } else now = blocks.find((b) => inside(b) && doc.sliceString(b.from, b.to) === raw);
  }
  return now ? { block: now, raw: doc.sliceString(now.from, now.to) } : null;
}

/** A square's lines as we write them, without the result line (worked out anew). */
function bodyLines(sq: DescartesSquare): string[] {
  const lines = serializeDescartes(sq, descartesLabels()).split("\n");
  return scoreSquare(sq).verdict ? [...lines.slice(0, -3), lines[lines.length - 1]] : lines;
}

/** Where `part` stands in `lines`, from `from` on; -1 when it doesn't. */
function linesAt(lines: readonly string[], part: readonly string[], from = 0): number {
  for (let i = from; i + part.length <= lines.length; i++) if (part.every((l, k) => lines[i + k] === l)) return i;
  return -1;
}

/** `live` — the window's square, typed in since its last save — with what an outside
 *  change did to the note's square (`before` → `after`: an automation rewrote a link in
 *  it) done to it as well: the lines that change took out put back as it left them, where
 *  the window still has them as they were (a line it added goes after the one it followed).
 *  Null when the window has them otherwise (typed over there too), or more than once. Pure
 *  — see tests. */
export function replaySquare(before: string, after: string, live: DescartesSquare): DescartesSquare | null {
  const a = bodyLines(squareOf(before)), b = bodyLines(squareOf(after)), mine = bodyLines(live);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let ea = a.length, eb = b.length;
  while (ea > p && eb > p && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  if (p === ea && p === eb) return live; // only its spelling or its result line
  // (Both open on the head marker, so a line added has a line before it.)
  const old = ea > p ? a.slice(p, ea) : a.slice(p - 1, p), kept = ea > p ? 0 : 1;
  const at = linesAt(mine, old);
  if (at < 0 || linesAt(mine, old, at + 1) >= 0) return null;
  return squareOf([...mine.slice(0, at + kept), ...b.slice(p, eb), ...mine.slice(at + old.length)].join("\n"));
}

/** What the open window does about an outside change `tr` it lets into its note — `block`
 *  and `raw` its square's place and text before it, `live` what the window holds. Null:
 *  nothing (its square reads as it did and the session followed it there, or it's gone —
 *  the write then finds none and says so). Else its square's new place and text (EditorPane
 *  starts the session anew there: the saves' steps before it can't be folded over a change
 *  to the square) and what the window shows from now on — `reseed`: the new text when
 *  nothing was typed in the window since its last save, the typing with the change
 *  replayed on it (else Done wrote the window's old text over it: an automation's link
 *  rewrite after a move undone, the link broken); `clobbers`: it can't be replayed (typed
 *  over in the window too) — the window keeps its own text, and its write says it replaced
 *  a change from outside. Pure — see tests. */
export function followOutside(tr: Transaction, block: DescartesBlock, raw: string, live: DescartesSquare | null):
  { block: DescartesBlock; raw: string; reseed?: DescartesSquare; clobbers?: boolean } | null {
  const now = squareAfter(tr, block, raw);
  if (!now) return null;
  if (now.raw === raw) {
    const at = windowAt(tr.state, block);
    return at.from < now.block.to && at.to > now.block.from ? null : now;
  }
  if (!live || sameSquare(live, raw)) return { ...now, reseed: squareOf(now.raw) };
  const replayed = replaySquare(raw, now.raw, live);
  if (!replayed) return { ...now, clobbers: true };
  return JSON.stringify(replayed) === JSON.stringify(live) ? now : { ...now, reseed: replayed };
}

/** Text from outside (a sync, an automation, the other pane) as the changes that make it
 *  out of the note: the changed slice, cut around every square in it that it leaves as it
 *  was. One slice over such a square (lines changed above and below it) mapped the ⌘Z steps
 *  on it — a window's, its saves' — into bare insertions: ⌘Z then glued a copy of the old
 *  square onto the line below. The same for an embedded block (embedRanges): spanned, its
 *  drawing remounted. Pure — see tests. */
export function outsideChanges(state: EditorState, next: string): { from: number; to: number; insert: string }[] {
  const prev = state.doc.toString(), slice = changedSlice(prev, next);
  const out: { from: number; to: number; insert: string }[] = [];
  const piece = (from: number, to: number, insert: string) => {
    const s = changedSlice(prev.slice(from, to), insert);
    if (s.from < s.to || s.insert) out.push({ from: from + s.from, to: from + s.to, insert: s.insert });
  };
  let from = slice.from, at = 0;
  const kept = [...descartesBlocks(state), ...embedRanges(state, slice.from, slice.to)].sort((a, b) => a.from - b.from);
  for (const b of kept) {
    if (b.from < from || b.to > slice.to) continue;
    const i = slice.insert.indexOf(prev.slice(b.from, b.to), at);
    if (i < 0) continue;
    piece(from, b.from, slice.insert.slice(at, i));
    from = b.to;
    at = i + (b.to - b.from);
  }
  piece(from, slice.to, slice.insert.slice(at));
  return out;
}

export { DESCARTES_HEAD, DESCARTES_FOOT };
