import { describe, it, expect } from "vitest";
import {
  parseGraph,
  serializeGraph,
  emptyGraph,
  addNode,
  removeNode,
  moveNode,
  setParam,
  connect,
  disconnect,
  topoOrder,
  routingExample,
  reviewExample,
  NODE_KINDS,
  addGraph,
  isConflictCopy,
  copyNodes,
  pasteNodes,
  changedBetween,
  withoutTrash,
  foldNodes,
  upgradeNode,
  upgradeNodes,
  KIND_ORDER,
} from "../../alt-text-editor/src/automation/nodeGraph";

const chain = () => {
  let g = emptyGraph();
  const a = addNode(g, "saved", 0, 0); g = a.graph;
  const b = addNode(g, "field", 200, 0); g = b.graph;
  const c = addNode(g, "move", 400, 0); g = c.graph;
  g = connect(g, a.id, "out", b.id)!;
  g = connect(g, b.id, "yes", c.id)!;
  return { g, a: a.id, b: b.id, c: c.id };
};

describe("parseGraph", () => {
  it("empty text is an empty, disabled graph", () => {
    expect(parseGraph("")).toEqual(emptyGraph());
    expect(parseGraph("  \n")).toEqual(emptyGraph());
  });

  it("throws on broken JSON instead of handing back an empty graph to save over it", () => {
    expect(() => parseGraph("{ nodes: [")).toThrow();
    expect(() => parseGraph("[1, 2]")).toThrow();
  });

  it("round-trips through serializeGraph", () => {
    const { g } = chain();
    expect(parseGraph(serializeGraph(g))).toEqual(g);
  });

  it("drops unknown kinds, duplicate ids and links that lead nowhere", () => {
    const g = parseGraph(JSON.stringify({
      enabled: false,
      nodes: [
        { id: "a", kind: "saved", x: 1, y: 2, params: {} },
        { id: "a", kind: "move", x: 0, y: 0 },
        { id: "z", kind: "explode", x: 0, y: 0 },
        { id: "m", kind: "move", x: 5, y: 5, params: { folder: "Archive" } },
      ],
      links: [
        { from: "a", port: "out", to: "m" },
        { from: "a", port: "out", to: "z" },
        { from: "a", port: "yes", to: "m" },
        { from: "m", port: "out", to: "a" },
        { from: "a", port: "out", to: "m" },
      ],
    }));
    expect(g.enabled).toBe(false);
    expect(g.nodes.map((n) => n.id)).toEqual(["a", "m"]);
    expect(g.links).toEqual([{ from: "a", port: "out", to: "m" }]);
  });

  it("keeps params to their types, fills the missing ones with defaults", () => {
    const g = parseGraph(JSON.stringify({
      nodes: [
        { id: "s", kind: "stale", params: { days: "ten" } },
        { id: "n", kind: "notes", params: { folder: "Projects", except: ["Archive", 3] } },
      ],
    }));
    expect(g.nodes[0].params.days).toBe(30);
    expect(g.nodes[0].x).toBe(0);
    expect(g.nodes[1].params).toEqual({ folder: "Projects", except: ["Archive"], time: "", days: [] });
  });
});

describe("editing", () => {
  it("addNode gives unique ids and the kind's defaults", () => {
    let g = emptyGraph();
    const a = addNode(g, "stale", 10.4, 20.6); g = a.graph;
    const b = addNode(g, "stale", 0, 0); g = b.graph;
    expect(a.id).not.toBe(b.id);
    expect(g.nodes[0]).toMatchObject({ x: 10, y: 21, params: { days: 30 } });
  });

  it("an id freed by a removal isn't reused while a later one is taken", () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    const b = addNode(g, "saved", 0, 0); g = b.graph;
    g = removeNode(g, a.id);
    const c = addNode(g, "saved", 0, 0);
    expect(c.id).not.toBe(b.id);
  });

  it("removeNode takes its links along", () => {
    const { g, b } = chain();
    const next = removeNode(g, b);
    expect(next.nodes).toHaveLength(2);
    expect(next.links).toEqual([]);
  });

  it("moveNode and setParam touch only their node", () => {
    const { g, a, c } = chain();
    const moved = setParam(moveNode(g, a, 50, 60), c, "folder", "Archive");
    expect(moved.nodes.find((n) => n.id === a)).toMatchObject({ x: 50, y: 60 });
    expect(moved.nodes.find((n) => n.id === c)?.params.folder).toBe("Archive");
    expect(g.nodes.find((n) => n.id === c)?.params.folder).toBe("");
  });
});

