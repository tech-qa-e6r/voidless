import { describe, expect, it, vi } from "vitest";
import { answerBlocks, webLink, wikiLink } from "../../alt-text-editor/src/AiAnswer";
import { boardFields } from "../../alt-text-editor/src/AiPanel";
import { diffRows, graphChange, habitsChange, needsReview, readable, rowTexts } from "../../alt-text-editor/src/AiProposalCard";
import { diffLines } from "../../alt-text-editor/src/ai/lineDiff";
import type { AiChange } from "../../alt-text-editor/src/ai/proposals";
import { parseGraph, type NodeGraph } from "../../alt-text-editor/src/automation/nodeGraph";

vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

describe("an answer's Markdown", () => {
  it("is paragraphs, list items, headings and code", () => {
    expect(answerBlocks("Two plans:\n\n1. One\n   goes on\n2. Two\n  - inner\n\n## End\nplain\n```js\na  b\n\nc\n```\nafter")).toEqual([
      { kind: "p", text: "Two plans:" },
      { kind: "item", marker: "1.", depth: 0, text: "One\ngoes on" },
      { kind: "item", marker: "2.", depth: 0, text: "Two" },
      { kind: "item", marker: "•", depth: 1, text: "inner" },
      { kind: "head", text: "End" },
      { kind: "p", text: "plain" },
      { kind: "code", text: "a  b\n\nc" },
      { kind: "p", text: "after" },
    ]);
  });

  it("shows a code block still being written", () => {
    expect(answerBlocks("Here:\n```\nhalf")).toEqual([{ kind: "p", text: "Here:" }, { kind: "code", text: "half" }]);
    expect(answerBlocks("")).toEqual([]);
  });

  it("says which site a link goes to, and makes no link of anything else", () => {
    expect(webLink("the docs", "https://docs.example.com/a?b=c")).toBe("the docs (docs.example.com)");
    expect(webLink("https://good.com", "https://evil.com/?q=1")).toBe("https://good.com (evil.com)");
    expect(webLink("https://a.com/x", "https://a.com/x")).toBe("https://a.com/x");
    expect(webLink("a.com/x", "https://a.com/x/")).toBe("a.com/x");
    for (const href of ["javascript:alert(1)", "file:///etc/passwd", "voidless://x", "not a link", undefined]) expect(webLink("x", href)).toBeNull();
  });

  it("names a link by its words, else by its note", () => {
    expect(wikiLink("Work/Plan")).toEqual({ target: "Work/Plan", label: "Work/Plan" });
    expect(wikiLink("Plan#Today")).toEqual({ target: "Plan#Today", label: "Plan" });
    expect(wikiLink("Plan#Today|the plan")).toEqual({ target: "Plan#Today", label: "the plan" });
    expect(wikiLink("#Today")).toEqual({ target: "#Today", label: "#Today" });
  });
});

describe("[crit] a change is shown whole, or looked through before it's taken", () => {
  const rows = (a: string, b: string) => diffRows(diffLines(a, b)).map((r) => r.mark + r.text);
  const lines = (n: number, tag = "") => Array.from({ length: n }, (_, i) => `${tag}${i}`).join("\n");

  it("has the changed lines and a line of what stays round them", () => {
    expect(rows(lines(9), lines(9).replace("4", "FOUR"))).toEqual([" 3", "-4", "+FOUR", " 5"]);
    expect(rows("a\nb\nc\nd\ne\nf\ng", "A\nb\nc\nd\ne\nf\nG")).toEqual(["-a", "+A", " b", "…", " f", "-g", "+G"]);
    expect(rows("a\nb\nc", "A\nb\nC")).toEqual(["-a", "+A", " b", "-c", "+C"]);
    expect(rows("a\n", "a\n\n## Next\n\nb\n")).toEqual([" a", " ", "+## Next", "+", "+b"]);
    expect(rows("a\n\n\nb", "a\n\nb")).toContain("-");
  });

  it("goes through the review once a long one takes lines away", () => {
    const edit = (before: string, after: string, path = "A.md"): AiChange => ({ kind: "edit", path, before, after });
    expect(needsReview(edit(lines(40), lines(40).replace("20", "x")))).toBe(false);
    expect(needsReview(edit(lines(40), lines(40, "new ")))).toBe(true);
    // Only adding takes nothing away, however long it is.
    expect(needsReview(edit("a", `a\n${lines(40)}`))).toBe(false);
    // Part of a board's, a tracker's or an automation's lines wouldn't be a file that opens.
    for (const path of ["A.node", "A.habits", "A.base"]) expect(needsReview(edit(lines(40), lines(40, "new "), path))).toBe(false);
    expect(needsReview({ kind: "create", path: "A.md", content: lines(99) })).toBe(false);
  });
});

