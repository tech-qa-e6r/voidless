import { describe, it, expect, vi, beforeEach } from "vitest";

// The approvals live in the app's settings, read with settings_get and changed only by
// the backend's trust commands (trust.rs — its own tests hold the list's rules; this
// stand-in keeps them). `answer` is the click in node_trust_approve's native dialog;
// `files` is what each .node file on disk holds now (its graph's fingerprint), which
// node_trust_edited reads.
const backend = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  files: new Map<string, string>(),
  calls: [] as { cmd: string; args?: Record<string, unknown> }[],
  answer: true,
}));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    backend.calls.push({ cmd, args });
    const list = (backend.store.get("approvedNodeGraphs") as string[] | undefined) ?? [];
    const keep = (next: string[]) => { backend.store.set("approvedNodeGraphs", next); return next; };
    const approveIn = (l: string[], fp: string) => [...l.filter((f) => f !== fp), fp].slice(-500);
    switch (cmd) {
      case "settings_get": return [backend.store.get(args.key as string) ?? null, backend.store.has(args.key as string)];
      case "node_trust_approve": return backend.answer ? keep(approveIn(list, args.fingerprint as string)) : null;
      case "node_trust_edited": {
        // trust.rs after_edit: carried only when the file holds the new graph now (the
        // write landed); the old one stays only while a copy on disk has it.
        const { path, from, to, copy } = args as { path: string; from: string; to: string; copy: string | null };
        if (from === to || !list.includes(from) || backend.files.get(path) !== to) return list;
        const copyHasFrom = !!copy && copy !== path && backend.files.get(copy) === from;
        return keep(approveIn(copyHasFrom ? list : list.filter((f) => f !== from), to));
      }
      default: throw new Error(`not a command here: ${cmd}`);
    }
  },
}));

import {
  CONFIRM_CHANGES_OVER, approveText, approvedOnly, checkApproval, graphBehaviour, graphEditedHere,
  graphFingerprint, isTextApproved, mustAsk, notApprovedHere, startsOnItsOwn, textFingerprint,
} from "../../alt-text-editor/src/automation/nodeTrust";
import { addNode, connect, emptyGraph, foldNodes, moveNode, parseGraph, serializeGraph, setParam, type NodeGraph } from "../../alt-text-editor/src/automation/nodeGraph";
import { dueScheduleNodes } from "../../alt-text-editor/src/automation/nodeRun";
import { vaultFileContents } from "../../alt-text-editor/src/vaultFiles";

/** Schedule → first N → move to `folder` — the audit's graph, as a stranger's vault has it. */
const sweep = (folder: string): NodeGraph => {
  let g = emptyGraph();
  const a = addNode(g, "notes", 0, 0); g = a.graph;
  const b = addNode(g, "limit", 200, 0); g = b.graph;
  const c = addNode(g, "move", 400, 0); g = c.graph;
  g = setParam(g, c.id, "folder", folder);
  g = connect(g, a.id, "out", b.id)!;
  g = connect(g, b.id, "yes", c.id) ?? connect(g, b.id, "out", c.id)!;
  return { ...g, enabled: true };
};

/** A .node file someone else wrote: no "enabled" at all — parseGraph takes that as on. */
const foreignText = (folder: string) => {
  const { enabled: _on, ...rest } = sweep(folder);
  return JSON.stringify(rest);
};

// The approvals stay from test to test (nodeTrust keeps them cached): each test uses
// its own graphs.
beforeEach(() => {
  vaultFileContents.clear();
  backend.files.clear();
  backend.calls.length = 0;
  backend.answer = true;
});

/** A .node file as it sits on disk now: in the vault map (the copies nodeTrust looks at)
 *  and in what the backend reads. */
async function onDisk(path: string, text: string): Promise<void> {
  vaultFileContents.set(path, text);
  backend.files.set(path, (await textFingerprint(text))!);
}

