import { describe, it, expect } from "vitest";
import { planTaskSort } from "../../alt-text-editor/src/livePreview";

const apply = (doc: string[], target: number) => {
  const plan = planTaskSort(doc, target);
  if (!plan) return null;
  return [...doc.slice(0, plan.from), ...plan.lines, ...doc.slice(plan.to + 1)];
};

describe("planTaskSort", () => {
  it("sinks a checked item below its unchecked siblings", () => {
    const doc = ["- [x] a", "- [ ] b", "- [ ] c"];
    expect(apply(doc, 0)).toEqual(["- [ ] b", "- [ ] c", "- [x] a"]);
  });

  it("keeps a nested item inside its own group", () => {
    // "c" is checked: it may pass its sibling "b", never the top-level "top2".
    const doc = ["- [ ] top1", "  - [x] c", "  - [ ] b", "- [ ] top2"];
    expect(apply(doc, 1)).toEqual(["- [ ] top1", "  - [ ] b", "  - [x] c", "- [ ] top2"]);
  });

  it("carries a sibling's children along with it", () => {
    const doc = ["  - [x] a", "    - [ ] a1", "  - [ ] b"];
    expect(apply(doc, 0)).toEqual(["  - [ ] b", "  - [x] a", "    - [ ] a1"]);
  });

  it("sends a freshly unchecked target to the top", () => {
    const doc = ["- [ ] a", "- [x] b", "- [ ] c"];
    expect(apply(doc, 2)).toEqual(["- [ ] c", "- [ ] a", "- [x] b"]);
  });

  it("stops the block at non-task lines", () => {
    const doc = ["- [x] a", "- [ ] b", "текст", "- [ ] c"];
    expect(apply(doc, 0)).toEqual(["- [ ] b", "- [x] a", "текст", "- [ ] c"]);
  });

  it("leaves the sub-tasks of a plain item to that item", () => {
    // "tickets" unticked used to rise above "passport" and "visa", which then sat
    // nested under it instead of under "Documents".
    const doc = ["- [ ] Trip", "    - Documents", "        - [x] passport", "        - [x] visa", "    - [ ] tickets"];
    expect(planTaskSort(doc, 4)).toBeNull();
  });

  it("moves a sibling together with the plain lines nested under it", () => {
    // The note line under "b1" used to stay behind and end up under "A".
    const doc = ["- [x] A", "- [x] B", "    - [ ] b1", "      note", "- [ ] C"];
    expect(apply(doc, 0)).toEqual(["- [ ] C", "- [x] B", "    - [ ] b1", "      note", "- [x] A"]);
  });

  it("stops the block at a blank line", () => {
    const doc = ["- [x] a", "- [ ] b", "", "- [ ] c"];
    expect(apply(doc, 0)).toEqual(["- [ ] b", "- [x] a", "", "- [ ] c"]);
  });

  it("keeps the numbers where they were: an item moves, its place keeps its number", () => {
    // Used to write "2. b, 3. c, 1. a" — a list Obsidian and GitHub start at 2.
    expect(apply(["1. [x] a", "2. [ ] b", "3. [ ] c"], 0)).toEqual(["1. [ ] b", "2. [ ] c", "3. [x] a"]);
    expect(apply(["9. [x] a", "10. [ ] b"], 0)).toEqual(["9. [ ] b", "10. [x] a"]);
    // Every item "1." (lazy numbering) stays that way.
    expect(apply(["1. [x] a", "1. [ ] b"], 0)).toEqual(["1. [ ] b", "1. [x] a"]);
    // Children keep their own numbers.
    expect(apply(["1. [x] a", "   1. [ ] a1", "2. [ ] b"], 0)).toEqual(["1. [ ] b", "2. [x] a", "   1. [ ] a1"]);
  });

  it("goes by the columns a tab is drawn at, not by characters", () => {
    // A tab and four spaces stand level: siblings. Counted in characters, the
    // spaced one was the tabbed one's child and moved along with it.
    expect(apply(["\t- [x] a", "    - [ ] b"], 0)).toEqual(["    - [ ] b", "\t- [x] a"]);
  });

  it("reports where each original line ended up (folds ride along)", () => {
    // "a" sinks below "b" and takes its child "a1" — order maps new slots to old lines.
    const doc = ["  - [x] a", "    - [ ] a1", "  - [ ] b"];
    const plan = planTaskSort(doc, 0)!;
    expect(plan.order).toEqual([2, 0, 1]);
    expect(plan.order.map((i) => doc[i])).toEqual(plan.lines);
  });

  it("returns null when nothing moves or the line is not a task", () => {
    expect(planTaskSort(["- [ ] a", "- [x] b"], 0)).toBeNull();
    expect(planTaskSort(["просто текст"], 0)).toBeNull();
    expect(planTaskSort(["- [ ] alone"], 0)).toBeNull();
  });
});
