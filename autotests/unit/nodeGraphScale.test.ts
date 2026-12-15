import { describe, it, expect } from "vitest";
import {
  KIND_ORDER, NODE_KINDS, connect, emptyGraph, parseGraph, reachableFrom, reaches, topoOrder,
  type GraphLink, type GraphNode, type NodeGraph, type NodeKind, type PortName,
} from "../../alt-text-editor/src/automation/nodeGraph";
import { allCardWarnings, linkMarks } from "../../alt-text-editor/src/automation/nodeWarnings";
import { planRun } from "../../alt-text-editor/src/automation/nodeRun";

// The graph code as it was before it was made to scale (a crafted .node file of 2000
// blocks took seconds to parse, every minute and on every save) — what every graph must
// still come out as.
const old = {
  nodeById: (g: NodeGraph, id: string) => g.nodes.find((n) => n.id === id),
  reaches(g: NodeGraph, from: string, to: string): boolean {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === to) return true;
      if (seen.has(cur)) continue;
      seen.add(cur);
      for (const l of g.links) if (l.from === cur) stack.push(l.to);
    }
    return false;
  },
  connect(g: NodeGraph, from: string, port: PortName, to: string): NodeGraph | null {
    const a = old.nodeById(g, from);
    const b = old.nodeById(g, to);
    if (!a || !b || from === to) return null;
    if (!NODE_KINDS[a.kind].outputs.includes(port) || !NODE_KINDS[b.kind].input) return null;
    if (g.links.some((l) => l.from === from && l.port === port && l.to === to)) return null;
    if (old.reaches(g, to, from)) return null;
    return { ...g, links: [...g.links, { from, port, to }] };
  },
  /** A link drawn on the canvas since the node audit (10.11.2026): Create note doesn't go
   *  into Move, Rename or the Trash, a filter's "yes" and "no" don't go into one block, and
   *  a Set field after Create note sets "if empty". A file's links stay as they were. */
  drawn(g: NodeGraph, from: string, port: PortName, to: string): NodeGraph | null {
    const a = old.nodeById(g, from), b = old.nodeById(g, to);
    if (a?.kind === "newNote" && ["move", "rename", "trash"].includes(b?.kind ?? "")) return null;
    if (g.links.some((l) => l.from === from && l.to === to && l.port !== port)) return null;
    const next = old.connect(g, from, port, to);
    const fresh = b?.kind === "setField" && b.params.op === "set" && !String(b.params.field ?? "").trim() && !g.links.some((l) => l.to === to);
    if (!next || a?.kind !== "newNote" || !fresh) return next;
    return { ...next, nodes: next.nodes.map((n) => (n.id === to ? { ...n, params: { ...n.params, op: "ifEmpty" } } : n)) };
  },
  /** The links parseGraph kept of `raw`, for nodes it kept. */
  links(nodes: GraphNode[], raw: unknown[]): GraphLink[] {
    let g: NodeGraph = { version: 1, enabled: true, nodes, links: [] };
    for (const l of raw) {
      const link = l as Partial<GraphLink> | null;
      if (!link || typeof link.from !== "string" || typeof link.to !== "string" || !["out", "yes", "no"].includes(link.port as string)) continue;
      g = old.connect(g, link.from, link.port as PortName, link.to) ?? g;
    }
    return g.links;
  },
  topoOrder(g: NodeGraph): GraphNode[] {
    const indeg = new Map(g.nodes.map((n) => [n.id, 0]));
    for (const l of g.links) indeg.set(l.to, (indeg.get(l.to) ?? 0) + 1);
    const queue = g.nodes.filter((n) => indeg.get(n.id) === 0);
    const out: GraphNode[] = [];
    while (queue.length) {
      const n = queue.shift()!;
      out.push(n);
      for (const l of g.links) {
        if (l.from !== n.id) continue;
        const left = (indeg.get(l.to) ?? 0) - 1;
        indeg.set(l.to, left);
        if (left === 0) {
          const next = old.nodeById(g, l.to);
          if (next) queue.push(next);
        }
      }
    }
    return out;
  },
};

/** The same random numbers on every run (mulberry32). */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = Object.keys(NODE_KINDS) as NodeKind[];
const PORTS = ["out", "yes", "no", "in", 7, null] as const;

/** A .node file as anyone may write one: odd kinds and ports, links to nowhere, onto
 *  themselves, twice, round in loops. */
