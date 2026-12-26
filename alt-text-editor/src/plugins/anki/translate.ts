import { fetch } from "@tauri-apps/plugin-http";
import { CardSides, buildTranslatePrompt, parseCardReply, cardProblem } from "./translateCore";

export * from "./translateCore";

const API_URL = "https://api.anthropic.com/v1/messages";
const API_VERSION = "2023-06-01";
const API_TIMEOUT_MS = 30000;

/** Model options offered in Settings — the app-wide list, not a copy of it. */
export { CLAUDE_MODELS } from "../../ai/models";
/** Card translation is short and mechanical, so it starts on the cheapest model. */
export const DEFAULT_CLAUDE_MODEL = "claude-haiku-5-5";

/** A hung request would otherwise leave the "Translating…" toast up for good. */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Claude: no reply in ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/**
 * Ask Claude for both card sides. Goes through Rust (plugin-http) so the webview's
 * CORS rules don't apply; the dangerous-direct-browser-access header is sent anyway
 * so the same call also works if it ever runs from the webview.
 */
async function requestCard(
  system: string,
  selection: string,
  key: string,
  model: string,
): Promise<CardSides> {
  const res = await withTimeout(
    fetch(API_URL, {
      method: "POST",
      headers: {
        "x-api-key": key.trim(),
        "anthropic-version": API_VERSION,
        "content-type": "application/json",
        "anthropic-dangerous-direct-browser-access": "true",
      },
      body: JSON.stringify({
        model,
        // Two short lines come back; the rest is room to think first.
        max_tokens: 2_000,
        output_config: { effort: "low" },
        system,
        messages: [{ role: "user", content: selection }],
      }),
    }),
    API_TIMEOUT_MS,
  );
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 200)}`);

  const data = (await res.json()) as {
    content?: { type: string; text?: string }[];
    stop_reason?: string;
  };
  if (data.stop_reason === "refusal") throw new Error("Claude declined this text");
  const text = (data.content ?? [])
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("")
    .trim();
  const card = parseCardReply(text);
  if (!card) throw new Error(`Claude: unexpected reply: ${text || "(empty)"}`);
  return card;
}

/**
 * Build both card sides from a selection: `front` is always frontLang and `back`
 * always backLang, whichever language was selected. Throws on network/API errors
 * and on a reply that stays malformed after one retry (caller falls back to manual).
 */
export async function translateForCard(
  selected: string,
  frontLang: string,
  backLang: string,
  key: string,
  model: string = DEFAULT_CLAUDE_MODEL,
): Promise<CardSides> {
  const system = buildTranslatePrompt(frontLang, backLang);
  const card = await requestCard(system, selected, key, model);
  const problem = cardProblem(card);
  if (!problem) return card;

  // One corrective retry — cheap models sometimes echo the input on both lines.
  const retry = await requestCard(
    `${system}\n\nYour previous reply was rejected because ${problem}. Follow the format exactly.`,
    selected,
    key,
    model,
  );
  const stillWrong = cardProblem(retry);
  if (stillWrong) throw new Error(`${stillWrong} — got "${retry.front}" / "${retry.back}"`);
  return retry;
}
