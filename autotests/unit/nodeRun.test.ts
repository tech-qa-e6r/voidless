import { describe, it, expect } from "vitest";
import {
  absPath,
  collectFields,
  dueScheduleNodes,
  followEvent,
  scheduleTime,
  withFolderFields,
  fieldMatches,
  isAutomationList,
  planRun,
  renderList,
  tickedLinks,
  waitsForDates,
  type RunContext,
} from "../../alt-text-editor/src/automation/nodeRun";
import {
  addNode,
  connect,
  emptyGraph,
  reviewExample,
  routingExample,
  setParam,
  upgradeNodes,
  type NodeGraph,
  type NodeKind,
  type ParamValue,
} from "../../alt-text-editor/src/automation/nodeGraph";
import { dayOf } from "../../alt-text-editor/src/noteDates";

const V = "/v";
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 17);
const note = (status: string) => `---\nstatus: ${status}\n---\nbody\n`;

const ctx = (files: Record<string, string>, ages: Record<string, number> = {}): RunContext => ({
  vaultPath: V,
  contents: new Map(Object.entries(files).map(([k, v]) => [`${V}/${k}`, v])),
  changedAt: new Map(Object.entries(ages).map(([k, d]) => [`${V}/${k}`, NOW - d * DAY])),
  now: NOW,
});

const routing = (folder = "Archive"): NodeGraph => {
  const g = routingExample();
  return setParam(g, g.nodes.find((n) => n.kind === "move")!.id, "folder", folder);
};

describe("absPath", () => {
  it("joins a vault-relative path, tolerant of slashes and dots", () => {
    expect(absPath(V, "Archive")).toBe("/v/Archive");
    expect(absPath(V, "/Archive/2026/")).toBe("/v/Archive/2026");
    expect(absPath(V, "a\\b")).toBe("/v/a/b");
    expect(absPath(V, "")).toBe(V);
    expect(absPath(V, "/")).toBe(V);
  });

  it("never climbs out of the vault", () => {
    expect(absPath(V, "../../etc")).toBe("/v/etc");
  });
});

describe("fieldMatches", () => {
  it("is / is not compare without case and outer spaces", () => {
    expect(fieldMatches(note("Done"), "status", "is", " done ")).toBe(true);
    expect(fieldMatches(note("doing"), "status", "is", "done")).toBe(false);
    expect(fieldMatches(note("doing"), "status", "isNot", "done")).toBe(true);
  });

  it("a list field passes when any item does", () => {
    const tags = "---\ntags:\n  - work\n  - Urgent\n---\n";
    expect(fieldMatches(tags, "tags", "is", "urgent")).toBe(true);
    expect(fieldMatches(tags, "tags", "contains", "wor")).toBe(true);
    expect(fieldMatches(tags, "tags", "is", "home")).toBe(false);
  });

  it("empty: the field is missing or blank", () => {
    expect(fieldMatches("no yaml", "status", "empty", "")).toBe(true);
    expect(fieldMatches("---\nstatus:\n---\n", "status", "empty", "")).toBe(true);
    expect(fieldMatches(note("x"), "status", "notEmpty", "")).toBe(true);
  });

  it("the field's name matches without case", () => {
    expect(fieldMatches(note("Done"), "Status", "is", "done")).toBe(true);
    expect(fieldMatches("---\nStatus: done\n---\n", "status", "is", "done")).toBe(true);
  });

  it("no field name or an unknown op matches nothing", () => {
    expect(fieldMatches(note("done"), " ", "is", "done")).toBe(false);
    expect(fieldMatches(note("done"), "status", "bogus" as never, "done")).toBe(false);
    expect(fieldMatches(note("done"), "status", "contains", "")).toBe(false);
  });
});

describe("routing (saved note → status done → move)", () => {
  it("moves the saved note when it's done", () => {
    const c = ctx({ "Inbox/a.md": note("done"), "Inbox/b.md": note("done") });
    const plan = planRun(routing(), c, { kind: "save", path: "/v/Inbox/a.md" });
    expect(plan.moves.map((m) => [m.path, m.toDir])).toEqual([["/v/Inbox/a.md", "/v/Archive"]]);
  });

  it("leaves a note that isn't done, and says so on the no port", () => {
    const c = ctx({ "a.md": note("doing") });
    const g = routing();
    const plan = planRun(g, c, { kind: "save", path: "/v/a.md" });
    expect(plan.moves).toEqual([]);
    const filter = g.nodes.find((n) => n.kind === "field")!.id;
    expect(plan.flows[filter]).toEqual({ yes: [], no: ["/v/a.md"] });
  });

  it("doesn't move a note already in the folder (or below it)", () => {
    const c = ctx({ "Archive/a.md": note("done"), "Archive/2025/b.md": note("done") });
    expect(planRun(routing(), c, { kind: "save", path: "/v/Archive/a.md" }).moves).toEqual([]);
    expect(planRun(routing(), c, { kind: "save", path: "/v/Archive/2025/b.md" }).moves).toEqual([]);
  });

  it("does nothing until the folder is chosen", () => {
    const c = ctx({ "a.md": note("done") });
    expect(planRun(routing(""), c, { kind: "save", path: "/v/a.md" }).moves).toEqual([]);
  });

  it("a save of a note outside the source's folder doesn't fire it", () => {
    let g = routing();
    g = setParam(g, g.nodes[0].id, "folder", "Projects");
    const c = ctx({ "Projects/a.md": note("done"), "Other/b.md": note("done") });
    expect(planRun(g, c, { kind: "save", path: "/v/Other/b.md" }).moves).toEqual([]);
    expect(planRun(g, c, { kind: "save", path: "/v/Projects/a.md" }).moves).toHaveLength(1);
  });

  it("except folders and ignored folders are skipped", () => {
    let g = routing();
    g = setParam(g, g.nodes[0].id, "except", ["Keep"]);
    const c = { ...ctx({ "Keep/a.md": note("done"), "Templates/t.md": note("done"), "b.md": note("done") }), ignoreDirs: ["/v/Templates"] };
    expect(planRun(g, c, { kind: "manual" }).moves.map((m) => m.path)).toEqual(["/v/b.md"]);
  });

  it("a conflict copy isn't handed on: moved away, it couldn't be merged with its note", () => {
    const c = ctx({ "a.md": note("done"), "a.conflict.md": note("done"), "a (Ann's conflicted copy 2026-10-16).md": note("done") });
    expect(planRun(routing(), c, { kind: "manual" }).moves.map((m) => m.path)).toEqual(["/v/a.md"]);
    expect(planRun(routing(), c, { kind: "save", path: "/v/a.conflict.md" }).moves).toEqual([]);
  });

  it("the daily pass doesn't fire a saved-note source; Run now takes every note", () => {
    const c = ctx({ "a.md": note("done"), "b.md": note("todo"), "c.base": "folder: ." });
    expect(planRun(routing(), c, { kind: "daily" }).moves).toEqual([]);
    expect(planRun(routing(), c, { kind: "manual" }).moves.map((m) => m.path)).toEqual(["/v/a.md"]);
  });
});

