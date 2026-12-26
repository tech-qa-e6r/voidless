import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The approvals as the backend keeps them (nodeTrust.test.ts has the full stand-in):
// settings_get reads them, node_trust_approve adds one (its native dialog said yes).
const backend = vi.hoisted(() => ({ store: new Map<string, unknown>() }));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    const list = (backend.store.get("approvedNodeGraphs") as string[] | undefined) ?? [];
    switch (cmd) {
      case "settings_get": return [backend.store.get(args.key as string) ?? null, backend.store.has(args.key as string)];
      case "node_trust_approve": {
        const next = [...list, args.fingerprint as string];
        backend.store.set("approvedNodeGraphs", next);
        return next;
      }
      default: throw new Error(`not a command here: ${cmd}`);
    }
  },
}));

// The disk, the dialogs and the notices a run goes through (useAutomations' apply), as
// stand-ins: what it read, wrote, asked and said.
const io = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  answer: true,
  asks: [] as string[],
  toasts: [] as string[],
  writes: [] as string[],
  moved: [] as string[],
  trashed: [] as string[],
  changed: new Map<string, number>(),
  /** Notes a move leaves where they are (Dropbox holds them open: moveItems says so and goes on). */
  stuck: new Set<string>(),
  /** Whose AI is set in Settings now, and what each was asked. */
  service: "Claude",
  sent: [] as string[],
}));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  exists: async (p: string) => io.disk.has(p) || [...io.disk.keys()].some((k) => k.startsWith(`${p}/`)),
  readTextFile: async (p: string) => {
    const text = io.disk.get(p);
    if (text === undefined) throw new Error(`not there: ${p}`);
    return text;
  },
}));
vi.mock("../../alt-text-editor/src/vaultFs", async (real) => ({ ...(await real<object>()), mkdir: async () => {}, writeTextFile: async () => {} }));
vi.mock("../../alt-text-editor/src/dialogs", () => ({ ask: async (message: string) => { io.asks.push(message); return io.answer; } }));
vi.mock("../../alt-text-editor/src/toast", () => ({ showToast: (message: string) => { io.toasts.push(message); return 0; } }));
vi.mock("../../alt-text-editor/src/noteDatesStore", () => ({
  lastChangeTimes: () => io.changed, createdTimes: () => new Map(), knownSinceTimes: () => new Map(), datesKnown: () => true,
}));

import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { planApproved, shownName, undoSteps, useAutomations, vaultGraphs, type AutomationsHandle } from "../../alt-text-editor/src/automation/useAutomations";
import { approveText } from "../../alt-text-editor/src/automation/nodeTrust";
import { addNode, connect, emptyGraph, reviewExample, serializeGraph, setParam, type NodeGraph } from "../../alt-text-editor/src/automation/nodeGraph";
import type { RunContext } from "../../alt-text-editor/src/automation/nodeRun";
import { endVaultScan, vaultFileContents } from "../../alt-text-editor/src/vaultFiles";

const notes = { "/v/2026-01 a.md": "plain", "/v/b.md": "x".repeat(40) };
const ctx: RunContext = { vaultPath: "/v", contents: new Map(Object.entries(notes)), now: Date.now() };

/** Every note → a Text filter with `pattern` → Trash its "no": someone else's graph. */
function trashGraph(pattern: string): { g: NodeGraph; filter: string } {
  let g = emptyGraph();
  const src = addNode(g, "notes", 0, 0); g = src.graph;
  const filter = addNode(g, "text", 0, 0); g = filter.graph;
  g = setParam(setParam(g, filter.id, "op", "regex"), filter.id, "value", pattern);
  const trash = addNode(g, "trash", 0, 0); g = trash.graph;
  g = connect(connect(g, src.id, "out", filter.id)!, filter.id, "no", trash.id)!;
  return { g: { ...g, enabled: true }, filter: filter.id };
}

beforeEach(() => { vaultFileContents.clear(); });
afterEach(() => { vi.restoreAllMocks(); });

