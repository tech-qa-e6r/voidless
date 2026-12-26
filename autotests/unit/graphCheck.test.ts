import { Children, createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { checkGraph } from "../../alt-text-editor/src/ai/graphCheck";
import { NodeFields, type FieldsContext } from "../../alt-text-editor/src/automation/NodeFields";
import { NODE_W, estimatedHeight } from "../../alt-text-editor/src/automation/nodeGeometry";
import {
  KIND_ORDER, NODE_KINDS, PARAM_CHOICES, connect, dailyExample, doneLogExample, inboxExample, parseGraph, removeNode, reviewExample, routingExample,
  serializeGraph, setParam, type GraphNode, type NodeGraph, type NodeKind,
} from "../../alt-text-editor/src/automation/nodeGraph";
import { planRun } from "../../alt-text-editor/src/automation/nodeRun";

// An automation written by the model: what the app would quietly drop is said, what passes
// is a graph the canvas can show — laid out, and switched off.

type Block = { id?: unknown; kind?: unknown; params?: unknown };
type Link = { from?: unknown; port?: unknown; to?: unknown };
const src = (nodes: (Block | unknown)[], links: (Link | unknown)[] = []) => JSON.stringify({ version: 1, nodes, links });
const link = (from: string, port: string, to: string) => ({ from, port, to });
const block = (id: string, kind: string, params?: Record<string, unknown>) => ({ id, kind, ...(params ? { params } : {}) });

const good = (source: string, was?: NodeGraph) => {
  const got = checkGraph(source, was);
  if (!got.ok) throw new Error(got.problems.join("\n"));
  expect(got.content).toBe(serializeGraph(got.graph));
  expect(parseGraph(got.content)).toEqual(got.graph);
  return got;
};
const bad = (source: string, was?: NodeGraph) => {
  const got = checkGraph(source, was);
  if (got.ok) throw new Error(`taken: ${got.content}`);
  return got.problems;
};
/** A filter between a source and a Move, with the settings given. */
const filter = (kind: string, params?: Record<string, unknown>) =>
  src([block("n1", "saved"), block("n2", kind, params), block("n3", "move", { folder: "X" })], [link("n1", "out", "n2"), link("n2", "yes", "n3")]);
const action = (kind: string, params?: Record<string, unknown>) => src([block("n1", "saved"), block("n2", kind, params)], [link("n1", "out", "n2")]);

/** A block of `kind` wired as it would be: fed if it takes notes in, going on to a list. */
const wired = (kind: NodeKind, params?: Record<string, unknown>) => {
  const spec = NODE_KINDS[kind];
  const nodes = [...(spec.input ? [block("n1", "saved")] : []), block("n2", kind, params), ...(spec.outputs.length ? [block("n3", "appendText", { text: "Hi" })] : [])];
  return src(nodes, [...(spec.input ? [link("n1", "out", "n2")] : []), ...spec.outputs.slice(0, 1).map((port) => link("n2", port, "n3"))]);
};

describe("[crit] a graph that works goes through", () => {
  it("each kind of block, with its settings left at their defaults", () => {
    for (const kind of KIND_ORDER) {
      const { graph } = good(wired(kind));
      expect(graph.nodes.find((n) => n.id === "n2")).toMatchObject({ kind, params: NODE_KINDS[kind].defaults() });
    }
  });

  it("the canvas's own examples, as they are", () => {
    for (const example of [routingExample(), reviewExample("Review.md", "To review"), inboxExample(), doneLogExample(), dailyExample()]) {
      // As a change of it: the same graph, every card in its place.
      expect(good(serializeGraph(example), example).graph).toEqual(example);
      // As a new one: only the places are the app's.
      const { graph } = good(serializeGraph(example));
      expect({ ...graph, nodes: graph.nodes.map((n) => ({ ...n, x: 0, y: 0 })) }).toEqual({ ...example, nodes: example.nodes.map((n) => ({ ...n, x: 0, y: 0 })) });
    }
  });

  it("the way out of a block needn't be named when there's one that's meant", () => {
    const { graph } = good(src([block("n1", "saved"), block("n2", "tag", { tag: "a" }), block("n3", "trash")], [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }]));
    expect(graph.links).toEqual([link("n1", "out", "n2"), link("n2", "yes", "n3")]);
  });

  it("the same link twice is one link; a time gets its zero", () => {
    const { graph } = good(src([block("n1", "notes", { time: "9:05" }), block("n2", "trash")], [link("n1", "out", "n2"), link("n1", "out", "n2")]));
    expect(graph.links).toHaveLength(1);
    expect(graph.nodes[0].params.time).toBe("09:05");
  });
});