describe("review (notes → stale → list; ticked → move)", () => {
  const review = (archive = "Archive") => {
    const g = reviewExample("Review.md", "To review");
    return setParam(g, g.nodes.find((n) => n.kind === "move")!.id, "folder", archive);
  };

  it("lists the notes untouched for 30 days, sorted by path, with their folder", () => {
    const c = ctx(
      { "b.md": "x", "Work/a.md": "x", "fresh.md": "x", "nodate.md": "x" },
      { "b.md": 45, "Work/a.md": 31, "fresh.md": 2 },
    );
    const plan = planRun(review(), c, { kind: "daily" });
    expect(plan.lists).toHaveLength(1);
    expect(plan.lists[0].path).toBe("/v/Review.md");
    expect(plan.lists[0].content).toBe("# To review\n\n- [ ] [[b]]\n- [ ] [[a]] · Work\n");
  });

  it("a note its ticks moved away isn't listed again, though still old", () => {
    const c = ctx({ "Archive/a.md": "x", "b.md": "x" }, { "Archive/a.md": 90, "b.md": 90 });
    expect(planRun(review(), c, { kind: "daily" }).lists[0].items).toEqual(["/v/b.md"]);
    // A folder no tick leads to stays listed.
    const plain = reviewExample("Review.md", "To review");
    expect(planRun(plain, c, { kind: "daily" }).lists[0].items).toEqual(["/v/Archive/a.md", "/v/b.md"]);
  });

  it("the list never lists itself", () => {
    const c = ctx({ "Review.md": "# old\n", "a.md": "x" }, { "Review.md": 90, "a.md": 90 });
    const plan = planRun(review(), c, { kind: "daily" });
    expect(plan.lists[0].items).toEqual(["/v/a.md"]);
  });

  it("isn't rewritten on a save — the stale chain only runs daily or on Run now", () => {
    const c = ctx({ "a.md": "x" }, { "a.md": 90 });
    expect(planRun(review(), c, { kind: "save", path: "/v/a.md" }).lists).toEqual([]);
  });

  it("ticking a note in the list moves it, on the save of the list", () => {
    const c = ctx({ "Review.md": "# To review\n\n- [x] [[a]]\n- [ ] [[b]]\n", "a.md": "x", "b.md": "x" });
    const plan = planRun(review(), c, { kind: "save", path: "/v/Review.md" });
    expect(plan.moves.map((m) => [m.path, m.toDir])).toEqual([["/v/a.md", "/v/Archive"]]);
    expect(plan.lists).toEqual([]);
  });

  it("a note moved by the run isn't listed again by it", () => {
    const c = ctx({ "Review.md": "- [x] [[a]]\n", "a.md": "x", "b.md": "x" }, { "a.md": 90, "b.md": 90 });
    const plan = planRun(review(), c, { kind: "manual" });
    expect(plan.moves.map((m) => m.path)).toEqual(["/v/a.md"]);
    expect(plan.lists[0].items).toEqual(["/v/b.md"]);
  });

  it("a save of some other note leaves the ticked source quiet", () => {
    const c = ctx({ "Review.md": "- [x] [[a]]\n", "a.md": "x" });
    expect(planRun(review(), c, { kind: "save", path: "/v/a.md" }).moves).toEqual([]);
  });
});

describe("collectFields", () => {
  it("fields by how many notes have them, values by how often they occur", () => {
    const contents = new Map([
      ["/v/a.md", "---\nstatus: done\ntags: [work, home]\n---\n"],
      ["/v/b.md", "---\nstatus: todo\n---\n"],
      ["/v/c.md", "---\nstatus: done\ntags:\n  - work\n---\n"],
      ["/v/d.md", "no yaml here"],
    ]);
    expect(collectFields(contents.keys(), contents)).toEqual([
      { key: "status", count: 3, values: ["done", "todo"] },
      { key: "tags", count: 2, values: ["work", "home"] },
    ]);
  });

  it("only the notes asked about; a blank value isn't offered", () => {
    const contents = new Map([["/v/a.md", "---\nstatus:\nowner: me\n---\n"], ["/v/b.md", "---\nother: x\n---\n"]]);
    expect(collectFields(["/v/a.md", "/v/missing.md"], contents)).toEqual([
      { key: "owner", count: 1, values: ["me"] },
      { key: "status", count: 1, values: [] },
    ]);
  });
});

describe("withFolderFields", () => {
  it("a folder's list field: its options first, in order, matched without case", () => {
    const stats = [{ key: "Status", count: 1, values: ["done", "Later"] }];
    expect(withFolderFields(stats, [{ key: "status", value: "[BL, InProgress, Done, Failed]" }])).toEqual([
      { key: "Status", count: 1, values: ["BL", "InProgress", "Done", "Failed", "Later"] },
    ]);
  });

  it("a field no note has yet is still offered; blank keys aren't", () => {
    expect(withFolderFields([], [{ key: " Priority ", value: "high" }, { key: " ", value: "x" }])).toEqual([
      { key: "Priority", count: 0, values: [] },
    ]);
  });
});

describe("field node without a field", () => {
  it("hands nothing on — not every note to “no”", () => {
    let g = emptyGraph();
    const src = addNode(g, "notes", 0, 0); g = src.graph;
    const f = addNode(g, "field", 0, 0); g = f.graph;
    g = connect(g, src.id, "out", f.id)!;
    const ctx: RunContext = { vaultPath: "/v", contents: new Map([["/v/a.md", "---\nstatus: done\n---\n"]]), now: 0 };
    expect(planRun(g, ctx, { kind: "manual" }).flows[f.id]).toEqual({ yes: [], no: [] });
  });
});

describe("review fixes", () => {
  it("a folder typed in another case is the same folder: nothing moves onto itself", () => {
    const c = ctx({ "Archive/a.md": note("done"), "Archive/Sub/b.md": note("done") });
    expect(planRun(routing("archive"), c, { kind: "manual" }).moves).toEqual([]);
  });

  it("Windows: the templates folder (slashes) is skipped under a backslash vault root", () => {
    const W = "C:\\v";
    const c: RunContext = {
      vaultPath: W,
      contents: new Map([[`${W}/Templates/t.md`, note("done")], [`${W}/a.md`, note("done")]]),
      now: NOW,
      ignoreDirs: ["C:/v/Templates"],
    };
    expect(planRun(routing(), c, { kind: "manual" }).moves.map((m) => m.path)).toEqual([`${W}/a.md`]);
  });

  it("a list node never takes over someone's note", () => {
    const g = reviewExample("Ideas.md", "Review");
    const own = ctx({ "Ideas.md": "# Ideas\n\nsome thoughts\n", "a.md": "x" }, { "a.md": 90 });
    expect(planRun(g, own, { kind: "daily" }).lists[0].blocked).toBe(true);
    const ours = ctx({ "Ideas.md": "# Review\n\n- [x] [[a]]\n", "a.md": "x", "b.md": "y" }, { "a.md": 90, "b.md": 90 });
    expect(planRun(g, ours, { kind: "daily" }).lists[0].blocked).toBe(false);
    expect(planRun(g, ctx({ "a.md": "x" }, { "a.md": 90 }), { kind: "daily" }).lists[0].blocked).toBe(false);
  });

  it("isAutomationList: empty, or a title then task lines starting with a link", () => {
    expect(isAutomationList("")).toBe(true);
    expect(isAutomationList("# T\n\n- [ ] [[a]] · Work\n- [x] [[b]]\n")).toBe(true);
    expect(isAutomationList("- [ ] [[a]]\r\n")).toBe(true);
    expect(isAutomationList("# T\n\nmy own line\n- [ ] [[a]]\n")).toBe(false);
    expect(isAutomationList("- [ ] buy milk\n")).toBe(false);
    expect(isAutomationList("---\ntags: x\n---\n- [ ] [[a]]\n")).toBe(false);
  });
});

