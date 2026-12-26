// ── Flash a line red (alarm "Open"): center it and blink for ~2s ──
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import { findBlock, findHeading, findPhrase } from "./blockLinks";

/** Line-start position to flash, or null to clear. */
const setFlash = StateEffect.define<number | null>();

const flashDeco = Decoration.line({ class: "cm-alarm-flash" });

export const flashLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(setFlash)) {
        deco = e.value === null ? Decoration.none : Decoration.set([flashDeco.range(e.value)]);
      }
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** Center the 1-based line on screen and pulse it red (one pulse fading out, ~1.5s). */
export function flashLine(view: EditorView, lineNumber: number) {
  const clamped = Math.min(Math.max(1, lineNumber), view.state.doc.lines);
  const line = view.state.doc.line(clamped);
  try {
    view.dispatch({
      selection: { anchor: line.from },
      effects: [EditorView.scrollIntoView(line.from, { y: "center" }), setFlash.of(line.from)],
    });
  } catch (e) { console.error("flashLine failed:", e); return; }
  setTimeout(() => {
    try { view.dispatch({ effects: setFlash.of(null) }); } catch { /* view destroyed — nothing to clear */ }
  }, 1600);
}

// ── Flash the spot a block link points at: two yellow blinks, then a slow fade ──
// The whole block lights up line by line, or just the phrase when the link names one.

const setSpot = StateEffect.define<{ from: number; to: number; phrase: boolean } | null>();
const spotLine = Decoration.line({ class: "cm-spot-flash" });
const spotPhrase = Decoration.mark({ class: "cm-spot-flash cm-spot-flash-phrase" });

export const flashSpotField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes);
    for (const e of tr.effects) {
      if (!e.is(setSpot)) continue;
      if (e.value === null) { deco = Decoration.none; continue; }
      const { from, to, phrase } = e.value;
      if (phrase) { deco = Decoration.set([spotPhrase.range(from, to)]); continue; }
      const lines = [];
      for (let pos = from; pos <= to; ) {
        const line = tr.state.doc.lineAt(pos);
        lines.push(spotLine.range(line.from));
        pos = line.to + 1;
      }
      deco = Decoration.set(lines);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/** What to show: a block by its mark, a heading by its text (either with a phrase in
 *  it), or the first occurrence of some exact text (a link, from the backlinks list). */
export interface Spot { block?: string; heading?: string; phrase?: string; text?: string }

/** Scroll to the block (or heading) a link points at, caret at its start, and flash it —
 *  only the phrase if it is still in there. False when the note has no such spot. */
/** The latest flash per view: an older one's timer must not cut a newer one short. */
const _flashGen = new WeakMap<EditorView, number>();

export function revealSpot(view: EditorView, spot: Spot): boolean {
  const doc = view.state.doc.toString();
  const block = spot.block ? findBlock(doc, spot.block) : spot.heading ? findHeading(doc, spot.heading) : null;
  const exact = spot.text ? findPhrase(doc, { from: 0, to: doc.length }, spot.text) : null;
  if (!block && !exact) return false;
  const phrase = spot.phrase && block ? findPhrase(doc, block, spot.phrase) : null;
  const at = exact ? exact.from : phrase ? phrase.from : block!.from;
  // The exact text is a link (from the 🔗 list), drawn as one widget — a mark over a
  // widget isn't painted, so its whole line flashes instead.
  const lit = exact ? { from: exact.from, to: exact.to, phrase: false } : phrase ? { ...phrase, phrase: true } : { from: block!.from, to: block!.to, phrase: false };
  try {
    view.dispatch({
      selection: { anchor: at },
      effects: [
        EditorView.scrollIntoView(at, { y: "center" }),
        setSpot.of(null), // restart the animation when the same spot is hit twice
      ],
    });
  } catch (e) { console.error("revealSpot failed:", e); return false; }
  // A frame later, so a class taken off and put back still restarts the animation.
  const gen = (_flashGen.get(view) ?? 0) + 1;
  _flashGen.set(view, gen);
  requestAnimationFrame(() => {
    if (_flashGen.get(view) !== gen) return;
    try {
      view.dispatch({ effects: setSpot.of(lit) });
    } catch { return; /* view destroyed */ }
    setTimeout(() => {
      if (_flashGen.get(view) !== gen) return;
      try { view.dispatch({ effects: setSpot.of(null) }); } catch { /* view destroyed — nothing to clear */ }
    }, 2600);
  });
  return true;
}
