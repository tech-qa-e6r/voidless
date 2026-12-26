import { describe, it, expect } from "vitest";
import {
  runVaultTool, resolveNotePath, toRelative, DEFAULT_LIMITS, VAULT_TOOL_DEFS,
  type VaultToolContext,
} from "../../alt-text-editor/src/ai/vaultTools";
import { PROPOSAL_TOOL_DEFS } from "../../alt-text-editor/src/ai/proposals";
import type { FileTemplate } from "../../alt-text-editor/src/fileTemplates";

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

  // [crit] What the model can do is these tools and no others: none takes a note away.
  it("proposes, and never deletes", () => {
    expect(PROPOSAL_TOOL_DEFS.map((t) => t.name)).toEqual([
      "create_file", "edit_file", "set_fields", "move_files", "rename_file", "set_folder_fields", "suggest_text", "voidless_help",
    ]);
    for (const { name, description } of [...VAULT_TOOL_DEFS, ...PROPOSAL_TOOL_DEFS]) {
      expect(`${name} ${description}`).not.toMatch(/delete|remove|trash|erase|overwrite/i);
    }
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

  it("finds a word or a name with an й, kept as one character or as two", () => {
    const odd = ctx({ [`${"Чай".normalize("NFD")}.md`]: "one", "b.md": "пьём чай".normalize("NFD") });
    for (const query of ["чай", "Чай".normalize("NFD")]) {
      expect(runVaultTool(odd, "search_vault", { query }).content).toContain("2 note(s) match");
    }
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

  it("finds a note however its path is written: case, slashes, an é made of two", () => {
    const cafe = ctx({ "Work/Cafe\u0301.md": "au lait", "a.md": "x" });
    for (const path of ["Work/Caf\u00e9.md", "work/cafe\u0301.md", "Work\\Caf\u00e9.md", "./Work//Caf\u00e9.md", "/Work/CAF\u00c9.md", "caf\u00e9.md", `${VAULT}/work/caf\u00e9.md`]) {
      expect(runVaultTool(cafe, "read_note", { path }).content).toBe("# Work/Cafe\u0301.md\nau lait");
    }
  });

  it("takes the note spelled so before one that differs in case", () => {
    const both = ctx({ "Plan.md": "big", "plan.md": "small", "Work/plan.md": "deep" });
    expect(runVaultTool(both, "read_note", { path: "plan.md" }).content).toContain("small");
    expect(runVaultTool(both, "read_note", { path: "Plan.md" }).content).toContain("big");
    expect(runVaultTool(both, "read_note", { path: "PLAN.md" }).content).toContain("matches 2 notes: Plan.md, plan.md");
  });

  it("reads by the absolute path of a Windows vault", () => {
    const win: VaultToolContext = { ...vault, vaultPath: "C:\\Users\\me\\Vault", files: new Map([["C:\\Users\\me\\Vault/Work/plan.md", "text"]]) };
    for (const path of ["Work/plan.md", "Work\\plan.md", "C:\\Users\\me\\Vault\\Work\\plan.md"]) {
      expect(runVaultTool(win, "read_note", { path }).content).toBe("# Work/plan.md\ntext");
    }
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
    expect(runVaultTool(vault, "list_notes", { folder: "Work" }).content).toBe("1 note(s):\nWork/notes.md\nNew notes here get no YAML fields.");
    expect(runVaultTool(vault, "list_notes", { folder: "Missing" }).content).toBe('No notes under "Missing".\nNew notes here get no YAML fields.');
  });

  it("knows a folder however it's written, and the whole vault by a dot", () => {
    for (const folder of ["work", "Work/", "/Work", "./Work", "Work\\"]) {
      expect(runVaultTool(vault, "list_notes", { folder }).content).toContain("1 note(s):\nWork/notes.md");
    }
    for (const folder of ["", ".", "/", "./"]) {
      expect(runVaultTool(vault, "list_notes", { folder }).content).toBe("2 note(s):\nWork/notes.md\nplan.md");
    }
    // "Work" is not a part of "Workshop".
    expect(runVaultTool(ctx({ "Workshop/a.md": "x" }), "list_notes", { folder: "Work" }).content).toContain("No notes");
  });

  it("tells the fields new notes of a folder start with, its parent's too", () => {
    const templates: FileTemplate[] = [
      { id: "1", name: "Work", folders: ["Work", "Home"], fields: [{ key: "status", value: "[todo, done]" }, { key: "due", value: "" }] },
      { id: "2", name: "All", folders: [""], fields: [{ key: "made", value: "{{date}}" }] },
      { id: "3", name: "Nobody's", folders: [], fields: [{ key: "x", value: "" }] },
    ];
    const list = (folder?: string) => runVaultTool({ ...vault, templates }, "list_notes", folder === undefined ? {} : { folder }).content;
    expect(list("Work")).toContain("\nFields of new notes here: status = [todo, done]; due = (empty)");
    expect(list("work/Trips")).toContain("status = [todo, done]");
    // A folder without notes can have fields: a board is made over it.
    expect(list("Home")).toBe('No notes under "Home".\nFields of new notes here: status = [todo, done]; due = (empty)');
    expect(list("Other")).toContain("Fields of new notes here: made = {{date}}");
    expect(list()).toBe("2 note(s):\nWork/notes.md\nplan.md\nFolder fields:\n- Work, Home: status = [todo, done]; due = (empty)\n- (whole vault): made = {{date}}");
  });

  it("names the folders without notes, and no folder of another vault", () => {
    const templates: FileTemplate[] = [
      { id: "1", name: "Work", folders: ["work", "Elsewhere"], fields: [{ key: "status", value: "" }] },
      { id: "2", name: "Other", folders: ["Guide/Tasks"], fields: [{ key: "due", value: "" }] },
    ];
    const folders = ["Work", "Archive", "Archive/2026", "⚠️ logs", "⚠️ logs/old"];
    const list = (files: VaultToolContext) => runVaultTool({ ...files, templates, folders }, "list_notes", {}).content;
    expect(list(vault)).toBe("2 note(s):\nWork/notes.md\nplan.md\nFolders with no notes: Archive, Archive/2026\nFolder fields:\n- work: status = (empty)");
    expect(list(ctx({}))).toBe("There are no notes.\nFolders with no notes: Work, Archive, Archive/2026\nFolder fields:\n- work: status = (empty)");
  });

  // A list cut at its 200th path never got to the last notes of the root: "Чек" wasn't in the
  // answer to "which notes are in the root?".
  it("too many to list: all the ones right there, and how many each folder holds", () => {
    const names = ["Work/a.md", "Work/b.md", "Work/Trips/c.md", "Home/d.md", "plan.md", "Чек.md"];
    const big = { ...ctx(Object.fromEntries(names.map((p) => [p, "x"])), { ...DEFAULT_LIMITS, maxList: 2 }), folders: ["Work", "Work/Trips", "Home", "Empty"] };
    const list = (folder?: string) => runVaultTool(big, "list_notes", folder ? { folder } : {}).content;
    expect(list()).toBe("6 note(s), too many to list at once.\nRight in the root (2):\nplan.md\nЧек.md\nIn its folders (list one to see them):\nHome/ (1)\nWork/ (3)\nFolders with no notes: Empty");
    expect(list("work")).toBe('3 note(s), too many to list at once.\nRight in "Work" (2):\nWork/a.md\nWork/b.md\nIn its folders (list one to see them):\nWork/Trips/ (1)\nNew notes here get no YAML fields.');
    expect(list("Work/Trips")).toContain("1 note(s):\nWork/Trips/c.md");
  });

  it("gives the notes of a long folder a page at a time", () => {
    const many = ctx(Object.fromEntries([...Array(5)].map((_, i) => [`n${i}.md`, "x"])), { ...DEFAULT_LIMITS, maxList: 2 });
    const list = (after?: string) => runVaultTool(many, "list_notes", after ? { after } : {}).content;
    expect(list()).toBe('5 note(s), too many to list at once.\nRight in the root (5):\nn0.md\nn1.md\n[3 more right there: ask again with after = "n1.md"]');
    expect(list("n1.md")).toBe('Right in the root (5), after "n1.md":\nn2.md\nn3.md\n[1 more right there: ask again with after = "n3.md"]');
    expect(list("n3.md")).toBe('Right in the root (5), after "n3.md":\nn4.md');
    expect(list("n4.md")).toContain("(none)");
    // Gone since: on from where it stood.
    expect(list("n2b.md")).toContain("\nn3.md\nn4.md");
    // Named back with its й the other way: on from that very note, none left out.
    const tea = ["Анна.md", "Чай.md".normalize("NFD"), "Чаик.md", "Чек.md"];
    const odd = ctx(Object.fromEntries(tea.map((p) => [p, "x"])), { ...DEFAULT_LIMITS, maxList: 1 });
    expect(runVaultTool(odd, "list_notes", { after: "Чай.md" }).content).toContain("\nЧаик.md\n[1 more right there");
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