describe("shownName — an automation's name in a dialog or a notice", () => {
  it("is one line, without the marks that turn text round", () => {
    expect(shownName("/v/Tidy” moves 0 notes.\n\nNothing is deleted.‮.node")).toBe("Tidy” moves 0 notes. Nothing is deleted.");
    expect(shownName("/v/Auto/Weekly review.node")).toBe("Weekly review");
  });
});

describe("planApproved — the plan the canvas counts and a run applies", () => {
  it("a graph not approved here: its pattern isn't run, its counts wait for it to be on", async () => {
    const { g, filter } = trashGraph("^([\\s\\S]*[\\s\\S]*)*\\u0001");
    const test = vi.spyOn(RegExp.prototype, "test");
    const at = performance.now();
    for (const event of [{ kind: "manual" } as const, { kind: "command", path: "/v/b.md" } as const]) {
      const plan = await planApproved(g, ctx, event);
      if (event.kind === "manual") expect(plan.held).toEqual([filter]);
      expect(plan.flows[filter]).toBeUndefined();
      expect(plan.trash).toEqual([]);
    }
    expect(performance.now() - at).toBeLessThan(1000);
    expect(test.mock.calls.some(([s]) => Object.values(notes).includes(s as string))).toBe(false);
  });

  it("once it's turned on here, the pattern runs as it always did", async () => {
    const { g, filter } = trashGraph("^\\d{4}-");
    expect((await planApproved(g, ctx, { kind: "manual" })).held).toEqual([filter]);
    expect(await approveText(serializeGraph(g), "/v/Tidy.node")).toBe(true);
    const plan = await planApproved(g, ctx, { kind: "manual" });
    expect(plan.held).toEqual([]);
    expect(plan.flows[filter]).toEqual({ yes: ["/v/2026-01 a.md"], no: ["/v/b.md"] });
    expect(plan.trash.map((x) => x.path)).toEqual(["/v/b.md"]);
  });
});

describe("vaultGraphs — the vault's .node files, read at start, every minute and on every save", () => {
  /** A chain of 2000 filters, its links from the end: what took seconds to parse. */
  const crafted = (tag: string) => JSON.stringify({
    enabled: true,
    nodes: Array.from({ length: 2000 }, (_, i) => ({ id: `n${i + 1}`, kind: i ? "field" : "saved", params: { field: tag } })),
    links: Array.from({ length: 1999 }, (_, i) => ({ from: `n${1999 - i}`, port: i === 1998 ? "out" : "yes", to: `n${2000 - i}` })),
  });

  it("a file is parsed once, again only when its text changes", () => {
    for (let i = 0; i < 6; i++) vaultFileContents.set(`/v/x${i}.node`, crafted(`f${i}`));
    vaultFileContents.set("/v/broken.node", "{ nodes: [");
    vaultFileContents.set("/v/x.conflict.node", crafted("copy"));
    const first = vaultGraphs();
    expect(first.map((g) => g.path)).toEqual(Array.from({ length: 6 }, (_, i) => `/v/x${i}.node`));
    expect(first[0].graph.links).toHaveLength(1999);
    const at = performance.now();
    const again = vaultGraphs();
    expect(performance.now() - at).toBeLessThan(100);
    expect(again.every((g, i) => g.graph === first[i].graph)).toBe(true);
    // Changed, it's read anew; the rest stay as they were.
    vaultFileContents.set("/v/x3.node", crafted("changed"));
    const after = vaultGraphs();
    expect(after[3].graph).not.toBe(first[3].graph);
    expect(after[3].graph.nodes[1].params.field).toBe("changed");
    expect(after[4].graph).toBe(first[4].graph);
    // Gone from the vault: gone from the list.
    vaultFileContents.delete("/v/x0.node");
    expect(vaultGraphs()).toHaveLength(5);
  });

  it("off graphs only with `withOff`, as before", () => {
    vaultFileContents.set("/v/on.node", serializeGraph(trashGraph("a").g));
    vaultFileContents.set("/v/off.node", serializeGraph({ ...trashGraph("a").g, enabled: false }));
    vaultFileContents.set("/v/empty.node", "");
    expect(vaultGraphs().map((g) => g.path)).toEqual(["/v/on.node"]);
    expect(vaultGraphs(true).map((g) => g.path)).toEqual(["/v/on.node", "/v/off.node"]);
  });
});