describe("connect", () => {
  it("refuses ports a node doesn't have and nodes without an input", () => {
    const { g, a, b, c } = chain();
    expect(connect(g, a, "yes", c)).toBeNull();
    expect(connect(g, c, "out", b)).toBeNull();
    expect(connect(g, b, "no", a)).toBeNull();
  });

  it("refuses a link onto itself, a duplicate and a loop", () => {
    let g = emptyGraph();
    const f1 = addNode(g, "field", 0, 0); g = f1.graph;
    const f2 = addNode(g, "stale", 0, 0); g = f2.graph;
    expect(connect(g, f1.id, "yes", f1.id)).toBeNull();
    g = connect(g, f1.id, "yes", f2.id)!;
    expect(connect(g, f1.id, "yes", f2.id)).toBeNull();
    expect(connect(g, f2.id, "no", f1.id)).toBeNull();
    // "no" into the block "yes" already leads to: the filter would change nothing (MI-6).
    expect(connect(g, f1.id, "no", f2.id)).toBeNull();
  });

  it("Create note doesn't link into Move, Rename or the Trash — a file that has one keeps it (F2, F5)", () => {
    let g = emptyGraph();
    const mk = addNode(g, "newNote", 0, 0); g = mk.graph;
    const ids = Object.fromEntries((["move", "rename", "trash", "appendText"] as const).map((k) => { const n = addNode(g, k, 0, 0); g = n.graph; return [k, n.id]; }));
    for (const k of ["move", "rename", "trash"]) expect(connect(g, mk.id, "out", ids[k])).toBeNull();
    expect(connect(g, mk.id, "out", ids.appendText)).not.toBeNull();
    // Read from a file, the link is there as it was (its approval with it).
    const file = { ...g, links: [{ from: mk.id, port: "out", to: ids.move }] };
    expect(parseGraph(serializeGraph(file)).links).toEqual(file.links);
  });

  it("a filter's “yes” and “no” don't both go into one block (MI-6)", () => {
    let g = emptyGraph();
    const f = addNode(g, "tag", 0, 0); g = f.graph;
    const t = addNode(g, "trash", 0, 0); g = t.graph;
    const m = addNode(g, "move", 0, 0); g = m.graph;
    g = connect(g, f.id, "yes", t.id)!;
    expect(connect(g, f.id, "no", t.id)).toBeNull();
    expect(connect(g, f.id, "no", m.id)).not.toBeNull();
  });

  it("a Set field linked after Create note sets “if empty”; one set otherwise keeps its own (F1)", () => {
    let g = emptyGraph();
    const mk = addNode(g, "newNote", 0, 0); g = mk.graph;
    const set = addNode(g, "setField", 0, 0); g = set.graph;
    const clear = addNode(g, "setField", 0, 0); g = setParam(clear.graph, clear.id, "op", "clear");
    const linked = connect(connect(g, mk.id, "out", set.id)!, mk.id, "out", clear.id)!;
    expect(linked.nodes.find((n) => n.id === set.id)!.params.op).toBe("ifEmpty");
    expect(linked.nodes.find((n) => n.id === clear.id)!.params.op).toBe("clear");
    // After another block it's "set", as ever; pasted cards keep what they were copied with.
    const src = addNode(g, "saved", 0, 0);
    expect(connect(src.graph, src.id, "out", set.id)!.nodes.find((n) => n.id === set.id)!.params.op).toBe("set");
    const was = { ...g, links: [{ from: mk.id, port: "out" as const, to: set.id }] };
    const pasted = pasteNodes(emptyGraph(), copyNodes(was, [mk.id, set.id])!, 0, 0).graph;
    expect(pasted.links).toHaveLength(1);
    expect(pasted.nodes.find((n) => n.kind === "setField")!.params.op).toBe("set");
  });

  it("a Set field already set up keeps “set to” when Create note is linked into it too (engine-5)", () => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const set = addNode(g, "setField", 0, 0); g = setParam(setParam(set.graph, set.id, "field", "status"), set.id, "value", "done");
    g = connect(g, src.id, "out", set.id)!;
    const mk = addNode(g, "newNote", 0, 0); g = mk.graph;
    expect(connect(g, mk.id, "out", set.id)!.nodes.find((n) => n.id === set.id)!.params.op).toBe("set");
    // Named, though nothing links in yet: kept too.
    const named = addNode(g, "setField", 0, 0);
    const g2 = setParam(named.graph, named.id, "field", "mood");
    expect(connect(g2, mk.id, "out", named.id)!.nodes.find((n) => n.id === named.id)!.params.op).toBe("set");
  });

  it("withoutTrash: the To Trash blocks and their links go, the rest stays", () => {
    let g = emptyGraph();
    const s = addNode(g, "saved", 0, 0); g = s.graph;
    const t = addNode(g, "trash", 0, 0); g = t.graph;
    const m = addNode(g, "move", 0, 0); g = m.graph;
    g = connect(connect(g, s.id, "out", t.id)!, s.id, "out", m.id)!;
    const left = withoutTrash(g);
    expect(left.nodes.map((n) => n.id)).toEqual([s.id, m.id]);
    expect(left.links).toEqual([{ from: s.id, port: "out", to: m.id }]);
  });

  it("disconnect removes just that link", () => {
    const { g, a, b } = chain();
    const next = disconnect(g, { from: a, port: "out", to: b });
    expect(next.links).toHaveLength(1);
  });
});

