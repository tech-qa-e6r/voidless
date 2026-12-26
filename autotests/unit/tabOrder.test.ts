import { describe, it, expect } from "vitest";
import { moveToGap, moveIndexToGap, gapAtX, tabAfterClose } from "../../alt-text-editor/src/tabOrder";

const tabs = (...ps: string[]) => ps.map((path) => ({ path }));
const order = (l: { path: string }[]) => l.map((t) => t.path).join("");

describe("moveToGap", () => {
  it("moves right", () => expect(order(moveToGap(tabs("a", "b", "c"), "a", 3))).toBe("bca"));
  it("moves left", () => expect(order(moveToGap(tabs("a", "b", "c"), "c", 0))).toBe("cab"));
  it("moves into a middle gap", () => expect(order(moveToGap(tabs("a", "b", "c", "d"), "a", 2))).toBe("bacd"));
  it("gaps next to itself are a no-op (same array)", () => {
    const l = tabs("a", "b", "c");
    expect(moveToGap(l, "b", 1)).toBe(l);
    expect(moveToGap(l, "b", 2)).toBe(l);
  });
  it("unknown path is a no-op", () => {
    const l = tabs("a", "b");
    expect(moveToGap(l, "x", 0)).toBe(l);
  });
  it("clamps out-of-range gaps", () => expect(order(moveToGap(tabs("a", "b", "c"), "a", 99))).toBe("bca"));
});

describe("gapAtX", () => {
  const rects = [{ left: 0, width: 100 }, { left: 100, width: 100 }];
  it("left half of a tab → gap before it", () => expect(gapAtX(rects, 120)).toBe(1));
  it("right half of a tab → gap after it", () => expect(gapAtX(rects, 60)).toBe(1));
  it("past the last tab → end", () => expect(gapAtX(rects, 500)).toBe(2));
  it("empty bar → 0", () => expect(gapAtX([], 10)).toBe(0));
});

describe("tabAfterClose", () => {
  const tabs = (...p: string[]) => p.map((path) => ({ path }));
  const abcd = tabs("a", "b", "c", "d");

  it("closing the last tab goes to the one before it, not to the first", () => {
    expect(tabAfterClose(abcd, tabs("a", "b", "c"), "d")).toBe("c");
  });

  it("closing a middle tab goes to its left neighbour", () => {
    expect(tabAfterClose(abcd, tabs("a", "b", "d"), "c")).toBe("b");
  });

  it("closing the first tab goes to the new first", () => {
    expect(tabAfterClose(abcd, tabs("b", "c", "d"), "a")).toBe("b");
  });

  it("skips tabs closed along with it (a deleted folder)", () => {
    expect(tabAfterClose(abcd, tabs("a", "d"), "c")).toBe("a");
  });

  it("nothing left → null", () => {
    expect(tabAfterClose(tabs("a"), [], "a")).toBeNull();
  });
});

describe("moveIndexToGap", () => {
  it("moves a tag down", () => expect(moveIndexToGap(["a", "b", "c"], 0, 2).join("")).toBe("bac"));
  it("moves a tag to the top", () => expect(moveIndexToGap(["a", "b", "c"], 2, 0).join("")).toBe("cab"));
  it("gaps next to itself are a no-op (same array)", () => {
    const l = ["a", "b"];
    expect(moveIndexToGap(l, 0, 1)).toBe(l);
    expect(moveIndexToGap(l, 0, 0)).toBe(l);
  });
  it("an index out of range is a no-op", () => {
    const l = ["a"];
    expect(moveIndexToGap(l, -1, 0)).toBe(l);
    expect(moveIndexToGap(l, 3, 0)).toBe(l);
  });
});
