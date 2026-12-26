// The models the app offers, in one place — Settings, the translator and the AI
// window all read these lists rather than keeping three copies of them.

import { tk } from "../i18n";

/** Whose API a model is asked through: that service's key pays for the answer. */
export type AiService = "claude" | "openai";

/** `label` is an English key — shown through t(). One model per family (`offeredModel`). */
export const CLAUDE_MODELS = [
  { id: "claude-haiku-5-5", label: tk("Haiku 5.5 — cheapest") },
  { id: "claude-sonnet-5-6", label: tk("Sonnet 5.6 — balanced") },
  { id: "claude-opus-5-6", label: tk("Opus 5.6 — best quality") },
];

export const GPT_MODELS = [
  { id: "gpt-6-luna", label: tk("GPT-6 Luna — cheapest") },
  { id: "gpt-6.2-sol", label: tk("GPT-6.2 Sol — balanced") },
  { id: "gpt-6.3-astra", label: tk("GPT-6.3 Astra — best quality") },
];

/** In the order they're offered. `start`: what answers until the person picks a model. */
export const AI_SERVICES: { id: AiService; name: string; models: { id: string; label: string }[]; start: string }[] = [
  { id: "claude", name: "Claude", models: CLAUDE_MODELS, start: "claude-opus-5-6" },
  { id: "openai", name: "OpenAI", models: GPT_MODELS, start: "gpt-6.2-sol" },
];

/** What the AI window starts on; the translator keeps its own cheaper default. */
export const DEFAULT_AI_MODEL = AI_SERVICES[0].start;

export const serviceOf = (model: string) =>
  AI_SERVICES.find((s) => s.models.some((m) => m.id === model)) ?? AI_SERVICES[0];

/** The services there's a key for. */
export const servicesWithKey = (keys: Record<AiService, string>): AiService[] =>
  AI_SERVICES.map((s) => s.id).filter((id) => keys[id].trim());

/**
 * The model questions go to: the one chosen, while its service has a key. Nothing chosen yet
 * ("") or that key gone — what a service with a key starts on.
 */
export function modelInUse(chosen: string, ready: readonly AiService[]): string {
  if (chosen && ready.includes(serviceOf(chosen).id)) return chosen;
  return AI_SERVICES.find((s) => ready.includes(s.id))?.start ?? (chosen || DEFAULT_AI_MODEL);
}

/** What stays of a model's name when its version moves on: "claude-opus", "gpt-sol". */
const familyOf = (id: string) => id.replace(/-[\d.]+(?=-|$)/g, "");

/**
 * The model for a saved choice. One picked in an older build has left the list, and its
 * family's current model takes over: Settings showed the first option for it, while the
 * requests still went to the old one.
 */
export function offeredModel(saved: unknown, fallback: string): string {
  if (typeof saved !== "string") return fallback;
  const family = familyOf(saved);
  return AI_SERVICES.flatMap((s) => s.models).find((m) => familyOf(m.id) === family)?.id ?? fallback;
}

/** These models think before they answer, and it comes out of the same budget. */
const THINKING_ROOM = 4_000;

/**
 * Room for the answer to an edit. A rewrite comes back about as long as what went
 * in, and what goes in is now anything from a sentence to a whole section — at one
 * fixed cap a long section came back cut off mid-word. 1.5 characters per token is
 * the pessimistic end of the range (Cyrillic sits near it).
 */
export function editTokenBudget(text: string): number {
  return Math.min(32_000, THINKING_ROOM + Math.ceil(text.length / 1.5));
}
