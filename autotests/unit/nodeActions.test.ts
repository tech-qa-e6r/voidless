import { describe, it, expect } from "vitest";
import { applyEditOp, applyEditOps, hasTag, inlineTags, setTextField, templateFields, yamlScalar, yamlTags } from "../../alt-text-editor/src/automation/nodeEdits";
import {
  forgetInAutomationJournal, markDone, markRan, mergeAutomationJournals, parseAutomationJournal, remapAutomationJournal,
  redoInAutomationJournal, serializeAutomationJournal,
} from "../../alt-text-editor/src/automation/automationJournal";
import { dueScheduleNodes, filledTags, isAutomationList, planRun, ranMinute, renderTable, selfFeeding, unknownVars, type RunContext } from "../../alt-text-editor/src/automation/nodeRun";
import { fieldText } from "../../alt-text-editor/src/automation/nodeNotes";
import { linkedNotes, taskCounts, wordCount } from "../../alt-text-editor/src/automation/nodeNotes";
import { addGraph, addNode, connect, emptyGraph, inboxExample, setParam, type NodeGraph, type NodeKind, type ParamValue } from "../../alt-text-editor/src/automation/nodeGraph";
import { buildWeekList, formatDate } from "../../alt-text-editor/src/templateFields";
import { getFmEnd } from "../../alt-text-editor/src/editorUtils";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 9, 19, 12, 0).getTime(); // Mon 19 Oct 2026, noon

/** source → (filter yes →)? action, with params. */
function chain(source: NodeKind, steps: [NodeKind, Record<string, ParamValue>][], sourceParams: Record<string, ParamValue> = {}): { g: NodeGraph; ids: string[] } {
  let g = emptyGraph();
  const src = addNode(g, source, 0, 0); g = src.graph;
  for (const [k, v] of Object.entries(sourceParams)) g = setParam(g, src.id, k, v);
  const ids = [src.id];
  for (const [kind, params] of steps) {
    const made = addNode(g, kind, 0, 0); g = made.graph;
    for (const [k, v] of Object.entries(params)) g = setParam(g, made.id, k, v);
    const prev = ids[ids.length - 1];
    const port = g.nodes.find((n) => n.id === prev)!.kind === source ? "out" : "yes";
    g = connect(g, prev, port, made.id)!;
    ids.push(made.id);
  }
  return { g, ids };
}

const ctxOf = (notes: Record<string, string>, extra: Partial<RunContext> = {}): RunContext => ({
  vaultPath: "/v",
  contents: new Map(Object.entries(notes).map(([k, v]) => [`/v/${k}`, v])),
  now: NOW,
  ...extra,
});

describe("Set field “if empty”", () => {
  const op = (inText: boolean) => ({ op: "field" as const, key: "status", value: "inbox", inText, ifEmpty: true });
  it("in YAML: fills a missing or empty field, leaves a value that's there", () => {
    expect(applyEditOp("---\ntitle: a\n---\nx\n", op(false))).toContain("status: inbox");
    expect(applyEditOp("---\nstatus:\n---\nx\n", op(false))).toContain("status: inbox");
    const done = "---\nStatus: done\n---\nx\n";
    expect(applyEditOp(done, op(false))).toBe(done);
  });
  it("as a line: the same", () => {
    expect(applyEditOp("x\n", op(true))).toBe("x\nstatus: inbox\n");
    expect(applyEditOp("x\nstatus:\n", op(true))).toBe("x\nstatus: inbox\n");
    expect(applyEditOp("x\nstatus: done\n", op(true))).toBe("x\nstatus: done\n");
  });
  it("the new-notes example keeps a status changed by hand", () => {
    const g = inboxExample();
    const set = g.nodes.find((n) => n.kind === "setField")!;
    const fresh = setParam(g, set.id, "field", "status");
    const today = new Date(NOW).setHours(0, 0, 0, 0);
    const c = ctxOf({ "a.md": "---\nstatus: done\n---\n" }, { createdAt: new Map([["/v/a.md", today]]) });
    expect(planRun(fresh, c, { kind: "save", path: "/v/a.md" }).edits).toEqual([]);
  });
});

describe("Add a line without a line", () => {
  it("writes nothing and marks nothing done", () => {
    const { g, ids } = chain("saved", [["append", { file: "Log", line: "  " }]]);
    const plan = planRun(g, ctxOf({ "Log.md": "", "a.md": "" }), { kind: "manual" });
    expect(plan.edits).toEqual([]);
    expect(plan.done[ids[1]]).toBeUndefined();
  });
});

describe("“Journal/{{date}}” as the note a block writes (F4)", () => {
  it("Log a line goes into today's note, not one named “{{date}}”", () => {
    const { g } = chain("saved", [["append", { file: "Journal/{{date}}", line: "- {{link}}" }]]);
    const plan = planRun(g, ctxOf({ "Work/Idea.md": "x" }), { kind: "save", path: "/v/Work/Idea.md" });
    expect(plan.edits.map((e) => [e.path, e.after])).toEqual([["/v/Journal/2026-10-19.md", "- [[Idea]]\n"]]);
  });
  it("a list too — and today's log note isn't handed on by the source", () => {
    const { g } = chain("notes", [["list", { file: "Lists/{{date}}", title: "Today" }]]);
    const plan = planRun(g, ctxOf({ "a.md": "x", "Lists/2026-10-19.md": "" }), { kind: "daily" });
    expect(plan.lists.map((l) => [l.path, l.items])).toEqual([["/v/Lists/2026-10-19.md", ["/v/a.md"]]]);
  });
});

describe("a field as a line of the text", () => {
  const YAML = "---\nStatus: Done\n---\n";
  it("goes at the end, below the YAML, which stays as it is", () => {
    expect(setTextField(YAML, "checked", "2026-10-21")).toBe(`${YAML}checked: 2026-10-21\n`);
    expect(setTextField("", "checked", "x")).toBe("checked: x\n");
    expect(setTextField("text", "checked", "x")).toBe("text\nchecked: x\n");
  });
  it("a new value replaces the line in place — no new line on every save", () => {
    const once = setTextField(`${YAML}note\nChecked: 2026-10-20\nmore\n`, "checked", "2026-10-21");
    expect(once).toBe(`${YAML}note\nchecked: 2026-10-21\nmore\n`);
    expect(setTextField(once, "checked", "2026-10-21")).toBe(once);
  });
  it("remove takes the line out; lines in code blocks aren't fields", () => {
    expect(setTextField(`${YAML}a\nchecked: x\nb\n`, "checked", "", true)).toBe(`${YAML}a\nb\n`);
    const code = "```\nchecked: 1\n```\n";
    expect(setTextField(code, "checked", "2")).toBe(`${code}checked: 2\n`);
    expect(setTextField(YAML, "checked", "", true)).toBe(YAML);
  });
});

describe("note edits", () => {
  it("a field: set in the note's own spelling, left alone when it already says so, removed on clear", () => {
    const note = "---\nStatus: todo\n---\nBody\n";
    const set = applyEditOp(note, { op: "field", key: "status", value: "done" });
    expect(set).toBe("---\nStatus: done\n---\nBody\n");
    expect(applyEditOp(set, { op: "field", key: "status", value: "done" })).toBe(set);
    expect(applyEditOp(set, { op: "field", key: "STATUS", value: "", clear: true })).toBe("Body\n");
    expect(applyEditOp("Body\n", { op: "field", key: "status", value: "x" })).toBe("---\nstatus: x\n---\nBody\n");
  });

  it("tags: added once, taken off, a block list kept as a list", () => {
    const note = "---\ntags:\n  - a\n---\n";
    const added = applyEditOp(note, { op: "tag", tag: "#b" });
    expect(yamlTags(added)).toEqual(["a", "b"]);
    expect(applyEditOp(added, { op: "tag", tag: "B" })).toBe(added);
    expect(yamlTags(applyEditOp(added, { op: "tag", tag: "a", remove: true }))).toEqual(["b"]);
  });

  it("a line goes at the end once; template fields fill only what's missing", () => {
    const once = applyEditOps("text", [{ op: "line", text: "- [[a]]" }, { op: "line", text: "- [[a]]" }]);
    expect(once).toBe("text\n- [[a]]\n");
    const tpl = templateFields("---\nstatus: new\ntags: [x, y]\n_fileName: z\n---\n");
    expect(tpl).toEqual([{ key: "status", lines: ["status: new"] }, { key: "tags", lines: ["tags: [x, y]"] }]);
    expect(applyEditOp("---\nstatus: old\n---\n", { op: "fields", fields: tpl })).toBe("---\nstatus: old\ntags: [x, y]\n---\n");
    // Values YAML can't hold bare keep their quotes: a link, a " #", a leading #.
    const quoted = templateFields('---\nup: "[[Home]]"\nsummary: "Re: budget #2"\nstatus: "#todo"\nrel: ["[[A]]", b]\n---\n');
    expect(quoted.map((f) => f.lines)).toEqual([['up: "[[Home]]"'], ['summary: "Re: budget #2"'], ['status: "#todo"'], ['rel: ["[[A]]", b]']]);
    const filledIn = applyEditOp("x\n", { op: "fields", fields: quoted });
    expect([fieldText(filledIn, "up"), fieldText(filledIn, "summary"), fieldText(filledIn, "status")]).toEqual(["[[Home]]", "Re: budget #2", "#todo"]);
  });

  it("tags in the text: #tag, not a heading, a link, code or a number", () => {
    expect(inlineTags("# Title\nsee #work/home and [[#x]] `#code` #123 (#idea)")).toEqual(["work/home", "idea"]);
    expect(hasTag("note #work/home", "work")).toBe(true);
    expect(hasTag("---\ntags: [Project]\n---\n", "project")).toBe(true);
    expect(hasTag("note #workshop", "work")).toBe(false);
  });
});

