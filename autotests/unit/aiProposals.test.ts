import { describe, expect, it } from "vitest";
import { applyChange, changeAfterMove, type ApplyHost } from "../../alt-text-editor/src/ai/applyChange";
import {
  PROPOSAL_TOOL_DEFS, ProposalDesk, changeLine, mergeChange, safePath, sameTarget, withFields, withFolderFields,
  type AiChange, type DeskContext,
} from "../../alt-text-editor/src/ai/proposals";
import { DEFAULT_LIMITS, runVaultTool } from "../../alt-text-editor/src/ai/vaultTools";
import { parseGraph, serializeGraph, type NodeGraph } from "../../alt-text-editor/src/automation/nodeGraph";
import { parseBase } from "../../alt-text-editor/src/base/parseBase";
import { parseFrontmatter } from "../../alt-text-editor/src/base/frontmatter";
import { fieldsForFolder, templateForFolder, type FileTemplate } from "../../alt-text-editor/src/fileTemplates";
import { parseHabits } from "../../alt-text-editor/src/habits/habitsData";
import { BLOCK_LANGS } from "../../alt-text-editor/src/textStats";

// What the model asks for becomes a card, or an error that says what to mend. A card the
// person gets to see is one the app can carry out, and that loses nothing.

const V = "/Users/me/Vault";
const STATUS: FileTemplate = { id: "t1", name: "Tasks", folders: ["Tasks"], fields: [{ key: "status", value: "[todo, doing, done]" }, { key: "due", value: "" }] };

function desk(files: Record<string, string> = {}, over: Partial<DeskContext> = {}) {
  let cards: AiChange[] = [];
  const d = new ProposalDesk({
    vault: { files: new Map(Object.entries(files).map(([rel, text]) => [`${V}/${rel}`, text])), vaultPath: V, skipFolders: ["🔴 logs"], limits: DEFAULT_LIMITS },
    folders: [], templates: [], hasNote: true, hasText: true,
    onChange: (list) => { cards = list.map((p) => p.change); },
    ...over,
  });
  /** The tool's answer; the test fails when it's an error. */
  const ok = (name: string, input: Record<string, unknown>) => {
    const out = d.run(name, input);
    if (out.isError) throw new Error(`refused: ${out.content}`);
    return out.content;
  };
  /** The error the tool answers with, no card changed by it. */
  const no = (name: string, input: Record<string, unknown>) => {
    const before = JSON.stringify([cards, [...d.vault.files]]);
    const out = d.run(name, input);
    expect(out.isError, `${name} went through: ${out.content}`).toBe(true);
    expect(JSON.stringify([cards, [...d.vault.files]])).toBe(before);
    return out.content;
  };
  return {
    d, ok, no,
    cards: () => cards,
    read: (rel: string) => d.vault.files.get(`${V}/${rel}`),
    create: (path: string, content = "x") => ok("create_file", { path, content }),
    edit: (path: string, old_text: string, new_text: string) => ok("edit_file", { path, edits: [{ old_text, new_text }] }),
    set: (paths: string[], fields: Record<string, string>) => ok("set_fields", { paths, fields: pairs(fields) }),
  };
}
const pairs = (fields: Record<string, string>) => Object.entries(fields).map(([key, value]) => ({ key, value }));

describe("[crit] a path stays in the vault", () => {
  it("is refused outside it, in what's hidden and in what the app doesn't show", () => {
    const { no, cards } = desk({ "a.md": "x" });
    for (const path of [
      "../x.md", "..", "a/../../b.md", "..\\x.md", "/etc/passwd.md", "/Users/me/other/x.md", "/Users/me/Vault/../x.md",
      "C:\\Users\\me\\x.md", "\\\\server\\share\\x.md", "~/x.md", ".git/x.md", "a/.obsidian/x.md", ".md", "Work/.md",
      "🔴 logs/x.md", "🔴 LOGS/x.md", "node_modules/x.md", "target/x.md",
    ]) {
      no("create_file", { path, content: "x" });
      no("move_files", { paths: ["a.md"], folder: path });
      no("rename_file", { path: "a.md", name: path });
    }
    expect(cards()).toEqual([]);
  });

  it("is refused with a name the disk can't take, and one it can is offered", () => {
    const { no } = desk();
    expect(no("create_file", { path: "CON.md", content: "x" })).toContain('"CON-.md" can');
    expect(no("create_file", { path: "a/nul/b.md", content: "x" })).toContain('"nul-" can');
    expect(no("create_file", { path: "Why?.md", content: "x" })).toContain('"Why-.md" can');
    expect(no("create_file", { path: "Books etc./x.md", content: "x" })).toContain('"Books etc" can');
    expect(no("create_file", { path: "Work /x.md", content: "x" })).toContain('"Work" can');
    no("create_file", { path: `${"long ".repeat(60)}.md`, content: "x" });
  });

  it("may be the file's absolute path, or have slashes too many and the other way round", () => {
    for (const path of [`${V}/Work/x.md`, "Work\\x.md", "Work//x.md", "./Work/./x.md", " Work/x.md/ "]) {
      const { create, cards } = desk();
      create(path);
      expect(cards()).toEqual([{ kind: "create", path: "Work/x.md", content: "x" }]);
    }
    const win = "C:\\Users\\me\\Vault";
    expect(safePath("c:\\users\\me\\vault\\Work\\x.md", win, [])).toBe("Work/x.md");
    expect(() => safePath("C:\\Users\\me\\Vault 2\\x.md", win, [])).toThrow();
    expect(["", " ", "/", ".", "./"].map((p) => safePath(p, V, []))).toEqual(["", "", "", "", ""]);
  });

  it("spells a folder as the one that is there: the disk has no second one", () => {
    const there = ["Projects", "Projects/Café", "Cafe\u0301", "a", "A"];
    expect(safePath("projects/x.md", V, [], there)).toBe("Projects/x.md");
    expect(safePath("PROJECTS/Cafe\u0301/New/x.md", V, [], there)).toBe("Projects/Café/New/x.md");
    expect(safePath("Café/x.md", V, [], there)).toBe("Cafe\u0301/x.md");
    // A disk that tells them apart can have both.
    expect(safePath("a/x.md", V, [], there)).toBe("a/x.md");
    expect(safePath("A/x.md", V, [], there)).toBe("A/x.md");
    // Known from the folder list or from a file in it.
    for (const d of [desk({}, { folders: ["Projects"] }), desk({ "Projects/a.md": "" })]) {
      d.create("projects/x.md");
      expect(d.cards()).toEqual([{ kind: "create", path: "Projects/x.md", content: "x" }]);
    }
  });

  it("may be in a folder with a name only made outside the app", () => {
    const { create, edit, cards } = desk({ "C# [old]/a.md": "a" });
    create("C# [old]/b.md");
    edit("C# [old]/a.md", "a", "b");
    expect(cards().map((c) => c.kind)).toEqual(["create", "edit"]);
  });
});