describe("topoOrder", () => {
  it("puts every node after what feeds it", () => {
    const { g, a, b, c } = chain();
    const shuffled = { ...g, nodes: [...g.nodes].reverse() };
    expect(topoOrder(shuffled).map((n) => n.id)).toEqual([a, b, c]);
  });
});

describe("examples", () => {
  it("routing: saved note → status is done → move, folder left blank", () => {
    const g = routingExample();
    expect(g.nodes.map((n) => n.kind)).toEqual(["saved", "field", "move"]);
    expect(g.links).toHaveLength(2);
    expect(g.nodes[2].params.folder).toBe("");
  });

  it("review: two chains sharing the list note", () => {
    const g = reviewExample("Review.md", "Review");
    expect(g.links).toHaveLength(3);
    const list = g.nodes.find((n) => n.kind === "list")!;
    const ticked = g.nodes.find((n) => n.kind === "checked")!;
    expect(list.params).toEqual({ file: "Review.md", title: "Review", format: "checklist", columns: [] });
    expect(ticked.params.file).toBe("Review.md");
  });

  it("every kind has its outputs and an input unless it's a source", () => {
    for (const spec of Object.values(NODE_KINDS)) {
      expect(spec.input).toBe(spec.category !== "source");
      // Actions end a chain — but "Create note", which hands on the note it made.
      expect(spec.outputs.length > 0).toBe(spec.category !== "action" || spec === NODE_KINDS.newNote);
    }
  });
});

describe("node ids", () => {
  it("never hand out an id again — the journal keeps what a node did under it", () => {
    let g = emptyGraph();
    g = addNode(g, "saved", 0, 0).graph;
    const b = addNode(g, "append", 0, 0); g = b.graph;
    g = removeNode(g, b.id);
    expect(addNode(g, "alarm", 0, 0).id).toBe("n3");
    // An emptied canvas too, and an example dropped on it.
    g = removeNode(g, "n1");
    expect(addGraph(g, routingExample()).nodes.map((n) => n.id)).toEqual(["n3", "n4", "n5"]);
  });

  it("the counter survives the file, and an old file counts from its highest id", () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    g = removeNode(g, a.id);
    expect(addNode(parseGraph(serializeGraph(g)), "saved", 0, 0).id).toBe("n2");
    const old = parseGraph(JSON.stringify({ nodes: [{ id: "n4", kind: "saved" }], links: [] }));
    expect(addNode(old, "move", 0, 0).id).toBe("n5");
  });
});

describe("Set field: where it writes", () => {
  it("a new block writes a line in the text; one from a file without `where` keeps to YAML", () => {
    expect(NODE_KINDS.setField.defaults().where).toBe("text");
    const old = parseGraph(JSON.stringify({ nodes: [{ id: "n1", kind: "setField", params: { field: "status", value: "done" } }], links: [] }));
    expect(old.nodes[0].params.where).toBe("yaml");
    const now = parseGraph(JSON.stringify({ nodes: [{ id: "n1", kind: "setField", params: { field: "x", where: "text" } }], links: [] }));
    expect(now.nodes[0].params.where).toBe("text");
  });
});

describe("isConflictCopy", () => {
  it("is a sync conflict copy of a graph", () => {
    expect(isConflictCopy("/v/Auto.conflict.node")).toBe(true);
    expect(isConflictCopy("/v/Auto.conflict 2.node")).toBe(true);
    expect(isConflictCopy("/v/Auto.node")).toBe(false);
    expect(isConflictCopy("/v/Conflict.node")).toBe(false);
    expect(isConflictCopy("/v/a.conflict.md")).toBe(false);
  });

  it("is a conflict copy the user's own cloud left (Dropbox, Syncthing)", () => {
    expect(isConflictCopy("/v/Auto (Jane's conflicted copy 2024-01-15).node")).toBe(true);
    expect(isConflictCopy("/v/Auto.sync-conflict-20241015-123456-ABCDEFG.node")).toBe(true);
    expect(isConflictCopy("/v/Notes.sync-conflict-20241015-123456-ABCDEFG.md")).toBe(false);
    // A folder named like a copy doesn't make the graphs inside it copies.
    expect(isConflictCopy("/v/Old.conflict.d/Auto.node")).toBe(false);
  });
});

