import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { imageFileRef, linkTargetIsNote, noteLinkTargets } from "../../alt-text-editor/src/livePreview";

// Obsidian (wiki links off), Typora and GitHub write `![](my%20shot.png)` and
// `![](<my shot.png>)`; read as is, the picture was "not found".
describe("imageFileRef — a picture's destination as the file it names", () => {
  it("unwraps <…> and decodes %-escapes", () => {
    expect(imageFileRef("<_files/my shot.png>")).toBe("_files/my shot.png");
    expect(imageFileRef("_files/my%20shot.png")).toBe("_files/my shot.png");
    expect(imageFileRef("Pasted%20image%2020240101.png")).toBe("Pasted image 20240101.png");
    expect(imageFileRef("image%281%29.png")).toBe("image(1).png");
  });

  it("keeps a plain name, and one that doesn't decode, as written", () => {
    expect(imageFileRef("_files/shot.png")).toBe("_files/shot.png");
    expect(imageFileRef("image(1).png")).toBe("image(1).png");
    expect(imageFileRef("100%.png")).toBe("100%.png");
  });
});

// The renderer takes the destination from the grammar's URL node: a regex up to the
// first ")" left "![](image(1).png)" — a common Windows file name — as raw text.
describe("the grammar's URL node of a picture", () => {
  const urlOf = (doc: string) => {
    const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    const state = base.update({}).state;
    let url: string | null = null;
    syntaxTree(state).iterate({ enter: (n) => {
      if (n.name === "Image") { const u = n.node.getChild("URL"); url = u ? state.doc.sliceString(u.from, u.to) : null; }
    } });
    return url;
  };

  it("ends its alt text with a \"]\" mark of its own (the resize rewrites up to it)", () => {
    const doc = "![a [b] c|120](x(1).png \"t\")";
    const base = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(base, base.doc.length, 5000);
    const state = base.update({}).state;
    let marks: string[] = [];
    syntaxTree(state).iterate({ enter: (n) => {
      if (n.name === "Image") marks = n.node.getChildren("LinkMark").map((c) => state.doc.sliceString(c.from, c.to));
    } });
    expect(marks).toEqual(["![", "]", "(", ")"]);
  });

  it("takes brackets, <…> and a title as the grammar does", () => {
    expect(urlOf("![p](_files/image(1).png)")).toBe("_files/image(1).png");
    expect(urlOf("![a](<_files/my shot.png>)")).toBe("<_files/my shot.png>");
    expect(urlOf("![t](shot.png \"A title\")")).toBe("shot.png");
  });
});

// `[the plan](Projects/Plan.md)` and `[setup](#Setup)` were blue and did nothing.
describe("noteLinkTargets — where a markdown link to a note points", () => {
  const NOTE = "/vault/Notes/Ideas.md";

  it("a path from the note's folder first, then the same path as a name", () => {
    expect(noteLinkTargets("Projects/Plan.md", NOTE)).toEqual(["/vault/Notes/Projects/Plan.md", "Projects/Plan.md"]);
    expect(noteLinkTargets("../Plan.md", NOTE)).toEqual(["/vault/Plan.md", "Plan.md"]);
    expect(noteLinkTargets("./Plan.md", NOTE)).toEqual(["/vault/Notes/Plan.md", "Plan.md"]);
  });

  it("a path from the vault's top is taken as a name", () => {
    expect(noteLinkTargets("/Projects/Plan.md", NOTE)).toEqual(["Projects/Plan.md"]);
  });

  it("undoes <…> and %20, keeps the heading, drops a title", () => {
    expect(noteLinkTargets("<My Plan.md>", NOTE)).toEqual(["/vault/Notes/My Plan.md", "My Plan.md"]);
    expect(noteLinkTargets("My%20Plan.md#Next%20steps", NOTE)).toEqual(["/vault/Notes/My Plan.md#Next steps", "My Plan.md#Next steps"]);
    expect(noteLinkTargets("Plan.md \"The plan\"", NOTE)).toEqual(["/vault/Notes/Plan.md", "Plan.md"]);
  });

  it("a heading in this very note", () => {
    expect(noteLinkTargets("#Setup", NOTE)).toEqual(["#Setup"]);
    expect(noteLinkTargets("#", NOTE)).toEqual([]);
  });

  it("Windows paths", () => {
    expect(noteLinkTargets("Plan.md", "C:\\Users\\me\\Vault\\Ideas.md")).toEqual(["C:/Users/me/Vault/Plan.md", "Plan.md"]);
  });

  it("an address is no note", () => {
    expect(noteLinkTargets("https://example.com", NOTE)).toEqual([]);
    expect(noteLinkTargets("mailto:a@b.c", NOTE)).toEqual([]);
    expect(noteLinkTargets("obsidian://open?file=x", NOTE)).toEqual([]);
    expect(noteLinkTargets("", NOTE)).toEqual([]);
  });

  it("above the vault's top: only the name is tried", () => {
    expect(noteLinkTargets("../../../x.md", "/vault/a.md")).toEqual(["x.md"]);
  });
});

// A click on a link to a missing note says so; one to a missing attachment stays quiet.
describe("linkTargetIsNote — whether a markdown link's missing target is a note", () => {
  it("a .md, or no extension at all", () => {
    expect(linkTargetIsNote("Projects/Plan.md")).toBe(true);
    expect(linkTargetIsNote("Projects/Plan")).toBe(true);
    expect(linkTargetIsNote("My.Notes/Plan")).toBe(true); // a dot in a folder is no extension
  });
  it("any other extension is an attachment", () => {
    expect(linkTargetIsNote("Files/report.docx")).toBe(false);
    expect(linkTargetIsNote("data.csv")).toBe(false);
    expect(linkTargetIsNote("song.mp3")).toBe(false);
    expect(linkTargetIsNote("shot.png")).toBe(false);
  });
  // Read as extensions, they made a click on a gone note do nothing.
  it("a name ending in a date or a version number is a note", () => {
    expect(linkTargetIsNote("Daily/06.11.2026")).toBe(true);
    expect(linkTargetIsNote("Specs/v1.2")).toBe(true);
    expect(linkTargetIsNote("Release 26.11.6")).toBe(true);
  });
});
