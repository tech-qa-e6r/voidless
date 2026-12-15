import { describe, it, expect, vi, afterEach } from "vitest";
import {
  parseFieldOptions,
  templateDefaultValue,
  reconcileFieldValue,
  buildWeekList,
  extractFileName,
  applyTemplateVars,
  applyPlaceholders,
  templateNames,
  templatesDirFor,
  templatesSettingFor,
  formatTime,
  mappedTemplateFor,
  remapFolderTemplateMap,
  templateChoices,
  choiceColor,
  keepChoiceColors,
} from "../../alt-text-editor/src/templateFields";
import { TAG_PALETTE } from "../../alt-text-editor/src/tableOps";

describe("parseFieldOptions", () => {
  it("parses an inline option list", () => {
    expect(parseFieldOptions("[Backlog, In Progress, Done]")).toEqual([
      "Backlog",
      "In Progress",
      "Done",
    ]);
  });

  it("returns null for free-form values", () => {
    expect(parseFieldOptions("just a string")).toBeNull();
  });
});

describe("templateDefaultValue", () => {
  it("uses the first option for a list", () => {
    expect(templateDefaultValue("[Backlog, Done]")).toBe("Backlog");
  });

  it("returns the literal for free-form values", () => {
    expect(templateDefaultValue("hello")).toBe("hello");
  });
});

describe("buildWeekList", () => {
  it("returns 5 lines Mon–Fri when given a Monday", () => {
    const monday = new Date("2026-06-08T12:00:00");
    const result = buildWeekList(monday);
    expect(result).toBe(
      "Mon - 08/06/2026\nTue - 09/06/2026\nWed - 10/06/2026\nThu - 11/06/2026\nFri - 12/06/2026"
    );
  });

  it("finds the same week when given a mid-week day (Tuesday)", () => {
    const tuesday = new Date("2026-06-09T12:00:00");
    const result = buildWeekList(tuesday);
    expect(result).toBe(
      "Mon - 08/06/2026\nTue - 09/06/2026\nWed - 10/06/2026\nThu - 11/06/2026\nFri - 12/06/2026"
    );
  });

  it("finds Monday when given a Sunday (previous Mon)", () => {
    const sunday = new Date("2026-06-14T12:00:00"); // Sunday
    const result = buildWeekList(sunday);
    expect(result).toBe(
      "Mon - 08/06/2026\nTue - 09/06/2026\nWed - 10/06/2026\nThu - 11/06/2026\nFri - 12/06/2026"
    );
  });

  it("pads single-digit days and months", () => {
    const monday = new Date("2026-01-05T12:00:00"); // Mon Jan 5
    const result = buildWeekList(monday);
    expect(result.split("\n")[0]).toBe("Mon - 05/01/2026");
  });
});

describe("reconcileFieldValue (template sync — option 1)", () => {
  const opts = "[Backlog, Preparing, In Progress, Done]";

  it("keeps a value that is one of the options", () => {
    expect(reconcileFieldValue(opts, "Done")).toBe("Done");
  });

  it("resets a value that is NOT in the list to the first option", () => {
    // the reported case: Status: Learning → Backlog
    expect(reconcileFieldValue(opts, "Learning")).toBe("Backlog");
  });

  it("fills a missing list field with the first option", () => {
    expect(reconcileFieldValue(opts, undefined)).toBe("Backlog");
  });

  it("accepts options case-insensitively, keeping the file's casing", () => {
    expect(reconcileFieldValue(opts, "in progress")).toBe("in progress");
  });

  it("keeps any existing value for a free-form field", () => {
    expect(reconcileFieldValue("free text default", "my note")).toBe("my note");
  });

  it("uses the default for a missing free-form field", () => {
    expect(reconcileFieldValue("free text default", undefined)).toBe("free text default");
  });

  // Quoted in the note or in the template, it's the same choice: the YAML panel quotes
  // "@work", a template quotes "Done", and both were reset to the first option.
  it("keeps a value whose text is an option's, however either is quoted", () => {
    expect(reconcileFieldValue('["To do", "Done"]', "Done")).toBe("Done");
    expect(reconcileFieldValue("[@home, @work]", '"@work"')).toBe('"@work"');
    expect(reconcileFieldValue("[#1, #2]", "'#2'")).toBe("'#2'");
    expect(reconcileFieldValue('["Smith, John", Doe]', '"Smith, John"')).toBe('"Smith, John"');
    expect(reconcileFieldValue('["To do", "Done"]', '"done"')).toBe('"done"');
    expect(reconcileFieldValue('["To do", "Done"]', '"Nope"')).toBe('"To do"');
  });
});

