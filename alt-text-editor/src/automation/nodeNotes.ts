// What the automation nodes read in a note and write about notes: YAML fields, tasks,
// words, links, and the text of a list note. Pure — see tests.

import { parseFrontmatter } from "../base/frontmatter";
import { resolveWikiLink } from "../editorUtils";
import { parseFieldOptions, type TemplateField } from "../templateFields";
import type { FieldOp } from "./nodeGraph";

/** The text below the YAML block. */
export const noteBody = (content: string) => content.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(\r?\n|$)/, "");

/** A note's name: its file name without folder and ".md". */
export const noteName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

// `- [x] [[Note]] …` (or `1. [x] …`) — the first link on a ticked task line.
const TICKED_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[[xX]\]\s+.*?\[\[([^\]|#\n]+)/;
const TASK_RE = /^\s*[-*+]\s+\[([ xX])\]\s+.*?\[\[([^\]|#\n]+)/;
const ANY_TASK_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]/;
const ANY_TASK_LINK_RE = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]\s+.*?\[\[([^\]|#\n]+)/;
const WIKI_RE = /!?\[\[([^\]|#^\n]+)/g;

/** The notes the ticked tasks of `text` link to. */
export function tickedLinks(text: string, fromPath: string, notePaths: string[]): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = TICKED_RE.exec(line);
    if (!m) continue;
    const target = resolveWikiLink(notePaths, m[1].trim(), fromPath);
    if (target && !out.includes(target)) out.push(target);
  }
  return out;
}

/** The notes any task of `text` links to, ticked or not. */
export function taskLinks(text: string, fromPath: string, notePaths: string[]): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = ANY_TASK_LINK_RE.exec(line);
    if (!m) continue;
    const target = resolveWikiLink(notePaths, m[1].trim(), fromPath);
    if (target && !out.includes(target)) out.push(target);
  }
  return out;
}

/** How many tasks a note has and how many of them are ticked. */
export function taskCounts(content: string): { total: number; done: number } {
  let total = 0, done = 0;
  for (const line of content.split(/\r?\n/)) {
    const m = ANY_TASK_RE.exec(line);
    if (!m) continue;
    total++;
    if (m[1] !== " ") done++;
  }
  return { total, done };
}

/** Words below the YAML block (markup signs, list markers and task boxes aren't words). */
export const wordCount = (content: string) =>
  noteBody(content).replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?/gm, "").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/** Every note some other note links to (`[[…]]` or `![[…]]`) — the rest are orphans.
 *  Links from `skip` (the lists the automations write) don't count. */
export function linkedNotes(contents: ReadonlyMap<string, string>, notePaths: string[], skip: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const from of notePaths) {
    if (skip.has(from)) continue;
    const text = contents.get(from);
    if (!text || !text.includes("[[")) continue;
    for (const m of text.matchAll(WIKI_RE)) {
      const target = resolveWikiLink(notePaths, m[1].trim(), from);
      if (target && target !== from) out.add(target);
    }
  }
  return out;
}

/** Does a note's YAML pass `field op value`? Values compare without case and outer spaces;
 *  a list field (tags) passes "is"/"contains" when any of its items does. */
export function fieldMatches(content: string, field: string, op: FieldOp, value: string): boolean {
  const key = field.trim().toLowerCase();
  if (!key) return false;
  // The field's name without case too: "Status" in the node is the notes' "status".
  const data = parseFrontmatter(content);
  const raw = data[Object.keys(data).find((k) => k.toLowerCase() === key) ?? ""];
  const items = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map((v) => String(v).trim().toLowerCase());
  const want = value.trim().toLowerCase();
  const empty = items.every((v) => v === "");
  switch (op) {
    case "empty": return empty;
    case "notEmpty": return !empty;
    case "is": return items.includes(want);
    case "isNot": return !items.includes(want);
    case "contains": return want !== "" && items.some((v) => v.includes(want));
    default: return false;
  }
}

/** The value of a YAML field as text ("a, b" for a list), "" when there is none. */
export function fieldText(content: string, field: string): string {
  const key = field.trim().toLowerCase();
  const data = parseFrontmatter(content);
  const raw = data[Object.keys(data).find((k) => k.toLowerCase() === key) ?? ""];
  if (raw === undefined || raw === null) return "";
  return Array.isArray(raw) ? raw.map(String).join(", ") : String(raw);
}

export interface FieldStat { key: string; count: number; values: string[] }

/**
 * The YAML fields of `paths` (most common first) and, for each, the values the notes
 * hold (most common first; a list field's items count one by one) — what the "YAML
 * field" node offers to pick from instead of a name typed blind.
 */
export function collectFields(paths: Iterable<string>, contents: ReadonlyMap<string, string>): FieldStat[] {
  const keys = new Map<string, { count: number; values: Map<string, number> }>();
  for (const path of paths) {
    const text = contents.get(path);
    if (!text || !text.startsWith("---")) continue;
    for (const [key, raw] of Object.entries(parseFrontmatter(text))) {
      const stat = keys.get(key) ?? { count: 0, values: new Map<string, number>() };
      stat.count++;
      for (const v of Array.isArray(raw) ? raw : [raw]) {
        const value = String(v ?? "").trim();
        if (value) stat.values.set(value, (stat.values.get(value) ?? 0) + 1);
      }
      keys.set(key, stat);
    }
  }
  const byCount = <T,>(a: [T, number], b: [T, number]) => b[1] - a[1];
  return [...keys.entries()]
    .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
    .map(([key, s]) => ({ key, count: s.count, values: [...s.values.entries()].sort(byCount).map(([v]) => v) }));
}

/**
 * `stats` with the folders' own YAML fields added (the sidebar's "YAML" button): a field
 * a folder defines is offered even before a note has it, and a list field's options
 * ("[BL, Done]") come first, in the order they were written. Names and values match
 * without case — the notes' "Status: Done" is the folder's "status" option "done".
 */
export function withFolderFields(stats: FieldStat[], fields: TemplateField[]): FieldStat[] {
  const out = stats.map((s) => ({ ...s, values: [...s.values] }));
  for (const f of fields) {
    const key = f.key.trim();
    if (!key) continue;
    let stat = out.find((s) => s.key.toLowerCase() === key.toLowerCase());
    if (!stat) { stat = { key, count: 0, values: [] }; out.push(stat); }
    const options = parseFieldOptions(f.value) ?? [];
    const rest = stat.values.filter((v) => !options.some((o) => o.toLowerCase() === v.toLowerCase()));
    stat.values = [...options, ...rest];
  }
  return out;
}

const LIST_LINE_RE = /^- \[[ xX]\] \[\[[^\]\n]+\]\]/;
const TABLE_ROW_RE = /^\| \[\[[^\]\n]+\]\]/;
const TABLE_RULE_RE = /^\|(\s*:?-+:?\s*\|)+\s*$/;

const LISTED_RE = /^(?:- \[[ xX]\] |\| )\[\[([^\]|#\n]+)/;

/** The notes a list note lists now: its task lines and table rows that start with a link. */
export function listedNotes(text: string, listPath: string, notePaths: string[]): string[] {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = LISTED_RE.exec(line);
    if (!m) continue;
    const target = resolveWikiLink(notePaths, m[1].trim(), listPath);
    if (target && !out.includes(target)) out.push(target);
  }
  return out;
}

/** Text a list node may rewrite: nothing yet, or what it writes — an optional `# title`,
 *  then task lines that start with a link, or a table whose rows start with one.
 *  Anything else is someone's note. */
export function isAutomationList(text: string): boolean {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  const firstRow = lines.findIndex((l) => l.startsWith("|"));
  return lines.every((l, i) =>
    (i === 0 && /^# /.test(l)) || LIST_LINE_RE.test(l) || TABLE_ROW_RE.test(l) || TABLE_RULE_RE.test(l) || (i === firstRow && /^\|.*\|\s*$/.test(l)));
}

/** The link that opens `path` from note `from`: its bare name when no other note
 *  answers to it, else its vault path. */
export function linkTo(path: string, notePaths: string[], vaultPath: string, from: string): string {
  const rel = path.slice(vaultPath.length + 1).replace(/\.md$/i, "");
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return resolveWikiLink(notePaths, name, from) === path ? name : rel;
}

const folderOf = (path: string, vaultPath: string) => {
  const rel = path.slice(vaultPath.length + 1);
  return rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
};

/**
 * The text of a list note: `# title`, then one task per note (folder after it), sorted
 * by path. A note ticked in `previous` stays ticked — the list is rewritten every run,
 * a tick the user made must survive it.
 */
export function renderList(
  items: string[], title: string, previous: string, listPath: string, notePaths: string[], vaultPath: string,
): string {
  const ticked = new Set<string>();
  for (const line of previous.split(/\r?\n/)) {
    const m = TASK_RE.exec(line);
    if (!m || m[1] === " ") continue;
    const target = resolveWikiLink(notePaths, m[2].trim(), listPath);
    if (target) ticked.add(target);
  }
  const lines = [...items].sort((a, b) => a.localeCompare(b)).map((p) => {
    const folder = folderOf(p, vaultPath);
    return `- [${ticked.has(p) ? "x" : " "}] [[${linkTo(p, notePaths, vaultPath, listPath)}]]${folder ? ` · ${folder}` : ""}`;
  });
  const head = title.trim() ? [`# ${title.trim()}`, ""] : [];
  return [...head, ...lines, ""].join("\n");
}

const cell = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();

/** The text of a list note as a table: the note (folder after it), then a column per
 *  YAML field in `columns`. Sorted by path, like the checklist. */
export function renderTable(
  items: string[], title: string, columns: string[], contents: ReadonlyMap<string, string>,
  listPath: string, notePaths: string[], vaultPath: string,
): string {
  const cols = columns.map((c) => c.trim()).filter(Boolean);
  const rows = [...items].sort((a, b) => a.localeCompare(b)).map((p) => {
    const folder = folderOf(p, vaultPath);
    const text = contents.get(p) ?? "";
    const first = `[[${linkTo(p, notePaths, vaultPath, listPath)}]]${folder ? ` · ${cell(folder)}` : ""}`;
    return `| ${[first, ...cols.map((c) => cell(fieldText(text, c)))].join(" | ")} |`;
  });
  const head = title.trim() ? [`# ${title.trim()}`, ""] : [];
  const table = rows.length ? [`| ${["", ...cols.map(cell)].join(" | ")} |`.replace("|  |", "| |"), `|${" --- |".repeat(cols.length + 1)}`, ...rows] : [];
  return [...head, ...table, ""].join("\n");
}
