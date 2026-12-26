// Pure, dependency-free helpers for the translation flow (unit-testable).
// The Claude HTTP call itself lives in translate.ts (imports @tauri-apps/plugin-http).
//
// The prompt/parse/guard trio mirrors the By Rote Obsidian plugin, which does the
// same job against the same API: ask for exactly two lines, parse them, and reject
// a reply that echoed the input on both sides. Only the storage differs — By Rote
// writes bare two-line blocks, we append SR-format cards (`front ?? back`).

export interface LangOption {
  code: string; // language code stored in settings; the label is what the model is told
  label: string;
}

// Card languages offered in Settings. The source language is detected by the model.
export const TRANSLATE_LANGS: LangOption[] = [
  { code: "RU", label: "Русский" },
  { code: "EN-US", label: "English (US)" },
  { code: "EN-GB", label: "English (UK)" },
  { code: "DE", label: "Deutsch" },
  { code: "FR", label: "Français" },
  { code: "ES", label: "Español" },
  { code: "IT", label: "Italiano" },
  { code: "PT-BR", label: "Português (BR)" },
  { code: "PL", label: "Polski" },
  { code: "NL", label: "Nederlands" },
  { code: "UK", label: "Українська" },
  { code: "TR", label: "Türkçe" },
  { code: "JA", label: "日本語" },
  { code: "ZH", label: "中文" },
];

export const DEFAULT_FRONT_LANG = "RU";
export const DEFAULT_BACK_LANG = "EN-US";

// English names for the prompt — the UI labels above are localized and the model
// should be told the target language unambiguously (incl. the regional variant).
const LANG_NAMES: Record<string, string> = {
  RU: "Russian",
  "EN-US": "American English",
  "EN-GB": "British English",
  EN: "English",
  DE: "German",
  FR: "French",
  ES: "Spanish",
  IT: "Italian",
  "PT-BR": "Brazilian Portuguese",
  PT: "Portuguese",
  PL: "Polish",
  NL: "Dutch",
  UK: "Ukrainian",
  TR: "Turkish",
  JA: "Japanese",
  ZH: "Chinese",
};

/** Base language code without region: "EN-US" → "EN". */
export function baseLang(code: string): string {
  return code.trim().toUpperCase().split("-")[0];
}

export function sameLang(a: string, b: string): boolean {
  return baseLang(a) === baseLang(b);
}

/** English name of a language code, for the translation prompt. */
export function langLabel(code: string): string {
  const c = code.trim().toUpperCase();
  return LANG_NAMES[c] ?? LANG_NAMES[baseLang(c)] ?? c;
}

export interface CardSides {
  front: string;
  back: string;
}

/**
 * System prompt for a two-line card. Line 1 is always the front language and line 2
 * the back language, whichever language the selection was in — that's what makes the
 * card come out the same way round no matter which side the user selected.
 * The RU/EN pair gets worked examples (the common case); other pairs get the rules only.
 */
export function buildTranslatePrompt(frontLang: string, backLang: string): string {
  const front = langLabel(frontLang);
  const back = langLabel(backLang);
  const lines = [
    `You build two-sided flashcards for a ${front} speaker learning ${back}.`,
    `The input is a word or phrase in either ${front} or ${back}.`,
    "Reply with exactly two lines and nothing else:",
    `Line 1 — the ${front} side: ${front} text, followed by a short clarification in parentheses.`,
    `Line 2 — the ${back} side: ${back} text, no parentheses unless they belong to the term.`,
    `Line 1 is always ${front} and line 2 is always ${back}, whichever language the input was in.`,
    "Never repeat the input on both lines — the two lines are always different languages.",
    "No markdown, no quotes, no commentary, no blank line between them.",
  ];
  if (baseLang(frontLang) === "RU" && baseLang(backLang) === "EN") {
    lines.push(
      "",
      "Input: to call it a day",
      "Reply:",
      "Закругляться, закончить на сегодня (свернуть работу)",
      "To call it a day",
      "",
      "Input: вовлечённость",
      "Reply:",
      "Вовлечённость (реакция аудитории: лайки, комментарии, время просмотра)",
      "Engagement",
    );
  }
  return lines.join("\n");
}

/** First two non-empty lines of the reply → card sides. Null when the shape is wrong. */
export function parseCardReply(text: string): CardSides | null {
  const lines = text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  if (lines.length < 2) return null;
  return { front: lines[0], back: lines[1] };
}

/**
 * Why a reply is unusable, or null when the card is fine. Small models occasionally
 * echo the input on both lines, which produces a card that teaches nothing; the caller
 * retries once with this reason appended to the prompt.
 */
export function cardProblem(card: CardSides): string | null {
  if (!card.front.trim() || !card.back.trim()) return "one of the sides came back empty";
  if (card.front.trim().toLowerCase() === card.back.trim().toLowerCase()) {
    return "both sides came back identical";
  }
  return null;
}