describe("[crit] create_file", () => {
  it("makes a card of each kind, and no other kind of file", () => {
    const { create, no, cards } = desk({ "Tasks/a.md": "---\nstatus: todo\n---\n" });
    create("New/Plan.md", "# Plan");
    create("Tasks.base", "folder: Tasks\ngroupBy: status\ndefaultView: cards");
    create("Walks.habits", '{"habits":[{"id":1,"name":"Walk"}]}');
    create("Sort.node", '{"nodes":[{"id":"n1","kind":"saved"},{"id":"n2","kind":"move","params":{"folder":"Done"}}],"links":[{"from":"n1","port":"out","to":"n2"}]}');
    expect(cards().map((c) => c.kind === "create" && c.path)).toEqual(["New/Plan.md", "Tasks.base", "Walks.habits", "Sort.node"]);
    for (const path of ["x.txt", "x.html", "x", "", "Work/", "x.md.exe", "x.js"]) no("create_file", { path, content: "x" });
  });

  it("writes the extension small: the app lists no other", () => {
    const { create, cards } = desk();
    create("Plan.MD");
    expect(cards()).toEqual([{ kind: "create", path: "Plan.md", content: "x" }]);
  });

  it("never takes the place of a file that is there, however it's spelled", () => {
    const { no, cards } = desk({ "Work/Plan.md": "mine", "Cafe\u0301.md": "mine" });
    expect(no("create_file", { path: "Work/Plan.md", content: "x" })).toContain('"Work/Plan.md" is there already');
    no("create_file", { path: "work/plan.md", content: "x" });
    no("create_file", { path: "Work/PLAN.MD", content: "x" });
    no("create_file", { path: "Café.md", content: "x" });
    expect(cards()).toEqual([]);
  });

  it("asked for the same new file again, keeps one card with the newer text", () => {
    const { create, cards, read } = desk();
    create("Work/Plan.md", "one");
    create("work/plan.md", "two");
    expect(cards()).toEqual([{ kind: "create", path: "Work/Plan.md", content: "two" }]);
    expect(read("Work/Plan.md")).toBe("two");
  });

  it("adds the folder's fields the note doesn't have", () => {
    const { create, cards } = desk({}, { templates: [STATUS] });
    create("Tasks/a.md", "Text\n");
    create("Tasks/b.md", "\n\n---\nstatus: done\nmine: 1\n---\nText\n");
    expect(cards().map((c) => c.kind === "create" && c.content)).toEqual([
      "---\nstatus: todo\ndue: \n---\nText\n",
      "---\nstatus: done\nmine: 1\ndue: \n---\nText\n",
    ]);
  });

  it("refuses YAML that never closes, the folder's fields or not", () => {
    for (const d of [desk(), desk({}, { templates: [STATUS] })]) {
      expect(d.no("create_file", { path: "Tasks/a.md", content: "---\nstatus: done\nText" })).toContain("never closed");
    }
  });

  it("refuses a value that is none of the field's choices, and another name for the field", () => {
    const { create, no } = desk({}, { templates: [STATUS] });
    expect(no("create_file", { path: "Tasks/a.md", content: "---\nstatus: blocked\n---\n" })).toContain("todo, doing, done");
    expect(no("create_file", { path: "Tasks/a.md", content: "---\nStatus: done\n---\n" })).toContain('"status"');
    create("Tasks/a.md", '---\nstatus: "Doing"\n---\n');
    create("Other/a.md", "---\nstatus: blocked\n---\n");
  });

  it("refuses a reminder nobody would get, and takes one that can be read", () => {
    const { create, no, cards } = desk();
    for (const r of ["@⏰[tomorrow 09:00]", "@⏰[2026-13-01 09:00]", "@⏰[2026-02-30 09:00]", "@⏰[2026-01-05 09:00", "@⏰[2026-01-05 09:00 yearly]", "@⏰[2026-01-05]", "@⏰",
      // Read, but as Mondays only and as monthly: what's dropped nobody would hear.
      "@⏰[2026-01-05 09:00 weekly:mo,wed]", "@⏰[2026-01-05 09:00 daily monthly]"]) {
      expect(no("create_file", { path: "a.md", content: `- [ ] Call ${r}\n` })).toContain(r);
    }
    create("a.md", "- [ ] Call @⏰[2026-01-05 09:00]\n- [ ] Run @⏰[2028-02-29 9:00 weekly:mo,we 90m]\n- [ ] Rest @⏰[2026-01-05 09:00 15m daily]\n@⏰ 05.01.2026 9:00\n");
    // The mark some put after an emoji: invisible, and no reminder with it.
    create("b.md", "Call @⏰\uFE0F[2026-01-05 09:00]");
    expect(cards()[1]).toEqual({ kind: "create", path: "b.md", content: "Call @⏰[2026-01-05 09:00]" });
  });

  it("has no drawing or spreadsheet written by the model", () => {
    const { no } = desk();
    for (const lang of BLOCK_LANGS) no("create_file", { path: "a.md", content: `Text\n\`\`\`${lang}\n{}\n\`\`\`\n` });
  });

  it("takes Windows' line breaks as the app's", () => {
    const { create, cards } = desk({}, { templates: [STATUS] });
    create("Tasks/a.md", "---\r\nstatus: done\r\n---\r\nText\r\n");
    expect(cards()).toEqual([{ kind: "create", path: "Tasks/a.md", content: "---\nstatus: done\ndue: \n---\nText\n" }]);
  });
});