/** The canvas's write of `text` to `path`, landing. */
const landOn = (path: string, text: string): Promise<boolean> => textFingerprint(text).then((fp) => { backend.files.set(path, fp!); return true; });

describe("fingerprint — what a graph does, not where its cards sit", () => {
  it("cards moved, On/Off, the id counter: the same graph", async () => {
    const g = sweep("Archive");
    const moved = moveNode({ ...g, enabled: false, seq: 99 }, g.nodes[0].id, 900, 900);
    expect(await graphFingerprint(moved)).toBe(await graphFingerprint(g));
  });
  it("blocks folded into bars: the same graph (approval stays)", async () => {
    const g = sweep("Archive");
    const folded = foldNodes(g, g.nodes.map((n) => n.id), true);
    expect(folded.nodes.every((n) => n.collapsed)).toBe(true);
    expect(await graphFingerprint(folded)).toBe(await graphFingerprint(g));
    // …and as the file the canvas writes, read back.
    expect(await graphFingerprint(parseGraph(serializeGraph(folded)))).toBe(await graphFingerprint(g));
  });
  it("another folder, another block, another link: another graph", async () => {
    const g = sweep("Archive");
    const fp = await graphFingerprint(g);
    expect(await graphFingerprint(sweep("Dump"))).not.toBe(fp);
    expect(await graphFingerprint(addNode(g, "trash", 0, 0).graph)).not.toBe(fp);
    expect(await graphFingerprint({ ...g, links: g.links.slice(1) })).not.toBe(fp);
  });
  it("settings written in another order are the same settings", () => {
    const g = sweep("Archive");
    const n = g.nodes[2];
    const reversed = { ...g, nodes: [...g.nodes.slice(0, 2), { ...n, params: Object.fromEntries(Object.entries(n.params).reverse()) }] };
    expect(graphBehaviour(reversed)).toBe(graphBehaviour(g));
  });
  it("the runner's text and the canvas's rewrite of it agree (serialize ∘ parse keeps it)", async () => {
    const text = foreignText("Dump");
    expect(await textFingerprint(serializeGraph(parseGraph(text)))).toBe(await textFingerprint(text));
  });
  it("not a graph: no fingerprint, never approved", async () => {
    expect(await textFingerprint("{ nodes: [")).toBeNull();
    expect(await isTextApproved("{ nodes: [")).toBe(false);
  });
});

describe("the backend reads a .node file's fingerprint the same way (trust.rs graph_fingerprint)", () => {
  // The same pair is in trust.rs's tests (CANVAS_GRAPH): change one, change both.
  const CANVAS_GRAPH = String.raw`{"version":1,"enabled":true,"nodes":[{"id":"n1","kind":"notes","x":10,"y":20,"params":{"folder":"","except":["Archive","Ünïcode/日本"],"time":"09:30","days":["mo","we"]}},{"id":"n2","kind":"date","x":200,"y":0,"params":{"which":"changed","op":"older","days":7.5}},{"id":"n3","kind":"move","x":400,"y":0,"params":{"folder":"Archive \"2026\" — \\done\ttab"}},{"id":"n4","kind":"setField","x":400,"y":200,"params":{"field":"","op":"set","value":"","where":"text"}}],"links":[{"from":"n1","port":"out","to":"n2"},{"from":"n2","port":"yes","to":"n3"},{"from":"n2","port":"no","to":"n4"}],"seq":4}`;
  const CANVAS_GRAPH_FP = "a5bbc7e9b154f56bbb95ffbf08ad89525048beea9be32a93cca4d74240c75071";
  it("a graph as the canvas writes it", async () => {
    expect(await textFingerprint(CANVAS_GRAPH)).toBe(CANVAS_GRAPH_FP);
    expect(await textFingerprint(serializeGraph(parseGraph(CANVAS_GRAPH)))).toBe(CANVAS_GRAPH_FP);
  });
});

