import { describe, it, expect } from "vitest";
import {
  baseLang,
  sameLang,
  langLabel,
  buildTranslatePrompt,
  parseCardReply,
  cardProblem,
} from "../../alt-text-editor/src/plugins/anki/translateCore";

describe("language codes", () => {
  it("baseLang strips region and normalizes case/space", () => {
    expect(baseLang("EN-US")).toBe("EN");
    expect(baseLang("en-gb")).toBe("EN");
    expect(baseLang(" ru ")).toBe("RU");
    expect(baseLang("PT-BR")).toBe("PT");
  });

  it("sameLang compares base codes across regions", () => {
    expect(sameLang("EN", "EN-US")).toBe(true);
    expect(sameLang("EN-GB", "EN-US")).toBe(true);
    expect(sameLang("RU", "EN")).toBe(false);
  });

  it("langLabel names the regional variant, falling back to the base language", () => {
    expect(langLabel("EN-US")).toBe("American English");
    expect(langLabel("ru")).toBe("Russian");
    expect(langLabel("SR")).toBe("SR"); // unknown code → passed through as-is
  });
});

// CRITICAL — decides which side of the card each language lands on. A regression here
// produces backwards cards regardless of how good the translation itself is.
describe("[crit] buildTranslatePrompt — side assignment", () => {
  it("pins line 1 to the front language and line 2 to the back language", () => {
    const p = buildTranslatePrompt("RU", "EN-US");
    expect(p).toContain("Line 1 is always Russian and line 2 is always American English");
  });

  it("follows the configured pair, not a hardcoded RU/EN one", () => {
    const p = buildTranslatePrompt("DE", "FR");
    expect(p).toContain("Line 1 is always German and line 2 is always French");
    expect(p).not.toContain("Russian");
  });

  it("adds the worked examples only for the RU/EN pair", () => {
    expect(buildTranslatePrompt("RU", "EN-GB")).toContain("to call it a day");
    expect(buildTranslatePrompt("DE", "FR")).not.toContain("to call it a day");
  });
});

describe("parseCardReply", () => {
  it("takes the first two non-empty lines", () => {
    expect(parseCardReply("Закругляться (свернуть работу)\nTo call it a day")).toEqual({
      front: "Закругляться (свернуть работу)",
      back: "To call it a day",
    });
  });

  it("tolerates blank lines and stray whitespace around the pair", () => {
    expect(parseCardReply("\n  Вовлечённость  \n\n Engagement \n\n")).toEqual({
      front: "Вовлечённость",
      back: "Engagement",
    });
  });

  it("rejects a reply that isn't two lines", () => {
    expect(parseCardReply("Engagement")).toBeNull();
    expect(parseCardReply("")).toBeNull();
  });
});

// A card whose sides are identical teaches nothing — it must trigger the retry.
describe("[crit] cardProblem — never accept an echoed card", () => {
  it("flags identical sides (case/space-insensitive)", () => {
    expect(cardProblem({ front: "Horrible", back: " horrible " })).toBe(
      "both sides came back identical",
    );
  });

  it("flags an empty side", () => {
    expect(cardProblem({ front: "Ужасно", back: "   " })).toBe("one of the sides came back empty");
  });

  it("passes a genuine two-language card", () => {
    expect(cardProblem({ front: "Ужасно (о качестве)", back: "Horrible" })).toBeNull();
  });
});
