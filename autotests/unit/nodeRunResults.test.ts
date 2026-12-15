import { describe, it, expect } from "vitest";
import { describeOps } from "../../alt-text-editor/src/automation/nodeLabels";
import { oneNote, type RunDetail } from "../../alt-text-editor/src/automation/useAutomations";

describe("describeOps — what a change is", () => {
  it("fields, tags, text in a few words", () => {
    expect(describeOps([
      { op: "field", key: "status", value: "done" },
      { op: "field", key: "old", value: "", clear: true },
      { op: "tag", tag: "project" },
      { op: "tag", tag: "draft", remove: true },
      { op: "text", text: "## Plan" },
    ])).toBe("status: done, −old, +#project, −#draft, + text");
  });

  it("given the text, only what changes it is said", () => {
    const ops = [
      { op: "field" as const, key: "status", value: "inbox", ifEmpty: true },
      { op: "tag" as const, tag: "inbox" },
    ];
    expect(describeOps(ops, "---\nstatus: active\n---\nx\n")).toBe("+#inbox");
    expect(describeOps([{ op: "line", text: "- a" }, { op: "line", text: "- b" }], "- a\n")).toBe("+ - b");
    // Of a template's fields, only those the note hasn't got.
    const fields = ["status", "project", "due"].map((key) => ({ key, lines: [`${key}:`] }));
    expect(describeOps([{ op: "fields", fields }], "---\nstatus: a\nproject: b\n---\nx\n")).toBe("+ 1 field");
  });

  it("one line shown (cut when long), many counted", () => {
    expect(describeOps([{ op: "line", text: "- [[a]] 2026-10-27" }])).toBe("+ - [[a]] 2026-10-27");
    expect(describeOps([{ op: "line", text: "x".repeat(60) }])).toBe(`+ ${"x".repeat(39)}…`);
    expect(describeOps([{ op: "line", text: "a" }, { op: "line", text: "b" }, { op: "line", text: "c" }])).toBe("+ 3 lines");
  });
});

describe("oneNote — the notice names a single note", () => {
  const d = (x: RunDetail) => x;

  it("a move, a rename, a change", () => {
    expect(oneNote([d({ kind: "move", path: "/v/Archive/Meeting.md", what: "Archive" })])).toBe("“Meeting” → Archive");
    expect(oneNote([d({ kind: "rename", path: "/v/2026 a.md", what: "a" })])).toBe("“a” renamed to “2026 a”");
    expect(oneNote([d({ kind: "edit", path: "/v/a.md", what: "status: done" })])).toBe("“a” status: done");
  });

  it("several things done to the same note say all of them, by its old name", () => {
    expect(oneNote([
      d({ kind: "edit", path: "/v/Done/b.md", what: "status: done" }),
      d({ kind: "rename", path: "/v/Done/b.md", what: "a" }),
      d({ kind: "move", path: "/v/Done/b.md", what: "Done" }),
    ])).toBe("“a” status: done, renamed to “b”, → Done");
  });

  it("two notes, or nothing but a list: no name", () => {
    expect(oneNote([d({ kind: "edit", path: "/v/a.md" }), d({ kind: "edit", path: "/v/b.md" })])).toBeNull();
    expect(oneNote([d({ kind: "list", path: "/v/L.md", what: "3 notes" })])).toBeNull();
    expect(oneNote([d({ kind: "list", path: "/v/L.md" }), d({ kind: "move", path: "/v/X/a.md", what: "X" })])).toBe("“a” → X");
  });
});
