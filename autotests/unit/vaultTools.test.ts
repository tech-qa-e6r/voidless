import { describe, it, expect } from "vitest";
import {
  runVaultTool, resolveNotePath, toRelative, DEFAULT_LIMITS, VAULT_TOOL_DEFS,
  type VaultToolContext,
} from "../../alt-text-editor/src/ai/vaultTools";

const VAULT = "/vault";
const ctx = (files: Record<string, string>, limits = DEFAULT_LIMITS): VaultToolContext => ({
  files: new Map(Object.entries(files).map(([rel, body]) => [`${VAULT}/${rel}`, body])),
  vaultPath: VAULT,
  skipFolders: ["⚠️ logs"],
  limits,
});

const vault = ctx({
  "plan.md": "# Plan\nShip the editor\nalarms are due friday",
  "Work/notes.md": "alarms alarms alarms\nsecond line",
  "⚠️ logs/error.md": "alarms crashed here",
});

describe("the tool surface", () => {
  it("offers reading and nothing else", () => {
    expect(VAULT_TOOL_DEFS.map((t) => t.name)).toEqual(["search_vault", "read_note", "list_notes"]);
  });

  it("reports an unknown tool instead of throwing", () => {
    expect(runVaultTool(vault, "delete_note", { path: "plan.md" })).toEqual({
      content: 'There is no tool called "delete_note".',
      isError: true,
    });
  });
});

describe("search_vault", () => {
  it("ranks by how often the phrase appears and shows the matching line", () => {
    const out = runVaultTool(vault, "search_vault", { query: "alarms" }).content;
    const lines = out.split("\n");
    expect(lines[0]).toContain('2 note(s) match "alarms"');
    expect(lines[1]).toBe("- Work/notes.md (3): alarms alarms alarms");
    expect(lines[2]).toBe("- plan.md (1): alarms are due friday");
  });

  it("leaves the log folder out of the vault", () => {
    expect(runVaultTool(vault, "search_vault", { query: "crashed" }).content).toBe(
      'No note contains "crashed".',
    );
  });

  it("matches a note by its name too", () => {
    expect(runVaultTool(vault, "search_vault", { query: "plan" }).content).toContain("- plan.md");
  });

  it("refuses an empty query", () => {
    expect(runVaultTool(vault, "search_vault", { query: "  " }).isError).toBe(true);
  });
});

describe("read_note", () => {
  it("reads by relative path, by absolute path and by bare name", () => {
    for (const path of ["Work/notes.md", `${VAULT}/Work/notes.md`, "notes.md"]) {
      expect(runVaultTool(vault, "read_note", { path }).content).toContain("alarms alarms alarms");
    }
  });

  it("says which notes an ambiguous name matches", () => {
    const twins = ctx({ "a/note.md": "one", "b/note.md": "two" });
    const out = runVaultTool(twins, "read_note", { path: "note.md" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("a/note.md, b/note.md");
  });

  it("points a bad path back at the finding tools", () => {
    const out = runVaultTool(vault, "read_note", { path: "nope.md" });
    expect(out.isError).toBe(true);
    expect(out.content).toContain("list_notes");
  });

  it("says out loud when a note is longer than the limit", () => {
    const big = ctx({ "big.md": "x".repeat(50) }, { ...DEFAULT_LIMITS, maxNoteChars: 10 });
    const out = runVaultTool(big, "read_note", { path: "big.md" }).content;
    expect(out).toContain("[This note is 50 characters; the first 10 follow.]");
    expect(out.endsWith("xxxxxxxxxx")).toBe(true);
  });
});

describe("list_notes", () => {
  it("lists the vault, folder-filtered, without the log folder", () => {
    expect(runVaultTool(vault, "list_notes", {}).content).toBe("2 note(s):\nWork/notes.md\nplan.md");
    expect(runVaultTool(vault, "list_notes", { folder: "Work" }).content).toBe("1 note(s):\nWork/notes.md");
    expect(runVaultTool(vault, "list_notes", { folder: "Missing" }).content).toBe('No notes under "Missing".');
  });

  it("says how many it left out", () => {
    const many = ctx(Object.fromEntries([...Array(5)].map((_, i) => [`n${i}.md`, "x"])), { ...DEFAULT_LIMITS, maxList: 2 });
    expect(runVaultTool(many, "list_notes", {}).content).toContain("[3 more not listed]");
  });
});

describe("paths", () => {
  it("strips the vault root and survives not having one", () => {
    expect(toRelative(VAULT, `${VAULT}/a/b.md`)).toBe("a/b.md");
    expect(toRelative(null, "/elsewhere/b.md")).toBe("/elsewhere/b.md");
  });

  it("rejects an empty ask", () => {
    expect(resolveNotePath(vault, "   ")).toEqual({ error: "No path given." });
  });
});