describe("extractFileName", () => {
  it("returns null fileName when _fileName is absent", () => {
    const text = "---\ntitle: Hello\n---\nBody";
    const { fileName, content } = extractFileName(text);
    expect(fileName).toBeNull();
    expect(content).toBe(text);
  });

  it("extracts a plain name (no template vars) from frontmatter", () => {
    const text = "---\n_fileName: \"my-note\"\ntitle: Hello\n---\nBody";
    const { fileName, content } = extractFileName(text);
    expect(fileName).toBe("my-note");
    expect(content).not.toContain("_fileName");
    expect(content).toContain("title: Hello");
    expect(content).toContain("Body");
  });

  it("works without quotes around the value", () => {
    const { fileName } = extractFileName("_fileName: plain-name\nsome body");
    expect(fileName).toBe("plain-name");
  });

  it("removes the _fileName line (including its newline) from content", () => {
    const text = "_fileName: \"note\"\nremaining line";
    const { content } = extractFileName(text);
    expect(content).toBe("remaining line");
  });

  it("handles _fileName as the only line", () => {
    const { fileName, content } = extractFileName("_fileName: solo");
    expect(fileName).toBe("solo");
    expect(content).toBe("");
  });

  it("trims whitespace from the extracted name", () => {
    const { fileName } = extractFileName('_fileName:   "  spaced  "');
    expect(fileName).toBe("spaced");
  });

  it("the YAML's only key (as Settings shows it): no empty '---' pair is left", () => {
    expect(extractFileName("---\n_fileName: \"x\"\n---\n# Daily\n").content).toBe("# Daily\n");
    expect(extractFileName("---\n_fileName: x\n---\n\n# Daily\n").content).toBe("# Daily\n");
    expect(extractFileName("---\r\n_fileName: x\r\n---\r\n# Daily\r\n").content).toBe("# Daily\r\n");
    expect(extractFileName("﻿---\n_fileName: x\n---\n# Daily").content).toBe("﻿# Daily");
    expect(extractFileName("---\n_fileName: x\n---").content).toBe("");
    // Other keys keep their YAML.
    expect(extractFileName("---\n_fileName: x\ntags: daily\n---\n# Daily").content).toBe("---\ntags: daily\n---\n# Daily");
  });

  it("an empty YAML pair written in the template itself stays", () => {
    expect(extractFileName("---\n---\n_fileName: x\n# Day").content).toBe("---\n---\n# Day");
  });
});

describe("{{dateRU}} in fields too", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("a field's value takes it as a template's text does", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 10, 4, 12, 0));
    expect(applyPlaceholders("day: {{dateRU}}")).toBe("day: 04 11 2026");
    expect(templateDefaultValue("{{dateRU}}")).toBe("04 11 2026");
    expect(applyTemplateVars("{{dateRU}}")).toBe("04 11 2026");
  });
});