function randomFile(rnd: () => number): { nodes: unknown[]; links: unknown[] } {
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)];
  const n = 1 + Math.floor(rnd() * 12);
  const ids = Array.from({ length: n }, (_, i) => (rnd() < 0.1 ? `x${i}` : `n${i + 1}`));
  const nodes = ids.map((id) => ({ id: rnd() < 0.05 ? pick(ids) : id, kind: rnd() < 0.05 ? "explode" : pick(KINDS), x: 0, y: 0, params: {} }));
  const links = Array.from({ length: Math.floor(rnd() * 30) }, () => (rnd() < 0.03 ? null : {
    from: rnd() < 0.05 ? "ghost" : pick(ids),
    port: rnd() < 0.85 ? pick(PORTS.slice(0, 3)) : pick(PORTS),
    to: rnd() < 0.05 ? "ghost" : pick(ids),
  }));
  return { nodes, links };
}

/** Any links between any nodes — loops, duplicates, ends that aren't nodes — as the
 *  canvas's own code may hand them to topoOrder and reaches. */
function randomGraph(rnd: () => number): NodeGraph {
  const n = 1 + Math.floor(rnd() * 10);
  const nodes: GraphNode[] = Array.from({ length: n }, (_, i) => ({ id: `n${i + 1}`, kind: KINDS[Math.floor(rnd() * KINDS.length)], x: 0, y: 0, params: {} }));
  const end = () => (rnd() < 0.05 ? "ghost" : `n${1 + Math.floor(rnd() * n)}`);
  const links: GraphLink[] = Array.from({ length: Math.floor(rnd() * 20) }, () => ({ from: end(), port: (["out", "yes", "no"] as const)[Math.floor(rnd() * 3)], to: end() }));
  return { version: 1, enabled: true, nodes, links };
}

describe("graph code — the same results as before", () => {
  it("parseGraph keeps exactly the links it kept before", () => {
    const rnd = random(1);
    for (let i = 0; i < 3000; i++) {
      const file = randomFile(rnd);
      const g = parseGraph(JSON.stringify(file));
      expect(g.links, JSON.stringify(file)).toEqual(old.links(g.nodes, file.links));
    }
  });

  it("topoOrder gives the same order, loops and dangling links too", () => {
    const rnd = random(2);
    for (let i = 0; i < 3000; i++) {
      const g = randomGraph(rnd);
      expect(topoOrder(g).map((n) => n.id), JSON.stringify(g)).toEqual(old.topoOrder(g).map((n) => n.id));
    }
  });

  it("reaches, reachableFrom and connect answer as before", () => {
    const rnd = random(3);
    for (let i = 0; i < 400; i++) {
      const g = randomGraph(rnd);
      const from = reachableFrom(g);
      // Every answer for every pair, compared at once: an expect each took seconds.
      const got: unknown[] = [], want: unknown[] = [];
      for (const a of [...g.nodes.map((n) => n.id), "ghost"]) {
        const fed = from(a);
        for (const b of [...g.nodes.map((n) => n.id), "ghost"]) {
          const was = old.reaches(g, a, b);
          got.push(`${a}→${b} ${reaches(g, a, b)} ${fed.has(b)}`);
          want.push(`${a}→${b} ${was} ${was}`);
          for (const port of ["out", "yes", "no"] as const) {
            got.push(connect(g, a, port, b)?.links ?? null);
            want.push(old.drawn(g, a, port, b)?.links ?? null);
          }
        }
      }
      expect(got, JSON.stringify(g)).toEqual(want);
    }
  });

  it("the canvas still can't link a loop, a duplicate or a port the block lacks", () => {
    let g = emptyGraph();
    g = { ...g, nodes: [
      { id: "s", kind: "saved", x: 0, y: 0, params: {} },
      { id: "f", kind: "field", x: 0, y: 0, params: {} },
      { id: "m", kind: "move", x: 0, y: 0, params: {} },
    ] };
    g = connect(g, "s", "out", "f")!;
    g = connect(g, "f", "yes", "m")!;
    expect(connect(g, "f", "yes", "m")).toBeNull(); // twice
    expect(connect(g, "f", "out", "m")).toBeNull(); // a filter has no "out"
    expect(connect(g, "m", "out", "f")).toBeNull(); // a Move has no output
    expect(connect(g, "f", "no", "s")).toBeNull(); // a source takes nothing in
    expect(connect(g, "f", "no", "f")).toBeNull(); // onto itself
    const loop = { ...g, nodes: [...g.nodes, { id: "t", kind: "tag" as const, x: 0, y: 0, params: {} }] };
    const on = connect(connect(loop, "f", "no", "t")!, "t", "yes", "f");
    expect(on).toBeNull(); // f → t → f
  });
});

/** A chain of `n` filters, n1 → n2 → … by "yes", its links listed from the end — what
 *  made every link walk the whole chain and look at every link on the way. */