describe("[crit] edit_file", () => {
  it("replaces a text found once, and says which wasn't", () => {
    const { ok, no, cards } = desk({ "a.md": "one two two" });
    expect(no("edit_file", { path: "a.md", edits: [{ old_text: "three", new_text: "x" }] })).toContain("isn't in a.md");
    expect(no("edit_file", { path: "a.md", edits: [{ old_text: "two", new_text: "x" }] })).toContain("more than once");
    // One that overlaps itself is there twice too.
    expect(desk({ "a.md": "aaa" }).no("edit_file", { path: "a.md", edits: [{ old_text: "aa", new_text: "b" }] })).toContain("more than once");
    // The second one is wrong: nothing of the first stays.
    expect(no("edit_file", { path: "a.md", edits: [{ old_text: "one", new_text: "1" }, { old_text: "one", new_text: "x" }] })).toContain("edits[1]");
    ok("edit_file", { path: "a.md", edits: [{ old_text: "one", new_text: "1" }, { old_text: "1 two", new_text: "1, 2," }] });
    expect(cards()).toEqual([{ kind: "edit", path: "a.md", before: "one two two", after: "1, 2, two" }]);
  });

  it("refuses edits that change nothing or say nothing", () => {
    const { no } = desk({ "a.md": "one" });
    expect(no("edit_file", { path: "a.md", edits: [{ old_text: "one", new_text: "one" }] })).toContain("changes nothing");
    for (const edits of [[], [null], [{ old_text: "one" }], [{ old_text: 1, new_text: "x" }], "one"]) no("edit_file", { path: "a.md", edits });
    no("edit_file", { path: "b.md", edits: [{ old_text: "", new_text: "x" }] });
  });

  it("puts a text with $& and $1 in as it is", () => {
    const { edit, cards } = desk({ "a.md": "price" });
    edit("a.md", "price", "$& $1 $$ $` \\n");
    expect(cards()[0]).toMatchObject({ after: "$& $1 $$ $` \\n" });
  });

  it("with no old text adds at the end: after a blank line, or right under a list", () => {
    const after = (text: string, add: string) => {
      const { edit, cards } = desk({ "a.md": text });
      edit("a.md", "", add);
      return cards()[0].kind === "edit" && (cards()[0] as Extract<AiChange, { kind: "edit" }>).after;
    };
    expect(after("Text", "More")).toBe("Text\n\nMore\n");
    expect(after("Text\n\n\n", "More\n\n")).toBe("Text\n\nMore\n");
    expect(after("", "More")).toBe("More\n");
    expect(after("Text\n- [ ] a\n", "- [ ] b")).toBe("Text\n- [ ] a\n- [ ] b\n");
    expect(after("1. a", "2. b\n3. c")).toBe("1. a\n2. b\n3. c\n");
    expect(after("- a", "## Next")).toBe("- a\n\n## Next\n");
    // A task still empty keeps the space it's typed after.
    expect(after("- [ ] a\n- [ ] \n", "Text")).toBe("- [ ] a\n- [ ] \n\nText\n");
  });

  it("finds a text over several lines in a file with Windows' line breaks", () => {
    const { edit, cards } = desk({ "a.md": "one\r\ntwo\r\nthree\r\n" });
    edit("a.md", "one\ntwo", "1\r\n2");
    expect(cards()).toEqual([{ kind: "edit", path: "a.md", before: "one\ntwo\nthree\n", after: "1\n2\nthree\n" }]);
  });

  it("joins the first change of a file: one card, from what the file holds", () => {
    const { edit, cards, read } = desk({ "a.md": "one\ntwo" });
    edit("a.md", "one", "1");
    expect(edit("a.md", "two", "2")).toContain("together");
    expect(cards()).toEqual([{ kind: "edit", path: "a.md", before: "one\ntwo", after: "1\n2" }]);
    expect(read("a.md")).toBe("1\n2");
  });

  it("of a new file changes the new file's card", () => {
    const { create, edit, cards } = desk();
    create("New.md", "one");
    edit("New.md", "one", "two");
    expect(cards()).toEqual([{ kind: "create", path: "New.md", content: "two" }]);
  });

  it("taken back leaves no card", () => {
    const { edit, cards } = desk({ "a.md": "one" });
    edit("a.md", "one", "two");
    expect(edit("a.md", "two", "one")).toContain("no card");
    expect(cards()).toEqual([]);
  });

  it("never leaves a board, an automation or a tracker that can't be read", () => {
    const { no, read } = desk({
      "T/a.md": "x",
      "a.base": "folder: T\ndefaultView: table\n",
      "a.node": '{"version":1,"enabled":true,"nodes":[{"id":"n1","kind":"saved"}],"links":[]}',
      "a.habits": '{"habits":[{"id":1,"name":"Walk"}],"checks":{}}',
    });
    no("edit_file", { path: "a.base", edits: [{ old_text: "folder: T\n", new_text: "" }] });
    no("edit_file", { path: "a.base", edits: [{ old_text: "table", new_text: "gantt" }] });
    no("edit_file", { path: "a.node", edits: [{ old_text: "saved", new_text: "save" }] });
    no("edit_file", { path: "a.node", edits: [{ old_text: "[]}", new_text: "[]" }] });
    no("edit_file", { path: "a.habits", edits: [{ old_text: '"id":1', new_text: '"id":"1"' }] });
    no("edit_file", { path: "a.habits", edits: [{ old_text: "", new_text: "more" }] });
    expect(read("a.base")).toBe("folder: T\ndefaultView: table\n");
  });

  it("isn't blamed for what was wrong in the note before", () => {
    const text = "---\nstatus: blocked\nStatus: x\n---\n@⏰[soon] and @⏰ too\nend";
    const { edit, no } = desk({ "Tasks/a.md": text, "rule.md": "---\nText under a rule" }, { templates: [STATUS] });
    edit("Tasks/a.md", "end", "The end");
    edit("rule.md", "Text", "A text");
    // What it breaks itself is its own: half a reminder, a value, the YAML's end.
    const mine = desk({ "Tasks/a.md": "---\nstatus: todo\n---\n@⏰[2026-01-05 09:00]" }, { templates: [STATUS] });
    mine.no("edit_file", { path: "Tasks/a.md", edits: [{ old_text: "09:00", new_text: "9 am" }] });
    mine.no("edit_file", { path: "Tasks/a.md", edits: [{ old_text: "status: todo", new_text: "status: later" }] });
    mine.no("edit_file", { path: "Tasks/a.md", edits: [{ old_text: "todo\n---\n", new_text: "todo\n" }] });
    no("edit_file", { path: "Tasks/a.md", edits: [{ old_text: "end", new_text: "@⏰[later]" }] });
  });

  it("leaves drawings and spreadsheets as they are", () => {
    for (const lang of BLOCK_LANGS) {
      const block = `\`\`\`${lang}\n{"a":[1,2]}\n\`\`\``;
      const { edit, no, cards } = desk({ "a.md": `Text\n\n${block}\n\nEnd\n` });
      no("edit_file", { path: "a.md", edits: [{ old_text: "[1,2]", new_text: "[1]" }] });
      no("edit_file", { path: "a.md", edits: [{ old_text: `${block}\n`, new_text: "" }] });
      no("edit_file", { path: "a.md", edits: [{ old_text: "End", new_text: block }] });
      no("edit_file", { path: "a.md", edits: [{ old_text: `\`\`\`${lang}`, new_text: "```json" }] });
      edit("a.md", "End", "The end");
      expect(cards()).toHaveLength(1);
    }
  });

  it("finds the note by its name, in another case, with its letters composed another way", () => {
    for (const path of ["Caf\u00e9 plan.md", "work/caf\u00e9 plan.md", "Work\\Cafe\u0301 plan.md", `${V}/Work/Cafe\u0301 Plan.md`]) {
      const { edit, cards } = desk({ "Work/Cafe\u0301 plan.md": "a" });
      edit(path, "a", "b");
      expect(cards()).toEqual([{ kind: "edit", path: "Work/Cafe\u0301 plan.md", before: "a", after: "b" }]);
    }
  });
});

describe("[crit] a card of an earlier answer, not applied yet", () => {
  const edited = (before: string, after: string): AiChange => ({ kind: "edit", path: "a.md", before, after });

  it("of a new file: it's read as if it were there, and changed on a card that replaces it", () => {
    const { d, edit, create, cards } = desk({}, { waiting: [{ kind: "create", path: "Trips/Rome.md", content: "Fly\n" }] });
    expect(runVaultTool(d.vault, "read_note", { path: "Rome.md" }).content).toBe("# Trips/Rome.md\nFly\n");
    expect(cards()).toEqual([]);
    edit("Rome.md", "Fly", "Train");
    expect(cards()).toEqual([{ kind: "create", path: "Trips/Rome.md", content: "Train\n" }]);
    create("trips/rome.md", "Bus\n");
    expect(cards()).toEqual([{ kind: "create", path: "Trips/Rome.md", content: "Bus\n" }]);
  });

  it("of a change: the next change has both, from what the file holds", () => {
    const { edit, cards } = desk({ "a.md": "one\ntwo" }, { waiting: [edited("one\ntwo", "1\ntwo")] });
    edit("a.md", "two", "2");
    expect(cards()).toEqual([edited("one\ntwo", "1\n2")]);
    expect(sameTarget(cards()[0], edited("one\ntwo", "1\ntwo"))).toBe(true);
  });

  it("of a note typed in elsewhere since: both are kept", () => {
    const { edit, cards } = desk({ "a.md": "one\ntwo\nthree\nfour, typed" }, { waiting: [edited("one\ntwo\nthree\nfour", "1\ntwo\nthree\nfour")] });
    edit("a.md", "three", "3");
    expect(cards()).toEqual([edited("one\ntwo\nthree\nfour, typed", "1\ntwo\n3\nfour, typed")]);
  });

  it("the vault has moved past: the file is as it is", () => {
    const lines = desk({ "a.md": "uno\ntwo" }, { waiting: [edited("one\ntwo", "1\ntwo")] });
    expect(lines.read("a.md")).toBe("uno\ntwo");
    // A file that came to be there is not the card's.
    const made = desk({ "a.md": "mine" }, { waiting: [{ kind: "create", path: "A.md", content: "theirs" }] });
    expect(made.read("A.md")).toBeUndefined();
    made.no("create_file", { path: "A.md", content: "x" });
    made.edit("a.md", "mine", "ours");
    expect(made.cards()).toEqual([edited("mine", "ours")]);
    // Deleted since, the note doesn't come back with its card.
    expect(desk({}, { waiting: [edited("", "text")] }).read("a.md")).toBeUndefined();
  });

  it("of a board that a card was dragged on since: both are kept", () => {
    const board = "folder: .\ndefaultView: table\nsortBy: a\n", now = `${board}cardOrder:\n  - "Tasks/a.md"\n`;
    const { read } = desk({ "b.base": now }, { waiting: [{ kind: "edit", path: "b.base", before: board, after: board.replace(".", '"Tasks"') }] });
    expect(read("b.base")).toBe(now.replace(".", '"Tasks"'));
  });

  it("of a folder's fields: more of them are one card with both", () => {
    const { ok, cards, create } = desk({}, { waiting: [{ kind: "folderFields", folder: "Trips", fields: [{ key: "status", value: "[idea, booked]" }] }] });
    create("Trips/Rome.md", "Fly\n");
    ok("set_folder_fields", { folder: "trips", fields: pairs({ cost: "", Status: "[idea, booked, done]" }) });
    ok("set_folder_fields", { folder: "Trips", fields: pairs({ cost: "[low, high]" }) });
    expect(cards()).toEqual([
      { kind: "create", path: "Trips/Rome.md", content: "---\nstatus: idea\n---\nFly\n" },
      { kind: "folderFields", folder: "Trips", fields: pairs({ Status: "[idea, booked, done]", cost: "[low, high]" }) },
    ]);
  });

  it("that makes a folder: a board can be over it already", () => {
    const { create } = desk({ "a.md": "" }, { waiting: [{ kind: "move", paths: ["a.md"], folder: "Trips/2027" }] });
    create("Trips.base", "folder: Trips\ndefaultView: table");
  });
});

