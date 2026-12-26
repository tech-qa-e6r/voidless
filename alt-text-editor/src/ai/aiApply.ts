// ── The one door AI-written text goes through ──
// The rule this feature is built on: the model may add text, never take it away.
// Nothing here can express a deletion — every plan is [at, at) — so a confused
// model, a bad reply or a prompt injected through a note cannot cost the user a
// paragraph. Replacing text stays a human gesture: it goes through the diff
// panel, where the person accepts hunk by hunk.

/** A place in the document and the text to put there. Never a range to overwrite. */
import { t } from "../i18n";

export interface AiInsertPlan {
  at: number;
  text: string;
}

export type PlanResult =
  | { ok: true; plan: AiInsertPlan }
  | { ok: false; reason: string };

/** The editor side of an insert, narrowed to what an insert needs. */
export interface InsertTarget {
  /** The document as it stands right now. */
  doc: string;
  /** Write `text` at [from, to). Returns false if the document moved on. */
  replaceRange(from: number, to: number, text: string): boolean;
}

/**
 * Pads a suggestion with exactly the blank lines its landing spot is missing, so
 * an insert never fuses with the line above or the paragraph below.
 */
export function padForInsertion(doc: string, at: number, text: string): string {
  const body = text.trim();
  const before = doc.slice(0, at);
  const after = doc.slice(at);
  const lead = before.length === 0 || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
  const tail = after.length === 0 ? "\n" : after.startsWith("\n\n") ? "" : after.startsWith("\n") ? "\n" : "\n\n";
  return `${lead}${body}${tail}`;
}

/** End of the line the selection ends on — where a suggestion about it belongs. */
export function insertPointAfter(doc: string, selectionTo: number): number {
  const at = Math.max(0, Math.min(selectionTo, doc.length));
  const nextBreak = doc.indexOf("\n", at);
  return nextBreak === -1 ? doc.length : nextBreak;
}

/** Where the text an answer is about ends in the document now: at its old place, else
 *  at the copy of it nearest that place (typing above moved it), else null — it's gone
 *  (edited, or the pane shows another note). The drawer stays open while the note moves
 *  on, and the old offset put the answer into the middle of whatever stood there now. */
export function selectionEndNow(doc: string, from: number, to: number, text: string): number | null {
  if (doc.slice(from, to) === text) return to;
  if (!text) return null;
  let best = -1;
  for (let i = doc.indexOf(text); i !== -1; i = doc.indexOf(text, i + 1)) {
    if (best === -1 || Math.abs(i - from) < Math.abs(best - from)) best = i;
  }
  return best === -1 ? null : best + text.length;
}

/** Checks a plan against the document without touching it. */
export function planAiInsert(docLength: number, at: number, text: string): PlanResult {
  if (!Number.isInteger(at) || at < 0 || at > docLength) {
    return { ok: false, reason: t("position {at} is outside the document", { at }) };
  }
  if (text.trim().length === 0) return { ok: false, reason: t("the model returned nothing to insert") };
  return { ok: true, plan: { at, text } };
}

/**
 * Puts AI text into a document. The only writer the AI paths have, and it always
 * writes at [at, at) — the from === to below is the guarantee, not a detail.
 */
export function insertAiText(target: InsertTarget, at: number, text: string): PlanResult {
  const planned = planAiInsert(target.doc.length, at, text);
  if (!planned.ok) return planned;
  const padded = padForInsertion(target.doc, at, text);
  if (!target.replaceRange(at, at, padded)) {
    return { ok: false, reason: t("the note changed while the answer was being written") };
  }
  return { ok: true, plan: { at, text: padded } };
}
