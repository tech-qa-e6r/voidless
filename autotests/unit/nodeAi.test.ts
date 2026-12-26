import { describe, it, expect } from "vitest";
import { AI_BLOCK_HEAD, findAiBlocks, splitForAi, takeAiSuggestion, withAiBlock } from "../../alt-text-editor/src/automation/nodeAi";
import { addNode, connect, emptyGraph, setParam } from "../../alt-text-editor/src/automation/nodeGraph";
import { planRun, type RunContext } from "../../alt-text-editor/src/automation/nodeRun";

const NOTE = "---\nstatus: draft\n---\nHello wrld.\nSecond line.\n";

describe("AI block", () => {
  it("goes below the note as a callout; the note's text is left as it was", () => {
    const out = withAiBlock(NOTE, "Hello world.\nSecond line.");
    expect(out.startsWith(NOTE.trimEnd())).toBe(true);
    expect(out.endsWith(`\n\n${AI_BLOCK_HEAD}\nHello world.\nSecond line.\n<!-- /callout -->\n`)).toBe(true);
    expect(findAiBlocks(out)).toEqual([{ head: 6, foot: 9, suggestion: "Hello world.\nSecond line." }]);
  });

  it("what goes to Claude: the text without YAML and without earlier answers", () => {
    const twice = withAiBlock(withAiBlock(NOTE, "one"), "two");
    expect(splitForAi(twice)).toEqual({ yaml: "---\nstatus: draft\n---\n", body: "Hello wrld.\nSecond line." });
  });

  it("taking it: YAML kept, the text replaced by the pick, the blocks gone", () => {
    const withBlock = withAiBlock(NOTE, "Hello world.\nSecond line.");
    expect(takeAiSuggestion(withBlock, "Hello world.\nSecond line.")).toBe("---\nstatus: draft\n---\nHello world.\nSecond line.\n");
  });

  it("a mark inside a code block isn't a block; another callout isn't one either", () => {
    const text = "```\n<!-- callout #9d7bea --> ✨ AI\nx\n<!-- /callout -->\n```\n<!-- callout #4c8dff --> Note\ny\n<!-- /callout -->\n";
    expect(findAiBlocks(text)).toEqual([]);
  });
});

describe("AI node in a run", () => {
  const graph = () => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const ai = addNode(g, "ai", 0, 0); g = ai.graph;
    return { g: connect(g, src.id, "out", ai.id)!, id: ai.id };
  };
  const ctx: RunContext = { vaultPath: "/v", contents: new Map([["/v/a.md", "text"]]), now: 0 };

  it("only on Run now and ⌘P — a save or a schedule never sends a paid request", () => {
    const { g, id } = graph();
    expect(planRun(g, ctx, { kind: "manual" }).ai).toEqual([{ node: id, path: "/v/a.md", instruction: expect.any(String), mode: "below" }]);
    expect(planRun(g, ctx, { kind: "save", path: "/v/a.md" }).ai).toEqual([]);
    expect(planRun(g, ctx, { kind: "daily" }).ai).toEqual([]);
  });

  it("once per note, nothing without an instruction", () => {
    const { g, id } = graph();
    expect(planRun(g, { ...ctx, done: new Map([[id, new Set(["/v/a.md"])]]) }, { kind: "manual" }).ai).toEqual([]);
    expect(planRun(setParam(g, id, "instruction", " "), ctx, { kind: "manual" }).ai).toEqual([]);
  });
});
