import React, { useEffect, useRef, useState, forwardRef, useImperativeHandle, useSyncExternalStore, useMemo } from "react";
import { EditorView } from "codemirror";
import { undo, redo } from "@codemirror/commands";
import { moveLineUpKeepingFolds, moveLineDownKeepingFolds, copyLineUpKeepingFolds, copyLineDownKeepingFolds, deleteCollapsedItem } from "./lineOps";
import { keymap, ViewPlugin, Decoration, lineNumbers, lineNumberMarkers, GutterMarker, tooltips } from "@codemirror/view";
import type { ViewUpdate, DecorationSet } from "@codemirror/view";
import type { AlarmSpec } from "./alarms";
import { EditorState, Prec, Transaction, StateField, StateEffect, RangeSet, RangeSetBuilder, Compartment, type ChangeSet, type TransactionSpec } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { syntaxTree, HighlightStyle, syntaxHighlighting, foldService, foldedRanges, foldable, foldEffect, unfoldEffect } from "@codemirror/language";
import { listFoldEndLine } from "./editorUtils";
import { codeBlockInsertAt } from "./codeBlockInsert";
import { serializeEmbed } from "./vaultImages";
import { tags } from "@lezer/highlight";
import { autocompletion, completionStatus, CompletionContext, CompletionResult, Completion, type CompletionSection } from "@codemirror/autocomplete";
import { openUrl } from "@tauri-apps/plugin-opener";
import { readTextFile, stat, exists } from "@tauri-apps/plugin-fs";
import { writeTextFile, writeFile, mkdir } from "./vaultFs";
import {
  livePreviewExtensions, listIndentKeymap, toggleTasks, checkedTaskEnter, docIndentUnit, editorSearchEffect,
  searchAnnotation, markTableSearchHit, posInCode, sortTasks, withNumbering, imageContextEffect, registerTableFiles, registerVaultImages, registerAlarmEdit, registerPageLinkEdit, registerPageLinkNav, registerPageLinkExists, isNoteTarget, registerLinkMenu, registerBlockPreview, registerAnchorClick, type PageOpenMode, type LinkBlockInfo,
  registerTableColEdit, type TableColTarget, commitOpenTableCell, discardOpenTableCell, openCellLinkPoint, registerCellImagePaste, registerVaultRoot,
} from "./livePreview";
import { PluginManager } from "./plugins/PluginManager";
import { Command } from "./plugins/types";
import { flushBlockSaves, markdownBlocksExtension } from "./plugins/markdownBlocks";
import { flashLineField, flashLine, revealSpot, type Spot } from "./flashLine";
import { calloutExtension, insertCallout } from "./callouts";
import { descartesBlocks, descartesExtension, followOutside, markDescartesHit, outsideChanges, padDescartesEnd, registerDescartesEdit, squareOf, startDescartesSession, writeDescartes, type DescartesBlock, type DescartesFocus } from "./descartesBlock";
import type { DescartesSquare } from "./descartes";
import DescartesModal from "./DescartesModal";
import { fenceGuardExtension, drawnBlockKinds } from "./fenceGuard";
import { splitLinkTarget, findBlock, findHeading } from "./blockLinks";
import { codeBlockCopyExtension } from "./plugins/codeBlockCopy";
import { FrontmatterPanel, FmField } from "./FrontmatterPanel";
import { TemplateField } from "./TemplateEditor";
import { blockRefDiff, type BlockRef } from "./blockMarkCleanup";
import { ignoreFileDrop } from "./fileDropGuard";
import { skipFmGuard, programmaticLoad, fmPanelEdit, uniquePath, getFmEnd, yamlLineCount, yamlBlock, emptyBodyPad, parseFmFields, fmFieldEdit, resolveWikiLink, wikiNameAt, bracketSkipCount, slashQueryStart, SLASH_QUERY, toggleInlineMark, toggleListLines, type InlineMark } from "./editorUtils";
import { initFoldStore, foldedLinesFor, foldYamlFor, foldHeadsFor, headPrint, placeFolds, rememberFolds, retargetFolds, sameFoldList, type FoldHeads } from "./foldPersist";
import { initCaretStore, caretFor, caretOffset, rememberCaret, retargetCaret, touchNote } from "./caretPersist";
import { findMatches, nextMatch, planReplaceAll, MATCH_CAP } from "./searchOps";
import { madeAsPlanned, passingChanges, tablePipesEscaped } from "./guardedReplace";
import { isModLetter } from "./letterKey";
import { dlog } from "./debug";
import { showToast } from "./toast";
import { t, tp } from "./i18n";
import { loadRecent, recentCommandIds, rememberRun, slashOrder } from "./recentCommands";
import { isWebUrl, makeMdLink } from "./webLinks";
import { isPinned, setPinned, getPinnedSnapshot, subscribePinned, retargetPinned, forgetPinned } from "./pinnedTabs";
import { moveToGap, tabAfterClose } from "./tabOrder";
import { toCssPx } from "./uiZoom";
import { parseHtml, markdownForPaste, fitToEmptyItem, fitAround, headingWords } from "./htmlPaste";
import { setupWithoutHistory, NoteHistories, type KeptHistory } from "./noteHistory";
import { asEditorText, isNotFoundError, keepConflictCopy } from "./editorUtils";
import { noteSaves, type KeptSave } from "./noteSaves";
import { caretOutOfNewFolds, parsedToEnd, mapMarkerWindow, markerWindowStale } from "./foldGuards";
import { withColumnSelection } from "./selectionLayer";
import { clickSelection, clickCount } from "./clickSelect";
import { spellcheckExtension } from "./spellcheck";
import { noteStats, textStats } from "./textStats";

// Characters that wrap a selection instead of replacing it, mapped to the open/close
// pair they insert. Straight quotes are here too so the behaviour holds even where
// closeBrackets steps aside; the typographic quotes (macOS smart quotes) and the
// backtick are the reason this exists — CM6 pairs none of them. The markup characters
// too, as `=` does for a highlight: `*` once is italic, twice bold; `_` italic; `~` twice
// strikes through — they used to wipe the word.
const IS_MAC = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");

const WRAP_PAIRS: Record<string, [string, string]> = {
  "*": ["*", "*"],
  "_": ["_", "_"],
  "~": ["~", "~"],
  "`": ["`", "`"],
  "'": ["'", "'"],
  '"': ['"', '"'],
  "\u2018": ["\u2018", "\u2019"],
  "\u2019": ["\u2018", "\u2019"],
  "\u201c": ["\u201c", "\u201d"],
  "\u201d": ["\u201c", "\u201d"],
  "\u201e": ["\u201e", "\u201c"],
  "\u00ab": ["\u00ab", "\u00bb"],
  "\u00bb": ["\u00ab", "\u00bb"],
};

/** Whether the caret is in code or in the note's YAML — a paste there stays plain text. */
function inCodeOrYaml(view: EditorView): boolean {
  const head = view.state.selection.main.head;
  if (head < getFmEnd(view.state.doc.toString())) return true;
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(view.state).resolveInner(head, -1); n; n = n.parent) {
    if (/^(InlineCode|FencedCode|CodeBlock|CodeText)$/.test(n.name)) return true;
  }
  return false;
}

/** Whether a selection starting at `from` starts in code's text — not on a backtick, so a
 *  whole `code` span selected can still be wrapped in markup. */
const inCodeText = (state: EditorState, from: number) => posInCode(state, from) && state.sliceDoc(from, from + 1) !== "`";

/** Paste `markdown` over the selection in two steps of history: the plain text, then the
 *  Markdown in its place — ⌘Z right after the paste gives the plain text back. A list
 *  pasted on an empty list item takes the item's place. */
/** A paste of text, the way ⌘V and the menu's Paste both do it: a URL over a selected
 *  word links it; HTML from a page or a document comes in as Markdown. "plain" — the
 *  plain text is the paste (over a picture beside it); false — nothing decided here. */
function pasteText(view: EditorView, pasted: string, html: string): boolean | "plain" {
  // A URL pasted over a selected word (one line) links the word to it — `[word](url)`.
  // Pasted anywhere else it stays a plain URL.
  const sel = view.state.selection.main;
  if (!sel.empty && isWebUrl(pasted) && !inCodeOrYaml(view)) {
    const word = view.state.sliceDoc(sel.from, sel.to);
    if (word.trim() && !word.includes("\n")) {
      const link = makeMdLink(word, pasted.trim());
      view.dispatch({ changes: { from: sel.from, to: sel.to, insert: link }, selection: { anchor: sel.from + link.length }, userEvent: "input.paste" });
      return true;
    }
  }
  // Text copied from a web page, Google Docs or a chat keeps its links, bold, lists and
  // tables, as Markdown (htmlPaste.ts). It goes in as plain text first, then becomes
  // Markdown — so one ⌘Z gives the plain text back.
  if (html && view.state.selection.ranges.length === 1 && !inCodeOrYaml(view)) {
    const res = markdownForPaste(parseHtml(html), html, pasted, docIndentUnit((n) => view.state.doc.line(n).text, view.state.doc.lines));
    if (res) {
      const words = res.markdown === null ? null : headingWords(res.markdown);
      if (words !== null) return pasteWords(view, words);
      if (res.markdown === null) return headingWords(pasted) !== null ? pasteWords(view, headingWords(pasted)!) : "plain";
      pasteMarkdown(view, pasted, res.markdown);
      return true;
    }
  }
  // One heading copied ("# Plan" out of a note): its words, as text.
  const words = view.state.selection.ranges.length === 1 && !inCodeOrYaml(view) ? headingWords(pasted) : null;
  if (words !== null) return pasteWords(view, words);
  return false;
}

/** A heading pasted as its words over the selection (headingWords). */
function pasteWords(view: EditorView, words: string): true {
  const sel = view.state.selection.main;
  view.dispatch({ changes: { from: sel.from, to: sel.to, insert: words }, selection: { anchor: sel.from + words.length }, userEvent: "input.paste", scrollIntoView: true });
  return true;
}

function pasteMarkdown(view: EditorView, plain: string, markdown: string): void {
  const sel = view.state.selection.main;
  const line = view.state.doc.lineAt(sel.from);
  const onItem = sel.empty && sel.head === line.to ? fitToEmptyItem(line.text, markdown) : null;
  if (onItem === null) {
    const lastLine = view.state.doc.lineAt(sel.to);
    markdown = fitAround(line.text.slice(0, sel.from - line.from), lastLine.text.slice(sel.to - lastLine.from), markdown);
  }
  const plainText = plain.replace(/\r\n?/g, "\n");
  let from = sel.from;
  if (plainText) {
    const len = view.state.toText(plainText).length;
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: plainText }, selection: { anchor: sel.from + len }, userEvent: "input.paste", scrollIntoView: true });
    const to = sel.from + len;
    if (onItem !== null) from = line.from;
    view.dispatch({ changes: { from, to, insert: onItem ?? markdown }, selection: { anchor: from + view.state.toText(onItem ?? markdown).length }, userEvent: "input.paste", scrollIntoView: true });
    return;
  }
  const to = onItem !== null ? line.to : sel.to;
  if (onItem !== null) from = line.from;
  view.dispatch({ changes: { from, to, insert: onItem ?? markdown }, selection: { anchor: from + view.state.toText(onItem ?? markdown).length }, userEvent: "input.paste", scrollIntoView: true });
}

// Name of the [[wiki-link]] rendered by a .cm-live-link element, resolved from the
// element's document position rather than click coordinates. Robust on task lines,
// where the checkbox widget skews coordsAtPos and breaks coord-based hit-testing.
function wikiNameFromEl(view: EditorView, el: HTMLElement): string | null {
  const pos = view.posAtDOM(el);
  const line = view.state.doc.lineAt(pos);
  return wikiNameAt(line.text, pos - line.from);
}

// Corrected caret position for a click, or null when CM6's own posAtCoords is reliable.
// On a task line CM6 collapses posAtCoords across a concealed [[...]] (the checkbox
// replace-widget + the bracket replace-widgets on one line confuse its hit-test), so a
// click in the link lands at the link's start. We detect that — the mapped X is far from
// the click — and recover by scanning the line with coordsAtPos (the inverse, which stays
// correct) for the position nearest the click. Only the broken case pays the scan.
//
// The scan result is accepted only when the chosen position is backed by REAL TEXT
// (domAtPos lands on a #text node). Wiki titles are a mark over real characters, so a
// true position matches; widget-rendered links ([text](url) → one LinkWidget) have no
// real interior positions (domAtPos returns the widget element), so we fall through to
// CM6's edge-snap instead of dragging the caret to the link start. This is the reliable,
// font-independent discriminator (a coordinate threshold mis-rejected wiki at small fonts).
//
// native is measured on both sides: at a wrap point side 1 is the next row's start, so a
// click past a row's end looked far from where CM6 rightly put it, and the scan took the
// row's last character instead ("tail|" + "new " typed "tailnew  words").
function correctedClickPos(view: EditorView, x: number, y: number): number | null {
  const hit = view.posAndSideAtCoords({ x, y });
  if (hit == null) return null;
  const native = hit.pos;
  const cw = view.defaultCharacterWidth || 8;
  const dist = (p: number): number => {
    let d = Infinity;
    for (const side of [-1, 1] as const) {
      const c = view.coordsAtPos(p, side);
      if (c) d = Math.min(d, Math.abs((c.left + c.right) / 2 - x));
    }
    return d;
  };
  if (dist(native) <= cw * 1.5) return null; // native is reliable
  const line = view.state.doc.lineAt(native);
  // A click past either end of a row: CM6 puts the caret at that end (a wrap point, the
  // line's end, or before hidden markup closing it), and it's right — nothing to scan for,
  // and the scan measured every character of a long paragraph (100 ms for 18,000).
  // y on that row: less than a row from its middle (the next row's is at least that far),
  // a row measured by its own text — by the body's line height, a heading's taller row
  // clicked near its top or bottom went to the scan, one character short.
  const at = view.coordsAtPos(native, hit.assoc < 0 ? -1 : 1);
  if (at && Math.abs(y - (at.top + at.bottom) / 2) < Math.max(view.defaultLineHeight, at.bottom - at.top)) {
    // native ends (`forward`) or starts the clicked row: a wrap point, measured across on
    // the other row, or the line's own end/start with nothing shown in between.
    const edge = (forward: boolean): boolean => {
      const side = forward ? -1 : 1;
      if (hit.assoc === side) {
        const across = view.coordsAtPos(native, forward ? 1 : -1);
        if (across && Math.abs(across.top - at.top) >= (at.bottom - at.top) / 2) return true;
      }
      const c = view.coordsAtPos(forward ? line.to : line.from, side);
      return !!c && Math.abs(c.left - at.left) < 1 && Math.abs(c.top - at.top) < 1;
    };
    if ((x >= at.right && edge(true)) || (x <= at.left && edge(false))) return null;
  }
  // A collapsed line ends in the fold placeholder, and coordsAtPos measures that instead
  // of the text, so every click near the end of the line looks "far" and the scan below
  // drags the caret back onto the last character. There is nothing to fix on such a line —
  // the concealed [[...]] case this workaround exists for cannot be reached while the
  // block is folded anyway.
  let folded = false;
  foldedRanges(view.state).between(line.from, line.to, () => { folded = true; });
  if (folded) return null;
  let best = native, bestScore = Infinity;
  for (let p = line.from; p <= line.to; p++) {
    const c = view.coordsAtPos(p);
    if (!c) continue;
    const dy = y < c.top ? c.top - y : y > c.bottom ? y - c.bottom : 0;
    const score = dy * 1e4 + Math.abs((c.left + c.right) / 2 - x);
    if (score < bestScore) { bestScore = score; best = p; }
  }
  if (best === native) return null;
  try {
    if (view.domAtPos(best).node.nodeType !== 3 /* Text */) return null;
  } catch { return null; }
  return best;
}

// Marks the line that holds a fold start so CSS can draw a thin "hidden content below"
// hint line under it. Rebuilt on every update so it tracks fold/unfold immediately.
const foldedLineHintPlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); }
  update(u: ViewUpdate) { this.decorations = this.build(u.view); }
  build(view: EditorView): DecorationSet {
    const decos: { from: number; deco: Decoration }[] = [];
    foldedRanges(view.state).between(0, view.state.doc.length, (from) => {
      const line = view.state.doc.lineAt(from);
      decos.push({ from: line.from, deco: Decoration.line({ class: "cm-folded-line" }) });
    });
    return Decoration.set(decos.map(d => d.deco.range(d.from)), true);
  }
}, { decorations: v => v.decorations });

// ── Fold affordance on the line number ────────────────────────────────────────
// The fold arrows are hidden (see theme); the line number itself is the control:
// foldable lines get a tinted number, folded ones stay lit, a click toggles.
const foldableNumMarker = new class extends GutterMarker { elementClass = "cm-num-foldable"; }();
const foldedNumMarker = new class extends GutterMarker { elementClass = "cm-num-foldable cm-num-folded"; }();

// Only headings and list items can start a fold — testing those lines keeps the
// per-doc scan cheap instead of asking the fold services about every line.
const FOLD_CANDIDATE = /^\s*(#{1,6}\s|[-*+]\s|\d+(?:\.\d+)*[.)]\s)/;

// …and only the lines around the screen: the gutter draws no others, and the whole of a
// long note rebuilt on every keystroke cost 8 ms at 3 000 lines, 33 ms at 12 000. The
// window follows the viewport (foldNumWindowFollower), FOLD_NUM_MARGIN characters past it
// each way, so a scroll seldom outruns it.
const FOLD_NUM_MARGIN = 10_000;
const setFoldNumWindow = StateEffect.define<{ from: number; to: number }>();

function buildFoldNumMarkers(state: EditorState, from: number, to: number): RangeSet<GutterMarker> {
  const folded = new Set<number>();
  foldedRanges(state).between(from, to, (start) => { folded.add(state.doc.lineAt(start).number); });
  const b = new RangeSetBuilder<GutterMarker>();
  const last = state.doc.lineAt(to).number;
  for (let n = state.doc.lineAt(from).number; n <= last; n++) {
    const line = state.doc.line(n);
    // A line that already holds a fold stays a control even once it stops being foldable
    // — ⌘⌫ on a collapsed item empties its head line, and without this the hidden lines
    // would have no way back: no lit number, and nothing for a click to toggle.
    if (folded.has(n)) { b.add(line.from, line.from, foldedNumMarker); continue; }
    if (!FOLD_CANDIDATE.test(line.text)) continue;
    if (!foldable(state, line.from, line.to)) continue;
    b.add(line.from, line.from, foldableNumMarker);
  }
  return b.finish();
}

const foldNumMarkerField = StateField.define<{ markers: RangeSet<GutterMarker>; from: number; to: number }>({
  create: (state) => {
    const to = Math.min(state.doc.length, 4 * FOLD_NUM_MARGIN);
    return { markers: buildFoldNumMarkers(state, 0, to), from: 0, to };
  },
  update(value, tr) {
    let { from, to } = value;
    // A doc swapped whole (a note opened) maps to all of it: kept to the top until the
    // follower moves it to the screen. An edit only maps it (mapMarkerWindow).
    if (tr.docChanged) ({ from, to } = mapMarkerWindow({ from, to }, tr.changes, 4 * FOLD_NUM_MARGIN));
    let moved = false;
    for (const e of tr.effects) if (e.is(setFoldNumWindow)) { ({ from, to } = e.value); moved = true; }
    to = Math.min(to, tr.state.doc.length);
    from = Math.min(from, to);
    // Heading folds come from the syntax tree, which parses lazily after load —
    // recompute when the tree advances, not just on edits/folds.
    const foldChanged = tr.effects.some(e => e.is(foldEffect) || e.is(unfoldEffect));
    if (!tr.docChanged && !foldChanged && !moved && syntaxTree(tr.state) === syntaxTree(tr.startState)) return value;
    return { markers: buildFoldNumMarkers(tr.state, from, to), from, to };
  },
  provide: f => lineNumberMarkers.from(f, (v) => v.markers),
});

// Moves the markers' window to the screen once the viewport leaves it, or once it grew far
// wider than the screen needs (markerWindowStale). From a microtask: a dispatch inside an
// update throws.
const foldNumWindowFollower = ViewPlugin.fromClass(class {
  queued = false;
  gone = false;
  view: EditorView;
  constructor(view: EditorView) { this.view = view; this.follow(); }
  update() { this.follow(); }
  destroy() { this.gone = true; }
  follow() {
    const { viewport, state } = this.view;
    const shown = state.field(foldNumMarkerField, false);
    if (this.queued || !shown || !markerWindowStale(shown, viewport, FOLD_NUM_MARGIN)) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (this.gone) return;
      const { viewport: vp, state: now } = this.view;
      this.view.dispatch({ effects: setFoldNumWindow.of({ from: Math.max(0, vp.from - FOLD_NUM_MARGIN), to: Math.min(now.doc.length, vp.to + FOLD_NUM_MARGIN) }) });
    });
  }
});