describe("[crit] a change put together with what was done meanwhile", () => {
  const graph = (over: Partial<NodeGraph>, folder = "Archive"): string => serializeGraph({
    version: 1, enabled: false,
    nodes: [
      { id: "n1", kind: "saved", x: 0, y: 0, params: { folder: "Tasks", except: [] } },
      { id: "n2", kind: "move", x: 300, y: 0, params: { folder } },
    ],
    links: [{ from: "n1", port: "out", to: "n2" }], ...over,
  });

  it("leaves an automation switched off that was turned on since", () => {
    const merged = mergeChange("a.node", graph({}), graph({}, "Done"), graph({ enabled: true }))!;
    expect([parseGraph(merged).enabled, parseGraph(merged).nodes[1].params.folder]).toEqual([false, "Done"]);
    // As it was on the card: nothing to put together.
    expect(mergeChange("a.node", graph({}), graph({}, "Done"), graph({}))).toBe(graph({}, "Done"));
  });

  it("isn't an automation with two blocks of one number", () => {
    const nodes = parseGraph(graph({})).nodes, block = { id: "n3", kind: "move" as const, x: 0, y: 300, params: { folder: "Old" } };
    expect(mergeChange("a.node", graph({}), graph({ nodes: [...nodes, block] }), graph({ nodes: [block, ...nodes] }))).toBeNull();
  });

  it("isn't a board with one setting twice, nor a tracker that can't be read", () => {
    const board = "folder: .\ngroupBy: status\ncolumns:\n  - a\n  - b\n";
    const sorted = board.replace("columns", "sortBy: a\ncolumns");
    expect(mergeChange("b.base", board, sorted, `${board}title: Mine\n`)).toBe(`${sorted}title: Mine\n`);
    expect(mergeChange("b.base", board, sorted, `${board}sortBy: b\n`)).toBeNull();
    const habits = (names: string[], days: number[] = []) => JSON.stringify({ habits: names.map((name, i) => ({ id: i + 1, name })), checks: { "2026-12": { 1: days } } }, null, 2);
    const both = mergeChange("h.habits", habits(["Walk"]), habits(["Walk", "Read"]), habits(["Walk"], [22]))!;
    expect(parseHabits(both)).toEqual(parseHabits(habits(["Walk", "Read"], [22])));
    expect(mergeChange("h.habits", habits(["Walk"]), habits(["Walk", "Read"]), `${habits(["Walk"])}}`)).toBeNull();
  });
});

describe("[crit] set_fields", () => {
  it("writes a value so that it reads back as it was meant", () => {
    const { set, read } = desk({ "a.md": "Text\n" });
    for (const value of [
      "done", "Re: x", "#tag", "yes", "[[Note]]", "[[Note|words]], [[Other]]", "[2027] Report [final]", "a # b", "- x", "{a}", "@me",
      "it's", '15" screen', 'say "hi": now', "C:\\Users", "2026-01-05", "007", "!", "*", "a, b", "два слова", "$& $1", "line\nline",
    ]) {
      set(["a.md"], { key: value });
      expect(parseFrontmatter(read("a.md")!).key).toBe(value);
      expect(read("a.md")!.endsWith("\n---\nText\n")).toBe(true);
    }
    // One given in quotes is YAML already.
    set(["a.md"], { key: '"[[Note]]"' });
    expect(parseFrontmatter(read("a.md")!).key).toBe("[[Note]]");
    set(["a.md"], { key: "" });
    expect(read("a.md")).toBe("---\nkey: \n---\nText\n");
  });

  it("writes a list as a list, each item as it was meant", () => {
    const { set, read } = desk({ "a.md": "Text" });
    const list = (value: string) => { set(["a.md"], { key: value }); return parseFrontmatter(read("a.md")!).key; };
    expect(list("[a, b]")).toEqual(["a", "b"]);
    expect(list('["[[A]]", "x, y", #c, d: e]')).toEqual(["[[A]]", "x, y", "#c", "d: e"]);
    expect(read("a.md")).toContain('key: ["[[A]]", "x, y", "#c", "d: e"]\n');
    expect(list("[]")).toEqual([]);
  });

  it("puts one line in the place of a list on lines of its own, and leaves the rest", () => {
    const { set, cards, read } = desk({ "a.md": "---\ntags:\n  - a\n  - b\n# mine\nstatus: todo\n---\nText\n" });
    set(["a.md"], { tags: "[c]" });
    expect(read("a.md")).toBe("---\ntags: [c]\n# mine\nstatus: todo\n---\nText\n");
    expect(cards()).toEqual([{ kind: "fields", paths: ["a.md"], fields: pairs({ tags: "[c]" }) }]);
  });

  it("takes the note's own spelling of a field, and the last of two values", () => {
    expect(withFields("---\nStatus: todo\n---\n", pairs({ status: "done" }))).toBe("---\nStatus: done\n---\n");
    expect(withFields("---\nStatus: a\nstatus: b\n---\n", pairs({ status: "c" }))).toBe("---\nStatus: a\nstatus: c\n---\n");
    const { ok, cards } = desk({ "a.md": "" });
    ok("set_fields", { paths: ["a.md"], fields: [...pairs({ "status ": "a" }), ...pairs({ status: "b" })] });
    expect(cards()).toEqual([{ kind: "fields", paths: ["a.md"], fields: pairs({ status: "b" }) }]);
  });

  it("leaves a file's line breaks as they are", () => {
    expect(withFields("---\r\na: 1\r\n---\r\nText\r\n", pairs({ b: "2" }))).toBe("---\r\na: 1\r\nb: 2\r\n---\r\nText\r\n");
  });

  it("keeps to the choices of the note's folder, till one is added", () => {
    const { ok, no, set, cards } = desk({ "Tasks/a.md": "", "Tasks/Old/b.md": "", "c.md": "" }, { templates: [STATUS] });
    expect(no("set_fields", { paths: ["c.md", "Tasks/Old/b.md"], fields: pairs({ status: "blocked" }) })).toContain("set_folder_fields");
    set(["c.md"], { status: "blocked" });
    set(["Tasks/a.md"], { status: "DONE", due: "anything" });
    ok("set_folder_fields", { folder: "Tasks", fields: pairs({ status: "[todo, doing, done, blocked]" }) });
    set(["Tasks/a.md", "Tasks/Old/b.md"], { status: "blocked" });
    expect(cards().map((c) => c.kind)).toEqual(["fields", "fields", "folderFields", "fields"]);
  });

  it("is for notes, by names YAML can hold, and only for those it changes", () => {
    const { no, set, cards } = desk({ "a.md": "---\nk: v\n---\n", "b.md": "", "c.base": "folder: .\n" });
    no("set_fields", { paths: ["b.md", "c.base"], fields: pairs({ k: "v" }) });
    no("set_fields", { paths: ["b.md", "gone.md"], fields: pairs({ k: "v" }) });
    no("set_fields", { paths: [], fields: pairs({ k: "v" }) });
    no("set_fields", { paths: ["b.md"], fields: [] });
    for (const key of ["", " ", "a: b", "a\nb", "#a", "- a", "[a", '"a"']) no("set_fields", { paths: ["b.md"], fields: [{ key, value: "v" }] });
    for (const fields of [[{ key: "k" }], [{ key: "k", value: 3 }], ["k: v"], "k: v", undefined]) no("set_fields", { paths: ["b.md"], fields });
    expect(no("set_fields", { paths: ["a.md"], fields: pairs({ k: "v" }) })).toContain("already");
    set(["a.md", "b.md", "b.md"], { k: "v" });
    expect(cards()).toEqual([{ kind: "fields", paths: ["b.md"], fields: pairs({ k: "v" }) }]);
  });

  it("and a change of the same note are one card, whichever comes first", () => {
    const card = [{ kind: "edit", path: "a.md", before: "one", after: "---\nk: v\n---\ntwo" }];
    const first = desk({ "a.md": "one", "b.md": "" });
    first.set(["a.md"], { k: "v" });
    first.edit("a.md", "one", "two");
    expect(first.cards()).toEqual(card);
    const second = desk({ "a.md": "one" });
    second.edit("a.md", "one", "two");
    second.set(["a.md"], { k: "v" });
    expect(second.cards()).toEqual(card);
    // The other notes keep the card of theirs.
    const both = desk({ "a.md": "one", "b.md": "" });
    both.set(["a.md", "b.md"], { k: "v" });
    both.edit("a.md", "one", "two");
    expect(both.cards()).toEqual([{ kind: "fields", paths: ["b.md"], fields: pairs({ k: "v" }) }, ...card]);
  });

  it("of a note only proposed go into its text", () => {
    const { create, set, cards } = desk({ "b.md": "" }, { waiting: [{ kind: "create", path: "Old.md", content: "Old" }] });
    create("New.md", "New");
    set(["New.md", "Old.md", "b.md"], { k: "v" });
    expect(cards()).toEqual([
      { kind: "create", path: "New.md", content: "---\nk: v\n---\nNew" },
      { kind: "create", path: "Old.md", content: "---\nk: v\n---\nOld" },
      { kind: "fields", paths: ["b.md"], fields: pairs({ k: "v" }) },
    ]);
  });
});