describe("the note template mapped to a folder", () => {
  const map = { "Projects/": "Daily", "/Journal": "Log", "work\\sub": "Weekly", "Exact": "One", Empty: "" };
  it("takes the folder as typed in Settings: slashes either side, backslashes, any case", () => {
    expect(mappedTemplateFor(map, "Projects")).toBe("Daily");
    expect(mappedTemplateFor(map, "Journal")).toBe("Log");
    expect(mappedTemplateFor(map, "Work/Sub")).toBe("Weekly");
    expect(mappedTemplateFor(map, "Exact")).toBe("One");
    expect(mappedTemplateFor({ "Отчёты": "R" }, "Отчёты".normalize("NFD"))).toBe("R");
  });
  it("and nothing else: not a parent, a child, or a row without a template", () => {
    expect(mappedTemplateFor(map, "Projects/Sub")).toBeUndefined();
    expect(mappedTemplateFor(map, "Work")).toBeUndefined();
    expect(mappedTemplateFor(map, "Empty")).toBeUndefined();
    expect(mappedTemplateFor(map, "")).toBeUndefined();
    expect(mappedTemplateFor({ "/": "Root" }, "")).toBe("Root");
  });
});

describe("a folder move takes its Folder templates row along", () => {
  // The lookup after the move must find what it found before: a row left behind made the
  // move take the template's keys out of every moved note (conformMovedYaml).
  const same = (map: Record<string, string>, oldRel: string, newRel: string, folders: [string, string][]) => {
    const next = remapFolderTemplateMap(map, oldRel, newRel);
    for (const [before, after] of folders) expect(mappedTemplateFor(next, after)).toBe(mappedTemplateFor(map, before));
    return next;
  };
  it("in any spelling the lookup takes, re-keyed as the tree spells it", () => {
    expect(same({ projects: "T" }, "Projects", "Archive/Projects", [["Projects", "Archive/Projects"]])).toEqual({ "Archive/Projects": "T" });
    expect(same({ "/Projects/": "T" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "T" });
    expect(same({ ["Отчёты".normalize("NFD")]: "R" }, "Отчёты", "Archive/Отчёты", [["Отчёты", "Archive/Отчёты"]])).toEqual({ "Archive/Отчёты": "R" });
  });
  it("and the folders inside it, theirs kept as typed", () => {
    const map = { "projects/work": "W", "Projects\\Sub\\": "S" };
    const next = same(map, "Projects", "Archive/Projects", [["Projects/Work", "Archive/Projects/Work"], ["Projects/Sub", "Archive/Projects/Sub"]]);
    expect(next).toEqual({ "Archive/Projects/work": "W", "Archive/Projects/Sub": "S" });
    expect(same({ "work/sub": "S" }, "Work/Sub", "Done", [["Work/Sub", "Done"]])).toEqual({ Done: "S" });
  });
  it("leaves the rest, and the same map when nothing moves", () => {
    const map = { Workshop: "A", "/": "Root", "Archive/Work": "B", work2: "C" };
    expect(remapFolderTemplateMap(map, "Work", "Old")).toBe(map);
    expect(remapFolderTemplateMap(map, "", "Old")).toBe(map);
    // A folder inside the row's moving keeps the row where it is.
    expect(remapFolderTemplateMap({ "Projects/Work": "W" }, "Projects/Work/Sub", "X")).toEqual({ "Projects/Work": "W" });
    // Folder names that are also names on every object stay rows.
    expect(remapFolderTemplateMap({ constructor: "C", toString: "S", projects: "T" }, "Projects", "Old")).toEqual({ constructor: "C", toString: "S", Old: "T" });
  });
  it("two rows on one folder: the moved one, the lookup's pick among them", () => {
    expect(same({ projects: "A", Projects: "B" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "B" });
    expect(same({ Projects: "B", projects: "A" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "B" });
    expect(same({ Projects: "", projects: "A" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "A" });
    expect(same({ Old: "U", projects: "T" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "T" });
    expect(same({ projects: "T", Old: "U" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "T" });
    // One already there in another spelling, which the lookup took first: the moved one wins.
    const stale = { "Archive/projects/work": "U", "projects/work": "W" };
    expect(same(stale, "Projects", "Archive/Projects", [["Projects/Work", "Archive/Projects/Work"]])).toEqual({ "Archive/Projects/work": "W" });
    expect(same({ "old/": "U", projects: "T", Keep: "K" }, "Projects", "Old", [["Projects", "Old"]])).toEqual({ Old: "T", Keep: "K" });
  });
  it("a folder spelled with a space first is its own folder, not the one without", () => {
    const map = { Projects: "T" };
    expect(mappedTemplateFor(map, " Projects")).toBeUndefined();
    expect(remapFolderTemplateMap(map, " Projects", "Archive/ Projects")).toBe(map);
    expect(same({ " Projects": "S", Projects: "T" }, " Projects", "Old", [[" Projects", "Old"], ["Projects", "Projects"]])).toEqual({ Old: "S", Projects: "T" });
  });
});

describe("{{date}} is the local date, not UTC", () => {
  const tz = process.env.TZ;
  afterEach(() => { vi.useRealTimers(); process.env.TZ = tz; });

  it("just after midnight east of UTC it is already today", () => {
    process.env.TZ = "Europe/Moscow";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T22:30:00Z")); // 01:30 on 5 Oct in Moscow
    expect(applyTemplateVars("{{date}}")).toBe("05/10/2026");
    expect(applyPlaceholders("{{date}}")).toBe("05/10/2026");
  });

  it("on an evening west of UTC it is still today", () => {
    process.env.TZ = "America/Los_Angeles";
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-05T05:30:00Z")); // 22:30 on 4 Oct in LA
    expect(applyTemplateVars("# Meeting {{date}}")).toBe("# Meeting 04/10/2026");
    expect(applyPlaceholders("{{date}}")).toBe("04/10/2026");
  });
});

describe("{{date}} is 04/10/2026, as every date in the app", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("reads day/month/year in text and fields", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 4, 12, 0));
    expect(applyTemplateVars("Today {{date}}")).toBe("Today 04/10/2026");
    expect(applyPlaceholders("{{date}}")).toBe("04/10/2026");
  });

  it("takes dashes in a file name, which can't hold a slash", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 9, 4, 12, 0));
    expect(extractFileName("_fileName: Journal {{date}}\n# Day").fileName).toBe("Journal 04-10-2026");
  });
});