describe("filters with nothing upstream", () => {
  it("a node fed by nothing that fired doesn't fire either", () => {
    let g = emptyGraph();
    const s = addNode(g, "notes", 0, 0); g = s.graph;
    const f = addNode(g, "stale", 0, 0); g = f.graph;
    g = connect(g, s.id, "out", f.id)!;
    const plan = planRun(g, ctx({ "a.md": "x" }), { kind: "save", path: "/v/a.md" });
    expect(plan.flows).toEqual({});
    expect(plan.inputs).toEqual({});
  });

  it("two links into one node: the union, each note once", () => {
    let g = emptyGraph();
    const s1 = addNode(g, "notes", 0, 0); g = s1.graph;
    const s2 = addNode(g, "notes", 0, 0); g = s2.graph;
    const f = addNode(g, "field", 0, 0); g = f.graph;
    g = setParam(g, s2.id, "folder", "Work");
    g = connect(g, s1.id, "out", f.id)!;
    g = connect(g, s2.id, "out", f.id)!;
    const plan = planRun(g, ctx({ "a.md": "x", "Work/b.md": "x" }), { kind: "daily" });
    expect(plan.inputs[f.id]).toEqual(["/v/Work/b.md", "/v/a.md"]);
  });

  it("a note unknown to the change times is never stale", () => {
    let g = emptyGraph();
    const s = addNode(g, "notes", 0, 0); g = s.graph;
    const f = addNode(g, "stale", 0, 0); g = f.graph;
    g = connect(g, s.id, "out", f.id)!;
    const plan = planRun(g, { ...ctx({ "a.md": "x" }), changedAt: undefined }, { kind: "daily" });
    // Nor fresh: it can't be told, so it goes to neither side ("no" → Move took it).
    expect(plan.flows[f.id]).toEqual({ yes: [], no: [] });
  });
});

describe("tickedLinks", () => {
  it("takes the first link of each ticked task, resolved, once", () => {
    const paths = ["/v/a.md", "/v/Work/b.md", "/v/c.md"];
    const text = "- [x] [[a]] · root\n- [X] see [[b|Bee]] and [[c]]\n- [ ] [[c]]\n* [x] [[a]]\n- [x] [[missing]]\n";
    expect(tickedLinks(text, "/v/Review.md", paths)).toEqual(["/v/a.md", "/v/Work/b.md"]);
  });

  it("reads Windows line ends", () => {
    expect(tickedLinks("- [x] [[a]]\r\n- [x] [[c]]\r\n", "/v/r.md", ["/v/a.md", "/v/c.md"])).toEqual(["/v/a.md", "/v/c.md"]);
    // Numbered tasks tick too — the "Tasks" filter counts them.
    expect(tickedLinks("1. [x] [[a]]\n2) [X] [[c]]\n3. [ ] [[d]]\n", "/v/r.md", ["/v/a.md", "/v/c.md", "/v/d.md"])).toEqual(["/v/a.md", "/v/c.md"]);
  });
});

describe("renderList", () => {
  const paths = ["/v/a.md", "/v/Work/a.md", "/v/Work/b.md"];

  it("names a note by its path when another note shares its name", () => {
    expect(renderList(["/v/Work/a.md", "/v/Work/b.md"], "", "", "/v/R.md", paths, V))
      .toBe("- [ ] [[Work/a]] · Work\n- [ ] [[b]] · Work\n");
  });

  it("keeps a tick through the rewrite, and only for notes still listed", () => {
    const prev = "# R\n\n- [x] [[b]] · Work\n- [x] [[Work/a]]\n";
    expect(renderList(["/v/Work/b.md"], "R", prev, "/v/R.md", paths, V)).toBe("# R\n\n- [x] [[b]] · Work\n");
  });

  it("an empty list is just the title", () => {
    expect(renderList([], "R", "", "/v/R.md", paths, V)).toBe("# R\n\n");
  });
});

describe("a list on a save", () => {
  // Saved notes with #active go to the "Active" list.
  const activeList = (): NodeGraph => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const tag = addNode(g, "tag", 0, 0); g = tag.graph;
    g = setParam(g, tag.id, "tag", "active");
    const list = addNode(g, "list", 0, 0); g = list.graph;
    g = setParam(g, list.id, "file", "Active");
    g = setParam(g, list.id, "title", "Active");
    g = connect(g, src.id, "out", tag.id)!;
    return connect(g, tag.id, "yes", list.id)!;
  };
  const LIST = "# Active\n\n- [x] [[a]]\n- [ ] [[b]]\n";
  const files = (c: string) => ({ "Active.md": LIST, "a.md": "#active", "b.md": "#active", "c.md": c });

  it("keeps the other items and their ticks when the saved note doesn't make it", () => {
    const plan = planRun(activeList(), ctx(files("plain")), { kind: "save", path: "/v/c.md" });
    expect(plan.lists[0].content).toBe(LIST);
  });

  it("takes the saved note in", () => {
    const plan = planRun(activeList(), ctx(files("#active")), { kind: "save", path: "/v/c.md" });
    expect(plan.lists[0].content).toBe("# Active\n\n- [x] [[a]]\n- [ ] [[b]]\n- [ ] [[c]]\n");
  });

  it("takes the saved note out once it no longer passes", () => {
    const c = ctx({ ...files("plain"), "b.md": "no tag now" });
    const plan = planRun(activeList(), c, { kind: "save", path: "/v/b.md" });
    expect(plan.lists[0].content).toBe("# Active\n\n- [x] [[a]]\n");
  });

  it("is written anew on Run now", () => {
    const c = ctx({ ...files("plain"), "b.md": "no tag now" });
    expect(planRun(activeList(), c, { kind: "manual" }).lists[0].items).toEqual(["/v/a.md"]);
  });
});

describe("schedule time", () => {
  it("is a time, nothing or not a time", () => {
    expect(scheduleTime("")).toBe("");
    expect(scheduleTime(" 9:05 ")).toBe("09:05");
    expect(scheduleTime("21:30")).toBe("21:30");
    for (const bad of ["9", "2", "21:3", "21:", "24:00", "12:60", "::"]) expect(scheduleTime(bad)).toBeNull();
  });

  it("isn't due on a half-typed time", () => {
    const at = (time: string, h: number, m: number) => {
      let g = emptyGraph();
      const n = addNode(g, "notes", 0, 0); g = n.graph;
      g = setParam(g, n.id, "time", time);
      return dueScheduleNodes(g, {}, new Date(2026, 9, 17, h, m));
    };
    expect(at("9", 0, 5)).toEqual([]);
    expect(at("2", 15, 0)).toEqual([]);
    expect(at("9:05", 9, 4)).toEqual([]);
    expect(at("9:05", 9, 5)).toEqual(["n1"]);
    expect(at("", 0, 0)).toEqual(["n1"]);
  });

  it("ran today: moved to a later time it runs again then, moved earlier it waits for tomorrow", () => {
    const due = (time: string, ran: string, h: number, m: number) => {
      let g = emptyGraph();
      const n = addNode(g, "notes", 0, 0); g = n.graph;
      g = setParam(g, n.id, "time", time);
      return dueScheduleNodes(g, { [n.id]: ran }, new Date(2026, 10, 10, h, m));
    };
    // Ran at 22:52, set to 23:00 (the user's case): not before 23:00, then once.
    expect(due("23:00", "2026-11-10 22:52", 22, 59)).toEqual([]);
    expect(due("23:00", "2026-11-10 22:52", 23, 0)).toEqual(["n1"]);
    expect(due("23:00", "2026-11-10 23:00", 23, 5)).toEqual([]);
    // Moved earlier after it ran: no second run straight away.
    expect(due("22:00", "2026-11-10 23:00", 23, 5)).toEqual([]);
    // A journal from before the time was kept (just the day): once a day, as before.
    expect(due("23:00", "2026-11-10", 23, 5)).toEqual([]);
    // Yesterday's run, whatever its time: due today.
    expect(due("09:00", "2026-11-09 23:00", 9, 0)).toEqual(["n1"]);
  });
});

