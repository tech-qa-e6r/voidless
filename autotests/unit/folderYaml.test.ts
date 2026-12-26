import { describe, it, expect } from "vitest";
import {
  folderYamlFields, sameYamlFields, conformFrontmatter, remapRelFolder, planDroppedKeys,
} from "../../alt-text-editor/src/folderYaml";

const kanban = [{ key: "Status", value: "[todo, doing, done]" }, { key: "Priority", value: "[low, high]" }];
const notes = [{ key: "Status", value: "[draft, done]" }, { key: "Source", value: "" }];

describe("folderYamlFields", () => {
  const tpl = [{ id: "k", name: "Kanban", folders: ["Work"], fields: kanban }];
  it("File Template only inside its marked subtree", () => {
    expect(folderYamlFields("Work/Board", tpl, null)).toEqual(kanban);
    expect(folderYamlFields("Home", tpl, null)).toEqual([]);
  });
  it("adds the mapped note template's keys, File Template wins on a clash", () => {
    const got = folderYamlFields("Work", tpl, notes);
    expect(got.map((f) => f.key)).toEqual(["Status", "Priority", "Source"]);
    expect(got[0].value).toBe("[todo, doing, done]");
  });
});

describe("conformFrontmatter", () => {
  const card = "---\nStatus: done\nPriority: high\ntags: work\n---\nbody\n";

  it("into a folder without YAML: template keys go, hand-written keys stay", () => {
    expect(conformFrontmatter(card, kanban, [])).toBe("---\ntags: work\n---\nbody\n");
  });
  it("strips the block when nothing else is left", () => {
    expect(conformFrontmatter("---\nStatus: done\n---\nbody\n", kanban, [])).toBe("body\n");
  });
  it("into a folder with YAML: missing keys get defaults", () => {
    expect(conformFrontmatter("body\n", [], kanban)).toBe("---\nStatus: todo\nPriority: low\n---\nbody\n");
  });
  it("shared key keeps a value that's valid in the new folder, else the new default", () => {
    expect(conformFrontmatter(card, kanban, notes)).toBe("---\nStatus: done\ntags: work\nSource: \n---\nbody\n");
    const doing = "---\nStatus: doing\n---\n";
    expect(conformFrontmatter(doing, kanban, notes)).toBe("---\nStatus: draft\nSource: \n---\n");
  });
  // getFmFieldRaw reads a list's key line as "" — no option — and the first option was
  // written over the whole list. "Update metadata" goes through here too.
  it("an options field holding a list on lines of its own keeps it", () => {
    const opts = [{ key: "status", value: "[todo, done]" }, { key: "tags", value: "[project, area]" }];
    const listy = "---\nstatus:\n- done\ntags:\n- x\n- y\n---\nbody\n";
    expect(conformFrontmatter(listy, opts, opts)).toBe(listy);
    expect(conformFrontmatter(listy, [], opts)).toBe(listy);
    const indented = "---\ntags:\n  - x\nstatus:\n  - nope\n---\n";
    expect(conformFrontmatter(indented, [], opts)).toBe(indented);
    // An empty one still gets the default, a one-line value is still checked.
    expect(conformFrontmatter("---\nstatus:\n\ntags: x\n---\n", [], opts)).toBe("---\nstatus: todo\n\ntags: project\n---\n");
  });

  it("a dropped field takes only its own lines, not \"- …\" ones under its value", () => {
    const doc = "---\nDate: 28/10/2026\n- bought milk\n- called mom\n---\nbody\n";
    expect(conformFrontmatter(doc, [{ key: "Date", value: "" }], [])).toBe("---\n- bought milk\n- called mom\n---\nbody\n");
  });

  it("leaves a list value of a shared key alone", () => {
    const listy = "---\ntags:\n  - a\n  - b\n---\n";
    const tpl = [{ key: "tags", value: "" }];
    expect(conformFrontmatter(listy, tpl, tpl)).toBe(listy);
  });
});

describe("sameYamlFields / remapRelFolder", () => {
  it("compares key and value in order", () => {
    expect(sameYamlFields(kanban, [...kanban])).toBe(true);
    expect(sameYamlFields(kanban, notes)).toBe(false);
  });
  it("re-points a folder and its subtree only", () => {
    expect(remapRelFolder("Work", "Work", "Archive/Work")).toBe("Archive/Work");
    expect(remapRelFolder("Work/Board", "Work", "Old")).toBe("Old/Board");
    expect(remapRelFolder("Workshop", "Work", "Old")).toBe("Workshop");
    expect(remapRelFolder("", "Work", "Old")).toBe("");
  });
});

describe("planDroppedKeys — what closing the YAML window takes out of notes", () => {
  const tasks = { id: "t", name: "Tasks", folders: ["Projects"], fields: [{ key: "status", value: "[todo, done]" }, { key: "tags", value: "" }] };
  const reading = { id: "r", name: "Reading", folders: ["Books/Sci-fi"], fields: [{ key: "tags", value: "" }] };

  it("only in the folders of the template that dropped the key, not the whole vault", () => {
    const after = [{ ...tasks, fields: [tasks.fields[0]] }];
    const plan = planDroppedKeys([tasks], after)!;
    expect(plan.keys).toEqual(["tags"]);
    expect(plan.folders).toEqual(["Projects"]);
    expect(plan.keysFor("Projects")).toEqual(["tags"]);
    expect(plan.keysFor("Projects/Sub")).toEqual(["tags"]);
    // Books/Dune.md or the root's notes: tags typed by hand there stay.
    expect(plan.keysFor("Books")).toEqual([]);
    expect(plan.keysFor("")).toEqual([]);
  });

  it("a note whose template still has the key keeps it", () => {
    const before = [{ ...tasks, folders: ["Books"] }, reading];
    const after = [{ ...tasks, folders: ["Books"], fields: [tasks.fields[0]] }, reading];
    const plan = planDroppedKeys(before, after)!;
    expect(plan.keysFor("Books")).toEqual(["tags"]);
    expect(plan.keysFor("Books/Sci-fi")).toEqual([]);
  });

  it("the folders it had when the window opened count too, and a deleted template's", () => {
    const moved = planDroppedKeys([tasks], [{ ...tasks, folders: ["Work"], fields: [] }])!;
    expect(moved.folders).toEqual(["Projects", "Work"]);
    expect(moved.keysFor("Projects")).toEqual(["status", "tags"]);
    const gone = planDroppedKeys([tasks, reading], [reading])!;
    expect(gone.keys).toEqual(["status", "tags"]);
    expect(gone.folders).toEqual(["Projects"]);
    expect(gone.keysFor("Books/Sci-fi")).toEqual([]);
  });

  it("a folder inside another one listed is looked through with it; the root covers all", () => {
    const a = { id: "a", name: "A", folders: ["Work", "Work/Board"], fields: [{ key: "x", value: "" }] };
    expect(planDroppedKeys([a], [{ ...a, fields: [] }])!.folders).toEqual(["Work"]);
    const root = { ...a, folders: ["", "Work"] };
    expect(planDroppedKeys([root], [{ ...root, fields: [] }])!.folders).toEqual([""]);
  });

  it("nothing to do: no key dropped, or a template that had no folders", () => {
    expect(planDroppedKeys([tasks], [tasks])).toBeNull();
    const off = { ...tasks, folders: [] };
    expect(planDroppedKeys([off], [{ ...off, fields: [] }])).toBeNull();
    // A stray space typed after a key keeps it the same key.
    expect(planDroppedKeys([tasks], [{ ...tasks, fields: [{ key: "status ", value: "" }, { key: "tags", value: "" }] }])).toBeNull();
  });
});
