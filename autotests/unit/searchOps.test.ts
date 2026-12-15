import { describe, it, expect, vi } from "vitest";
import { findMatches, nextMatch, pickMatch, planReplaceAll, MATCH_CAP } from "../../alt-text-editor/src/searchOps";

describe("findMatches", () => {
  it("finds every occurrence, case-insensitively", () => {
    expect(findMatches("Cat cat CAT", "cat")).toEqual([0, 4, 8]);
  });

  it("returns nothing for an empty query", () => {
    expect(findMatches("anything", "")).toEqual([]);
  });

  it("does not overlap matches", () => {
    expect(findMatches("aaaa", "aa")).toEqual([0, 2]);
  });

  it("treats the query as plain text, not a pattern", () => {
    expect(findMatches("a.b axb", "a.b")).toEqual([0]);
    expect(findMatches("cost (net) here", "(net)")).toEqual([5]);
    expect(findMatches("2 + 2", "+")).toEqual([2]);
  });

  it("starts at the offset it is given", () => {
    expect(findMatches("cat cat", "cat", 1)).toEqual([4]);
  });

  it("stops at the limit", () => {
    expect(findMatches("x".repeat(10), "x", 0, 3)).toEqual([0, 1, 2]);
  });

  it("stops before the first match starting at the end it is given", () => {
    expect(findMatches("cat cat cat", "cat", 0, Infinity, 8)).toEqual([0, 4]);
    expect(findMatches("cat cat cat", "cat", 0, Infinity, 9)).toEqual([0, 4, 8]);
  });

  it("reports offsets in the document, not in a lowercased copy", () => {
    // "İ".toLowerCase() is two characters — scanning a lowercased doc would shift
    // every position after it and the replace would eat the wrong letters.
    const doc = "İstanbul and a cat";
    expect(doc.slice(15, 18)).toBe("cat");
    expect(findMatches(doc, "cat")).toEqual([15]);
  });
});

describe("pickMatch", () => {
  it("takes the first match at or after the caret", () => {
    expect(pickMatch([0, 10, 20], 10, true)).toBe(10);
    expect(pickMatch([0, 10, 20], 11, true)).toBe(20);
  });

  it("wraps to the top when there is nothing ahead", () => {
    expect(pickMatch([0, 10], 50, true)).toBe(0);
  });

  it("takes the last match that starts before the caret going back", () => {
    expect(pickMatch([0, 10, 20], 20, false)).toBe(10);
  });

  it("wraps to the bottom when there is nothing behind", () => {
    expect(pickMatch([5, 10], 5, false)).toBe(10);
  });

  it("answers -1 with no matches", () => {
    expect(pickMatch([], 0, true)).toBe(-1);
    expect(pickMatch([], 0, false)).toBe(-1);
  });
});

describe("nextMatch", () => {
  // Matches at 0, 10, 20, …: "ab" every ten characters, three times what the bar counts.
  const n = 3 * MATCH_CAP;
  const doc = "ab        ".repeat(n);
  const all = findMatches(doc, "ab");

  it("picks what pickMatch over every match picks, forward and back, within and past the counted ones", () => {
    for (const pos of [0, 1, 10, 15, (MATCH_CAP - 1) * 10, MATCH_CAP * 10, MATCH_CAP * 10 + 1, (MATCH_CAP + 20) * 10 + 3, (n - 1) * 10, (n - 1) * 10 + 1, doc.length]) {
      for (const forward of [true, false]) expect(nextMatch(doc, "ab", 0, pos, forward)).toBe(pickMatch(all, pos, forward));
    }
  });

  it("takes the caller's counted list, and with few matches looks no further", () => {
    const counted = findMatches(doc, "ab", 0, MATCH_CAP + 1);
    expect(nextMatch(doc, "ab", 0, 25, true, counted)).toBe(30);
    expect(nextMatch("x ab ab", "ab", 0, 3, true)).toBe(5);
    expect(nextMatch("x ab ab", "ab", 0, 3, false)).toBe(2);
    expect(nextMatch("x ab ab", "ab", 0, 6, true)).toBe(2);
    expect(nextMatch("nothing", "ab", 0, 3, true)).toBe(-1);
  });

  it("stays under the YAML's end it is given, wrapping round to the first match after it", () => {
    const yaml = "ab\n" + doc;
    expect(nextMatch(yaml, "ab", 3, yaml.length, true)).toBe(3);
    expect(nextMatch(yaml, "ab", 3, 3, false)).toBe(3 + (n - 1) * 10);
  });

  it("with matches far apart too, past the counted ones and round both ends", () => {
    // 5,000 characters between them: the stretch looked through backwards has to grow.
    const sparse = ("ab" + " ".repeat(4998)).repeat(MATCH_CAP + 5) + "x";
    const every = findMatches(sparse, "ab");
    for (const pos of [0, 3, 5000, MATCH_CAP * 5000 + 1, (MATCH_CAP + 3) * 5000 - 1, sparse.length]) {
      for (const forward of [true, false]) expect(nextMatch(sparse, "ab", 0, pos, forward)).toBe(pickMatch(every, pos, forward));
    }
  });

  it("past the counted ones, forward or back, and round from the first to the last, no press lists them all", () => {
    const pos = (MATCH_CAP + 20) * 10 + 3;
    for (const [at, forward, want] of [[pos, true, (MATCH_CAP + 21) * 10], [pos, false, (MATCH_CAP + 20) * 10], [0, false, (n - 1) * 10]] as const) {
      const spy = vi.spyOn(RegExp.prototype, "exec");
      expect(nextMatch(doc, "ab", 0, at, forward)).toBe(want);
      // The counted ones and the few near the caret (and the query's escaping): not all n.
      expect(spy.mock.calls.length).toBeLessThan(MATCH_CAP + 250);
      spy.mockRestore();
    }
  });
});

describe("planReplaceAll", () => {
  it("rewrites every match with one change each", () => {
    expect(planReplaceAll("cat CAT", "cat", "dog")).toEqual([
      { from: 0, to: 3, insert: "dog" },
      { from: 4, to: 7, insert: "dog" },
    ]);
  });

  it("spans the match, not the replacement, whatever its length", () => {
    expect(planReplaceAll("a cat here", "cat", "kitten")).toEqual([
      { from: 2, to: 5, insert: "kitten" },
    ]);
  });

  it("deletes the matches when the replacement is empty", () => {
    expect(planReplaceAll("a cat", "cat", "")).toEqual([{ from: 2, to: 5, insert: "" }]);
  });

  it("leaves the frontmatter alone when told where the body starts", () => {
    const doc = "---\ntitle: cat\n---\na cat here";
    const body = doc.indexOf("a cat here");
    expect(planReplaceAll(doc, "cat", "dog", body)).toEqual([
      { from: body + 2, to: body + 5, insert: "dog" },
    ]);
  });

  it("plans nothing when there is nothing to replace", () => {
    expect(planReplaceAll("a cat", "dog", "cat")).toEqual([]);
    expect(planReplaceAll("a cat", "", "dog")).toEqual([]);
  });

  it("is not capped the way the counter is — the ask is the whole file", () => {
    const doc = "x".repeat(MATCH_CAP + 50);
    expect(planReplaceAll(doc, "x", "y")).toHaveLength(MATCH_CAP + 50);
  });
});