describe("a note another graph moved", () => {
  it("edits say whether their note was there, so a gone one isn't made anew", () => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const set = addNode(g, "setField", 0, 0); g = set.graph;
    g = setParam(g, set.id, "field", "updated");
    g = setParam(g, set.id, "value", "yes");
    const log = addNode(g, "append", 0, 0); g = log.graph;
    g = setParam(g, log.id, "file", "Log");
    g = setParam(g, log.id, "line", "{{name}}");
    g = connect(g, src.id, "out", set.id)!;
    g = connect(g, src.id, "out", log.id)!;
    const plan = planRun(g, ctx({ "a.md": "x" }), { kind: "save", path: "/v/a.md" });
    expect(plan.edits.map((e) => [e.path, e.exists])).toEqual([["/v/a.md", true], ["/v/Log.md", false]]);
  });

  it("the next graph on the same save judges the note where it went", () => {
    const went = new Map([["/v/Inbox/x.md", "/v/Archive/x.md"]]);
    expect(followEvent({ kind: "save", path: "/v/Inbox/x.md" }, went)).toEqual({ kind: "save", path: "/v/Archive/x.md" });
    expect(followEvent({ kind: "save", path: "/v/y.md" }, went)).toEqual({ kind: "save", path: "/v/y.md" });
    expect(followEvent({ kind: "manual" }, went)).toEqual({ kind: "manual" });
  });
});

// ── Node audit 10.11.2026: what the user saw, pinned ──

/** A graph from blocks and links: `blocks` by name → [kind, params]; `links` as "a>b",
 *  "f.yes>m" (a filter's port), "f.no>m". */
function build(blocks: Record<string, [NodeKind, Record<string, ParamValue>?]>, links: string[]): { g: NodeGraph; id: Record<string, string> } {
  let g = emptyGraph();
  const id: Record<string, string> = {};
  for (const [name, [kind, params]] of Object.entries(blocks)) {
    const made = addNode(g, kind, 0, 0); g = made.graph;
    id[name] = made.id;
    for (const [k, v] of Object.entries(params ?? {})) g = setParam(g, made.id, k, v);
  }
  for (const l of links) {
    const [a, b] = l.split(">");
    const [from, port] = a.split(".");
    const next = connect(g, id[from], (port ?? "out") as "out" | "yes" | "no", id[b]);
    if (!next) throw new Error(`can't link ${l}`);
    g = next;
  }
  return { g, id };
}
const TODAY = dayOf(NOW);
const YESTERDAY = dayOf(NOW - DAY);

describe("Create note on a schedule with another input (MI-3)", () => {
  const files = { "Other/x.md": "x" }; // Daily/ is empty: before the first daily note
  it("schedule + On save → Create note {{date}}: the note is made when the schedule fires", () => {
    const { g, id } = build({ s: ["notes", { folder: "Daily" }], v: ["saved"], mk: ["newNote", { folder: "Daily", name: "{{date}}" }] }, ["s>mk", "v>mk"]);
    expect(planRun(g, ctx(files), { kind: "daily", due: [id.s] }).creates.map((c) => c.path)).toEqual([`/v/Daily/${TODAY}.md`]);
  });
  it("two schedules, only one due today: still made", () => {
    const { g, id } = build({ a: ["notes", { folder: "Daily" }], b: ["notes", { folder: "Daily" }], mk: ["newNote", { folder: "Daily", name: "{{date}}" }] }, ["a>mk", "b>mk"]);
    expect(planRun(g, ctx(files), { kind: "daily", due: [id.a] }).creates).toHaveLength(1);
  });
  it("the schedule straight in, and through a filter too: still made", () => {
    const { g } = build({
      s: ["notes", { folder: "Daily" }], f: ["tag", { tag: "urgent" }], mk: ["newNote", { folder: "Daily", name: "{{date}}" }],
    }, ["s>mk", "s>f", "f.yes>mk"]);
    expect(planRun(g, ctx(files), { kind: "daily" }).creates).toHaveLength(1);
  });
});

describe("the dates journal not read yet (SF1)", () => {
  const notes = { "Notes/a.md": "x", "Notes/b.md": "x", "Notes/c.md": "x" };
  const unread: Partial<RunContext> = { changedAt: new Map(), createdAt: new Map(), datesReady: false };
  it("“changed in the last 90 days”, its “no” to Move: nothing moves — not the whole folder", () => {
    const { g, id } = build({ s: ["notes", { folder: "Notes" }], d: ["date", { which: "changed", op: "newer", days: 90 }], m: ["move", { folder: "Archive" }] }, ["s>d", "d.no>m"]);
    const plan = planRun(g, { ...ctx(notes), ...unread }, { kind: "daily" });
    expect(plan.moves).toEqual([]);
    expect(plan.waiting).toEqual([id.d]);
    expect(plan.flows[id.d]).toBeUndefined();
  });
  it("Untouched, its “no” to Move: nothing moves", () => {
    const { g } = build({ s: ["notes", { folder: "Notes" }], d: ["stale", { days: 30 }], m: ["move", { folder: "Archive" }] }, ["s>d", "d.no>m"]);
    expect(planRun(g, { ...ctx(notes), ...unread }, { kind: "daily" }).moves).toEqual([]);
  });
  it("“keep the 2 newest”, the rest to Move: nothing moves — not the newest by path", () => {
    const { g } = build({ s: ["notes", { folder: "Notes" }], f: ["limit", { sort: "changed", order: "desc", n: 2 }], m: ["move", { folder: "Archive" }] }, ["s>f", "f.no>m"]);
    expect(planRun(g, { ...ctx(notes), ...unread }, { kind: "daily" }).moves).toEqual([]);
    // First N by name doesn't go by dates: it runs.
    const byName = build({ s: ["notes", { folder: "Notes" }], f: ["limit", { sort: "name", order: "asc", n: 2 }], m: ["move", { folder: "Archive" }] }, ["s>f", "f.no>m"]).g;
    expect(planRun(byName, { ...ctx(notes), ...unread }, { kind: "daily" }).moves.map((m) => m.path)).toEqual(["/v/Notes/c.md"]);
  });
  it("the review example doesn't wipe its list", () => {
    const g = reviewExample("Review.md", "To review");
    const c = { ...ctx({ ...notes, "Review.md": "# To review\n\n- [ ] [[a]]\n" }), ...unread };
    expect(planRun(g, c, { kind: "daily" }).lists).toEqual([]);
  });
  it("read, a note the journal hasn't got goes to neither side", () => {
    const { g, id } = build({ s: ["notes", { folder: "Notes" }], d: ["date", { which: "changed", op: "newer", days: 90 }] }, ["s>d"]);
    const plan = planRun(g, { ...ctx(notes, { "Notes/a.md": 200, "Notes/b.md": 3 }), datesReady: true }, { kind: "daily" });
    expect(plan.flows[id.d]).toEqual({ yes: ["/v/Notes/b.md"], no: ["/v/Notes/a.md"] });
    const top = build({ s: ["notes", { folder: "Notes" }], f: ["limit", { sort: "changed", order: "desc", n: 1 }] }, ["s>f"]);
    expect(planRun(top.g, ctx(notes, { "Notes/a.md": 200, "Notes/b.md": 3 }), { kind: "daily" }).flows[top.id.f])
      .toEqual({ yes: ["/v/Notes/b.md"], no: ["/v/Notes/a.md"] });
  });
  it("a note from before the journal is older than the day it was first known", () => {
    const old = (op: string, days: number) => build({ s: ["notes", { folder: "Notes" }], d: ["date", { which: "created", op, days }] }, ["s>d"]);
    const c: RunContext = { ...ctx(notes), createdAt: new Map(), knownSince: new Map([["/v/Notes/a.md", NOW - 400 * DAY], ["/v/Notes/b.md", NOW - 3 * DAY]]) };
    const older = old("older", 30);
    expect(planRun(older.g, c, { kind: "daily" }).flows[older.id.d]).toEqual({ yes: ["/v/Notes/a.md"], no: [] });
    const newer = old("newer", 7);
    expect(planRun(newer.g, c, { kind: "daily" }).flows[newer.id.d]).toEqual({ yes: [], no: ["/v/Notes/a.md"] });
  });
});

