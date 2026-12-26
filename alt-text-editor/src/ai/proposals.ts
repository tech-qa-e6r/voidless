// ── What the assistant may propose ──
// It never writes. Each of these tools checks what the model asks for and turns it into a
// proposal — a card the person reads and applies, or doesn't. What's wrong with it (a path
// outside the vault, a board over a folder that isn't there, a block that doesn't exist, a
// reminder nobody could read) goes back to the model as an error, so a card that reaches
// the screen is one the app can carry out. There is no tool that deletes.
//
// The desk keeps the vault as it would be with the proposals applied — this answer's, and
// the texts and folder fields of earlier answers still waiting: the model reads its own new
// files back, a second change of a file joins the first one, and "add a column" works
// before the board is made. A card names a file by the path it has now, whatever the other
// cards do to it, so they can be applied in any order.
// Pure — see tests; carrying one out is applyChange.ts.

import type { AiToolDef } from "./provider";
import { foldPath as fold } from "../vaultPath";
import { pathParts, resolveNotePath, toRelative, type ToolOutcome, type VaultToolContext } from "./vaultTools";
import { checkGraph } from "./graphCheck";
import { automationGuide, helpText } from "./appGuide";
import { mergeLines } from "./lineDiff";
import { NODE_KINDS, parseGraph, type NodeGraph } from "../automation/nodeGraph";
import { fmKeyIn, yamlScalar } from "../automation/nodeEdits";
import { DEFAULT_DURATION_MIN, WEEKDAYS, findAlarmTokens, formatAlarmToken } from "../alarms";
import { updateBaseKeys } from "../base/boardState";
import { flowListRaw, parseFrontmatter } from "../base/frontmatter";
import { parseBase } from "../base/parseBase";
import { addMissingFields, getFmEnd, getFmFieldRaw, nameOnDisk, sanitizeFileName, setFmField } from "../editorUtils";
import { fieldsForFolder, type FileTemplate } from "../fileTemplates";
import { daysInMonth, parseHabits, serializeHabits } from "../habits/habitsData";
import { keepChoiceColors, templateChoices } from "../templateFields";

interface Field { key: string; value: string }

/** One change, ready to be carried out. Paths are vault-relative, texts have "\n" breaks. */
export type AiChange =
  | { kind: "create"; path: string; content: string }
  | { kind: "edit"; path: string; before: string; after: string }
  /** The same fields set on each note. */
  | { kind: "fields"; paths: string[]; fields: Field[] }
  | { kind: "move"; paths: string[]; folder: string }
  | { kind: "rename"; path: string; to: string }
  /** YAML fields new notes of a folder start with. */
  | { kind: "folderFields"; folder: string; fields: Field[] }
  /** Text for the note the assistant was called from: in place of the attached text (after
   *  the person's look at the diff) or beside it. */
  | { kind: "text"; text: string; mode: "replace" | "add" };

export interface AiProposal { id: number; change: AiChange }

const str = (description: string) => ({ type: "string", description });
const strs = (description: string) => ({ type: "array", items: { type: "string" }, description });
const FIELDS = (description: string) => ({
  type: "array",
  description,
  items: {
    type: "object",
    properties: { key: str("The field's name"), value: str("Its value; [a, b] is a list") },
    required: ["key", "value"],
    additionalProperties: false,
  },
});
const tool = (name: string, description: string, properties: Record<string, unknown>, required = Object.keys(properties)): AiToolDef => ({
  name, description, schema: { type: "object", properties, required, additionalProperties: false },
});

export const PROPOSAL_TOOL_DEFS: AiToolDef[] = [
  tool("create_file", "Propose a new file: a note (.md), a board (.base), an automation (.node) or a habit tracker (.habits). Folders in the path are made too. The person sees a card with it and applies it.", {
    path: str("Vault-relative path with its extension, e.g. Work/Plan.md"),
    content: str("The whole file"),
  }),
  tool("edit_file", "Propose a change of a file that exists. Read it first. Each edit replaces one piece of text; everything else stays.", {
    path: str("Vault-relative path"),
    edits: {
      type: "array",
      items: {
        type: "object",
        properties: {
          old_text: str("Text exactly as in the file, found there once. Empty: new_text goes to the end of the file"),
          new_text: str("What stands there instead"),
        },
        required: ["old_text", "new_text"],
        additionalProperties: false,
      },
    },
  }),
  tool("set_fields", "Propose YAML field values for one or more notes. This is how a card moves to another column of a board.", {
    paths: strs("Vault-relative paths of the notes"),
    fields: FIELDS("The fields to set"),
  }),
  tool("move_files", "Propose moving files right into a folder (made if it isn't there). Links to them follow. Only notes, boards, automations and trackers: a folder, a picture or a PDF is moved by the person.", {
    paths: strs("Vault-relative paths"),
    folder: str('Vault-relative folder, "" for the top of the vault'),
  }),
  tool("rename_file", "Propose a new name for a file. Links to it follow.", {
    path: str("Vault-relative path"),
    name: str("The new name, without a folder"),
  }),
  tool("set_folder_fields", "Propose the YAML fields new notes of a folder start with; the ones it has stay. A list [todo, doing, done] gives a field choices — the columns of a board grouped by it.", {
    folder: str('Vault-relative folder, "" for the whole vault'),
    fields: FIELDS("Fields to add or change"),
  }),
  tool("suggest_text", "Give the person text for the note they called you from, as a card with buttons to insert it. Use it whenever they ask to rewrite, translate, continue or write something there — not for answers to questions.", {
    text: str("The text itself, Markdown, nothing around it"),
    mode: { type: "string", enum: ["replace", "add"], description: '"replace": a new version of the attached text, whole. "add": new text that goes below it or at the cursor' },
  }),
  tool("voidless_help", 'What Voidless can do. "automations": the blocks and the format of a .node file — read it before writing one. "features": what it has that other editors don\'t, and what to press — for questions about the app. Ordinary things (tabs, search, formatting, settings) aren\'t there: say you don\'t know rather than name a button by guess.', {
    topic: { type: "string", enum: ["automations", "features"] },
  }),
];

