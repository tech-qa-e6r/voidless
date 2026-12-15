// The models the app offers, in one place — Settings, the translator and the AI
// panel all read this list rather than keeping three copies of it.

import { tk } from "../i18n";

/** `label` is an English key — shown through t(). */
export const CLAUDE_MODELS = [
  { id: "claude-haiku-4-5", label: tk("Haiku 4.5 — cheapest") },
  { id: "claude-sonnet-5", label: tk("Sonnet 5 — balanced") },
  { id: "claude-opus-5", label: tk("Opus 5 — best quality") },
];

/** What the AI panel starts on; the translator keeps its own cheaper default. */
export const DEFAULT_AI_MODEL = "claude-opus-5";

/**
 * Room for the answer to an edit. A rewrite comes back about as long as what went
 * in, and what goes in is now anything from a sentence to a whole section — at one
 * fixed cap a long section came back cut off mid-word. Two characters per token is
 * the pessimistic end of the range (Cyrillic sits near it), with a floor so short
 * edits keep the slack they had.
 */
export function editTokenBudget(text: string): number {
  return Math.min(16_000, Math.max(4_000, Math.ceil(text.length / 2)));
}

/**
 * `output_config.effort` exists from the 4.6 generation on — sending it to a 4.5
 * model is a 400, so the request drops it for anything older.
 */
export function supportsEffort(model: string): boolean {
  return /^claude-(opus|sonnet|fable)-(5|4-[6-9])\b/.test(model);
}