describe("Create note one per note doesn't take its own notes back (SA-1)", () => {
  const companion = (source: NodeKind, folder = "") => build({ s: [source, { folder }], mk: ["newNote", { folder: "Notes", name: "{{name}} summary" }] }, ["s>mk"]);
  const today = (paths: string[]) => new Map(paths.map((p) => [`/v/${p}`, NOW]));
  it("Made today → “{{name}} summary”: saving the summary makes no “summary summary”", () => {
    const { g, id } = companion("created");
    const first = planRun(g, { ...ctx({ "Idea.md": "x" }), createdAt: today(["Idea.md"]) }, { kind: "save", path: "/v/Idea.md" });
    expect(first.creates.map((c) => c.path)).toEqual(["/v/Notes/Idea summary.md"]);
    expect(first.done[id.mk]).toEqual(["/v/Notes/Idea summary.md"]);
    const done = new Map([[id.mk, new Set(first.done[id.mk])]]);
    const c = { ...ctx({ "Idea.md": "x", "Notes/Idea summary.md": "typed" }), createdAt: today(["Idea.md", "Notes/Idea summary.md"]), done };
    expect(planRun(g, c, { kind: "save", path: "/v/Notes/Idea summary.md" }).creates).toEqual([]);
  });
  it("On save, and a schedule the next day: the same", () => {
    const saved = companion("saved");
    const done = new Map([[saved.id.mk, new Set(["/v/Notes/Idea summary.md"])]]);
    expect(planRun(saved.g, { ...ctx({ "Idea.md": "x", "Notes/Idea summary.md": "" }), done }, { kind: "save", path: "/v/Notes/Idea summary.md" }).creates).toEqual([]);
    const daily = companion("notes");
    const day1 = planRun(daily.g, ctx({ "a.md": "x", "b.md": "x" }), { kind: "daily" });
    expect(day1.creates.map((c) => c.path)).toEqual(["/v/Notes/a summary.md", "/v/Notes/b summary.md"]);
    const c = { ...ctx({ "a.md": "x", "b.md": "x", "Notes/a summary.md": "", "Notes/b summary.md": "", "c.md": "new" }), done: new Map([[daily.id.mk, new Set(day1.done[daily.id.mk])]]) };
    expect(planRun(daily.g, c, { kind: "daily" }).creates.map((p) => p.path)).toEqual(["/v/Notes/c summary.md"]);
  });
  it("one a run ({{date}}) keeps nothing in the journal", () => {
    const { g, id } = build({ s: ["notes"], mk: ["newNote", { folder: "Notes", name: "{{date}}" }] }, ["s>mk"]);
    expect(planRun(g, ctx({ "a.md": "x" }), { kind: "daily" }).done[id.mk]).toBeUndefined();
  });
});

describe("a log note in the folder its source watches (SA-2)", () => {
  it("isn't moved away with the notes it logs, nor offered for the Trash", () => {
    for (const [kind, params] of [["move", { folder: "Archive" }], ["trash", {}]] as const) {
      const { g } = build({ s: ["notes", { folder: "Work" }], a: [kind, params], log: ["append", { file: "Work/Moved log", line: "- {{link}}" }] }, ["s>a", "s>log"]);
      const plan = planRun(g, ctx({ "Work/y.md": "x", "Work/Moved log.md": "- [[x]]\n" }), { kind: "daily" });
      expect([...plan.moves, ...plan.trash].map((m) => m.path)).toEqual(["/v/Work/y.md"]);
    }
  });
});

describe("a list judges only what its own sources passed on (MI-4)", () => {
  it("saving a note that ticks [[A]] doesn't take A off the #todo list", () => {
    const { g } = build({
      v: ["saved"], tag: ["tag", { tag: "todo" }], list: ["list", { file: "Todo", title: "Todo" }],
      chk: ["checked", { anywhere: true }], te: ["tagEdit", { tag: "seen" }],
    }, ["v>tag", "tag.yes>list", "chk>te"]);
    const c = ctx({ "A.md": "#todo a", "B.md": "#todo b", "X.md": "- [x] [[A]]\n", "Todo.md": "# Todo\n\n- [x] [[A]]\n- [ ] [[B]]\n" });
    const plan = planRun(g, c, { kind: "save", path: "/v/X.md" });
    expect(plan.lists[0].items).toEqual(["/v/A.md", "/v/B.md"]);
    expect(plan.lists[0].content).toBe("# Todo\n\n- [x] [[A]]\n- [ ] [[B]]\n");
  });
});

describe("a list of Made today or of Create note keeps its items on Run now and the schedule (SA-4, F3)", () => {
  it("Made today → List: Run now keeps yesterday's items and ticks", () => {
    const { g } = build({ s: ["created"], list: ["list", { file: "New", title: "New" }] }, ["s>list"]);
    const c = (list: string) => ({ ...ctx({ "a.md": "x", "b.md": "x", "New.md": list }), createdAt: new Map([["/v/a.md", NOW - DAY], ["/v/b.md", NOW]]) });
    const saved = planRun(g, c("# New\n\n- [x] [[a]]\n"), { kind: "save", path: "/v/b.md" });
    expect(saved.lists[0].content).toBe("# New\n\n- [x] [[a]]\n- [ ] [[b]]\n");
    const now = planRun(g, c(saved.lists[0].content), { kind: "manual" });
    expect(now.lists[0].content).toBe("# New\n\n- [x] [[a]]\n- [ ] [[b]]\n");
  });
  it("schedule → Create note {{date}} → List: the index of days grows", () => {
    const { g } = build({ s: ["notes", { folder: "Src" }], mk: ["newNote", { folder: "Journal", name: "{{date}}" }], list: ["list", { file: "Index", title: "Days" }] }, ["s>mk", "mk>list"]);
    const c = ctx({ "Src/x.md": "x", [`Journal/${YESTERDAY}.md`]: "", "Index.md": `# Days\n\n- [x] [[${YESTERDAY}]] · Journal\n` });
    const plan = planRun(g, c, { kind: "daily" });
    expect(plan.lists[0].items).toEqual([`/v/Journal/${YESTERDAY}.md`, `/v/Journal/${TODAY}.md`]);
    expect(plan.lists[0].content).toContain(`- [x] [[${YESTERDAY}]]`);
  });
  it("a schedule's own list is still written anew", () => {
    const { g } = build({ s: ["notes", { folder: "Src" }], list: ["list", { file: "All", title: "All" }] }, ["s>list"]);
    const plan = planRun(g, ctx({ "Src/x.md": "x", "Gone.md": "", "All.md": "# All\n\n- [ ] [[Gone]]\n" }), { kind: "daily" });
    expect(plan.lists[0].items).toEqual(["/v/Src/x.md"]);
  });
});

