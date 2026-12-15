import { describe, it, expect, vi, afterEach } from "vitest";
import { MAX_PATTERN, planRun, textPattern, type RunContext } from "../../alt-text-editor/src/automation/nodeRun";
import { addNode, connect, emptyGraph, parseGraph, setParam, type NodeGraph, type ParamValue } from "../../alt-text-editor/src/automation/nodeGraph";

const NOW = new Date(2026, 10, 2, 12, 0).getTime();

const ctxOf = (notes: Record<string, string>, extra: Partial<RunContext> = {}): RunContext => ({
  vaultPath: "/v",
  contents: new Map(Object.entries(notes).map(([k, v]) => [`/v/${k}`, v])),
  now: NOW,
  ...extra,
});

/** Every note of the vault → a Text filter → Move its "yes" and Trash its "no". */
function textGraph(params: Record<string, ParamValue>): { g: NodeGraph; src: string; filter: string; move: string; trash: string } {
  let g = emptyGraph();
  const src = addNode(g, "notes", 0, 0); g = src.graph;
  const filter = addNode(g, "text", 0, 0); g = filter.graph;
  for (const [k, v] of Object.entries(params)) g = setParam(g, filter.id, k, v);
  const move = addNode(g, "move", 0, 0); g = setParam(move.graph, move.id, "folder", "Done");
  const trash = addNode(g, "trash", 0, 0); g = trash.graph;
  g = connect(g, src.id, "out", filter.id)!;
  g = connect(g, filter.id, "yes", move.id)!;
  g = connect(g, filter.id, "no", trash.id)!;
  return { g, src: src.id, filter: filter.id, move: move.id, trash: trash.id };
}

const notes = { "2026-01 a.md": "plain", "b.md": "x".repeat(40), "Projects/c.md": "aaaa" };

afterEach(() => { vi.restoreAllMocks(); });

describe("a Text filter's pattern runs only in a graph approved here", () => {
  it("approved: the pattern splits the notes as before", () => {
    const { g, filter } = textGraph({ where: "name", op: "regex", value: "^\\d{4}-" });
    const plan = planRun(g, ctxOf(notes, { approved: true }), { kind: "manual" });
    expect(plan.flows[filter]).toEqual({ yes: ["/v/2026-01 a.md"], no: ["/v/Projects/c.md", "/v/b.md"] });
    expect(plan.moves.map((m) => m.path)).toEqual(["/v/2026-01 a.md"]);
    expect(plan.trash.map((x) => x.path)).toEqual(["/v/Projects/c.md", "/v/b.md"]);
    expect(plan.held).toEqual([]);
  });

  it("not approved (the canvas opened on someone else's .node): no pattern runs, nothing gets past it", () => {
    const test = vi.spyOn(RegExp.prototype, "test");
    const exec = vi.spyOn(RegExp.prototype, "exec");
    const { g, filter, move, trash } = textGraph({ where: "text", op: "regex", value: "^([\\s\\S]*[\\s\\S]*)*\\u0001" });
    const at = performance.now();
    const plan = planRun(g, ctxOf(notes), { kind: "manual" });
    // Run on these notes, the pattern wouldn't finish (18 characters took a minute).
    expect(performance.now() - at).toBeLessThan(1000);
    // The pattern was never tried on a note: its counts wait for the automation to be on.
    expect(test.mock.calls.some(([s]) => Object.values(notes).includes(s as string))).toBe(false);
    expect(exec.mock.calls.some(([s]) => Object.values(notes).includes(s as string))).toBe(false);
    expect(plan.held).toEqual([filter]);
    expect(plan.inputs[filter]).toHaveLength(3); // it was reached, just not run
    expect(plan.flows[filter]).toBeUndefined();
    // Neither branch gets a note — "no" isn't every note, so the Trash gets none.
    expect(plan.inputs[move]).toBeUndefined();
    expect(plan.inputs[trash]).toBeUndefined();
    expect(plan.moves).toEqual([]);
    expect(plan.trash).toEqual([]);
  });

  it("the same for a run (Run now, ⌘P) and with approved: false said outright", () => {
    const { g, filter } = textGraph({ where: "name", op: "regex", value: "a" });
    for (const event of [{ kind: "manual" } as const, { kind: "command", path: "/v/b.md" } as const]) {
      expect(planRun(g, ctxOf(notes, { approved: false }), event).flows[filter]).toBeUndefined();
    }
  });

  it("“contains” isn't a pattern: it runs whoever made the graph", () => {
    const { g, filter } = textGraph({ where: "name", op: "contains", value: "2026" });
    const plan = planRun(g, ctxOf(notes), { kind: "manual" });
    expect(plan.flows[filter]).toEqual({ yes: ["/v/2026-01 a.md"], no: ["/v/Projects/c.md", "/v/b.md"] });
    expect(plan.held).toEqual([]);
  });

  it("an empty pattern does nothing, approved or not, as before", () => {
    const { g, filter } = textGraph({ where: "name", op: "regex", value: "  " });
    for (const approved of [true, false]) {
      const plan = planRun(g, ctxOf(notes, { approved }), { kind: "manual" });
      expect(plan.flows[filter]).toEqual({ yes: [], no: [] });
      expect(plan.held).toEqual([]);
    }
  });
});