describe("automation journal", () => {
  it("reads junk as nothing, merges both computers' memory", () => {
    expect(parseAutomationJournal("{oops")).toEqual({});
    const a = markDone(markRan({}, "g.node", "n1", "2026-10-18"), "g.node", "n2", ["a.md"]);
    const b = markDone(markRan({}, "g.node", "n1", "2026-10-19"), "g.node", "n2", ["b.md"]);
    const m = mergeAutomationJournals(a, b);
    expect(m["g.node"].ran).toEqual({ n1: "2026-10-19" });
    expect(m["g.node"].done!.n2.sort()).toEqual(["a.md", "b.md"]);
    expect(parseAutomationJournal(JSON.stringify(m))).toEqual(m);
  });

  it("a schedule's day stays a plain day, the minute it ran apart — an older build reads it as today (runtime-2)", () => {
    const j = markRan({}, "g.node", "n1", "2026-11-11", "09:00");
    const text = serializeAutomationJournal(j);
    const disk = JSON.parse(text) as Record<string, { ran: Record<string, string> }>;
    expect(disk["g.node"].ran).toEqual({ n1: "2026-11-11" });
    // As a build from before 10.11 decides (`ran[n] !== today`): not due again.
    expect(disk["g.node"].ran.n1 !== "2026-11-11").toBe(false);
    expect(parseAutomationJournal(text)["g.node"]).toEqual({ ran: { n1: "2026-11-11" }, ranTime: { n1: "09:00" } });
    // What builds of 10.11 wrote reads the same, split.
    expect(parseAutomationJournal(JSON.stringify({ "g.node": { ran: { n1: "2026-11-11 22:52" } } }))["g.node"])
      .toEqual({ ran: { n1: "2026-11-11" }, ranTime: { n1: "22:52" } });
  });

  it("merging: the later day with its time; the same day, the later time; an older build's write takes none away", () => {
    const at = (day: string, time?: string) => markRan({}, "g.node", "n1", day, time);
    const merged = (a: ReturnType<typeof at>, b: ReturnType<typeof at>) => {
      const g = mergeAutomationJournals(a, b)["g.node"];
      return { ran: g.ran, ranTime: g.ranTime };
    };
    expect(merged(at("2026-11-10", "23:00"), at("2026-11-11", "09:00"))).toEqual({ ran: { n1: "2026-11-11" }, ranTime: { n1: "09:00" } });
    expect(merged(at("2026-11-11", "09:00"), at("2026-11-10", "23:00"))).toEqual({ ran: { n1: "2026-11-11" }, ranTime: { n1: "09:00" } });
    expect(merged(at("2026-11-11", "09:00"), at("2026-11-11", "10:30")).ranTime).toEqual({ n1: "10:30" });
    expect(merged(at("2026-11-11", "10:30"), at("2026-11-11")).ranTime).toEqual({ n1: "10:30" });
    // A later day without a time (an older build ran it): no time from the day before.
    expect(merged(at("2026-11-10", "23:00"), at("2026-11-11"))).toEqual({ ran: { n1: "2026-11-11" }, ranTime: undefined });
  });

  it("a schedule that ran late is due again only once set later than when it ran (runtime-3)", () => {
    let g = emptyGraph();
    const n = addNode(g, "notes", 0, 0); g = setParam(n.graph, n.id, "time", "09:00");
    // Set for 09:00, it ran at 12:00 (the app was closed): 12:00 is kept.
    const ranAt = ranMinute(g, n.id, new Date(2026, 10, 11, 12, 0));
    expect(ranAt).toBe("12:00");
    const j = markRan({}, "g.node", n.id, "2026-11-11", ranAt)["g.node"];
    const moved = (time: string, h: number, m: number) => dueScheduleNodes(setParam(g, n.id, "time", time), j.ran, new Date(2026, 10, 11, h, m), j.ranTime);
    expect(moved("10:00", 12, 30)).toEqual([]); // set between: no second run at once
    expect(moved("13:00", 13, 0)).toEqual([n.id]); // set later: it runs then
    // Ran today, no minute kept (an older build wrote it): not again today.
    expect(dueScheduleNodes(setParam(g, n.id, "time", "13:00"), { [n.id]: "2026-11-11" }, new Date(2026, 10, 11, 13, 0), {})).toEqual([]);
    // Set to no time in particular: no minute to keep.
    expect(ranMinute(setParam(g, n.id, "time", ""), n.id, new Date(2026, 10, 11, 12, 0))).toBeUndefined();
  });

  it("a move carries what was done along, folders too", () => {
    const j = markDone({}, "Auto/g.node", "n2", ["Inbox/a.md", "Inboxes/b.md"]);
    const moved = remapAutomationJournal(j, "Inbox", "Archive");
    expect(moved["Auto/g.node"].done!.n2).toEqual(["Archive/a.md", "Inboxes/b.md"]);
    expect(Object.keys(remapAutomationJournal(j, "Auto/g.node", "Auto/h.node"))).toEqual(["Auto/h.node"]);
  });

  it("a deleted note or folder is forgotten — a new note under that name is new", () => {
    const j = markDone({}, "Auto/g.node", "n2", ["Inbox/a.md", "Inboxes/b.md", "c.md"], 1);
    expect(forgetInAutomationJournal(j, ["Inbox"], 2)["Auto/g.node"].done!.n2).toEqual(["Inboxes/b.md", "c.md"]);
    expect(forgetInAutomationJournal(j, ["c.md"], 2)["Auto/g.node"].done!.n2).toEqual(["Inbox/a.md", "Inboxes/b.md"]);
  });

  describe("a deletion on two computers", () => {
    const G = "Auto/g.node";
    const DAY = 24 * 60 * 60 * 1000;
    // Both computers: n2 did a.md and b.md. A deletes a.md at t=10.
    const before = markDone({}, G, "n2", ["a.md", "b.md"], 1);
    const onA = forgetInAutomationJournal(before, ["a.md"], 10);

    it("the other computer's older copy doesn't bring the deleted note's done back", () => {
      const merged = mergeAutomationJournals(onA, before);
      expect(merged[G].done!.n2).toEqual(["b.md"]);
      expect(mergeAutomationJournals(before, onA)[G].done!.n2).toEqual(["b.md"]);
      expect(parseAutomationJournal(serializeAutomationJournal(merged))).toEqual(merged);
    });

    it("a new a.md done later stays done, whichever copy is older", () => {
      const newA = markDone(onA, G, "n2", ["a.md"], 20);
      const staleB = mergeAutomationJournals(onA, before); // B saw the deletion, not the new note
      expect(mergeAutomationJournals(staleB, newA)[G].done!.n2.sort()).toEqual(["a.md", "b.md"]);
      expect(mergeAutomationJournals(newA, staleB)[G].done!.n2.sort()).toEqual(["a.md", "b.md"]);
    });

    it("the new note done by one node isn't done for another", () => {
      const both = markDone(markDone({}, G, "n2", ["a.md"], 1), G, "n3", ["a.md"], 1);
      const gone = forgetInAutomationJournal(both, ["a.md"], 10);
      const newA = markDone(gone, G, "n2", ["a.md"], 20);
      const merged = mergeAutomationJournals(newA, both);
      expect(merged[G].done!.n2).toEqual(["a.md"]);
      expect(merged[G].done!.n3).toEqual([]);
    });

    it("a note moved onto a deleted name keeps its done", () => {
      const j = forgetInAutomationJournal(markDone({}, G, "n2", ["a.md", "b.md"], 1), ["a.md"], 10);
      const moved = remapAutomationJournal(j, "b.md", "a.md", 20);
      expect(mergeAutomationJournals(moved, before)[G].done!.n2).toEqual(["a.md"]);
    });

    it("again: one node may do a note once more, on both computers; the others keep theirs", () => {
      const both = markDone(markDone({}, G, "n2", ["a.md", "b.md"], 1), G, "n3", ["a.md"], 1);
      const redone = redoInAutomationJournal(both, G, "n2", ["a.md"], 10);
      const merged = mergeAutomationJournals(redone, both);
      expect(merged[G].done!.n2).toEqual(["b.md"]);
      expect(merged[G].done!.n3).toEqual(["a.md"]);
      // Done again later: stays done.
      expect(mergeAutomationJournals(markDone(redone, G, "n2", ["a.md"], 20), both)[G].done!.n2.sort()).toEqual(["a.md", "b.md"]);
    });

    it("deletions are dropped after 90 days", () => {
      const later = markDone(onA, G, "n5", ["x.md"], 10 + 91 * DAY);
      expect(later[G].gone).toBeUndefined();
    });
  });
});

describe("schedule", () => {
  it("due on its days after its time, once a day", () => {
    let g = emptyGraph();
    const any = addNode(g, "notes", 0, 0); g = any.graph;
    const late = addNode(g, "notes", 0, 0); g = setParam(late.graph, late.id, "time", "18:00");
    const fri = addNode(g, "notes", 0, 0); g = setParam(fri.graph, fri.id, "days", ["fr"]);
    const monday = new Date(NOW);
    expect(dueScheduleNodes(g, undefined, monday)).toEqual([any.id]);
    expect(dueScheduleNodes(g, { [any.id]: "2026-10-19" }, monday)).toEqual([]);
    expect(dueScheduleNodes(g, undefined, new Date(2026, 9, 19, 18, 1))).toEqual([any.id, late.id]);
    expect(dueScheduleNodes(g, undefined, new Date(2026, 9, 23, 9, 0))).toEqual([any.id, fri.id]);
  });
});