/** Line numbers of the lines that start a currently-folded range. */
function foldedStartLines(state: EditorState): number[] {
  const lines: number[] = [];
  foldedRanges(state).between(0, state.doc.length, (from) => {
    lines.push(state.doc.lineAt(from).number);
  });
  return lines;
}

/** Lines the YAML block takes — saved with the folds (see foldPersist.ts). */
function yamlLinesOf(state: EditorState): number {
  return yamlLineCount(state.doc.sliceString(0, 20000));
}

/**
 * Re-fold the given lines; returns the ones that couldn't be folded yet. Heading folds
 * come from the syntax tree, which parses lazily after a load, so a line that isn't
 * foldable on the first pass may become foldable a moment later — the caller retries.
 */
function applySavedFolds(view: EditorView, lines: number[]): number[] {
  // Parsed to the end: a fold deep in a long note isn't left to a scroll (parsedToEnd).
  const state = lines.length ? parsedToEnd(view.state) : view.state;
  const already = new Set(foldedStartLines(state));
  const effects = [];
  const pending: number[] = [];
  for (const n of lines) {
    if (n > state.doc.lines || already.has(n)) continue;
    const line = state.doc.line(n);
    const range = foldable(state, line.from, line.to);
    if (range) effects.push(foldEffect.of(range));
    else pending.push(n);
  }
  if (effects.length) view.dispatch({ effects });
  return pending;
}

const foldOnLineNumberClick = lineNumbers({
  domEventHandlers: {
    mousedown: (view, block, ev) => {
      const line = view.state.doc.lineAt(block.from);
      // Look for an existing fold first: unfolding has to work even on a line that is no
      // longer foldable (see the marker builder above), or the hidden lines are stranded.
      let folded: { from: number; to: number } | null = null;
      foldedRanges(view.state).between(line.from, line.to, (from, to) => {
        if (view.state.doc.lineAt(from).number === line.number) folded = { from, to };
      });
      if (folded) view.dispatch({ effects: unfoldEffect.of(folded) });
      else {
        const range = foldable(view.state, line.from, line.to);
        if (!range) return false;
        view.dispatch({ effects: foldEffect.of(range) });
      }
      ev.preventDefault();
      return true;
    },
  },
});

/** Bold / italic / strikethrough on the selection, or on the word at the caret (see
 *  toggleInlineMark). Shared by ⌘B / ⌘I, the palette and the "/" menu. */
function toggleMark(view: EditorView, mark: InlineMark): boolean {
  const sel = view.state.selection.main;
  const r = toggleInlineMark(view.state.doc.toString(), sel.from, sel.to, mark, true);
  view.dispatch({ changes: r.changes, selection: { anchor: r.anchor, head: r.head }, userEvent: "input" });
  // The palette or the "/" menu still holds the focus while it closes.
  setTimeout(() => view.focus(), 50);
  return true;
}

/** The last line a selection takes in, as CodeMirror's line commands count: one ending at
 *  a line's start (⇧↓, a drag to the next line) doesn't own that line — the list and
 *  checkbox toggles put a marker on it too. */
function selectionEndLine(state: EditorState) {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.to);
  return sel.to > sel.from && sel.to === line.from ? state.doc.lineAt(sel.to - 1) : line;
}

/** Bullet ("- ") or ordered ("1. ") markers on the selected lines, on or off
 *  (toggleListLines); new numbers fall in step with the list around them. */
function toggleListMarkers(view: EditorView, ordered: boolean) {
  const sel = view.state.selection.main;
  const startLine = view.state.doc.lineAt(sel.from);
  const endLine = selectionEndLine(view.state);

  const lines = [];
  for (let ln = startLine.number; ln <= endLine.number; ln++) {
    const l = view.state.doc.line(ln);
    if (l.text.trim() || startLine.number === endLine.number) lines.push(l);
  }
  if (lines.length === 0) return;

  // Empty single line → just drop the marker in and put the caret after it.
  if (lines.length === 1 && !lines[0].text.trim()) {
    const insert = ordered ? "1. " : "- ";
    const line = lines[0];
    view.dispatch(withNumbering(view.state, { changes: { from: line.from, to: line.to, insert }, selection: { anchor: line.from + insert.length }, userEvent: "input" }, () => ({ touched: ordered ? [line.number] : [] })));
    setTimeout(() => view.focus(), 50);
    return;
  }

  const next = toggleListLines(lines.map((l) => l.text), ordered);
  const changes = lines.flatMap((line, i) => (next[i] === line.text ? [] : [{ from: line.from, to: line.to, insert: next[i] }]));
  if (changes.length > 0) {
    const touched = lines.filter((l, i) => next[i] !== l.text && /^\s*\d+(?:\.\d+)*\.\s/.test(next[i])).map((l) => l.number);
    view.dispatch(withNumbering(view.state, { changes, userEvent: "input" }, () => ({ touched })));
  }
  setTimeout(() => view.focus(), 50);
}

interface Tab {
  path: string;
  label: string;
}

/** What the status bar shows for a pane: the note's words and characters, and the
 *  selection's (0 when nothing is selected). */
export interface PaneStats { words: number; chars: number; selWords: number; selChars: number }

export interface EditorPaneHandle {
  /** `spot`: scroll to and flash a block once the note is in (a block link). */
  openFile: (path: string, shouldFocus?: boolean, spot?: Spot) => Promise<void>;
  /** `focus` = false loads the file without taking the keyboard (a kanban card
   *  shown while the board keeps focus). */
  switchFile: (path: string, revealLine?: number, focus?: boolean, spot?: Spot) => Promise<void>;
  handleExternalChange: (path: string, content: string) => void;
  /** Another pane on the same note was edited: take the same edit (see onLocalEdit). */
  mirrorEdit: (path: string, changes: ChangeSet, content: string) => void;
  /** Another pane on the same note wrote it: that's what the disk holds now (see onSaved). */
  adoptSaved: (path: string, content: string) => void;
  clearIfActive: (path: string) => void;
  getActiveFile: () => string | null;
  closeActiveTab: () => string | null;
  getTabs: () => string[];
  removeTab: (path: string) => void;
  flushSave: () => Promise<void>;
  /** This pane's newest text of `path` on disk — another pane is about to read the note.
   *  Resolves to the text that still couldn't be written, if any. */
  settleSave: (path: string) => Promise<string | undefined>;
  /** Typed and not on disk yet (queued here; being written or failed and kept for a retry,
   *  in any pane — noteSaves). */
  hasUnsaved: (path: string) => boolean;
  /** The ⌘Z history of `path` as this pane keeps it, for a pane the tab moves to. */
  historyOf: (path: string) => KeptHistory | null;
  adoptHistory: (path: string, kept: KeptHistory) => void;
  /** The notes whose typing still isn't on disk after a flush: a write failed (a locked
   *  file, a full disk) and waits for its retry, or one is still under way — quitting would
   *  lose that typing. */
  unsavedPaths: () => string[];
  restoreTabs: (paths: string[], activeTab: string | null, shouldFocus?: boolean) => Promise<void>;
  focus: () => void;
  getLastSaveTime: (path: string) => number;
  /** The note still being read in (a slow disk, iCloud fetching it), or null. */
  pendingLoad: () => string | null;
  hasHadInput: () => boolean;
  resetHadInput: () => void;
  isSearchOpen: () => boolean;
  closeSearch: () => void;
  openSearch: () => void;
  openReplace: () => void;
  getCharCount: () => number;
  insertCheckbox: () => void;
  insertCallout: () => void;
  insertList: () => void;
  insertNumberedList: () => void;
  toggleBold: () => void;
  toggleItalic: () => void;
  toggleStrikethrough: () => void;
  insertCodeBlock: () => void;
  insertAtCursor: (text: string) => void;
  /** The menu's Paste: what ⌘V does with the clipboard's text (and HTML). */
  pasteFromMenu: (plain: string, html: string) => void;
  /** "Link to page" with a table cell open: the document position of its caret (the
   *  cell written first), or null — no cell open, the link goes in the text. */
  pageLinkPointInCell: () => number | null;
  /** Overwrite a document range — used by the alarm modal to rewrite or drop a token.
   *  `expect` guards against writing at offsets the document has moved past. */
  replaceRange: (from: number, to: number, text: string, expect?: string) => boolean;
  getEditorView: () => EditorView | null;
  blockClose: (ms: number) => void;
  retargetTab: (oldPath: string, newPath: string) => void;
  /** Drag-reorder: put the tab into gap `gap` of the current tab list. */
  moveTab: (path: string, gap: number) => void;
}

interface EditorPaneProps {
  paneId: string;
  vaultPath: string | null;
  pluginManagerRef: React.MutableRefObject<PluginManager | null>;
  /** YAML template fields for a note, from the template owning its folder. */
  templateFieldsFor: (path: string) => TemplateField[];
  fileContentsMap: Map<string, string>;
  /** Every image path in the vault — the lookup table for ![[name.png]] embeds. */
  getVaultImages: () => string[];
  /** Every picture and PDF in the vault: what a [[link]] to a file can open. */
  previewFiles?: () => string[];
  /** Shows a picture or a PDF, as a click on it in the tree does. */
  onOpenPreview?: (path: string) => void;
  /** Adds a just-written file to that index without waiting for the watcher rescan. */
  onVaultFileAdded?: (path: string) => void;
  isActive: boolean;
  onFocus: () => void;
  onActiveFileChange: (paneId: string, path: string | null) => void;
  onSwitchFile?: (paneId: string, path: string, spot?: Spot) => void;
  onAddPane?: (path: string, direction: "vertical" | "horizontal") => void;
  onTabDragStart?: (path: string) => void;
  /** Gap in this pane's tab bar where a dragged tab would land (null = not over it). */
  tabDropGap?: number | null;
  onFmChange?: (paneId: string, path: string, key: string, value: string) => void;
  onStatusChange?: (paneId: string, charCount: number) => void;
  /** Typed (or otherwise edited) here: App repeats it in every other pane on the note. */
  onLocalEdit?: (paneId: string, path: string, changes: ChangeSet, content: string) => void;
  /** An edit here took links to blocks away or put them in (blockMarkCleanup.ts). */
  onBlockLinksEdited?: (path: string, removed: BlockRef[], added: BlockRef[]) => void;
  /** Written to disk from here: the other panes on the note count it as theirs too. */
  onSaved?: (paneId: string, path: string, content: string) => void;
  /** About to read `path` from disk: App has the other panes write what they have of it,
   *  and resolves to the text one of them still couldn't write. */
  onBeforeRead?: (paneId: string, path: string) => Promise<string | undefined>;
  /** Underline misspelled words (Settings → Editor → Check spelling). */
  spellcheck?: boolean;
  /** ⌘K: App opens the link window (see openLinkWindow in App.tsx). */
  onLinkShortcut?: (paneId: string) => void;
  /** Words and characters of the note — and of the selection, when there is one. */
  onStatsChange?: (paneId: string, stats: PaneStats) => void;
  onSelectionContextMenu?: (text: string, x: number, y: number) => void;
  onTabClosed?: (paneId: string, path: string) => void;
  /** The gear on an alarm block was clicked — App opens the alarm modal. */
  onEditAlarm?: (paneId: string, from: number, to: number, spec: AlarmSpec, raw: string) => void;
  /** A page link was ⌘/Ctrl- or middle-clicked — App opens the note in a new tab of this pane. */
  onOpenInNewTab?: (paneId: string, path: string, spot?: Spot) => void;
  /** The 🔗 at a block's mark was clicked: list the links that point at it. */
  onBlockBacklinks?: (paneId: string, id: string, x: number, y: number) => void;
  /** Right-click on a link block (web link or PAGE button) — App opens the link menu. */
  onLinkContextMenu?: (paneId: string, info: LinkBlockInfo, x: number, y: number) => void;
  /** ✎ on a page-link block was pressed — App opens the page picker for that range. */
  onEditPageLink?: (paneId: string, from: number, to: number) => void;
  /** A table column header was right-clicked — App opens the column modal. */
  onEditTableCol?: (paneId: string, target: TableColTarget) => void;
  /** A link to a note that isn't there was clicked: make it, give its path (null: not made). */
  onCreateLinkedNote?: (target: string) => Promise<string | null>;
  slashCommands?: Command[];
}

// No colour on `tags.link`: the grammar gives it to any "[words]", and a link with an
// address gets its colour from livePreview (cm-live-link). Only the default underline goes.
// The "/" menu's commands below its "Recent" group: no title, just a divider (App.css).
const SLASH_REST_SECTION: CompletionSection = {
  name: "slash-rest",
  rank: 1,
  header: () => {
    const el = document.createElement("completion-section");
    el.className = "cm-slash-rest";
    return el;
  },
};

const linkHighlightStyle = HighlightStyle.define([
  { tag: tags.link, textDecoration: "none" },
  { tag: tags.url, color: "#00ccff", textDecoration: "none" },
  { tag: tags.labelName, color: "#00ccff" }
]);