describe("[crit] move_files and rename_file", () => {
  it("say what to do about a folder instead of looking for a note called so", () => {
    const { no } = desk({ "Work/a.md": "a" }, { folders: ["Empty"] });
    expect(no("move_files", { paths: ["work/"], folder: "Old" })).toContain('"work/" is a folder: name the files in it.');
    expect(no("rename_file", { path: "Empty", name: "Full" })).toContain('"Empty" is a folder');
    expect(no("rename_file", { path: "Nowhere", name: "x" })).toContain("list_notes");
  });

  it("put a file where it can be read on, and changed on a card by the path it has now", () => {
    const { d, ok, edit, cards, read } = desk({ "a.md": "one\ntwo", "Work/b.md": "b" });
    ok("move_files", { paths: ["a.md"], folder: "work" });
    ok("rename_file", { path: "Work/a.md", name: "Plan" });
    expect(read("a.md")).toBeUndefined();
    expect(runVaultTool(d.vault, "read_note", { path: "Work/Plan.md" }).content).toContain("one");
    edit("Work/Plan.md", "one", "1");
    edit("Work/Plan.md", "two", "2");
    expect(cards()).toEqual([
      { kind: "move", paths: ["a.md"], folder: "Work" },
      { kind: "rename", path: "a.md", to: "Plan.md" },
      { kind: "edit", path: "a.md", before: "one\ntwo", after: "1\n2" },
    ]);
  });

  it("never land on a file that is there, or two on one name", () => {
    const { no, read } = desk({ "a.md": "a", "Work/A.md": "b", "Old/a.md": "c", "c.md": "d" }, { waiting: [{ kind: "create", path: "New/c.md", content: "x" }] });
    expect(no("move_files", { paths: ["a.md"], folder: "Work" })).toContain('"Work" would have two files called "a.md"');
    no("move_files", { paths: ["a.md", "Old/a.md"], folder: "Other" });
    no("move_files", { paths: ["c.md"], folder: "New" });
    no("rename_file", { path: "Old/a.md", name: "a.md" });
    no("rename_file", { path: "c.md", name: "A" });
    expect(read("Work/A.md")).toBe("b");
  });

  it("have a place to go to, and a file to take there", () => {
    const { no } = desk({ "Work/a.md": "a" }, { waiting: [{ kind: "create", path: "New.md", content: "x" }] });
    expect(no("move_files", { paths: ["Work/a.md"], folder: "work/" })).toContain("already");
    no("move_files", { paths: [], folder: "Work" });
    no("move_files", { paths: ["gone.md"], folder: "Work" });
    expect(no("move_files", { paths: ["New.md"], folder: "Work" })).toContain("only proposed");
    expect(no("rename_file", { path: "New.md", name: "Newer" })).toContain("only proposed");
    for (const name of ["", " ", ".md", "Other/a.md", "..", "b\\a.md", "a.md", "a", "CON", "b?"]) no("rename_file", { path: "Work/a.md", name });
  });

  it("move to the top of the vault, and rename with the extension or without, or only the case", () => {
    for (const folder of ["", ".", "/"]) {
      const { ok, cards } = desk({ "Work/a.md": "a", "Work/b.base": "folder: .\n" });
      ok("move_files", { paths: ["Work/a.md", "b.base", "a.md"], folder });
      expect(cards()).toEqual([{ kind: "move", paths: ["Work/a.md", "Work/b.base"], folder: "" }]);
    }
    for (const [name, to] of [["Plan B", "Work/Plan B.md"], ["Plan B.md", "Work/Plan B.md"], ["Ch. 1", "Work/Ch. 1.md"], ["A", "Work/A.md"]]) {
      const { ok, cards } = desk({ "Work/a.md": "a" });
      ok("rename_file", { path: "Work/a.md", name });
      expect(cards()).toEqual([{ kind: "rename", path: "Work/a.md", to }]);
    }
  });

  it("asked for something else, change their card; asked for how it was, take it away", () => {
    const { ok, cards } = desk({ "a.md": "a" });
    ok("rename_file", { path: "a.md", name: "b" });
    ok("rename_file", { path: "b.md", name: "c" });
    ok("move_files", { paths: ["c.md"], folder: "X" });
    ok("move_files", { paths: ["X/c.md"], folder: "Y" });
    expect(cards()).toEqual([{ kind: "rename", path: "a.md", to: "c.md" }, { kind: "move", paths: ["a.md"], folder: "Y" }]);
    ok("rename_file", { path: "Y/c.md", name: "a" });
    expect(ok("move_files", { paths: ["Y/a.md"], folder: "" })).toContain("no card");
    expect(cards()).toEqual([]);
  });

  it("don't free a name for another file: the card may never be applied", () => {
    const { ok, no } = desk({ "Plan.md": "old", "b.md": "b", "Work/x.md": "x" });
    ok("rename_file", { path: "Plan.md", name: "Plan 2025" });
    expect(no("create_file", { path: "plan.md", content: "new" })).toContain('"Plan.md" is a free name only once');
    no("rename_file", { path: "b.md", name: "Plan" });
    ok("rename_file", { path: "Work/x.md", name: "Plan" });
    no("move_files", { paths: ["Work/Plan.md"], folder: "" });
  });
});