export interface DeskContext {
  /** The vault as it is; the desk works on its own copy of `files`. */
  vault: VaultToolContext;
  /** Every folder of the vault, relative — empty ones too. */
  folders: readonly string[];
  templates: FileTemplate[];
  /** Cards of earlier answers not applied yet, oldest first: a change of the same file
   *  here takes them in, and its card replaces theirs. */
  waiting?: readonly AiChange[];
  /** Whether a note is on screen that `suggest_text` can go into. */
  hasNote: boolean;
  /** Whether a text of it is attached — what "replace" would replace. */
  hasText: boolean;
  onChange: (proposals: AiProposal[]) => void;
}

const KINDS_MADE = /\.(md|base|node|habits)$/i;
const isNote = (rel: string) => /\.md$/i.test(rel);
const lf = (s: string) => s.replace(/\r\n?/g, "\n");
/** A text of the model's as the app has them. The mark some put after an emoji ("⏰\uFE0F")
 *  can't be seen, and a reminder with it can't be read. */
const given = (s: string) => lf(s).replace(/⏰\uFE0F/g, "⏰");
const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const nameOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1);
const inFolder = (folder: string, name: string) => (folder ? `${folder}/${name}` : name);

class Refusal extends Error {}
const refuse = (why: string): never => { throw new Refusal(why); };

/** Folders the app's scans leave out: a file made there would be in no list. */
const UNSEEN = ["node_modules", "target"];
/** macOS and Windows take 255; the rest is room for a " 1". */
const MAX_NAME = 240;

/** A path the model gave → vault-relative. A folder that's `there` comes out as it's
 *  spelled: "projects/x" lands in Projects on the disk, but the app compares paths exactly,
 *  and the note was in a folder of its own. What's new gets names a file can have. Nothing
 *  hidden (.git, .obsidian, the plugins' folder) and nothing outside the vault. */
export function safePath(asked: string, vaultPath: string | null, skipFolders: readonly string[], there: readonly string[] = []): string {
  let parts = pathParts(asked);
  if (/^\s*([\\/]|~[\\/]|[a-z]:)/i.test(asked) && parts.length) {
    const root = pathParts(vaultPath ?? "");
    if (!root.length || root.some((p, i) => fold(p) !== fold(parts[i] ?? ""))) refuse(`"${asked}" isn't in the vault: a path is relative to it, with nothing in front.`);
    parts = parts.slice(root.length);
  }
  let path = "";
  for (const part of parts) {
    if (part.startsWith(".")) refuse(`"${asked}" is not a place in the vault.`);
    if (UNSEEN.includes(part) || skipFolders.some((f) => fold(f) === fold(part))) refuse(`The app doesn't show what's in "${part}": pick another place.`);
    const next = inFolder(path, part);
    const known = there.includes(next) ? next : there.find((p) => fold(p) === fold(next));
    if (!known) {
      const clean = nameOnDisk(sanitizeFileName(part));
      if (clean !== part) refuse(`"${part}" can't be a file name here; "${clean || "another name"}" can.`);
      if (part.length > MAX_NAME) refuse(`"${part}" is too long for a file name.`);
    }
    path = known ?? next;
  }
  return path;
}

/** The reminders in `text` the app can't read, or reads as something else: 30 February as
 *  a day in March, "weekly:mo,wed" as Mondays only. */
function badReminders(text: string): string[] {
  const read = new Set(findAlarmTokens(text).filter(({ raw, legacy, spec }) => {
    const [y, m, d] = spec.date.split("-").map(Number);
    const flags = legacy ? [] : raw.slice(raw.indexOf("[") + 1, -1).trim().split(/\s+/).slice(2);
    const kept = `${formatAlarmToken(spec).slice(0, -1)} ${DEFAULT_DURATION_MIN}m `;
    return new Date(y, m - 1, d).getDate() === d && flags.every((f) => kept.includes(` ${f} `));
  }).map((a) => a.index));
  return [...text.matchAll(/@⏰(?:\[[^\]\n]*\]?|\S*)/g)].filter((m) => !read.has(m.index)).map((m) => m[0]);
}

/** `was`: the text there is now. What was wrong in it already isn't this change's doing. */
function checkReminders(text: string, was = ""): void {
  const bad = badReminders(text).filter((r) => !was.includes(r));
  if (bad.length) refuse(`These reminders can't be read: ${bad.join(", ")}. The form is @⏰[YYYY-MM-DD HH:MM], a day there is, optionally with daily, monthly or weekly:mo,we (${WEEKDAYS.join(" ")}) and a length such as 90m inside the brackets.`);
}