describe("textPattern — what a pattern is", () => {
  it("a pattern, case-insensitive, Unicode", () => {
    expect(textPattern("^\\d{4}-")?.test("2026-01 a")).toBe(true);
    expect(textPattern("ПЛАН")?.test("план недели")).toBe(true);
    expect(textPattern("\\p{L}+")?.test("é")).toBe(true);
  });

  it("not a pattern: a typo, or longer than any one typed by hand", () => {
    expect(textPattern("(")).toBeNull();
    expect(textPattern("a".repeat(MAX_PATTERN))).not.toBeNull();
    expect(textPattern("a".repeat(MAX_PATTERN + 1))).toBeNull();
  });

  it("a too long pattern sends every note to “no”, as a typo does — even approved", () => {
    const { g, filter } = textGraph({ where: "name", op: "regex", value: `(${"a|".repeat(MAX_PATTERN)}b)` });
    const plan = planRun(g, ctxOf(notes, { approved: true }), { kind: "manual" });
    expect(plan.flows[filter]).toEqual({ yes: [], no: ["/v/2026-01 a.md", "/v/Projects/c.md", "/v/b.md"] });
  });
});

describe("planRun on the biggest graph a file may hold", () => {
  it("a thousand “Ticked links” and a thousand Moves are counted at once", () => {
    // Each Ticked links source leads to its own Move: what a list's ticks move was
    // looked up for every source and every Move, with a walk of the graph each time.
    const nodes: unknown[] = [];
    const links: unknown[] = [];
    for (let i = 0; i < 1000; i++) {
      nodes.push({ id: `c${i}`, kind: "checked", params: { file: `List ${i}` } });
      nodes.push({ id: `m${i}`, kind: "move", params: { folder: `Done/${i}` } });
      links.push({ from: `c${i}`, port: "out", to: `m${i}` });
    }
    // More links, each of the sources into the next few Moves.
    for (let i = 0; links.length < 5000; i++) for (const k of [1, 2, 3, 4]) if (links.length < 5000) links.push({ from: `c${i}`, port: "out", to: `m${(i + k) % 1000}` });
    const g = parseGraph(JSON.stringify({ nodes, links }));
    expect(g.nodes).toHaveLength(2000);
    expect(g.links).toHaveLength(5000);
    const files = { "List 0.md": "- [x] [[a]]\n", "a.md": "a" };
    const at = performance.now();
    const plan = planRun(g, ctxOf(files, { approved: true }), { kind: "manual" });
    // About 40 ms on its own (a walk of the graph for each pair never finished).
    expect(performance.now() - at).toBeLessThan(1000);
    expect(plan.flows.c0).toEqual({ out: ["/v/a.md"] });
  });
});
