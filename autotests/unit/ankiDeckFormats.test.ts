import { describe, it, expect } from "vitest";
import { parseDeck } from "../../alt-text-editor/src/plugins/anki/srFormat";
import {
  pairKey,
  setStored,
  dropStored,
  getStored,
  roteKeysFor,
  roteToSchedules,
  rotePathFor,
} from "../../alt-text-editor/src/plugins/anki/scheduleStore";

const card = (front: string, back: string) => ({ front, back }) as never;

// The decks in the vault are written by the By Rote plugin: bare two-line blocks.
// Requiring the `??` separator made every one of those decks read as empty.
describe("[crit] parseDeck — By Rote two-line blocks", () => {
  it("reads a bare two-line block as a two-way card", () => {
    const deck = parseDeck("Кофе\nCafé\n\nСчёт (в кафе)\nL'addition, s'il vous plaît\n");
    expect(deck.cards.map((c) => [c.front, c.back, c.format, c.reversed])).toEqual([
      ["Кофе", "Café", "plain", true],
      ["Счёт (в кафе)", "L'addition, s'il vous plaît", "plain", true],
    ]);
  });

  it("still reads `??` cards, and marks them as the sr format", () => {
    const deck = parseDeck("front\n??\nback\n\n<!--SR:-->\n");
    expect(deck.cards).toHaveLength(1);
    expect(deck.cards[0].format).toBe("sr");
    expect(deck.cards[0].reversed).toBe(true);
  });

  it("ignores markdown structure and blocks that aren't exactly two lines", () => {
    const text = [
      "#english",
      "",
      "## Heading",
      "some prose line",
      "",
      "- list item",
      "- another item",
      "",
      "one line only",
      "",
      "a\nb\nc",
      "",
      "Слово\nWord",
    ].join("\n");
    const deck = parseDeck(text);
    expect(deck.tag).toBe("#english");
    expect(deck.cards.map((c) => c.front)).toEqual(["Слово"]);
  });

  it("keeps line indices so the card can be removed from the file", () => {
    const deck = parseDeck("intro line\n\nКофе\nCafé\n");
    expect(deck.cards[0].firstLine).toBe(2);
    expect(deck.cards[0].lastLine).toBe(3);
  });
});

describe("schedule sidecar", () => {
  it("keys a card by both sides, per deck file", () => {
    const c = card("Кофе", "Café");
    const store = setStored({}, "/vault/Anki/French.md", c, []);
    expect(store).toEqual({ "French.md": { [pairKey("Кофе", "Café")]: [] } });
    expect(getStored(store, "/vault/Anki/French.md", c)).toEqual([]);
    expect(getStored(store, "/vault/Anki/Words.md", c)).toBeNull();
  });

  it("does not mutate the store it was given", () => {
    const before = { "a.md": { x: [] } };
    setStored(before, "/vault/a.md", card("f", "b"), []);
    dropStored(before, "/vault/a.md", card("f", "b"));
    expect(before).toEqual({ "a.md": { x: [] } });
  });

  it("drops a deleted card", () => {
    const c = card("f", "b");
    const store = setStored({}, "/vault/a.md", c, []);
    expect(getStored(dropStored(store, "/vault/a.md", c), "/vault/a.md", c)).toBeNull();
  });
});

describe("By Rote progress seeding", () => {
  it("finds the progress file next to the deck", () => {
    expect(rotePathFor("/vault/Anki/Words.md")).toBe("/vault/Anki/Words_rote.json");
  });

  it("keys cards the way By Rote does — front first, both sides on a clash", () => {
    expect(
      roteKeysFor([
        { front: "set", back: "устанавливать" },
        { front: "set", back: "набор" },
        { front: "run", back: "бежать" },
      ]),
    ).toEqual(["set", pairKey("set", "набор"), "run"]);
  });

  it("turns a reviewed direction into a due date we can schedule from", () => {
    const [fwd, rev] = roteToSchedules({
      fwd: { due: "2026-08-14", interval: 7, last: "2026-08-07" },
      rev: { due: "2026-08-08", interval: 1, last: null },
    });
    expect(fwd.kind).toBe("fsrs");
    if (fwd.kind === "fsrs") {
      expect(fwd.interval).toBe(7);
      expect(new Date(fwd.due).getFullYear()).toBe(2026);
      expect(fwd.lastReview).not.toBeNull();
    }
    // Never reviewed on mobile → stays new here rather than inventing history.
    expect(rev.kind).toBe("dummy");
  });

  it("treats a missing entry as a brand-new card", () => {
    expect(roteToSchedules(undefined).map((s) => s.kind)).toEqual(["dummy", "dummy"]);
  });
});
