import { afterEach, describe, expect, it, vi } from "vitest";
import { Text } from "@codemirror/state";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { FILE_FORMATS, automationGuide, helpText } from "../../alt-text-editor/src/ai/appGuide";
import { checkGraph } from "../../alt-text-editor/src/ai/graphCheck";
import { ProposalDesk, type AiChange } from "../../alt-text-editor/src/ai/proposals";
import { DEFAULT_LIMITS } from "../../alt-text-editor/src/ai/vaultTools";
import { WEEKDAYS, formatAlarmToken, parseAlarmBody } from "../../alt-text-editor/src/alarms";
import { KIND_ORDER, NODE_KINDS, PARAM_CHOICES, type NodeKind } from "../../alt-text-editor/src/automation/nodeGraph";
import { kindTitle } from "../../alt-text-editor/src/automation/nodeLabels";
import { parseFrontmatter } from "../../alt-text-editor/src/base/frontmatter";
import { parseBase } from "../../alt-text-editor/src/base/parseBase";
import { CALLOUT_COLORS, findCallouts } from "../../alt-text-editor/src/callouts";
import { findDescartes, parseDescartes } from "../../alt-text-editor/src/descartes";
import { parseHabits } from "../../alt-text-editor/src/habits/habitsData";
import { applyLangSetting } from "../../alt-text-editor/src/i18n";
import { splitTableBlock, tableConfigMoves } from "../../alt-text-editor/src/livePreview";
import { TAG_PALETTE } from "../../alt-text-editor/src/tableOps";
import { templateChoices } from "../../alt-text-editor/src/templateFields";
import { BLOCK_LANGS } from "../../alt-text-editor/src/textStats";

// What the model is told of the app. It copies the examples as they stand, so each one has
// to be what the app itself reads.

afterEach(() => applyLangSetting("en", undefined));

/** The lines of FILE_FORMATS from the one that starts with `first` to the one with `last`. */
function example(first: string, last: string): string {
  const lines = FILE_FORMATS.split("\n");
  const a = lines.findIndex((l) => l.startsWith(first));
  const b = lines.findIndex((l, i) => i >= a && l.startsWith(last));
  expect(a, first).toBeGreaterThanOrEqual(0);
  expect(b, last).toBeGreaterThanOrEqual(a);
  return lines.slice(a, b + 1).join("\n");
}
const lineAt = (text: string) => (n: number) => text.split("\n")[n - 1];
const count = (text: string) => text.split("\n").length;

const table = () => example("<!-- table-columns:", "| Tickets");
const square = () => example("<!-- descartes -->", "<!-- /descartes -->");
const board = () => example('folder: "Tasks"', '  - "priority"');
const callout = () => {
  const [, head] = /a line "(<!-- callout [^"]+)"/.exec(FILE_FORMATS)!;
  const [, foot] = /a line "(<!-- \/callout -->)"/.exec(FILE_FORMATS)!;
  return `${head}\nIts lines\n${foot}`;
};
const reminders = () => [...FILE_FORMATS.matchAll(/@⏰\[([^\]]+)\]/g)].map((m) => m[1]).filter((body) => !body.includes("YYYY"));

/** A file of `content` as the desk takes it. */
function made(path: string, content: string): string {
  let cards: AiChange[] = [];
  const desk = new ProposalDesk({
    vault: { files: new Map(), vaultPath: "/v", skipFolders: [], limits: DEFAULT_LIMITS },
    folders: ["Tasks", "Archive"], templates: [{ id: "1", name: "Tasks", folders: ["Tasks"], fields: [{ key: "status", value: "[todo, doing, done]" }] }],
    hasNote: true, hasText: false, onChange: (list) => { cards = list.map((p) => p.change); },
  });
  const out = desk.run("create_file", { path, content });
  expect(out).toEqual({ content: expect.stringMatching(/they apply it\.$/) });
  return cards[0].kind === "create" ? cards[0].content : "";
}