/** A note's drawings and spreadsheets, whole. */
const appBlocks = (text: string) => (text.match(/^[ \t]*(`{3,})(?:excalidraw|univer)[ \t]*\n[\s\S]*?(?:\n[ \t]*\1`*[ \t]*$|$(?![\s\S]))/gm) ?? []).join("\n");

/** YAML that opens and never closes: all of it is text to the app. */
const yamlOpen = (text: string) => /^---[ \t]*\n/.test(text) && !getFmEnd(text);

/** `text` without blank lines on top: YAML is YAML only on the very first line. */
const fromFirstLine = (text: string) => text.replace(/^(?:[ \t]*\n)+/, "");

/** `add` at the end of `text`: after a blank line, or right under a list it goes on with.
 *  The last line keeps its own spaces: "- [ ] " is a task still empty. */
function withAtEnd(text: string, add: string): string {
  const end = text.trimEnd(), more = `${fromFirstLine(add).trimEnd()}\n`;
  if (!end) return more;
  const item = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;
  const goesOn = item.test(more) && item.test(end.slice(end.lastIndexOf("\n") + 1));
  return `${end}${text.slice(end.length).split("\n")[0]}\n${goesOn ? "" : "\n"}${more}`;
}

const BOARD_KEYS = ["folder", "groupBy", "defaultView", "columns", "sortBy", "sortDir", "title", "cardOrder", "groupOrder", "folderFilterMode", "folderFilter"];
const BOARD_LISTS = ["columns", "cardOrder", "groupOrder", "folderFilter"];
const BOARD_WORDS: Record<string, string[]> = { defaultView: ["cards", "table"], sortDir: ["asc", "desc"], folderFilterMode: ["include", "exclude"] };

/** What's wrong with a tracker that parseHabits would leave out without a word. Throws
 *  when it isn't JSON. */
function habitProblems(source: string): string[] {
  const raw = JSON.parse(source) as { habits?: unknown; checks?: unknown } | null;
  const habits = (Array.isArray(raw?.habits) ? raw.habits : []) as ({ id?: unknown; name?: unknown } | null)[];
  if (!habits.length) return ['A tracker needs "habits": [{ "id": 1, "name": "Walk" }].'];
  const out = habits.filter((h) => !Number.isInteger(h?.id) || typeof h?.name !== "string" || !h.name.trim())
    .map((h) => `${JSON.stringify(h)} isn't a habit: that's { "id": 1, "name": "Walk" }, the id a whole number.`);
  const ids = habits.map((h) => String(h?.id));
  out.push(...ids.filter((id, i) => ids.indexOf(id) !== i).map((id) => `Two habits have the id ${id}.`));
  for (const [month, days] of Object.entries((raw?.checks ?? {}) as Record<string, Record<string, unknown> | null>)) {
    const [, y, m] = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month) ?? [];
    if (!y) { out.push(`"${month}" in checks isn't a month: YYYY-MM.`); continue; }
    const last = daysInMonth(Number(y), Number(m) - 1);
    for (const [id, done] of Object.entries(days ?? {})) {
      if (!ids.includes(id)) out.push(`checks of ${month} are for habit ${id}, and there's none.`);
      if (!Array.isArray(done) || done.some((d) => !Number.isInteger(d) || d < 1 || d > last)) out.push(`checks of ${month} for habit ${id} must be days from 1 to ${last}: [3, 5].`);
    }
  }
  return out;
}

/** `before` → `after` in a file that is `now`: around what was changed there meanwhile, or
 *  null where both changed the same thing. A file of data put together line by line is
 *  looked at again, and an automation comes out switched off: the person may have turned it
 *  on while its card was open. Pure — see tests. */
export function mergeChange(path: string, before: string, after: string, now: string): string | null {
  const merged = mergeLines(before, after, now);
  if (merged === null || now === before) return merged;
  try {
    if (/\.node$/i.test(path)) {
      const graph = checkGraph(merged, parseGraph(now));
      return graph.ok ? graph.content : null;
    }
    if (/\.habits$/i.test(path)) return habitProblems(merged).length ? null : merged;
    const keys = /\.base$/i.test(path) ? merged.match(/^[\w-]+(?=[ \t]*:)/gm) ?? [] : [];
    return new Set(keys).size < keys.length ? null : merged;
  } catch { return null; }
}

/** Whether two cards are about the same thing, so the newer one stands for both. */
export function sameTarget(a: AiChange, b: AiChange): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((p) => y.some((q) => fold(p) === fold(q)));
  if ((a.kind === "create" || a.kind === "edit") && (b.kind === "create" || b.kind === "edit")) return fold(a.path) === fold(b.path);
  if (a.kind === "folderFields" && b.kind === "folderFields") return fold(a.folder) === fold(b.folder);
  if (a.kind === "rename" && b.kind === "rename") return fold(a.path) === fold(b.path);
  if (a.kind === "move" && b.kind === "move") return same(a.paths, b.paths);
  return a.kind === "fields" && b.kind === "fields" && same(a.paths, b.paths) && same(a.fields.map((f) => f.key), b.fields.map((f) => f.key));
}

/** A change that came back to how things are. */
const changesNothing = (c: AiChange) =>
  c.kind === "edit" ? c.before === c.after
    : c.kind === "rename" ? c.path === c.to
      : c.kind === "move" && c.paths.every((p) => fold(parentOf(p)) === fold(c.folder));