describe("[crit] only the person turns it on", () => {
  it("whatever the file says, or said", () => {
    const on = { ...routingExample(), enabled: true };
    expect(good(serializeGraph(on)).graph.enabled).toBe(false);
    expect(good(serializeGraph(on), on).graph.enabled).toBe(false);
    // Without the key the app's reader takes a graph as on.
    expect(parseGraph(action("trash")).enabled).toBe(true);
    expect(good(action("trash")).graph.enabled).toBe(false);
    expect(JSON.parse(good(action("trash")).content).enabled).toBe(false);
  });
});

describe("[crit] what the app would drop without a word is said", () => {
  it("not a graph at all", () => {
    expect(bad("- a note")[0]).toContain("isn't valid JSON");
    for (const source of ["", "null", "[]", "1", "{}", '{"nodes":[]}', '{"nodes":{}}']) expect(bad(source)).toHaveLength(1);
    expect(bad('{"nodes":[{"id":"n1","kind":"saved"}],"links":{}}')[0]).toContain('"links" must be a list');
    expect(bad(src(Array.from({ length: 2001 }, (_, i) => block(`n${i}`, "saved"))))[0]).toContain("more blocks or links");
  });

  it("a block that isn't one, or a kind there isn't", () => {
    for (const node of [null, 5, "saved", [], {}, { kind: "saved" }, { id: 1, kind: "saved" }, { id: "", kind: "saved" }]) {
      expect(bad(src([node]))[0]).toContain('nodes[0] needs an "id"');
    }
    for (const kind of ["onSave", "Saved", "toString", "__proto__", "", null, undefined, 3]) {
      const [said] = bad(src([block("n1", kind as string)]));
      expect(said).toContain(`n1: there is no block kind ${JSON.stringify(kind)}`);
      expect(said).toContain(KIND_ORDER.join(", "));
    }
    // One the palette no longer offers isn't for a new graph.
    expect(bad(filter("stale"))[0]).toContain('no block kind "stale"');
  });

  it("two blocks of one name", () => {
    expect(bad(src([block("n1", "saved"), block("n1", "trash")]))).toEqual(["Two blocks are called n1."]);
  });

  it("a setting the block doesn't have, by the ones it has", () => {
    expect(bad(action("move", { to: "X" }))).toEqual(['n2 (move) has no setting "to". It has: folder.']);
    expect(bad(action("trash", { ask: true }))).toEqual(['n2 (trash) has no setting "ask". It has: none.']);
    expect(bad(`{"nodes":[{"id":"n1","kind":"saved","params":{"__proto__":{},"constructor":""}}]}`)).toHaveLength(2);
    expect(bad(src([{ id: "n1", kind: "saved", params: ["Tasks"] }]))[0]).toContain('"params" must be an object');
  });

  it("a value of another type", () => {
    expect(bad(action("move", { folder: 3 }))[0]).toBe('n2 (move): "folder" must be a string, not 3.');
    expect(bad(src([block("n1", "saved", { except: "Old" })]))[0]).toContain('"except" must be a list of strings');
    expect(bad(src([block("n1", "saved", { except: ["Old", 1] })]))[0]).toContain("list of strings");
    expect(bad(src([block("n1", "checked", { anywhere: "true" })]))[0]).toContain('"anywhere" must be a boolean');
    // "0 days" and "2.5 notes" fall back to the default in a run.
    for (const days of ["30", 0, -1, 2.5, null]) expect(bad(filter("date", { days }))[0]).toContain('"days" must be a whole number, 1 or more');
  });

  it("a choice that isn't offered: in a run it does nothing, or something else", () => {
    for (const [kind, choices] of Object.entries(PARAM_CHOICES)) {
      for (const [param, values] of Object.entries(choices)) {
        const one = (v: string) => wired(kind as NodeKind, { [param]: Array.isArray(NODE_KINDS[kind as NodeKind].defaults()[param]) ? [v] : v });
        expect(bad(one("nope"))[0]).toBe(`n2 (${kind}): "${param}" can be ${values.join(", ")} — not "nope".`);
        for (const v of values) good(one(v));
      }
    }
  });

  it("a time or a pattern that can't be read", () => {
    for (const time of ["9", "25:00", "09:60", "9 am", "noon"]) {
      expect(bad(src([block("n1", "notes", { time })]))[0]).toContain('"time" is HH:MM');
      expect(bad(action("alarm", { time }))[0]).toContain('"time" is HH:MM');
    }
    good(action("alarm", { time: "" }));
    for (const value of ["(", "[a", "a".repeat(201)]) expect(bad(filter("text", { op: "regex", value }))[0]).toContain("isn't a regular expression");
    good(filter("text", { op: "contains", value: "(" }));
    good(filter("text", { op: "regex", value: "^\\d{4}-" }));
  });

  it("a link the canvas couldn't draw, by why", () => {
    const nodes = [block("n1", "saved"), block("n2", "tag", { tag: "a" }), block("n3", "tag", { tag: "b" }), block("n4", "trash"), block("n5", "newNote", { name: "a" })];
    const said = (...links: unknown[]) => bad(src(nodes, links)).join("\n");
    expect(said(link("n1", "out", "n9"))).toBe("The link n1 → n9 can't be made: there is no block n9.");
    expect(said(link("n8", "out", "n9"))).toContain("no block n8 or n9");
    expect(said(link("n2", "out", "n3"))).toContain('n2 (tag) has no output "out", it has: yes, no');
    expect(said(link("n1", "yes", "n3"))).toContain('n1 (saved) has no output "yes", it has: out');
    expect(said(link("n4", "out", "n3"))).toContain("n4 (trash) is an action: nothing goes on from it");
    expect(said(link("n2", "yes", "n1"))).toContain("n1 (saved) is a source: nothing goes into it");
    expect(said(link("n2", "yes", "n2"))).toContain("loop");
    expect(said(link("n2", "yes", "n3"), link("n3", "no", "n2"))).toContain("The link n3 → n2 can't be made: it would close a loop");
    expect(said(link("n2", "yes", "n4"), link("n2", "no", "n4"))).toContain("split nothing");
    expect(said(link("n5", "out", "n4"))).toContain("Not after Create note");
    for (const l of [null, "n1 → n2", { from: "n1" }, { from: 1, to: "n2" }]) expect(said(l)).toContain('A link is { "from": "n1", "port": "out", "to": "n2" }');
  });

  it("nothing notes would come from", () => {
    expect(bad(src([block("n1", "trash")]))[0]).toContain("It has no source — a block notes come from: saved, notes, created, command, checked");
  });

  it("everything wrong at once, but no link of a block that's wrong itself", () => {
    const said = bad(src([block("n1", "onSave"), block("n2", "move", { to: "X", folder: 1 })], [link("n1", "out", "n2")]));
    expect(said).toHaveLength(3);
    expect(said.join("\n")).not.toContain("The link");
  });
});