const EditorPane = forwardRef<EditorPaneHandle, EditorPaneProps>((
  { paneId, vaultPath, pluginManagerRef, templateFieldsFor, fileContentsMap, getVaultImages, previewFiles, onOpenPreview, onVaultFileAdded, isActive, onFocus, onActiveFileChange, onSwitchFile, onAddPane, onTabDragStart, tabDropGap = null, onFmChange, onStatusChange, onLocalEdit, onBlockLinksEdited, onSaved, onBeforeRead, spellcheck = true, onLinkShortcut, onStatsChange, onSelectionContextMenu, onTabClosed, onEditAlarm, onOpenInNewTab, onBlockBacklinks, onLinkContextMenu, onEditPageLink, onEditTableCol, onCreateLinkedNote, slashCommands },
  ref
) => {
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  const onFocusRef = useRef(onFocus);
  onFocusRef.current = onFocus;
  // Capture phase, on the DOM node itself: table cells and other widgets call
  // stopPropagation on mousedown, so a bubbling React handler never saw the click
  // and the pane stayed inactive — undo and typing then went to the other split.
  useEffect(() => {
    const el = paneRef.current;
    if (!el) return;
    const onDown = () => onFocusRef.current();
    el.addEventListener("mousedown", onDown, true);
    return () => el.removeEventListener("mousedown", onDown, true);
  }, []);
  const viewRef = useRef<EditorView | null>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Snapshot of the debounced autosave: { path, content }. Captured at edit time so
  // a flush always writes the correct file even after the editor moved on to another. (B1)
  // `gen` numbers the snapshot (noteSaves.typed): a newer one of the note, in any pane, holds it.
  const pendingSaveRef = useRef<{ path: string; content: string; gen: number } | null>(null);
  // Saves under way and saves that failed (a lock on Windows: Defender, OneDrive, the
  // indexer) are kept in noteSaves, for every pane: the writes of a note go one after
  // another there, and a failed one waits for a retry out of the one pendingSaveRef slot,
  // which the next keystroke in any note takes (retryFailedSaves).
  // Where each note shown this session was scrolled when the pane moved off it: coming
  // back to it (its tab, the tree, ⌘⌥←) shows the same lines, as tabs do anywhere.
  const scrollSpotsRef = useRef(new Map<string, StateEffect<unknown>>());
  const scrollBackRef = useRef<{ seq: number; effect: StateEffect<unknown> } | null>(null);
  // Last path this pane logged a save for — so the save-trail records each file change
  // once (the signal for the "tab overwrites another file" bug) instead of spamming a
  // line on every debounced autosave while typing into the same file.
  const lastLoggedSavePathRef = useRef<string | null>(null);
  const activeFileRef = useRef<string | null>(null);
  const loadSeqRef = useRef(0);
  // The note whose read is still on its way (loadFileIntoEditor), for App (pendingLoad).
  const pendingLoadRef = useRef<string | null>(null);
  // Each note's own ⌘Z history (noteHistory.ts), and the note whose text the editor
  // holds right now — the one the history in the state belongs to.
  const noteHistoriesRef = useRef(new NoteHistories());
  const spellCompartmentRef = useRef(new Compartment());
  const spellcheckRef = useRef(spellcheck);
  /** Spelling on, a right-click on a word of prose with nothing selected there: the
   *  system's own menu, with its suggestions — no API lets ours read the misspellings.
   *  A selection, a link, code or the YAML keep ours. */
  const wantsSpellMenu = (event: MouseEvent, view: EditorView): boolean => {
    if (!spellcheckRef.current || !(event.target instanceof Element)) return false;
    if (!event.target.closest(".cm-line") || event.target.closest(".cm-live-link, [contenteditable=false]")) return false;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
    const sel = view.state.selection.main;
    if (pos == null || (!sel.empty && pos >= sel.from && pos <= sel.to)) return false;
    if (pos < getFmEnd(view.state.doc.toString()) || posInCode(view.state, pos)) return false;
    return /\p{L}/u.test(view.state.sliceDoc(Math.max(0, pos - 1), pos + 1));
  };
  const shownPathRef = useRef<string | null>(null);
  // True between setting activeFileRef to the new file and dispatching its content (the
  // ~10ms load window). The doc still holds the OLD file then, so any stray non-load
  // docChange must NOT be snapshotted for autosave — it would pair new path + old content.
  const loadingRef = useRef(false);
  const editorHadInputRef = useRef(false);
  const editorSearchInputRef = useRef<HTMLInputElement>(null);
  const editorReplaceInputRef = useRef<HTMLInputElement>(null);
  // The find bar's own open flag, readable from the CodeMirror keymap (created once,
  // so it never sees the state itself).
  const searchOpenRef = useRef(false);
  const handleEditorSearchRef = useRef<(q: string) => void>(() => {});
  const syncSearchIndexRef = useRef<() => void>(() => {});
  /** What was last searched for — ⌘G repeats it after the bar is closed. */
  const lastSearchRef = useRef("");
  /** The current ⌘F match when it sits in a table (offset in the doc), null otherwise. */
  const tableHitRef = useRef<number | null>(null);
  /** Where typing in the find field searches on from: the selection's start when the query
   *  began, kept while only that typing moved the selection (`from`/`to`: what it left) —
   *  "a" → "ab" → "a" comes back to the same "a", not one further on. */
  const typedFromRef = useRef<{ anchor: number; from: number; to: number } | null>(null);
  const handleCheckedEnterRef = useRef<(view: EditorView) => boolean>(() => false);
  // Caret placed by a right-click, defended for a moment against the selection WebKit
  // makes on its own for that click (see the contextmenu handler).
  const caretHoldRef = useRef<{ pos: number; until: number } | null>(null);
  const lastSaveTimeRef = useRef<Map<string, number>>(new Map());
  // Last content we wrote to (or loaded from) disk per path. iCloud touches files
  // seconds after a write (upload/metadata events), so the watcher's 3s time guard
  // alone lets our own write echo back as an "external change" and roll back typing.
  const lastSavedContentRef = useRef<Map<string, string>>(new Map());
  const tabsRef = useRef<Tab[]>([]);
  // Tracks an in-progress tab drag so a real drag (moved past threshold) doesn't also
  // fire the tab's click-to-switch. Reset after the click handler has had a chance to run.
  const tabDownRef = useRef<{ path: string; x: number; y: number; dragging: boolean } | null>(null);
  const charCountRef = useRef(0);
  const onStatusChangeRef = useRef(onStatusChange);
  useEffect(() => { onStatusChangeRef.current = onStatusChange; }, [onStatusChange]);
  const onLocalEditRef = useRef(onLocalEdit);
  onLocalEditRef.current = onLocalEdit;
  const onBlockLinksEditedRef = useRef(onBlockLinksEdited);
  onBlockLinksEditedRef.current = onBlockLinksEdited;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onBeforeReadRef = useRef(onBeforeRead);
  onBeforeReadRef.current = onBeforeRead;
  const onLinkShortcutRef = useRef(onLinkShortcut);
  onLinkShortcutRef.current = onLinkShortcut;
  const onStatsChangeRef = useRef(onStatsChange);
  onStatsChangeRef.current = onStatsChange;
  const statsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The note's counts for the text (and plugin block languages) they were made from.
  const noteStatsRef = useRef<{ doc: EditorState["doc"]; langs: string; stats: ReturnType<typeof noteStats> } | null>(null);
  // Read live by the "/" slash menu so newly-registered plugin commands appear.
  const slashCommandsRef = useRef<Command[]>(slashCommands ?? []);
  useEffect(() => { slashCommandsRef.current = slashCommands ?? []; }, [slashCommands]);
  // The "/" menu's "Recent" group reads it synchronously: have it in before the first "/".
  useEffect(() => { void loadRecent(); }, []);

  // Kept in a ref so the CM6 contextmenu handler (built once) always sees the latest callback.
  const onSelectionContextMenuRef = useRef(onSelectionContextMenu);
  useEffect(() => { onSelectionContextMenuRef.current = onSelectionContextMenu; }, [onSelectionContextMenu]);

  const vaultPathRef = useRef<string | null>(vaultPath);
  useEffect(() => { vaultPathRef.current = vaultPath; }, [vaultPath]);

  // The Descartes square being edited in its window: the block, its text when opened
  // (the write checks it's still that), and what was clicked. Where the square goes and
  // what background saves wrote of it meanwhile the editor follows (its session: taken
  // back into the window's one ⌘Z step). `seed`: what the window was opened anew with
  // (an outside change replayed on its typing) — else the square's text; `clobbers`: an
  // outside change it couldn't replay, its write replaces it (and says so).
  const [descartesEdit, setDescartesEdit] = useState<{ id: number; path: string | null; block: DescartesBlock; raw: string; focus: DescartesFocus; seed?: DescartesSquare; clobbers?: boolean } | null>(null);
  const descartesEditRef = useRef(descartesEdit);
  descartesEditRef.current = descartesEdit;
  /** What the open window holds right now — landed if the note goes before it closes. */
  const descartesLiveRef = useRef<DescartesSquare | null>(null);
  const descartesSquare = useMemo(() => (descartesEdit ? descartesEdit.seed ?? squareOf(descartesEdit.raw) : null), [descartesEdit]);
  const clobbered = () => showToast(t("The square changed meanwhile (sync?) — the window's version replaced that change"), "info");
  /** The window's square into the note it was opened on (never another one), and the
   *  window closed. `sq` undefined: what it holds now — a note switch, a tab closed or the
   *  app quitting under it, as a table cell being typed in is kept. */
  const finishDescartes = (sq?: DescartesSquare | null) => {
    const edit = descartesEditRef.current, view = viewRef.current;
    if (!edit) return;
    descartesEditRef.current = null;
    setDescartesEdit(null);
    // Nothing typed yet: nothing to land (null is "delete the square" — never by default).
    const square = sq === undefined ? descartesLiveRef.current ?? undefined : sq;
    descartesLiveRef.current = null;
    if (!view || square === undefined) return;
    if (edit.path !== activeFileRef.current || !writeDescartes(view, edit.block, edit.raw, square)) {
      showToast(t("The square changed meanwhile (sync?) — your edit isn't written"), "error");
    } else if (edit.clobbers) clobbered();
    if (sq !== undefined) view.focus();
  };
  /** A save in the background (sync, an automation) writes what the open window holds and
   *  leaves it open, editing what's in the note now — it closed under the typing, and the
   *  next keys went into the note. */
  const landDescartes = () => {
    const edit = descartesEditRef.current, view = viewRef.current, sq = descartesLiveRef.current;
    if (!edit || !view || !sq || edit.path !== activeFileRef.current) return;
    // A ⌘Z step of its own, counted by the editor and folded into the window's one when
    // it closes (out of the history, it was mapped over the step before and spoilt that
    // step's ⌘Z).
    const block = writeDescartes(view, edit.block, edit.raw, sq, true);
    if (!block) return;
    if (edit.clobbers) clobbered();
    const next = { ...edit, block, raw: view.state.doc.sliceString(block.from, block.to), clobbers: false };
    descartesEditRef.current = next;
    setDescartesEdit(next);
  };
  /** Text from outside (a sync, an automation, the other pane) let into the note — and
   *  the open window follows its square if that text rewrote it (an automation that moved
   *  the note rewrote its links): the window's edit was found by its text no longer there,
   *  and lost at Done and at quit. Not typed in since its last save, the window shows the
   *  new text; typed in, the change is replayed on the typing and the window opened anew
   *  on that (else Done wrote its old text back — the rewrite undone, the link broken) —
   *  or, typed over there too, it keeps its text and says so when it writes it
   *  (followOutside). The saves before go on as ⌘Z steps of their own. */
  const takeOutsideText = (view: EditorView, spec: TransactionSpec) => {
    const tr = view.state.update(spec);
    view.dispatch(tr);
    const edit = descartesEditRef.current;
    if (!edit || edit.path !== activeFileRef.current) return;
    const moved = followOutside(tr, edit.block, edit.raw, descartesLiveRef.current);
    if (!moved) return;
    startDescartesSession(view, moved.block);
    if (moved.reseed) descartesLiveRef.current = moved.reseed;
    const next = {
      ...edit, block: moved.block, raw: moved.raw,
      ...(moved.reseed ? { id: edit.id + 1, seed: moved.reseed } : {}),
      clobbers: edit.clobbers || !!moved.clobbers,
    };
    descartesEditRef.current = next;
    setDescartesEdit(next);
  };
  const alarmEditCallbackRef = useRef<(from: number, to: number, spec: AlarmSpec, raw: string) => void>(() => {});
  alarmEditCallbackRef.current = (from, to, spec, raw) => onEditAlarm?.(paneId, from, to, spec, raw);
  const linkMenuCallbackRef = useRef<(info: LinkBlockInfo, x: number, y: number) => void>(() => {});
  linkMenuCallbackRef.current = (info, x, y) => onLinkContextMenu?.(paneId, info, x, y);
  const pageLinkEditCallbackRef = useRef<(from: number, to: number) => void>(() => {});
  pageLinkEditCallbackRef.current = (from, to) => onEditPageLink?.(paneId, from, to);
  const tableColEditCallbackRef = useRef<(t: TableColTarget) => void>(() => {});
  tableColEditCallbackRef.current = (t) => onEditTableCol?.(paneId, t);
  const previewFilesRef = useRef(previewFiles);
  previewFilesRef.current = previewFiles;
  const pageLinkNavCallbackRef = useRef<(target: string, mode: PageOpenMode, phrase?: string) => void>(() => {});
  pageLinkNavCallbackRef.current = (target, mode, phrase) => {
    const { note, block, heading } = splitLinkTarget(target);
    const spot: Spot | undefined = block || heading ? { block, heading, phrase } : undefined;
    const gone = () => showToast(t("This spot is gone — its block was deleted or moved out"), "error");
    const open = (dest: string, at: Spot | undefined) => {
      if (mode === "split" && onAddPane) onAddPane(dest, "vertical");
      else if (mode === "tab" && onOpenInNewTab) onOpenInNewTab(paneId, dest, at);
      else if (onSwitchFile) onSwitchFile(paneId, dest, at);
      else onActiveFileChange(paneId, dest);
    };
    // A spot in this very note: just go there.
    const dest = note ? resolveWikiLink([...fileContentsMap.keys()], note, activeFileRef.current) : activeFileRef.current;
    if (!dest) {
      // A note whose own name holds "#" (made outside the app, or before names were checked):
      // [[C# tips]] is that note, not the heading "tips" of a note "C" — a click made an empty C.
      const whole = spot ? resolveWikiLink([...fileContentsMap.keys()], target.trim(), activeFileRef.current) : undefined;
      if (whole) { open(whole, undefined); return; }
      // …or a picture or PDF so named, [[pic#1.png]]: drawn as a link to it (namedWithHash,
      // livePreview), so the click shows it rather than making an empty "pic".
      const wholeFile = spot && !isNoteTarget(target.trim()) ? resolveWikiLink(previewFiles?.() ?? [], target.trim(), activeFileRef.current) : undefined;
      if (wholeFile && onOpenPreview) { onOpenPreview(wholeFile); return; }
      // [[shot.png]], [[Book.pdf]]: shown in the preview (a page here doesn't hold one,
      // so a split or a new tab opens it in place too). Never made on a click.
      if (!isNoteTarget(note)) {
        const file = resolveWikiLink(previewFiles?.() ?? [], note, activeFileRef.current);
        if (file && onOpenPreview) onOpenPreview(file);
        else showToast(t("No file called \"{name}\"", { name: note }), "error");
        return;
      }
      // Not there yet: the click makes the note, as in Obsidian, and opens it the same way
      // — without the spot, which a note this new can't have.
      if (!onCreateLinkedNote) { showToast(t("No note called \"{name}\"", { name: note }), "error"); return; }
      void onCreateLinkedNote(note).then((made) => { if (made) open(made, undefined); });
      return;
    }
    if (spot && dest === activeFileRef.current && mode !== "split") {
      const view = viewRef.current;
      if (view && !revealSpot(view, spot)) gone();
      view?.focus();
      return;
    }
    open(dest, spot);
  };
  // Hover hint of a block link: the start of what it points at.
  const blockPreviewRef = useRef<(target: string) => string | null>(() => null);
  blockPreviewRef.current = (target) => {
    const { note, block, heading } = splitLinkTarget(target);
    let doc: string | undefined;
    if (!note) doc = viewRef.current?.state.doc.toString();
    else {
      const dest = resolveWikiLink([...fileContentsMap.keys()], note, activeFileRef.current);
      doc = dest === activeFileRef.current ? viewRef.current?.state.doc.toString() : dest ? fileContentsMap.get(dest) : undefined;
    }
    if (doc === undefined) return null;
    const found = block ? findBlock(doc, block) : heading ? findHeading(doc, heading) : null;
    if (!found) return null;
    return found.text.length > 120 ? `${found.text.slice(0, 120)}…` : found.text;
  };
  const anchorClickRef = useRef<(id: string, x: number, y: number) => void>(() => {});
  anchorClickRef.current = (id, x, y) => onBlockBacklinks?.(paneId, id, x, y);



  // Open while saved folds are being re-applied — the fold effects we dispatch there
  // must not be mistaken for the user folding things and overwrite the saved list.
  const restoringFoldsRef = useRef(false);

  /**
   * Re-fold what this file had folded last time. Retries a few times because heading
   * folds only become available once the markdown parser has caught up with the doc.
   */
  /** Scroll the caret to the middle of the screen — unless another file has loaded since. */
  const centerCaretOnLoad = (seq: number) => {
    const view = viewRef.current;
    if (!view || seq !== loadSeqRef.current) return;
    // A note come back to in this session shows the lines it was scrolled to instead
    // (scrollSpotsRef) — the same spot again after the folds above it close.
    const back = scrollBackRef.current;
    view.dispatch({ effects: back?.seq === seq ? back.effect : EditorView.scrollIntoView(view.state.selection.main.head, { y: "center" }) });
  };

  const restoreFolds = async (path: string, seq: number, centerCaret = false) => {
    await initFoldStore(); // first load can beat the store read
    const view0 = viewRef.current;
    if (!view0 || seq !== loadSeqRef.current) return;
    // Lines may have moved while the note was closed: the heads are looked up again.
    const { doc } = view0.state;
    const saved = placeFolds(
      foldedLinesFor(path), foldYamlFor(path), foldHeadsFor(path),
      yamlLinesOf(view0.state), doc.lines, (n) => doc.line(n).text,
    );
    if (saved.length === 0) return;
    let pending = saved;
    const attempt = (tries: number) => {
      const view = viewRef.current;
      if (!view || seq !== loadSeqRef.current || activeFileRef.current !== path) return;
      restoringFoldsRef.current = true;
      try {
        pending = applySavedFolds(view, pending);
        // Sections collapsing above a remembered caret pull it up out of the middle.
        if (centerCaret) centerCaretOnLoad(seq);
      } finally {
        restoringFoldsRef.current = false;
      }
      if (pending.length && tries > 0) setTimeout(() => attempt(tries - 1), 120);
    };
    attempt(4);
  };

  // A pasted image goes straight into the vault's _files under a name of its own; resolves
  // to its embed, `![[name]]`, or null (no vault / note, or the write failed). The same
  // for a paste in the text and one into a table cell.
  const saveImageRef = useRef<(blob: Blob, type: string) => Promise<string | null>>(async () => null);
  saveImageRef.current = async (blob: Blob, type: string) => {
    const currentVaultPath = vaultPathRef.current;
    const activeFile = activeFileRef.current;
    if (!currentVaultPath || !activeFile) return null;

    const filesDir = currentVaultPath.replace(/\\/g, "/") + "/_files";
    try { await mkdir(filesDir, { recursive: true }); } catch { /* already exists */ }

    const rawExt = (type.split("/")[1] ?? "png").replace(/\+.*$/, ""); // svg+xml → svg
    const ext = rawExt === "jpeg" ? "jpg" : rawExt;
    // Straight into _files, no "Save as" each time (as the guide says): a name of its own
    // that can't land on another picture.
    const absolutePath = await uniquePath(`${filesDir}/image-${Date.now()}.${ext}`, (p) => exists(p));

    const data = new Uint8Array(await blob.arrayBuffer());
    // Writes are confined to the vault — an image saved elsewhere couldn't be embedded anyway.
    try { await writeFile(absolutePath, data); }
    catch (e) { showToast(t("Could not save the image (it must go inside the vault): {error}", { error: String(e) }), "error"); return null; }
    // Index it now — the watcher's rescan is debounced by a second, and until the
    // image is in the index the embed inserted below renders as raw text.
    onVaultFileAdded?.(absolutePath);

    // Embed by filename, not by path: a relative path breaks as soon as either the
    // note or the image moves, and moves made outside the app (Finder, Obsidian, a
    // sync from another device) never run our rewrite code at all. Same syntax
    // Obsidian uses, so the vault still renders there.
    return serializeEmbed(absolutePath.split("/").pop() ?? "", null);
  };

  const handleImagePasteRef = useRef<((item: DataTransferItem, view: EditorView) => void) | null>(null);
  handleImagePasteRef.current = async (item: DataTransferItem, view: EditorView) => {
    const blob = item.getAsFile();
    if (!blob) return;
    // Written, a big screenshot takes a moment: the embed goes into the note it was pasted
    // into, not into whichever note is on screen by then — that one only hears where it is.
    const into = activeFileRef.current;
    const insert = await saveImageRef.current(blob, item.type);
    if (!insert) return;
    if (activeFileRef.current !== into || loadingRef.current) {
      const name = /\[\[([^\]|]+)/.exec(insert)?.[1] ?? insert;
      showToast(t("Image saved to _files as {name} — the note changed before it could go in", { name }));
      return;
    }
    const sel = view.state.selection.main;
    view.dispatch({
      changes: { from: sel.from, to: sel.to, insert },
      selection: { anchor: sel.from + insert.length },
      userEvent: "input",
    });
  };

  // The registry below is wired once on mount, so it reads the prop through a ref
  // — otherwise it would keep calling the first render's closure.
  const getVaultImagesRef = useRef(getVaultImages);
  getVaultImagesRef.current = getVaultImages;

  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const pinnedTabs = useSyncExternalStore(subscribePinned, getPinnedSnapshot);
  // Right-click menu on a tab (pin / unpin).
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  // Guard: prevents HMR-triggered synthetic click events from closing tabs immediately after load
  const closeGuardRef = useRef<Set<string>>(new Set());
  // Time-based guard: prevents synthetic click events on close buttons immediately after a drag
  const closeBlockedUntilRef = useRef(0);
  const [fmFields, setFmFields] = useState<FmField[]>([]);
  const [isEditorSearchOpen, setIsEditorSearchOpen] = useState(false);
  const [editorSearchQuery, setEditorSearchQuery] = useState("");
  const [editorSearchCount, setEditorSearchCount] = useState(0);
  /** Which match the selection is on (0-based), -1 when it's on none — "2/3". */
  const [editorSearchIndex, setEditorSearchIndex] = useState(-1);
  const searchQueryRef = useRef("");
  const [isReplaceOpen, setIsReplaceOpen] = useState(false);
  const [editorReplaceValue, setEditorReplaceValue] = useState("");
  useEffect(() => { searchOpenRef.current = isEditorSearchOpen; }, [isEditorSearchOpen]);

  // The find bar opens from three places — the editor's own keymap, the pane handle
  // (App.tsx owns the app-wide shortcut) and the buttons — so it lives in one function
  // each. Defined here, above the view, because the keymap closes over the first
  // render: these touch nothing but setters and refs, which are stable.
  /** Reopening the bar selects whatever query is already in the field instead of
   *  clearing it: typing overwrites it in one go, and Enter still repeats the old
   *  search when it is wanted again. */
  const focusSearchField = (el: HTMLInputElement | null) => { el?.focus(); el?.select(); };
  /** The selected words are what's looked for, as in Obsidian and VS Code — a short
   *  one-line selection (anything longer is surely not a query) — searched for as the bar
   *  opens. Whether they were. */
  const searchSelected = (): boolean => {
    const view = viewRef.current;
    const sel = view?.state.selection.main;
    // In a table cell being typed in, the words selected there (the note's own selection
    // sits outside the table).
    const cell = document.activeElement;
    const inCell = cell instanceof HTMLTextAreaElement && cell.classList.contains("cm-table-cell-input") && !!view?.dom.contains(cell);
    const picked = inCell ? cell.value.slice(cell.selectionStart, cell.selectionEnd)
      : view && sel && !sel.empty ? view.state.sliceDoc(sel.from, sel.to) : "";
    searchOpenRef.current = true; // the effect that sets it comes after the render
    typedFromRef.current = null; // a new search goes on from the caret where it is now
    if (!picked.trim() || picked.includes("\n") || picked.length > 200) return false;
    handleEditorSearchRef.current(picked);
    return true;
  };
  const doOpenSearch = () => {
    setIsEditorSearchOpen(true);
    searchSelected();
    setTimeout(() => focusSearchField(editorSearchInputRef.current), 10);
  };
  /** Find and replace: the same bar with a second field. Pressing the shortcut while
   *  the bar is already open just moves the focus down to the replacement. */
  const doOpenReplace = () => {
    const toReplaceField = searchOpenRef.current;
    setIsEditorSearchOpen(true);
    setIsReplaceOpen(true);
    // Opened with words selected, they're the query, as ⌘F takes them, and the replacement
    // is typed at once — not once it's open, where the shortcut only moves down.
    const seeded = !toReplaceField && searchSelected();
    setTimeout(
      () => focusSearchField((toReplaceField || seeded ? editorReplaceInputRef : editorSearchInputRef).current),
      10,
    );
  };
  const doCloseSearch = () => {
    tableHitRef.current = null;
    typedFromRef.current = null;
    if (viewRef.current) { markTableSearchHit(viewRef.current, null); markDescartesHit(viewRef.current, null); }
    setIsEditorSearchOpen(false);
    setIsReplaceOpen(false);
    setEditorSearchQuery("");
    // The replacement goes with the query: kept, it sat unseen in the field and the
    // next All wrote the old text into a new search's matches.
    setEditorReplaceValue("");
    setEditorSearchCount(0);
    setEditorSearchIndex(-1);
    searchQueryRef.current = "";
    viewRef.current?.dispatch({ annotations: searchAnnotation.of("") });
    viewRef.current?.focus();
  };

  useEffect(() => { tabsRef.current = tabs; }, [tabs]);

  // Write the pending debounced save immediately. Used before switching files and on
  // teardown so edits made within the 800ms debounce window are never silently dropped. (B1)
  // Atomic save (C4) lives in the backend now: vaultFs.writeTextFile writes a hidden
  // sibling temp and renames it over the target, so a crash mid-write can only leave an
  // orphan ".<name>.tmp-…", never a truncated note. On failure the error is rethrown
  // so flushPendingSave's catch retries (original stays intact).

  const flushPendingSave = async (blocks = true): Promise<void> => {
    // A drawing's or a sheet's edit still in its own save delay goes into the doc first,
    // while the view holds this note: every switch, close, move and quit comes here.
    // Not from the autosave timer (`blocks` false): a stroke's own save arms it, so while
    // drawing it forced the whole scene out every 800 ms instead of after the pause.
    if (blocks && viewRef.current) flushBlockSaves(viewRef.current);
    if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    await writeSave(pending, true);
  };

  /** Write one snapshot in its turn, after the writes of that note before it, from any pane
   *  — and not at all if a newer snapshot came meanwhile (noteSaves). Over `kept.base` for a
   *  save written again, else over the disk text this pane knows by its turn (another
   *  found there is kept as a .conflict copy first). `loud`: a failure says so — the
   *  timer's retries of it don't, every few seconds. */
  const writeSave = (pending: { path: string; content: string; gen: number }, loud: boolean, kept?: KeptSave): Promise<void> =>
    noteSaves.inTurn(pending.path, pending.gen, () => writeInTurn(pending, loud, kept)).then(() => {});
  const writeInTurn = async (pending: { path: string; content: string; gen: number }, loud: boolean, kept?: KeptSave): Promise<void> => {
    // Read in its turn: a write of the note just before it (this pane's, or another's —
    // adoptSaved) is what the disk holds now, not a change from elsewhere.
    // (Or the disk text a write before it kept as a .conflict copy, ours not landed since.)
    let base = kept ? kept.base : noteSaves.baseOf(pending.path, lastSavedContentRef.current.get(pending.path));
    try {
      // Diagnostic trail for the "tab overwrites another file" bug: record pane + path +
      // length the first time this pane writes a given file. Repeated autosaves to the
      // same file are skipped so typing doesn't flood the log; a mismatched (pane, path)
      // pair — the actual bug signal — still shows up.
      if (lastLoggedSavePathRef.current !== pending.path) {
        lastLoggedSavePathRef.current = pending.path;
        dlog(`[save] pane=${paneId} ${pending.path} len=${pending.content.length}`);
      }
      // C5: don't silently clobber a change made on disk since we loaded/saved (another
      // pane, Obsidian on the shared vault, a sync download). Preserve the external version
      // as <base>.conflict.<ext> (merge-UI recognized) before writing ours.
      const theirs = await keepConflictCopy(
        pending.path, pending.content, base,
        { readTextFile, writeTextFile, exists },
      ).catch((ce) => { console.error("conflict copy failed:", ce); return null; });
      if (theirs !== null) {
        // Kept aside, it's the text a retry of this save replaces: compared with the old
        // base, every retry of a write that kept failing made one more copy and said so.
        base = theirs;
        // …and so is it for the typing on after it, in any pane, until ours lands.
        noteSaves.copied(pending.path, theirs);
        showToast(t("\"{name}\" changed externally — their version saved as .conflict", { name: pending.path.split("/").pop() ?? "" }), "error");
      }
      await writeTextFile(pending.path, pending.content);
      // Record save-time / last-saved content ONLY after the write succeeds — doing it
      // up front poisoned the iCloud-echo guard (lastSavedContent) when the write failed.
      lastSaveTimeRef.current.set(pending.path, Date.now());
      lastSavedContentRef.current.set(pending.path, pending.content);
      // The vault-wide copy too: block-link hints, "Link to block" and the 🔗 list read
      // other notes from it, and a link pasted a minute ago must already be there.
      fileContentsMap.set(pending.path, pending.content);
      noteSaves.written(pending.path, pending.gen, pending.content);
      onSavedRef.current?.(paneId, pending.path, pending.content);
      // (A retry can write a note this pane doesn't show: the count is the shown one's.)
      if (pending.path === activeFileRef.current) onStatusChangeRef.current?.(paneId, pending.content.length);
    } catch (e) {
      // Kept and written again later — unless typed in since, here or in another pane:
      // that newer text holds it, and its own save writes it.
      if (noteSaves.failed(pending.path, { content: pending.content, base, gen: pending.gen })) noteSaves.retryLater(retryFailedSaves);
      console.error("Save failed:", e);
      const name = pending.path.split("/").pop() ?? pending.path;
      if (loud) showToast(t("Could not save \"{name}\": {error}", { name, error: e instanceof Error ? e.message : String(e) }), "error");
    }
  };

  /** A save that failed is never dropped: it's written again on a timer, 1 s, 2 s, 5 s…
   *  on — a lock on Windows clears by itself — and before a switch, a rename, a move or a
   *  quit. It stayed in the one pendingSaveRef slot, and the next keystroke in another note
   *  wrote over it. The kept saves are every pane's (noteSaves): a pane closed with one
   *  leaves it to the others, which open the note with that text. */
  const retryFailedSaves = (flush = false): Promise<unknown> => {
    // A flush (App's, every pane in turn) leaves the timer be and skips a save tried a
    // moment ago: each pane's flush tried them all again (noteSaves.takeStale).
    if (!flush) noteSaves.cancelRetry();
    return Promise.all((flush ? noteSaves.takeStale() : noteSaves.takeAll()).map(([path, kept]) => writeSave({ path, content: kept.content, gen: kept.gen }, false, kept)));
  };

  /** The newest text of `path` on disk, one write after another: this pane's queued save
   *  and a kept one that failed written now, after the writes of it under way in any pane.
   *  Resolves to the text still not written (it failed again), which a reader of the note
   *  takes over the disk's. */
  const settleSaveOf = async (path: string): Promise<string | undefined> => {
    // A stroke or a sheet edit still in its own save delay is this note's newest text too:
    // put into the doc now (while the view holds the note), it's the save written next. Not
    // flushed, it landed between a reader's read and its write (an AI answer under the
    // note): that write lost to it (the answer only in a .conflict copy) or, the stroke's
    // save written first, wrote the drawing back without the stroke.
    if (viewRef.current && shownPathRef.current === path && !loadingRef.current) flushBlockSaves(viewRef.current);
    if (pendingSaveRef.current?.path === path) await flushPendingSave();
    const kept = noteSaves.take(path);
    if (kept) await writeSave({ path, content: kept.content, gen: kept.gen }, false, kept);
    await noteSaves.settled(path);
    return noteSaves.kept(path)?.content;
  };
  /** Typed and not on disk yet: queued here, being written, or failed and waiting for a
   *  retry (in any pane). Against a change from elsewhere, this text wins (handleExternalChange). */
  const hasUnsavedOf = (path: string): boolean =>
    pendingSaveRef.current?.path === path || noteSaves.busy(path) || !!noteSaves.kept(path);

  /** Resolves false when the note couldn't be loaded (and no newer load took over). */
  const loadFileIntoEditor = async (path: string, shouldFocus = true, revealLine?: number, spot?: Spot): Promise<boolean> => {
    // A table cell being typed in holds text the doc hasn't seen: land it while the doc
    // is still this file's — later, view.focus() inside the load window would commit it
    // into a doc nobody saves any more.
    if (viewRef.current) { commitOpenTableCell(viewRef.current); finishDescartes(); }
    // Flush any pending save for the file we're leaving before loading the new one. (B1)
    void flushPendingSave();
    const seq = ++loadSeqRef.current;
    pendingLoadRef.current = path;
    editorHadInputRef.current = false;
    dlog(`[load] pane=${paneId} seq=${seq} path=${path}`);
    try {
      // The note's newest text may not be on disk yet: this pane's save of it (the note
      // opened again, or come back to while its save is under way) or another pane's,
      // typed a moment ago. Read before those landed, the note showed without that
      // typing, and the next save wrote that over the disk — its row clicked in the tree,
      // the note opened in a split.
      const [, elsewhere] = await Promise.all([settleSaveOf(path), onBeforeReadRef.current?.(paneId, path)]);
      // The remembered caret spots load once per session — first open waits for them too.
      const [disk] = await Promise.all([readTextFile(path), initCaretStore()]).finally(() => {
        if (seq === loadSeqRef.current) pendingLoadRef.current = null;
      });
      // Abandon if a newer load started while we were awaiting readTextFile
      if (seq !== loadSeqRef.current) { dlog(`[load] pane=${paneId} seq=${seq} STALE (current=${loadSeqRef.current}), aborting`); return true; }
      // C6: a non-empty file that reads back empty is almost always an incomplete iCloud
      // download. Refuse to load — showing an empty buffer would let the next edit + autosave
      // overwrite the real file with nothing. (A genuinely empty file has size 0 → no false +.)
      if (disk === "") {
        const info = await stat(path).catch(() => null);
        if (info && Number(info.size) > 0) {
          showToast(t("Could not read \"{name}\" (iCloud may still be downloading it). Try again later.", { name: path.split("/").pop() ?? "" }), "error");
          return seq !== loadSeqRef.current;
        }
      }
      // A save of it that failed again just now (here or in another pane), or typing queued
      // meanwhile, is newer than the disk: the note opens with that text, still to be written.
      const content = noteSaves.kept(path)?.content
        ?? (pendingSaveRef.current?.path === path ? pendingSaveRef.current.content : elsewhere ?? disk);
      dlog(`[load] pane=${paneId} ${path} seq=${seq} len=${content.length} prev=${activeFileRef.current}`);
      fileContentsMap.set(path, content);
      lastSavedContentRef.current.set(path, disk);
      activeFileRef.current = path;
      loadingRef.current = true; // open the load window; closed after the content dispatch below
      setActiveTabPath(path);
      const { fields } = parseFmFields(content);
      setFmFields(fields);
      const cnt = content.length;
      charCountRef.current = cnt;
      const fmEnd = getFmEnd(content);
      dlog(`[load] pane=${paneId} seq=${seq} calling onActiveFileChange path=${path}`);
      onActiveFileChange(paneId, path);
      onStatusChangeRef.current?.(paneId, cnt);
      setTimeout(() => {
        if (seq !== loadSeqRef.current) return;
        const view = viewRef.current;
        if (!view) return;
        if (shouldFocus) view.focus();
        const docLen = view.state.doc.length;
        // The caret goes back where it was when the note was last open (caretPersist.ts),
        // in the middle of the screen; a note never opened before starts at its end. A
        // jump to a given line (an alarm, a search hit) wins over both. Positions come
        // from toText() — CodeMirror can make the doc shorter than content.length when
        // line separators normalize (e.g., \r\n → \n), so the anchor must fit that doc.
        const text = view.state.toText(content);
        // The note on screen opened again (its row clicked, ⌘O, a link to itself) with
        // the same text: left as it is — the caret, the scroll, the folds and ⌘Z stay, and
        // only a jump asked for is made. Swapped in whole, it lost all of them.
        if (shownPathRef.current === path && view.state.doc.eq(text)) {
          if (seq === loadSeqRef.current) loadingRef.current = false;
          if (revealLine !== undefined) flashLine(view, revealLine);
          if (spot && !revealSpot(view, spot)) showToast(t("This spot is gone — its block was deleted or moved out"), "error");
          touchNote(path);
          return;
        }
        const caretSpot = revealLine === undefined && !spot ? caretFor(path) : null;
        const safeAnchor = caretSpot ? caretOffset(text, caretSpot, Math.min(getFmEnd(text.toString()), text.length)) : text.length;
        // The note leaving keeps its ⌘Z history; the one coming gets its own back, or a
        // fresh one (noteHistory.ts) — never the other's.
        const notes = noteHistoriesRef.current;
        if (shownPathRef.current) {
          notes.save(shownPathRef.current, view.state);
          // (A hidden pane has no scroll to keep: its top isn't a place the note was read at.)
          if (view.scrollDOM.clientHeight > 0) scrollSpotsRef.current.set(shownPathRef.current, view.scrollSnapshot());
        }
        // Back to a note shown before in this session: its lines as they were scrolled
        // then, rather than the caret centred (centerCaretOnLoad).
        const back = caretSpot ? scrollSpotsRef.current.get(path) : undefined;
        scrollBackRef.current = back ? { seq, effect: back } : null;
        shownPathRef.current = path;
        const giveHistory = () => {
          try { view.dispatch({ effects: notes.compartment.reconfigure(notes.forNote(path, view.state.doc.toString())) }); }
          catch (e) { console.error("[loadFileIntoEditor] history", e); }
        };
        try {
          view.dispatch({
            changes: { from: 0, to: docLen, insert: content },
            selection: { anchor: safeAnchor },
            scrollIntoView: !caretSpot && !spot,
            annotations: [skipFmGuard.of(true), programmaticLoad.of(true), Transaction.addToHistory.of(false)],
            effects: [imageContextEffect.of({ filePath: path }), notes.compartment.reconfigure([])],
          });
          giveHistory();
          // Centre a remembered spot in a frame of its own. Asked for in the transaction
          // that swaps the whole doc, the scroll is measured against line heights still
          // guessed for the new note, and a deep caret came out near the top.
          if (caretSpot) requestAnimationFrame(() => centerCaretOnLoad(seq));
          // Reveal (center + flash) only after the new content is in the doc
          if (revealLine !== undefined) flashLine(view, revealLine);
          // A block link: its spot, measured a frame later like the remembered caret.
          if (spot) requestAnimationFrame(() => {
            if (seq !== loadSeqRef.current) return;
            if (!revealSpot(view, spot)) showToast(t("This spot is gone — its block was deleted or moved out"), "error");
          });
        } catch (e) {
          console.error("[loadFileIntoEditor] dispatch failed", {
            path, docLen, contentLen: content.length, fmEnd, safeAnchor, error: e,
          });
          // Fallback: dispatch content without explicit selection
          try {
            view.dispatch({
              changes: { from: 0, to: view.state.doc.length, insert: content },
              annotations: [skipFmGuard.of(true), Transaction.addToHistory.of(false)],
              effects: [imageContextEffect.of({ filePath: path }), notes.compartment.reconfigure([])],
            });
          } catch (e2) {
            console.error("[loadFileIntoEditor] fallback dispatch also failed", e2);
          }
          giveHistory();
        }
        // Content is in the doc now — close the load window (unless a newer load owns it).
        if (seq === loadSeqRef.current) loadingRef.current = false;
        touchNote(path); // ⌘O lists the notes opened last on top
        // …and put back the sections this file had collapsed last time.
        void restoreFolds(path, seq, !!caretSpot || !!spot);
      }, 10);
      return true;
    } catch (e) {
      console.error("Failed to load file:", e);
      if (seq !== loadSeqRef.current) return true;
      // File moved/renamed/deleted out from under an open tab: drop the dead tab so it
      // stops erroring on every click/restore, and fall through to a sibling tab. Any other
      // error (no permission, a lock) is said as it is, not as "not found".
      if (tabsRef.current.some((t) => t.path === path)) {
        const name = path.split("/").pop() ?? "";
        showToast(isNotFoundError(e) ? t("File not found: {name}", { name }) : t("Could not open \"{name}\": {error}", { name, error: String(e) }), "error");
        removeTabsForPath(path);
      }
      return false;
    }
  };

  const removeTabsForPath = (pathOrDir: string) => {
    const current = tabsRef.current;
    const next = current.filter(
      (tb) => tb.path !== pathOrDir && !tb.path.startsWith(pathOrDir + "/")
    );
    dlog(`[tabs] pane=${paneId} removeTabsForPath ${pathOrDir}: ${current.length} → ${next.length} tabs`);
    if (next.length === current.length) return;
    setTabs(next);
    tabsRef.current = next;

    const activeWasDeleted =
      activeFileRef.current === pathOrDir ||
      (activeFileRef.current?.startsWith(pathOrDir + "/") ?? false);

    if (activeWasDeleted) {
      if (next.length > 0) {
        // The tab left of the closed one takes over — closing the last of a row used
        // to jump back to the very first tab.
        loadFileIntoEditor(tabAfterClose(current, next, activeFileRef.current)!, false);
      } else {
        // Its ⌘Z history is kept for when it opens again — saved from the emptied editor
        // on the next load, it was lost.
        if (shownPathRef.current && viewRef.current) noteHistoriesRef.current.save(shownPathRef.current, viewRef.current.state);
        shownPathRef.current = null;
        activeFileRef.current = null;
        setActiveTabPath(null);
        setFmFields([]);
        charCountRef.current = 0;
        onActiveFileChange(paneId, null);
        onStatusChangeRef.current?.(paneId, 0);
        const view = viewRef.current;
        if (view) {
          // The emptied editor, hidden under the empty screen, gets a history of its own
          // and lets go of the keyboard: ⌘Z put the closed note's text back into it, and
          // what was typed next went there, unseen and never saved.
          const notes = noteHistoriesRef.current;
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: "" },
            annotations: [skipFmGuard.of(true), programmaticLoad.of(true), Transaction.addToHistory.of(false)],
            effects: notes.compartment.reconfigure([]),
          });
          view.dispatch({ effects: notes.compartment.reconfigure(notes.empty()) });
          // Its DOM selection goes too: typing goes where the selection is, focus or not.
          if (view.hasFocus) view.contentDOM.blur();
          const domSel = view.contentDOM.ownerDocument.getSelection();
          if (domSel?.anchorNode && view.dom.contains(domSel.anchorNode)) domSel.removeAllRanges();
        }
      }
    } else {
      // Non-active tab closed: re-fire so App can persist the new tab list
      onActiveFileChange(paneId, activeFileRef.current);
    }
  };

  useImperativeHandle(ref, () => ({
    openFile: async (path: string, shouldFocus = true, spot?: Spot) => {
      closeGuardRef.current.add(path);
      setTimeout(() => closeGuardRef.current.delete(path), 300);
      const had = tabsRef.current.some((tb) => tb.path === path);
      setTabs((prev) => {
        if (prev.find((tb) => tb.path === path)) return prev;
        const label = path.split("/").pop()?.replace(/\.(md|base)$/, "") ?? path;
        const next = [...prev, { path, label }];
        tabsRef.current = next;
        return next;
      });
      // Not loaded (iCloud still downloading it): the tab it was given goes again.
      if (!(await loadFileIntoEditor(path, shouldFocus, undefined, spot)) && !had) removeTabsForPath(path);
    },
    switchFile: async (path: string, revealLine?: number, focus = true, spot?: Spot) => {
      // A note that fails to load gives back the tab it took: the note on screen stays,
      // and so does its tab (it went, and the next switch replaced an unrelated one).
      const before = tabsRef.current;
      // If file already open in a tab — just activate it, don't replace anything.
      setTabs((prev) => {
        if (prev.find((t) => t.path === path)) return prev;
        const label = path.split("/").pop()?.replace(/\.(md|base)$/, "") ?? path;
        if (prev.length === 0) {
          const next = [{ path, label }];
          tabsRef.current = next;
          return next;
        }
        const activeIdx = prev.findIndex((t) => t.path === activeFileRef.current);
        const replaceIdx = activeIdx !== -1 ? activeIdx : prev.length - 1;
        // A pinned tab keeps its file: the new one opens in a tab of its own.
        const next = isPinned(prev[replaceIdx].path)
          ? [...prev, { path, label }]
          : prev.map((t, i) => (i === replaceIdx ? { path, label } : t));
        tabsRef.current = next;
        return next;
      });
      if (!(await loadFileIntoEditor(path, focus, revealLine, spot)) && !before.some((tb) => tb.path === path)) {
        tabsRef.current = before;
        setTabs(before);
        onActiveFileChange(paneId, activeFileRef.current); // App keeps the tab list
      }
    },
    mirrorEdit: (path: string, changes: ChangeSet, content: string) => {
      const view = viewRef.current;
      if (!view || path !== activeFileRef.current || loadingRef.current) return;
      if (view.state.doc.toString() !== content) {
        const annotations = [skipFmGuard.of(true), programmaticLoad.of(true), Transaction.addToHistory.of(false)];
        let applied = false;
        // The very edit, so the caret and the selection here move as they should.
        if (changes.length === view.state.doc.length) {
          try { takeOutsideText(view, { changes, annotations }); applied = view.state.doc.toString() === content; } catch { applied = false; }
        }
        if (!applied) {
          // Out of step for some reason: take the other pane's text, the changed slice only
          // (diffed as the editor holds it — see handleExternalChange).
          takeOutsideText(view, { changes: outsideChanges(view.state, padDescartesEnd(content)), annotations });
        }
      }
      // A save of ours still queued would write the text without the other pane's edit:
      // it writes this text, as new as the other pane's snapshot. (One that failed and was
      // kept went when that pane typed — noteSaves.typed: its text holds it.)
      if (pendingSaveRef.current?.path === path) pendingSaveRef.current = { path, content: view.state.doc.toString(), gen: noteSaves.current(path) };
      setFmFields(parseFmFields(content).fields);
      charCountRef.current = content.length;
      onStatusChangeRef.current?.(paneId, content.length);
    },
    adoptSaved: (path: string, content: string) => {
      lastSavedContentRef.current.set(path, content);
      lastSaveTimeRef.current.set(path, Date.now());
      // (A kept save that failed is the writer's business, by its number — noteSaves.written:
      // dropped when that text holds it, else written over it later, never dropped unwritten.)
    },
    handleExternalChange: (path: string, content: string) => {
      if (path !== activeFileRef.current || !viewRef.current) return;
      // Compared and diffed as the editor holds it: a file ending right at a Descartes
      // square has no line after it, the editor does (it isn't saved just for that). The
      // last-saved guard keeps the file's own text: the same as ours but for that line,
      // it's the disk's known text all the same (else the next save took it for a
      // change from elsewhere and made a .conflict copy). Its line breaks are the
      // editor's too ("\n", whatever the file has): a CRLF note diffed raw differed from
      // its first line break on — the whole body replaced, folds lost, the caret at the top.
      const text = padDescartesEnd(asEditorText(content));
      if (viewRef.current.state.doc.toString() === text) { lastSavedContentRef.current.set(path, content); return; }
      // Disk holds exactly what we last wrote/loaded → the event is an echo of our
      // own save (iCloud touches files long after the 3s time guard expires). The
      // doc only differs because of newer unsaved typing — don't roll it back.
      if (content === lastSavedContentRef.current.get(path)) return;
      // Genuine remote change but the user has unsaved edits in flight: local wins,
      // the pending autosave will overwrite disk anyway. (App asks every pane on the note:
      // one pane's typing wins for all of them — see the watcher.)
      if (hasUnsavedOf(path)) return;
      // A table cell open meanwhile stays open: it writes where its row is when it
      // commits, and a rewrite of that very table hands its text to the clipboard. (No
      // commit here — that would close it mid-word and make this pull lose to local.)
      lastSavedContentRef.current.set(path, content);
      // Dispatch only the changed slice so CM6 preserves scroll and cursor naturally —
      // cut around a Descartes square it leaves as it is (outsideChanges: ⌘Z on it).
      takeOutsideText(viewRef.current, {
        changes: outsideChanges(viewRef.current.state, text),
        annotations: [skipFmGuard.of(true), programmaticLoad.of(true), Transaction.addToHistory.of(false)],
      });
      const { fields } = parseFmFields(content);
      setFmFields(fields);
      const cnt = content.length;
      charCountRef.current = cnt;
      onStatusChangeRef.current?.(paneId, cnt);
    },
    clearIfActive: (pathOrDir: string) => {
      // File/folder was deleted from disk: drop any pending save for it so the flush in
      // loadFileIntoEditor (when switching to the next tab) doesn't recreate it. (B1)
      const pending = pendingSaveRef.current;
      if (pending && (pending.path === pathOrDir || pending.path.startsWith(pathOrDir + "/"))) {
        if (saveTimerRef.current) { clearTimeout(saveTimerRef.current); saveTimerRef.current = null; }
        pendingSaveRef.current = null;
      }
      noteSaves.forget(pathOrDir);
      forgetPinned(pathOrDir);
      // A cell open in the deleted note must not be written: the save it makes would
      // bring the file back.
      const active = activeFileRef.current;
      if (viewRef.current && active && (active === pathOrDir || active.startsWith(pathOrDir + "/"))) {
        discardOpenTableCell(viewRef.current);
        // Nor the Descartes window's edit: the window goes, unwritten — it stayed over the
        // emptied editor, and its Done said the write had failed.
        descartesEditRef.current = null;
        descartesLiveRef.current = null;
        setDescartesEdit(null);
      }
      removeTabsForPath(pathOrDir);
    },
    getActiveFile: () => activeFileRef.current,
    // Remove a single tab (move-out semantics): flushes via loadFileIntoEditor when the
    // active tab leaves, and lets App clean up the pane if it becomes empty.
    removeTab: (path: string) => removeTabsForPath(path),
    flushSave: async () => {
      if (viewRef.current) { commitOpenTableCell(viewRef.current); landDescartes(); }
      // A write already under way (the autosave timer's) is waited for first: one that
      // fails is then kept for a retry (and seen by the quit's question). A quit during it
      // found nothing pending and went, the typing with it.
      await noteSaves.idle();
      // …and the saves that failed are tried once more: a rename, a move or a quit follows.
      // Not one tried a moment ago — just now, or by the pane App flushed before this one.
      // Every write under way is waited for too (a lock holds one for a second on Windows):
      // landing after a rename it brought the old path back, after a link rewrite or a
      // kanban move it put the old text over theirs.
      await Promise.all([flushPendingSave(), retryFailedSaves(true)]);
      await noteSaves.idle();
    },
    settleSave: settleSaveOf,
    hasUnsaved: hasUnsavedOf,
    historyOf: (path: string) => {
      const view = viewRef.current;
      if (view && shownPathRef.current === path && !loadingRef.current) noteHistoriesRef.current.save(path, view.state);
      return noteHistoriesRef.current.get(path);
    },
    adoptHistory: (path: string, kept: KeptHistory) => noteHistoriesRef.current.put(path, kept),
    // A failed write waits in noteSaves, not in the one pendingSaveRef slot; one still under
    // way (a quit's flush cut short on a slow disk) isn't on disk either.
    unsavedPaths: () => [...new Set([
      ...(pendingSaveRef.current ? [pendingSaveRef.current.path] : []),
      ...noteSaves.keptPaths(),
      ...noteSaves.busyPaths(),
    ])],
    // Close just the active tab (Cmd+W). Returns the closed path (for the reopen
    // history) or null when there was nothing to close.
    closeActiveTab: () => {
      const active = activeFileRef.current;
      if (!active) return null;
      if (isPinned(active)) { showToast(t("Tab is pinned — unpin it to close")); return null; }
      if (viewRef.current) { commitOpenTableCell(viewRef.current); finishDescartes(); }
      void flushPendingSave();
      removeTabsForPath(active);
      return active;
    },
    getTabs: () => tabsRef.current.map((t) => t.path),
    moveTab: (path: string, gap: number) => {
      const next = moveToGap(tabsRef.current, path, gap);
      if (next === tabsRef.current) return;
      tabsRef.current = next;
      setTabs(next);
    },
    restoreTabs: async (paths: string[], activeTab: string | null, shouldFocus = false) => {
      if (paths.length === 0) return;
      const fileExists = async (p: string) => { try { await stat(p); return true; } catch { return false; } };
      const checks = await Promise.all(paths.map(p => fileExists(p)));
      const validPaths = paths.filter((_, i) => checks[i]);
      if (validPaths.length === 0) return;
      validPaths.forEach(p => {
        closeGuardRef.current.add(p);
        setTimeout(() => closeGuardRef.current.delete(p), 300);
      });
      const newTabs: Tab[] = validPaths.map((p) => ({
        path: p,
        label: p.split("/").pop()?.replace(/\.(md|base)$/, "") ?? p,
      }));
      tabsRef.current = newTabs;
      setTabs(newTabs);
      const toLoad = activeTab && validPaths.includes(activeTab) ? activeTab : validPaths[validPaths.length - 1];
      await loadFileIntoEditor(toLoad, shouldFocus);
    },
    focus: () => viewRef.current?.focus(),
    getLastSaveTime: (path: string) => lastSaveTimeRef.current.get(path) ?? 0,
    pendingLoad: () => pendingLoadRef.current,
    hasHadInput: () => editorHadInputRef.current,
    resetHadInput: () => { editorHadInputRef.current = false; },
    isSearchOpen: () => isEditorSearchOpen,
    closeSearch: doCloseSearch,
    openSearch: doOpenSearch,
    openReplace: doOpenReplace,
    getCharCount: () => charCountRef.current,
    getEditorView: () => viewRef.current,
    blockClose: (ms: number) => { closeBlockedUntilRef.current = Date.now() + ms; },
    // Re-point any open tab whose path was moved/renamed (file OR folder prefix) so it
    // follows the file instead of becoming a dead tab. Migrates per-path caches too.
    retargetTab: (oldPath: string, newPath: string) => {
      const remap = (p: string): string =>
        p === oldPath ? newPath
        : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length)
        : p;
      let changed = false;
      const next = tabsRef.current.map((t) => {
        const np = remap(t.path);
        if (np === t.path) return t;
        changed = true;
        retargetFolds(t.path, np); // saved folds follow the file too
        retargetCaret(t.path, np); // …and so does the caret spot
        return { path: np, label: np.split("/").pop()?.replace(/\.(md|base)$/, "") ?? np };
      });
      retargetPinned(oldPath, newPath);
      // A debounced save still queued under the old path would recreate the old file
      // (a ghost copy holding the latest edits) or, for a renamed folder, fail on a
      // directory that no longer exists — and lose those edits on close.
      const pending = pendingSaveRef.current;
      if (pending && remap(pending.path) !== pending.path) {
        pendingSaveRef.current = { ...pending, path: remap(pending.path) };
      }
      // So do the failed saves waiting for a retry, and where the notes were scrolled.
      noteSaves.retarget(remap);
      for (const m of [scrollSpotsRef.current] as Map<string, unknown>[]) {
        for (const [k, v] of [...m]) { const nk = remap(k); if (nk !== k) { m.delete(k); m.set(nk, v); } }
      }
      // Kept ⌘Z histories follow too — a closed tab's as well, for when it opens again.
      noteHistoriesRef.current.retarget(remap);
      if (shownPathRef.current) shownPathRef.current = remap(shownPathRef.current);
      // …and the Descartes window open on it (the same window, not a new one): under the
      // old path its edit counted as another note's and was lost, at Done and at quit.
      const square = descartesEditRef.current;
      if (square?.path && remap(square.path) !== square.path) {
        const moved = { ...square, path: remap(square.path) };
        descartesEditRef.current = moved;
        setDescartesEdit(moved);
      }
      if (!changed) return;
      tabsRef.current = next;
      setTabs(next);
      const migrate = <V,>(m: Map<string, V>) => {
        for (const [k, v] of [...m]) { const nk = remap(k); if (nk !== k) { m.delete(k); m.set(nk, v); } }
      };
      migrate(fileContentsMap);
      migrate(lastSaveTimeRef.current);
      migrate(lastSavedContentRef.current);
      if (activeFileRef.current) {
        const na = remap(activeFileRef.current);
        if (na !== activeFileRef.current) {
          activeFileRef.current = na;
          setActiveTabPath(na);
          // Image widgets resolve relative paths against this. Without refreshing it
          // the moved note keeps resolving against its OLD folder, so every relative
          // image 404s until the file is reopened — the doc text is already correct.
          viewRef.current?.dispatch({ effects: imageContextEffect.of({ filePath: na }) });
        }
      }
    },
    insertCodeBlock: () => {
      if (!viewRef.current) return;
      const view = viewRef.current;
      const { state } = view;
      const plan = codeBlockInsertAt(state, state.selection.main.from, state.selection.main.to);
      view.dispatch({
        changes: plan.changes,
        selection: { anchor: plan.caret },
        userEvent: "input",
        scrollIntoView: true,
      });
      view.focus();
    },
    replaceRange: (from: number, to: number, text: string, expect?: string) => {
      if (!viewRef.current) return false;
      const view = viewRef.current;
      const docLen = view.state.doc.length;
      if (from < 0 || to > docLen || from > to) return false;
      // The file can be rewritten under the modal (watcher, sync) — refuse rather
      // than slice a hole into whatever moved into those offsets.
      if (expect !== undefined && view.state.doc.sliceString(from, to) !== expect) return false;
      // Deleting a block leaves "word  word" behind — swallow one adjacent space.
      let start = from;
      if (text === "" && start > 0 && view.state.doc.sliceString(start - 1, start) === " ") start -= 1;
      view.dispatch({ changes: { from: start, to, insert: text }, userEvent: "input" });
      view.focus();
      return true;
    },
    pageLinkPointInCell: () => (viewRef.current ? openCellLinkPoint(viewRef.current) : null),
    pasteFromMenu: (plain: string, html: string) => {
      const view = viewRef.current;
      if (!view) return;
      if (pasteText(view, plain, html) !== true && plain) {
        view.dispatch({ ...view.state.replaceSelection(plain), scrollIntoView: true, userEvent: "input.paste" });
      }
      view.focus();
    },
    insertAtCursor: (text: string) => {
      if (!viewRef.current) return;
      const view = viewRef.current;
      const sel = view.state.selection.main;
      view.dispatch({
        changes: { from: sel.from, to: sel.to, insert: text },
        selection: { anchor: sel.from + text.length },
        userEvent: "input",
      });
      view.focus();
    },
    insertCheckbox: () => {
      if (!viewRef.current) return;
      const view = viewRef.current;
      const sel = view.state.selection.main;
      const startLine = view.state.doc.lineAt(sel.from);
      const endLine = selectionEndLine(view.state);

      // Outline numbers ("1.2.") too: missing them, a box went in front of the box.
      const hasCb = (text: string) => /^\s*([-*+]|\d+(?:\.\d+)*\.)\s+\[[ xX]\]/.test(text);
      const removeCb = (text: string) => {
        const m = text.match(/^(\s*)([-*+]|\d+(?:\.\d+)*\.)\s+\[[ xX]\]\s?(.*)/);
        return m ? (`${m[1]}${m[3]}`).trimEnd() : text;
      };
      // Text that starts with a box of its own ("[ ] milk" pasted from elsewhere, or left
      // by the list toggle of old) gets the marker it lacks, not a second box.
      const bareBox = (text: string) => /^(\s*)(\[[ xX]\](?:\s|$).*)$/.exec(text);

      if (startLine.number === endLine.number) {
        const line = startLine;
        const text = line.text;
        if (!text.trim()) {
          const insert = "- [ ] ";
          view.dispatch({ changes: { from: line.from, to: line.to, insert }, selection: { anchor: line.from + insert.length }, userEvent: "input" });
        } else if (hasCb(text)) {
          view.dispatch({ changes: { from: line.from, to: line.to, insert: removeCb(text) }, userEvent: "input" });
        } else {
          const m = text.match(/^(\s*)([-*+]|(?:\d+\.)+)\s+(.*)/);
          const bare = bareBox(text);
          if (m) {
            const newText = `${m[1]}${m[2]} [ ] ${m[3]}`;
            const newAnchor = line.from + m[1].length + m[2].length + 5;
            view.dispatch({ changes: { from: line.from, to: line.to, insert: newText }, selection: { anchor: newAnchor }, userEvent: "input" });
            sortTasks(view, newAnchor);
          } else if (bare) {
            view.dispatch({ changes: { from: line.from + bare[1].length, insert: "- " }, userEvent: "input" });
          } else {
            const insert = "- [ ] ";
            view.dispatch({ changes: { from: line.from, to: line.from, insert }, selection: { anchor: line.from + insert.length }, userEvent: "input" });
          }
        }
      } else {
        const lines = [];
        for (let ln = startLine.number; ln <= endLine.number; ln++) {
          const l = view.state.doc.line(ln);
          if (l.text.trim()) lines.push(l);
        }
        const allHave = lines.length > 0 && lines.every(l => hasCb(l.text));
        const changes: { from: number; to: number; insert: string }[] = [];
        for (const line of lines) {
          if (allHave) {
            changes.push({ from: line.from, to: line.to, insert: removeCb(line.text) });
          } else if (!hasCb(line.text)) {
            const m = line.text.match(/^(\s*)([-*+]|(?:\d+\.)+)\s+(.*)/);
            const bare = bareBox(line.text);
            const newText = m ? `${m[1]}${m[2]} [ ] ${m[3]}` : bare ? `${bare[1]}- ${bare[2]}` : `- [ ] ${line.text.trim()}`;
            changes.push({ from: line.from, to: line.to, insert: newText });
          }
        }
        if (changes.length > 0) view.dispatch({ changes, userEvent: "input" });
      }
      setTimeout(() => view.focus(), 50);
    },
    insertCallout: () => { if (viewRef.current) insertCallout(viewRef.current); },
    insertList: () => { if (viewRef.current) toggleListMarkers(viewRef.current, false); },
    insertNumberedList: () => { if (viewRef.current) toggleListMarkers(viewRef.current, true); },
    toggleBold: () => { if (viewRef.current) toggleMark(viewRef.current, "**"); },
    toggleItalic: () => { if (viewRef.current) toggleMark(viewRef.current, "*"); },
    toggleStrikethrough: () => { if (viewRef.current) toggleMark(viewRef.current, "~~"); },
  }));

  handleCheckedEnterRef.current = checkedTaskEnter;

  useEffect(() => {
    dlog(`[pane-lifecycle] MOUNT pane=${paneId}`);
    return () => { dlog(`[pane-lifecycle] UNMOUNT pane=${paneId}`); };
  }, [paneId]);

  useEffect(() => {
    if (!editorContainerRef.current || viewRef.current) return;
    dlog(`[pane-lifecycle] VIEW CREATE pane=${paneId}`);

    try {
      viewRef.current = new EditorView({
        doc: "",
        parent: editorContainerRef.current,
        extensions: [
          EditorView.lineWrapping,
          Prec.highest(keymap.of([
            // Both pairs: basicSetup's defaultKeymap owns Alt-Arrow (the usual "move line"
            // shortcut, and the only one that survives macOS — Ctrl-Arrow is Mission
            // Control there), so leaving it on the stock command left the fold bug live.
            { key: "Ctrl-ArrowUp", run: moveLineUpKeepingFolds },
            { key: "Ctrl-ArrowDown", run: moveLineDownKeepingFolds },
            { key: "Alt-ArrowUp", run: moveLineUpKeepingFolds },
            { key: "Alt-ArrowDown", run: moveLineDownKeepingFolds },
            // Copy the line (what the guide promises), but a collapsed item goes whole —
            // defaultKeymap's command copied its head and left the children it hides.
            { key: "Shift-Alt-ArrowUp", run: copyLineUpKeepingFolds },
            { key: "Shift-Alt-ArrowDown", run: copyLineDownKeepingFolds },
            // Delete-line as a whole is gone — nobody asked for ⌘⇧K. What ⌘⌫/⌘⌦ do is left
            // to the platform: deleteCollapsedItem only answers on a collapsed item, where it
            // takes the children it hides, and returns false everywhere else so the OS binding
            // underneath still runs. Mac only: Ctrl+⌫ on Windows deletes a word, and on a
            // collapsed heading it took the whole section.
            { key: "Mod-Shift-k", run: () => true },
            { mac: "Cmd-Backspace", run: deleteCollapsedItem },
            { mac: "Cmd-Delete", run: deleteCollapsedItem },
            { key: "Mod-z", run: undo, preventDefault: true },
            { key: "Mod-y", run: redo, preventDefault: true },
            { key: "Mod-Shift-z", run: redo, preventDefault: true },
            // The same toggle as bold and italic: a second press takes the marks off (it
            // stacked "~~~~" before).
            { key: "Mod-Shift-x", run: (view) => toggleMark(view, "~~") },
            {
              key: "Mod-f",
              run: () => { doOpenSearch(); return true; }
            },
            {
              key: "Mod-Shift-f",
              run: () => { doOpenReplace(); return true; }
            },
            // ⌘G / ⇧⌘G (and F3) go to the next / previous match of the last search, as in
            // any Mac app — the bar open or not. Left to basicSetup they opened CodeMirror's
            // own bare search panel under the note, and ⌘⌥G its "Go to line" one.
            { key: "Mod-g", run: () => { findAgain(true); return true; }, shift: () => { findAgain(false); return true; } },
            { key: "F3", run: () => { findAgain(true); return true; }, shift: () => { findAgain(false); return true; } },
            { key: "Mod-Alt-g", run: () => true },
            // Taken here, not left to the webview: WebKit and WebView2 would run their own
            // bold/italic editing command on the contenteditable.
            { key: "Mod-b", run: (view) => toggleMark(view, "**") },
            { key: "Mod-i", run: (view) => toggleMark(view, "*") },
            // As in Obsidian: tick the task on the caret's line, or make the line a task.
            { key: "Mod-l", run: toggleTasks },
            // ⌘K links, as in Notion, Docs and Obsidian: the selected words, the word at
            // the caret, or — in a link already — its address.
            { key: "Mod-k", run: () => { onLinkShortcutRef.current?.(paneId); return true; } },
            {
              key: "Enter",
              // Windows' emoji picker (Win+.) commits its character as a composition
              // and lets the confirming Enter through as well — running our handler
              // then writes the symbol a second time. Nothing we do on Enter is worth
              // doing mid-composition, so step aside and let the IME finish. An open
              // "/" list is the Enter's too: this keymap runs before it, and on a ticked
              // task the pick made a new empty task instead.
              run: (view) => (view.composing || completionStatus(view.state) === "active" ? false : handleCheckedEnterRef.current(view)),
            },
            // PyCharm-style "tab out of brackets": jump the caret past a closing run
            // ("]]" of a wiki-link, or ")"/"]" of a regular link) when its opener is on
            // the line. Falls through to list indentation when not before a closer.
            {
              key: "Tab",
              run: (view) => {
                if (completionStatus(view.state) === "active") return false;
                const sel = view.state.selection.main;
                if (!sel.empty) return false;
                const line = view.state.doc.lineAt(sel.head);
                const col = sel.head - line.from;
                const n = bracketSkipCount(line.text.slice(0, col), line.text.slice(col), false);
                if (n === 0) return false;
                view.dispatch({ selection: { anchor: sel.head + n }, scrollIntoView: true });
                return true;
              },
            },
            // → jumps past the whole "]]" of a wiki-link in one press (single-char nav otherwise).
            {
              key: "ArrowRight",
              run: (view) => {
                const sel = view.state.selection.main;
                if (!sel.empty) return false;
                const line = view.state.doc.lineAt(sel.head);
                const col = sel.head - line.from;
                const n = bracketSkipCount(line.text.slice(0, col), line.text.slice(col), true);
                if (n === 0) return false;
                view.dispatch({ selection: { anchor: sel.head + n }, scrollIntoView: true });
                return true;
              },
            },
          ])),
          Prec.high(listIndentKeymap),
          // The "/" menu is a CodeMirror tooltip, and CodeMirror places a fixed one
          // at the coordinates it measured — client pixels, which
          // the interface zoom then multiplies a second time (see uiZoom.ts): the menu
          // drifted below the caret and, past ~130%, off the window. Anchoring it to a
          // parent switches CodeMirror to absolute placement, where it divides by the
          // scale it measures off that parent, so the menu sits on the caret at any
          // zoom. The space is the real window, not documentElement (WebKit reports
          // that one in the zoomed system, which would clip the menu away instead).
          tooltips({
            position: "absolute",
            parent: document.body,
            tooltipSpace: () => ({ top: 0, left: 0, bottom: window.innerHeight, right: window.innerWidth }),
          }),
          Prec.high(autocompletion({
            // The slash menu. Page links come from it (Link to page) and from ⌘P —
            // typed "[[" no longer opens a list of notes (see plainDoubleBracket).
            override: [
            // Slash menu: "/" at the start of a line or after a space lists quick
            // inserts + every registered command/plugin, narrowing as you type (CM
            // filters by label). A slash inside a word stays text (slashQueryStart).
            (context: CompletionContext): CompletionResult | null => {
              const line = context.state.doc.lineAt(context.pos);
              const start = slashQueryStart(line.text.slice(0, context.pos - line.from));
              if (start < 0) return null;

              // `from` points just after the "/"; we delete from `from - 1` to also
              // remove the slash itself.
              // Replace the whole "/…" with `tpl` and drop the caret in the first body cell.
              // Remove the "/…" then run a command (insert text / open a plugin, etc.).
              const runCommand = (cmd: Command) =>
                (view: EditorView, _: Completion, from: number, to: number) => {
                  rememberRun(cmd.id);
                  view.dispatch({ changes: { from: from - 1, to, insert: "" }, userEvent: "input" });
                  // The command goes into this editor: App gives each of them this editor
                  // as the one with the keys (pinCommands), where its inserts go first
                  // (insertPaneId) — no need to make this pane the active one, which sent a
                  // note opened next (⌘O) beside a board.
                  cmd.callback();
                };
              // The commands run lately (here or in ⌘P) head the menu under "Recent", the
              // rest follow in their own order below a divider; with nothing run yet it's
              // one plain list. Typing narrows both groups, recent ones staying on top.
              const cmds = slashCommandsRef.current;
              const { recent, rest } = slashOrder(cmds, recentCommandIds());
              const option = (cmd: Command, boost: number, section?: CompletionSection): Completion => ({
                label: cmd.name, type: "keyword", apply: runCommand(cmd), boost, ...(section ? { section } : {}),
              });
              const recentSection: CompletionSection = { name: t("Recent"), rank: 0 };
              const options: Completion[] = recent.length
                ? [...recent.map((cmd, i) => option(cmd, 99 - i, recentSection)), ...rest.map((cmd, i) => option(cmd, rest.length - i, SLASH_REST_SECTION))]
                : cmds.map((cmd, i) => option(cmd, cmds.length - i));
              // from after the "/" so CM matches the typed text against bare labels.
              return { from: line.from + start, options, validFor: SLASH_QUERY };
            }],
            activateOnTyping: true,
          })),
          withColumnSelection(setupWithoutHistory),
          clickSelection,
          noteHistoriesRef.current.extension(),
          spellCompartmentRef.current.of(spellcheckExtension(spellcheckRef.current)),
          // CodeMirror's own words: the folded-block marker's tooltip and the gutter arrows.
          EditorState.phrases.of({
            "folded code": t("folded code"),
            unfold: t("unfold"),
            "Fold line": t("Fold line"),
            "Unfold line": t("Unfold line"),
          }),
          Prec.highest(syntaxHighlighting(linkHighlightStyle)),
          markdown({ base: markdownLanguage, codeLanguages: languages }),
          // Fold any list/checklist item that has nested children (markdown's own
          // fold service still handles headings). Caret on the line + foldKeymap
          // (Ctrl-Shift-[ / ]) or the hover arrow in the gutter toggles it.
          foldService.of((state, lineStart) => {
            const start = state.doc.lineAt(lineStart);
            const endIdx = listFoldEndLine(
              (n) => (n >= 0 && n < state.doc.lines ? state.doc.line(n + 1).text : undefined),
              state.doc.lines,
              start.number - 1,
            );
            if (endIdx < 0) return null;
            return { from: start.to, to: state.doc.line(endIdx + 1).to };
          }),
          foldedLineHintPlugin,
          foldNumMarkerField,
          foldNumWindowFollower,
          foldOnLineNumberClick,
          caretOutOfNewFolds,
          Prec.highest(EditorView.theme({
            "&": { height: "100%", fontSize: "var(--editor-font-size, 18px)", backgroundColor: "#1b1916" },
            ".cm-scroller": {
              fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Monaco, Consolas, monospace',
              overflow: "auto",
            },
            // The body text used to inherit #d4d4d4 from <body>; stating it here
            // keeps the file a touch calmer than the app chrome around it.
            // The bottom padding lets the last line scroll up toward the middle of the
            // screen, not stay pinned to the window's edge while typing at the end.
            // --app-height, not vh: WebKit doesn't rescale vh under the UI zoom.
            ".cm-content": { padding: "18px 20px calc(var(--app-height, 100vh) * 0.4)", lineHeight: "1.55", color: "#bcbcbc" },
            "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
              backgroundColor: "rgba(216, 164, 74, 0.34) !important",
            },
            ".cm-gutters": {
              backgroundColor: "#171512",
              color: "#2b2b2b",
              border: "none",
              borderRight: "none",
              paddingRight: "0px",
              minWidth: "0px",
              fontSize: "8px",
            },
            ".cm-activeLineGutter": { backgroundColor: "transparent", color: "#666" },
            ".cm-lineNumbers": { minWidth: "0 !important" },
            ".cm-lineNumbers .cm-gutterElement": { padding: "0 5px !important", minWidth: "0 !important", textAlign: "center", borderRadius: "var(--radius)", transition: "background 0.12s, color 0.12s" },
            // Folding is driven by the line number itself (foldNumMarkerField +
            // foldOnLineNumberClick); the stock arrow gutter is hidden in App.css,
            // where the selector can out-specify CM's `.ͼ1 .cm-gutter` !important.
            // Foldable line: faint tint, and only the number under the pointer lights
            // up — hovering the gutter used to brighten every foldable line at once.
            // Folded lines stay lit like an active tab, so collapsed content is
            // visible at a glance.
            ".cm-lineNumbers .cm-num-foldable": { cursor: "pointer", backgroundColor: "rgba(164, 101, 0, 0.05)", color: "#454545" },
            ".cm-lineNumbers .cm-num-foldable:hover": { backgroundColor: "rgba(164, 101, 0, 0.4)", color: "#ddd" },
            ".cm-lineNumbers .cm-num-folded": { backgroundColor: "rgba(164, 101, 0, 0.15)", color: "#9c7132" },
            ".cm-activeLine": { backgroundColor: "rgba(255,255,255,0.005)" },
            "&.cm-focused .cm-cursor": {
              borderLeft: "1.5px solid #aeafad",
              width: "0",
              backgroundColor: "transparent",
              opacity: "1",
            },
            ".cm-meta": { color: "#a46500" },
            ".cm-keyword": { color: "#a46500" },
            ".cm-atom": { color: "#a46500" },
            ".cm-comment": { color: "#555" },
            ".cm-processing, .cm-string, .cm-labelName": { color: "#a46500" },
            ".cm-search-match": { backgroundColor: "rgba(216, 164, 74, 0.2)", borderRadius: "var(--radius)" },
            // Other occurrences of the selected word: a faint fill under a bright
            // outline, so they catch the eye while the filled selection itself stays
            // the brightest thing on screen. One hue (#d8a44a) at three alphas ties
            // the two together. `outline` (not `border`) keeps the matches from
            // shifting the text layout. Drawn by livePreview (any case, one line, words);
            // basicSetup's own matches (`cm-selectionMatch`: exact case, any selection,
            // across lines) are drawn as nothing — @codemirror/search, which would turn
            // them off, isn't a package of ours.
            ".cm-textMatch": {
              backgroundColor: "rgba(216, 164, 74, 0.12)",
              outline: "1px solid rgba(216, 164, 74, 0.8)",
              outlineOffset: "-1px",
              borderRadius: "var(--radius)",
            },
            ".cm-selectionMatch": { backgroundColor: "transparent" },
            ".cm-image-widget": { display: "inline-block", position: "relative", verticalAlign: "middle", lineHeight: "0", margin: "4px 0", userSelect: "none", cursor: "default" },
            ".cm-image-img": { display: "block", maxWidth: "100%", borderRadius: "var(--radius)" },
            // Amber and square: a pale round dot read as part of the picture, or an emoji.
            ".cm-image-resize-handle": { position: "absolute", bottom: "3px", right: "3px", width: "10px", height: "10px", background: "#a46500", boxShadow: "0 0 0 1px rgba(0, 0, 0, 0.35)", borderRadius: "2px", cursor: "se-resize", fontSize: "8px", lineHeight: "10px", textAlign: "center", color: "#333" },
            ".cm-content .cm-link, .cm-content .cm-url, .cm-content .cm-live-link": {
              color: "#00ccff !important",
              textDecoration: "none !important"
            },
          })),
          flashLineField,
          ...livePreviewExtensions,
          calloutExtension,
          descartesExtension,
          fenceGuardExtension,
          // Drawn blocks (a drawing, a sheet) are one widget: no caret goes into their code.
          drawnBlockKinds.of(() => pluginManagerRef.current?.getBlockRenderers()),
          codeBlockCopyExtension(() => pluginManagerRef.current?.getBlockRenderers() || new Map()),
          editorSearchEffect,
          markdownBlocksExtension(() => pluginManagerRef.current?.getBlockRenderers() || new Map()),
          // The third-backtick expander is fenceGuard's now (fenceTyping): only alone on a
          // line — mid-sentence it split the line round an unclosed fence — and "```python"
          // + Enter gives the block its language instead of a first line "python".
          // Typing `=` over a selection wraps it instead of replacing it, and keeps the
          // selection — so a second `=` wraps again and yields ==text== (the Obsidian
          // behaviour). Without this the caret-level auto-close in livePreview.ts turned
          // the second `=` into `====` sitting in front of the word. Not in code, where
          // markup means nothing: there the `=` just replaces the selection.
          EditorView.inputHandler.of((view, from, to, text) => {
            if (text !== "=" || from === to || inCodeText(view.state, from)) return false;
            view.dispatch({
              changes: [
                { from, to: from, insert: "=" },
                { from: to, to, insert: "=" },
              ],
              // Selection stays on the original text (now shifted right by the opening `=`).
              selection: { anchor: from + 1, head: to + 1 },
              userEvent: "input",
              annotations: skipFmGuard.of(true),
            });
            return true;
          }),
          // Same for quotes and backticks: typing one over a selection wraps it instead of
          // wiping it. CM6's closeBrackets covers the straight `'` and `"`, but not the
          // backtick nor the typographic quotes macOS substitutes as you type.
          EditorView.inputHandler.of((view, from, to, text) => {
            const pair = WRAP_PAIRS[text];
            if (!pair || from === to) return false;
            // In code, * _ ~ are just characters: typed over a selection they replace it.
            if (/^[*_~]$/.test(text) && inCodeText(view.state, from)) return false;
            const [open, close] = pair;
            view.dispatch({
              changes: [
                { from, to: from, insert: open },
                { from: to, to, insert: close },
              ],
              // Selection stays on the original text, shifted right by the opening quote.
              selection: { anchor: from + open.length, head: to + open.length },
              userEvent: "input",
              annotations: skipFmGuard.of(true),
            });
            return true;
          }),
          EditorView.domEventHandlers({
            // Our menu replaces WebKit's (spelling, fonts, speech, Inspect — nothing a note
            // needs). A right-click outside the selection first drops the caret where it
            // landed, so "insert" items put things there. Empty text = no selection.
            contextmenu: (event, view) => {
              const cb = onSelectionContextMenuRef.current;
              if (!cb) return false;
              if (wantsSpellMenu(event, view)) return false; // the system's, with suggestions
              event.preventDefault();
              let sel = view.state.selection.main;
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
              if (pos != null && (sel.empty || pos < sel.from || pos > sel.to)) {
                view.dispatch({ selection: { anchor: pos } });
                sel = view.state.selection.main;
                // macOS WebKit selects the word under the pointer (past a line's end: the
                // line break) before this event, and CodeMirror reads that DOM selection
                // back a moment later — the filter below keeps the caret here meanwhile.
                caretHoldRef.current = { pos, until: Date.now() + 400 };
              }
              view.focus();
              const text = sel.empty ? "" : view.state.doc.sliceString(sel.from, sel.to).trim();
              cb(text, event.clientX, event.clientY);
              return true;
            },
            paste: (event, view) => {
              const pasted = event.clipboardData?.getData("text/plain") ?? "";
              const html = event.clipboardData?.getData("text/html") ?? "";
              const done = pasteText(view, pasted, html);
              if (done === "plain") return false; // the plain text, pasted as usual
              if (done) { event.preventDefault(); return true; }
              const items = event.clipboardData?.items;
              if (!items) return false;
              for (const item of Array.from(items)) {
                if (item.type.startsWith("image/")) {
                  handleImagePasteRef.current?.(item, view);
                  return true;
                }
              }
              return false;
            },
            // A dropped file isn't inserted as its text (fileDropGuard.ts; one from outside the
            // app has stopped at the window already).
            drop: (event) => ignoreFileDrop(event),
            mousedown: (event, view) => {
              // Right button: macOS WebKit selects the word under the pointer (past a
              // line's end, the line break — the whole row lit up). The menu places the
              // caret itself (contextmenu below), so the press does nothing. Unless the
              // system's menu comes instead: its suggestions are for that selected word.
              if (event.button === 2) {
                if (wantsSpellMenu(event, view)) return false;
                event.preventDefault();
                return true;
              }
              const linkEl = (event.target as HTMLElement).closest(".cm-live-link") as HTMLElement | null;
              if (linkEl) {
                // Only block the default caret placement when the click lands on a resolvable
                // wiki-link — otherwise (e.g. clicking the line end past a trailing link)
                // preventDefault would swallow the caret with nothing to open. Resolve from the
                // link element's doc position, not click coords (see the click handler).
                const name = wikiNameFromEl(view, linkEl);
                if (name && resolveWikiLink([...fileContentsMap.keys()], name, activeFileRef.current)) {
                  // Prevent cursor from moving into [[...]] on click — otherwise
                  // cursorInside fires, brackets expand, and click handler can't find the link.
                  event.preventDefault();
                  return false;
                }
              }
              // Caret-placement fix for CM6's posAtCoords collapse on task lines (see
              // correctedClickPos). Only a plain single left-click (our count, see
              // clickSelect); let modified clicks, double/triple-click and drag-select
              // fall through to CM6.
              if (event.button === 0 && clickCount(event) === 1 &&
                  !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
                const fixed = correctedClickPos(view, event.clientX, event.clientY);
                if (fixed != null) {
                  event.preventDefault();
                  view.dispatch({ selection: { anchor: fixed } });
                  view.focus();
                }
              }
              return false;
            },
            click: (event, view) => {
              const target = event.target as HTMLElement;
              // Wiki-link: resolve from the link element itself, not the click coordinates.
              // Coord hit-testing (posAtCoords + the horizontalDist guard below) misfires on
              // task lines, where the checkbox widget replaces "[ ]" with a narrower box and
              // shifts coordsAtPos enough to fail the guard — so wiki-links never opened there.
              const liveLinkEl = target.closest(".cm-live-link") as HTMLElement | null;
              if (liveLinkEl) {
                const filename = wikiNameFromEl(view, liveLinkEl);
                if (filename) {
                  // Collision-aware resolution (same resolver as table-nav / autocomplete),
                  // not a raw first-basename match that opened a random file on name clashes.
                  const dest = resolveWikiLink([...fileContentsMap.keys()], filename, activeFileRef.current);
                  if (dest) {
                    event.preventDefault();
                    const isMeta = event.metaKey || event.ctrlKey;
                    if (isMeta && onAddPane) onAddPane(dest, "vertical");
                    else if (onSwitchFile) onSwitchFile(paneId, dest);
                    else onActiveFileChange(paneId, dest);
                    // Back to this editor only if the note opened here: one already shown in
                    // another pane takes the focus there (App's onSwitchFile).
                    setTimeout(() => { if (activeFileRef.current === dest || pendingLoadRef.current === dest) viewRef.current?.focus(); }, 50);
                    return true;
                  }
                }
              }
              const isLinkElement = target.closest(".cm-link, .cm-url, .tok-link, .tok-url");
              if (!isLinkElement || target.classList.contains("cm-line") || target.classList.contains("cm-content")) {
                return false;
              }
              const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
              if (pos == null) return false;
              const coords = view.coordsAtPos(pos);
              if (coords) {
                const horizontalDist = Math.min(
                  Math.abs(event.clientX - coords.left),
                  Math.abs(event.clientX - coords.right)
                );
                if (horizontalDist > 7) return false;
              }
              const line = view.state.doc.lineAt(pos);

              const tree = syntaxTree(view.state);
              const node = tree.resolveInner(pos, 1);
              let linkNode: typeof node | null = node;
              while (linkNode && !["Link", "ReferenceLink", "URL", "LinkUrl"].includes(linkNode.name)) {
                linkNode = linkNode.parent;
              }
              if (linkNode) {
                let url = "";
                if (["URL", "LinkUrl"].includes(linkNode.name)) {
                  url = view.state.doc.sliceString(linkNode.from, linkNode.to);
                } else {
                  let current = linkNode.firstChild;
                  while (current) {
                    if (["URL", "LinkUrl"].includes(current.name)) {
                      url = view.state.doc.sliceString(current.from, current.to);
                      break;
                    }
                    current = current.nextSibling;
                  }
                }
                if (url) {
                  let cleanUrl = url.trim();
                  if (cleanUrl.startsWith("(") && cleanUrl.endsWith(")")) cleanUrl = cleanUrl.slice(1, -1);
                  if (cleanUrl.match(/^(https?:\/\/|mailto:)/i)) {
                    event.preventDefault();
                    event.stopPropagation();
                    openUrl(cleanUrl).catch(console.error);
                    return true;
                  }
                }
              }
              const urlRegex = /(https?:\/\/[^\s)\]"']+)|(mailto:[^\s)\]"']+)/g;
              let m;
              while ((m = urlRegex.exec(line.text)) !== null) {
                const start = line.from + m.index;
                const end = start + m[0].length;
                if (pos >= start && pos <= end) {
                  event.preventDefault();
                  event.stopPropagation();
                  openUrl(m[0]).catch(console.error);
                  return true;
                }
              }
              return false;
            }
          }),
          EditorState.transactionFilter.of((tr) => {
            const oldDoc = tr.startState.doc;
            // Window big enough for large frontmatter (was 500 — a note with many FM
            // fields exceeded it, so the guard silently switched off). Kept bounded to
            // avoid scanning huge docs. Cf. getFmBlockEnd's line cap in livePreview.
            const sample = oldDoc.sliceString(0, Math.min(8000, oldDoc.length));
            const fmMatch = sample.match(/^(\uFEFF)?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n)?/);
            if (!fmMatch) return tr;
            const fmEnd = fmMatch[0].length;
            if (tr.docChanged) {
              if (tr.annotation(skipFmGuard)) return tr;
              const clipped: { from: number; to: number; insert: string }[] = [];
              let needsClip = false;
              let blocked = false;
              tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
                if (fromA >= fmEnd) {
                  clipped.push({ from: fromA, to: toA, insert: inserted.toString() });
                } else if (toA <= fmEnd) {
                  needsClip = true;
                } else {
                  needsClip = true;
                  // A deletion reaching into the YAML keeps its body part. A replacement
                  // can't be cut that way: its text was written for the whole range —
                  // put after the YAML it doubled what it held of it (a line moved up
                  // past the closing "---" wrote one more "---" every time).
                  if (inserted.length > 0) blocked = true;
                  else clipped.push({ from: fmEnd, to: toA, insert: "" });
                }
              });
              if (blocked) return [];
              if (needsClip) {
                if (clipped.length === 0) return [];
                return { changes: clipped, selection: { anchor: fmEnd } };
              }
            }
            if (tr.selection) {
              const sel = tr.selection.main;
              if (sel.head < fmEnd || sel.anchor < fmEnd) {
                return [tr, {
                  selection: { anchor: Math.max(fmEnd, sel.anchor), head: Math.max(fmEnd, sel.head) },
                }];
              }
            }
            return tr;
          }),
          // Right-click caret hold: a selection-only change arriving right after the
          // right-click is WebKit's word selection read back — keep the caret instead.
          EditorState.transactionFilter.of((tr) => {
            const hold = caretHoldRef.current;
            if (!hold || tr.docChanged || !tr.selection) return tr;
            if (Date.now() > hold.until) { caretHoldRef.current = null; return tr; }
            const pos = Math.min(hold.pos, tr.startState.doc.length);
            const sel = tr.selection.main;
            if (sel.empty && sel.head === pos) return tr;
            return { selection: { anchor: pos } };
          }),
          // An edit that empties the note body (Delete on the last empty line, Backspace
          // of its last char) gets an empty line put back, caret on it — otherwise the
          // hidden YAML has no line below it and is shown raw. See emptyBodyPad.
          EditorState.transactionFilter.of((tr) => {
            if (!tr.docChanged || tr.annotation(skipFmGuard) || tr.annotation(programmaticLoad)) return tr;
            const doc = tr.newDoc;
            if (doc.length > 8000) return tr;
            const pad = emptyBodyPad(doc.toString());
            if (!pad) return tr;
            const bodyStart = doc.length + pad.length - 1;
            return [tr, { changes: { from: doc.length, insert: pad }, selection: { anchor: bodyStart }, sequential: true }];
          }),
          // Keep block-rendered fences (excalidraw/univer) intact: block any edit
          // that would pull a protected opening fence off the start of its line
          // (e.g. deleting the newline before it), which would turn the drawing
          // back into raw ``` text.
          EditorState.transactionFilter.of((tr) => {
            if (!tr.docChanged) return tr;
            // Internal block ops (delete-block ✕, embed self-save) carry this
            // annotation and keep fences valid — never fight them.
            if (tr.annotation(skipFmGuard)) return tr;
            const renderers = pluginManagerRef.current?.getBlockRenderers();
            if (!renderers || renderers.size === 0) return tr;
            const protectedLangs = new Set([...renderers.keys()]);
            const oldDoc = tr.startState.doc;
            const openings: number[] = [];
            for (let i = 1; i <= oldDoc.lines; i++) {
              const line = oldDoc.line(i);
              const m = line.text.match(/^\s*`{3,}\s*(\S+)\s*$/);
              if (m && protectedLangs.has(m[1])) openings.push(line.from);
            }
            if (openings.length === 0) return tr;
            const newDoc = tr.newDoc;
            for (const pos of openings) {
              const mapped = tr.changes.mapPos(pos, 1);
              const line = newDoc.lineAt(mapped);
              const offset = mapped - line.from;
              const before = line.text.slice(0, offset);
              const after = line.text.slice(offset);
              // Block ONLY a real merge: the fence still exists but now has text
              // before it on the same line. If the fence was fully removed (block
              // deleted), `after` has no backticks → allow the deletion through.
              if (before.trim() !== "" && /^\s*`{3,}/.test(after)) {
                return [];
              }
            }
            return tr;
          }),
          // Persist folds as the user toggles them (see foldPersist.ts). Skipped while
          // we're restoring saved folds ourselves, and while a file is being loaded —
          // the doc there still belongs to the previous file.
          EditorView.updateListener.of((update) => {
            if (restoringFoldsRef.current || loadingRef.current) return;
            const foldChanged = update.transactions.some((tr) =>
              tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect)),
            );
            // Edits above a fold shift its line number, and an edit of its head line changes
            // the text it is found by on reopen (foldPersist.ts) — re-record on doc changes
            // too, but only when one of those moved, or every keystroke writes the store.
            if (!foldChanged && !update.docChanged) return;
            const path = activeFileRef.current;
            if (!path) return;
            const lines = foldedStartLines(update.state);
            const saved = foldedLinesFor(path);
            if (!foldChanged && lines.length === 0 && saved.length === 0) return;
            const heads: FoldHeads = Object.fromEntries(lines.map((n) => [n, headPrint(update.state.doc.line(n).text)]));
            const savedHeads = foldHeadsFor(path);
            if (!foldChanged && sameFoldList(lines, saved) && lines.every((n) => savedHeads?.[n] === heads[n])) return;
            rememberFolds(path, lines, heads, yamlLinesOf(update.state));
          }),
          // The YAML panel follows the YAML when it changes in the text itself — ⌘Z of a
          // panel edit, an F1 template that brings its own. Loads, reloads and the panel's
          // own edits set the panel themselves.
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            if (update.transactions.some((tr) => tr.annotation(programmaticLoad) || tr.annotation(fmPanelEdit))) return;
            const yaml = yamlBlock(update.state.doc.sliceString(0, 20000));
            if (yaml === yamlBlock(update.startState.doc.sliceString(0, 20000))) return;
            setFmFields(parseFmFields(yaml).fields);
          }),
          // Remember where the caret is, for the next time this note opens. Not while a
          // file loads (the doc may still be the previous one) or for the load itself.
          EditorView.updateListener.of((update) => {
            if (!update.selectionSet || loadingRef.current) return;
            if (update.transactions.some((tr) => tr.annotation(programmaticLoad))) return;
            const path = activeFileRef.current;
            if (!path) return;
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            rememberCaret(path, line.number, head - line.from);
          }),
          // The find bar's "2/3" follows the selection, however it moved. A match lit in a
          // table is let go by any other move or edit.
          EditorView.updateListener.of((update) => {
            if (tableHitRef.current !== null && (update.docChanged || update.selectionSet)
              && !update.transactions.some((tr) => tr.isUserEvent("select.search"))) {
              tableHitRef.current = null;
              markTableSearchHit(update.view, null);
              markDescartesHit(update.view, null);
            }
            if ((update.selectionSet || update.docChanged) && searchOpenRef.current && searchQueryRef.current) syncSearchIndexRef.current();
          }),
          // The status bar's counts, a moment after typing or selecting stops — counting a
          // long note on every keystroke isn't worth it.
          EditorView.updateListener.of((update) => {
            if (!update.docChanged && !update.selectionSet) return;
            if (statsTimerRef.current) clearTimeout(statsTimerRef.current);
            statsTimerRef.current = setTimeout(() => {
              const view = viewRef.current;
              if (!view) return;
              const { doc } = view.state;
              // A drawing's, a sheet's or a vault plugin's block isn't words (textStats.ts).
              const blocks = pluginManagerRef.current?.getBlockRenderers();
              // A caret move leaves the note's counts as they were: only the selection's are
              // new. Recounted, a long note with emoji or Devanagari took tens of ms a move.
              const langs = blocks ? [...blocks.keys()].join("\n") : "";
              const known = noteStatsRef.current;
              const note = known && known.doc === doc && known.langs === langs ? known.stats : noteStats(doc.toString(), blocks);
              noteStatsRef.current = { doc, langs, stats: note };
              const picked = view.state.selection.ranges.filter((r) => !r.empty).map((r) => view.state.sliceDoc(r.from, r.to)).join("\n");
              const sel = picked ? textStats(picked, blocks) : null;
              onStatsChangeRef.current?.(paneId, { ...note, selWords: sel?.words ?? 0, selChars: sel?.chars ?? 0 });
            }, 200);
          }),
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            // Programmatic doc replacements (file open, tab switch, external reload,
            // clear-on-close) must not schedule an autosave (B5) and must not cancel a
            // pending save for the file we're switching away from (B1).
            if (update.transactions.some((tr) => tr.annotation(programmaticLoad))) return;
            // Inside the load window the doc still holds the previous file's content while
            // activeFileRef already points at the new one — never snapshot that mismatch.
            if (loadingRef.current) return;
            const isUserInput = update.transactions.some(
              (tr) => tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("undo") || tr.isUserEvent("redo")
            );
            if (isUserInput) editorHadInputRef.current = true;
            const cnt = update.state.doc.length;
            charCountRef.current = cnt;
            onStatusChangeRef.current?.(paneId, cnt);
            const path = activeFileRef.current;
            if (!path) return;
            // Another note's save still queued here (typed into as this one opened) is written
            // now — the slot is one, and taking it dropped that typing. This note's own failed
            // save is in the text being typed: the snapshot below writes it.
            const queued = pendingSaveRef.current;
            if (queued && queued.path !== path) void writeSave(queued, true);
            // Snapshot the content now so flushPendingSave always writes the right file. (B1)
            // Numbered: older snapshots of the note, in any pane, aren't written or kept after it.
            pendingSaveRef.current = { path, content: update.state.doc.toString(), gen: noteSaves.typed(path) };
            // The same note open in another pane takes the edit at once — through the
            // disk it came seconds late, or never (a pane that had just saved ignores the
            // watcher), and the two wrote over each other into .conflict copies.
            onLocalEditRef.current?.(paneId, path, update.changes, pendingSaveRef.current.content);
            // Links to blocks taken away or put back: the marks they point at follow them.
            // Only the changed lines are read, and only when one holds a "#^".
            let before = "";
            let after = "";
            update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
              const a = update.startState.doc;
              const b = update.state.doc;
              before += a.sliceString(a.lineAt(fromA).from, a.lineAt(toA).to) + "\n";
              after += b.sliceString(b.lineAt(fromB).from, b.lineAt(toB).to) + "\n";
            });
            if (before.includes("#^") || after.includes("#^")) {
              const { removed, added } = blockRefDiff(before, after);
              if (removed.length || added.length) onBlockLinksEditedRef.current?.(path, removed, added);
            }
            if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
            saveTimerRef.current = setTimeout(() => { void flushPendingSave(false); }, 800);
          }),
        ],
      });
    } catch (e) {
      console.error("EditorView init failed:", e);
    }

    return () => {
      dlog(`[pane-lifecycle] VIEW DESTROY pane=${paneId}`);
      if (viewRef.current) { commitOpenTableCell(viewRef.current); finishDescartes(); }
      void flushPendingSave();
      // One more try of the saves that failed. Failing again, they stay in noteSaves, not
      // with this pane: the other panes see that text (hasUnsaved, opening the note), the
      // app's retry timer goes on with it, and typing it over in another pane supersedes it.
      void retryFailedSaves();
      viewRef.current?.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!viewRef.current) return;

    registerAlarmEdit(viewRef.current, (from, to, spec, raw) => alarmEditCallbackRef.current(from, to, spec, raw));
    registerDescartesEdit(viewRef.current, (block, focus) => {
      const view = viewRef.current;
      if (!view) return;
      const raw = view.state.doc.sliceString(block.from, block.to);
      startDescartesSession(view, block);
      setDescartesEdit((prev) => ({ id: (prev?.id ?? 0) + 1, path: activeFileRef.current, block, raw, focus }));
    });
    registerPageLinkEdit(viewRef.current, (from, to) => pageLinkEditCallbackRef.current(from, to));
    registerPageLinkNav(viewRef.current, (target, mode, phrase) => pageLinkNavCallbackRef.current(target, mode, phrase));
    registerPageLinkExists(viewRef.current, (note) => !!resolveWikiLink([...fileContentsMap.keys()], note, activeFileRef.current)
      || (!isNoteTarget(note) && !!resolveWikiLink(previewFilesRef.current?.() ?? [], note, activeFileRef.current)));
    registerBlockPreview(viewRef.current, (target) => blockPreviewRef.current(target));
    registerAnchorClick(viewRef.current, (id, x, y) => anchorClickRef.current(id, x, y));
    registerLinkMenu(viewRef.current, (info, x, y) => linkMenuCallbackRef.current(info, x, y));
    registerTableColEdit(viewRef.current, (t) => tableColEditCallbackRef.current(t));
    registerCellImagePaste(viewRef.current, (blob, type) => saveImageRef.current(blob, type));
    registerTableFiles(viewRef.current, () => Array.from(fileContentsMap.keys()));
    // The root first: registering the images redraws them, and `![](path)` ones read only inside it.
    registerVaultRoot(viewRef.current, () => vaultPathRef.current);
    registerVaultImages(viewRef.current, () => getVaultImagesRef.current());
  }, []);

  // Check spelling switched in Settings: every open editor follows at once.
  useEffect(() => {
    spellcheckRef.current = spellcheck;
    viewRef.current?.dispatch({ effects: spellCompartmentRef.current.reconfigure(spellcheckExtension(spellcheck)) });
  }, [spellcheck]);

  /** ⌘G: the next (or previous) match of the last thing searched for; with nothing
   *  searched yet, the find bar. */
  const findAgain = (forward: boolean) => {
    const q = lastSearchRef.current;
    if (q) findNextMatch(q, forward);
    else doOpenSearch();
  };

  /** Show the match at `at`: selected — or, in a table or a Descartes square, where the
   *  caret can't go, its cell (the square) lit and scrolled to (tableHitRef then stands
   *  for the selection; ⇧Enter went round the square's match for ever). */
  const goToMatch = (view: EditorView, at: number, length: number) => {
    // A square lit before goes dark whichever this one is (a table's cell too).
    const cell = markTableSearchHit(view, at);
    const table = cell ?? markDescartesHit(view, cell ? null : at);
    if (cell) markDescartesHit(view, null);
    tableHitRef.current = table ? at : null;
    if (table) {
      // The match selected before lets go — kept, it looked like the current one too.
      const head = view.state.selection.main.head;
      view.dispatch({ selection: { anchor: head }, effects: EditorView.scrollIntoView(table.from, { y: "center" }), userEvent: "select.search" });
      syncSearchIndexRef.current(); // no selection moved: the "2/3" isn't recounted by itself
    } else {
      // Kept clear of the bar, which floats over the note's top right: a match scrolled in
      // from above stopped right under it, hidden — that one, or one already under it, goes
      // just below it. Only that one: CM's yMargin works on both edges, and with the bar's
      // height every match near the bottom scrolled too (into a short pane's bar again).
      const top = view.scrollDOM.getBoundingClientRect().top;
      const bar = paneRef.current?.querySelector(".editor-search-panel")?.getBoundingClientRect();
      const over = bar && bar.bottom > top ? bar : null; // the bar, where it covers the note
      const c = over && view.coordsAtPos(at), e = c && view.coordsAtPos(at + length, -1);
      const under = !!over && (c ? c.top < over.bottom && (e ?? c).right > over.left : at < view.viewport.from);
      const room = over ? over.bottom - top + 8 : 0;
      // Moved by the scroller alone, not by CM's y:"start", when the match is on screen or
      // the scroller can't make the whole move (the note's first rows): CM then scrolls the
      // scroller's ancestors the rest of the way, and any slack one has — 5 px in
      // .editor-wrapper when the status bar's text wraps in a narrow window — slid the
      // interface up under the title bar, for good.
      const byHand = under && (!!c || view.documentTop + view.lineBlockAt(at).top - top + view.scrollDOM.scrollTop * view.scaleY < room);
      view.dispatch({
        selection: { anchor: at, head: at + length },
        effects: byHand ? [] : EditorView.scrollIntoView(at, under ? { y: "start", yMargin: room } : {}),
        userEvent: "select.search",
      });
      if (byHand && over) {
        const now = c && (view.coordsAtPos(at) ?? c); // as the selection redrew its line
        view.scrollDOM.scrollTop = now ? view.scrollDOM.scrollTop - (over.bottom + 8 - now.top) / view.scaleY : 0;
      }
    }
  };

  const findNextMatch = (q: string, forward = true, from?: number) => {
    const view = viewRef.current;
    if (!q || !view) return;
    const sel = view.state.selection.main;
    const doc = view.state.doc.toString();
    const hit = tableHitRef.current;
    const start = from ?? (hit !== null ? (forward ? hit + 1 : hit) : forward ? sel.head : sel.from);
    const at = nextMatch(doc, q, getFmEnd(doc), start, forward);
    if (at === -1) return;
    goToMatch(view, at, q.length);
  };

  /** Recount and re-light the matches after the document changed under them. */
  const refreshMatches = (q: string) => {
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    setEditorSearchCount(q ? findMatches(doc, q, getFmEnd(doc), MATCH_CAP + 1).length : 0);
    view.dispatch({ annotations: searchAnnotation.of(q) });
  };

  /** The find bar's "2/3": how many matches there are now, and which one the selection
   *  sits on. Counted again on every edit — matches deleted (or typed) while the bar was
   *  open kept the old total, and ↑/↓ didn't fix it. */
  const syncSearchIndex = () => {
    const view = viewRef.current;
    const q = searchQueryRef.current;
    if (!view || !q || !searchOpenRef.current) { setEditorSearchIndex(-1); return; }
    const sel = view.state.selection.main;
    const doc = view.state.doc.toString();
    const at = findMatches(doc, q, getFmEnd(doc), MATCH_CAP + 1);
    const hit = tableHitRef.current;
    setEditorSearchCount(at.length);
    setEditorSearchIndex(hit !== null ? at.indexOf(hit) : sel.to - sel.from === q.length ? at.indexOf(sel.from) : -1);
  };
  syncSearchIndexRef.current = syncSearchIndex;
  handleEditorSearchRef.current = (q: string) => handleEditorSearch(q);

  const handleEditorSearch = (q: string) => {
    setEditorSearchQuery(q);
    searchQueryRef.current = q;
    if (q) lastSearchRef.current = q;
    const view = viewRef.current;
    if (!view) return;
    // A table cell lit for the last query goes dark when this one finds nothing there —
    // nothing else touches it without a selection or an edit.
    const dropTableHit = () => {
      if (tableHitRef.current === null) return;
      tableHitRef.current = null;
      markTableSearchHit(view, null);
      markDescartesHit(view, null);
    };
    if (!q) {
      dropTableHit();
      setEditorSearchCount(0);
      setEditorSearchIndex(-1);
      view.dispatch({ annotations: searchAnnotation.of("") });
      return;
    }
    const doc = view.state.doc.toString();
    // From under the YAML: it's edited in the panel, the caret can't go there, and a
    // match in it stuck the search on the note's first line.
    const matches = findMatches(doc, q, getFmEnd(doc), MATCH_CAP + 1);
    if (matches.length === 0) dropTableHit();
    setEditorSearchCount(matches.length);
    if (matches.length > 0) {
      const sel = view.state.selection.main;
      const isAlreadyOnMatch = doc.slice(sel.from, sel.to).toLowerCase() === q.toLowerCase();
      // On from the caret, as TextEdit, VS Code and Obsidian search — the note's first
      // match lost the place, and every keystroke went back to it.
      const typed = typedFromRef.current;
      const anchor = typed && typed.from === sel.from && typed.to === sel.to ? typed.anchor : sel.from;
      if (!isAlreadyOnMatch) {
        // Past the counted ones only the next match is looked for: every match of the note,
        // listed on each keystroke, was hundreds of thousands for one letter in a long note.
        goToMatch(view, nextMatch(doc, q, getFmEnd(doc), anchor, true, matches), q.length);
      }
      const now = view.state.selection.main;
      typedFromRef.current = { anchor, from: now.from, to: now.to };
    }
    view.dispatch({ annotations: searchAnnotation.of(q) });
    syncSearchIndex();
  };

  /** Replace the match the caret is sitting on, then step to the next one. With the
   *  caret anywhere else this is just "find next" — nothing is rewritten unseen. */
  const doReplaceCurrent = () => {
    const view = viewRef.current;
    if (!view || !editorSearchQuery) return;
    // The match lit in a table, or the selection.
    const hit = tableHitRef.current;
    const sel = hit !== null ? { from: hit, to: hit + editorSearchQuery.length } : view.state.selection.main;
    const selected = view.state.doc.sliceString(sel.from, sel.to);
    const onMatch =
      selected.length > 0 &&
      selected.toLowerCase() === editorSearchQuery.toLowerCase() &&
      sel.from >= getFmEnd(view.state.doc.toString());
    // In a Descartes square the text is its window's — a replace there didn't happen.
    if (onMatch && descartesBlocks(view.state).some((b) => b.from <= sel.from && sel.to <= b.to)) {
      showToast(t("This match is in a Descartes square — change it in the square's window"), "info");
      findNextMatch(editorSearchQuery, true, sel.to);
      return;
    }
    if (onMatch) {
      // In a table, written as a cell writes it: a pipe typed as the replacement would split
      // the cell, a backslash ending it escape the cell's wall (tablePipesEscaped).
      const [change] = tablePipesEscaped(view.state, [{ from: sel.from, to: sel.to, insert: editorReplaceValue }]);
      const end = change.from + change.insert.length;
      const tr = view.state.update({
        changes: change,
        ...(hit === null ? { selection: { anchor: end } } : {}),
        scrollIntoView: hit === null,
        userEvent: "input.replace",
      });
      // Text the editor keeps whole (a code block's hidden fence line, a callout's mark,
      // a table's hidden "| --- |" row): said so, not a replace that silently didn't happen.
      if (!madeAsPlanned(tr, [change]) || !passingChanges(view.state, [change], "input.replace").length) {
        showToast(t("This match is in hidden markup — left as is"), "info");
        findNextMatch(editorSearchQuery, true, sel.to);
        return;
      }
      view.dispatch(tr);
      refreshMatches(editorSearchQuery);
      findNextMatch(editorSearchQuery, true, end);
      return;
    }
    findNextMatch(editorSearchQuery, true);
  };

  /** Every match in the file, in one transaction — so one undo takes them all back. */
  const doReplaceAll = () => {
    const view = viewRef.current;
    if (!view || !editorSearchQuery) return;
    const doc = view.state.doc.toString();
    const all = tablePipesEscaped(view.state, planReplaceAll(doc, editorSearchQuery, editorReplaceValue, getFmEnd(doc)));
    // Not the matches in text the editor keeps whole — a code block's hidden fence line,
    // a callout's mark, a Descartes square (its window edits it): one refused by its
    // guard made the whole replace bounce while the bar counted them all.
    const changes = passingChanges(view.state, all, "input.replace");
    const tr = view.state.update({ changes, scrollIntoView: true, userEvent: "input.replace" });
    const ok = madeAsPlanned(tr, changes);
    const left = all.length - (ok ? changes.length : 0);
    const leftNote = tp("{n} match left as is (hidden markup or a Descartes square)|{n} matches left as is (hidden markup or a Descartes square)", left);
    if (!ok) {
      showToast(left ? leftNote : t("Nothing to replace"), "info");
      return;
    }
    view.dispatch(tr);
    refreshMatches(editorSearchQuery);
    const done = tp("Replaced {n} match|Replaced {n} matches", changes.length);
    showToast(left ? `${done} · ${leftNote}` : done, "success");
  };

  /** Keys both of the find bar's fields take before their own; true when handled. An IME's
   *  are its: WebKit sends the Enter that picks a candidate with isComposing already false
   *  (hence keyCode 229 too), and it replaced the match with half-typed text or stepped
   *  past one, its Esc closed the bar. ⌘G / ⇧⌘G (F3 / ⇧F3) step through the matches, as
   *  the arrows' tooltips say — the editor's keymap has them, but keys typed here never
   *  reach it. */
  const searchFieldKey = (e: React.KeyboardEvent<HTMLInputElement>): boolean => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return true;
    const f3 = e.key === "F3" && !e.metaKey && !e.ctrlKey && !e.altKey;
    if (!f3 && !isModLetter(e, "g")) return false;
    e.preventDefault();
    findNextMatch(editorSearchQuery, !e.shiftKey);
    return true;
  };

  const handleFmChange = (key: string, value: string) => {
    // Its list lines are gone once it's edited (the key is "key: value" now): kept, they
    // showed again over an emptied field, and the next keystroke wrote "[a, b]x".
    const newFields = fmFields.map((f) => (f.key === key ? { ...f, value, list: undefined } : f));
    setFmFields(newFields);
    if (activeFileRef.current && onFmChange) {
      onFmChange(paneId, activeFileRef.current, key, value);
    }
    if (!viewRef.current) return;
    // Non-destructive: edit only the one targeted key, line by line. The old path
    // rebuilt the whole block from parseFmFields (which flattens YAML), silently
    // dropping list/multiline values of every other key on each panel edit. And only
    // that slice of the text, so collapsed sections and the caret stay put.
    const edit = fmFieldEdit(viewRef.current.state, key, value);
    if (edit) viewRef.current.dispatch(edit);
  };

  // × and middle click both land here; a pinned tab ignores them.
  const closeTab = (path: string) => {
    if (isPinned(path)) return;
    if (Date.now() < closeBlockedUntilRef.current) {
      dlog(`[close-blocked] post-drag guard active, ignoring click on ${path.split('/').pop()}`);
      return;
    }
    if (closeGuardRef.current.has(path)) return;
    // As ⌘W does: a table cell being typed in is kept, and the typing is saved now.
    if (path === activeFileRef.current && viewRef.current) {
      commitOpenTableCell(viewRef.current);
      finishDescartes();
      void flushPendingSave();
    }
    onTabClosed?.(paneId, path);
    removeTabsForPath(path);
  };

  useEffect(() => {
    if (!tabMenu) return;
    const close = () => setTabMenu(null);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); close(); } };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", close);
    };
  }, [tabMenu]);

  // Start a tab drag once the pointer moves past a small threshold, so a plain click
  // still switches tabs. App handles the drop (edge → split, center → move as tab).
  const handleTabMouseDown = (e: React.MouseEvent, path: string) => {
    if (e.button !== 0 || !onTabDragStart) return;
    e.preventDefault(); // prevent text selection while dragging
    tabDownRef.current = { path, x: e.clientX, y: e.clientY, dragging: false };
    const onMove = (ev: MouseEvent) => {
      const d = tabDownRef.current;
      if (!d || d.dragging) return;
      if (Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 5) {
        d.dragging = true;
        onTabDragStart(d.path);
      }
    };
    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      setTimeout(() => { tabDownRef.current = null; }, 0);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return (
    <div
      ref={paneRef}
      className={`editor-pane${isActive ? " editor-pane--active" : ""}`}
    >
      {tabs.length > 0 && (
        <div
          className={`tab-bar${tabDropGap === tabs.length ? " tab-bar--drop-end" : ""}`}
          data-tab-bar-pane={paneId}
        >
          {tabs.map((tab, i) => {
            const pinned = pinnedTabs.has(tab.path);
            return (
              <div
                key={tab.path}
                className={`tab${activeTabPath === tab.path ? " tab--active" : ""}${pinned ? " tab--pinned" : ""}${tabDropGap === i ? " tab--drop-before" : ""}`}
                onMouseDown={(e) => {
                  // Middle button: no autoscroll cursor (Windows) — it closes on release.
                  if (e.button === 1) { e.preventDefault(); return; }
                  handleTabMouseDown(e, tab.path);
                }}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); closeTab(tab.path); } }}
                onClick={() => {
                  if (tabDownRef.current?.dragging) return; // was a drag, not a click
                  if (activeFileRef.current !== tab.path) loadFileIntoEditor(tab.path, true);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabMenu({ x: toCssPx(e.clientX), y: toCssPx(e.clientY), path: tab.path });
                }}
                title={pinned ? `${tab.path}\n${t("Pinned — right-click to unpin")}` : tab.path}
              >
                <span className="tab-label">{tab.label}</span>
                {pinned ? (
                  <span className="tab-pin" aria-label={t("Pinned")}>
                    <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor"><path d="M10.5 1.5 14.5 5.5 12.8 6.2 10.3 8.7 10.6 12 9.4 13.2 6.6 10.4 2.9 14.1 1.9 13.1 5.6 9.4 2.8 6.6 4 5.4 7.3 5.7 9.8 3.2Z"/></svg>
                  </span>
                ) : (
                  <button
                    className="tab-close"
                    onClick={(e) => { e.stopPropagation(); closeTab(tab.path); }}
                  >×</button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {tabMenu && (
        <div
          className="context-menu"
          style={{ top: tabMenu.y, left: tabMenu.x }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div
            className="context-menu-item"
            onClick={() => { setPinned(tabMenu.path, !pinnedTabs.has(tabMenu.path)); setTabMenu(null); }}
          >
            {pinnedTabs.has(tabMenu.path) ? t("Unpin tab") : t("Pin tab")}
          </div>
          {!pinnedTabs.has(tabMenu.path) && (
            <div className="context-menu-item" onClick={() => { closeTab(tabMenu.path); setTabMenu(null); }}>{t("Close tab")}</div>
          )}
        </div>
      )}

      {fmFields.length > 0 && activeTabPath && (
        <FrontmatterPanel
          fields={fmFields}
          templateFields={templateFieldsFor(activeTabPath)}
          onChange={handleFmChange}
          onPicked={() => { if (viewRef.current && !viewRef.current.hasFocus) viewRef.current.focus(); }}
        />
      )}

      <div ref={editorContainerRef} className="editor-container" />

      {isEditorSearchOpen && (
        <div className="editor-search-panel">
          <div className="editor-search-row">
            <input
              ref={editorSearchInputRef}
              placeholder={t("Find...")}
              value={editorSearchQuery}
              onChange={(e) => handleEditorSearch(e.target.value)}
              onKeyDown={(e) => {
                if (searchFieldKey(e)) return;
                if (e.key === "Escape") doCloseSearch();
                else if (e.key === "Enter") {
                  e.preventDefault();
                  findNextMatch(editorSearchQuery, !e.shiftKey);
                }
              }}
            />
            {editorSearchQuery && (
              <span className="editor-search-count">
                {editorSearchIndex >= 0 ? `${editorSearchIndex + 1}/` : ""}
                {editorSearchCount > MATCH_CAP ? `${MATCH_CAP}+` : editorSearchCount}
              </span>
            )}
            {/* Mouse users had no way through the matches but Enter. The press keeps the
                focus in the field (preventDefault), so typing goes on there. */}
            <button
              className="editor-search-btn editor-search-nav"
              disabled={!editorSearchQuery || editorSearchCount === 0}
              title={t("Previous match ({keys})", { keys: IS_MAC ? "⇧Enter, ⇧⌘G" : "Shift+Enter, Shift+F3" })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => findNextMatch(editorSearchQuery, false)}
            >↑</button>
            <button
              className="editor-search-btn editor-search-nav"
              disabled={!editorSearchQuery || editorSearchCount === 0}
              title={t("Next match ({keys})", { keys: IS_MAC ? "Enter, ⌘G" : "Enter, F3" })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => findNextMatch(editorSearchQuery, true)}
            >↓</button>
            <button className="editor-search-close" title={t("Close (Esc)")} onClick={doCloseSearch}>✕</button>
          </div>
          {isReplaceOpen && (
            <div className="editor-search-row">
              <input
                ref={editorReplaceInputRef}
                placeholder={t("Replace with...")}
                value={editorReplaceValue}
                onChange={(e) => setEditorReplaceValue(e.target.value)}
                onKeyDown={(e) => {
                  if (searchFieldKey(e)) return;
                  if (e.key === "Escape") doCloseSearch();
                  else if (e.key === "Enter") {
                    e.preventDefault();
                    if (e.metaKey || e.ctrlKey) doReplaceAll();
                    else doReplaceCurrent();
                  }
                }}
              />
              <button className="editor-search-btn" onClick={doReplaceCurrent} title={t("Replace this match, then find the next one (Enter)")}>
                {t("Replace")}
              </button>
              <button className="editor-search-btn" onClick={doReplaceAll} title={t("Replace every match in the note (Cmd/Ctrl+Enter)")}>
                {t("All")}
              </button>
            </div>
          )}
        </div>
      )}
      {descartesEdit && descartesSquare && (
        <DescartesModal key={descartesEdit.id} square={descartesSquare} focus={descartesEdit.focus}
          onChange={(sq) => { descartesLiveRef.current = sq; }} onDone={finishDescartes} onDelete={() => finishDescartes(null)} />
      )}
    </div>
  );
});

EditorPane.displayName = "EditorPane";
export default EditorPane;