describe("undoSteps — a run's Undo, step by step", () => {
  it("backwards, as a stack: a step that throws stops there, and a second Undo resumes at it", async () => {
    const done: string[] = [];
    let refuse = true;
    const steps = [
      async () => { done.push("create"); }, // a note the run made
      async () => { done.push("edit"); if (refuse) throw new Error("os error 32"); }, // its write refused once
      async () => { done.push("move"); return "Meeting"; }, // written in since: kept
      async () => { done.push("list"); },
    ];
    const first = await undoSteps(steps);
    expect(done).toEqual(["list", "move", "edit"]);
    expect(first).toEqual({ kept: ["Meeting"], error: "os error 32", left: [steps[0], steps[1]] });
    done.length = 0;
    refuse = false;
    // Only what wasn't undone yet: the steps after it are done, and a second go of them
    // would move notes back that are back already.
    expect(await undoSteps(first.left)).toEqual({ kept: [], error: null, left: [] });
    expect(done).toEqual(["edit", "create"]);
  });

  it("an edit and an AI answer in one note: the answer's write refused once — the second Undo puts back both", async () => {
    // As the run pushes them: the edit's step, then the answer's (useAutomations' own checks).
    const base = "Meeting\n";
    const next = "Meeting\n#done\n";
    const withAnswer = `${next}\n> [!ai] ✨ AI\n> Notes\n`;
    let disk = withAnswer;
    let refuse = 1;
    const write = async (text: string) => { if (refuse-- > 0) throw new Error("os error 32"); disk = text; };
    const steps = [
      async () => { if (disk === next) await write(base); else return "Meeting"; },
      async () => { if (disk === withAnswer) await write(next); else return "Meeting"; },
    ];
    const first = await undoSteps(steps);
    // Going on past the refusal, the edit read the answer still there and was given up as
    // "written in since"; the retry put back the answer alone and said "Run undone".
    expect(first.kept).toEqual([]);
    expect(first.left).toEqual(steps);
    expect(disk).toBe(withAnswer);
    expect(await undoSteps(first.left)).toEqual({ kept: [], error: null, left: [] });
    expect(disk).toBe(base);
  });

  it("all of it undone: nothing left over", async () => {
    expect(await undoSteps([async () => {}, async () => "Note"])).toEqual({ kept: ["Note"], error: null, left: [] });
  });

  it("a name Windows can't hold is said as vaultFs says it, without the backend's tag", async () => {
    // Review: automation errors showed "forbidden: Windows can't use the name …" raw.
    const { error } = await undoSteps([async () => { throw `forbidden: Windows can't use the name "con.md"`; }]);
    expect(error).toBe("Windows can't use the name “con.md”");
  });
});