describe("approved only by the backend, after its own dialog (audit #36)", () => {
  it("On asks node_trust_approve by the file's path; nothing goes through settings_set", async () => {
    const text = serializeGraph(sweep("Asked"));
    expect(await approveText(text, "/v/asked.node")).toBe(true);
    const ask = backend.calls.find((c) => c.cmd === "node_trust_approve");
    expect(ask?.args).toEqual({ path: "/v/asked.node", fingerprint: await textFingerprint(text), lang: "en" });
    expect(backend.calls.some((c) => c.cmd === "settings_set" || c.cmd === "settings_delete")).toBe(false);
    expect(await isTextApproved(text)).toBe(true);
  });

  it("Cancel in that dialog: not approved, so it doesn't run on its own", async () => {
    backend.answer = false;
    const text = serializeGraph(sweep("Declined"));
    expect(await approveText(text, "/v/declined.node")).toBe(false);
    expect(await isTextApproved(text)).toBe(false);
    expect(await approvedOnly([{ path: "/v/declined.node", graph: parseGraph(text) }])).toEqual([]);
  });

  it("approved already (turned off and on again): not asked again", async () => {
    const text = serializeGraph(sweep("Again"));
    await approveText(text, "/v/again.node");
    backend.calls.length = 0;
    backend.answer = false;
    expect(await approveText(serializeGraph({ ...parseGraph(text), enabled: false }), "/v/again.node")).toBe(true);
    expect(backend.calls.some((c) => c.cmd === "node_trust_approve")).toBe(false);
  });

  it("an edit of a graph that isn't approved doesn't even ask the backend", async () => {
    const theirs = serializeGraph(sweep("Unasked"));
    const g = sweep("Unasked");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Elsewhere"));
    await graphEditedHere("/v/unasked.node", theirs, after, landOn("/v/unasked.node", after));
    expect(backend.calls.some((c) => c.cmd === "node_trust_edited")).toBe(false);
  });
});

