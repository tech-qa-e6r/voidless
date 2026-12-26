// Callouts: a part of a note on a coloured ground, with a title — as in Obsidian and
// Confluence. Put in from "/" or ⌘P; the colour is picked with the button in the block's
// top right corner. In the file it is two comment lines round the note's own lines:
//
//   <!-- callout #4c8dff --> Title
//   …ordinary lines: tasks, tables, code, links work in here as anywhere else…
//   <!-- /callout -->
//
// Obsidian and GitHub hide the comments and show the text, uncoloured. Here the comment
// lines are hidden, the head line holds the title, and one rounded panel is drawn behind
// the whole block (a layer below the text, so code blocks and tables inside keep theirs).

import { Annotation, EditorState, Prec, Range, StateField, type Extension, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, keymap, layer, type DecorationSet, type LayerMarker } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { isAiHead } from "./automation/nodeAi";
import { t } from "./i18n";
import { showToast } from "./toast";
import { toCssPx } from "./uiZoom";

export const CALLOUT_HEAD_RE = /^<!-- callout (#[0-9a-fA-F]{6}) -->( ?)/;
export const CALLOUT_FOOT_RE = /^<!-- \/callout -->\s*$/;
const FENCE_RE = /^\s*(?:```|~~~)/;

/** The colours on offer; any other comes from the colour picker. */
export const CALLOUT_COLORS = ["#4c8dff", "#2fb6a6", "#4caf50", "#e5b931", "#f08a24", "#e5534b", "#9d7bea", "#9a948a"];
const DEFAULT_COLOR = CALLOUT_COLORS[0];
const LAST_COLOR_KEY = "voidless.calloutColor";

/** A callout by its two comment lines (1-based line numbers). */
export interface Callout { head: number; foot: number; color: string }

/** The callouts in a note: a head line, then the first foot line after it. One left open
 *  isn't drawn — its head stays plain text. Lines in a code block are code, not marks.
 *  Pure — see tests. */
export function findCallouts(lineAt: (n: number) => string, lines: number): Callout[] {
  const out: Callout[] = [];
  let open: { head: number; color: string } | null = null;
  let fenced = false;
  for (let n = 1; n <= lines; n++) {
    const text = lineAt(n);
    if (FENCE_RE.test(text)) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (!open) {
      const m = CALLOUT_HEAD_RE.exec(text);
      if (m) open = { head: n, color: m[1].toLowerCase() };
    } else if (CALLOUT_FOOT_RE.test(text)) {
      out.push({ head: open.head, foot: n, color: open.color });
      open = null;
    }
  }
  return out;
}

/** How much of a head line is the hidden mark (the title starts after it). */
export function headMarkLength(text: string): number {
  return CALLOUT_HEAD_RE.exec(text)?.[0].length ?? 0;
}

const scan = (doc: Text) => findCallouts((n) => doc.line(n).text, doc.lines);

const calloutsField = StateField.define<Callout[]>({
  create: (state) => scan(state.doc),
  update: (value, tr) => (tr.docChanged ? scan(tr.newDoc) : value),
});

/** Our own edits of the marks (colour, removal) — the guard lets them through. */
const calloutEdit = Annotation.define<true>();

// ── Drawing ──────────────────────────────────────────────────────────────────

class HiddenMark extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement("span");
    span.style.cssText = "display:inline-block;width:0;line-height:normal";
    span.textContent = "​";
    return span;
  }
}
const hiddenMark = new HiddenMark();

/** The head mark, hidden: a zero-width spot at the line's start that carries the colour
 *  button. The button sits in the top right corner (CSS) — as a widget at the line's end
 *  it took the caret there with it: after the title the caret was drawn by the button. */
class HeadMark extends WidgetType {
  /** `ai`: it's what an automation's AI block left (nodeAi.ts). */
  constructor(readonly color: string, readonly ai: boolean) { super(); }
  eq(other: HeadMark) { return other.color === this.color && other.ai === this.ai; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.style.cssText = "display:inline-block;width:0;line-height:normal";
    wrap.textContent = "\u200b";
    if (this.ai) {
      // What the AI suggests is taken in from here: App opens the comparison.
      const compare = document.createElement("span");
      compare.className = "cm-callout-compare";
      compare.textContent = t("Compare…");
      compare.title = t("Your text and this one side by side — you pick what to take");
      compare.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const line = view.state.doc.lineAt(view.posAtDOM(wrap)).number - 1;
        if (e.button === 0) compare.dispatchEvent(new CustomEvent("voidless:compare-ai", { bubbles: true, detail: line }));
      });
      wrap.appendChild(compare);
    }
    const btn = document.createElement("span");
    btn.className = "cm-callout-btn";
    btn.title = t("Callout colour");
    btn.style.setProperty("--callout", this.color);
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCalloutMenu(view, btn);
    });
    wrap.appendChild(btn);
    return wrap;
  }
  ignoreEvent() { return true; }
}

interface Drawn { decos: DecorationSet; marks: DecorationSet }

function draw(state: EditorState): Drawn {
  const decos: Range<Decoration>[] = [];
  const marks: Range<Decoration>[] = [];
  const caretLine = state.doc.lineAt(state.selection.main.head).number;
  for (const c of state.field(calloutsField)) {
    const head = state.doc.line(c.head);
    const foot = state.doc.line(c.foot);
    const markEnd = head.from + headMarkLength(head.text);
    const untitled = markEnd === head.to;
    decos.push(Decoration.line({
      class: "cm-callout-head" + (untitled && caretLine === c.head ? " cm-callout-head--empty" : ""),
      attributes: { style: `--callout: ${c.color}`, "data-placeholder": t("Title") },
    }).range(head.from));
    const headMark = Decoration.replace({ widget: new HeadMark(c.color, isAiHead(head.text)) }).range(head.from, markEnd);
    decos.push(headMark);
    marks.push(headMark);
    decos.push(Decoration.line({ class: "cm-callout-foot" }).range(foot.from));
    if (foot.to > foot.from) {
      const footMark = Decoration.replace({ widget: hiddenMark }).range(foot.from, foot.to);
      decos.push(footMark);
      marks.push(footMark);
    }
  }
  return { decos: Decoration.set(decos, true), marks: Decoration.set(marks, true) };
}

const drawnField = StateField.define<Drawn>({
  create: (state) => draw(state),
  update: (value, tr) => (tr.docChanged || tr.selection ? draw(tr.state) : value),
  provide: (f) => [
    EditorView.decorations.from(f, (d) => d.decos),
    // Arrows step over a mark as one piece.
    EditorView.atomicRanges.of((view) => view.state.field(f).marks),
  ],
});

const hexRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(", ");

class Panel implements LayerMarker {
  constructor(readonly left: number, readonly top: number, readonly width: number, readonly height: number, readonly color: string) {}
  eq(other: LayerMarker): boolean {
    return other instanceof Panel && other.left === this.left && other.top === this.top
      && other.width === this.width && other.height === this.height && other.color === this.color;
  }
  draw(): HTMLElement {
    const el = document.createElement("div");
    el.className = "cm-callout-panel";
    this.adjust(el);
    return el;
  }
  update(dom: HTMLElement): boolean { this.adjust(dom); return true; }
  adjust(el: HTMLElement) {
    el.style.left = `${this.left}px`;
    el.style.top = `${this.top}px`;
    el.style.width = `${this.width}px`;
    el.style.height = `${this.height}px`;
    const rgb = hexRgb(this.color);
    el.style.background = `rgba(${rgb}, 0.13)`;
    el.style.borderColor = `rgba(${rgb}, 0.32)`;
  }
}

/** How far the panel reaches past the text on either side, and the gap it keeps from
 *  the lines above and below (the head and foot lines are that much taller). */
const PANEL_SIDE = 12;
const PANEL_GAP = 8;

// One panel per callout, below the text: the lines inside keep their own backgrounds
// (a code block stays a code block), and the panel shows round them.
const panelLayer = layer({
  above: false,
  class: "cm-callout-layer",
  update: (u) => u.docChanged || u.viewportChanged || u.geometryChanged || u.heightChanged,
  markers(view) {
    const callouts = view.state.field(calloutsField);
    if (callouts.length === 0) return [];
    const doc = view.state.doc;
    const scroller = view.scrollDOM.getBoundingClientRect();
    const baseLeft = scroller.left - view.scrollDOM.scrollLeft * view.scaleX;
    const baseTop = scroller.top - view.scrollDOM.scrollTop * view.scaleY;
    const content = view.contentDOM.getBoundingClientRect();
    const style = getComputedStyle(view.contentDOM);
    const textLeft = content.left + parseFloat(style.paddingLeft) * view.scaleX;
    const textRight = content.right - parseFloat(style.paddingRight) * view.scaleX;
    const left = Math.max(content.left, textLeft - PANEL_SIDE * view.scaleX);
    const right = Math.min(content.right, textRight + PANEL_SIDE * view.scaleX);
    const out: Panel[] = [];
    for (const c of callouts) {
      const from = doc.line(c.head).from;
      const to = doc.line(c.foot).to;
      if (to < view.viewport.from || from > view.viewport.to) continue;
      const top = view.lineBlockAt(from).top + PANEL_GAP;
      const bottom = view.lineBlockAt(to).bottom - PANEL_GAP;
      out.push(new Panel(
        (left - baseLeft) / view.scaleX,
        (view.documentTop - baseTop) / view.scaleY + top,
        (right - left) / view.scaleX,
        Math.max(0, bottom - top),
        c.color,
      ));
    }
    return out;
  },
});

// ── Keeping the marks whole ──────────────────────────────────────────────────

/** Where an edit would break a callout's marks: the head mark and the line break before
 *  it, the foot line with the breaks on both sides. Pure — see tests. */
export function guardedRanges(doc: Text, c: Callout): { head: [number, number]; foot: [number, number]; whole: [number, number] } {
  const head = doc.line(c.head);
  const foot = doc.line(c.foot);
  return {
    head: [Math.max(0, head.from - 1), head.from + headMarkLength(head.text)],
    foot: [foot.from - 1, Math.min(doc.length, foot.to + 1)],
    whole: [head.from, foot.to],
  };
}

/** Whether a typed or deleted change leaves every callout's marks whole: it may not reach
 *  into a mark, nor put text at a line's start before one — unless it takes the whole
 *  callout away. Pure — see tests. */
export function changeKeepsCallouts(doc: Text, callouts: Callout[], changes: { from: number; to: number; inserted: boolean }[]): boolean {
  for (const c of callouts) {
    const g = guardedRanges(doc, c);
    for (const ch of changes) {
      if (ch.from <= g.whole[0] && ch.to >= g.whole[1]) continue;
      const hits = ([a, b]: [number, number], startsLine: number) => ch.from === ch.to
        ? ch.inserted && ch.from >= startsLine && ch.from < b
        : ch.from < b && ch.to > a;
      if (hits(g.head, g.head[0] + (g.head[0] > 0 ? 1 : 0)) || hits(g.foot, g.foot[0] + 1)) return false;
    }
  }
  return true;
}

const calloutGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || tr.annotation(calloutEdit)) return tr;
  if (!tr.isUserEvent("input") && !tr.isUserEvent("delete")) return tr;
  const callouts = tr.startState.field(calloutsField);
  if (callouts.length === 0) return tr;
  const changes: { from: number; to: number; inserted: boolean }[] = [];
  tr.changes.iterChanges((fromA, toA, _fb, _tb, text) => changes.push({ from: fromA, to: toA, inserted: text.length > 0 }));
  return changeKeepsCallouts(tr.startState.doc, callouts, changes) ? tr : [];
});

/** Where a caret the user put at `head` should be: never on a foot line, nor inside the
 *  head mark — before the title, or on to the line above when ← left the title's start.
 *  "pad": going down past a callout that ends the note — a line has to be made there,
 *  or the caret could never get out of it. Null where it is. Pure — see tests. */
export function calloutCaretTarget(doc: Text, callouts: Callout[], head: number, oldHead: number): number | "pad" | null {
  const line = doc.lineAt(head);
  for (const c of callouts) {
    if (line.number === c.foot) {
      const down = oldHead < line.from;
      if (down) return c.foot < doc.lines ? doc.line(c.foot + 1).from : "pad";
      return doc.line(c.foot - 1).to;
    }
    if (line.number === c.head) {
      const titleStart = line.from + headMarkLength(line.text);
      if (head >= titleStart) return null;
      const left = oldHead === titleStart && head < titleStart;
      if (left && c.head > 1) return doc.line(c.head - 1).to;
      return titleStart;
    }
  }
  return null;
}

const calloutCaret = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select")) return tr;
  const sel = tr.selection.main;
  if (!sel.empty || tr.selection.ranges.length > 1) return tr;
  const callouts = tr.startState.field(calloutsField);
  if (callouts.length === 0) return tr;
  const old = tr.startState.selection.main;
  const doc = tr.startState.doc;
  const to = calloutCaretTarget(doc, callouts, sel.head, old.empty ? old.head : -1);
  if (to === "pad") return [tr, { changes: { from: doc.length, insert: "\n" }, selection: { anchor: doc.length + 1 }, sequential: true }];
  return to === null ? tr : [tr, { selection: { anchor: to }, sequential: true }];
});

// A callout that ends the note keeps a line under it, to get out to: put in at the end,
// or left there by an edit, it gets one.
const calloutPad = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete"))) return tr;
  const doc = tr.newDoc;
  if (!CALLOUT_FOOT_RE.test(doc.line(doc.lines).text)) return tr;
  if (!scan(doc).some((c) => c.foot === doc.lines)) return tr;
  return [tr, { changes: { from: doc.length, insert: "\n" }, sequential: true }];
});

/** Enter on the second empty line in a row at a callout's end (the third Enter after
 *  its text): the empty lines go, and the caret goes on to a new line under the callout.
 *  Null where Enter is just Enter. Pure — see tests. */
export function planCalloutExit(doc: Text, callouts: Callout[], pos: number): { changes: { from: number; to?: number; insert?: string }[]; caret: number } | null {
  const line = doc.lineAt(pos);
  const c = callouts.find((k) => line.number === k.foot - 1 && line.number - 1 > k.head);
  if (!c || line.text.trim() !== "" || doc.line(line.number - 1).text.trim() !== "") return null;
  const from = doc.line(line.number - 1).from - 1;
  const foot = doc.line(c.foot);
  return { changes: [{ from, to: line.to }, { from: foot.to, insert: "\n" }], caret: foot.to - (line.to - from) + 1 };
}

/** The callout whose title starts at `pos` when the whole of it is empty — no title, only
 *  blank lines: Backspace there takes it away. Pure — see tests. */
export function emptyCalloutAt(doc: Text, callouts: Callout[], pos: number): Callout | null {
  const line = doc.lineAt(pos);
  const c = callouts.find((k) => k.head === line.number);
  if (!c || pos !== line.from + headMarkLength(line.text) || pos !== line.to) return null;
  for (let n = c.head + 1; n < c.foot; n++) if (doc.line(n).text.trim() !== "") return null;
  return c;
}

/** The whole callout, its lines and one line break, taken out (Backspace in an empty one). */
export function planCalloutDelete(doc: Text, c: Callout): { from: number; to: number } {
  const head = doc.line(c.head);
  const foot = doc.line(c.foot);
  if (foot.to < doc.length) return { from: head.from, to: foot.to + 1 };
  return { from: Math.max(0, head.from - 1), to: foot.to };
}

const calloutKeys = Prec.high(keymap.of([
  {
    key: "Enter",
    run: (view) => {
      const sel = view.state.selection.main;
      if (!sel.empty || view.state.selection.ranges.length > 1) return false;
      const plan = planCalloutExit(view.state.doc, view.state.field(calloutsField), sel.head);
      if (!plan) return false;
      view.dispatch({ changes: plan.changes, selection: { anchor: plan.caret }, annotations: calloutEdit.of(true), userEvent: "input", scrollIntoView: true });
      return true;
    },
  },
  {
    key: "Backspace",
    run: (view) => {
      const sel = view.state.selection.main;
      if (!sel.empty || view.state.selection.ranges.length > 1) return false;
      const c = emptyCalloutAt(view.state.doc, view.state.field(calloutsField), sel.head);
      if (!c) return false;
      const range = planCalloutDelete(view.state.doc, c);
      view.dispatch({ changes: range, selection: { anchor: range.from }, annotations: calloutEdit.of(true), userEvent: "delete" });
      return true;
    },
  },
]));

// ── Inserting, colouring, removing ──────────────────────────────────────────

function lastColor(): string {
  try {
    const c = localStorage.getItem(LAST_COLOR_KEY);
    if (c && /^#[0-9a-f]{6}$/i.test(c)) return c.toLowerCase();
  } catch { /* storage off */ }
  return DEFAULT_COLOR;
}

function rememberColor(color: string) {
  try { localStorage.setItem(LAST_COLOR_KEY, color); } catch { /* storage off */ }
}

/** The callout put in round lines `first..last` (1-based) — or, on one empty line, an
 *  empty one with the caret inside. Pure — see tests. */
export function planCalloutInsert(doc: Text, first: number, last: number, color: string): { changes: { from: number; to?: number; insert: string }[]; caret: number | null } {
  // The space keeps the title apart from the mark where the comment shows (Obsidian's editor).
  const head = `<!-- callout ${color} --> `;
  const foot = "<!-- /callout -->";
  const a = doc.line(first);
  const b = doc.line(last);
  if (first === last && a.text.trim() === "") {
    const insert = `${head}\n\n${foot}`;
    return { changes: [{ from: a.from, to: a.to, insert }], caret: a.from + head.length + 1 };
  }
  return { changes: [{ from: a.from, insert: `${head}\n` }, { from: b.to, insert: `\n${foot}` }], caret: null };
}

/** The callout that lines `first..last` (1-based) reach into, if any. Callouts don't nest:
 *  one put inside or round another had its foot close the outer one, and the rest of both
 *  showed as raw comment lines. Pure — see tests. */
export function calloutMet(callouts: Callout[], first: number, last: number): Callout | null {
  return callouts.find((c) => c.head <= last && c.foot >= first) ?? null;
}

const inCode = (state: EditorState, pos: number) => {
  for (let n: ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]> | null = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText|InlineCode)$/.test(n.name)) return true;
  }
  return false;
};

/** "/" → Insert Callout and ⌘P: the selected lines, the caret's line, or — on an empty
 *  line — an empty callout to write in. The last colour picked is the one it gets. */
export function insertCallout(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly || inCode(state, state.selection.main.head)) return false;
  const sel = state.selection.main;
  const first = state.doc.lineAt(sel.from).number;
  let last = state.doc.lineAt(sel.to).number;
  if (!sel.empty && last > first && sel.to === state.doc.line(last).from) last--;
  if (calloutMet(state.field(calloutsField), first, last)) {
    showToast(t("A callout can't go inside another callout"), "info");
    view.focus();
    return false;
  }
  const plan = planCalloutInsert(state.doc, first, last, lastColor());
  const changes = state.changes(plan.changes);
  view.dispatch({
    changes,
    selection: plan.caret !== null ? { anchor: plan.caret } : state.selection.map(changes),
    annotations: calloutEdit.of(true),
    userEvent: "input",
    scrollIntoView: true,
  });
  view.focus();
  return true;
}

function calloutAt(view: EditorView, el: HTMLElement): Callout | null {
  const line = view.state.doc.lineAt(view.posAtDOM(el)).number;
  return view.state.field(calloutsField).find((c) => c.head === line) ?? null;
}

function recolor(view: EditorView, c: Callout, color: string) {
  const head = view.state.doc.line(c.head);
  const m = CALLOUT_HEAD_RE.exec(head.text);
  if (!m) return;
  const at = head.from + m[0].indexOf("#");
  rememberColor(color);
  view.dispatch({ changes: { from: at, to: at + 7, insert: color }, annotations: calloutEdit.of(true), userEvent: "input" });
}

/** The callout's marks taken out, its lines left as they are; a title stays as a line. */
export function planCalloutRemove(doc: Text, c: Callout): TransactionSpec["changes"] {
  const head = doc.line(c.head);
  const foot = doc.line(c.foot);
  const markEnd = head.from + headMarkLength(head.text);
  const titled = markEnd < head.to;
  return [
    titled ? { from: head.from, to: markEnd } : { from: head.from, to: Math.min(doc.length, head.to + 1) },
    { from: foot.from - 1, to: foot.to },
  ];
}

function openCalloutMenu(view: EditorView, button: HTMLElement) {
  document.getElementById("cm-callout-menu")?.remove();
  const c = calloutAt(view, button);
  if (!c) return;
  const menu = document.createElement("div");
  menu.id = "cm-callout-menu";
  menu.className = "context-menu cm-callout-menu";
  const dismiss = () => {
    menu.remove();
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onBlur);
  };
  const onOutside = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) dismiss(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismiss(); view.focus(); } };
  // The system colour window takes the focus away from the page — that's no reason to go.
  const onBlur = () => { if (!picking) dismiss(); };
  let picking = false;

  const swatches = document.createElement("div");
  swatches.className = "cm-callout-swatches";
  for (const color of CALLOUT_COLORS) {
    const s = document.createElement("button");
    s.className = "cm-callout-swatch" + (color === c.color ? " is-current" : "");
    s.style.setProperty("--callout", color);
    s.addEventListener("mousedown", (e) => {
      e.preventDefault();
      dismiss();
      recolor(view, c, color);
      view.focus();
    });
    swatches.appendChild(s);
  }
  menu.appendChild(swatches);

  const custom = document.createElement("label");
  custom.className = "context-menu-item cm-callout-custom";
  custom.textContent = t("Any colour…");
  const input = document.createElement("input");
  input.type = "color";
  input.value = c.color;
  input.addEventListener("click", () => { picking = true; });
  input.addEventListener("change", () => {
    picking = false;
    dismiss();
    recolor(view, c, input.value.toLowerCase());
    view.focus();
  });
  custom.appendChild(input);
  menu.appendChild(custom);

  const sep = document.createElement("div");
  sep.className = "context-menu-sep";
  menu.appendChild(sep);
  const remove = document.createElement("div");
  remove.className = "context-menu-item";
  remove.textContent = t("Remove callout");
  remove.addEventListener("mousedown", (e) => {
    e.preventDefault();
    dismiss();
    view.dispatch({ changes: planCalloutRemove(view.state.doc, c), annotations: calloutEdit.of(true), userEvent: "delete" });
    view.focus();
  });
  menu.appendChild(remove);

  // Client pixels in, CSS lengths out (the interface zoom — see uiZoom.ts).
  const r = button.getBoundingClientRect();
  document.body.appendChild(menu);
  const m = menu.getBoundingClientRect();
  const x = Math.min(r.right - m.width, window.innerWidth - m.width - 8);
  const y = r.bottom + 6 + m.height > window.innerHeight - 8 ? r.top - m.height - 6 : r.bottom + 6;
  menu.style.left = `${toCssPx(Math.max(8, x))}px`;
  menu.style.top = `${toCssPx(Math.max(8, y))}px`;
  document.addEventListener("mousedown", onOutside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onBlur);
}

/** Everything callouts need in an editor. */
export const calloutExtension: Extension = [calloutsField, drawnField, panelLayer, calloutGuard, calloutCaret, calloutPad, calloutKeys];