describe("[crit] the examples of FILE_FORMATS are what the app reads", () => {
  it("a reminder", () => {
    expect(reminders()).not.toEqual([]);
    for (const body of reminders()) expect(formatAlarmToken(parseAlarmBody(body)!)).toBe(`@⏰[${body}]`);
    // The bare form, and the two other repeats it names.
    expect(FILE_FORMATS).toContain("@⏰[YYYY-MM-DD HH:MM]");
    expect(FILE_FORMATS).toContain("or daily, or monthly");
    for (const body of ["2026-01-05 09:00", "2026-01-05 09:00 daily", "2026-01-05 09:00 monthly"]) expect(parseAlarmBody(body)).not.toBeNull();
    expect(FILE_FORMATS).toContain(`Days: ${WEEKDAYS.join(" ")}.`);
  });

  it("a callout, in each of its colours", () => {
    expect(findCallouts(lineAt(callout()), count(callout()))).toEqual([{ head: 1, foot: 3, color: CALLOUT_COLORS[0] }]);
    for (const color of CALLOUT_COLORS) {
      expect(FILE_FORMATS).toContain(color);
      expect(findCallouts(lineAt(callout().replace(CALLOUT_COLORS[0], color)), 3)).toHaveLength(1);
    }
  });

  it("a table with coloured tags: still a table for every other app", () => {
    const { header, config, rows } = splitTableBlock(table());
    expect(config).toEqual({ Status: [{ value: "Done", color: TAG_PALETTE[2] }, { value: "Planned", color: TAG_PALETTE[1] }] });
    expect(header).toContain("Status");
    expect(rows).toEqual(["| Tickets | Done |"]);
    // Where the app keeps the options itself: it has nothing to move.
    const text = `Text\n\n${table()}\n\nMore`;
    expect(tableConfigMoves(Text.of(text.split("\n")))).toEqual([]);
    const blocks: string[] = [];
    for (let n = markdownLanguage.parser.parse(text).topNode.firstChild; n; n = n.nextSibling) blocks.push(n.name);
    expect(blocks).toContain("Table");
    for (const color of TAG_PALETTE) expect(FILE_FORMATS).toContain(color);
  });

  it("a Descartes square", () => {
    const text = square();
    expect(findDescartes(lineAt(text), count(text))).toEqual([{ head: 1, foot: count(text) }]);
    const sq = parseDescartes(text.split("\n").slice(1, -1), { decision: "", titles: ["", "", "", ""] });
    expect(sq).toEqual({
      decisionLabel: "Decision:", decision: "move to Berlin",
      titles: ["What will happen if I do it?", "What will happen if I don't?", "What won't happen if I do it?", "What won't happen if I don't?"],
      items: [[{ text: "a higher salary", score: 8 }], [], [], []],
    });
  });

  it("a note's YAML and a folder's choices", () => {
    expect(FILE_FORMATS).toContain('"status: todo", lists as [a, b]');
    expect(parseFrontmatter("---\nstatus: todo\ntags: [a, b]\n---\n")).toEqual({ status: "todo", tags: ["a", "b"] });
    const [, value] = /A value (\[[^\]]+\]) is a list of choices/.exec(FILE_FORMATS)!;
    expect(templateChoices(value)).toEqual(["todo", "doing", "done"]);
  });

  it("a board, with everything it may have besides", () => {
    expect(parseBase(board())).toEqual({ folder: "Tasks", groupBy: "status", defaultView: "cards", columns: ["status", "priority"] });
    expect(made("Tasks.base", board())).toBe(`${board()}\n`);
    expect(FILE_FORMATS).toContain("optional: sortBy: <field>, sortDir: asc | desc, title: <text>");
    for (const more of ["sortBy: due", "sortDir: asc", "sortDir: desc", "title: My tasks"]) made("Tasks.base", `${board()}\n${more}`);
    made("All.base", 'folder: "."\ndefaultView: table');
  });

  it("a habit tracker", () => {
    const [json] = /\{"habits".*\}\}\}/.exec(FILE_FORMATS)!;
    expect(parseHabits(json)).toEqual({ habits: [{ id: 1, name: "Walk" }], nextId: 2, checks: { "2026-01": { 1: [3, 5] } } });
    expect(parseHabits(made("Walks.habits", json))).toEqual(parseHabits(json));
  });

  it("all of them in one note, taken as it's written", () => {
    const note = ["---\nstatus: todo\n---\n# Plan", "- [ ] Book\n\t- [x] Compare", `Call @⏰[${reminders()[0]}]`, callout(), table(), square(), "```mermaid\nflowchart LR\n```", "[[Note]], [[Note|words]], [[Note#Heading]]"].join("\n\n");
    expect(made("Plan.md", note)).toBe(note);
  });

  it("and the blocks it must keep away from are named, all of them", () => {
    for (const lang of BLOCK_LANGS) expect(FILE_FORMATS).toContain(`\`\`\`${lang}`);
  });
});