describe("[crit] a change of an automation that is there", () => {
  const was = (): NodeGraph => ({ ...reviewExample("Review.md", "To review"), enabled: true });

  it("leaves its blocks where the person put them", () => {
    const old = was();
    const moved = { ...old, nodes: old.nodes.map((n, i) => ({ ...n, x: -500 + i * 7, y: i * 900, collapsed: i === 1 ? true as const : undefined })) };
    const next = { nodes: [...moved.nodes.map((n) => ({ id: n.id, kind: n.kind, params: n.params, x: 1, y: 1 })), block("n9", "trash")], links: [...moved.links, link("n2", "no", "n9")] };
    const { graph } = good(JSON.stringify(next), moved);
    for (const n of moved.nodes) expect(graph.nodes.find((m) => m.id === n.id)).toMatchObject({ x: n.x, y: n.y });
  });

  it("never gives a block the number of one that's gone: the journal knows what it did", () => {
    const old = was();
    const short = removeNode(old, "n5");
    const add = (id: string) => JSON.stringify({ ...short, nodes: [...short.nodes, block(id, "trash")], links: short.links });
    // The file has n1 to n4 and remembers that there was an n5.
    expect(bad(add("n5"), short)).toEqual(["n5 was another block: call the new one n6 or higher."]);
    expect(good(add("n6"), short).graph.seq).toBe(6);
    expect(good(add("bin"), short).graph.seq).toBe(5);
    // Taken out and nothing new: its number stays taken.
    expect(good(serializeGraph(short), old).graph.seq).toBe(5);
    expect(good(JSON.stringify({ ...short, seq: 0 }), short).graph.seq).toBe(5);
  });

  it("never lets one once-a-note block go on from what another did", () => {
    const old = good(action("rename")).graph;
    expect(bad(action("appendText", { text: "Hi" }), old)).toEqual(["n2 was another block: call the new one n3 or higher."]);
    good(action("rename", { name: "{{name}} 2" }), old);
    // The journal keeps nothing of these.
    good(action("move", { folder: "X" }), old);
  });

  it("keeps what an old file has and a new one couldn't", () => {
    // A block the palette dropped, a Set field from before "where", a link no longer drawn.
    const text = JSON.stringify({
      nodes: [block("n1", "notes"), block("n2", "stale", { days: 60 }), block("n3", "setField", { field: "a", value: "b" }), block("n4", "newNote", { name: "x" }), block("n5", "move", { folder: "Old" })],
      links: [link("n1", "out", "n2"), link("n2", "yes", "n3"), link("n1", "out", "n4"), link("n4", "out", "n5")],
    });
    const old = parseGraph(text);
    const { graph } = good(text.replace("60", "90"), old);
    expect(graph.links).toEqual(old.links);
    expect(graph.nodes.map((n) => n.params)).toEqual([old.nodes[0].params, { days: 90 }, { field: "a", op: "set", value: "b", where: "yaml" }, old.nodes[3].params, old.nodes[4].params]);
    // In a new one the same setting left out is the block's default.
    expect(good(action("setField", { field: "a" })).graph.nodes[1].params.where).toBe("text");
  });
});