describe("[crit] set_folder_fields", () => {
  const colors = { todo: "#3b82f6", done: "#22c55e" };
  const templates: FileTemplate[] = [
    { id: "all", name: "All", folders: [""], fields: [{ key: "created", value: "{{date}}" }] },
    { id: "work", name: "Work", folders: ["Work", "/Home/"], fields: [{ key: "status ", value: "[todo, done]", colors }, { key: "", value: "" }] },
  ];

  it("a folder of its own template: the others and the colours stay", () => {
    const own: FileTemplate[] = [{ id: "t", name: "Mine", folders: ["Work"], fields: [{ key: "status", value: "[todo, done]", colors }, { key: "due", value: "" }] }];
    expect(withFolderFields(own, "work", pairs({ status: "[todo, doing]", cost: "Re: x" }), "new")).toEqual([
      { id: "t", name: "Mine", folders: ["Work"], fields: [{ key: "status", value: "[todo, doing]", colors: { todo: "#3b82f6" } }, { key: "due", value: "" }, { key: "cost", value: '"Re: x"' }] },
    ]);
  });

  it("a folder inside: what it had from its parent stays", () => {
    const next = withFolderFields(templates, "Work/Trips", pairs({ cost: "" }), "new");
    expect(next.slice(0, 2)).toEqual(templates);
    expect(next[2]).toEqual({ id: "new", name: "Trips", folders: ["Work/Trips"], fields: [{ key: "status", value: "[todo, done]", colors }, { key: "cost", value: "" }] });
    expect(templateForFolder("Work/Trips/Rome", next)?.id).toBe("new");
    expect(templateForFolder("Work", next)?.id).toBe("work");
  });

  it("a folder that shares a template: the other folder's fields stay as they are", () => {
    const next = withFolderFields(templates, "Home", pairs({ status: "[later]" }), "new");
    expect(fieldsForFolder("Work", next)).toEqual(fieldsForFolder("Work", templates));
    expect(fieldsForFolder("Home", next)).toEqual([{ key: "status", value: "[later]" }]);
    expect(next.flatMap((t) => t.folders)).toEqual(["", "Work", "Home"]);
  });

  it("the whole vault, with a template of its own or without", () => {
    expect(withFolderFields(templates, "", pairs({ x: "1" }), "new")[0]).toEqual({ id: "all", name: "All", folders: [""], fields: [{ key: "created", value: "{{date}}" }, { key: "x", value: "1" }] });
    expect(withFolderFields([], "", pairs({ x: "1" }), "new")).toEqual([{ id: "new", name: "Vault", folders: [""], fields: [{ key: "x", value: "1" }] }]);
  });

  it("is told with every field a new note there gets, and once is enough", () => {
    const { ok, no, cards } = desk({}, { templates });
    expect(ok("set_folder_fields", { folder: "Work", fields: pairs({ cost: "[low, high]" }) })).toContain('"Work" start with status = [todo, done], cost = [low, high].');
    expect(no("set_folder_fields", { folder: "Work", fields: pairs({ cost: "[low, high]" }) })).toContain("already");
    no("set_folder_fields", { folder: "Work", fields: [] });
    no("set_folder_fields", { folder: "../x", fields: pairs({ a: "b" }) });
    expect(ok("set_folder_fields", { folder: ".", fields: pairs({ a: "b" }) })).toContain("the whole vault");
    expect(cards()).toEqual([
      { kind: "folderFields", folder: "Work", fields: pairs({ cost: "[low, high]" }) },
      { kind: "folderFields", folder: "", fields: pairs({ a: "b" }) },
    ]);
  });
});

describe("[crit] a board", () => {
  // The board finds its cards by the folder's path, letter for letter.
  it("gets its folder as the disk has it, an й in it kept as two characters", () => {
    const yoga = "Йога".normalize("NFD");
    const { create, read } = desk({ [`${yoga}/План.md`]: "x" }, { folders: [yoga] });
    create("Йога.base", "folder: Йога\ndefaultView: table");
    expect(parseBase(read("Йога.base")!).folder).toBe(yoga);
  });

  const vault = () => desk({ "Tasks/a.md": "---\nstatus: todo\n---\n", "C [x]/b.md": "" }, { folders: ["Empty"] });
  const board = (content: string) => ({ path: "New.base", content });

  it("as the app writes it goes through as it is", () => {
    for (const content of [
      'folder: "Tasks"\ncolumns:\n  - "status"\n  - "due"\ngroupBy: status\ndefaultView: cards\n',
      "folder: .\ndefaultView: table\n",
      'folder: "Empty"\ndefaultView: table\n',
      'folder: "C [x]"\ncolumns:\ndefaultView: table\n',
      '---\nfolder: "Tasks"\ndefaultView: table\n---\n',
      '# mine\nfolder: "Tasks"\ntitle: Work\ngroupBy: status\ngroupOrder:\n  - "done"\n  - "todo"\ndefaultView: cards\nsortBy: due\nsortDir: desc\ncardOrder:\n  - "Tasks/a.md"\nfolderFilterMode: exclude\nfolderFilter:\n  - "Old"\n',
    ]) {
      const { ok, cards } = vault();
      expect(ok("create_file", board(content))).toMatch(/they apply it\.$/);
      expect(cards()).toEqual([{ kind: "create", path: "New.base", content }]);
    }
  });

  it("names its folder as it is spelled there", () => {
    for (const [folder, is] of [["tasks", "Tasks"], ["Tasks/", "Tasks"], ["./Tasks", "Tasks"], [`${V}/Tasks`, "Tasks"], ["'Empty'", "Empty"], ["./", "."]]) {
      const { ok, cards } = vault();
      ok("create_file", board(`folder: ${folder}\ndefaultView: table`));
      const [card] = cards();
      expect(card.kind === "create" && parseBase(card.content)).toEqual({ folder: is, defaultView: "table" });
    }
  });

  it("can't be over a folder that isn't there, unless it's proposed a moment ago", () => {
    const { ok, no, create } = vault();
    for (const folder of ["Trips", "/Tasks", "../Tasks", ".obsidian", "Tasks/a.md", '""', ""]) no("create_file", board(`folder: ${folder}\ndefaultView: table`));
    no("create_file", board("defaultView: table"));
    create("Trips/2027/Rome.md");
    ok("create_file", { path: "Trips.base", content: "folder: Trips\ndefaultView: table" });
    ok("set_folder_fields", { folder: "Books", fields: pairs({ status: "[to read, read]" }) });
    ok("create_file", { path: "Books.base", content: "folder: Books\ngroupBy: status\ndefaultView: cards" });
  });

  it("is refused when the app would read it otherwise, or not at all", () => {
    const { no } = vault();
    const wrong = (lines: string) => no("create_file", board(`folder: Tasks\n${lines}`));
    expect(wrong("defaultView: cards")).toContain("groupBy");
    expect(no("create_file", { path: "Books.base", content: "defaultView: table" })).toContain('A board needs "folder"');
    expect(wrong("defaultView: cards\ngroupBy:")).toContain("groupBy");
    expect(wrong("defaultView: kanban\ngroupBy: status")).toContain("cards or table");
    expect(wrong("columns: [status, due]")).toContain('columns:\n  - "one"');
    expect(wrong("columns: status")).toContain("list");
    expect(wrong("sortDir: down")).toContain("asc or desc");
    expect(wrong("groupBy:\n  - status")).toContain("same line");
    expect(wrong("view: cards")).toContain('no "view"');
    expect(wrong("Here is your board!")).toContain("Here is your board!");
    no("create_file", board("```yaml\nfolder: Tasks\ndefaultView: table\n```"));
    no("create_file", board("---\nfolder: Tasks\ndefaultView: table\n---\nsortBy: due\n"));
    no("create_file", board("---\nfolder: Tasks\ndefaultView: table\n"));
    no("create_file", board('{"folder":"Tasks"}'));
    no("create_file", board(""));
  });

  it("keeps what's odd in it already when something else changes", () => {
    const text = "folder: Gone\nnewKey: 1\nMy remark\ndefaultView: table\n";
    const { edit, no, cards } = desk({ "a.base": text });
    edit("a.base", "table", "table\nsortBy: due");
    expect(cards()).toMatchObject([{ kind: "edit", after: "folder: Gone\nnewKey: 1\nMy remark\ndefaultView: table\nsortBy: due\n" }]);
    no("edit_file", { path: "a.base", edits: [{ old_text: "Gone", new_text: "Gone too" }] });
  });

  it("whose columns would come from nothing is told so", () => {
    const { ok } = vault();
    const kanban = (field: string, folder = "Tasks") => ok("create_file", board(`folder: ${folder}\ngroupBy: ${field}\ndefaultView: cards`));
    expect(kanban("status")).not.toContain("set_folder_fields");
    expect(kanban("Status")).toContain("set_folder_fields");
    expect(kanban("status", "Empty")).toContain("set_folder_fields");
    ok("set_folder_fields", { folder: "Empty", fields: pairs({ status: "[a, b]" }) });
    expect(kanban("status", "Empty")).not.toContain("set_folder_fields");
  });
});