describe("copy and paste cards", () => {
  const three = () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    const b = addNode(g, "field", 300, 0); g = setParam(b.graph, b.id, "field", "status");
    const c = addNode(g, "move", 600, 0); g = c.graph;
    g = connect(g, a.id, "out", b.id)!;
    g = connect(g, b.id, "yes", c.id)!;
    return { g, a: a.id, b: b.id, c: c.id };
  };

  it("takes the cards and only the links between them", () => {
    const { g, b, c } = three();
    const clip = copyNodes(g, [b, c])!;
    expect(clip.nodes.map((n) => n.id)).toEqual([b, c]);
    expect(clip.links).toEqual([{ from: b, port: "yes", to: c }]);
    expect(copyNodes(g, [])).toBeNull();
  });

  it("pastes under new ids, moved, linked among themselves, fields kept", () => {
    const { g, b, c } = three();
    const made = pasteNodes(g, copyNodes(g, [b, c])!, 30, 30);
    expect(made.ids).toHaveLength(2);
    expect(made.ids.some((id) => g.nodes.some((n) => n.id === id))).toBe(false);
    const [nb, nc] = made.ids.map((id) => made.graph.nodes.find((n) => n.id === id)!);
    expect([nb.x, nb.y, nc.x]).toEqual([330, 30, 630]);
    expect(nb.params.field).toBe("status");
    expect(made.graph.links).toContainEqual({ from: nb.id, port: "yes", to: nc.id });
    expect(made.graph.links).toHaveLength(g.links.length + 1);
  });

  it("a copy's fields are its own: editing one leaves the other", () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = setParam(a.graph, a.id, "except", ["X"]);
    const clip = copyNodes(g, [a.id])!;
    (clip.nodes[0].params.except as string[]).push("Y");
    expect(g.nodes[0].params.except).toEqual(["X"]);
  });

  it("never hands out an id a deleted card had", () => {
    const { g, c } = three();
    const clip = copyNodes(g, [c])!;
    const emptied = removeNode(g, c);
    const made = pasteNodes(emptied, clip, 0, 0);
    expect(made.ids[0]).not.toBe(c);
  });

  it("cut and put back into their graph, cards keep their ids (and what they did); a copy beside them doesn't", () => {
    const { g, b, c } = three();
    const clip = copyNodes(g, [b, c])!;
    const cut = removeNode(removeNode(g, b), c);
    const back = pasteNodes(cut, clip, 0, 0, true);
    expect(back.ids).toEqual([b, c]);
    expect(back.graph.links).toContainEqual({ from: b, port: "yes", to: c });
    // The originals still there (⌘X, ⌘Z, ⌘V): new ids.
    const twin = pasteNodes(g, clip, 30, 30, true);
    expect(twin.ids.some((id) => id === b || id === c)).toBe(false);
    // The next card added still gets a fresh id.
    expect([b, c]).not.toContain(addNode(back.graph, "move", 0, 0).id);
  });
});

describe("changedBetween — what an undo shows", () => {
  it("cards added or changed", () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    const b = addNode(g, "move", 300, 0);
    expect(changedBetween(g, b.graph)).toEqual({ nodes: [b.id], links: [] });
    expect(changedBetween(b.graph, moveNode(b.graph, a.id, 50, 0)).nodes).toEqual([a.id]);
  });

  it("a link that came back, else the cards a removed link joined", () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    const b = addNode(g, "move", 300, 0); g = b.graph;
    const linked = connect(g, a.id, "out", b.id)!;
    expect(changedBetween(g, linked)).toEqual({ nodes: [], links: [{ from: a.id, port: "out", to: b.id }] });
    expect(changedBetween(linked, g)).toEqual({ nodes: [a.id, b.id], links: [] });
  });

  it("a card that went: nothing to show", () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    expect(changedBetween(g, removeNode(g, a.id))).toEqual({ nodes: [], links: [] });
  });
});