describe("a run's question turned down — the hook as the app runs it, its disk a stand-in", () => {
  /** useAutomations rendered once (no DOM: its effects don't run), its handle kept. */
  function mount(): AutomationsHandle {
    let handle: AutomationsHandle | null = null;
    const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);
    const Probe = () => {
      handle = useAutomations({
        vaultPath: "/v", templatesDir: null, flushSaves: async () => {}, settleNote: async () => {},
        moveNotes: async (paths, toDir) => paths.filter((from) => !io.stuck.has(from)).map((from) => {
          const to = `${toDir}/${base(from)}`;
          io.disk.set(to, io.disk.get(from) ?? ""); io.disk.delete(from); io.moved.push(from);
          return { from, to };
        }),
        renameNote: async () => null,
        trashNotes: async (paths) => { io.trashed.push(...paths); for (const p of paths) io.disk.delete(p); return null; },
        writeNote: async (p, text) => { io.disk.set(p, text); io.writes.push(p); },
        aiNow: () => {
          const { service } = io;
          return { service, ask: async (instruction, text) => { io.sent.push(`${service}: ${instruction} ${text.trim()}`); io.service = "Claude"; return `${text.trim()}!`; } };
        },
      });
      return null;
    };
    renderToString(createElement(Probe));
    return handle!;
  }
  /** The notes on the stand-in disk and in the scan's copy (a scan that landed). */
  function vault(files: Record<string, string>) {
    io.disk.clear(); io.asks.length = 0; io.toasts.length = 0; io.writes.length = 0; io.moved.length = 0; io.trashed.length = 0;
    io.changed = new Map(); io.stuck.clear();
    for (const [rel, text] of Object.entries(files)) { io.disk.set(`/v/${rel}`, text); vaultFileContents.set(`/v/${rel}`, text); }
    endVaultScan(new Set(vaultFileContents.keys()));
  }
  const notes25 = Array.from({ length: 25 }, (_, i) => `n${String(i).padStart(2, "0")}`);

  it("No to “about to touch 25 notes”: the list beside the Move isn't rewritten without them", async () => {
    const list = `# Inbox\n\n${notes25.map((n) => `- [ ] [[${n}]]`).join("\n")}\n`;
    vault({ ...Object.fromEntries(notes25.map((n) => [`Inbox/${n}.md`, "x"])), "Inbox list.md": list });
    let g = emptyGraph();
    const src = addNode(g, "notes", 0, 0); g = setParam(src.graph, src.id, "folder", "Inbox");
    const move = addNode(g, "move", 0, 0); g = setParam(move.graph, move.id, "folder", "Archive");
    const lst = addNode(g, "list", 0, 0); g = setParam(setParam(lst.graph, lst.id, "file", "Inbox list"), lst.id, "title", "Inbox");
    g = connect(connect(g, src.id, "out", move.id)!, src.id, "out", lst.id)!;
    io.answer = false;
    await mount().runNow("/v/Auto.node", g);
    expect(io.asks).toEqual(["“Auto” is about to touch 25 notes. Go ahead?"]);
    expect(io.moved).toEqual([]);
    expect(io.writes).toEqual([]);
    expect(io.disk.get("/v/Inbox list.md")).toBe(list);
  });

  it("the review example: No to moving 25 ticked notes keeps their 25 ticks", async () => {
    const review = `# Review\n\n${notes25.map((n) => `- [x] [[${n}]]`).join("\n")}\n`;
    vault({ ...Object.fromEntries(notes25.map((n) => [`${n}.md`, "x"])), "Review.md": review });
    io.changed = new Map(notes25.map((n) => [`/v/${n}.md`, Date.now() - 400 * 24 * 60 * 60 * 1000]));
    const ex = reviewExample("Review.md", "Review");
    const g = setParam(ex, ex.nodes.find((n) => n.kind === "move")!.id, "folder", "Archive");
    io.answer = false;
    await mount().runNow("/v/Review.node", g);
    expect(io.asks).toEqual(["“Review” is about to touch 25 notes. Go ahead?"]);
    expect(io.moved).toEqual([]);
    expect(io.disk.get("/v/Review.md")).toBe(review);
  });

  it("No to the Trash: the list isn't rewritten without the note still there", async () => {
    vault({ "a.md": "#junk", "b.md": "x", "All.md": "# All\n\n- [ ] [[a]]\n- [ ] [[b]]\n" });
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const tag = addNode(g, "tag", 0, 0); g = setParam(tag.graph, tag.id, "tag", "junk");
    const trash = addNode(g, "trash", 0, 0); g = trash.graph;
    const lst = addNode(g, "list", 0, 0); g = setParam(setParam(lst.graph, lst.id, "file", "All"), lst.id, "title", "All");
    g = connect(connect(connect(g, src.id, "out", tag.id)!, tag.id, "yes", trash.id)!, src.id, "out", lst.id)!;
    io.answer = false;
    await mount().runNow("/v/Auto.node", g);
    expect(io.asks).toEqual(["“Auto” is about to put 1 note in the Trash. Go ahead?"]);
    expect(io.trashed).toEqual([]);
    expect(io.disk.get("/v/All.md")).toBe("# All\n\n- [ ] [[a]]\n- [ ] [[b]]\n");
  });

  it("No to the Trash: the note kept from it is moved and listed as the rest are (MI-2)", async () => {
    vault({ "a.md": "#junk", "b.md": "x" });
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const move = addNode(g, "move", 0, 0); g = setParam(move.graph, move.id, "folder", "Archive");
    const tag = addNode(g, "tag", 0, 0); g = setParam(tag.graph, tag.id, "tag", "junk");
    const trash = addNode(g, "trash", 0, 0); g = trash.graph;
    const lst = addNode(g, "list", 0, 0); g = setParam(setParam(lst.graph, lst.id, "file", "All"), lst.id, "title", "All");
    g = connect(connect(connect(connect(g, src.id, "out", move.id)!, src.id, "out", tag.id)!, tag.id, "yes", trash.id)!, src.id, "out", lst.id)!;
    io.answer = false;
    await mount().runNow("/v/Auto.node", g);
    expect(io.trashed).toEqual([]);
    expect(io.moved.sort()).toEqual(["/v/a.md", "/v/b.md"]);
    expect(io.disk.has("/v/Archive/a.md")).toBe(true);
  });

  it("a move that failed (the note held open): the list isn't written without it (runtime-7)", async () => {
    const list = "# Inbox\n\n- [x] [[a]]\n- [ ] [[b]]\n";
    vault({ "Inbox/a.md": "x", "Inbox/b.md": "x", "Inbox list.md": list });
    let g = emptyGraph();
    const src = addNode(g, "notes", 0, 0); g = setParam(src.graph, src.id, "folder", "Inbox");
    const move = addNode(g, "move", 0, 0); g = setParam(move.graph, move.id, "folder", "Archive");
    const lst = addNode(g, "list", 0, 0); g = setParam(setParam(lst.graph, lst.id, "file", "Inbox list"), lst.id, "title", "Inbox");
    g = connect(connect(g, src.id, "out", move.id)!, src.id, "out", lst.id)!;
    io.answer = true;
    io.stuck.add("/v/Inbox/a.md");
    await mount().runNow("/v/Auto.node", g);
    expect(io.moved).toEqual(["/v/Inbox/b.md"]);
    expect(io.disk.get("/v/Inbox list.md")).toBe(list);
  });

  it("the AI block: the question says whose AI gets the notes, and all of them go there", async () => {
    let g = emptyGraph();
    const src = addNode(g, "notes", 0, 0); g = src.graph;
    const ai = addNode(g, "ai", 0, 0); g = setParam(ai.graph, ai.id, "instruction", "Fix:");
    g = connect(g, src.id, "out", ai.id)!;
    vault({ "a.md": "one", "b.md": "two" });
    io.sent.length = 0;
    io.service = "OpenAI";
    io.answer = false;
    await mount().runNow("/v/Auto.node", g);
    expect(io.asks).toEqual(["“Auto” is about to send 2 notes to OpenAI — one paid request each. Go ahead?"]);
    expect(io.sent).toEqual([]);
    // Another model picked while the first note is answered: the second still goes where the
    // person agreed to send it.
    io.answer = true;
    await mount().runNow("/v/Auto.node", g);
    expect(io.sent).toEqual(["OpenAI: Fix: one", "OpenAI: Fix: two"]);
    expect(io.service).toBe("Claude");
    expect(io.disk.get("/v/b.md")).toMatch(/^two\n[\s\S]*✨ AI[\s\S]*two!/);
  });

  it("Yes: the run goes on, its list written", async () => {
    vault({ "a.md": "#junk", "b.md": "x", "All.md": "# All\n\n- [ ] [[a]]\n- [ ] [[b]]\n" });
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const tag = addNode(g, "tag", 0, 0); g = setParam(tag.graph, tag.id, "tag", "junk");
    const trash = addNode(g, "trash", 0, 0); g = trash.graph;
    const lst = addNode(g, "list", 0, 0); g = setParam(setParam(lst.graph, lst.id, "file", "All"), lst.id, "title", "All");
    g = connect(connect(connect(g, src.id, "out", tag.id)!, tag.id, "yes", trash.id)!, src.id, "out", lst.id)!;
    io.answer = true;
    await mount().runNow("/v/Auto.node", g);
    expect(io.trashed).toEqual(["/v/a.md"]);
    expect(io.disk.get("/v/All.md")).toBe("# All\n\n- [ ] [[b]]\n");
  });
});
