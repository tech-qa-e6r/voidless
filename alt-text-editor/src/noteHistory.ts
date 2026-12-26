// Each note keeps its own ⌘Z history, as a tab does in any editor. A pane used to keep
// one history for every note it showed: opening another note swapped the text under it
// while the history stayed, mapped onto the new text — and ⌘Z then put what had been
// deleted in one note into another, which saved it to disk.

import { basicSetup } from "codemirror";
import { history, historyField } from "@codemirror/commands";
import { Compartment, type EditorState, type Extension } from "@codemirror/state";
import { keymap, type KeyBinding } from "@codemirror/view";

const IS_WINDOWS = typeof navigator !== "undefined" && /^win/i.test(navigator.platform);

/** A binding Windows' AltGr presses: Ctrl and Alt (Mod is Ctrl there), no Win key, on a
 *  symbol — what AltGr types on European layouts. CodeMirror looks the typed character up
 *  first, so German AltGr+8 "[" ran basicSetup's Ctrl-Alt-[ (fold the whole note) and typed
 *  nothing, AltGr+9 "]" unfolded, AltGr+ß "\" re-indented (Mod-Alt-\): "- [ ]" and
 *  [[links]] couldn't be typed. Pure — see tests. */
export function altGrClash(key: string): boolean {
  const parts = key.split(/-(?!$)/);
  const name = parts.pop() ?? "";
  const mods = parts.map((m) => m.toLowerCase());
  const has = (...names: string[]) => mods.some((m) => names.includes(m));
  return has("ctrl", "c", "control", "mod") && has("alt", "a") && !has("meta", "cmd", "m")
    && /^[^\p{L}\p{N}\s]$/u.test(name);
}

/** basicSetup without its history(): the history goes in a compartment of its own, so a
 *  note's can be taken out and another's put in. On Windows also without the bindings
 *  AltGr would run (altGrClash): fold all, unfold all and re-indent keep no key there.
 *  Pure — see tests. */
export function setupFor(windows: boolean): Extension[] {
  return (basicSetup as unknown as Extension[])
    .filter((e) => !(Array.isArray(e) && e.includes(historyField)))
    .map((e) => {
      // basicSetup's keys are one keymap.of([...]): a provider of the keymap facet holding
      // the list (its fields, as selectionLayer.ts reads drawSelection's).
      const provider = e as { facet?: unknown; value?: unknown };
      if (!windows || provider.facet !== keymap || !Array.isArray(provider.value)) return e;
      return keymap.of((provider.value as KeyBinding[]).filter((b) => !altGrClash(b.win || b.key || "")));
    });
}

export const setupWithoutHistory: Extension[] = setupFor(IS_WINDOWS);

/** A note's history as a pane keeps it: the field's value and the text it belongs to. */
export type KeptHistory = { value: unknown; doc: string };

/** The histories of the notes one pane has shown, the most recent `cap` of them. */
export class NoteHistories {
  readonly compartment = new Compartment();
  private saved = new Map<string, KeptHistory>();

  constructor(private readonly cap = 50) {}

  /** What the editor starts with: an empty history. */
  extension(): Extension {
    return this.compartment.of(history());
  }

  /** Keep the history `state` holds as `path`'s, with the text it belongs to. */
  save(path: string, state: EditorState): void {
    const value = state.field(historyField, false);
    if (value === undefined) return;
    this.put(path, { value, doc: state.doc.toString() });
  }

  /** The compartment's content for `path` opened with `doc`: its own history when the
   *  text is the one it was kept with — a sync or another app may have changed the file
   *  meanwhile, and a history of other text would undo into the wrong places — else a
   *  fresh one. The history field must have left the state first (`compartment` set to
   *  `[]`), and in the transaction that swaps the text: a field that stays keeps its
   *  value, and one added alongside the swap starts on the old text and is mapped over
   *  the swap. So: swap the text with `[]`, then this, in a transaction of its own. */
  forNote(path: string, doc: string): Extension {
    const kept = this.saved.get(path);
    if (!kept || kept.doc !== doc) return history();
    return [history(), historyField.init(() => kept.value)];
  }

  /** What is kept for `path` — handed to the pane a tab is dragged to, whose `put` takes
   *  it: each pane keeps its own, and the moved note came up there with an empty one. */
  get(path: string): KeptHistory | null {
    return this.saved.get(path) ?? null;
  }

  put(path: string, kept: KeptHistory): void {
    this.saved.delete(path);
    this.saved.set(path, kept);
    while (this.saved.size > this.cap) this.saved.delete(this.saved.keys().next().value as string);
  }

  /** The compartment's content for a pane left with no note: an empty history (set as
   *  forNote's is, after the text went with `[]`). */
  empty(): Extension {
    return history();
  }

  /** Histories follow notes that were renamed or moved. */
  retarget(remap: (path: string) => string): void {
    for (const [k, v] of [...this.saved]) {
      const nk = remap(k);
      if (nk !== k) { this.saved.delete(k); this.saved.set(nk, v); }
    }
  }
}
