import { describe, it, expect } from "vitest";
import {
  LayoutLeaf,
  LayoutSplit,
  LayoutNode,
  DividerSpec,
  getLeafIds,
  findNodeById,
  addLeafToTree,
  removeNodeByIdFromTree,
  resizeSiblings,
  cascadeResize,
  setSplitChildSizes,
  computePaneRects,
  computeDividerSpecs,
  treeToString,
  otherPaneShowing,
} from "../../alt-text-editor/src/layoutTree";

const leaf = (id: string, size = 1): LayoutLeaf => ({ type: "leaf", id, paneId: id, size });
const split = (
  id: string,
  dir: "vertical" | "horizontal",
  children: LayoutNode[],
  size = 1,
): LayoutSplit => ({ type: "split", id, dir, children, size });

describe("getLeafIds / findNodeById", () => {
  it("lists leaf paneIds in tree order", () => {
    const tree = split("s0", "vertical", [leaf("p0"), split("s1", "horizontal", [leaf("p1"), leaf("p2")])]);
    expect(getLeafIds(tree)).toEqual(["p0", "p1", "p2"]);
  });

  it("finds nodes by id and returns null when absent", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    expect(findNodeById(tree, "p1")?.id).toBe("p1");
    expect(findNodeById(tree, "s0")?.type).toBe("split");
    expect(findNodeById(tree, "nope")).toBeNull();
  });
});

describe("addLeafToTree", () => {
  it("wraps a single leaf into a new split (after)", () => {
    const out = addLeafToTree(leaf("p0"), "p0", leaf("p1"), "vertical", "s0", "after");
    expect(out.type).toBe("split");
    expect(getLeafIds(out)).toEqual(["p0", "p1"]);
  });

  it("honours before/after position", () => {
    const out = addLeafToTree(leaf("p0"), "p0", leaf("p1"), "vertical", "s0", "before");
    expect(getLeafIds(out)).toEqual(["p1", "p0"]);
  });

  it("inserts as a sibling when the split direction matches", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    const out = addLeafToTree(tree, "p1", leaf("p2"), "vertical", "sx", "after");
    expect(out.type).toBe("split");
    expect((out as LayoutSplit).children.length).toBe(3); // no new nesting
    expect(getLeafIds(out)).toEqual(["p0", "p1", "p2"]);
  });

  it("nests a new split when the direction differs", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    const out = addLeafToTree(tree, "p1", leaf("p2"), "horizontal", "sx", "after") as LayoutSplit;
    expect(out.children.length).toBe(2); // p0 + nested split
    const nested = out.children[1] as LayoutSplit;
    expect(nested.type).toBe("split");
    expect(nested.dir).toBe("horizontal");
    expect(getLeafIds(out)).toEqual(["p0", "p1", "p2"]);
  });

  it("leaves the tree untouched when target is missing", () => {
    const out = addLeafToTree(leaf("p0"), "ghost", leaf("p1"), "vertical", "s0");
    expect(out).toEqual(leaf("p0"));
  });

  it("gives a new sibling the average size of existing children (stays visible at any scale)", () => {
    // After divider drags sizes can be large; a hardcoded size-1 newcomer would render ~0.
    const tree = split("s0", "vertical", [leaf("p0", 600), leaf("p1", 300)]);
    const out = addLeafToTree(tree, "p1", leaf("p2"), "vertical", "sx", "after") as LayoutSplit;
    const p2 = out.children[2];
    expect(p2.id).toBe("p2");
    expect(p2.size).toBe(450); // (600 + 300) / 2
  });
});

describe("removeNodeByIdFromTree", () => {
  it("collapses a 2-child split to the surviving leaf, keeping the parent size", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")], 0.7);
    const out = removeNodeByIdFromTree(tree, "p1");
    expect(out).toEqual({ type: "leaf", id: "p0", paneId: "p0", size: 0.7 });
  });

  it("keeps a split when more than one child remains", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1"), leaf("p2")]);
    const out = removeNodeByIdFromTree(tree, "p1") as LayoutSplit;
    expect(out.type).toBe("split");
    expect(getLeafIds(out)).toEqual(["p0", "p2"]);
  });

  it("removes a whole subtree by split id", () => {
    const tree = split("s0", "vertical", [leaf("p0"), split("s1", "horizontal", [leaf("p1"), leaf("p2")])]);
    const out = removeNodeByIdFromTree(tree, "s1");
    expect(out).toEqual({ type: "leaf", id: "p0", paneId: "p0", size: 1 });
  });

  it("returns null when the root itself is removed", () => {
    expect(removeNodeByIdFromTree(leaf("p0"), "p0")).toBeNull();
  });
});

describe("resizeSiblings", () => {
  it("updates the sizes of two sibling nodes", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    const out = resizeSiblings(tree, "p0", "p1", 1.5, 0.5) as LayoutSplit;
    expect(out.children.map((c) => c.size)).toEqual([1.5, 0.5]);
  });
});