const CARD = "The person sees it as a card; nothing is written until they apply it.";
const said = (fields: readonly Field[]) => fields.map((f) => `${f.key} = ${f.value || "(empty)"}`).join(", ");

export class ProposalDesk {
  private readonly ctx: DeskContext;
  private readonly files: Map<string, string>;
  /** Where each of `files` is now, before any card is applied: the cards name it so. One
   *  that isn't here is only on a card — of this answer or an earlier one. */
  private readonly origin: Map<string, string>;
  private readonly folders = new Set<string>();
  private templates: FileTemplate[];
  private list: AiProposal[] = [];
  private nextId = 1;
  private guideSent = false;

  constructor(ctx: DeskContext) {
    this.ctx = ctx;
    this.files = new Map(ctx.vault.files);
    this.origin = new Map([...ctx.vault.files.keys()].map((p) => [p, p]));
    this.templates = ctx.templates;
    for (const f of ctx.folders) this.addFolder(f);
    for (const p of ctx.vault.files.keys()) this.addFolder(parentOf(this.rel(p)));
    for (const c of ctx.waiting ?? []) this.takeIn(c);
  }

  /** A text or folder fields still waiting on a card, as if applied. One the vault has
   *  moved past isn't: a file is there now, or the same lines were changed since. */
  private takeIn(c: AiChange): void {
    if (c.kind === "create" && !this.fileAt(c.path)) {
      this.files.set(this.abs(c.path), c.content);
      this.addFolder(parentOf(c.path));
    } else if (c.kind === "edit") {
      const at = this.abs(c.path), now = this.files.get(at);
      const next = now === undefined ? null : mergeChange(c.path, c.before, c.after, lf(now));
      if (next !== null) this.files.set(at, next);
    } else if (c.kind === "folderFields") {
      this.templates = withFolderFields(this.templates, c.folder, c.fields, "proposed");
      this.addFolder(c.folder);
    } else if (c.kind === "move") {
      this.addFolder(c.folder);
    }
  }

  /** The choices of a folder's field with the proposals in — a board's columns. */
  choices(folder: string, key: string): string[] {
    const field = fieldsForFolder(folder, this.templates).find((f) => f.key === key);
    return field ? templateChoices(field.value) : [];
  }

  /** What the reading tools see: the vault with this answer's proposals in it. */
  get vault(): VaultToolContext {
    return { ...this.ctx.vault, files: this.files, templates: this.templates, folders: [...this.folders] };
  }

  has(name: string): boolean {
    return PROPOSAL_TOOL_DEFS.some((t) => t.name === name);
  }

  run(name: string, input: Record<string, unknown>): ToolOutcome {
    try {
      switch (name) {
        case "create_file": return this.create(text(input, "path"), text(input, "content"));
        case "edit_file": return this.edit(text(input, "path"), list(input, "edits"));
        case "set_fields": return this.setFields(names(input, "paths"), fields(input));
        case "move_files": return this.move(names(input, "paths"), text(input, "folder"));
        case "rename_file": return this.rename(text(input, "path"), text(input, "name"));
        case "set_folder_fields": return this.setFolderFields(text(input, "folder"), fields(input));
        case "suggest_text": return this.suggest(text(input, "text"), text(input, "mode"));
        case "voidless_help": {
          const topic = text(input, "topic");
          if (topic === "automations") this.guideSent = true;
          return { content: helpText(topic) };
        }
        default: return { content: `There is no tool called "${name}".`, isError: true };
      }
    } catch (e) {
      if (e instanceof Refusal) return { content: e.message, isError: true };
      throw e;
    }
  }

  // ── The vault as it would be ──

  private abs(rel: string): string {
    const root = this.ctx.vault.vaultPath;
    return root ? `${root}/${rel}` : rel;
  }

  private rel(abs: string): string {
    return toRelative(this.ctx.vault.vaultPath, abs);
  }

  private place(asked: string): string {
    return safePath(asked, this.ctx.vault.vaultPath, this.ctx.vault.skipFolders, [...this.folders]);
  }

  private existing(asked: string): string {
    const found = resolveNotePath(this.vault, asked);
    if (typeof found === "string") return this.rel(found);
    const rel = fold(pathParts(asked).join("/"));
    return refuse([...this.folders].some((f) => fold(f) === rel) ? `"${asked}" is a folder: name the files in it. A folder itself is moved or renamed only by the person.` : found.error);
  }

  /** The names that are taken, folded → the file: plan.md is Plan.md to the disk. With the
   *  cards applied and without — a name one card frees is taken as long as it isn't. */
  private taken(): Map<string, string> {
    const paths = (of: Iterable<[string, string]>) => [...of].map(([at, file]): [string, string] => [fold(this.rel(at)), this.rel(file)]);
    return new Map([...paths([...this.origin].map(([file, at]) => [at, file])), ...paths([...this.files.keys()].map((p) => [p, p]))]);
  }

  private fileAt(rel: string): string | undefined {
    return this.files.has(this.abs(rel)) ? rel : this.taken().get(fold(rel));
  }

  private refuseName(there: string): never {
    const now = this.now(there);
    return refuse(now === there ? `"${there}" is there already: read it and use edit_file, or pick another name.` : `"${now}" is a free name only once its card is applied: pick another one.`);
  }