describe("where the blocks are put", () => {
  const overlap = (a: GraphNode, b: GraphNode) =>
    Math.abs(a.x - b.x) < NODE_W && a.y < b.y + estimatedHeight(b.kind) && b.y < a.y + estimatedHeight(a.kind);
  const clashes = (nodes: GraphNode[], among = nodes) => nodes.flatMap((a, i) => among.filter((b, j) => (among === nodes ? j > i : true) && a !== b && overlap(a, b)).map((b) => `${a.id} on ${b.id}`));

  it("no two on one another, each to the right of what feeds it", () => {
    // Graphs of every shape, the same ones each time.
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    for (let round = 0; round < 40; round++) {
      const nodes = Array.from({ length: 3 + rnd(24) }, (_, i) => block(`n${i + 1}`, i === 0 ? "saved" : KIND_ORDER[rnd(KIND_ORDER.length)]));
      let graph = parseGraph(src(nodes));
      for (let i = 0; i < nodes.length * 3; i++) {
        const a = graph.nodes[rnd(nodes.length)], b = graph.nodes[rnd(nodes.length)], outs = NODE_KINDS[a.kind].outputs;
        graph = (outs.length && connect(graph, a.id, outs[rnd(outs.length)], b.id)) || graph;
      }
      const { graph: laid } = good(serializeGraph(graph));
      expect(clashes(laid.nodes)).toEqual([]);
      for (const l of laid.links) {
        const [a, b] = [l.from, l.to].map((id) => laid.nodes.find((n) => n.id === id)!);
        expect(b.x).toBeGreaterThanOrEqual(a.x + NODE_W);
      }
    }
  });

  it("a new one not on those that stay, wherever they are", () => {
    const old = reviewExample("Review.md", "To review");
    const spread = { ...old, nodes: old.nodes.map((n, i) => ({ ...n, x: 40 + (i % 2) * 290, y: Math.floor(i / 2) * 210 })) };
    const extra = ["a", "b", "c", "d"].map((id, i) => block(id, i % 2 ? "tag" : "trash"));
    const { graph } = good(JSON.stringify({ nodes: [...spread.nodes, ...extra], links: [...spread.links, link("n1", "out", "a"), link("n2", "no", "b"), link("b", "yes", "c")] }), spread);
    expect(clashes(graph.nodes.filter((n) => extra.some((e) => e.id === n.id)), graph.nodes)).toEqual([]);
  });
});