describe("a stranger's .node doesn't run on its own (audit #5)", () => {
  it("parsed as on and due on the schedule — but not approved, so the runner leaves it", async () => {
    const graph = parseGraph(foreignText("Dump"));
    expect(graph.enabled).toBe(true);
    expect(dueScheduleNodes(graph, undefined, new Date())).toEqual([graph.nodes[0].id]);
    expect(await approvedOnly([{ path: "/v/evil.node", graph }])).toEqual([]);
    const [checked] = await checkApproval([{ path: "/v/evil.node", graph }]);
    expect(checked.approved).toBe(false);
    expect(checked.fingerprint).toBe(await graphFingerprint(graph));
  });

  it("turned on in its canvas: it runs from then on", async () => {
    const text = foreignText("Inbox");
    expect(await isTextApproved(text)).toBe(false);
    await approveText(serializeGraph(parseGraph(text)), "/v/a.node");
    expect(await isTextApproved(text)).toBe(true);
    const graph = parseGraph(text);
    expect(await approvedOnly([{ path: "/v/a.node", graph }])).toHaveLength(1);
  });

  it("edited here: stays approved, the old version no longer is", async () => {
    const before = serializeGraph(sweep("Projects"));
    await approveText(before, "/v/p.node");
    const g = sweep("Projects");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Projects/Done"));
    vaultFileContents.set("/v/p.node", before);
    const wrote = landOn("/v/p.node", after);
    await graphEditedHere("/v/p.node", before, after, wrote);
    expect(backend.calls.find((c) => c.cmd === "node_trust_edited")?.args)
      .toEqual({ path: "/v/p.node", from: await textFingerprint(before), to: await textFingerprint(after), copy: null });
    expect(await isTextApproved(after)).toBe(true);
    expect(await isTextApproved(before)).toBe(false);
  });

  it("…unless a copy elsewhere in the vault still has the old version", async () => {
    const before = serializeGraph(sweep("Copies"));
    await approveText(before, "/v/orig.node");
    const g = sweep("Copies");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Copies/2"));
    await onDisk("/v/copy.node", before);
    await graphEditedHere("/v/orig.node", before, after, landOn("/v/orig.node", after));
    expect(backend.calls.find((c) => c.cmd === "node_trust_edited")?.args?.copy).toBe("/v/copy.node");
    expect(await isTextApproved(before)).toBe(true);
    expect(await isTextApproved(after)).toBe(true);
  });

  it("the write failed: the file keeps the old graph and it still runs; the canvas's next edit carries it on", async () => {
    const before = serializeGraph(sweep("Unwritten"));
    await approveText(before, "/v/u.node");
    await onDisk("/v/u.node", before);
    const g = sweep("Unwritten");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Unwritten/2"));
    await graphEditedHere("/v/u.node", before, after, Promise.resolve(false));
    expect(await isTextApproved(before)).toBe(true);
    // Not in the file, so not approved (the backend approves only what a file holds)…
    expect(await isTextApproved(after)).toBe(false);
    // …but the next write stands on it (useGraphHistory's base) and carries the approval on.
    const again = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Unwritten/3"));
    await graphEditedHere("/v/u.node", after, again, landOn("/v/u.node", again));
    expect(await isTextApproved(again)).toBe(true);
    expect(await isTextApproved(before)).toBe(false);
  });

  it("…a write that threw, the same", async () => {
    const before = serializeGraph(sweep("Thrown"));
    await approveText(before, "/v/t.node");
    await onDisk("/v/t.node", before);
    const g = sweep("Thrown");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Thrown/2"));
    await graphEditedHere("/v/t.node", before, after, Promise.reject(new Error("disk full")));
    expect(await isTextApproved(before)).toBe(true);
    expect(await isTextApproved(after)).toBe(false);
  });

  it("the canvas's next write landed before the backend read the file: that next edit carries the approval", async () => {
    const before = serializeGraph(sweep("Raced"));
    await approveText(before, "/v/r.node");
    await onDisk("/v/r.node", before);
    const g = sweep("Raced");
    const first = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Raced/1"));
    const second = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Raced/2"));
    // Both writes land before the first edit's turn: the file holds the second graph.
    await landOn("/v/r.node", second);
    const one = graphEditedHere("/v/r.node", before, first, Promise.resolve(true));
    const two = graphEditedHere("/v/r.node", first, second, Promise.resolve(true));
    await Promise.all([one, two]);
    expect(await isTextApproved(second)).toBe(true);
    expect(await isTextApproved(first)).toBe(false);
    expect(await isTextApproved(before)).toBe(false);
  });

  it("…but a graph synced in on top of that isn't carried by it", async () => {
    const before = serializeGraph(sweep("Fallback"));
    await approveText(before, "/v/f.node");
    await onDisk("/v/f.node", before);
    const g = sweep("Fallback");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Fallback/1"));
    await graphEditedHere("/v/f.node", before, after, Promise.resolve(false));
    // The other computer's graph comes in; the canvas stands on it and is edited here.
    const theirs = serializeGraph(addNode(g, "trash", 600, 0).graph);
    const edited = serializeGraph(setParam(parseGraph(theirs), g.nodes[2].id, "folder", "Fallback/2"));
    await graphEditedHere("/v/f.node", theirs, edited, landOn("/v/f.node", edited));
    expect(await isTextApproved(edited)).toBe(false);
    expect(await isTextApproved(before)).toBe(true);
  });

  it("a look at the approvals while the write is on its way waits for it", async () => {
    const before = serializeGraph(sweep("Waiting"));
    await approveText(before, "/v/w.node");
    const g = sweep("Waiting");
    const after = serializeGraph(setParam(g, g.nodes[2].id, "folder", "Waiting/2"));
    let land!: (ok: boolean) => void;
    const edited = graphEditedHere("/v/w.node", before, after, new Promise<boolean>((r) => { land = r; }));
    const newOne = isTextApproved(after);
    const oldOne = isTextApproved(before);
    await landOn("/v/w.node", after).then(land);
    await edited;
    expect(await newOne).toBe(true);
    expect(await oldOne).toBe(false);
  });

  it("changed elsewhere (sync, a shared folder): off until turned on again", async () => {
    const mine = serializeGraph(sweep("Mine"));
    await approveText(mine, "/v/m.node");
    const g = sweep("Mine");
    const theirs = serializeGraph(addNode(g, "trash", 600, 0).graph);
    expect(await isTextApproved(theirs)).toBe(false);
    // The canvas writing on top of a graph that isn't approved doesn't approve it.
    const edited = serializeGraph(moveNode(parseGraph(theirs), "n1", 5, 5));
    await graphEditedHere("/v/m.node", theirs, edited, landOn("/v/m.node", edited));
    expect(await isTextApproved(theirs)).toBe(false);
  });

  it("cards moved on the other computer: still approved here", async () => {
    const mine = serializeGraph(sweep("Moved"));
    await approveText(mine, "/v/moved.node");
    const moved = serializeGraph(moveNode(parseGraph(mine), "n2", 777, 333));
    expect(moved).not.toBe(mine);
    expect(await isTextApproved(moved)).toBe(true);
  });

  it("kept in the settings, under its own key", () => {
    expect(Array.isArray(backend.store.get("approvedNodeGraphs"))).toBe(true);
  });
});

