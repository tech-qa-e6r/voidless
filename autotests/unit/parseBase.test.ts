import { describe, it, expect } from "vitest";
import { parseBase } from "../../alt-text-editor/src/base/parseBase";

describe("parseBase", () => {
  it("parses scalar keys", () => {
    const cfg = parseBase("folder: notes/projects\ndefaultView: cards\ngroupBy: status");
    expect(cfg.folder).toBe("notes/projects");
    expect(cfg.defaultView).toBe("cards");
    expect(cfg.groupBy).toBe("status");
  });

  it("parses list keys (columns, groupOrder)", () => {
    const cfg = parseBase("columns:\n  - status\n  - priority\ngroupOrder:\n  - backlog\n  - in progress\n  - done");
    expect(cfg.columns).toEqual(["status", "priority"]);
    expect(cfg.groupOrder).toEqual(["backlog", "in progress", "done"]);
  });

  it("strips surrounding quotes on scalars and list items", () => {
    const cfg = parseBase('title: "My Base"\ncolumns:\n  - "status"');
    expect(cfg.title).toBe("My Base");
    expect(cfg.columns).toEqual(["status"]);
  });

  it("ignores comments and blank lines", () => {
    const cfg = parseBase("# a comment\n\nfolder: work\n\n# trailing");
    expect(cfg.folder).toBe("work");
  });

  it("reads keys inside --- frontmatter fences", () => {
    const cfg = parseBase("---\nfolder: work\ndefaultView: table\n---");
    expect(cfg.folder).toBe("work");
    expect(cfg.defaultView).toBe("table");
  });

  it("defaults folder to empty string when absent", () => {
    expect(parseBase("groupBy: status").folder).toBe("");
  });

  it("lists: a key declared again starts over, items go to the latest list key only", () => {
    const cfg = parseBase([
      "cardOrder:", "  - a.md", "  - 'b.md'", "groupBy: status", "- stray", "columns:", "  - x",
      "cardOrder:", "  - c.md", "# note", "", "  - d.md", "folder: work",
    ].join("\n")) as unknown as Record<string, unknown>;
    expect(cfg).toEqual({ folder: "work", cardOrder: ["c.md", "d.md"], groupBy: "status", columns: ["x"] });
  });

  it("a board with a huge manual card order opens at once", () => {
    const content = "folder: .\ncardOrder:\n" + "  - a.md\n".repeat(20_000); // copied per item: ~1.4 s
    const t0 = performance.now();
    const cfg = parseBase(content);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(cfg.cardOrder).toHaveLength(20_000);
  });
});