describe("a Set field linked after Create note on a save (F1)", () => {
  it("leaves today's note's status as it was typed", () => {
    // Linked as a fresh card, then filled in — as on the canvas.
    const linked = build({ v: ["saved"], mk: ["newNote", { folder: "Journal", name: "{{date}}" }], set: ["setField"] }, ["v>mk", "mk>set"]);
    let g = linked.g;
    for (const [k, v] of Object.entries({ field: "status", value: "open", where: "yaml" })) g = setParam(g, linked.id.set, k, v);
    const c = ctx({ "Other/x.md": "x", [`Journal/${TODAY}.md`]: "---\nstatus: done\n---\nmy day\n" });
    expect(planRun(g, c, { kind: "save", path: "/v/Other/x.md" }).edits).toEqual([]);
  });
});

describe("Rename to a name that comes out the same for several notes (SA-3)", () => {
  it("{{date}} for three notes: one is renamed, the other two are said, not counted", () => {
    const { g, id } = build({ s: ["notes", { folder: "Inbox" }], r: ["rename", { name: "{{date}}" }] }, ["s>r"]);
    const plan = planRun(g, ctx({ "Inbox/a.md": "x", "Inbox/b.md": "x", "Inbox/c.md": "x" }), { kind: "daily" });
    expect(plan.renames.map((r) => [r.path, r.name])).toEqual([["/v/Inbox/a.md", TODAY]]);
    expect(plan.clashes[id.r].map((x) => x.path)).toEqual(["/v/Inbox/b.md", "/v/Inbox/c.md"]);
    expect(plan.done[id.r]).toEqual(["/v/Inbox/a.md"]);
  });
  it("a name a note has already (in any case): left alone and said", () => {
    const { g, id } = build({ v: ["saved"], r: ["rename", { name: "{{created}}" }] }, ["v>r"]);
    const c = { ...ctx({ [`${TODAY}.md`]: "there", "b.md": "x" }), createdAt: new Map([["/v/b.md", NOW]]) };
    const plan = planRun(g, c, { kind: "save", path: "/v/b.md" });
    expect(plan.renames).toEqual([]);
    expect(plan.clashes[id.r]).toEqual([{ path: "/v/b.md", name: TODAY }]);
  });
});

describe("First N on a save or ⌘P ranks the note among the rest (SF2, MI-5)", () => {
  const notes = { "old1.md": "x", "old2.md": "x", "mid.md": "x", "new.md": "x" };
  const made = new Map([["/v/old1.md", NOW - 300 * DAY], ["/v/old2.md", NOW - 200 * DAY], ["/v/mid.md", NOW - 100 * DAY], ["/v/new.md", NOW]]);
  const c = (extra: Record<string, string> = {}) => ({ ...ctx({ ...notes, ...extra }), createdAt: made });
  it("“the 2 oldest → Archive”: saving the newest moves nothing; Run now moves the two oldest", () => {
    const { g } = build({ v: ["saved"], f: ["limit", { sort: "created", order: "asc", n: 2 }], m: ["move", { folder: "Archive" }] }, ["v>f", "f.yes>m"]);
    expect(planRun(g, c(), { kind: "save", path: "/v/new.md" }).moves).toEqual([]);
    expect(planRun(g, c(), { kind: "save", path: "/v/old1.md" }).moves.map((m) => m.path)).toEqual(["/v/old1.md"]);
    expect(planRun(g, c(), { kind: "manual" }).moves.map((m) => m.path)).toEqual(["/v/old1.md", "/v/old2.md"]);
    // From ⌘P: its folder is the pool.
    const cmd = build({ k: ["command"], f: ["limit", { sort: "created", order: "asc", n: 1 }], m: ["move", { folder: "Archive" }] }, ["k>f", "f.yes>m"]).g;
    expect(planRun(cmd, c(), { kind: "command", path: "/v/new.md" }).moves).toEqual([]);
  });
  it("“keep the 3 newest, no → Archive”: saving the oldest archives it", () => {
    const { g } = build({ v: ["saved"], f: ["limit", { sort: "created", order: "desc", n: 3 }], m: ["move", { folder: "Archive" }] }, ["v>f", "f.no>m"]);
    expect(planRun(g, c(), { kind: "save", path: "/v/old1.md" }).moves.map((m) => m.path)).toEqual(["/v/old1.md"]);
    expect(planRun(g, c(), { kind: "save", path: "/v/mid.md" }).moves).toEqual([]);
  });
  it("“the 2 newest → List”: a save doesn't grow it past 2", () => {
    const { g } = build({ v: ["saved"], f: ["limit", { sort: "created", order: "desc", n: 2 }], l: ["list", { file: "Recent", title: "Recent" }] }, ["v>f", "f.yes>l"]);
    const list = "# Recent\n\n- [ ] [[mid]]\n- [x] [[new]]\n";
    for (const saved of ["old1", "new"]) {
      const plan = planRun(g, c({ "Recent.md": list }), { kind: "save", path: `/v/${saved}.md` });
      expect(plan.lists[0].items).toEqual(["/v/new.md", "/v/mid.md"]);
      expect(plan.lists[0].content).toBe(list);
    }
  });
});

describe("Ticked links → List: unticked, a note leaves the list on the save (SA-6)", () => {
  it("takes b off when its tick is taken off", () => {
    const { g } = build({ c: ["checked", { file: "Todo" }], l: ["list", { file: "Done list", title: "Done" }] }, ["c>l"]);
    const files = { "a.md": "", "b.md": "", "Todo.md": "- [x] [[a]]\n- [ ] [[b]]\n", "Done list.md": "# Done\n\n- [ ] [[a]]\n- [ ] [[b]]\n" };
    expect(planRun(g, ctx(files), { kind: "save", path: "/v/Todo.md" }).lists[0].items).toEqual(["/v/a.md"]);
  });
});

describe("Ticked links of a note → No links to it (SF5)", () => {
  it("that note's own ticks don't count: a note nothing else links to goes to “yes”", () => {
    const { g, id } = build({ c: ["checked", { file: "Todo" }], o: ["orphan"], m: ["move", { folder: "Archive" }] }, ["c>o", "o.yes>m"]);
    const files = { "P.md": "", "Q.md": "", "Todo.md": "- [x] [[P]]\n- [x] [[Q]]\n", "Hub.md": "[[Q]]" };
    const plan = planRun(g, ctx(files), { kind: "save", path: "/v/Todo.md" });
    expect(plan.flows[id.o]).toEqual({ yes: ["/v/P.md"], no: ["/v/Q.md"] });
    expect(plan.moves.map((m) => m.path)).toEqual(["/v/P.md"]);
  });
  it("another chain's “No links to it” still counts that note's links", () => {
    const { g, id } = build({ c: ["checked", { file: "Todo" }], m: ["move", { folder: "Done" }], s: ["notes"], o: ["orphan"] }, ["c>m", "s>o"]);
    const plan = planRun(g, ctx({ "P.md": "", "Todo.md": "- [ ] [[P]]\n" }), { kind: "daily" });
    expect(plan.flows[id.o].no).toContain("/v/P.md");
  });
});

