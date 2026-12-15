import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { nextClickCount, groupAt, CLICK_INTERVAL_MS, CLICK_DISTANCE_PX } from "../../alt-text-editor/src/clickSelect";

// "don't" was selected as "don": the apostrophe is punctuation to CodeMirror.
describe("groupAt — the word a double click selects", () => {
  const word = (text: string, at: string, offset = 0) => {
    const state = EditorState.create({ doc: text });
    const r = groupAt(state, text.indexOf(at) + offset, 1);
    return text.slice(r.from, r.to);
  };
  it("takes an apostrophe between letters into the word", () => {
    expect(word("I don't know", "don")).toBe("don't");
    expect(word("I don't know", "t know")).toBe("don't");
    expect(word("it won’t", "won")).toBe("won’t");
    expect(word("I don't know", "'")).toBe("don't");
  });
  it("not quotes round a word", () => {
    expect(word("say 'hi' now", "hi")).toBe("hi");
    expect(word("the dogs' bowls", "dogs")).toBe("dogs");
  });
});

describe("nextClickCount", () => {
  const at = (time: number, count: number, x = 100, y = 50) => ({ time, x, y, count });

  it("a first press is a single click", () => {
    expect(nextClickCount(null, 1000, 100, 50)).toBe(1);
  });

  it("quick presses on one spot count 1, 2, 3, then start over", () => {
    expect(nextClickCount(at(0, 1), 200, 100, 50)).toBe(2);
    expect(nextClickCount(at(0, 2), 200, 100, 50)).toBe(3);
    expect(nextClickCount(at(0, 3), 200, 100, 50)).toBe(1);
  });

  it("a press after the interval starts a new series", () => {
    expect(nextClickCount(at(0, 1), CLICK_INTERVAL_MS, 100, 50)).toBe(2);
    expect(nextClickCount(at(0, 1), CLICK_INTERVAL_MS + 1, 100, 50)).toBe(1);
    expect(nextClickCount(at(0, 2), 600, 100, 50)).toBe(1);
  });

  it("a press away from the previous one starts a new series", () => {
    expect(nextClickCount(at(0, 1), 100, 100 + CLICK_DISTANCE_PX, 50)).toBe(2);
    expect(nextClickCount(at(0, 1), 100, 100 + CLICK_DISTANCE_PX + 1, 50)).toBe(1);
    expect(nextClickCount(at(0, 2), 100, 100, 50 - CLICK_DISTANCE_PX - 1)).toBe(1);
  });
});