describe("what it can still trip over is told", () => {
  const V = "/v";
  const run = (graph: NodeGraph) => planRun(graph, {
    vaultPath: V, contents: new Map([[`${V}/a.md`, "- [x] [[b]]\ntext"], [`${V}/b.md`, "b"]]), now: Date.UTC(2026, 9, 17),
  }, { kind: "manual" });
  const does = (graph: NodeGraph) => { const p = run(graph); return [p.moves, p.renames, p.trash, p.edits, p.lists, p.ai, p.creates].some((l) => l.length > 0); };

  it("a block that needs filling in — and it's those that do nothing", () => {
    expect(does(good(wired("saved")).graph)).toBe(true);
    for (const kind of KIND_ORDER) {
      const { graph, notes } = good(wired(kind));
      const empty = notes.find((n) => n.startsWith(`n2 (${kind}) has an empty`));
      const spec = NODE_KINDS[kind];
      if (!empty) {
        // What it's said nothing of has all it needs, a List's or a Move's folder included.
        expect(Object.entries(spec.defaults()).filter(([key, v]) => v === "" && !["title", "time", "template"].includes(key) && !(key === "folder" && !spec.input))).toEqual([]);
        continue;
      }
      expect(does(graph), kind).toBe(false);
    }
    // In any note, Ticked links needs none named.
    expect(good(src([block("n1", "checked", { anywhere: true }), block("n2", "trash")], [link("n1", "out", "n2")])).notes).toEqual([]);
  });

  it("a block left out of the flow, at either end", () => {
    const { notes } = good(src([block("n1", "saved"), block("n2", "tag", { tag: "a" }), block("n3", "trash")], [link("n1", "out", "n2")]));
    expect(notes).toEqual(["Nothing goes on from n2 (tag).", "Nothing is linked into n3 (trash)."]);
  });

  it("what the block's card would warn of", () => {
    expect(good(src([block("n1", "saved"), block("n2", "date"), block("n3", "trash")], [link("n1", "out", "n2"), link("n2", "yes", "n3")])).notes.join()).toContain("n2: A note just saved was changed today");
    expect(good(filter("tag", { tag: "a" })).notes).toEqual([]);
  });
});

describe("PARAM_CHOICES", () => {
  const c: FieldsContext = {
    name: "Auto", plan: null, fieldStats: new Map(), vaultFields: [], feeding: new Map(), warnings: new Map(), hasSchedule: false,
    tags: [], folders: [], notes: [], templates: [], vaultPath: "/v",
    set: () => {}, onOpenNote: () => {}, focusCanvas: () => {}, redo: () => {}, upgrade: () => {},
  };
  /** The choices among a card's fields: the elements with a setting and its options. */
  function offered(at: ReactNode): [string, string[]][] {
    return Children.toArray(at).flatMap((el) => {
      if (!isValidElement<Record<string, unknown>>(el)) return [];
      const { param, options } = el.props;
      const own: [string, string[]][] = typeof param === "string" && Array.isArray(options) ? [[param, options.map((o: [string, string]) => o[0])]] : [];
      return [...own, ...Object.values(el.props).flatMap((p) => (isValidElement(p) || Array.isArray(p) ? offered(p as ReactNode) : []))];
    });
  }

  it("are what the cards offer: a new choice there has to be added here", () => {
    for (const kind of Object.keys(NODE_KINDS) as NodeKind[]) {
      const made = parseGraph(src([block("n1", kind, NODE_KINDS[kind].defaults())]));
      const found: Record<string, Set<string>> = {};
      // A choice can bring up another one: every value is tried.
      const queue = [made];
      for (let g = queue.shift(); g; g = queue.shift()) {
        const node = g.nodes[0];
        const list = offered(NodeFields({ node, c }));
        // None hides inside a part of the card this doesn't look into.
        const html = renderToStaticMarkup(createElement(() => NodeFields({ node, c }) as never));
        expect(html.split('class="nv-choice"').length - 1).toBe(list.length);
        expect(html.split('class="nv-day"').length - 1).toBe(PARAM_CHOICES[kind]?.days?.length ?? 0);
        for (const [param, values] of list) {
          for (const v of values) {
            if (found[param]?.has(v)) continue;
            (found[param] ??= new Set()).add(v);
            queue.push(setParam(g, node.id, param, v));
          }
        }
      }
      const { days: _days, ...known } = PARAM_CHOICES[kind] ?? {};
      expect({ kind, ...Object.fromEntries(Object.entries(found).map(([k, v]) => [k, [...v].sort()])) })
        .toEqual({ kind, ...Object.fromEntries(Object.entries(known).map(([k, v]) => [k, [...v].sort()])) });
      for (const [param, values] of Object.entries(known)) expect(values).toContain(NODE_KINDS[kind].defaults()[param]);
    }
  });
});