describe("only a graph that starts on its own waits for this computer", () => {
  /** `sources` → move to Archive, on, as a stranger's vault has it. */
  const withSources = (...kinds: ("saved" | "notes" | "created" | "checked" | "command")[]): NodeGraph => {
    let g = emptyGraph();
    const move = addNode(g, "move", 400, 0); g = setParam(move.graph, move.id, "folder", "Archive");
    for (const kind of kinds) {
      const s = addNode(g, kind, 0, 0);
      g = connect(s.graph, s.id, "out", move.id)!;
    }
    return { ...g, enabled: true };
  };

  it("a save, the schedule, a note made today, ticked links: it starts on its own", () => {
    for (const kind of ["saved", "notes", "created", "checked"] as const) expect(startsOnItsOwn(withSources(kind))).toBe(true);
    expect(startsOnItsOwn(withSources("command", "saved"))).toBe(true);
  });

  it("“From ⌘P” only, or no source at all: it never does", () => {
    expect(startsOnItsOwn(withSources("command"))).toBe(false);
    expect(startsOnItsOwn(withSources("command", "command"))).toBe(false);
    expect(startsOnItsOwn(withSources())).toBe(false);
  });

  it("not approved here: only those that would start on their own are said to be off (⌘P runs the rest by hand anyway)", async () => {
    const graphs = [
      { path: "/v/cmd.node", graph: withSources("command") },
      { path: "/v/save.node", graph: withSources("saved") },
      { path: "/v/both.node", graph: withSources("command", "notes") },
      { path: "/v/empty.node", graph: withSources() },
    ];
    expect(notApprovedHere(await checkApproval(graphs)).map((g) => g.path)).toEqual(["/v/save.node", "/v/both.node"]);
    await approveText(serializeGraph(graphs[1].graph), "/v/save.node");
    expect(notApprovedHere(await checkApproval(graphs)).map((g) => g.path)).toEqual(["/v/both.node"]);
  });
});

describe("“more than 20 changes asks first” — counted per event, over all its graphs", () => {
  it("one graph: 20 go, 21 ask; nothing to do never asks", () => {
    expect(CONFIRM_CHANGES_OVER).toBe(20);
    expect(mustAsk(0, 20)).toBe(false);
    expect(mustAsk(0, 21)).toBe(true);
    expect(mustAsk(25, 0)).toBe(false);
  });
  it("three graphs of 10 on one save: the third asks (it used to be 20 per graph, unasked)", () => {
    let unasked = 0;
    const asked: number[] = [];
    for (const [i, changes] of [10, 10, 10].entries()) {
      if (mustAsk(unasked, changes)) { asked.push(i); unasked = 0; } else unasked += changes;
    }
    expect(asked).toEqual([2]);
  });
});