  /** The text of a file, with the cards applied. */
  private held(rel: string): string {
    return lf(this.files.get(this.abs(rel)) ?? "");
  }

  private onlyProposed(rel: string): boolean {
    return !this.origin.has(this.abs(rel));
  }

  private hasFolder(rel: string): boolean {
    return rel === "" || this.folders.has(rel);
  }

  private addFolder(rel: string): void {
    for (let at = rel; at && !this.folders.has(at); at = parentOf(at)) this.folders.add(at);
  }

  /** The file at `from` is at `to` once its card is applied. */
  private carry(from: string, to: string): void {
    for (const map of [this.files, this.origin]) {
      const held = map.get(this.abs(from));
      map.delete(this.abs(from));
      if (held !== undefined) map.set(this.abs(to), held);
    }
  }

  /** Where the file is now — what a card calls it. */
  private now(rel: string): string {
    return this.rel(this.origin.get(this.abs(rel)) ?? this.abs(rel));
  }

  /** The card of a file's new text: a new file's whole, else the change of what it holds. */
  private textCard(rel: string, content: string): Extract<AiChange, { kind: "create" | "edit" }> {
    if (this.onlyProposed(rel)) return { kind: "create", path: rel, content };
    const path = this.now(rel);
    return { kind: "edit", path, before: lf(this.ctx.vault.files.get(this.abs(path)) ?? ""), after: content };
  }

  /** A card up: in the place of this answer's one about the same thing, which goes when the
   *  change comes back to how things are. */
  private put(change: AiChange): void {
    const at = this.list.findIndex((p) => sameTarget(p.change, change));
    const id = at < 0 ? this.nextId++ : this.list[at].id;
    const card = changesNothing(change) ? [] : [{ id, change }];
    this.list = at < 0 ? [...this.list, ...card] : [...this.list.slice(0, at), ...card, ...this.list.slice(at + 1)];
  }

  private told(...lines: string[]): ToolOutcome {
    this.ctx.onChange(this.list);
    return { content: lines.join("\n") };
  }

  private propose(change: AiChange, what: string, notes: string[] = []): ToolOutcome {
    this.put(change);
    return changesNothing(change) ? this.told("That is how it is now, so there is no card for it.") : this.told(`Proposed: ${what}. ${CARD}`, ...notes);
  }

  // ── Files ──