describe("planRun: actions", () => {
  it("Set field in YAML: one edit per note, nothing for a note that already has it", () => {
    const { g } = chain("saved", [["setField", { field: "status", value: "done", where: "yaml" }]]);
    const plan = planRun(g, ctxOf({ "a.md": "x", "b.md": "---\nstatus: done\n---\n" }), { kind: "manual" });
    expect(plan.edits.map((e) => [e.path, e.after])).toEqual([["/v/a.md", "---\nstatus: done\n---\nx"]]);
  });

  it("Set field as a line: at the end of the note, one line however often it runs; YAML stays", () => {
    const { g } = chain("saved", [["setField", { field: "checked", value: "2026-10-21" }]]);
    const plan = planRun(g, ctxOf({ "a.md": "---\nStatus: Done\n---\nbody\n", "b.md": "x\nchecked: 2026-10-21\n" }), { kind: "manual" });
    expect(plan.edits.map((e) => [e.path, e.after])).toEqual([["/v/a.md", "---\nStatus: Done\n---\nbody\nchecked: 2026-10-21\n"]]);
  });

  it("the Trash wins over a move and an edit of the same note", () => {
    let { g, ids } = chain("saved", [["trash", {}]]);
    const move = addNode(g, "move", 0, 0); g = setParam(move.graph, move.id, "folder", "Archive");
    g = connect(g, ids[0], "out", move.id)!;
    const set = addNode(g, "setField", 0, 0); g = setParam(set.graph, set.id, "field", "x");
    g = connect(g, ids[0], "out", set.id)!;
    const plan = planRun(g, ctxOf({ "a.md": "x" }), { kind: "manual" });
    expect(plan.trash.map((t) => t.path)).toEqual(["/v/a.md"]);
    expect(plan.moves).toEqual([]);
    expect(plan.edits).toEqual([]);
  });

  it("Rename: by the pattern, once per note; a note without the field waits for it", () => {
    const { g, ids } = chain("saved", [["rename", { name: "{{status}} - {{name}}" }]]);
    const ctx = ctxOf({ "In/a.md": "---\nstatus: idea\n---\n", "In/b.md": "" });
    const plan = planRun(g, ctx, { kind: "manual" });
    expect(plan.renames).toEqual([{ node: ids[1], path: "/v/In/a.md", name: "idea - a" }]);
    expect(plan.done[ids[1]]).toEqual(["/v/In/a.md"]);
    const again = planRun(g, { ...ctx, done: new Map([[ids[1], new Set(["/v/In/a.md"])]]) }, { kind: "manual" });
    expect(again.renames).toEqual([]);
    // b gets its status later: renamed then, not stuck as done.
    const later = planRun(g, { ...ctxOf({ "In/b.md": "---\nstatus: todo\n---\n" }), done: new Map([[ids[1], new Set(["/v/In/a.md"])]]) }, { kind: "manual" });
    expect(later.renames.map((r) => r.name)).toEqual(["todo - b"]);
  });

  it("a once-per-note block says which notes it did before (skipped)", () => {
    const { g, ids } = chain("saved", [["alarm", { days: 1, time: "09:00" }]]);
    const c = { ...ctxOf({ "In/a.md": "", "In/b.md": "" }), done: new Map([[ids[1], new Set(["/v/In/a.md"])]]) };
    const plan = planRun(g, c, { kind: "manual" });
    expect(plan.already[ids[1]]).toEqual(["/v/In/a.md"]);
    expect(plan.done[ids[1]]).toEqual(["/v/In/b.md"]);
  });

  it("Rename: a name that comes out the same isn't marked done", () => {
    const { g, ids } = chain("saved", [["rename", { name: "{{name}}" }]]);
    const plan = planRun(g, ctxOf({ "In/a.md": "" }), { kind: "manual" });
    expect(plan.renames).toEqual([]);
    expect(plan.done[ids[1]]).toBeUndefined();
  });

  it("Add a line: one line per note in the target note, the target itself left out", () => {
    const { g } = chain("saved", [["append", { file: "Log", line: "- {{link}} ({{folder}}) {{date}}" }]]);
    const plan = planRun(g, ctxOf({ "Log.md": "# Log\n", "P/a.md": "" }), { kind: "manual" });
    expect(plan.edits).toHaveLength(1);
    expect(plan.edits[0].path).toBe("/v/Log.md");
    expect(plan.edits[0].after).toBe("# Log\n- [[a]] (P) 2026-10-19\n");
  });

  it("Reminder: a token N days after the run", () => {
    const { g } = chain("saved", [["alarm", { days: 2, time: "9:30" }]]);
    const plan = planRun(g, ctxOf({ "a.md": "Call Bob" }), { kind: "manual" });
    expect(plan.edits[0].after).toBe("Call Bob\n@⏰[2026-10-21 09:30]\n");
  });

  it("Reminder: a time that isn't one (25:00, 9) is the 09:00 the field shows", () => {
    for (const time of ["25:00", "9", ""]) {
      const { g } = chain("saved", [["alarm", { days: 1, time }]]);
      const plan = planRun(g, ctxOf({ "a.md": "x" }), { kind: "manual" });
      expect(plan.edits[0].after).toBe("x\n@⏰[2026-10-20 09:00]\n");
    }
  });

  it("Add a line: a note on its way to the Trash isn't logged", () => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = setParam(src.graph, src.id, "folder", "In");
    const log = addNode(g, "append", 0, 0); g = setParam(log.graph, log.id, "file", "Log");
    const bin = addNode(g, "trash", 0, 0); g = bin.graph;
    g = connect(g, src.id, "out", log.id)!;
    g = connect(g, src.id, "out", bin.id)!;
    const plan = planRun(g, ctxOf({ "Log.md": "# Log\n", "In/a.md": "" }), { kind: "manual" });
    expect(plan.trash.map((x) => x.path)).toEqual(["/v/In/a.md"]);
    expect(plan.edits).toEqual([]);
    expect(plan.done[log.id]).toBeUndefined();
  });

  it("List as a table: a column per field, and the table counts as the node's own list", () => {
    const { g } = chain("saved", [["list", { file: "Board", format: "table", columns: ["status"] }]]);
    const plan = planRun(g, ctxOf({ "P/a.md": "---\nstatus: done\n---\n", "b.md": "" }), { kind: "manual" });
    const text = plan.lists[0].content;
    expect(text).toBe("| | status |\n| --- | --- |\n| [[b]] |  |\n| [[a]] · P | done |\n");
    expect(isAutomationList(text)).toBe(true);
    expect(isAutomationList("| a | b |\n| --- | --- |\n| x | y |")).toBe(false);
    expect(renderTable([], "T", ["x"], new Map(), "/v/L.md", [], "/v")).toBe("# T\n\n");
  });
});

describe("planRun: filters", () => {
  const yesOf = (kind: NodeKind, params: Record<string, ParamValue>, notes: Record<string, string>, extra?: Partial<RunContext>) => {
    const { g, ids } = chain("saved", [[kind, params]]);
    return planRun(g, ctxOf(notes, extra), { kind: "manual" }).flows[ids[1]].yes!.map((p) => p.slice(3));
  };

  it("Tag, Text, Folder", () => {
    const notes = { "a.md": "#work", "P/b.md": "---\ntags: [home]\n---\n", "P/2026-01 c.md": "plain" };
    expect(yesOf("tag", { tag: "work" }, notes)).toEqual(["a.md"]);
    expect(yesOf("text", { where: "name", op: "regex", value: "^\\d{4}-" }, notes, { approved: true })).toEqual(["P/2026-01 c.md"]);
    expect(yesOf("text", { where: "text", op: "contains", value: "PLAIN" }, notes)).toEqual(["P/2026-01 c.md"]);
    expect(yesOf("text", { where: "name", op: "regex", value: "(" }, notes, { approved: true })).toEqual([]);
    expect(yesOf("folder", { folder: "p" }, notes)).toEqual(["P/2026-01 c.md", "P/b.md"]);
  });

  it("Date, Tasks, Words, No links in", () => {
    const notes = { "a.md": "- [x] one\n- [x] two", "b.md": "- [ ] open [[a]]", "c.md": "one two three" };
    const createdAt = new Map([["/v/a.md", NOW - 40 * DAY], ["/v/b.md", NOW - 2 * DAY]]);
    expect(yesOf("date", { which: "created", op: "older", days: 30 }, notes, { createdAt })).toEqual(["a.md"]);
    expect(yesOf("date", { which: "created", op: "newer", days: 30 }, notes, { createdAt })).toEqual(["b.md"]);
    expect(yesOf("tasks", { op: "allDone" }, notes)).toEqual(["a.md"]);
    expect(yesOf("tasks", { op: "hasOpen" }, notes)).toEqual(["b.md"]);
    expect(yesOf("words", { op: "more", n: 2 }, notes)).toEqual(["c.md"]);
    expect(yesOf("words", { op: "less", n: 3 }, notes)).toEqual(["a.md", "b.md"]);
    expect(yesOf("orphan", {}, notes)).toEqual(["b.md", "c.md"]);
  });

  it("First N: sorted, the first N to yes", () => {
    const changedAt = new Map([["/v/a.md", 1], ["/v/b.md", 3], ["/v/c.md", 2]]);
    const notes = { "a.md": "", "b.md": "", "c.md": "" };
    expect(yesOf("limit", { sort: "changed", order: "desc", n: 2 }, notes, { changedAt })).toEqual(["b.md", "c.md"]);
    expect(yesOf("limit", { sort: "name", order: "asc", n: 1 }, notes)).toEqual(["a.md"]);
  });

  it("a filter not set up hands nothing on, not every note to “no”", () => {
    const { g, ids } = chain("saved", [["tag", {}]]);
    expect(planRun(g, ctxOf({ "a.md": "" }), { kind: "manual" }).flows[ids[1]]).toEqual({ yes: [], no: [] });
  });
});

describe("planRun: sources", () => {
  it("New note: saved and made today; Run now — every note made today", () => {
    const { g, ids } = chain("created", []);
    const createdAt = new Map([["/v/new.md", new Date(2026, 9, 19).getTime()], ["/v/old.md", NOW - 5 * DAY]]);
    const ctx = ctxOf({ "new.md": "", "old.md": "" }, { createdAt });
    expect(planRun(g, ctx, { kind: "save", path: "/v/new.md" }).flows[ids[0]].out).toEqual(["/v/new.md"]);
    expect(planRun(g, ctx, { kind: "save", path: "/v/old.md" }).flows[ids[0]]).toBeUndefined();
    expect(planRun(g, ctx, { kind: "manual" }).flows[ids[0]].out).toEqual(["/v/new.md"]);
  });

  it("Command: only the note it ran on, only on the command", () => {
    const { g, ids } = chain("command", [], { folder: "P" });
    const ctx = ctxOf({ "P/a.md": "", "b.md": "" });
    expect(planRun(g, ctx, { kind: "command", path: "/v/P/a.md" }).flows[ids[0]].out).toEqual(["/v/P/a.md"]);
    expect(planRun(g, ctx, { kind: "command", path: "/v/b.md" }).flows[ids[0]]).toBeUndefined();
    expect(planRun(g, ctx, { kind: "save", path: "/v/P/a.md" }).flows[ids[0]]).toBeUndefined();
  });

  it("Schedule fires only when it is the one due", () => {
    const { g, ids } = chain("notes", []);
    const ctx = ctxOf({ "a.md": "" });
    expect(planRun(g, ctx, { kind: "daily", due: [ids[0]] }).flows[ids[0]].out).toEqual(["/v/a.md"]);
    expect(planRun(g, ctx, { kind: "daily", due: ["other"] }).flows[ids[0]]).toBeUndefined();
  });

  it("Ticks in any note: the saved note's ticked links", () => {
    const { g, ids } = chain("checked", [], { anywhere: true });
    const ctx = ctxOf({ "todo.md": "- [x] [[a]]\n- [ ] [[b]]", "a.md": "", "b.md": "" });
    expect(planRun(g, ctx, { kind: "save", path: "/v/todo.md" }).flows[ids[0]].out).toEqual(["/v/a.md"]);
  });
});

describe("note reading", () => {
  it("tasks, words, links in", () => {
    expect(taskCounts("- [x] a\n1. [ ] b\n- c")).toEqual({ total: 2, done: 1 });
    expect(wordCount("---\ntitle: x y z\n---\nHello, world — !")).toBe(2);
    expect(wordCount("- [x] done\n2. [ ] next")).toBe(2);
    const contents = new Map([["/v/a.md", "[[b]] ![[c]]"], ["/v/b.md", "[[b]]"], ["/v/c.md", ""]]);
    expect([...linkedNotes(contents, [...contents.keys()], new Set())].sort()).toEqual(["/v/b.md", "/v/c.md"]);
  });

  it("an example goes beside the graph with fresh ids", () => {
    const { g } = chain("saved", [["move", { folder: "X" }]]);
    const both = addGraph(g, g);
    expect(both.nodes).toHaveLength(4);
    expect(new Set(both.nodes.map((n) => n.id)).size).toBe(4);
    expect(both.links).toHaveLength(2);
  });
});

