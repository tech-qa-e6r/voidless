import { describe, it, expect } from "vitest";
import { diffLines, mergeLines, rebuild, changeCount, sideBySide } from "../../alt-text-editor/src/ai/lineDiff";

const shape = (text: string, other: string) =>
  diffLines(text, other).map((h) => `${h.kind}:${h.original.join("|")}>${h.suggested.join("|")}`);

describe("line diff", () => {
  it("reports identical text as one unchanged hunk", () => {
    expect(shape("a\nb", "a\nb")).toEqual(["same:a|b>a|b"]);
    expect(changeCount(diffLines("a\nb", "a\nb"))).toBe(0);
  });

  it("marks an inserted line", () => {
    expect(shape("a\nc", "a\nb\nc")).toEqual(["same:a>a", "change:>b", "same:c>c"]);
  });

  it("marks a removed line", () => {
    expect(shape("a\nb\nc", "a\nc")).toEqual(["same:a>a", "change:b>", "same:c>c"]);
  });

  it("pairs a replaced line into one hunk", () => {
    expect(shape("a\nold\nc", "a\nnew\nc")).toEqual(["same:a>a", "change:old>new", "same:c>c"]);
  });

  it("keeps the whole thing as one hunk when nothing lines up", () => {
    expect(shape("one\ntwo", "alpha\nbeta")).toEqual(["change:one|two>alpha|beta"]);
  });
});

describe("rebuilding from the accepted hunks", () => {
  const original = "intro\nold line\ntail";
  const suggested = "intro\nnew line\nextra\ntail";

  it("returns the original when nothing is accepted", () => {
    const hunks = diffLines(original, suggested);
    expect(rebuild(hunks, hunks.map(() => false))).toBe(original);
  });

  it("returns the suggestion when everything is accepted", () => {
    const hunks = diffLines(original, suggested);
    expect(rebuild(hunks, hunks.map(() => true))).toBe(suggested);
  });

  it("takes one side per hunk", () => {
    // Consecutive changed lines are one hunk, so this pair is kept apart by "c".
    const hunks = diffLines("a\nb\nc\nd", "a\nB\nc\nD");
    expect(changeCount(hunks)).toBe(2);
    const accepted = hunks.map((h, i) => h.kind === "change" && i === 1);
    expect(rebuild(hunks, accepted)).toBe("a\nB\nc\nd");
  });

  it("survives an empty side", () => {
    const hunks = diffLines("", "added");
    expect(rebuild(hunks, hunks.map(() => true))).toBe("added");
    expect(rebuild(hunks, hunks.map(() => false))).toBe("");
  });
});

describe("sideBySide — the conflict window's rows", () => {
  it("pairs a changed block off, leaving a gap across from what's left over", () => {
    const rows = sideBySide(diffLines("a\nb\nc\nd", "a\nB\nc\nd\ne"));
    expect(rows).toEqual([
      { left: "a", right: "a", kind: "same" },
      { left: "b", right: "B", kind: "mod" },
      { left: "c", right: "c", kind: "same" },
      { left: "d", right: "d", kind: "same" },
      { left: null, right: "e", kind: "add" },
    ]);
  });

  it("a line only in the original stands across from a gap", () => {
    expect(sideBySide(diffLines("x\ny", "x"))).toEqual([
      { left: "x", right: "x", kind: "same" },
      { left: "y", right: null, kind: "del" },
    ]);
  });

  it("two equal texts are all same", () => {
    expect(sideBySide(diffLines("p\nq", "p\nq")).every((r) => r.kind === "same")).toBe(true);
  });
});

describe("[crit] two changes of one text put together", () => {
  const base = "one\ntwo\nthree\nfour\nfive";

  it("is the one change when the other side stands still", () => {
    expect(mergeLines(base, "one\n2\nthree\nfour\nfive", base)).toBe("one\n2\nthree\nfour\nfive");
    expect(mergeLines(base, base, "typed\n" + base)).toBe("typed\n" + base);
    expect(mergeLines(base, "x", "x")).toBe("x");
  });

  it("keeps both when they are apart, whichever comes first", () => {
    expect(mergeLines(base, "ONE\ntwo\nthree\nfour\nfive", base + "\nsix")).toBe("ONE\ntwo\nthree\nfour\nfive\nsix");
    expect(mergeLines(base, base + "\nsix", "zero\none\nthree\nfour\nfive")).toBe("zero\none\nthree\nfour\nfive\nsix");
  });

  it("refuses when they meet: the same line, lines side by side, one spot for two inserts", () => {
    expect(mergeLines(base, "one\n2\nthree\nfour\nfive", "one\nTWO\nthree\nfour\nfive")).toBeNull();
    expect(mergeLines(base, "one\n2\nthree\nfour\nfive", "one\ntwo\nTHREE\nfour\nfive")).toBeNull();
    expect(mergeLines(base, base + "\nmine", base + "\ntyped")).toBeNull();
    expect(mergeLines(base, "one", "one\ntwo\nthree!\nfour\nfive")).toBeNull();
  });

  it("works on an empty text and on one line", () => {
    expect(mergeLines("", "written", "")).toBe("written");
    expect(mergeLines("", "written", "typed")).toBeNull();
    expect(mergeLines("a", "b", "c")).toBeNull();
  });
});
