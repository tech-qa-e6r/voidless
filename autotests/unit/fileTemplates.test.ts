import { describe, it, expect } from "vitest";
import {
  loadTemplates, templateForFolder, fieldsForFolder, toggleFolderOn, remapTemplateFolders, rankFolderMatches, type FileTemplate,
} from "../../alt-text-editor/src/fileTemplates";

const A: FileTemplate = { id: "a", name: "Tasks", folders: ["Work"], fields: [{ key: "Status", value: "[1, 2, 3]" }] };
const B: FileTemplate = { id: "b", name: "Notes", folders: ["Work/Board", "Home"], fields: [{ key: "Status", value: "[draft, done]" }] };
const ROOT: FileTemplate = { id: "r", name: "All", folders: [""], fields: [{ key: "created", value: "{{date}}" }] };

describe("templateForFolder", () => {
  it("each folder gets its own template", () => {
    expect(templateForFolder("Work", [A, B])?.id).toBe("a");
    expect(templateForFolder("Home/x", [A, B])?.id).toBe("b");
    expect(templateForFolder("Other", [A, B])).toBeNull();
  });
  it("the deepest mark wins, the whole-vault mark is the fallback", () => {
    expect(templateForFolder("Work/Board/sub", [A, B])?.id).toBe("b");
    expect(templateForFolder("Work/Other", [ROOT, A, B])?.id).toBe("a");
    expect(templateForFolder("Other", [ROOT, A, B])?.id).toBe("r");
  });
  it("doesn't match a sibling with a shared prefix", () => {
    expect(templateForFolder("Workshop", [A])).toBeNull();
  });
  it("fieldsForFolder drops blank keys", () => {
    const t = { ...A, fields: [...A.fields, { key: " ", value: "x" }] };
    expect(fieldsForFolder("Work", [t])).toEqual(A.fields);
  });
});

describe("loadTemplates", () => {
  it("migrates the single legacy template", () => {
    expect(loadTemplates(undefined, A.fields, ["Work/"])).toEqual([{ id: "t-legacy", name: "Template", folders: ["Work"], fields: A.fields }]);
  });
  it("nothing saved → no templates", () => expect(loadTemplates(undefined, undefined, undefined)).toEqual([]));
  it("the saved list wins over legacy keys", () => expect(loadTemplates([B], A.fields, ["Work"])).toEqual([B]));
});

describe("toggleFolderOn", () => {
  it("adds, and takes the folder away from its previous template", () => {
    const next = toggleFolderOn([A, B], "a", "Home");
    expect(next[0].folders).toEqual(["Work", "Home"]);
    expect(next[1].folders).toEqual(["Work/Board"]);
  });
  it("removes when already there", () => expect(toggleFolderOn([A], "a", "Work")[0].folders).toEqual([]));
});

describe("remapTemplateFolders", () => {
  it("re-points a moved folder and its subtree", () => {
    const next = remapTemplateFolders([A, B], "Work", "Archive/Work");
    expect(next[0].folders).toEqual(["Archive/Work"]);
    expect(next[1].folders).toEqual(["Archive/Work/Board", "Home"]);
  });
  it("same array when nothing matched", () => {
    const list = [A, B];
    expect(remapTemplateFolders(list, "Nope", "X")).toBe(list);
  });
});

describe("untrimmed keys", () => {
  it("fieldsForFolder trims a stray space off a key", () => {
    const t = { ...A, fields: [{ key: "Priority ", value: "[1, 2]" }] };
    expect(fieldsForFolder("Work", [t])).toEqual([{ key: "Priority", value: "[1, 2]" }]);
  });
});

describe("rankFolderMatches — the YAML window's folder suggestions", () => {
  const pool = ["/", "Archive/Work", "Homework", "Work", "Work/Board", "Workshop"];
  it("the folder typed comes first, then one of that name further down, then the rest", () => {
    expect(rankFolderMatches(pool, "Work")).toEqual(["Work", "Archive/Work", "Work/Board", "Workshop", "Homework"]);
    expect(rankFolderMatches(pool, "work")[0]).toBe("Work");
    expect(rankFolderMatches(pool, "board")).toEqual(["Work/Board"]);
    expect(rankFolderMatches(pool, "/")[0]).toBe("/");
  });
  it("A–Z among equals, everything for an empty query, nothing for no match", () => {
    expect(rankFolderMatches(["B/Notes", "A/Notes"], "notes")).toEqual(["B/Notes", "A/Notes"]);
    expect(rankFolderMatches(pool, "  ")).toEqual(pool);
    expect(rankFolderMatches(pool, "zzz")).toEqual([]);
  });
  it("finds a folder whose й is kept as two characters", () => {
    const yoga = "Йога".normalize("NFD");
    expect(rankFolderMatches(["Work", yoga], "йога")).toEqual([yoga]);
  });
});