describe("a reminder in a card is in words", () => {
  const now = new Date(2026, 11, 22, 9, 0);

  it("says when it rings", () => {
    expect(readable("- [ ] Call the bank @⏰[2026-12-23 10:00] and @⏰[2026-12-28 09:00 weekly:mo]!", now)).toBe("- [ ] Call the bank ⏰ tomorrow 10:00 and ⏰ Mon 09:00!");
    expect(readable("Not one: @⏰[tomorrow]", now)).toBe("Not one: @⏰[tomorrow]");
  });

  it("[crit] keeps the two sides of a change apart", () => {
    const rows = (a: string, b: string) => rowTexts(diffRows(diffLines(a, b)), now);
    expect(rows("Bank @⏰[2026-12-23 10:00]", "Bank @⏰[2026-12-24 10:00]")).toEqual(["Bank ⏰ tomorrow 10:00", "Bank ⏰ 24/12/2026 10:00"]);
    expect(rows("Run @⏰[2026-12-28 09:00 weekly:mo]", "Run @⏰[2026-12-28 09:00 weekly:mo 90m]")).toEqual(["Run @⏰[2026-12-28 09:00 weekly:mo]", "Run @⏰[2026-12-28 09:00 weekly:mo 90m]"]);
  });
});

describe("[crit] a change of a tracker says what it takes away", () => {
  const data = (habits: [number, string][], checks: Record<string, Record<string, number[]>> = {}) =>
    JSON.stringify({ habits: habits.map(([id, name]) => ({ id, name })), checks });

  it("names the habits added, taken out and renamed, and counts the days", () => {
    const before = data([[1, "Walk"], [2, "Read"], [3, "Sleep"]], { "2026-12": { 1: [1, 2], 2: [5] } });
    const after = data([[1, "Walk"], [3, "Sleep by 23"], [4, "Stretch"]], { "2026-12": { 1: [1, 2, 22] } });
    expect(habitsChange(before, after)).toEqual({
      habits: [{ name: "Walk", mark: undefined }, { name: "Sleep by 23", mark: "+" }, { name: "Stretch", mark: "+" }, { name: "Read", mark: "-" }, { name: "Sleep", mark: "-" }],
      ticked: 1, unticked: 1,
    });
  });

  it("marks nothing in a new one", () => {
    expect(habitsChange("", data([[1, "Walk"]]))).toEqual({ habits: [{ name: "Walk", mark: undefined }], ticked: 0, unticked: 0 });
  });
});

describe("[crit] a change of an automation says what it takes away", () => {
  const graph = (nodes: [string, string, Record<string, string>][], links: [string, string, string][]) => parseGraph(JSON.stringify({
    version: 1, enabled: false, nodes: nodes.map(([id, kind, params]) => ({ id, kind, params })), links: links.map(([from, port, to]) => ({ from, port, to })),
  }));
  const before = graph(
    [["a", "saved", { folder: "Tasks" }], ["b", "field", { field: "status", op: "is", value: "done" }], ["c", "move", { folder: "Archive" }], ["d", "trash", {}]],
    [["a", "out", "b"], ["b", "yes", "c"], ["b", "no", "d"]],
  );
  const said = (now: NodeGraph) => { const c = graphChange(before, now); return { fresh: [...c.fresh], gone: c.gone.map((n) => n.id) }; };

  it("marks nothing when only the look or the order of the settings is another", () => {
    expect(said(graph(
      [["a", "saved", { folder: "Tasks" }], ["b", "field", { value: "done", op: "is", field: "status" }], ["c", "move", { folder: "Archive" }], ["d", "trash", {}]],
      [["b", "no", "d"], ["b", "yes", "c"], ["a", "out", "b"]],
    ))).toEqual({ fresh: [], gone: [] });
  });

  it("names a block that's added, set otherwise, linked otherwise or taken out", () => {
    expect(said(graph(
      [["a", "saved", { folder: "Tasks" }], ["b", "field", { field: "status", op: "is", value: "done" }], ["c", "move", { folder: "Done" }], ["e", "tag", { tag: "old" }]],
      [["a", "out", "b"], ["b", "yes", "e"], ["e", "yes", "c"]],
    ))).toEqual({ fresh: ["c", "e"], gone: ["c", "d"] });
    expect(said(graph(
      [["a", "saved", { folder: "Tasks" }], ["b", "field", { field: "status", op: "is", value: "done" }], ["c", "move", { folder: "Archive" }], ["d", "trash", {}]],
      [["a", "out", "b"], ["b", "no", "c"], ["b", "yes", "d"]],
    ))).toEqual({ fresh: ["c", "d"], gone: [] });
  });
});

describe("a board and its columns are one card", () => {
  const card = (id: number, change: AiChange, state: "open" | "old" = "open") => ({ id, change, status: { state } });
  const board = (id: number, folder: string) => card(id, { kind: "create", path: `B${id}.base`, content: `folder: ${folder}\ngroupBy: status\ndefaultView: cards\n` });
  const fields = (id: number, folder: string, state?: "old") => card(id, { kind: "folderFields", folder, fields: [{ key: "status", value: "[a, b]" }] }, state);
  const pairs = (...cards: Parameters<typeof boardFields>[0]) => [...boardFields(cards)].map(([b, f]) => [b, f.id]);

  it("pairs them by folder, whatever the case, one to one", () => {
    expect(pairs(fields(1, "Trips"), board(2, "trips"))).toEqual([[2, 1]]);
    expect(pairs(board(1, "Trips"), board(2, "Trips"), fields(3, "Trips"))).toEqual([[1, 3]]);
    expect(pairs(board(1, "."), fields(2, ""))).toEqual([[1, 2]]);
  });

  it("leaves another folder's fields and a replaced card alone", () => {
    expect(pairs(board(1, "Trips"), fields(2, "Work"))).toEqual([]);
    expect(pairs(board(1, "Trips"), fields(2, "Trips", "old"))).toEqual([]);
  });
});
