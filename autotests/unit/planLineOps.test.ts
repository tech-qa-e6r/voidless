import { describe, it, expect } from "vitest";
import { planLineMove, planLineDelete, type FoldSpan } from "../../alt-text-editor/src/lineOps";

// A checklist where A and B are collapsed: on screen it reads "A ▸ / B ▸ / C".
const doc = ["- [ ] A", "  - a1", "  - a2", "- [ ] B", "  - b1", "- [ ] C"];
const folds: FoldSpan[] = [{ head: 0, end: 2 }, { head: 3, end: 4 }];

const apply = (
  lines: string[], f: FoldSpan[], sel: [number, number], forward: boolean,
) => {
  const plan = planLineMove(lines.length, f, sel[0], sel[1], forward);
  if (!plan) return null;
  return [
    ...lines.slice(0, plan.from),
    ...plan.order.map((i) => lines[i]),
    ...lines.slice(plan.to + 1),
  ];
};

describe("planLineMove", () => {
  it("swaps single lines when nothing is collapsed", () => {
    const flat = ["a", "b", "c"];
    expect(apply(flat, [], [1, 1], true)).toEqual(["a", "c", "b"]);
    expect(apply(flat, [], [1, 1], false)).toEqual(["b", "a", "c"]);
  });

  it("steps over a collapsed neighbour whole instead of into its hidden lines", () => {
    // C moves up past all of B, not just past "  - b1", which is invisible.
    expect(apply(doc, folds, [5, 5], false)).toEqual([
      "- [ ] A", "  - a1", "  - a2", "- [ ] C", "- [ ] B", "  - b1",
    ]);
  });

  it("carries the children a collapsed item hides", () => {
    expect(apply(doc, folds, [0, 0], true)).toEqual([
      "- [ ] B", "  - b1", "- [ ] A", "  - a1", "  - a2", "- [ ] C",
    ]);
  });

  it("reports where each line went, so folds can follow", () => {
    const plan = planLineMove(doc.length, folds, 0, 0, true)!;
    expect(plan).toMatchObject({ from: 0, to: 4 });
    expect(plan.order).toEqual([3, 4, 0, 1, 2]);
  });

  it("leaves visible children behind — only hidden ones travel", () => {
    const open = [{ head: 3, end: 4 }]; // A expanded, B collapsed
    expect(apply(doc, open, [0, 0], true)).toEqual([
      "  - a1", "- [ ] A", "  - a2", "- [ ] B", "  - b1", "- [ ] C",
    ]);
  });

  it("moves a multi-line selection as one block", () => {
    // B (collapsed) plus C, over A (collapsed) — both ends of the swap stay whole.
    expect(apply(doc, folds, [3, 5], false)).toEqual([
      "- [ ] B", "  - b1", "- [ ] C", "- [ ] A", "  - a1", "  - a2",
    ]);
  });

  it("grows over nested folds", () => {
    const nested = ["- p", "  - c", "    - c1", "- q"];
    const f: FoldSpan[] = [{ head: 0, end: 2 }, { head: 1, end: 2 }];
    expect(apply(nested, f, [0, 0], true)).toEqual(["- q", "- p", "  - c", "    - c1"]);
  });

  it("takes the whole fold along when the caret sits inside one", () => {
    // Defensive: the caret shouldn't be on a hidden line, but if it is, the parent moves.
    const plan = planLineMove(doc.length, folds, 1, 1, true)!;
    expect(plan).toMatchObject({ from: 0, to: 4, order: [3, 4, 0, 1, 2] });
  });

  it("returns null at the document edges", () => {
    expect(planLineMove(doc.length, folds, 0, 0, false)).toBeNull();
    expect(planLineMove(doc.length, folds, 5, 5, true)).toBeNull();
    // The last line is hidden inside A's fold — the block reaches the end, so nothing moves.
    expect(planLineMove(3, [{ head: 0, end: 2 }], 0, 0, true)).toBeNull();
  });
});

describe("planLineDelete", () => {
  it("takes just the caret's line when nothing is collapsed under it", () => {
    expect(planLineDelete(folds, 5, 5)).toEqual({ from: 5, to: 5 });
  });

  it("takes a collapsed item together with the children it hides", () => {
    expect(planLineDelete(folds, 0, 0)).toEqual({ from: 0, to: 2 });
    expect(planLineDelete(folds, 3, 3)).toEqual({ from: 3, to: 4 });
  });

  it("takes the whole item when the caret sits on a hidden line", () => {
    expect(planLineDelete(folds, 1, 1)).toEqual({ from: 0, to: 2 });
  });

  it("covers every fold a multi-line selection touches", () => {
    expect(planLineDelete(folds, 2, 3)).toEqual({ from: 0, to: 4 });
  });

  it("grows over nested folds", () => {
    const nested: FoldSpan[] = [{ head: 0, end: 2 }, { head: 1, end: 2 }];
    expect(planLineDelete(nested, 0, 0)).toEqual({ from: 0, to: 2 });
  });
});