describe("AI and a note with nothing to rework (F6)", () => {
  it("an empty note just made isn't sent; one Add text filled is", () => {
    const empty = build({ s: ["notes"], mk: ["newNote", { folder: "Journal", name: "{{date}}" }], ai: ["ai"] }, ["s>mk", "mk>ai"]);
    expect(planRun(empty.g, ctx({ "a.md": "x" }), { kind: "manual" }).ai).toEqual([]);
    const filled = build({ s: ["notes"], mk: ["newNote", { folder: "Journal", name: "{{date}}" }], ai: ["ai"], add: ["appendText", { text: "Plan" }] }, ["s>mk", "mk>ai", "mk>add"]);
    expect(planRun(filled.g, ctx({ "a.md": "x" }), { kind: "manual" }).ai.map((j) => j.path)).toEqual([`/v/Journal/${TODAY}.md`]);
  });
  it("⌘P on a note that is only YAML: nothing asked", () => {
    const { g } = build({ k: ["command"], ai: ["ai"] }, ["k>ai"]);
    expect(planRun(g, ctx({ "a.md": "---\nx: 1\n---\n" }), { kind: "command", path: "/v/a.md" }).ai).toEqual([]);
    expect(planRun(g, ctx({ "a.md": "---\nx: 1\n---\nText\n" }), { kind: "command", path: "/v/a.md" }).ai).toHaveLength(1);
  });
});

describe("First N by date: a day's notes go by name, A → Z (SF6)", () => {
  it("newest first, all made today: apple first, not zebra", () => {
    const files = { "zebra.md": "", "apple.md": "", "mango.md": "" };
    for (const order of ["desc", "asc"]) {
      const { g, id } = build({ s: ["notes"], f: ["limit", { sort: "changed", order, n: 1 }] }, ["s>f"]);
      expect(planRun(g, ctx(files, { "zebra.md": 0, "apple.md": 0, "mango.md": 0 }), { kind: "daily" }).flows[id.f].yes).toEqual(["/v/apple.md"]);
    }
  });
  it("the days still come first", () => {
    const { g, id } = build({ s: ["notes"], f: ["limit", { sort: "changed", order: "desc", n: 1 }] }, ["s>f"]);
    expect(planRun(g, ctx({ "zebra.md": "", "apple.md": "" }, { "zebra.md": 0, "apple.md": 2 }), { kind: "daily" }).flows[id.f].yes).toEqual(["/v/zebra.md"]);
  });
});

// ── Review of the node fixes, 11.11.2026 ──

describe("Ticked links → List: an open task elsewhere doesn't take a note off (engine-1, engine-2)", () => {
  it("in any note: saving a note with “- [ ] [[A]]” keeps A while another note ticks it", () => {
    const { g } = build({ c: ["checked", { anywhere: true }], l: ["list", { file: "Done", title: "Done" }] }, ["c>l"]);
    const files = { "A.md": "", "Y.md": "- [x] [[A]]\n", "X.md": "- [ ] [[A]]\n", "Done.md": "# Done\n\n- [x] [[A]]\n" };
    const plan = planRun(g, ctx(files), { kind: "save", path: "/v/X.md" });
    expect(plan.lists[0].content).toBe("# Done\n\n- [x] [[A]]\n");
    // Ticked nowhere else: the open task takes it off, as in the note's own list.
    const alone = planRun(g, ctx({ ...files, "Y.md": "" }), { kind: "save", path: "/v/X.md" });
    expect(alone.lists[0].items).toEqual([]);
  });
  it("a list another chain feeds too keeps that chain's notes", () => {
    const { g } = build({
      c: ["checked", { file: "Todo" }], l: ["list", { file: "L", title: "L" }], s: ["saved"], tag: ["tag", { tag: "todo" }],
    }, ["c>l", "s>tag", "tag.yes>l"]);
    const files = { "A.md": "", "B.md": "#todo", "Todo.md": "- [x] [[A]]\n- [ ] [[B]]\n", "L.md": "# L\n\n- [ ] [[A]]\n- [x] [[B]]\n" };
    expect(planRun(g, ctx(files), { kind: "save", path: "/v/Todo.md" }).lists[0].content).toBe("# L\n\n- [ ] [[A]]\n- [x] [[B]]\n");
    const sched = build({ c: ["checked", { file: "Todo" }], l: ["list", { file: "L", title: "L" }], n: ["notes", { folder: "P" }] }, ["c>l", "n>l"]).g;
    const q = { "P/q.md": "", "Todo.md": "- [ ] [[q]]\n", "L.md": "# L\n\n- [x] [[q]] · P\n" };
    expect(planRun(sched, ctx(q), { kind: "save", path: "/v/Todo.md" }).lists[0].items).toEqual(["/v/P/q.md"]);
  });
});

describe("a list a waiting or held block leads to isn't written (engine-3, runtime-1)", () => {
  const unread: Partial<RunContext> = { changedAt: new Map(), createdAt: new Map(), datesReady: false };
  it("a save into a list First N feeds too, before the dates are read: left as it is", () => {
    const { g } = build({
      v: ["saved", { folder: "Inbox" }], tag: ["tag", { tag: "todo" }], l: ["list", { file: "L", title: "L" }],
      n: ["notes", { folder: "Projects" }], f: ["limit", { sort: "changed", order: "desc", n: 5 }],
    }, ["v>tag", "tag.yes>l", "n>f", "f.yes>l"]);
    const files = { "Inbox/x.md": "#todo", "Projects/p1.md": "", "Projects/p2.md": "", "L.md": "# L\n\n- [ ] [[x]] · Inbox\n- [x] [[p1]] · Projects\n- [ ] [[p2]] · Projects\n" };
    expect(planRun(g, { ...ctx(files), ...unread }, { kind: "save", path: "/v/Inbox/x.md" }).lists).toEqual([]);
    const read = planRun(g, ctx(files, { "Projects/p1.md": 1, "Projects/p2.md": 2 }), { kind: "save", path: "/v/Inbox/x.md" });
    expect(read.lists[0].content).toBe(files["L.md"]);
  });
  it("First N or Date beside a Tag into one list, the dates unread: on a save and on Run now, left as it is", () => {
    const top = build({
      s: ["saved", { folder: "P" }], f: ["limit", { sort: "changed", order: "desc", n: 2 }], tag: ["tag", { tag: "pinned" }], l: ["list", { file: "Top", title: "Top" }],
    }, ["s>f", "f.yes>l", "s>tag", "tag.yes>l"]).g;
    const files = { "P/a.md": "", "P/b.md": "", "P/pin.md": "#pinned", "Top.md": "# Top\n\n- [x] [[a]] · P\n- [ ] [[b]] · P\n- [ ] [[pin]] · P\n" };
    expect(planRun(top, { ...ctx(files), ...unread }, { kind: "save", path: "/v/P/pin.md" }).lists).toEqual([]);
    const recent = build({
      n: ["notes", { folder: "P" }], d: ["date", { which: "changed", op: "newer", days: 7 }], tag: ["tag", { tag: "pinned" }], l: ["list", { file: "Top", title: "Top" }],
    }, ["n>d", "d.yes>l", "n>tag", "tag.yes>l"]).g;
    expect(planRun(recent, { ...ctx(files), ...unread }, { kind: "manual" }).lists).toEqual([]);
  });
  it("Run now on a graph not on here: a pattern branch beside a plain one leaves their list as it is", () => {
    const { g } = build({
      n: ["notes"], re: ["text", { op: "regex", value: "^p" }], tag: ["tag", { tag: "pinned" }], l: ["list", { file: "L", title: "L" }],
    }, ["n>re", "re.yes>l", "n>tag", "tag.yes>l"]);
    const plan = planRun(g, { ...ctx({ "p1.md": "", "x.md": "#pinned", "L.md": "# L\n\n- [x] [[p1]]\n" }), approved: false }, { kind: "manual" });
    expect(plan.lists).toEqual([]);
  });
});