  /** A file's text checked and tidied by its kind. `was`: its text now, for a change. */
  private checked(rel: string, content: string, was?: string): { content: string; notes: string[] } {
    if (/\.node$/i.test(rel)) return this.checkedGraph(content, this.onlyProposed(rel) ? undefined : was);
    if (/\.base$/i.test(rel)) return this.checkedBoard(content, was);
    if (/\.habits$/i.test(rel)) {
      let old: string[] = [];
      try { old = was === undefined ? [] : habitProblems(was); } catch { /* broken: this may be what mends it */ }
      try {
        const wrong = habitProblems(content).filter((p) => !old.includes(p));
        if (wrong.length) refuse(wrong.join("\n"));
        return { content: serializeHabits(parseHabits(content)), notes: [] };
      } catch (e) {
        if (e instanceof Refusal) throw e;
        return refuse(`It isn't valid JSON: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    if (yamlOpen(content) && !yamlOpen(was ?? "")) refuse('The YAML at the top is never closed: it needs a second "---" line.');
    checkReminders(content, was);
    if (appBlocks(content) !== appBlocks(was ?? "")) refuse("```excalidraw and ```univer blocks hold the app's own data: they can't be added, changed or removed.");
    this.checkChoices(rel, content, was);
    return { content, notes: [] };
  }

  /** `was`: the automation in the file, none while it's only on a card — its blocks have
   *  no places yet, and nothing they did is remembered. */
  private checkedGraph(content: string, was?: string): { content: string; notes: string[] } {
    let old: NodeGraph | undefined;
    try { old = was === undefined ? undefined : parseGraph(was); } catch { /* broken: this may be what mends it */ }
    const got = checkGraph(content, old);
    if (!got.ok) {
      const guide = this.guideSent ? "" : `\n\n${automationGuide()}`;
      this.guideSent = true;
      return refuse(`This automation can't work yet:\n${got.problems.map((p) => `- ${p}`).join("\n")}${guide}`);
    }
    // Looked for where it isn't, a note is never found, and nothing says so. An action makes
    // the folder it needs.
    const there = new Set(["", ...this.folders].map(fold));
    const missing = got.graph.nodes.filter((n) => NODE_KINDS[n.kind].category !== "action").flatMap((n) =>
      [n.params.folder, n.params.except].flat().filter((f) => typeof f === "string" && !there.has(fold(pathParts(f).join("/")))).map((f) => `${n.id}: there is no folder "${String(f)}".`));
    const notes = [...got.notes, ...missing];
    return { content: got.content, notes: notes.length ? ["Worth fixing:", ...notes.map((n) => `- ${n}`)] : [] };
  }

  private checkedBoard(content: string, was?: string): { content: string; notes: string[] } {
    const base = parseBase(content) as unknown as Record<string, unknown>;
    const old = parseBase(was ?? "") as unknown as Record<string, unknown>;
    // What the file has already isn't this change's doing: a newer build's key, a remark.
    const kept = (key: string) => was !== undefined && JSON.stringify(base[key]) === JSON.stringify(old[key]);
    const fenced = /^---[ \t]*\n([\s\S]*?)\n--?-[ \t]*(?:\n([\s\S]*))?$/.exec(content.trim());
    const stray = [...(fenced?.[1] ?? content).split("\n").filter((l) => !/^\s*(?:$|#|- |[\w-]+[ \t]*:)/.test(l)), ...(fenced?.[2] ?? "").split("\n")]
      .map((l) => l.trim()).find((l) => l && !was?.includes(l));
    if (stray) refuse(`A board is "key: value" lines and lists of "- item" lines, nothing else: not "${stray}".`);
    for (const [key, value] of Object.entries(base)) {
      if (kept(key)) continue;
      if (!BOARD_KEYS.includes(key)) refuse(`A board has no "${key}". It takes: ${BOARD_KEYS.slice(0, 7).join(", ")}.`);
      if (BOARD_LISTS.includes(key) && !Array.isArray(value)) refuse(`"${key}" is a list, an item a line:\n${key}:\n  - "one"\n  - "two"`);
      if (!BOARD_LISTS.includes(key) && Array.isArray(value)) refuse(`"${key}" needs its value on the same line.`);
      if (BOARD_WORDS[key] && !BOARD_WORDS[key].includes(String(value))) refuse(`"${key}" is ${BOARD_WORDS[key].join(" or ")}.`);
    }
    if (base.defaultView === "cards" && !base.groupBy && !(kept("defaultView") && kept("groupBy"))) refuse('A kanban needs "groupBy": the field its columns come from.');
    const tidy = content.endsWith("\n") ? content : `${content}\n`;
    if (kept("folder")) return { content: tidy, notes: [] };

    const folder = String(base.folder);
    if (!folder) refuse('A board needs "folder": the folder its cards are in, or "." for the whole vault.');
    const rel = this.place(folder);
    if (!this.hasFolder(rel)) refuse(`There is no folder "${folder}". Make a note in it first, or name a folder that is there.`);
    const key = base.defaultView === "cards" ? String(base.groupBy) : "";
    const known = !key || fieldsForFolder(rel, this.templates).some((f) => f.key === key) || [...this.files].some(([p, note]) => isNote(p) && (!rel || this.rel(p).startsWith(`${rel}/`)) && key in parseFrontmatter(note));
    return {
      content: folder === (rel || ".") ? tidy : updateBaseKeys(tidy, { folder: rel ? `"${rel}"` : "." }),
      notes: known ? [] : [`No note there has "${key}" and new ones don't get it, so the board has one column: give the folder its choices with set_folder_fields.`],
    };
  }

  /** A field with choices holds one of them, under the folder's own name for it: any other
   *  value is one more column on the board, any other name none at all. */
  private checkChoices(rel: string, content: string, was = ""): void {
    const now = parseFrontmatter(content), old = parseFrontmatter(was);
    for (const f of fieldsForFolder(parentOf(rel), this.templates)) {
      const choices = templateChoices(f.value), value = now[f.key];
      const other = value === undefined && Object.keys(now).find((k) => fold(k) === fold(f.key) && !(k in old));
      if (other) refuse(`The field is "${f.key}" in ${parentOf(rel) || "the vault"}, not "${other}".`);
      if (!choices.length || typeof value !== "string" || !value || value === old[f.key] || choices.some((c) => fold(c) === fold(value))) continue;
      refuse(`"${f.key}" in ${parentOf(rel) || "the vault"} is one of ${choices.join(", ")} — not "${value}". To add a choice use set_folder_fields.`);
    }
  }

  private create(asked: string, raw: string): ToolOutcome {
    const named = this.place(asked).replace(KINDS_MADE, (ext) => ext.toLowerCase());
    if (!KINDS_MADE.test(named)) refuse("A new file is a .md, .base, .node or .habits one: give the path with its extension.");
    const there = this.fileAt(named);
    if (there && !this.onlyProposed(there)) this.refuseName(there);
    // The same new file again: its card takes the newer text.
    const path = there ?? named;
    const { content, notes } = this.checked(path, fromFirstLine(given(raw)));
    // As any new note of that folder: the fields it doesn't have yet, at their defaults.
    const whole = isNote(path) ? addMissingFields(content, fieldsForFolder(parentOf(path), this.templates)) : content;
    this.files.set(this.abs(path), whole);
    this.addFolder(parentOf(path));
    return this.propose({ kind: "create", path, content: whole }, there ? `${path}, the new version` : `the new file ${path}`, notes);
  }

  private edit(asked: string, edits: unknown[]): ToolOutcome {
    const rel = this.existing(asked);
    const now = this.held(rel);
    let next = now;
    if (!edits.length) refuse('"edits" is empty.');
    for (const [i, raw] of edits.entries()) {
      const e = raw as Record<string, unknown> | null;
      if (!e || typeof e.old_text !== "string" || typeof e.new_text !== "string") return refuse(`edits[${i}] needs "old_text" and "new_text".`);
      const old = lf(e.old_text), add = given(e.new_text);
      if (!old) { next = withAtEnd(next, add); continue; }
      const at = next.indexOf(old);
      if (at < 0) refuse(`edits[${i}]: that text isn't in ${rel}. Read the file and copy it exactly.`);
      if (next.indexOf(old, at + 1) >= 0) refuse(`edits[${i}]: that text is in ${rel} more than once. Give more of what's around it.`);
      next = next.slice(0, at) + add + next.slice(at + old.length);
    }
    const { content, notes } = this.checked(rel, next, now);
    if (content === now) refuse(`That changes nothing.${/\.node$/i.test(rel) ? " Only the person turns an automation on." : ""}`);
    this.files.set(this.abs(rel), content);
    const card = this.textCard(rel, content);
    // One card a file: this one's text has the fields this answer set on the note.
    this.list = this.list.flatMap((p) => {
      if (p.change.kind !== "fields" || !p.change.paths.includes(card.path)) return [p];
      const paths = p.change.paths.filter((q) => q !== card.path);
      return paths.length ? [{ id: p.id, change: { ...p.change, paths } }] : [];
    });
    const more = this.list.some((p) => sameTarget(p.change, card));
    return this.propose(card, more ? `the changes of ${rel}, together` : `a change of ${rel}`, notes);
  }

  private setFields(asked: string[], set: Field[]): ToolOutcome {
    if (!asked.length || !set.length) refuse("It needs at least one note and one field.");
    const paths = [...new Set(asked.map((p) => this.existing(p)))];
    const other = paths.find((p) => !isNote(p));
    if (other) refuse(`"${other}" isn't a note: only notes have YAML fields.`);
    const changed = paths.flatMap((rel) => {
      const now = this.held(rel), content = withFields(now, set);
      this.checkChoices(rel, content, now);
      return content === now ? [] : [{ rel, content }];
    });
    if (!changed.length) refuse("They have these values already.");
    const rest: string[] = [];
    for (const { rel, content } of changed) {
      this.files.set(this.abs(rel), content);
      const card = this.textCard(rel, content);
      // A note that has a card of its own gets them in its text there.
      if (card.kind === "create" || this.list.some((p) => sameTarget(p.change, card))) this.put(card);
      else rest.push(card.path);
    }
    if (rest.length) this.put({ kind: "fields", paths: rest, fields: set });
    return this.told(`Proposed: ${said(set)} for ${changed.length} note(s). ${CARD}`);
  }

  private move(asked: string[], into: string): ToolOutcome {
    if (!asked.length) refuse("It needs at least one file.");
    const folder = this.place(into);
    const paths = [...new Set(asked.map((p) => this.existing(p)))].filter((p) => parentOf(p) !== folder);
    if (!paths.length) refuse(`They are in "${folder || "the top of the vault"}" already.`);
    const fresh = paths.find((p) => this.onlyProposed(p));
    if (fresh) refuse(`"${fresh}" is only proposed so far: propose it at its new place instead.`);
    const taken = this.taken(), names = paths.map((p) => fold(nameOf(p)));
    const twin = paths.find((p, i) => (taken.get(fold(inFolder(folder, nameOf(p)))) ?? p) !== p || names.indexOf(names[i]) !== i);
    if (twin) refuse(`"${folder || "the top of the vault"}" would have two files called "${nameOf(twin)}": rename one of them first.`);
    const now = paths.map((p) => this.now(p));
    for (const p of paths) this.carry(p, inFolder(folder, nameOf(p)));
    this.addFolder(folder);
    return this.propose({ kind: "move", paths: now, folder }, `${paths.length} file(s) into "${folder || "the top of the vault"}"`);
  }

  private rename(asked: string, name: string): ToolOutcome {
    const path = this.existing(asked);
    const ext = path.slice(path.lastIndexOf("."));
    const bare = name.trim().toLowerCase().endsWith(ext.toLowerCase()) ? name.trim().slice(0, -ext.length) : name.trim();
    if (!bare || /[/\\]/.test(bare)) refuse("Give a name only; move_files changes the folder.");
    const to = this.place(inFolder(parentOf(path), `${bare}${ext}`));
    if (to === path) refuse("It has that name already.");
    if (this.onlyProposed(path)) refuse(`"${path}" is only proposed so far: propose it under the new name instead.`);
    const there = this.fileAt(to);
    if (there && there !== path) this.refuseName(there);
    const now = this.now(path);
    this.carry(path, to);
    return this.propose({ kind: "rename", path: now, to: inFolder(parentOf(now), nameOf(to)) }, `${path} becomes ${to}`);
  }

  private setFolderFields(asked: string, set: Field[]): ToolOutcome {
    const folder = this.place(asked);
    if (!set.length) refuse("It needs at least one field.");
    const card = (fields: Field[]): AiChange => ({ kind: "folderFields", folder, fields });
    // It takes the place of the card about this folder — of an earlier answer too — and
    // keeps what that one set.
    const had = [...(this.ctx.waiting ?? []), ...this.list.map((p) => p.change)].filter((c) => sameTarget(c, card(set))).pop();
    const kept = had?.kind === "folderFields" ? had.fields.filter((f) => !set.some((s) => fold(s.key) === fold(f.key))) : [];
    const before = JSON.stringify(fieldsForFolder(folder, this.templates));
    this.templates = withFolderFields(this.templates, folder, set, "proposed");
    const after = fieldsForFolder(folder, this.templates);
    if (JSON.stringify(after) === before) refuse("New notes there start with these already.");
    // The folder counts as there: the board over it is proposed next.
    this.addFolder(folder);
    return this.propose(card([...kept, ...set]), `new notes in "${folder || "the whole vault"}" start with ${said(after)}`);
  }

  private suggest(raw: string, mode: string): ToolOutcome {
    if (!this.ctx.hasNote) refuse("No note is on screen to put text into. Answer in the chat, or use create_file.");
    // The first line's indent stays: it may be a sub-task in the place of one.
    const body = fromFirstLine(given(raw)).trimEnd();
    if (!body) refuse("The text is empty.");
    checkReminders(body);
    this.put({ kind: "text", text: body, mode: mode === "replace" && this.ctx.hasText ? "replace" : "add" });
    return this.told("Shown to the person with buttons to put it into the note.");
  }
}

/** A change in a few words, for the model: the next question says what became of it. */
export function changeLine(c: AiChange): string {
  const some = (paths: string[]) => (paths.length > 4 ? `${paths.slice(0, 3).join(", ")} and ${paths.length - 3} more` : paths.join(", "));
  switch (c.kind) {
    case "create": return `new file ${c.path}`;
    case "edit": return `change of ${c.path}`;
    case "fields": return `${said(c.fields)} for ${some(c.paths)}`;
    case "move": return `${some(c.paths)} into ${c.folder || "the top of the vault"}`;
    case "rename": return `${c.path} renamed to ${c.to}`;
    case "folderFields": return `fields of new notes in ${c.folder || "the vault"}: ${said(c.fields)}`;
    case "text": return "text for the note";
  }
}

/** A value as the YAML that reads back as it: a [a, b] list and one given in quotes as they
 *  are, anything else as text — "[[Note]]" bare is a list in a list, "[2027] Plan [final]"
 *  one that never was. */
function yamlValue(value: string): string {
  if (!value || /^"(?:[^"\\\n]|\\.)*"$|^'(?:[^'\n]|'')*'$/.test(value)) return value;
  if (!/^\[(?!\[).*\]$/.test(value)) return yamlScalar(value);
  const items = flowListRaw(value);
  return items.some((i) => !/^["']/.test(i) && /[[\]]/.test(i)) ? yamlScalar(value) : `[${items.map(yamlValue).join(", ")}]`;
}

/** `content` with the fields set, under the note's own spelling of their names and with the
 *  line breaks it has. */
export function withFields(content: string, set: readonly Field[]): string {
  const out = set.reduce((now, f) => {
    const key = getFmFieldRaw(now, f.key) === undefined ? fmKeyIn(now, f.key) : f.key;
    return setFmField(now, key, yamlValue(f.value));
  }, content.replace(/\r\n/g, "\n"));
  return content.includes("\r\n") ? out.replace(/\n/g, "\r\n") : out;
}

/** The folder templates with `set` in the fields of `folder`: into the template that is
 *  just this folder's, else a new one that starts with what applied there until now —
 *  the nearest template wins, and the folder would lose its parent's fields. */
export function withFolderFields(templates: FileTemplate[], folder: string, set: readonly Field[], id: string): FileTemplate[] {
  const isKey = (a: string) => (f: { key: string }) => fold(f.key.trim()) === fold(a.trim());
  const isHere = (mark: string) => fold(mark.replace(/^\/+|\/+$/g, "")) === fold(folder);
  const merge = (now: FileTemplate["fields"]) => [
    ...now.map((f) => { const s = set.find(isKey(f.key)); return s ? keepChoiceColors({ ...f, value: yamlValue(s.value) }) : f; }),
    ...set.filter((s) => !now.some(isKey(s.key))).map((s) => ({ key: s.key, value: yamlValue(s.value) })),
  ];
  const own = templates.find((t) => t.folders.length === 1 && isHere(t.folders[0]));
  if (own) return templates.map((t) => (t === own ? { ...t, fields: merge(t.fields) } : t));
  // The folder leaves a template it shares with others: a folder is in one at most.
  const rest = templates.map((t) => ({ ...t, folders: t.folders.filter((f) => !isHere(f)) }));
  return [...rest, { id, name: nameOf(folder) || "Vault", folders: [folder], fields: merge(fieldsForFolder(folder, templates)) }];
}

// ── The model's arguments ──

function text(input: Record<string, unknown>, key: string): string {
  const v = input[key];
  return typeof v === "string" ? v : refuse(`"${key}" must be a string.`);
}
function list(input: Record<string, unknown>, key: string): unknown[] {
  const v = input[key];
  return Array.isArray(v) ? v : refuse(`"${key}" must be a list.`);
}
function names(input: Record<string, unknown>, key: string): string[] {
  const v = list(input, key);
  return v.every((x) => typeof x === "string") ? v : refuse(`"${key}" must be a list of strings.`);
}
/** Field names and values that a line of YAML can hold; of a name given twice, the last. */
function fields(input: Record<string, unknown>): Field[] {
  const pairs = list(input, "fields").map((raw, i): [string, string] => {
    const f = raw as Record<string, unknown> | null;
    if (!f || typeof f.key !== "string" || typeof f.value !== "string") return refuse(`fields[${i}] needs "key" and "value", both strings.`);
    const key = f.key.trim();
    if (!key || /[:\n#]|^[-?[\]{}"'&*!|>%@`]/.test(key)) refuse(`"${f.key}" can't be a field's name.`);
    return [key, given(f.value).trim()];
  });
  return [...new Map(pairs)].map(([key, value]) => ({ key, value }));
}
