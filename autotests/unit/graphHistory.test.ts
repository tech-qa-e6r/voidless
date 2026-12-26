import { describe, it, expect } from "vitest";
import { historyStep } from "../../alt-text-editor/src/automation/useGraphHistory";
import { emptyGraph, setParam, addNode, type NodeGraph } from "../../alt-text-editor/src/automation/nodeGraph";

const base = addNode(emptyGraph(), "tag", 0, 0);
const g = (tag: string): NodeGraph => setParam(base.graph, base.id, "tag", tag);

describe("canvas undo steps", () => {
  it("edits of one field in a row are one step", () => {
    let h = historyStep([], null, g(""), g("a"), "n1:tag", 0);
    h = historyStep(h.undo, h.last, g("a"), g("ab"), "n1:tag", 100);
    expect(h.undo.map((x) => x.nodes[0].params.tag)).toEqual([""]);
  });

  it("a letter typed and taken back leaves no step — and the next edit still gets one", () => {
    let h = historyStep([], null, g(""), g("a"), "n1:tag", 0);
    h = historyStep(h.undo, h.last, g("a"), g(""), "n1:tag", 100); // back where it began
    expect(h.undo).toEqual([]);
    h = historyStep(h.undo, h.last, g(""), g("b"), "n1:tag", 200);
    expect(h.undo.map((x) => x.nodes[0].params.tag)).toEqual([""]); // ⌘Z brings "" back
  });

  it("another field, or a pause, is a step of its own", () => {
    let h = historyStep([], null, g(""), g("a"), "n1:tag", 0);
    h = historyStep(h.undo, h.last, g("a"), g("ab"), "n1:tag", 5000);
    expect(h.undo).toHaveLength(2);
  });
});