describe("Made today → First N → List keeps yesterday's on a save (engine-4)", () => {
  it("saving today's note adds it; yesterday's items and ticks stay", () => {
    const { g } = build({ s: ["created"], f: ["limit", { sort: "created", order: "desc", n: 3 }], l: ["list", { file: "New", title: "New" }] }, ["s>f", "f.yes>l"]);
    const c = { ...ctx({ "a.md": "", "b.md": "", "c.md": "", "New.md": "# New\n\n- [x] [[a]]\n- [ ] [[b]]\n" }), createdAt: new Map([["/v/a.md", NOW - DAY], ["/v/b.md", NOW - DAY], ["/v/c.md", NOW]]) };
    expect(planRun(g, c, { kind: "save", path: "/v/c.md" }).lists[0].content).toBe("# New\n\n- [x] [[a]]\n- [ ] [[b]]\n- [ ] [[c]]\n");
  });
});

describe("Create note one per note and the companions there before the journal (engine-6)", () => {
  const { g, id } = build({ s: ["saved", { folder: "Notes" }], mk: ["newNote", { folder: "Notes", name: "{{name}} summary" }] }, ["s>mk"]);
  const files = { "Notes/Idea.md": "x", "Notes/Idea summary.md": "typed" };
  it("saving Idea keeps its summary in the journal; saving the summary then makes nothing", () => {
    const first = planRun(g, ctx(files), { kind: "save", path: "/v/Notes/Idea.md" });
    expect(first.creates).toEqual([]);
    expect(first.done[id.mk]).toEqual(["/v/Notes/Idea summary.md"]);
    const done = new Map([[id.mk, new Set(first.done[id.mk])]]);
    expect(planRun(g, { ...ctx(files), done }, { kind: "save", path: "/v/Notes/Idea summary.md" }).creates).toEqual([]);
    // Kept already: nothing to write again.
    expect(planRun(g, { ...ctx(files), done }, { kind: "save", path: "/v/Notes/Idea.md" }).done[id.mk]).toBeUndefined();
  });
  it("Idea and its summary on one schedule run: no “summary summary”", () => {
    const daily = build({ s: ["notes", { folder: "Notes" }], mk: ["newNote", { folder: "Notes", name: "{{name}} summary" }] }, ["s>mk"]);
    expect(planRun(daily.g, ctx(files), { kind: "daily" }).creates).toEqual([]);
  });
});

describe("a list or log note typed in another case than the disk's (engine-7)", () => {
  it("is the note on the disk: not moved away with the notes it logs", () => {
    const { g } = build({ s: ["notes", { folder: "Work" }], m: ["move", { folder: "Archive" }], log: ["append", { file: "work/moved log", line: "- {{link}}" }] }, ["s>m", "s>log"]);
    const plan = planRun(g, ctx({ "Work/a.md": "x", "Work/Moved log.md": "- [[z]]\n" }), { kind: "daily" });
    expect(plan.moves.map((m) => m.path)).toEqual(["/v/Work/a.md"]);
    expect(plan.edits.map((e) => [e.path, e.exists])).toEqual([["/v/Work/Moved log.md", true]]);
  });
});

describe("Ticked links of “Review/{{date}}” (engine-8)", () => {
  it("reads today's review note", () => {
    const { g } = build({ c: ["checked", { file: "Review/{{date}}" }], m: ["move", { folder: "Archive" }] }, ["c>m"]);
    const plan = planRun(g, ctx({ "a.md": "", [`Review/${TODAY}.md`]: "- [x] [[a]]\n" }), { kind: "save", path: `/v/Review/${TODAY}.md` });
    expect(plan.moves.map((m) => m.path)).toEqual(["/v/a.md"]);
  });
});

describe("{{time}} in the note a block writes (engine-9)", () => {
  it("comes without the “:” Windows takes in no file name — as Create note makes it", () => {
    const { g } = build({ s: ["saved"], log: ["append", { file: "Log/{{date}} {{time}}", line: "- {{link}}" }] }, ["s>log"]);
    const path = planRun(g, ctx({ "a.md": "x" }), { kind: "save", path: "/v/a.md" }).edits[0].path;
    expect(path).toMatch(new RegExp(`^/v/Log/${TODAY} \\d{4}\\.md$`));
  });
});

describe("Run now's pool for First N on a save (runtime-8)", () => {
  it("is what reaches each block, the actions not planned", () => {
    const { g, id } = build({ s: ["notes"], f: ["limit", { sort: "name", order: "asc", n: 1 }], set: ["setField", { field: "x", value: "y" }] }, ["s>f", "f.no>set"]);
    const plan = planRun(g, ctx({ "a.md": "", "b.md": "" }), { kind: "manual" }, { inputsOnly: true });
    expect(plan.inputs[id.set]).toEqual(["/v/b.md"]);
    expect(plan.edits).toEqual([]);
  });
});

describe("waitsForDates — which schedule waits for the dates (runtime-4)", () => {
  it("one into Create note alone doesn't; one into Untouched does", () => {
    const { g, id } = build({
      a: ["notes", { time: "07:00" }], mk: ["newNote", { folder: "Daily", name: "{{date}}" }],
      b: ["notes", { time: "20:00" }], st: ["stale"], m: ["move", { folder: "Archive" }],
    }, ["a>mk", "b>st", "st.yes>m"]);
    expect(waitsForDates(g, id.a)).toBe(false);
    expect(waitsForDates(g, id.b)).toBe(true);
  });
});

describe("Untouched replaced with Date (upgradeNode)", () => {
  it("sends the same notes the same way — one the journal hasn't got to neither side", () => {
    const { g, id } = build({ s: ["notes", { folder: "Notes" }], d: ["stale", { days: 60 }], m: ["move", { folder: "_trash" }] }, ["s>d", "d.yes>m"]);
    const files = { "Notes/old.md": "x", "Notes/edge.md": "x", "Notes/fresh.md": "x", "Notes/unknown.md": "x" };
    const c = { ...ctx(files, { "Notes/old.md": 90, "Notes/edge.md": 60, "Notes/fresh.md": 52 }), datesReady: true };
    const before = planRun(g, c, { kind: "daily" });
    const after = planRun(upgradeNodes(g, [id.d]), c, { kind: "daily" });
    expect(before.flows[id.d]).toEqual({ yes: ["/v/Notes/edge.md", "/v/Notes/old.md"], no: ["/v/Notes/fresh.md"] });
    expect(after.flows[id.d]).toEqual(before.flows[id.d]);
    expect(after.moves).toEqual(before.moves);
  });
});