describe("automationGuide", () => {
  /** What it says of a kind: its line and its settings. */
  const about = (kind: string) => new RegExp(`^- ${kind} — .*\\n {2}params: (.*)$`, "m").exec(automationGuide());

  it("[crit] has an example that works, with nothing to warn of", () => {
    const [json] = /^\{"version".*$/m.exec(automationGuide())!;
    const got = checkGraph(json);
    expect(got).toMatchObject({ ok: true, notes: [] });
    expect(made("Sort.node", json)).toContain('"enabled": false');
  });

  it("names every block with every setting and what it may be", () => {
    for (const kind of KIND_ORDER) {
      const [line, params] = about(kind)!;
      expect(line).toContain(kindTitle(kind));
      expect(line).toContain(`— ${NODE_KINDS[kind].category},`);
      expect(line.includes("Once per note.")).toBe(NODE_KINDS[kind].oncePerNote === true);
      const keys = Object.keys(NODE_KINDS[kind].defaults());
      expect(params === "none" ? [] : params.split("; ").map((p) => p.split(":")[0])).toEqual(keys);
      for (const value of Object.values(PARAM_CHOICES[kind] ?? {}).flat()) expect(params).toMatch(new RegExp(`\\b${value}\\b`));
    }
  });

  it("leaves out the ones kept for old files", () => {
    for (const kind of (Object.keys(NODE_KINDS) as NodeKind[]).filter((k) => !KIND_ORDER.includes(k))) expect(about(kind)).toBeNull();
  });

  it("calls the blocks what the canvas calls them", () => {
    const english = about("saved")![0];
    applyLangSetting("ru", undefined);
    expect(about("saved")![0]).not.toBe(english);
    for (const kind of KIND_ORDER) expect(about(kind)![0]).toContain(kindTitle(kind));
  });
});

describe('helpText("features")', () => {
  it("is the What's new tour: every entry, no title, pictures or links on top", () => {
    for (const lang of ["en", "ru"]) {
      applyLangSetting(lang, undefined);
      const lines = helpText("features").split("\n");
      expect(lines.filter((l) => /^\d+\. \*\*/.test(l)).length).toBeGreaterThan(10);
      expect(lines.filter((l) => /!\[\[|\.webp|github\.com|\{\{version|^#|^\s*$|\r/.test(l))).toEqual([]);
      // The first line is the one that explains the keys: Mac's, and Windows' for them.
      expect(lines[0]).toContain("Ctrl");
    }
  });

  it("is in the interface's language: it names what's on the screen", () => {
    expect(helpText("features")).toContain("**New kanban**");
    applyLangSetting("ru", undefined);
    expect(helpText("features")).toMatch(/[а-я]{5}/);
    expect(helpText("features")).not.toContain("**New kanban**");
  });

  // Read whole on a question about the app: about four characters a token, two in Russian.
  it("isn't a book", () => {
    expect(helpText("features").length).toBeLessThan(16_000);
    expect(automationGuide().length).toBeLessThan(16_000);
  });

  // git gives a Windows build the file with \r\n.
  it("is the same from a file with Windows' line breaks", async () => {
    const { buildWhatsNewContent } = await import("../../alt-text-editor/src/whatsNew");
    const plain = helpText("features");
    vi.resetModules();
    vi.doMock("../../alt-text-editor/src/whatsNew", () => ({ buildWhatsNewContent: () => buildWhatsNewContent("").replace(/\r?\n/g, "\r\n") }));
    const { helpText: onWindows } = await import("../../alt-text-editor/src/ai/appGuide");
    vi.doUnmock("../../alt-text-editor/src/whatsNew");
    expect(onWindows("features")).toBe(plain);
  });
});

describe("the two topics", () => {
  it("are the ones the tool offers", () => {
    expect(helpText("automations")).toBe(automationGuide());
    expect(helpText("features")).not.toBe(automationGuide());
  });
});