describe("the F1 templates by name", () => {
  it("lists the notes inside the templates folder, nested ones by their path", () => {
    const paths = ["/Users/a/Vault/Templates/Weekly.md", "/Users/a/Vault/Templates/Work/Plan.md", "/Users/a/Vault/Ideas.md", "/Users/a/Vault/TemplatesOld/X.md"];
    expect(templateNames(paths, "/Users/a/Vault/Templates")).toEqual(["Weekly", "Work/Plan"]);
    expect(templateNames(paths, "")).toEqual([]);
  });

  it("on Windows: the tree keys the root with backslashes, the folder comes with slashes", () => {
    // How the app holds a Windows vault: the root as picked, then "/" and the path inside.
    const root = "C:\\Users\\me\\Vault";
    const paths = [`${root}/_шаблоны/Daily.md`, `${root}/_шаблоны/Работа/Неделя.md`, `${root}/Ideas.md`];
    expect(templateNames(paths, templatesDirFor("_шаблоны", root))).toEqual(["Daily", "Работа/Неделя"]);
    // A folder typed in another case is the same folder (the disk doesn't tell).
    expect(templateNames(paths, templatesDirFor("_Шаблоны", root))).toEqual(["Daily", "Работа/Неделя"]);
    expect(templateNames([`${root}\\_шаблоны\\Daily.md`], "C:/Users/me/Vault/_шаблоны")).toEqual(["Daily"]);
  });
});