describe("Create note + Add text", () => {
  /** Schedule → Create note → (filter →)? Add text. */
  function daily(make: Record<string, ParamValue>, text = "hello", filter?: [NodeKind, Record<string, ParamValue>]) {
    let g = emptyGraph();
    const src = addNode(g, "notes", 0, 0); g = setParam(src.graph, src.id, "folder", "In");
    const mk = addNode(g, "newNote", 0, 0); g = mk.graph;
    for (const [k, v] of Object.entries(make)) g = setParam(g, mk.id, k, v);
    const fill = addNode(g, "appendText", 0, 0); g = setParam(fill.graph, fill.id, "text", text);
    g = connect(g, src.id, "out", mk.id)!;
    if (filter) {
      const f = addNode(g, filter[0], 0, 0); g = f.graph;
      for (const [k, v] of Object.entries(filter[1])) g = setParam(g, f.id, k, v);
      g = connect(g, mk.id, "out", f.id)!;
      g = connect(g, f.id, "yes", fill.id)!;
    } else g = connect(g, mk.id, "out", fill.id)!;
    return { g, mk: mk.id, fill: fill.id };
  }

  it("{{date}}: one note a run, made and then filled", () => {
    const { g, fill } = daily({ folder: "Journal", name: "{{date}}" });
    const plan = planRun(g, ctxOf({ "In/a.md": "", "In/b.md": "" }), { kind: "daily" });
    expect(plan.creates).toEqual([{ node: expect.any(String), path: "/v/Journal/2026-10-19.md", content: "" }]);
    expect(plan.edits.map((e) => [e.path, e.after, e.exists])).toEqual([["/v/Journal/2026-10-19.md", "hello\n", true]]);
    expect(plan.done[fill]).toEqual(["/v/Journal/2026-10-19.md"]);
  });

  it("a schedule whose folder has no notes yet (the daily notes' own, before the first) still makes the {{date}} note", () => {
    const { g } = daily({ folder: "Journal", name: "Journal {{date}}" });
    for (const event of [{ kind: "daily" } as const, { kind: "manual" } as const]) {
      expect(planRun(g, ctxOf({ "Other/x.md": "" }), event).creates.map((c) => c.path)).toEqual(["/v/Journal/Journal 2026-10-19.md"]);
    }
    // A name taken from a note ({{name}}) has no note to take it from: nothing.
    const perNote = daily({ folder: "Journal", name: "{{name}} log" }).g;
    expect(planRun(perNote, ctxOf({ "Other/x.md": "" }), { kind: "daily" }).creates).toEqual([]);
    // A filter between that says "no" to every note: no note either, as on a save.
    let f = emptyGraph();
    const src = addNode(f, "notes", 0, 0); f = setParam(src.graph, src.id, "folder", "In");
    const tagged = addNode(f, "tag", 0, 0); f = setParam(tagged.graph, tagged.id, "tag", "urgent");
    const mk = addNode(f, "newNote", 0, 0); f = setParam(setParam(mk.graph, mk.id, "folder", "Journal"), mk.id, "name", "{{date}}");
    f = connect(connect(f, src.id, "out", tagged.id)!, tagged.id, "yes", mk.id)!;
    expect(planRun(f, ctxOf({ "In/a.md": "plain" }), { kind: "daily" }).creates).toEqual([]);
  });

  it("Add text with YAML and a tag on a new note: one YAML block, whichever link was drawn first", () => {
    const { g, mk } = daily({ folder: "Journal", name: "{{date}}" }, "---\nmood: \n---\n## Log\n- ");
    const tag = addNode(g, "tagEdit", 0, 0);
    const g2 = connect(setParam(tag.graph, tag.id, "tag", "daily"), mk, "out", tag.id)!;
    expect(planRun(g2, ctxOf({ "In/a.md": "" }), { kind: "daily" }).edits[0].after).toBe("---\nmood: \ntags: [daily]\n---\n## Log\n- \n");
    // The tag's link drawn first: it runs first, the text's fields still join its YAML.
    const tagFirst = { ...g2, links: [...g2.links.filter((l) => l.to === tag.id), ...g2.links.filter((l) => l.to !== tag.id)] };
    expect(planRun(tagFirst, ctxOf({ "In/a.md": "" }), { kind: "daily" }).edits[0].after).toBe("---\ntags: [daily]\nmood: \n---\n## Log\n- \n");
  });

  it("the text op: its YAML joins the note's, fields there already kept, the rest below the text", () => {
    expect(applyEditOp("---\nmood: ok\n---\nDay\n", { op: "text", text: "---\nmood: \nrel: [a, b]\n---\n## Log" }))
      .toBe("---\nmood: ok\nrel: [a, b]\n---\nDay\n\n## Log\n");
    expect(applyEditOp("Day\n", { op: "text", text: "---\nmood: \n---\n## Log" })).toBe("---\nmood: \n---\nDay\n\n## Log\n");
  });

  it("the text op: a text merely framed by --- lines is text; a list keeps its lines; tags join", () => {
    // Not YAML: appended as written, as before.
    expect(applyEditOp("Day\n", { op: "text", text: "---\nA divider and some words\n---" })).toBe("Day\n\n---\nA divider and some words\n---\n");
    // A block list as written: "Smith, John" stays one item.
    const people = applyEditOp("---\nmood: ok\n---\nDay\n", { op: "text", text: "---\npeople:\n  - \"Smith, John\"\n  - Ann\n---\n" });
    expect(people).toBe("---\nmood: ok\npeople:\n  - \"Smith, John\"\n  - Ann\n---\nDay\n");
    expect(fieldText(people, "people")).toBe("Smith, John, Ann");
    // A tag set first this run: the text's tags join it.
    const tagged = applyEditOp("---\ntags: [daily]\n---\n", { op: "text", text: "---\ntags: [journal, daily]\n---\n## Log" });
    expect(yamlTags(tagged)).toEqual(["daily", "journal"]);
  });

  it("the text op: a checklist framed by --- is text; a real list, a flow list still merge", () => {
    const note = "---\nmood: ok\n---\nDay\n";
    for (const text of [
      "---\nShopping:\n- [ ] milk\n- [ ] bread\n---",
      "---\nShopping:\n  - [x] milk\n---",
      "---\nrel: [a, b\n---", // a flow list never closed
      "---\nrel:\n  - [[Home]] is great\n---",
      "---\nTodo: buy stuff\n- milk\n---", // a "- " item under a key with a value of its own
    ]) expect(applyEditOp(note, { op: "text", text })).toBe(`${note}\n${text}\n`);
    const lists = "a:\n- x\nb:\n  - \"Smith, John\"\nc:\n  - [p, q]\nd:\n  - [[Home]]";
    expect(applyEditOp(note, { op: "text", text: `---\n${lists}\n---` })).toBe(`---\nmood: ok\n${lists}\n---\nDay\n`);
    // Inside a block text a "- [ ]" line is text, as YAML reads it.
    const block = "todo: |\n  - [ ] milk";
    expect(applyEditOp(note, { op: "text", text: `---\n${block}\n---` })).toBe(`---\nmood: ok\n${block}\n---\nDay\n`);
  });

  it("the text op: keys as YAML reads them — emoji, brackets, an apostrophe, quotes, a slash", () => {
    const note = "---\nmood: ok\n---\nDay\n";
    const yaml = "🎯 goal: ship\nWhat's next: plan\nВес (кг): 70\n\"a: b\": x\n'x': 1\nup/down: 2\n\"http://x\": y";
    expect(applyEditOp(note, { op: "text", text: `---\n${yaml}\n---` })).toBe(`---\nmood: ok\n${yaml}\n---\nDay\n`);
    // One the note has stays as it is.
    expect(applyEditOp("---\n🎯 goal: old\n---\nDay\n", { op: "text", text: "---\n🎯 goal: new\n---" })).toBe("---\n🎯 goal: old\n---\nDay\n");
    // Prose framed by "---" is text.
    for (const text of ["---\nNotes\n---", "---\nMeeting notes: see below\nSome text\n---", "---\nsee https://x\n---"]) {
      expect(applyEditOp("Day\n", { op: "text", text })).toBe(`Day\n\n${text}\n`);
    }
  });

  it("the text op: a block text keeps its blank lines and its \"#\" lines; a comment on top goes", () => {
    const notes = "notes: |\n  line 1\n\n  # not a comment\n  line 3";
    expect(applyEditOp("---\nmood: ok\n---\nDay\n", { op: "text", text: `---\n# mine\n${notes}\n\n\nrel: x\n---` }))
      .toBe(`---\nmood: ok\n${notes}\nrel: x\n---\nDay\n`);
    // A comment and nothing else isn't YAML: a heading framed by "---" stays text.
    expect(applyEditOp("Day\n", { op: "text", text: "---\n# Weekly review\n---" })).toBe("Day\n\n---\n# Weekly review\n---\n");
  });

  it("the text op: tags in a flow list over several lines", () => {
    const tagged = applyEditOp("---\ntags: [daily]\n---\nDay\n", { op: "text", text: "---\ntags: [a,\n  b]\n---" });
    expect(tagged).toBe("---\ntags: [daily, a, b]\n---\nDay\n");
    // A note without tags gets them as one line — what the next tag block can read.
    const fresh = applyEditOp("Day\n", { op: "text", text: "---\ntags: [a,\n  b]\n---" });
    expect(fresh).toBe("---\ntags: [a, b]\n---\nDay\n");
    expect(yamlTags(applyEditOp(fresh, { op: "tag", tag: "c" }))).toEqual(["a", "b", "c"]);
  });

  it("the text op: a key the note has in another case isn't added twice — a nested one too", () => {
    expect(applyEditOp("---\nMeta:\n  a: 1\n---\nDay\n", { op: "text", text: "---\nmeta:\n  b: 2\n---" })).toBe("---\nMeta:\n  a: 1\n---\nDay\n");
    expect(applyEditOp("---\nStatus: x\n---\nDay\n", { op: "text", text: "---\nstatus: y\n---\n## Log" })).toBe("---\nStatus: x\n---\nDay\n\n## Log\n");
  });

  it("Template fields: the template's YAML lines as written, its {{date}} filled", () => {
    const today = formatDate(new Date());
    const tpl = templateFields("---\n_fileName: z\npeople:\n  - \"Smith, John\"\n  - Ann\nrel: [\"[[A]]\", \"b, c\"]\nday: {{date}}\n---\n# Body\n");
    const out = applyEditOp("---\nstatus: old\nRel: x\n---\nx\n", { op: "fields", fields: tpl });
    expect(out).toBe(`---\nstatus: old\nRel: x\npeople:\n  - "Smith, John"\n  - Ann\nday: ${today}\n---\nx\n`);
    expect(fieldText(out, "people")).toBe("Smith, John, Ann");
    // A filled value is quoted where YAML needs it — {{week}}'s lines too.
    const week = templateFields("---\ndays: {{week}}\nwhen: \"{{date}}\"\n---\n");
    expect(week).toEqual([
      { key: "days", lines: [`days: ${JSON.stringify(buildWeekList(new Date()))}`] },
      { key: "when", lines: [`when: "${today}"`] },
    ]);
    // In a block text its lines stay inside it.
    const lines = buildWeekList(new Date()).split("\n").map((l) => `  ${l}`);
    expect(templateFields("---\ndays: |\n  {{week}}\n---\n")).toEqual([{ key: "days", lines: ["days: |", ...lines] }]);
    // A CRLF note keeps its line ends; an empty one a line under its new YAML.
    const list = templateFields("---\npeople:\n  - a\n---\n");
    expect(applyEditOp("---\r\nx: 1\r\n---\r\nbody\r\n", { op: "fields", fields: list })).toBe("---\r\nx: 1\r\npeople:\r\n  - a\r\n---\r\nbody\r\n");
    expect(applyEditOp("", { op: "fields", fields: list })).toBe("---\npeople:\n  - a\n---\n\n");
  });

  it("Add text linked before Template fields / Set field on the same field: Add text's value", () => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const add = addNode(g, "appendText", 0, 0); g = setParam(add.graph, add.id, "text", "---\nstatus: draft\n---");
    const tpl = addNode(g, "template", 0, 0); g = setParam(tpl.graph, tpl.id, "file", "T");
    const set = addNode(g, "setField", 0, 0); g = set.graph;
    for (const [k, v] of Object.entries({ field: "status", value: "new", op: "ifEmpty", where: "yaml" })) g = setParam(g, set.id, k, v);
    g = connect(g, src.id, "out", add.id)!;
    for (const later of [tpl.id, set.id]) {
      const g2 = connect(g, src.id, "out", later)!;
      const ctx = ctxOf({ "a.md": "Day\n", "Templates/T.md": "---\nstatus: new\n---\n" }, { templatesDir: "/v/Templates" });
      const plan = planRun(g2, ctx, { kind: "save", path: "/v/a.md" });
      expect(plan.edits.map((e) => e.after)).toEqual(["---\nstatus: draft\n---\nDay\n"]);
      expect(plan.done[add.id]).toEqual(["/v/a.md"]);
    }
    // Linked after them, it has nothing to give: not done.
    const after = connect(connect(g, src.id, "out", tpl.id)!, src.id, "out", set.id)!;
    const late = { ...after, links: [...after.links.filter((l) => l.to !== add.id), ...after.links.filter((l) => l.to === add.id)] };
    const ctx = ctxOf({ "a.md": "Day\n", "Templates/T.md": "---\nstatus: new\n---\n" }, { templatesDir: "/v/Templates" });
    const plan = planRun(late, ctx, { kind: "save", path: "/v/a.md" });
    expect(plan.edits.map((e) => e.after)).toEqual(["---\nstatus: new\n---\nDay\n"]);
    expect(plan.done[add.id]).toBeUndefined();
  });

  it("Add text that would change nothing isn't marked done", () => {
    const { g, fill } = daily({ folder: "Journal", name: "{{date}}" }, "---\nmood: \n---");
    const plan = planRun(g, ctxOf({ "In/a.md": "", "Journal/2026-10-19.md": "---\nmood: fine\n---\n" }), { kind: "daily" });
    expect(plan.done[fill]).toBeUndefined();
    expect(plan.edits).toEqual([]);
  });

  it("a note that's there (in another case) goes on as it is, never made anew", () => {
    const { g } = daily({ folder: "journal", name: "{{date}}" });
    const plan = planRun(g, ctxOf({ "In/a.md": "", "Journal/2026-10-19.md": "# Day\n" }), { kind: "daily" });
    expect(plan.creates).toEqual([]);
    expect(plan.edits.map((e) => [e.path, e.after])).toEqual([["/v/Journal/2026-10-19.md", "# Day\n\nhello\n"]]);
  });

  it("{{name}}: one note per incoming note; a field not filled yet waits", () => {
    const { g } = daily({ folder: "Out", name: "{{name}} {{status}}" });
    const plan = planRun(g, ctxOf({ "In/a.md": "---\nstatus: x\n---\n", "In/b.md": "" }), { kind: "daily" });
    expect(plan.creates.map((c) => c.path)).toEqual(["/v/Out/a x.md"]);
  });

  it("from a template; the blocks after it read the new note", () => {
    const tpl = "---\n_fileName: x\nstatus: open\n---\n# Day\n";
    const { g } = daily({ name: "Daily", template: "Daily" }, "- [ ] plan", ["field", { field: "status", value: "open" }]);
    const plan = planRun(g, ctxOf({ "In/a.md": "", "Templates/Daily.md": tpl }, { templatesDir: "/v/Templates" }), { kind: "daily" });
    expect(plan.creates[0]).toMatchObject({ path: "/v/Daily.md", content: "---\nstatus: open\n---\n# Day\n" });
    expect(plan.edits[0].after).toBe("---\nstatus: open\n---\n# Day\n\n- [ ] plan\n");
  });

  it("on Windows the template is found: the scan keys the root with backslashes, the folder has slashes", () => {
    const tpl = "---\nstatus: open\n---\n# Day\n";
    const root = "C:\\Users\\me\\Vault";
    const winCtx = (extra: Partial<RunContext>): RunContext => ({
      vaultPath: root,
      contents: new Map([[`${root}/In/a.md`, ""], [`${root}/_шаблоны/Daily.md`, tpl]]),
      now: NOW,
      ...extra,
    });
    const { g } = daily({ name: "Daily", template: "Daily" });
    for (const dir of ["C:/Users/me/Vault/_шаблоны", "C:/Users/me/Vault/_Шаблоны"]) {
      const plan = planRun(g, winCtx({ templatesDir: dir }), { kind: "daily" });
      expect(plan.creates[0]?.content, dir).toBe("---\nstatus: open\n---\n# Day\n");
    }
  });

  it("\".md\" typed in the name is the note's name, not part of it", () => {
    const { g } = daily({ folder: "Journal", name: "Log.md" });
    expect(planRun(g, ctxOf({ "In/a.md": "" }), { kind: "daily" }).creates.map((c) => c.path)).toEqual(["/v/Journal/Log.md"]);
  });

  it("no name — nothing made; Add text once per note", () => {
    expect(planRun(daily({ name: "" }).g, ctxOf({ "In/a.md": "" }), { kind: "daily" }).creates).toEqual([]);
    const { g, fill } = daily({ name: "Log" });
    const c = { ...ctxOf({ "In/a.md": "", "Log.md": "x" }), done: new Map([[fill, new Set(["/v/Log.md"])]]) };
    expect(planRun(g, c, { kind: "daily" }).edits).toEqual([]);
  });

  it("the text op adds a block after a blank line", () => {
    expect(applyEditOp("", { op: "text", text: "a\nb" })).toBe("a\nb\n");
    expect(applyEditOp("x\n\n\n", { op: "text", text: "a\r\nb\n" })).toBe("x\n\na\nb\n");
  });

  it("the text op keeps the last line's spaces: \"- [ ] \" stays a task to type in", () => {
    expect(applyEditOp("", { op: "text", text: "- [ ] " })).toBe("- [ ] \n");
    expect(applyEditOp("", { op: "text", text: "- [ ] \n \n" })).toBe("- [ ] \n");
  });

  it("the schedule's folder empty: the {{date}} note is made and filled all the same", () => {
    const { g } = daily({ folder: "Journal", name: "{{date}}" });
    const plan = planRun(g, ctxOf({ "Other/a.md": "" }), { kind: "daily" });
    expect(plan.creates.map((c) => c.path)).toEqual(["/v/Journal/2026-10-19.md"]);
    expect(plan.edits.map((e) => e.after)).toEqual(["hello\n"]);
  });

  it("done in the journal in another case is done; a note made anew is never done", () => {
    const { g, fill } = daily({ folder: "journal", name: "{{date}}" });
    const done = (p: string) => new Map([[fill, new Set([p])]]);
    const there = ctxOf({ "In/a.md": "", "Journal/2026-10-19.md": "hello\n" }, { done: done("/v/journal/2026-10-19.md") });
    expect(planRun(g, there, { kind: "daily" }).edits).toEqual([]);
    // Deleted outside the app since: made again, and filled again.
    const gone = ctxOf({ "In/a.md": "" }, { done: done("/v/journal/2026-10-19.md") });
    expect(planRun(g, gone, { kind: "daily" }).edits.map((e) => e.after)).toEqual(["hello\n"]);
  });

  it("{{time}} is the run's time, not a field the note waits for", () => {
    const { g } = daily({ folder: "Out", name: "{{name}} {{time}}" });
    expect(planRun(g, ctxOf({ "In/a.md": "" }), { kind: "daily" }).creates).toHaveLength(1);
  });

  it("a note made this run is new to a Date filter after it", () => {
    const { g } = daily({ folder: "Journal", name: "{{date}}" }, "hello", ["date", { which: "created", op: "newer", days: 7 }]);
    const plan = planRun(g, ctxOf({ "In/a.md": "" }, { createdAt: new Map(), changedAt: new Map() }), { kind: "daily" });
    expect(plan.edits.map((e) => e.path)).toEqual(["/v/Journal/2026-10-19.md"]);
  });

  it("the text op: a key YAML reads as a sign — bold, a quote, a link, code, a table — is text", () => {
    const note = "---\nmood: ok\n---\nDay\n";
    for (const text of [
      "---\n**Mood**: \n**Energy**: \n---",
      "---\n> Tip: drink water\n---",
      "---\n[[Alice]]: send report\n---",
      "---\n`code`: x\n---",
      "---\n| Time: 10 | Room: 5 |\n---",
      "---\n%done: 50\n---", "---\n@me:\n---", "---\n!important:\n---", "---\n&x:\n---", "---\n?q:\n---", "---\n{a}: 1\n---",
      "---\n\"Hello\" she said: hi\n---",
      "---\nnotes #1: x\n---",
    ]) expect(applyEditOp(note, { op: "text", text })).toBe(`${note}\n${text}\n`);
  });

  it("the text op: markdown in a value or a list item is text; real YAML still merges", () => {
    const note = "---\nmood: ok\n---\nDay\n";
    for (const text of [
      "---\nShopping:\n- **milk**\n- bread\n---",
      "---\nShopping:\n  * [ ] milk\n---",
      "---\nsetup:\n- `git` setup\n---",
      "---\nwho:\n- @john\n---",
      "---\nTodo: call Bob: urgent\n---",
      "---\nsubject: Re: x\n---",
      "---\nend: soon:\n---",
      "---\nquote: \"never closed\n---",
      "---\nquote: \"a\" b\n---",
      "---\nquote: 'a' b\n---",
      "---\npath: \"C:\\Users\"\n---",
      "---\nlist:\n\t- a\n---",
      "---\npeople:\n  - name\n  age: 3\n---", // a key at a "- "'s indent
      "---\npeople:\n- name: A\n  - b\n---",
      "---\nTip: > drink\n---",
      "---\nnote: | text\n---",
      "---\nx: !important\n---",
      "---\nx: &a 1\n---",
      "---\nrel: [**a**]\n---",
      "---\nrel: [a #b]\n---",
      "---\nrel: {{x}}\n---",
      "---\ndesc: one\n  two\n---", // a value going on below: rare, never Obsidian's
      "---\nnote: >\n    deep\n  shallow\n---", // a block text ends where its lines go less deep
      "---\nrel: {a]\n---", "---\nrel: [3 - [ ] t]\n---", "---\nrel: [a,\nx y: http://x\n'x': ]\n---", "---\nrel: [\"a\" b]\n---",
      "---\nmood: so\tso\n---", // a tab: strict readers take none
    ]) expect(applyEditOp(note, { op: "text", text })).toBe(`${note}\n${text}\n`);
    // Real YAML merges as written: lists of maps, block texts, flow maps, quotes, comments.
    const yaml = [
      "people:\n  - name: A\n    age: 3\n  - name: B", "notes: |-\n  line", "meta: {a: 1, b: [x, y]}", "\"q: k\": 'it''s'",
      "when: 12:30 # time", "up: \"[[Home]]\"", "list:\n- a\n- b", "nested:\n  inner:\n  - x\n  key: y", "rel: [a, \"b, c\"]",
      "esc: \"tab\\there\"", "web: https://x.org/a#b", "lang: C#", "pct: 50%", "neg: -5", "q: ?x", "items:\n  - - a\n    - b",
      "steps:\n  - |\n    one\n  - two", "empty:", "em: — dash",
    ].join("\n");
    expect(applyEditOp(note, { op: "text", text: `---\n${yaml}\n---` })).toBe(`---\nmood: ok\n${yaml}\n---\nDay\n`);
  });

  it("the text op on an empty note: a text framed by --- that isn't YAML stays text, off line 1", () => {
    const list = "---\nShopping:\n- [ ] milk\n- [ ] bread\n---";
    expect(applyEditOp("", { op: "text", text: list })).toBe(`\n${list}\n`);
    expect(applyEditOp(" \n", { op: "text", text: "---\nNotes\n---" })).toBe("\n---\nNotes\n---\n");
    // Real YAML is the note's YAML; a text without a "---" block on top starts the note.
    expect(applyEditOp("", { op: "text", text: "---\nmood: \n---\n## Log" })).toBe("---\nmood: \n---\n## Log\n");
    expect(applyEditOp("", { op: "text", text: "# Day\n---\nx\n---" })).toBe("# Day\n---\nx\n---\n");
  });

  it("the text op: a flow list opened under its key, or closed at a line's start", () => {
    const note = "---\ntags: [daily]\n---\nDay\n";
    expect(applyEditOp(note, { op: "text", text: "---\ntags:\n  [a,\n  b]\n---" })).toBe("---\ntags: [daily, a, b]\n---\nDay\n");
    expect(applyEditOp(note, { op: "text", text: "---\ntags: [\n  a,\n  b\n]\nmood: ok\n---" })).toBe("---\ntags: [daily, a, b]\nmood: ok\n---\nDay\n");
    expect(applyEditOp("Day\n", { op: "text", text: "---\nrel:\n  [a, b]\n---" })).toBe("---\nrel: [a, b]\n---\nDay\n");
    expect(applyEditOp("Day\n", { op: "text", text: "---\nrel: {\n  a: 1\n}\n---" })).toBe("---\nrel: {a: 1}\n---\nDay\n");
    // A comment in it would end it; one never closed is text.
    for (const text of ["---\ntags: [a, # first\n  b]\n---", "---\ntags:\n  [a,\n  b\n---", "---\ntags: # mine\n  [a, b]\n---"]) {
      expect(applyEditOp("Day\n", { op: "text", text })).toBe(`Day\n\n${text}\n`);
    }
  });

  it("Template fields: a field YAML can't read doesn't take the others with it", () => {
    const today = formatDate(new Date());
    for (const bad of [
      "created: {{date:YYYY-MM-DD}} {{time:HH:mm}}", "alias: {{title}} notes", "project: {{VALUE:project}} board", "Some prose here",
      "status:draft", "todo:\n  - [ ] buy", "title: [Draft", "related:\n  - [[A]] (main)", "list: [\n  a,\n  b\n]", "**Mood**: x",
    ]) {
      const fields = templateFields(`---\nday: {{date}}\n${bad}\nkind: note\n---\n`);
      expect(fields[0]).toEqual({ key: "day", lines: [`day: ${today}`] });
      expect(fields[fields.length - 1]).toEqual({ key: "kind", lines: ["kind: note"] });
    }
    // The one YAML can't read comes in as the old reading saw it, quoted where it must be.
    const all = templateFields("---\nSome prose\ncreated: {{date:YYYY-MM-DD}} {{time:HH:mm}}\nalias: {{title}} notes\nstatus:draft\ntodo:\n  - [ ] buy\ntitle: [Draft\nrelated:\n  - [[A]] (main)\nlist: [\n  a,\n  b\n]\n**Mood**: x\n---\n");
    expect(all.map((f) => f.lines)).toEqual([
      ['created: "{{date:YYYY-MM-DD}} {{time:HH:mm}}"'],
      ['alias: "{{title}} notes"'],
      ["status: draft"],
      ["todo:", '  - "[ ] buy"'],
      ['title: "[Draft"'],
      ["related:", '  - "[[A]] (main)"'],
      ["list: [a, b]"],
    ]);
    const out = applyEditOp("x\n", { op: "fields", fields: all });
    expect([fieldText(out, "todo"), fieldText(out, "title"), fieldText(out, "related"), fieldText(out, "list")]).toEqual(["[ ] buy", "[Draft", "[[A]] (main)", "a, b"]);
    // What it writes is YAML: Add text takes it whole.
    const yaml = out.slice(0, getFmEnd(out));
    expect(applyEditOp("Day\n", { op: "text", text: yaml })).toBe(`${yaml}Day\n`);
  });

  it("Template fields: a placeholder F1 doesn't fill is quoted; a comment stays one; nested values", () => {
    const today = formatDate(new Date());
    const week = buildWeekList(new Date());
    expect(templateFields("---\ncreated: {{date:YYYY-MM-DD}}\nup: {{title}}\nsee: My {{title}}\n---\n").map((f) => f.lines))
      .toEqual([['created: "{{date:YYYY-MM-DD}}"'], ['up: "{{title}}"'], ["see: My {{title}}"]]);
    expect(templateFields("---\ncreated: {{date}} # auto\nup: {{title}} # link\ndays:\n  - {{date}} # first\n---\n").map((f) => f.lines))
      .toEqual([[`created: ${today} # auto`], ['up: "{{title}}" # link'], ["days:", `  - ${today} # first`]]);
    // In a list of maps, a nested key: only the value quoted, its lines as escapes.
    expect(templateFields("---\npeople:\n  - name: {{date}}\n    role: x\nmeta:\n  days: {{week}}\n  up: {{title}}\n---\n").map((f) => f.lines)).toEqual([
      ["people:", `  - name: ${today}`, "    role: x"],
      ["meta:", `  days: ${JSON.stringify(week)}`, '  up: "{{title}}"'],
    ]);
    // In double quotes {{week}}'s lines are escapes too; in a "|" text they're its lines.
    expect(templateFields("---\nwhen: \"{{week}}\"\nnotes: |\n  up: {{title}}\n---\n").map((f) => f.lines))
      .toEqual([[`when: ${JSON.stringify(week)}`], ["notes: |", "  up: {{title}}"]]);
  });

  it("Add text whose only field a later Set field overwrites gives nothing: not done", () => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    const add = addNode(g, "appendText", 0, 0); g = setParam(add.graph, add.id, "text", "---\nstatus: draft\n---");
    const set = addNode(g, "setField", 0, 0); g = set.graph;
    for (const [k, v] of Object.entries({ field: "status", value: "done", where: "yaml" })) g = setParam(g, set.id, k, v);
    g = connect(connect(g, src.id, "out", add.id)!, src.id, "out", set.id)!;
    const plan = planRun(g, ctxOf({ "a.md": "Day\n" }), { kind: "save", path: "/v/a.md" });
    expect(plan.edits.map((e) => [e.after, e.nodes, e.ops.map((o) => o.op)])).toEqual([["---\nstatus: done\n---\nDay\n", [set.id], ["field"]]]);
    expect(plan.done[add.id]).toBeUndefined();
    // With text below its YAML it gives that: done.
    const g2 = setParam(g, add.id, "text", "---\nstatus: draft\n---\n## Log");
    const plan2 = planRun(g2, ctxOf({ "a.md": "Day\n" }), { kind: "save", path: "/v/a.md" });
    expect(plan2.edits.map((e) => e.after)).toEqual(["---\nstatus: done\n---\nDay\n\n## Log\n"]);
    expect(plan2.done[add.id]).toEqual(["/v/a.md"]);
  });

  it("Create note → Add text: a header the note's readers read is its YAML, with a tag card too — whichever link was drawn first", () => {
    const header = "---\ntype: meeting\nagenda: Q4: roadmap\n---\n## Notes";
    const run = (g: NodeGraph) => planRun(g, ctxOf({ "In/a.md": "" }), { kind: "daily" }).edits.map((e) => e.after);
    const { g, mk } = daily({ folder: "Journal", name: "{{date}}" }, header);
    expect(run(g)).toEqual([`${header}\n`]);
    const tag = addNode(g, "tagEdit", 0, 0);
    const g2 = connect(setParam(tag.graph, tag.id, "tag", "daily"), mk, "out", tag.id)!;
    expect(run(g2)).toEqual(["---\ntype: meeting\nagenda: Q4: roadmap\ntags: [daily]\n---\n## Notes\n"]);
    const tagFirst = { ...g2, links: [...g2.links.filter((l) => l.to === tag.id), ...g2.links.filter((l) => l.to !== tag.id)] };
    expect(run(tagFirst)).toEqual(["---\ntags: [daily]\ntype: meeting\nagenda: Q4: roadmap\n---\n## Notes\n"]);
    // Its tags typed with "#" ("[#meeting]") join the card's, in either order.
    const hashed = daily({ folder: "Journal", name: "{{date}}" }, "---\ntags: [#meeting]\nagenda: Q4: roadmap\n---\n## Notes");
    const t2 = addNode(hashed.g, "tagEdit", 0, 0);
    const g3 = connect(setParam(t2.graph, t2.id, "tag", "daily"), hashed.mk, "out", t2.id)!;
    expect(run(g3)).toEqual(["---\ntags: [meeting, daily]\nagenda: Q4: roadmap\n---\n## Notes\n"]);
    const g3TagFirst = { ...g3, links: [...g3.links.filter((l) => l.to === t2.id), ...g3.links.filter((l) => l.to !== t2.id)] };
    expect(run(g3TagFirst)).toEqual(["---\ntags: [daily, meeting]\nagenda: Q4: roadmap\n---\n## Notes\n"]);
  });

  it("Create note → Add text: a variable in a bare value is filled as YAML holds it — {{folder}} = @Inbox", () => {
    const run = (g: NodeGraph) => planRun(g, ctxOf({ "In/a.md": "" }), { kind: "daily" }).edits.map((e) => e.after);
    const { g, mk } = daily({ folder: "@Inbox", name: "{{date}}" }, "---\nproject: {{folder}}\ntitle: Weekly review: {{date}}\n---\n## Notes");
    expect(run(g)).toEqual(['---\nproject: "@Inbox"\ntitle: "Weekly review: 2026-10-19"\n---\n## Notes\n']);
    const tag = addNode(g, "tagEdit", 0, 0);
    const g2 = connect(setParam(tag.graph, tag.id, "tag", "daily"), mk, "out", tag.id)!;
    expect(run(g2)).toEqual(['---\nproject: "@Inbox"\ntitle: "Weekly review: 2026-10-19"\ntags: [daily]\n---\n## Notes\n']);
  });

  it("Add text into a note with text: variables filled YAML-safe merge; hand quotes kept; prose framed by --- filled as is", () => {
    const note = { "@x.md": '---\nsummary: "Re: budget"\nera: "\'90s songs"\nquote: \'say "hi"\'\n---\nDay\n' };
    const add = (text: string) => planRun(chain("saved", [["appendText", { text }]]).g, ctxOf(note), { kind: "manual" }).edits[0].after;
    const out = add("---\nup: {{name}}\ncopy: {{summary}}\nwhen: {{era}}\nq: \"{{quote}}\"\n---\n## Log");
    expect(out).toBe('---\nsummary: "Re: budget"\nera: "\'90s songs"\nquote: \'say "hi"\'\nup: "@x"\ncopy: "Re: budget"\nwhen: "\'90s songs"\nq: "say \\"hi\\""\n---\nDay\n\n## Log\n');
    expect([fieldText(out, "up"), fieldText(out, "copy"), fieldText(out, "when"), fieldText(out, "q")]).toEqual(["@x", "Re: budget", "'90s songs", 'say "hi"']);
    expect(add("---\nMeeting notes: {{summary}}\nSome text\n---")).toBe(`${note["@x.md"]}\n---\nMeeting notes: Re: budget\nSome text\n---\n`);
  });

  it("the text op on an empty note: YAML the note's readers read is written as typed; markdown framed by --- goes off line 1", () => {
    for (const yaml of [
      "type: meeting\nagenda: Q4: roadmap", "attendees: @team", "description:\n  Weekly sync", "desc: \"one\n  two\"", "base: &b x\nother: *b",
      "Todo: buy stuff\n- milk",
    ]) {
      expect(applyEditOp("", { op: "text", text: `---\n${yaml}\n---\n## Notes` })).toBe(`---\n${yaml}\n---\n## Notes\n`);
    }
    for (const text of ["---\n**Mood**: x\n---", "---\n> Tip: x\n---", "---\nShopping:\n  - [ ] milk\n---", "---\nNotes\n---", "---\n# Weekly review\n---", "---\nmood: ok\nSome text\n---"]) {
      expect(applyEditOp("", { op: "text", text })).toBe(`\n${text}\n`);
    }
    // A tags list's "#"s, which YAML can't read, go.
    expect(applyEditOp("", { op: "text", text: "---\ntags: [#daily,\n  #work]\nmood: ok\n---\n## Notes" })).toBe("---\ntags: [daily,\n  work]\nmood: ok\n---\n## Notes\n");
    // Into a note with YAML or text of its own only real YAML merges — unless the note was
    // empty when the run began (a tag set on it first).
    expect(applyEditOp("Day\n", { op: "text", text: "---\nagenda: Q4: roadmap\n---" })).toBe("Day\n\n---\nagenda: Q4: roadmap\n---\n");
    expect(applyEditOp("---\nstatus: x\n---\n", { op: "text", text: "---\nagenda: Q4: roadmap\n---" })).toBe("---\nstatus: x\n---\n\n---\nagenda: Q4: roadmap\n---\n");
    expect(applyEditOp("---\nstatus: x\n---\n", { op: "text", text: "---\nagenda: Q4: roadmap\ntags: [#a]\n---", blank: true })).toBe("---\nstatus: x\nagenda: Q4: roadmap\ntags: [a]\n---\n");
  });

  it("Add text: a header block that goes in as text is filled as text", () => {
    const add = (note: string, text: string) => planRun(chain("saved", [["appendText", { text }]]).g, ctxOf({ "@x.md": note }), { kind: "manual" }).edits[0].after;
    expect(add("Day\n", "---\nagenda: Q4: roadmap\nup: {{name}}\n---")).toBe("Day\n\n---\nagenda: Q4: roadmap\nup: @x\n---\n");
    expect(add("", "---\nagenda: Q4: roadmap\nup: {{name}}\n---")).toBe('---\nagenda: Q4: roadmap\nup: "@x"\n---\n');
  });

  it("the text op: a bracket in a comment after a flow list isn't an open flow", () => {
    expect(applyEditOp("Day\n", { op: "text", text: "---\nx: [a, b] # see [y\nmood: fine\n---" })).toBe("---\nx: [a, b] # see [y\nmood: fine\n---\nDay\n");
    expect(applyEditOp("Day\n", { op: "text", text: "---\nx: {a: 1} # {\nmood: fine\n---" })).toBe("---\nx: {a: 1} # {\nmood: fine\n---\nDay\n");
  });

  it("the text op: a \"#\" opening a flow item is no YAML; tags drop it and join", () => {
    const note = "---\nmood: ok\n---\nDay\n";
    for (const text of ["---\nrel: [#a]\n---", "---\nrel: [a,#b]\n---", "---\nrel: {k: #v}\n---"]) {
      expect(applyEditOp(note, { op: "text", text })).toBe(`${note}\n${text}\n`);
    }
    expect(applyEditOp("Day\n", { op: "text", text: "---\ntags: [#daily, #work]\nmood: ok\n---" })).toBe("---\ntags: [daily, work]\nmood: ok\n---\nDay\n");
    expect(applyEditOp("---\ntags: [a]\n---\nDay\n", { op: "text", text: "---\ntags: [#daily,\n  #a]\n---" })).toBe("---\ntags: [a, daily]\n---\nDay\n");
  });

  it("Template fields: a flow list over lines at column 0 is one field", () => {
    expect(templateFields("---\nday: x\nlist: [\na,\nb\n]\nkind: note\n---\n").map((f) => f.lines)).toEqual([["day: x"], ["list: [a, b]"], ["kind: note"]]);
    expect(templateFields("---\nmeta: {\na: 1\n}\nkind: note\n---\n").map((f) => f.lines)).toEqual([["meta: {a: 1}"], ["kind: note"]]);
    expect(templateFields("---\nlist: [a\n, b]\nkind: note\n---\n").map((f) => f.lines)).toEqual([["list: [a, b]"], ["kind: note"]]);
    // One left open ("[Draft") doesn't take the fields below it.
    expect(templateFields("---\ntitle: [Draft\nkind: note\n---\n").map((f) => f.lines)).toEqual([['title: "[Draft"'], ["kind: note"]]);
  });

  it("Template fields: a value going on below, or on the line under its key, is that value", () => {
    const today = formatDate(new Date());
    const fields = templateFields("---\ndesc: one\n  two\nq: \"one\n  two\"\ns: 'it''s\n  two'\nk:\n  {{date}}\nitems:\n  - one\n    two\nkind: note\n---\n");
    expect(fields.map((f) => f.lines)).toEqual([
      ["desc: one two"], ['q: "one two"'], ["s: 'it''s two'"], [`k: ${today}`], ["items:", "  - one two"], ["kind: note"],
    ]);
    const out = applyEditOp("x\n", { op: "fields", fields });
    expect([fieldText(out, "desc"), fieldText(out, "q"), fieldText(out, "s"), fieldText(out, "k")]).toEqual(["one two", "one two", "it's two", today]);
    // A "|" text's lines stay its lines; a nested map stays a map.
    expect(templateFields("---\nnotes: |\n  a\n  b\nmeta:\n  a: 1\n---\n").map((f) => f.lines)).toEqual([["notes: |", "  a", "  b"], ["meta:", "  a: 1"]]);
    // A comment after a lone value stays one; a blank line in quotes is a line break; a
    // comment ends a plain value (its next line isn't folded into the comment).
    expect(templateFields("---\nk:\n  {{date}} # today\nq: \"a\n\n  b\"\n---\n").map((f) => f.lines)).toEqual([[`k: ${today} # today`], ['q: "a\\nb"']]);
    expect(templateFields("---\ndesc: one # c\n  two\n---\n").map((f) => f.lines)).not.toEqual([["desc: one # c two"]]);
  });

  it("Template fields: {{week}} in single quotes keeps all its days", () => {
    const week = buildWeekList(new Date());
    const fields = templateFields("---\nweek: '{{week}}'\nk:\n  - '{{week}}' # days\n---\n");
    expect(fields.map((f) => f.lines)).toEqual([[`week: ${JSON.stringify(week)}`], ["k:", `  - ${JSON.stringify(week)} # days`]]);
    expect(fieldText(applyEditOp("x\n", { op: "fields", fields }), "week")).toBe(week);
  });
});