const chainFile = (n: number, extra: GraphLink[] = []) => JSON.stringify({
  version: 1, enabled: true,
  nodes: Array.from({ length: n }, (_, i) => ({ id: `n${i + 1}`, kind: "field", x: 0, y: 0, params: { field: "status", value: "done" } })),
  links: [
    ...Array.from({ length: n - 1 }, (_, i) => ({ from: `n${n - i - 1}`, port: "yes", to: `n${n - i}` })),
    ...extra,
  ],
});

const timed = <T,>(f: () => T): { ms: number; value: T } => {
  const at = performance.now();
  const value = f();
  return { ms: performance.now() - at, value };
};

describe("graph code — a crafted .node file can't hang the app", () => {
  it("a chain of 2000 blocks parses at once (it took seconds)", () => {
    const text = chainFile(2000);
    const { ms, value } = timed(() => parseGraph(text));
    expect(value.nodes).toHaveLength(2000);
    expect(value.links).toHaveLength(1999);
    // About 20 ms on its own (it took 9 s); the bounds here leave room for a busy run.
    expect(ms).toBeLessThan(1000);
  });

  it("the most links a graph may have, with a loop that has to be looked for each time", () => {
    // The "no" of the first blocks skips ahead twice each (no loop: each new link walks
    // the rest of the chain to be sure), and the last link closes a loop.
    const n = 2000;
    const extra: GraphLink[] = [];
    for (let i = 1; extra.length < 5000 - n; i++) for (const k of [2, 3]) if (extra.length < 5000 - n) extra.push({ from: `n${i}`, port: "no", to: `n${i + k}` });
    extra[extra.length - 1] = { from: `n${n}`, port: "no", to: "n1" };
    const text = chainFile(n, extra);
    const { ms, value } = timed(() => parseGraph(text));
    expect(value.links).toHaveLength(1999 + 2999); // the loop's link is dropped
    // About 50 ms on its own (it took 27 s).
    expect(ms).toBeLessThan(1000);
  });

  it("more blocks or links than any graph has: not a graph (the canvas shows the text, the runner skips it)", () => {
    expect(() => parseGraph(chainFile(2001))).toThrow("not a graph");
    const links = Array.from({ length: 5001 }, (_, i) => ({ from: "a", port: "out", to: `b${i}` }));
    expect(() => parseGraph(JSON.stringify({ nodes: [{ id: "a", kind: "saved" }], links }))).toThrow("not a graph");
    // At the limit it's still one.
    expect(parseGraph(chainFile(2000)).nodes).toHaveLength(2000);
  });

  it("topoOrder and reaches on the biggest graph are quick", () => {
    const g = parseGraph(chainFile(2000));
    const order = timed(() => topoOrder(g));
    expect(order.value.map((n) => n.id)).toEqual(g.nodes.map((n) => n.id));
    expect(order.ms).toBeLessThan(1000);
    const walk = timed(() => reaches(g, "n1", "n2000"));
    expect(walk.value).toBe(true);
    expect(walk.ms).toBeLessThan(200);
  });

  it("the cards' warnings and a save through First N on the biggest graph are quick", () => {
    // 1000 sources into a chain of 1000 First N blocks: every card asks every source.
    const nodes = Array.from({ length: 2000 }, (_, i) => ({ id: `n${i + 1}`, kind: i < 1000 ? "saved" : i < 1999 ? "limit" : "list", x: 0, y: 0, params: i === 1999 ? { file: "L" } : {} }));
    const links = [
      ...Array.from({ length: 1000 }, (_, i) => ({ from: `n${i + 1}`, port: "out", to: "n1001" })),
      ...Array.from({ length: 999 }, (_, i) => ({ from: `n${1001 + i}`, port: "yes", to: `n${1002 + i}` })),
    ];
    const g = parseGraph(JSON.stringify({ nodes, links }));
    expect(g.links).toHaveLength(1999);
    // About 150 ms on its own (900 ms before the shape was sorted out once).
    const warned = timed(() => allCardWarnings(g));
    expect(warned.ms).toBeLessThan(2000);
    // The block search for a link let go there: every kind of block tried at its end.
    const marked = timed(() => linkMarks(g, "n1999", "yes", KIND_ORDER.filter((k) => NODE_KINDS[k].input)));
    expect(marked.value.size).toBeGreaterThan(0);
    expect(marked.ms).toBeLessThan(2000);
    const contents = new Map(Array.from({ length: 50 }, (_, i): [string, string] => [`/v/${i}.md`, "x"]));
    const plan = timed(() => planRun(g, { vaultPath: "/v", contents, changedAt: new Map([...contents.keys()].map((p) => [p, 0])), now: 0 }, { kind: "save", path: "/v/1.md" }));
    expect(plan.value.lists).toHaveLength(1);
    expect(plan.ms).toBeLessThan(2000);
  });
});
