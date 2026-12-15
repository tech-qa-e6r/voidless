import { describe, it, expect } from "vitest";
import { planTemplateInsert, templateNotePath, folderSpelledAsTree } from "../../alt-text-editor/src/editorUtils";

/** Apply the plan to `doc` (changes are in old-doc positions, as CodeMirror takes them). */
function apply(doc: string, from: number, to: number, template: string): { doc: string; cursor: number } {
  const plan = planTemplateInsert(doc, from, to, template);
  let out = doc;
  for (const c of [...plan.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return { doc: out, cursor: plan.cursor };
}

const MEETING = "# Meeting 2026-10-04\n\nAttendees:\n";

describe("planTemplateInsert — the body on lines of its own", () => {
  it("a template dropped mid-sentence starts on a new line, the rest of the line after it", () => {
    const r = apply("before after", 7, 7, MEETING);
    expect(r.doc).toBe("before \n# Meeting 2026-10-04\n\nAttendees:\nafter");
    expect(r.cursor).toBe("before \n".length + MEETING.length);
  });

  it("on an empty line it goes in as it is", () => {
    expect(apply("a\n\nb", 2, 2, MEETING).doc).toBe("a\n" + MEETING + "\nb");
  });

  it("at the end of a line with text it opens a new line", () => {
    expect(apply("intro", 5, 5, "- [ ] one\n- [ ] two").doc).toBe("intro\n- [ ] one\n- [ ] two");
  });

  it("a one-line heading is a block too", () => {
    expect(apply("ab", 1, 1, "# Title").doc).toBe("a\n# Title\nb");
  });

  it("a one-line snippet still goes in where the caret is", () => {
    const r = apply("Thanks, ", 8, 8, "Kind regards");
    expect(r.doc).toBe("Thanks, Kind regards");
    expect(r.cursor).toBe(20);
  });

  it("replaces a selection", () => {
    expect(apply("x PICK y", 2, 6, "# T\nbody\n").doc).toBe("x \n# T\nbody\n y");
  });
});

describe("planTemplateInsert — the template's YAML", () => {
  const TPL = "---\nstatus: todo\n---\n\n# Task\n";

  it("goes to the top of a note without YAML, the body staying at the caret", () => {
    const r = apply("line one\nline two", 9, 9, TPL);
    expect(r.doc).toBe("---\nstatus: todo\n---\nline one\n# Task\nline two");
    expect(r.doc.indexOf("# Task\n") + "# Task\n".length).toBe(r.cursor);
  });

  it("an empty note takes the template whole", () => {
    const r = apply("", 0, 0, TPL);
    expect(r.doc).toBe(TPL);
    expect(r.cursor).toBe(TPL.length);
  });

  it("leaves the note's own values when the note has YAML of its own", () => {
    const doc = "---\nstatus: done\n---\nbody";
    expect(apply(doc, doc.length, doc.length, TPL).doc).toBe("---\nstatus: done\n---\nbody\n# Task\n");
  });

  it("adds the keys the note's YAML lacks at its end, a list with its lines", () => {
    const tpl = "---\nstatus: todo\ntags:\n  - meeting\n  - work\n# a comment\ndue: \n---\n# Meeting\n";
    const doc = "---\nstatus: done\n---\nbody";
    const r = apply(doc, doc.length, doc.length, tpl);
    expect(r.doc).toBe("---\nstatus: done\ntags:\n  - meeting\n  - work\ndue: \n---\nbody\n# Meeting\n");
    expect(r.cursor).toBe(r.doc.length);
    // The editor's YAML guard lets it through only when told.
    expect(planTemplateInsert(doc, doc.length, doc.length, tpl).intoYaml).toBe(true);
    expect(planTemplateInsert(doc, doc.length, doc.length, TPL).intoYaml).toBeUndefined();
  });

  it("in the note's line breaks", () => {
    const doc = "---\r\na: 1\r\n---\r\nbody";
    expect(apply(doc, doc.length, doc.length, "---\nb: 2\n---\nx").doc).toBe("---\r\na: 1\r\nb: 2\r\n---\r\nbodyx");
  });

  it("with the caret inside the note's YAML, the body alone goes in, as before", () => {
    const doc = "---\na: 1\n---\nbody";
    expect(apply(doc, 5, 5, "---\nb: 2\n---\nx").doc).toBe("---\nax: 1\n---\nbody");
  });
});

describe("the note a template's `_fileName` names", () => {
  it("adds .md even to a name with a dot of its own", () => {
    expect(templateNotePath("Ch. 1 draft")).toBe("Ch. 1 draft.md");
    expect(templateNotePath("Тех.Долг 04-11-2026")).toBe("Тех.Долг 04-11-2026.md");
    expect(templateNotePath("Daily.md")).toBe("Daily.md");
  });
  it("takes out what a file name can't hold, part by part; '/' makes folders", () => {
    expect(templateNotePath("Call 04-11-2026 17:33")).toBe("Call 04-11-2026 17-33.md");
    expect(templateNotePath("Journal/04-11-2026")).toBe("Journal/04-11-2026.md");
    expect(templateNotePath("Journal\\04-11-2026")).toBe("Journal/04-11-2026.md");
    expect(templateNotePath("../../x")).toBe("x.md");
    expect(templateNotePath(" / ")).toBeNull();
  });
});

describe("a typed folder spelled as the tree spells it", () => {
  const dir = (name: string, children: { name: string; isDirectory: boolean }[] = []) => ({ name, isDirectory: true, children });
  const note = (name: string) => ({ name, isDirectory: false });
  const tree = [dir("Projects", [dir("Work"), note("Plan.md")]), dir("Отчёты".normalize("NFD")), note("Projects 2.md")];
  it("takes the tree's case and Unicode form for each folder that's there", () => {
    expect(folderSpelledAsTree("projects/Idea.md", tree)).toBe("Projects/Idea.md");
    expect(folderSpelledAsTree("PROJECTS/work/Idea.md", tree)).toBe("Projects/Work/Idea.md");
    expect(folderSpelledAsTree("Отчёты/Q1.md", tree)).toBe(`${"Отчёты".normalize("NFD")}/Q1.md`);
  });
  it("leaves the note's own name, new folders and what's spelled exactly as typed", () => {
    expect(folderSpelledAsTree("Projects/plan.md", tree)).toBe("Projects/plan.md");
    expect(folderSpelledAsTree("projects/new/deeper/Idea.md", tree)).toBe("Projects/new/deeper/Idea.md");
    expect(folderSpelledAsTree("plan.md/x.md", [note("Plan.md")])).toBe("plan.md/x.md");
    expect(folderSpelledAsTree("Idea.md", tree)).toBe("Idea.md");
    // Both spellings there (a case-sensitive disk): the exact one stays.
    expect(folderSpelledAsTree("projects/Idea.md", [dir("Projects"), dir("projects")])).toBe("projects/Idea.md");
  });
});