describe("computePaneRects", () => {
  it("splits width evenly for a vertical split", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    const acc = new Map();
    computePaneRects(tree, { left: 0, top: 0, width: 100, height: 100 }, acc);
    expect(acc.get("p0")).toEqual({ left: 0, top: 0, width: 50, height: 100 });
    expect(acc.get("p1")).toEqual({ left: 50, top: 0, width: 50, height: 100 });
  });

  it("splits height for a horizontal split and respects sizes", () => {
    const tree = split("s0", "horizontal", [leaf("p0", 3), leaf("p1", 1)]);
    const acc = new Map();
    computePaneRects(tree, { left: 0, top: 0, width: 100, height: 100 }, acc);
    expect(acc.get("p0")).toEqual({ left: 0, top: 0, width: 100, height: 75 });
    expect(acc.get("p1")).toEqual({ left: 0, top: 75, width: 100, height: 25 });
  });
});

describe("cascadeResize", () => {
  it("redistributes between the two adjacent panes (no cascade needed)", () => {
    expect(cascadeResize([300, 300], 1, 50, 80)).toEqual([350, 250]);
    expect(cascadeResize([300, 300], 1, -50, 80)).toEqual([250, 350]);
  });

  it("keeps pushing past a neighbour's min into the next pane (rightward)", () => {
    // drag boundary 1 right by 300: p1 (300) can only give 220 down to min 80,
    // remaining 80 comes from p2; p0 grows by the full 300.
    expect(cascadeResize([300, 300, 300], 1, 300, 80)).toEqual([600, 80, 220]);
  });

  it("keeps pushing past a neighbour's min into the next pane (leftward)", () => {
    expect(cascadeResize([300, 300, 300], 2, -300, 80)).toEqual([220, 80, 600]);
  });

  it("clamps to available space and never goes below min", () => {
    // ask for way more than exists: right side collapses to all-min, rest goes left.
    const out = cascadeResize([300, 300, 300], 1, 9999, 80);
    expect(out).toEqual([740, 80, 80]);
    expect(Math.min(...out)).toBeGreaterThanOrEqual(80);
    expect(out.reduce((a, b) => a + b, 0)).toBe(900); // total preserved
  });

  it("preserves total for any drag", () => {
    const out = cascadeResize([100, 200, 150, 250], 2, -120, 50);
    expect(out.reduce((a, b) => a + b, 0)).toBe(700);
  });
});

describe("setSplitChildSizes", () => {
  it("replaces a split's direct child sizes by split id", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1"), leaf("p2")]);
    const out = setSplitChildSizes(tree, "s0", [600, 80, 220]) as LayoutSplit;
    expect(out.children.map(c => c.size)).toEqual([600, 80, 220]);
  });

  it("targets a nested split, leaving others untouched", () => {
    const tree = split("s0", "vertical", [leaf("p0"), split("s1", "horizontal", [leaf("p1"), leaf("p2")])]);
    const out = setSplitChildSizes(tree, "s1", [3, 1]) as LayoutSplit;
    const nested = out.children[1] as LayoutSplit;
    expect(nested.children.map(c => c.size)).toEqual([3, 1]);
    expect(out.children[0].size).toBe(1);
  });
});

describe("computeDividerSpecs / treeToString", () => {
  it("emits one divider between two siblings with their ids", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    const specs: DividerSpec[] = [];
    computeDividerSpecs(tree, { left: 0, top: 0, width: 100, height: 100 }, specs);
    expect(specs.length).toBe(1);
    expect(specs[0].dir).toBe("vertical");
    expect(specs[0].leftId).toBe("p0");
    expect(specs[0].rightId).toBe("p1");
    expect(specs[0].splitId).toBe("s0");
    expect(specs[0].index).toBe(1);
  });

  it("serialises the tree shape", () => {
    const tree = split("s0", "vertical", [leaf("p0"), leaf("p1")]);
    expect(treeToString(tree)).toBe("vertical[p0(sz=1),p1(sz=1)](sz=1)");
  });
});

describe("a link to a note already on screen in another pane", () => {
  const tree = split("s0", "vertical", [leaf("p0"), split("s1", "horizontal", [leaf("p1"), leaf("p2")])]);
  const active: Record<string, string> = { p0: "A.md", p1: "B.md", p2: "C.md" };
  const of = (id: string) => active[id];
  it("goes to the pane showing it", () => {
    expect(otherPaneShowing(tree, "p0", "B.md", of)).toBe("p1");
    expect(otherPaneShowing(tree, "p1", "C.md", of)).toBe("p2");
  });
  it("opens where it was clicked when no other pane shows it — or only this one does", () => {
    expect(otherPaneShowing(tree, "p0", "D.md", of)).toBeNull();
    expect(otherPaneShowing(tree, "p0", "A.md", of)).toBeNull();
    expect(otherPaneShowing(leaf("p0"), "p0", "B.md", of)).toBeNull();
  });
});
