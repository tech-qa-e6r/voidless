import { describe, it, expect } from "vitest";
import { createElement, type ReactElement } from "react";
import { readFileSync } from "fs";
import { resolve } from "path";
import { renderToStaticMarkup } from "react-dom/server";
import { NodeFields, NodeFooter, nodeSummary, nodeWarns, type FieldsContext } from "../../alt-text-editor/src/automation/NodeFields";
import { addNode, emptyGraph, setParam, type NodeKind } from "../../alt-text-editor/src/automation/nodeGraph";

// What a card's fields say under a note's name, as the canvas draws them (no DOM: the
// markup React gives).

const c: FieldsContext = {
  name: "Auto", plan: null, fieldStats: new Map(), vaultFields: [], feeding: new Map(), warnings: new Map(), hasSchedule: false,
  tags: [], folders: [], notes: [], templates: [], vaultPath: "/v",
  set: () => {}, onOpenNote: () => {}, focusCanvas: () => {}, redo: () => {}, upgrade: () => {},
};
const fields = (kind: NodeKind, file: string) => {
  const made = addNode(emptyGraph(), kind, 0, 0);
  const node = setParam(made.graph, made.id, "file", file).nodes[0];
  return renderToStaticMarkup(createElement(() => NodeFields({ node, c }) as ReactElement));
};