describe("a habit tracker", () => {
  const walk = '{"habits":[{"id":1,"name":"Walk"}],"checks":{"2026-02":{"1":[28,3,3]}}}';

  it("is written as the app writes it", () => {
    const { create, cards } = desk();
    create("Walks.habits", walk);
    const [card] = cards();
    expect(card.kind === "create" && parseHabits(card.content)).toEqual({ habits: [{ id: 1, name: "Walk" }], nextId: 2, checks: { "2026-02": { 1: [3, 28] } } });
  });

  it("with something the app would leave out is sent back", () => {
    const { no } = desk();
    const wrong = (content: string) => no("create_file", { path: "a.habits", content });
    expect(wrong('{"habits":[{"id":"1","name":"Walk"}]}')).toContain("whole number");
    expect(wrong('{"habits":[{"id":1,"name":"Walk"},{"id":1,"name":"Read"}]}')).toContain("Two habits");
    expect(wrong(walk.replace("28,3,3", "29"))).toContain("1 to 28");
    expect(wrong(walk.replace("2026-02", "2026-2"))).toContain("YYYY-MM");
    expect(wrong(walk.replace('{"1":[', '{"2":['))).toContain("habit 2");
    for (const content of ["", "{}", "null", "[]", '{"habits":[]}', '{"habits":[{"id":1,"name":" "}]}', "- Walk", walk.slice(1)]) wrong(content);
  });

  it("isn't blamed for what it had before", () => {
    const old = walk.replace("}]", '},{"id":1,"name":"Old"}]');
    const { edit, no, cards } = desk({ "a.habits": old });
    edit("a.habits", "Walk", "Run");
    expect(cards()).toHaveLength(1);
    no("edit_file", { path: "a.habits", edits: [{ old_text: "Run", new_text: "" }] });
  });
});

describe("[crit] an automation", () => {
  const text = JSON.stringify({ version: 1, enabled: true, nodes: [{ id: "n1", kind: "saved", x: 5, y: 7, params: { folder: "Tasks" } }, { id: "n2", kind: "move", x: 300, y: 7, params: { folder: "Done" } }], links: [{ from: "n1", port: "out", to: "n2" }], seq: 4 });

  it("changed is off, its blocks where they were", () => {
    const { edit, cards } = desk({ "Tasks/x.md": "", "a.node": text });
    edit("a.node", '"folder":"Done"', '"folder":"Archive"');
    const [card] = cards();
    const graph = parseGraph(card.kind === "edit" ? card.after : "");
    expect(graph).toEqual({ ...parseGraph(text), enabled: false, nodes: [expect.objectContaining({ x: 5, y: 7 }), expect.objectContaining({ x: 300, params: { folder: "Archive" } })] });
  });

  it("is turned on by the person only", () => {
    const off = JSON.stringify(parseGraph(text.replace("true", "false")), null, 2);
    expect(desk({ "a.node": off }).no("edit_file", { path: "a.node", edits: [{ old_text: '"enabled": false', new_text: '"enabled": true' }] })).toContain("Only the person");
  });

  it("that can't work comes back with what's wrong, and with the guide once", () => {
    const { ok, no } = desk();
    const wrong = { path: "a.node", content: '{"nodes":[{"id":"n1","kind":"onSave"}]}' };
    const said = no("create_file", wrong);
    expect(said).toContain('no block kind "onSave"');
    expect(said).toContain("An automation is a JSON file");
    expect(no("create_file", wrong)).not.toContain("An automation is a JSON file");
    const asked = desk();
    asked.ok("voidless_help", { topic: "automations" });
    expect(asked.no("create_file", wrong)).not.toContain("An automation is a JSON file");
    expect(ok("voidless_help", { topic: "features" })).toContain("Voidless");
  });

  it("that looks in a folder that isn't there is told so; one it moves to is made", () => {
    const { create } = desk({ "Tasks/x.md": "" });
    const graph = (folder: string) => JSON.stringify({ nodes: [{ id: "n1", kind: "saved", params: { folder, except: ["tasks", "Old"] } }, { id: "n2", kind: "move", params: { folder: "Done" } }], links: [{ from: "n1", port: "out", to: "n2" }] });
    expect(create("a.node", graph("/Tasks/"))).toMatch(/Worth fixing:\n- n1: there is no folder "Old"\.$/);
    expect(create("a.node", graph("Taks"))).toContain('no folder "Taks"');
  });

  it("only on a card so far may give a block's number to another", () => {
    const content = '{"nodes":[{"id":"n1","kind":"saved"},{"id":"n2","kind":"rename"}],"links":[{"from":"n1","port":"out","to":"n2"}]}';
    const edits = [{ old_text: '"rename"', new_text: '"appendText"' }, { old_text: '"name": "{{created}} {{name}}"', new_text: '"text": "Hi"' }];
    const { ok, create, cards } = desk();
    create("a.node", content);
    ok("edit_file", { path: "a.node", edits });
    expect(cards()).toMatchObject([{ kind: "create", content: expect.stringContaining('"text": "Hi"') }]);
    // In a file the journal may know what n2 did.
    expect(desk({ "a.node": JSON.stringify(parseGraph(content), null, 2) }).no("edit_file", { path: "a.node", edits })).toContain("n3 or higher");
  });
});

describe("suggest_text", () => {
  it("goes over the attached text, or beside it when there's none", () => {
    const { ok, cards } = desk();
    ok("suggest_text", { text: "\n\n\t- [ ] sub-task\n\n", mode: "replace" });
    ok("suggest_text", { text: "More", mode: "add" });
    // The first line's indent stays: it may be a sub-task in the place of one.
    expect(cards()).toEqual([{ kind: "text", text: "\t- [ ] sub-task", mode: "replace" }, { kind: "text", text: "More", mode: "add" }]);
    const none = desk({}, { hasText: false });
    none.ok("suggest_text", { text: "More", mode: "replace" });
    expect(none.cards()).toEqual([{ kind: "text", text: "More", mode: "add" }]);
  });

  it("needs a note, a text and reminders that can be read", () => {
    expect(desk({}, { hasNote: false }).no("suggest_text", { text: "a", mode: "add" })).toContain("create_file");
    const { no } = desk();
    no("suggest_text", { text: " \n ", mode: "add" });
    no("suggest_text", { text: "Call @⏰[soon]", mode: "add" });
  });
});

