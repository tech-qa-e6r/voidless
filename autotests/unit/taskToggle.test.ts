import { describe, it, expect } from "vitest";
import { planTaskToggle } from "../../alt-text-editor/src/livePreview";

const run = (doc: string[], first: number, last = first) => planTaskToggle(doc, first, last)?.lines ?? null;

describe("⌘L — planTaskToggle", () => {
  it("makes a line a task: a list item gets its box, plain text the whole prefix", () => {
    expect(run(["- buy milk"], 0)).toEqual(["- [ ] buy milk"]);
    expect(run(["1. step"], 0)).toEqual(["1. [ ] step"]);
    expect(run(["  call mom"], 0)).toEqual(["  - [ ] call mom"]);
    expect(run([""], 0)).toEqual(["- [ ] "]);
  });

  it("ticks a task and sinks it below the open ones, as a click on its box does", () => {
    expect(run(["- [ ] a", "- [ ] b", "- [ ] c"], 0)).toEqual(["- [ ] b", "- [ ] c", "- [x] a"]);
  });

  it("unticks a ticked task, which goes back to the top of its group", () => {
    expect(run(["- [ ] a", "- [x] b", "- [x] c"], 2)).toEqual(["- [ ] c", "- [ ] a", "- [x] b"]);
  });

  it("several lines: all tasks get ticked when any is open, all unticked when none is", () => {
    expect(run(["- [ ] a", "- [x] b", "- [ ] c", "- [ ] d"], 0, 2)).toEqual(["- [ ] d", "- [x] b", "- [x] a", "- [x] c"]);
    expect(run(["- [x] a", "- [x] b"], 0, 1)?.every((l) => l.includes("[ ]"))).toBe(true);
  });

  it("several lines with some not tasks yet: those become tasks, the rest stay as they are", () => {
    expect(run(["- [x] done", "plain", "- item"], 0, 2)).toEqual(["- [x] done", "- [ ] plain", "- [ ] item"]);
  });

  it("a nested task sorts in its own group, and its parent group after it", () => {
    const doc = ["- [ ] A", "  - [ ] a1", "  - [ ] a2", "- [ ] B"];
    expect(run(doc, 1)).toEqual(["- [ ] A", "  - [ ] a2", "  - [x] a1", "- [ ] B"]);
    // Parent and child at once: the parent takes all of its sub-tasks along and sinks
    // with its block; the sub-tasks keep their order.
    expect(run(doc, 0, 1)).toEqual(["- [ ] B", "- [x] A", "  - [x] a1", "  - [x] a2"]);
  });

  describe("sub-tasks and their parent", () => {
    it("ticking the last open sub-task ticks the parent, which sinks too", () => {
      const doc = ["- [ ] A", "  - [x] a1", "  - [ ] a2", "- [ ] B"];
      expect(run(doc, 2)).toEqual(["- [ ] B", "- [x] A", "  - [x] a1", "  - [x] a2"]);
    });

    it("the parent stays open while a sub-task is", () => {
      const doc = ["- [ ] A", "  - [ ] a1", "  - [ ] a2"];
      expect(run(doc, 1)).toEqual(["- [ ] A", "  - [ ] a2", "  - [x] a1"]);
    });

    it("unticking a sub-task unticks the parent, which rises back", () => {
      const doc = ["- [ ] B", "- [x] A", "  - [x] a1", "  - [x] a2"];
      expect(run(doc, 3)).toEqual(["- [ ] A", "  - [ ] a2", "  - [x] a1", "- [ ] B"]);
    });

    it("ticking the parent ticks every sub-task, in their order", () => {
      const doc = ["- [ ] A", "  - [ ] a1", "  - [x] a2", "  - [ ] a3", "- [ ] B"];
      expect(run(doc, 0)).toEqual(["- [ ] B", "- [x] A", "  - [x] a1", "  - [x] a2", "  - [x] a3"]);
    });

    it("unticking the parent unticks every sub-task", () => {
      expect(run(["- [x] A", "  - [x] a1", "  - [x] a2"], 0)).toEqual(["- [ ] A", "  - [ ] a1", "  - [ ] a2"]);
    });

    it("goes up through every level", () => {
      const doc = ["- [ ] G", "  - [ ] P", "    - [ ] c1", "    - [x] c2", "  - [x] Q"];
      expect(run(doc, 2)).toEqual(["- [x] G", "  - [x] Q", "  - [x] P", "    - [x] c2", "    - [x] c1"]);
      expect(run(["- [x] G", "  - [x] P", "    - [x] c"], 2)).toEqual(["- [ ] G", "  - [ ] P", "    - [ ] c"]);
    });

    it("a plain item in between doesn't break the chain", () => {
      const doc = ["- [ ] Trip", "  - Documents", "    - [x] passport", "    - [ ] visa", "  - [x] tickets"];
      expect(run(doc, 3)).toEqual(["- [x] Trip", "  - Documents", "    - [x] passport", "    - [x] visa", "  - [x] tickets"]);
    });

    it("a task after a blank line is a list of its own, as for the progress bar", () => {
      expect(run(["- [ ] A", "  - [ ] a1", "", "  - [ ] a2"], 0)).toEqual(["- [x] A", "  - [x] a1", "", "  - [ ] a2"]);
      expect(run(["- [ ] A", "", "  - [ ] a2"], 2)).toEqual(["- [ ] A", "", "  - [x] a2"]);
    });

    it("leaves a code block nested in the parent as it is", () => {
      const doc = ["- [ ] A", "  - [ ] a1", "  ~~~", "  - [ ] code", "  ~~~"];
      expect(run(doc, 0)).toEqual(["- [x] A", "  - [x] a1", "  ~~~", "  - [ ] code", "  ~~~"]);
      expect(run(doc, 1)).toEqual(["- [x] A", "  - [x] a1", "  ~~~", "  - [ ] code", "  ~~~"]);
    });

    it("works the same with tabs (as Obsidian indents)", () => {
      expect(run(["- [ ] A", "\t- [x] a1", "\t- [ ] a2"], 2)).toEqual(["- [x] A", "\t- [x] a1", "\t- [x] a2"]);
      expect(run(["- [ ] A", "\t- [ ] a1", "\t\t- [ ] x"], 0)).toEqual(["- [x] A", "\t- [x] a1", "\t\t- [x] x"]);
    });

    it("a tick never unticks: a parent ticked by hand stays ticked", () => {
      const doc = ["- [x] A", "  - [ ] a1", "  - [ ] a2"];
      expect(run(doc, 1)).toEqual(["- [x] A", "  - [ ] a2", "  - [x] a1"]);
    });

    it("reports where each line went when the parent moves too", () => {
      const r = planTaskToggle(["- [ ] A", "  - [ ] a1", "- [ ] B"], 1, 1)!;
      expect(r.lines).toEqual(["- [ ] B", "- [x] A", "  - [x] a1"]);
      expect(r.order).toEqual([2, 0, 1]);
    });
  });

  it("reports where each line went, so the caret and folds can follow", () => {
    const r = planTaskToggle(["- [ ] a", "- [ ] b"], 0, 0)!;
    expect(r.order).toEqual([1, 0]);
  });

  it("leaves blank lines in a selection alone", () => {
    expect(run(["- a", "", "- b"], 0, 2)).toEqual(["- [ ] a", "", "- [ ] b"]);
  });
});