describe("folding blocks into bars", () => {
  const graph = () => {
    let g = emptyGraph();
    const a = addNode(g, "saved", 0, 0); g = a.graph;
    const b = addNode(g, "field", 300, 0); g = b.graph;
    return { g, a: a.id, b: b.id };
  };
  it("foldNodes folds and unfolds, the same graph when nothing changes", () => {
    const { g, a, b } = graph();
    const folded = foldNodes(g, [a], true);
    expect(folded.nodes.find((n) => n.id === a)?.collapsed).toBe(true);
    expect(folded.nodes.find((n) => n.id === b)?.collapsed).toBeUndefined();
    expect(foldNodes(folded, [a], true)).toBe(folded);
    const open = foldNodes(folded, [a, b], false);
    expect(open.nodes.every((n) => !("collapsed" in n))).toBe(true);
    expect(foldNodes(g, ["n99"], true)).toBe(g);
  });
  it("the file keeps a fold, and nothing for an open block", () => {
    const { g, a } = graph();
    const text = serializeGraph(foldNodes(g, [a], true));
    expect(text).toContain('"collapsed": true');
    expect(parseGraph(text).nodes.find((n) => n.id === a)?.collapsed).toBe(true);
    expect(serializeGraph(g)).not.toContain("collapsed");
  });
  it("only true is a fold in a file: anything else is an open block", () => {
    const text = JSON.stringify({ version: 1, enabled: true, nodes: [
      { id: "n1", kind: "saved", x: 0, y: 0, params: {}, collapsed: "yes" },
      { id: "n2", kind: "saved", x: 0, y: 0, params: {}, collapsed: 1 },
      { id: "n3", kind: "saved", x: 0, y: 0, params: {}, collapsed: true },
    ], links: [] });
    expect(parseGraph(text).nodes.map((n) => n.collapsed ?? null)).toEqual([null, null, true]);
  });
});

describe("an old block becomes the one that does it now", () => {
  // Schedule → Untouched 60 → Move, as a file from before Date had it (folded, too).
  const old = () => parseGraph(JSON.stringify({
    version: 1, enabled: true, seq: 6,
    nodes: [
      { id: "n1", kind: "notes", x: 0, y: 0, params: { folder: "Archive" } },
      { id: "n4", kind: "stale", x: 300, y: 10, params: { days: 60 }, collapsed: true },
      { id: "n2", kind: "move", x: 600, y: 0, params: { folder: "_trash" } },
    ],
    links: [{ from: "n1", port: "out", to: "n4" }, { from: "n4", port: "yes", to: "n2" }],
  }));

  it("Untouched isn't on the palette; Date is", () => {
    expect(KIND_ORDER).not.toContain("stale");
    expect(KIND_ORDER).toContain("date");
  });

  it("Untouched N days → Date: changed, more than N days ago — the same id, place, fold and links", () => {
    const g = old();
    const up = upgradeNodes(g, ["n4"]);
    const n = up.nodes.find((x) => x.id === "n4")!;
    expect(n).toEqual({ id: "n4", kind: "date", x: 300, y: 10, params: { which: "changed", op: "older", days: 60 }, collapsed: true });
    expect(up.links).toEqual(g.links);
    // Written and read back, it's what the canvas shows.
    expect(parseGraph(serializeGraph(up))).toEqual(up);
  });

  it("any other block as it is; nothing old — the same graph", () => {
    const g = old();
    const date = { ...g.nodes[0], kind: "date" as const, params: { which: "created", op: "newer", days: 5 } };
    expect(upgradeNode(date)).toBe(date);
    const once = upgradeNodes(g, ["n4"]);
    expect(upgradeNodes(once, ["n4"])).toBe(once);
    expect(upgradeNodes(g, ["n1", "n2"])).toBe(g);
  });

  it("pasted, an Untouched comes in as Date — linked as it was", () => {
    const g = old();
    const made = pasteNodes(emptyGraph(), copyNodes(g, ["n1", "n4"])!, 0, 0);
    const kinds = made.graph.nodes.map((n) => n.kind);
    expect(kinds).toEqual(["notes", "date"]);
    expect(made.graph.nodes[1].params).toEqual({ which: "changed", op: "older", days: 60 });
    expect(made.graph.links).toEqual([{ from: made.ids[0], port: "out", to: made.ids[1] }]);
  });

  it("a folded bar pasted (⌘D, ⌘C ⌘V) stays folded; an open card stays open", () => {
    const g = old();
    const made = pasteNodes(g, copyNodes(g, ["n4", "n2"])!, 30, 30);
    const [bar, card] = made.ids.map((id) => made.graph.nodes.find((n) => n.id === id)!);
    expect(bar.collapsed).toBe(true);
    expect(card.collapsed).toBeUndefined();
  });
});