describe("the tools", () => {
  it("answer a call that isn't right instead of throwing", () => {
    const { d, no } = desk({ "a.md": "a" });
    expect(d.has("delete_file")).toBe(false);
    expect(no("delete_file", { path: "a.md" })).toContain("no tool");
    for (const { name } of PROPOSAL_TOOL_DEFS) {
      expect(d.has(name)).toBe(true);
      no(name, {});
    }
    no("move_files", { paths: "a.md", folder: "x" });
    no("move_files", { paths: [1], folder: "x" });
  });

  it("show the reading tools the vault with the cards in it", () => {
    const { d, create, edit, ok } = desk({ "Work/a.md": "one" });
    create("Work/b.md", "a kayak");
    edit("Work/a.md", "one", "a canoe");
    ok("set_folder_fields", { folder: "Work", fields: pairs({ status: "[a, b]" }) });
    expect(runVaultTool(d.vault, "search_vault", { query: "kayak" }).content).toContain("Work/b.md");
    expect(runVaultTool(d.vault, "read_note", { path: "Work/a.md" }).content).toContain("a canoe");
    expect(runVaultTool(d.vault, "list_notes", { folder: "Work" }).content).toBe("2 note(s):\nWork/a.md\nWork/b.md\nFields of new notes here: status = [a, b]");
    expect(d.choices("Work", "status")).toEqual(["a", "b"]);
    expect(d.choices("", "status")).toEqual([]);
  });

  it("leave the vault they were given alone", () => {
    const files = new Map([[`${V}/a.md`, "a"]]);
    const { edit, create } = desk({}, { vault: { files, vaultPath: V, skipFolders: [], limits: DEFAULT_LIMITS } });
    edit("a.md", "a", "b");
    create("b.md");
    expect([...files]).toEqual([[`${V}/a.md`, "a"]]);
  });
});

describe("a newer card", () => {
  const fields = (paths: string[], ...keys: string[]): AiChange => ({ kind: "fields", paths, fields: keys.map((key) => ({ key, value: "x" })) });

  it("stands for an older one about the same thing", () => {
    expect(sameTarget({ kind: "create", path: "a.md", content: "" }, { kind: "edit", path: "A.md", before: "", after: "x" })).toBe(true);
    expect(sameTarget({ kind: "folderFields", folder: "A", fields: [] }, { kind: "folderFields", folder: "a", fields: [] })).toBe(true);
    expect(sameTarget({ kind: "rename", path: "a.md", to: "b.md" }, { kind: "rename", path: "a.md", to: "c.md" })).toBe(true);
    expect(sameTarget({ kind: "move", paths: ["a.md", "b.md"], folder: "X" }, { kind: "move", paths: ["b.md", "a.md"], folder: "Y" })).toBe(true);
    expect(sameTarget(fields(["a.md"], "status"), fields(["a.md"], "status"))).toBe(true);
  });

  it("leaves one about something else", () => {
    expect(sameTarget({ kind: "edit", path: "a.md", before: "", after: "x" }, { kind: "edit", path: "b/a.md", before: "", after: "x" })).toBe(false);
    expect(sameTarget({ kind: "edit", path: "a.md", before: "", after: "x" }, { kind: "rename", path: "a.md", to: "b.md" })).toBe(false);
    expect(sameTarget({ kind: "move", paths: ["a.md"], folder: "X" }, { kind: "move", paths: ["a.md", "b.md"], folder: "X" })).toBe(false);
    expect(sameTarget(fields(["a.md"], "status"), fields(["a.md"], "due"))).toBe(false);
    expect(sameTarget(fields(["a.md", "b.md"], "status"), fields(["a.md"], "status"))).toBe(false);
    expect(sameTarget({ kind: "text", text: "a", mode: "add" }, { kind: "text", text: "a", mode: "add" })).toBe(false);
  });

  it("is told to the model in a few words", () => {
    expect(changeLine({ kind: "fields", paths: ["1.md", "2.md", "3.md", "4.md", "5.md"], fields: pairs({ status: "done", due: "" }) })).toBe("status = done, due = (empty) for 1.md, 2.md, 3.md and 2 more");
    expect(changeLine({ kind: "move", paths: ["a.md"], folder: "" })).toBe("a.md into the top of the vault");
    expect(changeLine({ kind: "folderFields", folder: "", fields: pairs({ a: "b" }) })).toBe("fields of new notes in the vault: a = b");
  });
});

describe("[crit] the cards applied", () => {
  /** The vault on a disk, cards applied to it as the window does: the ones still open
   *  follow a file one of them moved. */
  function disk(files: Record<string, string>, templates: FileTemplate[] = []) {
    const at = new Map(Object.entries(files).map(([rel, text]) => [`${V}/${rel}`, text]));
    const dirs = new Set([V]);
    const parent = (p: string) => p.slice(0, p.lastIndexOf("/"));
    const made = (dir: string) => { for (let d = dir; d.length > V.length; d = parent(d)) dirs.add(d); };
    for (const p of at.keys()) made(parent(p));
    const moves: { from: string; to: string }[] = [];
    const go = (from: string, to: string) => {
      if (!at.has(from) || at.has(to)) return null;
      at.set(to, at.get(from)!); at.delete(from); made(parent(to)); moves.push({ from, to });
      return { from, to };
    };
    const host: ApplyHost = {
      root: V,
      exists: async (p) => at.has(p) || dirs.has(p),
      list: async () => [],
      mkdir: async (d) => made(d),
      read: async (p) => at.get(p)!,
      write: async (p, text) => { at.set(p, text); },
      trash: async () => {},
      move: async (paths, folder) => paths.flatMap((p) => go(p, `${folder}${p.slice(p.lastIndexOf("/"))}`) ?? []),
      rename: async (p, name) => go(p, `${parent(p)}/${name}`)?.to ?? false,
      templates: () => templates,
      saveTemplates: async (next) => { templates = next; },
      rescan: async () => {},
    };
    return {
      files: () => Object.fromEntries([...at].sort(([a], [b]) => (a < b ? -1 : 1))),
      templates: () => templates.map(({ id: _id, ...t }) => t),
      async apply(cards: AiChange[]) {
        let open = cards;
        while (open.length) {
          const [card, ...rest] = open;
          moves.length = 0;
          if (card.kind !== "text") await applyChange(card, host);
          open = rest.map((c) => moves.reduce((now, m) => changeAfterMove(now, V, m), c));
        }
      },
    };
  }
  const orders = <T,>(list: T[]): T[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));

  it("in any order make the vault the model was shown", async () => {
    const files = {
      "a.md": "---\nstatus: todo\n---\nred\ngreen\nblue\nblack\n",
      "b.md": "---\nstatus: todo\ndue: \n---\nb\n",
      "Work/c.md": "c\r\nd\r\n",
      "Tasks/e.md": "---\nstatus: todo\ndue: \n---\ne\n",
    };
    const { d, ok, set, edit, create, cards } = desk(files, { templates: [STATUS] });
    set(["a.md", "b.md"], { status: "done" });
    edit("a.md", "red", "RED");
    ok("move_files", { paths: ["a.md", "b.md"], folder: "work" });
    edit("Work/a.md", "blue", "BLUE");
    ok("rename_file", { path: "Work/b.md", name: "B2" });
    set(["Work/B2.md", "Work/c.md"], { due: "[[Plan]]" });
    create("tasks/New.md", "New\n");
    set(["Tasks/New.md"], { status: "doing" });
    ok("set_folder_fields", { folder: "Tasks", fields: pairs({ status: "[todo, doing, done, later]" }) });
    create("Tasks.base", "folder: tasks\ngroupBy: status\ndefaultView: cards");
    expect(cards()).toHaveLength(8);

    const shown = Object.fromEntries([...d.vault.files].sort(([p], [q]) => (p < q ? -1 : 1)).map(([p, text]) => [p, text.replace(/\r\n/g, "\n")]));
    // Every order of five of them after the rest, both ways round.
    for (const list of [cards(), [...cards()].reverse()]) {
      for (const some of orders(list.slice(3))) {
        const v = disk(files, [STATUS]);
        await v.apply([...some, ...list.slice(0, 3)]);
        const now = v.files();
        expect(now[`${V}/Work/c.md`]).toBe("---\r\ndue: \"[[Plan]]\"\r\n---\r\nc\r\nd\r\n");
        expect(Object.fromEntries(Object.entries(now).map(([p, text]) => [p, text.replace(/\r\n/g, "\n")]))).toEqual(shown);
        expect(v.templates()).toEqual([{ name: "Tasks", folders: ["Tasks"], fields: [{ key: "status", value: "[todo, doing, done, later]" }, { key: "due", value: "" }] }]);
      }
    }
  });
});