describe("the templates folder, kept relative to the vault", () => {
  it("reads a relative setting under the vault, an absolute one as it is", () => {
    expect(templatesDirFor("Templates", "/Users/a/Vault")).toBe("/Users/a/Vault/Templates");
    expect(templatesDirFor("Notes/Tpl/", "C:\\Users\\a\\Vault")).toBe("C:/Users/a/Vault/Notes/Tpl");
    expect(templatesDirFor("/Users/a/Elsewhere/Tpl", "/Users/a/Vault")).toBe("/Users/a/Elsewhere/Tpl");
    expect(templatesDirFor("", "/Users/a/Vault")).toBe("");
    expect(templatesDirFor("Templates", null)).toBe("");
  });

  it("keeps a picked folder inside the vault relative to it, one outside as it is", () => {
    expect(templatesSettingFor("/Users/a/Vault/Templates", "/Users/a/Vault")).toBe("Templates");
    expect(templatesSettingFor("C:\\Users\\A\\vault\\Tpl", "C:\\Users\\a\\Vault")).toBe("Tpl");
    expect(templatesSettingFor("/Users/a/Vault2/Tpl", "/Users/a/Vault")).toBe("/Users/a/Vault2/Tpl");
    expect(templatesSettingFor("Templates", "/Users/a/Vault")).toBe("Templates");
  });
});

describe("formatTime — 24-hour, whatever the locale", () => {
  it("pads hours and minutes", () => {
    expect(formatTime(new Date(2026, 9, 4, 21, 5))).toBe("21:05");
    expect(formatTime(new Date(2026, 9, 4, 9, 30))).toBe("09:30");
    expect(formatTime(new Date(2026, 9, 4, 0, 0))).toBe("00:00");
  });
});

describe("choice colours — picked in the YAML window, the palette's otherwise", () => {
  it("templateChoices lists a value's choices as the fields panel does", () => {
    expect(templateChoices("[todo, doing, done]")).toEqual(["todo", "doing", "done"]);
    expect(templateChoices('[open, "a, b"]')).toEqual(["open", "a, b"]);
    expect(templateChoices("{{date}}")).toEqual([]);
    expect(templateChoices("[]")).toEqual([]);
  });

  it("a choice takes its picked colour, else the palette's for its place", () => {
    expect(choiceColor({ doing: "#123abc" }, "doing", 1)).toBe("#123abc");
    expect(choiceColor({ doing: "#123abc" }, "todo", 0)).toBe(TAG_PALETTE[0]);
    expect(choiceColor(undefined, "x", 2)).toBe(TAG_PALETTE[2]);
    expect(choiceColor(undefined, "x", TAG_PALETTE.length + 1)).toBe(TAG_PALETTE[1]);
  });

  it("a colour that isn't one, or a key off the prototype, isn't taken", () => {
    expect(choiceColor({ a: "red" }, "a", 0)).toBe(TAG_PALETTE[0]);
    expect(choiceColor({ a: "#000;background:url(https://x)" }, "a", 3)).toBe(TAG_PALETTE[3]);
    expect(choiceColor({}, "constructor", 4)).toBe(TAG_PALETTE[4]);
    expect(choiceColor({}, "toString", 5)).toBe(TAG_PALETTE[5]);
  });

  it("keepChoiceColors drops the colours of choices the value no longer has", () => {
    const f = { key: "status", value: "[todo, in progress, done]", colors: { todo: "#111111", doing: "#222222", done: "#333333" } };
    expect(keepChoiceColors(f)).toEqual({ key: "status", value: "[todo, in progress, done]", colors: { todo: "#111111", done: "#333333" } });
  });

  it("…the same object when nothing goes, no colours key once none is left", () => {
    const kept = { key: "s", value: "[a, b]", colors: { a: "#111111" } };
    expect(keepChoiceColors(kept)).toBe(kept);
    const plain = { key: "s", value: "[a, b]" };
    expect(keepChoiceColors(plain)).toBe(plain);
    expect(keepChoiceColors({ key: "s", value: "free text", colors: { a: "#111111" } })).toEqual({ key: "s", value: "free text" });
  });
});