describe("The same variables in every block", () => {
  const notes = { "Client A/a.md": "---\nstatus: idea\n---\nText\n" };
  const created = { createdAt: new Map([["/v/Client A/a.md", new Date(2026, 9, 1).getTime()]]) };

  it("Set field: the note's name, folder, a field of its own", () => {
    const { g } = chain("saved", [["setField", { field: "from", value: "{{folder}}/{{name}} {{status}}", where: "yaml" }]]);
    const plan = planRun(g, ctxOf(notes), { kind: "manual" });
    expect(plan.edits[0].after).toContain("from: Client A/a idea");
  });

  it("Edit tags: {{folder}} tags each note with its folder, no spaces in a tag", () => {
    const { g } = chain("saved", [["tagEdit", { tag: "{{folder}}", op: "add" }]]);
    const plan = planRun(g, ctxOf(notes), { kind: "manual" });
    expect(plan.edits[0].after).toContain("Client-A");
  });

  it("Edit tags: a field the note hasn't got leaves it untagged", () => {
    const { g } = chain("saved", [["tagEdit", { tag: "{{project}}", op: "add" }]]);
    expect(planRun(g, ctxOf(notes), { kind: "manual" }).edits).toEqual([]);
  });

  it("Add text and Log a line take {{created}} and fields too", () => {
    const add = chain("saved", [["appendText", { text: "made {{created}}, {{status}}" }]]);
    expect(planRun(add.g, ctxOf(notes, created), { kind: "manual" }).edits[0].after).toContain("made 2026-10-01, idea");
    const log = chain("saved", [["append", { file: "Log", line: "- {{link}} {{status}}" }]]);
    const plan = planRun(log.g, ctxOf({ ...notes, "Log.md": "" }), { kind: "manual" });
    expect(plan.edits.find((e) => e.path === "/v/Log.md")!.after).toContain("- [[a]] idea");
  });

  it("{{folder}}: the folder's path in a text, its last folder in a file name", () => {
    const deep = { "Projects/Client A/a.md": "x\n" };
    const log = chain("saved", [["append", { file: "Log", line: "- {{link}} ({{folder}})" }]]);
    expect(planRun(log.g, ctxOf({ ...deep, "Log.md": "" }), { kind: "manual" }).edits.find((e) => e.path === "/v/Log.md")!.after).toContain("(Projects/Client A)");
    const ren = chain("saved", [["rename", { name: "{{folder}} {{name}}" }]]);
    expect(planRun(ren.g, ctxOf(deep), { kind: "manual" }).renames[0].name).toBe("Client A a");
    const tag = chain("saved", [["tagEdit", { tag: "{{folder}}", op: "add" }]]);
    expect(planRun(tag.g, ctxOf(deep), { kind: "manual" }).edits[0].after).toContain("Projects/Client-A");
  });

  it("Edit tags: a list field gives a tag each, no commas or stray characters, and stays put on the next run", () => {
    expect(filledTags("alpha, beta")).toEqual(["alpha", "beta"]);
    expect(filledTags("Acme, Inc.")).toEqual(["Acme", "Inc"]);
    expect(filledTags("#todo, todo")).toEqual(["todo"]);
    const { g } = chain("saved", [["tagEdit", { tag: "{{project}}", op: "add" }]]);
    const once = planRun(g, ctxOf({ "a.md": "---\nproject: [alpha, beta]\n---\nx\n" }), { kind: "manual" }).edits[0].after;
    expect(planRun(g, ctxOf({ "a.md": once }), { kind: "manual" }).edits).toEqual([]);
  });

  /** source → each of `actions`, side by side (in this order on the canvas). */
  const fan = (actions: [NodeKind, Record<string, ParamValue>][]) => {
    let g = emptyGraph();
    const src = addNode(g, "saved", 0, 0); g = src.graph;
    for (const [kind, params] of actions) {
      const made = addNode(g, kind, 0, 0); g = made.graph;
      for (const [k, v] of Object.entries(params)) g = setParam(g, made.id, k, v);
      g = connect(g, src.id, "out", made.id)!;
    }
    return g;
  };

  it("a text reads the note as this run leaves it — whatever the order of the cards", () => {
    const log = ["append", { file: "Log", line: "- {{link}} {{status}}" }] as [NodeKind, Record<string, ParamValue>];
    const set = ["setField", { field: "status", value: "done", where: "yaml" }] as [NodeKind, Record<string, ParamValue>];
    for (const g of [fan([set, log]), fan([log, set])]) {
      const plan = planRun(g, ctxOf({ ...notes, "Log.md": "" }), { kind: "manual" });
      expect(plan.edits.find((e) => e.path === "/v/Log.md")!.after).toContain("- [[a]] done");
    }
    const ren = fan([["rename", { name: "{{project}} {{name}}" }], ["setField", { field: "project", value: "Acme", where: "yaml", op: "ifEmpty" }]]);
    expect(planRun(ren, ctxOf(notes), { kind: "manual" }).renames[0].name).toBe("Acme a");
  });

  it("Set field that takes the field it sets does nothing (it grew on every run)", () => {
    const { g, ids } = chain("saved", [["setField", { field: "title", value: "[Archived] {{title}}", where: "yaml" }]]);
    expect(selfFeeding(g.nodes)).toEqual(new Map([[ids[1], "title"]]));
    expect(planRun(g, ctxOf({ "a.md": "---\ntitle: Plan\n---\n" }), { kind: "manual" }).edits).toEqual([]);
    // Through another one too; "if empty" and a line of the text can't grow.
    const loop = fan([["setField", { field: "a", value: "{{b}}x", where: "yaml" }], ["setField", { field: "b", value: "{{a}}y", where: "yaml" }]]);
    expect(selfFeeding(loop.nodes).size).toBe(2);
    expect(selfFeeding(fan([["setField", { field: "a", value: "{{a}}x", where: "yaml", op: "ifEmpty" }]]).nodes).size).toBe(0);
    expect(selfFeeding(fan([["setField", { field: "a", value: "{{a}}x", where: "text" }]]).nodes).size).toBe(0);
    expect(selfFeeding(fan([["setField", { field: "label", value: "{{status}}", where: "yaml" }], ["setField", { field: "status", value: "done", where: "yaml" }]]).nodes).size).toBe(0);
  });

  it("Set field: a value from a note is quoted where YAML needs it, and reads back whole", () => {
    expect(yamlScalar("Plan")).toBe("Plan");
    expect(yamlScalar("10:30")).toBe("10:30");
    expect(yamlScalar("[a, b]", true)).toBe("[a, b]");
    expect(yamlScalar("[a, b]")).toBe('"[a, b]"');
    expect(yamlScalar("Re: budget #2")).toBe('"Re: budget #2"');
    expect(yamlScalar("#1 Plan")).toBe('"#1 Plan"');
    expect(yamlScalar("[Archived] Plan")).toBe('"[Archived] Plan"');
    expect(yamlScalar('say "hi": now')).toBe("'say \"hi\": now'");
    expect(yamlScalar("a\tb")).toBe('"a\\tb"');
    const { g } = chain("saved", [["setField", { field: "copy", value: "{{summary}}", where: "yaml" }]]);
    const once = planRun(g, ctxOf({ "a.md": '---\nsummary: "Re: budget #2"\n---\n' }), { kind: "manual" }).edits[0].after;
    expect(fieldText(once, "copy")).toBe("Re: budget #2");
    expect(planRun(g, ctxOf({ "a.md": once }), { kind: "manual" }).edits).toEqual([]);
    // Typed in, it's written as typed.
    const typed = chain("saved", [["setField", { field: "tags", value: "[a, b]", where: "yaml" }]]);
    expect(planRun(typed.g, ctxOf({ "a.md": "x\n" }), { kind: "manual" }).edits[0].after).toContain("tags: [a, b]");
    // A link: quoted by hand stays as typed (and a note that has it already isn't touched);
    // left bare, it's quoted; a link from a field too — never a list in a list.
    const note = { "a.md": '---\nproject: Client A\nhome: "[[Home]]"\n---\n' };
    const byHand = chain("saved", [["setField", { field: "up", value: '"[[{{project}}]]"', where: "yaml" }]]);
    const once2 = planRun(byHand.g, ctxOf(note), { kind: "manual" }).edits[0].after;
    expect(once2).toContain('up: "[[Client A]]"');
    expect(planRun(byHand.g, ctxOf({ "a.md": once2 }), { kind: "manual" }).edits).toEqual([]);
    const bare = chain("saved", [["setField", { field: "up", value: "[[{{project}}]]", where: "yaml" }]]);
    expect(planRun(bare.g, ctxOf(note), { kind: "manual" }).edits[0].after).toContain('up: "[[Client A]]"');
    const fromField = chain("saved", [["setField", { field: "up", value: "{{home}}", where: "yaml" }]]);
    expect(planRun(fromField.g, ctxOf(note), { kind: "manual" }).edits[0].after).toContain('up: "[[Home]]"');
    const listTyped = chain("saved", [["setField", { field: "rel", value: "[{{project}}, b]", where: "yaml" }]]);
    expect(planRun(listTyped.g, ctxOf(note), { kind: "manual" }).edits[0].after).toContain("rel: [Client A, b]");
    // Typed without a variable, a link is quoted all the same — notes that have it stay put.
    const literal = chain("saved", [["setField", { field: "home", value: "[[Home]]", where: "yaml" }]]);
    expect(planRun(literal.g, ctxOf(note), { kind: "manual" }).edits).toEqual([]);
    expect(planRun(literal.g, ctxOf({ "a.md": "x\n" }), { kind: "manual" }).edits[0].after).toContain('home: "[[Home]]"');
    // In quotes typed by hand, what a variable brings is escaped for them.
    const win = chain("saved", [["setField", { field: "up", value: '"{{path}}"', where: "yaml" }]]);
    const winOut = planRun(win.g, ctxOf({ "a.md": '---\npath: "C:\\\\Users\\\\new"\n---\n' }), { kind: "manual" }).edits[0].after;
    expect(winOut).toContain('up: "C:\\\\Users\\\\new"');
    expect(fieldText(winOut, "up")).toBe("C:\\Users\\new");
    const single = chain("saved", [["setField", { field: "up", value: "'[[{{project}}]]'", where: "yaml" }]]);
    const singleOut = planRun(single.g, ctxOf({ "a.md": "---\nproject: 'O''Brien'\n---\n" }), { kind: "manual" }).edits[0].after;
    expect(singleOut).toContain("up: '[[O''Brien]]'");
    // An apostrophe round-trips, in either quotes.
    const apos = chain("saved", [["setField", { field: "copy", value: "{{subject}}", where: "yaml" }]]);
    for (const subject of ["'Re: it''s done'", '"Re: it\'s done"']) {
      const out = planRun(apos.g, ctxOf({ "a.md": `---\nsubject: ${subject}\n---\n` }), { kind: "manual" }).edits[0].after;
      expect(fieldText(out, "copy")).toBe("Re: it's done");
    }
    expect(fieldText(`---\nq: ${yamlScalar('Don\'t say "hi": now')}\n---\n`, "q")).toBe('Don\'t say "hi": now');
  });

  it("Set field copying a value with lines: one line, the same on every save", () => {
    const note = { "a.md": '---\ndays: "Mon - 26/10\\nTue - 27/10"\n---\nBody\n' };
    for (const [where, value, want] of [
      ["text", "{{days}}", "\ncopy: Mon - 26/10 Tue - 27/10\n"],
      ["yaml", '"{{days}}"', 'copy: "Mon - 26/10\\nTue - 27/10"\n'],
      ["yaml", "'{{days}}'", "copy: 'Mon - 26/10 Tue - 27/10'\n"],
      ["yaml", "{{days}}", 'copy: "Mon - 26/10\\nTue - 27/10"\n'],
    ]) {
      const { g } = chain("saved", [["setField", { field: "copy", value, where }]]);
      let text = note["a.md"];
      const runs: number[] = [];
      for (let i = 0; i < 3; i++) {
        const edits = planRun(g, ctxOf({ "a.md": text }), { kind: "manual" }).edits;
        runs.push(edits.length);
        if (edits.length) text = edits[0].after;
      }
      expect(runs).toEqual([1, 0, 0]);
      expect(text).toContain(want);
      expect(text.split("\n").filter((l) => /Tue/.test(l))).toHaveLength(2);
    }
    // In double quotes typed by hand a tab and a quote are escapes too.
    const { g } = chain("saved", [["setField", { field: "copy", value: '"{{q}}"', where: "yaml" }]]);
    const out = planRun(g, ctxOf({ "a.md": "---\nq: \"a\\tb \\\"c\\\"\"\n---\n" }), { kind: "manual" }).edits[0].after;
    expect(fieldText(out, "copy")).toBe('a\tb "c"');
  });

  it("a tag or field that reads a field set by another card reads the new value — on the first run", () => {
    const g = fan([["tagEdit", { tag: "{{status}}", op: "add" }], ["setField", { field: "status", value: "done", where: "yaml" }]]);
    const once = planRun(g, ctxOf({ "a.md": "---\nstatus: open\n---\n" }), { kind: "manual" }).edits[0].after;
    expect(yamlTags(once)).toEqual(["done"]);
    expect(planRun(g, ctxOf({ "a.md": once }), { kind: "manual" }).edits).toEqual([]);
  });

  it("Edit tags: “work, urgent” typed in is two tags, not added again on the next run", () => {
    const { g } = chain("saved", [["tagEdit", { tag: "work, urgent", op: "add" }]]);
    const once = planRun(g, ctxOf({ "a.md": "x\n" }), { kind: "manual" }).edits[0].after;
    expect(yamlTags(once)).toEqual(["work", "urgent"]);
    expect(planRun(g, ctxOf({ "a.md": once }), { kind: "manual" }).edits).toEqual([]);
  });

  it("an unknown variable is told apart from a field the notes have", () => {
    expect(unknownVars("{{date}} {{today}} {{Status}} {{week}} {{today}}", ["status"])).toEqual(["today", "week"]);
    expect(unknownVars("- {{link}}", [], ["link"])).toEqual([]);
    expect(unknownVars("- {{link}}", [])).toEqual(["link"]);
  });
});