describe("the note a block names, under its field (ui-8, engine-8, engine-9)", () => {
  it("{{date}} and {{time}}: today's name, the time without a “:”", () => {
    const html = fields("list", "Log {{date}} {{time}}");
    expect(html).toMatch(/Today it&#x27;s “Log \d{4}-\d{2}-\d{2} \d{4}”/);
  });
  it("another {{…}}: said to stay as typed, not shown as if filled", () => {
    const html = fields("append", "Logs/{{name}}");
    expect(html).not.toContain("Today it&#x27;s");
    expect(html).toContain("Only {{date}} and {{time}} are filled in a note&#x27;s name — {{name}} stays as typed");
  });
  it("Ticked links of “Review/{{date}}” says which note it reads today", () => {
    expect(fields("checked", "Review/{{date}}")).toMatch(/Today it&#x27;s “Review\/\d{4}-\d{2}-\d{2}”/);
  });
});

describe("the block search's greyed rows (ui-2)", () => {
  it("grey the name, not the row with its reason", () => {
    const css = readFileSync(resolve(__dirname, "../../alt-text-editor/src/automation/nodeView.css"), "utf-8");
    const off = /\.nv-search-item--off\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(off).not.toContain("opacity");
    expect(css).toMatch(/\.nv-search-item--off \.nv-search-why\s*\{[^}]*color:/);
  });
});

describe("nodeSummary — a card's line of what its block is set to", () => {
  const block = (kind: NodeKind, params: Record<string, string | number | boolean | string[]>) => {
    let g = emptyGraph();
    const made = addNode(g, kind, 0, 0); g = made.graph;
    for (const [k, v] of Object.entries(params)) g = setParam(g, made.id, k, v);
    return g.nodes[0];
  };
  it("a filter says its condition", () => {
    expect(nodeSummary(block("field", { field: "Rating", op: "is", value: "7/10 ★★★★★★★☆☆☆" }))).toBe("Rating is 7/10 ★★★★★★★☆☆☆");
    expect(nodeSummary(block("field", { field: "status", op: "empty" }))).toBe("status is empty");
    expect(nodeSummary(block("field", {}))).toBe("");
    expect(nodeSummary(block("tag", { tag: "#movie" }))).toBe("#movie");
    expect(nodeSummary(block("words", { op: "less", n: 5 }))).toBe("fewer than 5 words");
    expect(nodeSummary(block("text", { where: "name", op: "contains", value: "draft" }))).toBe("name contains draft");
  });
  it("First N says which end it takes, Set field where it writes", () => {
    expect(nodeSummary(block("limit", { sort: "changed", order: "desc", n: 10 }))).toBe("10 · newest first · by date changed");
    expect(nodeSummary(block("limit", { sort: "created", order: "asc", n: 1 }))).toBe("1 · oldest first · by date created");
    expect(nodeSummary(block("limit", { sort: "name", order: "desc", n: 5 }))).toBe("5 · Z → A");
    expect(nodeSummary(block("setField", { field: "status", op: "set", value: "done", where: "yaml" }))).toBe("YAML · status: done");
    expect(nodeSummary(block("setField", { field: "status", op: "set", value: "done", where: "text" }))).toBe("Text · status: done");
    expect(nodeSummary(block("setField", { field: "status", op: "ifEmpty", value: "inbox", where: "yaml" }))).toBe("YAML · status set if empty inbox");
    expect(nodeSummary(block("setField", { field: "status", op: "clear", value: "x", where: "yaml" }))).toBe("YAML · remove status");
    expect(nodeSummary(block("setField", { where: "yaml" }))).toBe("");
  });
  it("a source its folder (a schedule: when, first), an action where it goes", () => {
    expect(nodeSummary(block("saved", { folder: "Movies" }))).toBe("Movies");
    expect(nodeSummary(block("saved", {}))).toBe("Whole vault");
    expect(nodeSummary(block("saved", { folder: "Movies", except: ["Movies/Ok"] }))).toBe("Movies · 1 exception");
    expect(nodeSummary(block("notes", { time: "9:05", days: ["sa"], except: ["A", "B"] }))).toBe("Sat · 09:05 · 2 exceptions");
    expect(nodeSummary(block("notes", { folder: "Inbox" }))).toBe("Every day · when opened · Inbox");
    expect(nodeSummary(block("move", { folder: "Movies/Ok" }))).toBe("→ Movies/Ok");
    expect(nodeSummary(block("append", { file: "Logs/Done.md" }))).toBe("→ Done");
    expect(nodeSummary(block("appendText", { text: "\n## Plan\nmore" }))).toBe("## Plan");
    expect(nodeSummary(block("trash", {}))).toBe("");
  });
});

describe("nodeWarns — what puts the orange mark on a card", () => {
  const warns = (kind: NodeKind, params: Record<string, string> = {}, more: Partial<FieldsContext> = {}) => {
    const made = addNode(emptyGraph(), kind, 0, 0);
    const node = Object.entries(params).reduce((g, [k, v]) => setParam(g, made.id, k, v), made.graph).nodes[0];
    return nodeWarns(node, { ...c, ...more, ...(more.warnings ? { warnings: new Map([[node.id, ["Built wrong"]]]) } : {}) });
  };
  it("a block still missing a setting, and one that has it", () => {
    expect(warns("move")).toEqual(["Pick a folder — until then it does nothing"]);
    expect(warns("move", { folder: "Archive" })).toEqual([]);
    expect(warns("saved")).toEqual([]);
  });
  it("nothing linked into it", () => {
    const node = addNode(emptyGraph(), "trash", 0, 0).graph.nodes[0];
    expect(nodeWarns(node, c, true)).toEqual(["Not connected — drag a link here from another block's dot"]);
    expect(nodeWarns(node, c)).toEqual([]);
  });
  it("all of them: a typo in a variable, how the graph is built", () => {
    expect(warns("appendText", { text: "{{nmae}}" }, { warnings: new Map() })).toEqual(["Not a variable or a field of any note: {{nmae}}", "Built wrong"]);
  });
});

describe("an old block's foot (Untouched: not on the palette)", () => {
  const foot = (kind: NodeKind) => {
    const node = addNode(emptyGraph(), kind, 0, 0).graph.nodes[0];
    return renderToStaticMarkup(createElement(() => NodeFooter({ node, c }) as ReactElement));
  };
  it("says Date does the same, with a button that makes it Date", () => {
    const html = foot("stale");
    expect(html).toContain("Old block — Date does the same");
    expect(html).toMatch(/<button class="nv-link-btn"[^>]*>replace<\/button>/);
  });
  it("Date itself says nothing of the kind", () => {
    expect(foot("date")).not.toContain("Old block");
  });
});
