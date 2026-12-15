// What one run of a .node graph does, worked out without touching the disk: which notes
// reach each node, and what the actions would do — moves, renames, notes to the Trash,
// edits of notes' text, list notes. The runner (useAutomations.ts) applies the plan;
// the canvas shows the counts. Pure — see tests.

import { WEEKDAYS, formatAlarmToken, toDateStr } from "../alarms";
import { dayOf } from "../noteDates";
import { applyEditOps, fillText, fillValue, hasTag, inDoubleQuotes, templateFields, yamlScalar, type EditOp, type FillVars } from "./nodeEdits";
import { applyTemplateVars, extractFileName } from "../templateFields";
import { conflictOriginalName } from "../conflictCopies";
import {
  fieldMatches, fieldText, isAutomationList, linkTo, linkedNotes, listedNotes, noteBody, noteName, renderList, renderTable,
  taskCounts, taskLinks, tickedLinks, wordCount,
} from "./nodeNotes";
import { NODE_KINDS, reachableFrom, strParam, topoOrder, type FieldOp, type GraphLink, type GraphNode, type NodeGraph, type PortName } from "./nodeGraph";

export {
  collectFields, fieldMatches, isAutomationList, renderList, renderTable, tickedLinks, withFolderFields,
  type FieldStat,
} from "./nodeNotes";

/** Why the graph runs. "save": a note was saved (or changed by the app — a kanban card
 *  moved). "daily": the schedule — `due` names the Schedule nodes whose time has come
 *  (all of them when left out). "command": ⌘P on the open note. "manual": "Run now". */
export type RunEvent =
  | { kind: "save"; path: string }
  | { kind: "daily"; due?: string[] }
  | { kind: "command"; path: string }
  | { kind: "manual" };

export interface RunContext {
  vaultPath: string;
  /** Every note of the vault (absolute paths, .md only matter) and its text. */
  contents: ReadonlyMap<string, string>;
  /** When each note last changed (ms; from the note-dates journal, not the disk — see
   *  noteDates.ts). A note missing here never counts as stale. */
  changedAt?: ReadonlyMap<string, number>;
  /** The day each note appeared (local midnight, ms; same journal). */
  createdAt?: ReadonlyMap<string, number>;
  now: number;
  /** Absolute folders whose notes no source hands on (the templates folder). */
  ignoreDirs?: string[];
  /** The templates folder (absolute) — where "Template fields" finds its template. */
  templatesDir?: string;
  /** Once-per-note action node → the notes (absolute) it already did. */
  done?: ReadonlyMap<string, ReadonlySet<string>>;
  /** This computer approved the graph (nodeTrust.ts). Only then does a Text filter run
   *  its "matches regex" pattern: a pattern can keep the app busy for good, and the
   *  canvas counts a graph from someone else's vault the moment it's opened (Run now and
   *  ⌘P run one that isn't approved, too). Not approved, the filter lets nothing past. */
  approved?: boolean;
  /** The note-dates journal is read (noteDatesStore's datesKnown). Until it is, every note
   *  is "without a date" — on the "no" side of a Date block a whole folder went to the
   *  archive, and First N kept the newest by path — so the blocks that go by dates hand
   *  nothing on (`waiting`). Left out: read. */
  datesReady?: boolean;
  /** The day the journal first knew each note (local midnight, ms): a note there before the
   *  journal has no day it was made, but it was made that day or before. */
  knownSince?: ReadonlyMap<string, number>;
}

export interface PlannedMove { node: string; path: string; toDir: string }
/** `name`: the new file name without ".md". */
export interface PlannedRename { node: string; path: string; name: string }
export interface PlannedTrash { node: string; path: string }
/** A note for Claude: `mode` "below" adds the answer under the note, "copy" writes a copy. */
export interface PlannedAi { node: string; path: string; instruction: string; mode: "below" | "copy" }
/** Everything the actions do to one note's text, in order. `before` is the text the plan
 *  saw; the runner applies `ops` again to the text on disk. `nodes`: who asked. `exists`:
 *  the note was there — gone from the disk by then, it's left alone, not made anew
 *  ("Add a line" makes its log note, nothing else makes notes). */
export interface PlannedEdit { path: string; ops: EditOp[]; before: string; after: string; nodes: string[]; exists: boolean }
/** A note "Create note" makes: `content` is its start (the template's, or nothing). */
export interface PlannedCreate { node: string; path: string; content: string }
/** `blocked`: the note is there and isn't a list this node writes — it's left alone. */
export interface PlannedList { node: string; path: string; content: string; items: string[]; blocked: boolean }

export interface RunPlan {
  /** What left each node, by port. A node that didn't fire this run is missing. */
  flows: Record<string, Partial<Record<PortName, string[]>>>;
  /** What reached each node (actions included). */
  inputs: Record<string, string[]>;
  moves: PlannedMove[];
  renames: PlannedRename[];
  trash: PlannedTrash[];
  edits: PlannedEdit[];
  lists: PlannedList[];
  ai: PlannedAi[];
  /** Notes made this run — before anything else, so the blocks after can fill them. */
  creates: PlannedCreate[];
  /** Once-per-note action node → the notes it does this run (the journal keeps them). */
  done: Record<string, string[]>;
  /** Once-per-note action node → the notes that reached it but it did before (skipped). */
  already: Record<string, string[]>;
  /** Text filters whose pattern didn't run — the graph isn't approved here
   *  (RunContext.approved): no note went past them. */
  held: string[];
  /** Blocks that go by dates and handed nothing on: the dates journal isn't read yet
   *  (RunContext.datesReady). */
  waiting: string[];
  /** Rename block → the notes it left alone: the name they'd get is taken (by a note
   *  there, or by one renamed before them this run) — "{{date}}" for three notes. */
  clashes: Record<string, { path: string; name: string }[]>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const strs = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : fallback);

/** A vault-relative path as typed in a node ("Archive/", "/Projects", "\\a\\b") → absolute. */
export function absPath(vaultPath: string, rel: string): string {
  const clean = rel.replace(/\\/g, "/").split("/").map((s) => s.trim()).filter((s) => s && s !== "." && s !== "..").join("/");
  return clean ? `${vaultPath}/${clean}` : vaultPath;
}

const isInside = (path: string, dir: string) => path.startsWith(`${dir}/`);
/** macOS and Windows disks don't tell "Archive" from "archive" (nor composed from
 *  decomposed letters): a folder typed in another case is the same folder. Windows
 *  vault roots come with backslashes, folders built elsewhere with slashes. */
const fold = (p: string) => p.replace(/\\/g, "/").normalize("NFC").toLowerCase();
const inFolder = (path: string, dir: string) => isInside(fold(path), fold(dir));
export const isNote = (path: string) => /\.md$/i.test(path);
export const withMd = (rel: string) => (!rel.trim() || /\.md$/i.test(rel.trim()) ? rel : `${rel.trim()}.md`);

/** A template's text from the vault scan. The folder comes from the setting with slashes
 *  ("C:/Users/me/Vault/Templates") while the scan keys a Windows vault by its root as the
 *  app holds it ("C:\\Users\\me\\Vault/Templates/Daily.md"), and a typed folder may differ
 *  in case — so a miss is looked up folded. */
function templateText(ctx: RunContext, name: string): string | undefined {
  if (!ctx.templatesDir) return undefined;
  const path = absPath(ctx.templatesDir, withMd(name));
  const exact = ctx.contents.get(path);
  if (exact !== undefined) return exact;
  const want = fold(path);
  for (const [p, text] of ctx.contents) if (fold(p) === want) return text;
  return undefined;
}

/** Characters a file name can't have on macOS or Windows, and the ones a link can't carry. */
const BAD_NAME = /[\\/:*?"<>|#^[\]\r\n]/g;
export const cleanFileName = (name: string) => name.replace(BAD_NAME, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "");

/** Paths of the notes that list and log nodes write — never handed on by a source, or the
 *  review list would review itself, and a log inside the folder its source watches was
 *  moved away with the notes it logs (a new one begun the next day). */
function listFiles(graph: NodeGraph, noteAt: NoteAt): Set<string> {
  const out = new Set<string>();
  for (const n of graph.nodes) {
    if ((n.kind === "list" || n.kind === "append") && strParam(n.params.file).trim()) out.add(noteAt(strParam(n.params.file)));
  }
  return out;
}

/** A note's name as a block types it, its {{date}} and {{time}} filled — the time without
 *  its ":" ("1200", as Create note makes it): Windows takes no ":" in a file name. */
export const fillNoteName = (file: string, now: number) => {
  const at = new Date(now);
  return fillValue(file.replace(/\{\{\s*time\s*\}\}/gi, cleanFileName(fillValue("{{time}}", at))), at);
};

/** The note a list or log block writes: "Journal/{{date}}" is today's (not a "{{date}}.md"). */
export const targetNote = (vaultPath: string, file: string, now: number) => absPath(vaultPath, withMd(fillNoteName(file, now)));

/** The note a block names (a list's, a log's, Ticked links'), as the vault has it: typed in
 *  another case ("work/moved log"), it's the note on the disk ("Work/Moved log.md"). */
type NoteAt = (file: string) => string;

/** List note → the folders its ticks send notes to: "Ticked links" in that list leading to a
 *  "Move". A note there was dealt with — listed again (it's still old, still matches),
 *  it came back ticked every day and the list never got shorter. */
function dealtWithDirs(graph: NodeGraph, vaultPath: string, noteAt: NoteAt): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const from = reachableFrom(graph);
  const moves = graph.nodes.filter((m) => m.kind === "move" && strParam(m.params.folder).trim());
  for (const c of graph.nodes) {
    if (c.kind !== "checked" || c.params.anywhere === true || !strParam(c.params.file).trim()) continue;
    const list = noteAt(strParam(c.params.file));
    const leadsTo = from(c.id);
    for (const m of moves) {
      if (!leadsTo.has(m.id)) continue;
      out.set(list, [...(out.get(list) ?? []), absPath(vaultPath, strParam(m.params.folder))]);
    }
  }
  return out;
}

/** Notes a folder source covers: inside `folder`, outside every `except` folder. */
function notesIn(node: GraphNode, ctx: RunContext, skip: Set<string>): string[] {
  const root = absPath(ctx.vaultPath, strParam(node.params.folder));
  const except = strs(node.params.except).map((f) => absPath(ctx.vaultPath, f)).filter((f) => f !== ctx.vaultPath);
  const ignore = ctx.ignoreDirs ?? [];
  const out: string[] = [];
  for (const path of ctx.contents.keys()) {
    if (!isNote(path) || skip.has(path)) continue;
    // A sync's conflict copy isn't a note of its own until merged: a "done → Archive"
    // graph moved it away from its original, and the merge window pairs them only side
    // by side.
    if (conflictOriginalName(path.slice(path.lastIndexOf("/") + 1)) !== null) continue;
    if (!inFolder(path, root)) continue;
    if (except.some((d) => inFolder(path, d)) || ignore.some((d) => inFolder(path, d))) continue;
    out.push(path);
  }
  return out.sort();
}

/** Made today (or later — a clock moved back). */
function createdToday(path: string, ctx: RunContext): boolean {
  const at = ctx.createdAt?.get(path);
  return at !== undefined && dayOf(at) >= dayOf(ctx.now);
}

function sourceOutput(node: GraphNode, ctx: RunContext, event: RunEvent, skip: Set<string>, notePaths: string[], noteAt: NoteAt): string[] | null {
  const one = (path: string) => (notesIn(node, ctx, skip).includes(path) ? [path] : null);
  switch (node.kind) {
    case "saved":
      if (event.kind === "manual") return notesIn(node, ctx, skip);
      return event.kind === "save" ? one(event.path) : null;
    case "notes":
      if (event.kind === "manual") return notesIn(node, ctx, skip);
      if (event.kind !== "daily" || (event.due && !event.due.includes(node.id))) return null;
      return notesIn(node, ctx, skip);
    case "created":
      if (event.kind === "manual") return notesIn(node, ctx, skip).filter((p) => createdToday(p, ctx));
      return event.kind === "save" && createdToday(event.path, ctx) ? one(event.path) : null;
    case "command":
      return event.kind === "command" ? one(event.path) : null;
    case "checked": {
      if (node.params.anywhere === true) {
        // Whichever note was saved; on "Run now" every note's ticks.
        if (event.kind === "save") return skip.has(event.path) ? null : tickedLinks(ctx.contents.get(event.path) ?? "", event.path, notePaths).filter((p) => p !== event.path);
        if (event.kind !== "manual") return null;
        const all = new Set<string>();
        for (const p of notePaths) if (!skip.has(p)) for (const t of tickedLinks(ctx.contents.get(p) ?? "", p, notePaths)) if (t !== p) all.add(t);
        return [...all].sort();
      }
      const file = strParam(node.params.file);
      if (!file.trim()) return null;
      const path = noteAt(file);
      if (event.kind === "save" && event.path !== path) return null;
      if (event.kind === "command") return null;
      const text = ctx.contents.get(path);
      if (text === undefined) return event.kind === "save" ? null : [];
      return tickedLinks(text, path, notePaths).filter((p) => p !== path);
    }
    default:
      return null;
  }
}

/** Is a filter ready? One without what it tests hands nothing on — "no" would otherwise get every note. */
function filterReady(node: GraphNode): boolean {
  switch (node.kind) {
    case "field": return !!strParam(node.params.field).trim();
    case "tag": return !!strParam(node.params.tag).trim();
    case "text": return !!strParam(node.params.value).trim();
    case "folder": return !!strParam(node.params.folder).trim();
    default: return true;
  }
}

/** The longest "matches regex" a Text filter takes — longer, it's no pattern. */
export const MAX_PATTERN = 200;

/** A Text filter's pattern, or null when it isn't one (a typo, or longer than
 *  MAX_PATTERN): then every note goes to "no". Its time isn't limited, so it runs only
 *  in a graph approved here (RunContext.approved). */
export function textPattern(want: string): RegExp | null {
  if (want.length > MAX_PATTERN) return null;
  try { return new RegExp(want, "iu"); } catch { return null; }
}

/** A Text filter set to a pattern (not yet run). */
const isPatternFilter = (node: GraphNode) => node.kind === "text" && strParam(node.params.op) === "regex";
/** Has the graph a Text filter set to a pattern — one that runs only once it's approved here? */
export const hasPattern = (graph: NodeGraph) => graph.nodes.some(isPatternFilter);

interface Lazy { linked(): Set<string> }

/** Does the block go by the notes' dates (made, changed)? Then it waits for the dates
 *  journal (RunContext.datesReady). */
const goesByDates = (node: GraphNode) =>
  node.kind === "date" || node.kind === "stale" || (node.kind === "limit" && strParam(node.params.sort) !== "name");
/** Does a path from block `id` lead to one that goes by dates — so that a run from it waits
 *  while the journal isn't read? A schedule into Create note alone doesn't. */
export function waitsForDates(graph: NodeGraph, id: string): boolean {
  const after = reachableFrom(graph)(id);
  return graph.nodes.some((n) => after.has(n.id) && goesByDates(n));
}

/** Does the note pass the filter? null: it can't be told (a date the journal doesn't know)
 *  — the note goes to neither side: "no" to "changed in the last 90 days" moved it. */
function passes(node: GraphNode, path: string, ctx: RunContext, lazy: Lazy): boolean | null {
  const text = ctx.contents.get(path) ?? "";
  const p = node.params;
  switch (node.kind) {
    case "field":
      return fieldMatches(text, strParam(p.field), (strParam(p.op) || "is") as FieldOp, strParam(p.value));
    case "stale": {
      const at = ctx.changedAt?.get(path);
      return at === undefined ? null : ctx.now - at >= num(p.days, 30) * DAY_MS;
    }
    case "date": {
      const created = strParam(p.which) === "created";
      const days = num(p.days, 30) * DAY_MS;
      const at = (created ? ctx.createdAt : ctx.changedAt)?.get(path);
      let old = at !== undefined && ctx.now - at >= days;
      if (at === undefined) {
        // There before the journal: made the day it was first known or earlier — older, if
        // that was N days ago; else it can't be told.
        const since = created ? ctx.knownSince?.get(path) : undefined;
        if (since === undefined || ctx.now - since < days) return null;
        old = true;
      }
      return strParam(p.op) === "newer" ? !old : old;
    }
    case "tag":
      return hasTag(text, strParam(p.tag));
    case "text": {
      const hay = strParam(p.where) === "text" ? noteBody(text) : noteName(path);
      const want = strParam(p.value).trim();
      if (!isPatternFilter(node)) return hay.toLowerCase().includes(want.toLowerCase());
      return textPattern(want)?.test(hay) ?? false;
    }
    case "folder":
      return inFolder(path, absPath(ctx.vaultPath, strParam(p.folder)));
    case "tasks": {
      const { total, done } = taskCounts(text);
      return strParam(p.op) === "hasOpen" ? done < total : total > 0 && done === total;
    }
    case "orphan":
      return !lazy.linked().has(path);
    case "words": {
      const n = wordCount(text);
      return strParam(p.op) === "less" ? n < num(p.n, 100) : n > num(p.n, 100);
    }
    default:
      return false;
  }
}

/** "First N": the input sorted, the first `n` to "yes". A note whose date isn't known (the
 *  journal hasn't got it) isn't ranked — to neither side: as the oldest it was archived.
 *  `pool`: what it would rank on Run now — on a save the one note is ranked among those,
 *  not on its own (where it was always first). */
function firstN(node: GraphNode, input: string[], ctx: RunContext, pool?: string[]): { yes: string[]; no: string[] } {
  const by = strParam(node.params.sort);
  const day = (path: string) => (by === "created" ? ctx.createdAt?.get(path) ?? ctx.knownSince?.get(path) : ctx.changedAt?.get(path));
  const key = (path: string): number | string => (by === "name" ? noteName(path).toLowerCase() : day(path)!);
  const all = pool ? [...new Set([...pool, ...input])] : input;
  const ranked = by === "name" ? all : all.filter((p) => day(p) !== undefined);
  const dir = strParam(node.params.order) !== "asc" ? -1 : 1;
  const sorted = [...ranked].sort((a, b) => {
    const x = key(a), y = key(b);
    if (x !== y) return (x < y ? -1 : 1) * dir;
    // Dates are days: a day's notes go by name, A → Z either way (newest first gave Z → A).
    return by === "name" ? a.localeCompare(b) * dir : noteName(a).localeCompare(noteName(b)) || a.localeCompare(b);
  });
  const n = Math.floor(num(node.params.n, 10));
  if (!pool) return { yes: sorted.slice(0, n), no: sorted.slice(n) };
  const top = new Set(sorted.slice(0, n)), seen = new Set(ranked);
  return { yes: input.filter((p) => top.has(p)), no: input.filter((p) => seen.has(p) && !top.has(p)) };
}

/** The graph as Run now sees what its sources watch: "From ⌘P" hands nothing on then, so
 *  it's taken for an On save of the same folder — its folder is what it ranks among. */
const asRunNow = (graph: NodeGraph): NodeGraph =>
  ({ ...graph, nodes: graph.nodes.map((n): GraphNode => (n.kind === "command" ? { ...n, kind: "saved" } : n)) });

const PATTERN_VAR = /\{\{\s*([^}]+?)\s*\}\}/g;
/** What every text of an action takes, as in Rename: the note's name, its folder, the day
 *  it was made, today, now — and any YAML field of the note by its name ({{status}}). */
export const NOTE_VARS = ["name", "folder", "created", "date", "time"] as const;
const NAME_VARS = new Set<string>(NOTE_VARS);

/** The {{…}} in `pattern` that are neither a variable (nor one of `extra`) nor one of
 *  `fields` — a typo ({{today}}, {{week}}) gave nothing, or "0 notes", without a word. */
export function unknownVars(pattern: string, fields: readonly string[], extra: readonly string[] = []): string[] {
  const known = new Set([...NAME_VARS, ...extra, ...fields.map((f) => f.toLowerCase())]);
  const out: string[] = [];
  for (const m of pattern.matchAll(PATTERN_VAR)) if (!known.has(m[1].toLowerCase()) && !out.includes(m[1])) out.push(m[1]);
  return out;
}

/** The tags a filled-in tag text gives: a list field ("alpha, beta") is one tag each; a
 *  tag holds no spaces ("Client A" → "Client-A") and nothing but letters, digits, _ - /
 *  ("Projects/Client A" is a nested tag). A comma kept in, "alpha,-beta" read back as two
 *  tags and was added again on every run. */
export function filledTags(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(",")) {
    const tag = part.trim().replace(/^#+/, "").replace(/\s+/g, "-").replace(/[^\p{L}\p{N}_\-/]/gu, "").replace(/^\/+|\/+$/g, "");
    if (tag && !out.some((t) => t.toLowerCase() === tag.toLowerCase())) out.push(tag);
  }
  return out;
}

/** Set field blocks whose value takes the very field they set — straight ("[Archived]
 *  {{title}}" in title) or through another Set field (a = {{b}}, b = {{a}}): each run
 *  read what the last one wrote and the field grew on every save. Block id → that field.
 *  They do nothing, and the card says why. "If empty" and "clear" can't grow. */
export function selfFeeding(nodes: readonly GraphNode[]): Map<string, string> {
  const writers = nodes.filter((n) => n.kind === "setField" && strParam(n.params.where) === "yaml" && strParam(n.params.field).trim()
    && !["clear", "ifEmpty"].includes(strParam(n.params.op)));
  const refs = (n: GraphNode) => [...strParam(n.params.value).matchAll(PATTERN_VAR)].map((m) => m[1].toLowerCase()).filter((v) => !NAME_VARS.has(v));
  // A field → the fields its writers read.
  const reads = new Map<string, Set<string>>();
  for (const n of writers) {
    const key = strParam(n.params.field).trim().toLowerCase();
    reads.set(key, new Set([...(reads.get(key) ?? []), ...refs(n)]));
  }
  const out = new Map<string, string>();
  for (const n of writers) {
    const key = strParam(n.params.field).trim().toLowerCase();
    const seen = new Set<string>(), todo = refs(n);
    while (todo.length) {
      const f = todo.pop()!;
      if (f === key) { out.set(n.id, strParam(n.params.field).trim()); break; }
      if (seen.has(f)) continue;
      seen.add(f);
      todo.push(...(reads.get(f) ?? []));
    }
  }
  return out;
}

/** Does `pattern` take a YAML field the note hasn't filled yet? Then the rename waits:
 *  "{{status}} {{name}}" on a note without status would give it a broken name, or none,
 *  and a rename happens to a note only once. */
export function waitsForField(pattern: string, text: string): boolean {
  for (const m of pattern.matchAll(PATTERN_VAR)) {
    if (!NAME_VARS.has(m[1].toLowerCase()) && !fieldText(text, m[1]).trim()) return true;
  }
  return false;
}

/** A text of an action filled for one note: {{name}}, {{created}}, {{date}}, {{time}},
 *  {{folder}}, any YAML field by name — and a block's own (`extra`: {{link}} in "Log a
 *  line"). The same in every block: each had its own set before. {{folder}} is the
 *  folder's path in the vault ("Projects/Client A"); `inName` — a file name, which can't
 *  hold a "/" — takes its last folder ("Client A"). */
export function fillVars(
  pattern: string, path: string, text: string, ctx: RunContext, extra: Readonly<Record<string, string>> = {}, inName = false,
  /** What each variable gives, made fit for where it goes (inside quotes typed by hand). */
  escape: (value: string) => string = (v) => v,
): string {
  const created = ctx.createdAt?.get(path);
  const rel = path.slice(ctx.vaultPath.length + 1);
  return pattern.replace(PATTERN_VAR, (_, raw: string) => escape(value(raw)));
  function value(raw: string): string {
    const v = raw.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(extra, v)) return extra[v];
    if (v === "name") return noteName(path);
    if (v === "date") return dayOf(ctx.now);
    if (v === "time") return fillValue("{{time}}", new Date(ctx.now));
    if (v === "created") return created !== undefined ? dayOf(created) : dayOf(ctx.now);
    if (v === "folder") {
      const dir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      return inName ? dir.slice(dir.lastIndexOf("/") + 1) : dir;
    }
    return fieldText(text, raw);
  }
}

/** Does a name pattern take anything from the note it's about ({{name}}, a field)? Then
 *  "Create note" makes one per note; else ({{date}}) one per run. */
export const perNote = (pattern: string) => [...pattern.matchAll(PATTERN_VAR)].some((m) => !["date", "time"].includes(m[1].toLowerCase()));

/** What "Create note" hands on: the notes it names, made where they aren't there yet.
 *  `timeCame`: a schedule fired straight into it — with no notes in its folder (the
 *  folder the daily notes go into, empty before the first) that's still the moment for a
 *  note named by the date alone. */
function createNotes(node: GraphNode, input: string[], ctx: RunContext, plan: RunPlan, made: Map<string, string>, timeCame = false): string[] {
  const pattern = strParam(node.params.name);
  // Nothing got through to it (a filter said "no" to the note saved): no note either —
  // "Incident {{date}}" was made on every save.
  if (!pattern.trim() || (!input.length && !(timeCame && !perNote(pattern)))) return [];
  // The notes it made itself don't come back to it: made where its source looks, each was
  // handed back and made another ("Idea summary summary …", N more a day on a schedule).
  const did = ctx.done?.get(node.id);
  const own = did && new Set([...did].map(fold));
  const from = own ? input.filter((p) => !own.has(fold(p))) : input;
  const dir = absPath(ctx.vaultPath, strParam(node.params.folder));
  // Disks don't tell "journal" from "Journal": a note there in another case is that note.
  const byFold = new Map([...ctx.contents.keys(), ...made.keys()].map((p) => [fold(p), p]));
  let start: string | null = null;
  const template = strParam(node.params.template).trim();
  const out: string[] = [];
  const name = (from: string | null) => cleanFileName(
    from === null ? fillValue(pattern, new Date(ctx.now)) : fillVars(pattern, from, ctx.contents.get(from) ?? "", ctx, {}, true));
  // "Journal.md" typed in the name is "Journal", not "Journal.md.md".
  const bare = (n: string) => n.replace(/\.md$/i, "");
  let names: string[];
  if (!perNote(pattern)) names = [bare(name(null))];
  else {
    // A field the pattern takes and a note hasn't filled yet: no note for it — yet.
    const named = from.filter((p) => !waitsForField(pattern, ctx.contents.get(p) ?? "")).map((p) => [p, bare(name(p))] as const);
    // A note this block names for another one this run isn't an input of its own: "Idea"
    // and the "Idea summary" made before the journal kept it, both in on a schedule, made
    // "Idea summary summary".
    const targets = new Set(named.filter(([p, n]) => n && fold(`${dir}/${n}.md`) !== fold(p)).map(([, n]) => fold(`${dir}/${n}.md`)));
    names = named.filter(([p]) => !targets.has(fold(p))).map(([, n]) => n);
  }
  for (const n of names) {
    if (!n) continue;
    const want = `${dir}/${n}.md`;
    const path = byFold.get(fold(want)) ?? want;
    if (!out.includes(path)) out.push(path);
    if (ctx.contents.has(path) || made.has(path)) continue;
    if (start === null) {
      const text = template ? templateText(ctx, template) : undefined;
      // As F1 makes a note from it: `_fileName` out, the variables filled.
      start = text === undefined ? "" : applyTemplateVars(extractFileName(text).content);
    }
    made.set(path, start);
    byFold.set(fold(path), path);
    plan.creates.push({ node: node.id, path, content: start });
  }
  return out;
}

/** Each List block → the blocks whose notes reach it: the sources, and the Create note
 *  blocks — what one hands on is its own notes, so a source before it isn't the list's.
 *  What those handed on this run is what the list judged (planActions). */
function listOrigins(graph: NodeGraph): Map<string, GraphNode[]> {
  const next = new Map<string, string[]>();
  for (const l of graph.links) next.set(l.from, [...(next.get(l.from) ?? []), l.to]);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const out = new Map<string, GraphNode[]>();
  for (const origin of graph.nodes) {
    if (NODE_KINDS[origin.kind].category !== "source" && origin.kind !== "newNote") continue;
    const seen = new Set([origin.id]);
    const stack = [...(next.get(origin.id) ?? [])];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const n = byId.get(id);
      if (!n || n.kind === "newNote") continue;
      if (n.kind === "list") out.set(id, [...(out.get(id) ?? []), origin]);
      stack.push(...(next.get(id) ?? []));
    }
  }
  return out;
}

/** planRun's own: `inputsOnly` — only what reaches each block (Run now's, for First N on a
 *  save), the actions not planned; `linked` — the "No links to it" scans the outer run made
 *  already (the same notes). */
interface Inner { inputsOnly?: boolean; linked?: Map<string, Set<string>> }

export function planRun(graph: NodeGraph, given: RunContext, event: RunEvent, inner: Inner = {}): RunPlan {
  const plan: RunPlan = {
    flows: {}, inputs: {}, moves: [], renames: [], trash: [], edits: [], lists: [], ai: [], creates: [], done: {}, already: {}, held: [], waiting: [], clashes: {},
  };
  let ctx = given;
  // A note a block names, as the disk has it (any case): the list or log it writes is never
  // handed on, nor moved away with the notes it logs, typed "work/moved log" or not.
  let byFold: Map<string, string> | null = null;
  const noteAt: NoteAt = (file) => {
    const path = targetNote(given.vaultPath, file, given.now);
    return (byFold ??= new Map([...given.contents.keys()].map((p) => [fold(p), p]))).get(fold(path)) ?? path;
  };
  const skip = listFiles(graph, noteAt);
  let notePaths = [...ctx.contents.keys()].filter(isNote);
  // Notes "Create note" makes this run: the blocks after it read them as if they were there.
  const made = new Map<string, string>();
  const reach = reachableFrom(graph);
  const origins = listOrigins(graph);
  // "No links to it" after Ticked links of a note: that note's own ticks don't count — each
  // note it hands on is linked from there, and "yes" never got one. Per filter: another
  // chain's orphans still count the note's links.
  const ticksOf = graph.nodes.filter((n) => n.kind === "checked" && n.params.anywhere !== true && strParam(n.params.file).trim());
  let linked = inner.linked ?? new Map<string, Set<string>>();
  // What Run now hands each block (First N ranks a save's note among it): planned once, if
  // asked, without its actions.
  let runNow: RunPlan | null = null;
  // (Its scans are this run's while no note was made yet: the same notes.)
  const runNowPlan = () => (runNow ??= planRun(asRunNow(graph), given, { kind: "manual" }, { inputsOnly: true, linked: made.size ? undefined : linked }));
  /** Blocks of `p` that let nothing through for now (the dates unread, a pattern not run here). */
  const stuck = (p: RunPlan) => [...p.waiting, ...p.held];
  const lazyFor = (node: GraphNode): Lazy => ({
    linked: () => {
      const files = ticksOf.filter((c) => reach(c.id).has(node.id)).map((c) => noteAt(strParam(c.params.file)));
      const key = files.join("\n");
      let got = linked.get(key);
      if (!got) linked.set(key, got = linkedNotes(ctx.contents, notePaths, new Set([...skip, ...files])));
      return got;
    },
  });

  // Each node's links in, in the links' order (not all the links looked through for each).
  const into = new Map<string, GraphLink[]>();
  for (const l of graph.links) {
    const got = into.get(l.to);
    if (got) got.push(l);
    else into.set(l.to, [l]);
  }
  // What reaches a node: the union of what its links carry, or null when none fired.
  const inputOf = (id: string): string[] | null => {
    let got: Set<string> | null = null;
    for (const l of into.get(id) ?? []) {
      const carried = plan.flows[l.from]?.[l.port];
      if (!carried) continue;
      got ??= new Set<string>();
      for (const p of carried) got.add(p);
    }
    return got && [...got];
  };

  const actions: GraphNode[] = [];
  // What each source (and each Create note) handed on this run — the notes it judged: a
  // list it feeds takes those in or out and keeps the rest (planActions).
  const judgedBy = new Map<string, string[]>();
  // Ticked links on a save → the notes it saw unticked there: they leave a list that only
  // it feeds (planActions) — not one another chain feeds too, where they may belong.
  const untickedBy = new Map<string, string[]>();
  const soleOrigins = new Set([...origins.values()].filter((o) => o.length === 1).map((o) => o[0].id));
  for (const node of topoOrder(graph)) {
    const spec = NODE_KINDS[node.kind];
    if (spec.category === "source") {
      const out = sourceOutput(node, ctx, event, skip, notePaths, noteAt);
      if (!out) continue;
      plan.flows[node.id] = { out };
      judgedBy.set(node.id, out);
      if (node.kind === "checked" && event.kind === "save" && soleOrigins.has(node.id)) {
        const left = taskLinks(ctx.contents.get(event.path) ?? "", event.path, notePaths).filter((p) => p !== event.path && !out.includes(p));
        // In any note: still ticked in another note, it stays (yesterday's "- [x] [[Gym]]"
        // beside today's "- [ ] [[Gym]]").
        if (left.length && node.params.anywhere === true) {
          const ticked = new Set<string>();
          for (const p of notePaths) if (p !== event.path && !skip.has(p)) for (const t of tickedLinks(ctx.contents.get(p) ?? "", p, notePaths)) ticked.add(t);
          untickedBy.set(node.id, left.filter((p) => !ticked.has(p)));
        } else if (left.length) untickedBy.set(node.id, left);
      }
      continue;
    }
    const input = inputOf(node.id);
    if (!input) continue;
    plan.inputs[node.id] = input;
    if (node.kind === "newNote") {
      const before = made.size;
      // A schedule that fired straight into it (not only a filter that said "no" to every
      // note): whatever else is linked in, the time came.
      const links = into.get(node.id) ?? [];
      const timeCame = links.some((l) => graph.nodes.find((n) => n.id === l.from)?.kind === "notes" && plan.flows[l.from] !== undefined);
      const out = createNotes(node, input, ctx, plan, made, timeCame);
      plan.flows[node.id] = { out };
      judgedBy.set(node.id, out);
      // One per note: the journal keeps the notes it named for another note — made now, or
      // found made before (by an older build, the other computer, by hand) — so they never
      // come back to it as notes of their own.
      if (perNote(strParam(node.params.name))) {
        const kept = new Set([...(ctx.done?.get(node.id) ?? [])].map(fold)); // there already: no write
        const mine = out.filter((p) => !input.some((q) => fold(q) === fold(p)) && !kept.has(fold(p)));
        if (mine.length) plan.done[node.id] = mine;
      }
      if (made.size > before) {
        // Made just now: changed and created this moment, for a Date or First N after it.
        const at = (m?: ReadonlyMap<string, number>) => new Map([...(m ?? []), ...[...made.keys()].map((p): [string, number] => [p, given.now])]);
        ctx = { ...given, contents: new Map([...given.contents, ...made]), createdAt: at(given.createdAt), changedAt: at(given.changedAt) };
        notePaths = [...notePaths, ...[...made.keys()].filter((p) => !notePaths.includes(p))];
        linked = new Map();
      }
      continue;
    }
    if (spec.category === "action") { actions.push(node); continue; }
    if (!filterReady(node)) { plan.flows[node.id] = { yes: [], no: [] }; continue; }
    // Someone else's pattern isn't run: nothing goes on, to "yes" or to "no".
    if (isPatternFilter(node) && ctx.approved !== true) { plan.held.push(node.id); continue; }
    // The dates aren't read yet: every note would be "without a date" — nothing goes on.
    if (goesByDates(node) && ctx.datesReady === false) { plan.waiting.push(node.id); continue; }
    if (node.kind === "limit") {
      // A save or ⌘P hands on one note — always "first" among itself: it's ranked among all
      // the notes this block gets on Run now (what its card counts). A block before it that
      // lets nothing through there (the dates unread, a pattern not run here) leaves that
      // pool short: the note isn't ranked at all, as if this block waited too.
      const sub = event.kind === "save" || event.kind === "command" ? runNowPlan() : null;
      if (sub && sub.waiting.some((id) => reach(id).has(node.id))) { plan.waiting.push(node.id); continue; }
      if (sub && sub.held.some((id) => reach(id).has(node.id))) { plan.held.push(node.id); continue; }
      plan.flows[node.id] = firstN(node, input, ctx, sub ? sub.inputs[node.id] ?? [] : undefined);
      continue;
    }
    const yes: string[] = [];
    const no: string[] = [];
    const lazy = lazyFor(node);
    for (const path of input) {
      const pass = passes(node, path, ctx, lazy);
      if (pass !== null) (pass ? yes : no).push(path);
    }
    plan.flows[node.id] = { yes, no };
  }

  // What reaches each block is known: that's all Run now's pool asks for.
  if (inner.inputsOnly) return plan;

  // A list a block before it lets nothing through to (the dates unread, a pattern not run
  // here) isn't written this run: written from its other chains alone, it lost that chain's
  // items and their ticks.
  const hold = new Set(actions.filter((a) => a.kind === "list" && stuck(plan).some((id) => reach(id).has(a.id))).map((a) => a.id));
  // A list after First N on a save or ⌘P is written whole, from what it gets on Run now:
  // taking the one note in or out, it grew past N on every save. Not one of Made today's or
  // Create note's: Run now has only today's of those, and yesterday's items went.
  const whole = new Map<string, string[]>();
  if (event.kind === "save" || event.kind === "command") {
    const limits = graph.nodes.filter((n) => n.kind === "limit");
    for (const list of actions) {
      if (list.kind !== "list" || hold.has(list.id) || !limits.some((l) => reach(l.id).has(list.id)) || narrowList(origins.get(list.id))) continue;
      const sub = runNowPlan();
      if (stuck(sub).some((id) => reach(id).has(list.id))) hold.add(list.id);
      else whole.set(list.id, sub.inputs[list.id] ?? []);
    }
  }

  planActions(plan, actions, ctx, notePaths, event, { origins, judgedBy, untickedBy, whole, hold, noteAt }, dealtWithDirs(graph, ctx.vaultPath, noteAt));
  return plan;
}

/** A list fed only by Made today or Create note: Run now and the schedule hand it only the
 *  notes of today (made, or made this run), so it's added to, never written anew. */
const narrowList = (origins: readonly GraphNode[] | undefined) =>
  !!origins?.length && origins.every((o) => o.kind === "created" || o.kind === "newNote");

interface Judging {
  origins: ReadonlyMap<string, GraphNode[]>;
  judgedBy: ReadonlyMap<string, string[]>;
  untickedBy: ReadonlyMap<string, string[]>;
  whole: ReadonlyMap<string, string[]>;
  hold: ReadonlySet<string>;
  noteAt: NoteAt;
}

function planActions(
  plan: RunPlan, actions: GraphNode[], ctx: RunContext, notePaths: string[], event: RunEvent, judging: Judging,
  dealtWith: ReadonlyMap<string, string[]>,
): void {
  const now = new Date(ctx.now);
  const inputs = (node: GraphNode) => plan.inputs[node.id];
  // Once-per-note nodes skip what the journal says they did — the canvas says how many.
  // In any case ("journal/…" in the node, "Journal" on the disk), and never a note made
  // this run: it's new, whatever the journal says of one that was there (deleted since).
  const made = new Set(plan.creates.map((c) => c.path));
  const fresh = (node: GraphNode) => {
    const did = ctx.done?.get(node.id);
    const doneFold = did && new Set([...did].map(fold));
    const was = (p: string) => !!doneFold?.has(fold(p)) && !made.has(p);
    const before = inputs(node).filter(was);
    if (before.length) plan.already[node.id] = before;
    return before.length ? inputs(node).filter((p) => !was(p)) : inputs(node);
  };
  const did = (node: GraphNode, path: string) => { (plan.done[node.id] ??= []).push(path); };

  // The Trash wins over everything else this run: its notes aren't moved, renamed or edited.
  for (const node of actions) if (node.kind === "trash") {
    for (const path of inputs(node)) if (!plan.trash.some((t) => t.path === path)) plan.trash.push({ node: node.id, path });
  }
  const trashed = new Set(plan.trash.map((t) => t.path));

  // Each block's changes, kept apart: they're planned in one order and written in another.
  const staged = new Map<string, [string, EditOp][]>();
  const sofar = new Map<string, { node: string; op: EditOp }[]>();
  const edit = (path: string, node: string, op: EditOp) => {
    if (trashed.has(path)) return;
    const mine = staged.get(node) ?? [], ops = sofar.get(path) ?? [];
    mine.push([path, op]);
    ops.push({ node, op });
    staged.set(node, mine);
    sofar.set(path, ops);
  };
  /** A note as this run has it so far — what {{status}} reads: a line logged beside a
   *  Set field status=done wrote the old status, once and for good. */
  const current = (path: string) => {
    const text = ctx.contents.get(path) ?? "";
    const ops = sofar.get(path);
    return ops ? applyEditOps(text, ops.map((o) => o.op)) : text;
  };
  /** The ops planned so far on a note by the cards linked before `node` (or `after` it),
   *  in the cards' order: how the edits are written (below). */
  const rank = new Map(actions.map((n, i) => [n.id, i]));
  const linked = (path: string, node: GraphNode, after: boolean) => {
    const at = rank.get(node.id)!;
    return (sofar.get(path) ?? []).filter((o) => (after ? rank.get(o.node)! > at : rank.get(o.node)! < at))
      .sort((a, b) => rank.get(a.node)! - rank.get(b.node)!).map((o) => o.op);
  };
  /** A note as the cards linked before `node` leave it: what `node`'s op meets. */
  const before = (path: string, node: GraphNode) => applyEditOps(ctx.contents.get(path) ?? "", linked(path, node, false));
  const feeding = selfFeeding(actions);
  // Names the disk has (folded, as it compares them), and the ones this run renames to.
  let namesTaken: Map<string, string> | null = null;
  const renamedTo = new Set<string>();

  // Planned: the fields and tags first — those set outright before those that read a
  // field — then what reads them (a line, a text, a name), whatever the order of the cards.
  const setsState = (n: GraphNode) => n.kind === "setField" || n.kind === "tagEdit" || n.kind === "template";
  const readsField = (n: GraphNode) => [...strParam(n.kind === "tagEdit" ? n.params.tag : n.params.value).matchAll(PATTERN_VAR)]
    .some((m) => !NAME_VARS.has(m[1].toLowerCase()));
  const state = actions.filter(setsState);
  for (const node of [...state.filter((n) => !readsField(n)), ...state.filter(readsField), ...actions.filter((n) => !setsState(n))]) {
    const p = node.params;
    switch (node.kind) {
      case "move": {
        const folder = strParam(p.folder);
        if (!folder.trim()) break; // not set up yet — does nothing
        const toDir = absPath(ctx.vaultPath, folder);
        for (const path of inputs(node)) {
          if (trashed.has(path)) continue;
          const f = fold(path);
          if (f.slice(0, f.lastIndexOf("/")) === fold(toDir) || inFolder(path, toDir)) continue;
          if (plan.moves.some((m) => m.path === path)) continue; // two move nodes: the first wins
          plan.moves.push({ node: node.id, path, toDir });
        }
        break;
      }
      case "setField": {
        const key = strParam(p.field).trim();
        if (!key || feeding.has(node.id)) break;
        const clear = strParam(p.op) === "clear";
        const ifEmpty = strParam(p.op) === "ifEmpty";
        const inText = strParam(p.where) !== "yaml";
        const pattern = strParam(p.value);
        const typed = pattern.trim();
        // In YAML a value is quoted where it has to be ("[[Home]]", "#todo", "Re: x #2").
        // Quoted by hand ("[[{{project}}]]", Obsidian's link) it's kept so, what the
        // variables bring escaped for those quotes — its lines too ({{week}}'s, a field's
        // "\n"), or the field took a line more on every save; a list typed in brackets stays
        // a list.
        const hand = inText ? null : /^(["']).*\1$/s.exec(typed)?.[1] ?? null;
        const escape = hand === '"' ? inDoubleQuotes : hand === "'" ? (v: string) => v.replace(/\r?\n|\r/g, " ").replace(/'/g, "''") : undefined;
        const shape = typed.replace(PATTERN_VAR, "x"); // "{{home}}" isn't a "{…}" map
        const list = /^[[{]/.test(shape) && !shape.startsWith("[[");
        for (const path of inputs(node)) {
          const raw = fillVars(pattern, path, current(path), ctx, {}, false, escape);
          const value = inText || hand ? raw : yamlScalar(raw, list);
          edit(path, node.id, { op: "field", key, value, clear, inText, ...(ifEmpty ? { ifEmpty } : {}) });
        }
        break;
      }
      case "tagEdit": {
        const pattern = strParam(p.tag).trim();
        if (!pattern) break;
        const filled = pattern !== pattern.replace(PATTERN_VAR, "");
        for (const path of inputs(node)) {
          // Typed in, "work, urgent" is two tags as well (as one, it was added on every run).
          const tags = filled ? filledTags(fillVars(pattern, path, current(path), ctx)) : pattern.split(",").map((t) => t.trim()).filter(Boolean);
          for (const tag of tags) edit(path, node.id, { op: "tag", tag, remove: strParam(p.op) === "remove" });
        }
        break;
      }
      case "template": {
        const file = strParam(p.file).trim();
        if (!file || !ctx.templatesDir) break;
        const text = templateText(ctx, file);
        if (text === undefined) break;
        const fields = templateFields(text);
        if (fields.length) for (const path of inputs(node)) edit(path, node.id, { op: "fields", fields });
        break;
      }
      case "appendText": {
        const text = strParam(p.text);
        if (!text.trim()) break;
        for (const path of fresh(node)) {
          if (trashed.has(path)) continue;
          // Its YAML block filled as YAML holds the values ("project: {{folder}}" with "@Inbox").
          // Into a note empty till now (just made) a block its readers read is its YAML.
          const blank = !(ctx.contents.get(path) ?? "").trim();
          const fill: FillVars = (s, escape) => fillVars(s, path, current(path), ctx, {}, false, escape);
          const op: EditOp = { op: "text", text: fillText(text, fill, blank), ...(blank ? { blank } : {}) };
          // Nothing it would change (its fields all there, no text below them): not done —
          // marked so, the note never got what the block was set up to give it. Judged on
          // the note as it's written, in the cards' order: a Template fields linked after
          // it, planned first, would have taken its place; a Set field linked after it
          // (planned first too) overwriting its only field leaves nothing of it.
          const now = before(path, node), then = linked(path, node, true);
          if (applyEditOps(now, [op, ...then]) === applyEditOps(now, then)) continue;
          edit(path, node.id, op);
          did(node, path);
        }
        break;
      }
      case "alarm": {
        // Left empty or not a time ("9", "25:00"): the 09:00 the field shows as its placeholder.
        const time = scheduleTime(strParam(p.time)) || "09:00";
        const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + Math.floor(num(p.days, 1)));
        const token = formatAlarmToken({ date: toDateStr(day), time, repeat: { kind: "once" } });
        for (const path of fresh(node)) {
          if (trashed.has(path)) continue;
          edit(path, node.id, { op: "line", text: token });
          did(node, path);
        }
        break;
      }
      case "append": {
        const file = strParam(p.file).trim();
        // No line: nothing written — and nothing marked done, or those notes never got one.
        if (!file || !strParam(p.line).trim()) break;
        const target = judging.noteAt(file);
        for (const path of fresh(node)) {
          // A note on its way to the Trash isn't logged: its link would lead nowhere.
          if (path === target || trashed.has(path)) continue;
          const line = fillVars(strParam(p.line), path, current(path), ctx, { link: `[[${linkTo(path, notePaths, ctx.vaultPath, target)}]]` });
          edit(target, node.id, { op: "line", text: line });
          did(node, path);
        }
        break;
      }
      case "ai": {
        // Paid requests: only when someone asked for a run, never on a save or a schedule.
        if (event.kind !== "manual" && event.kind !== "command") break;
        const instruction = strParam(p.instruction).trim();
        if (!instruction) break;
        const mode = strParam(p.mode) === "copy" ? "copy" : "below";
        // Marked done by the runner, note by note, once the answer is in.
        for (const path of fresh(node)) if (!trashed.has(path)) plan.ai.push({ node: node.id, path, instruction, mode });
        break;
      }
      case "rename": {
        const pattern = strParam(p.name);
        if (!pattern.trim()) break;
        for (const path of fresh(node)) {
          if (trashed.has(path) || plan.renames.some((r) => r.path === path)) continue;
          const text = current(path);
          if (waitsForField(pattern, text)) continue;
          const name = cleanFileName(fillVars(pattern, path, text, ctx, {}, true)).replace(/\.md$/i, "");
          // Done only once it's renamed: a name that comes out the same is tried again
          // next time (a field may change it), at no cost.
          if (!name || name === noteName(path)) continue;
          // A name taken — by a note there, or one renamed so this run ("{{date}}" for three
          // notes): the disk refuses it, so it isn't planned, nor counted; the card says why.
          const to = fold(`${path.slice(0, path.lastIndexOf("/"))}/${name}.md`);
          const holder = (namesTaken ??= new Map([...ctx.contents.keys()].map((q) => [fold(q), q]))).get(to);
          if ((holder !== undefined && holder !== path) || renamedTo.has(to)) {
            (plan.clashes[node.id] ??= []).push({ path, name });
            continue;
          }
          renamedTo.add(to);
          plan.renames.push({ node: node.id, path, name });
          did(node, path);
        }
        break;
      }
    }
  }

  // Claude gets nothing to rework in a note with no text below its YAML (one just made,
  // empty): it asked about a paid request, then skipped it. Judged as this run leaves the
  // note — an Add text before it fills it.
  plan.ai = plan.ai.filter((job) => noteBody(current(job.path)).trim());

  // Written in the cards' order: an Add text with a new note's YAML comes before the tag
  // a later card adds, which goes into that YAML — not a second one above it.
  const editsBy = new Map<string, { ops: EditOp[]; nodes: string[] }>();
  for (const node of actions) for (const [path, op] of staged.get(node.id) ?? []) {
    const e = editsBy.get(path) ?? { ops: [], nodes: [] };
    e.ops.push(op);
    if (!e.nodes.includes(node.id)) e.nodes.push(node.id);
    editsBy.set(path, e);
  }
  for (const [path, e] of editsBy) {
    const before = ctx.contents.get(path) ?? "";
    const after = applyEditOps(before, e.ops);
    // A note made this run counts as there: the runner makes it first.
    if (after !== before) plan.edits.push({ path, ops: e.ops, before, after, nodes: e.nodes, exists: ctx.contents.has(path) });
  }

  // A note that leaves this run (moved, renamed, trashed) isn't listed by it as well.
  const leaving = new Set([...plan.moves.map((m) => m.path), ...plan.renames.map((r) => r.path), ...trashed]);
  // A table's columns read the notes as this run leaves them (a field just set).
  const afterEdits = plan.edits.length ? new Map([...ctx.contents, ...plan.edits.map((e): [string, string] => [e.path, e.after])]) : ctx.contents;
  for (const node of actions) {
    if (node.kind !== "list" || judging.hold.has(node.id)) continue;
    const file = strParam(node.params.file);
    if (!file.trim()) continue;
    const path = judging.noteAt(file);
    const previous = ctx.contents.get(path) ?? "";
    // What this list's own sources handed on — not every source of the graph: a note
    // another chain looked at (a tick of it saved) isn't taken off this one. The links a
    // saved note has unticked count only for a list Ticked links alone feeds.
    const origins = judging.origins.get(node.id) ?? [];
    const unticked = origins.length === 1 ? judging.untickedBy.get(origins[0].id) ?? [] : [];
    const judged = new Set([...origins.flatMap((o) => judging.judgedBy.get(o.id) ?? []), ...unticked]);
    // A save or ⌘P judges one note (or the ticks of one): the list takes those in or out
    // and keeps the rest — written from them alone, it lost every other item and tick.
    // Run now and the schedule hand on all the notes a source watches, so the list is
    // written anew — but not from Made today (today's notes only) or Create note (the
    // notes it made or found this run): yesterday's items and ticks went.
    const whole = judging.whole.get(node.id);
    const partial = !whole && (event.kind === "save" || event.kind === "command" || narrowList(origins));
    const kept = partial ? listedNotes(previous, path, notePaths).filter((p) => !judged.has(p)) : [];
    const away = dealtWith.get(path) ?? [];
    const items = [...new Set([...kept, ...(whole ?? inputs(node))])]
      .filter((p) => !leaving.has(p) && p !== path && !away.some((d) => inFolder(p, d)));
    const title = strParam(node.params.title);
    const content = strParam(node.params.format) === "table"
      ? renderTable(items, title, strs(node.params.columns), afterEdits, path, notePaths, ctx.vaultPath)
      : renderList(items, title, previous, path, notePaths, ctx.vaultPath);
    plan.lists.push({ node: node.id, path, items, content, blocked: !isAutomationList(previous) });
  }
}

/** Nothing for the runner to do. */
export const planIsEmpty = (plan: RunPlan) =>
  !plan.moves.length && !plan.renames.length && !plan.trash.length && !plan.edits.length && !plan.lists.length
  && !plan.ai.length && !plan.creates.length && !Object.keys(plan.done).length;

/** A Schedule node's time as "09:30", "" for any time, or null when it isn't one — "9",
 *  or "2" on the way to "21:30" (saved as it's typed), would otherwise be due at once. */
export function scheduleTime(raw: string): string | null {
  const s = raw.trim();
  if (!s) return "";
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

/** Schedule nodes of `graph` due at `now`: their day of the week (none picked = every
 *  day), their time passed ("" = any time; not a time = never), not run today. `ran` holds
 *  the day each ran, `ranTime` the minute it ran that day (the journal's; "YYYY-MM-DD
 *  HH:MM" in `ran`, as builds of 10.11 wrote it, reads the same): a node moved to a LATER
 *  time the same day runs again then (it ran at 22:52, set to 23:00, nothing happened at
 *  23:00); one moved earlier waits for tomorrow, as does one that ran today at a time
 *  not kept. */
export function dueScheduleNodes(graph: NodeGraph, ran: Record<string, string> | undefined, now: Date, ranTime?: Record<string, string>): string[] {
  const today = dayOf(now.getTime());
  const weekday = WEEKDAYS[(now.getDay() + 6) % 7];
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return graph.nodes
    .filter((n) => n.kind === "notes")
    .filter((n) => {
      const days = Array.isArray(n.params.days) ? n.params.days : [];
      const time = scheduleTime(strParam(n.params.time));
      if (time === null) return false;
      const last = ran?.[n.id] ?? "";
      const at = ranTime?.[n.id] ?? last.slice(11);
      const ranToday = last.slice(0, 10) === today && (!at || at >= time);
      return !ranToday && (days.length === 0 || days.includes(weekday)) && hhmm >= time;
    })
    .map((n) => n.id);
}

/** What the journal keeps of a run of Schedule `id` at `now` besides the day: the minute it
 *  ran ("HH:MM") for one set to a time — not the time it was set for: run late (the app was
 *  closed, the dates took long), then set to a time in between, it ran again at once. */
export function ranMinute(graph: NodeGraph, id: string, now: Date): string | undefined {
  if (!scheduleTime(strParam(graph.nodes.find((n) => n.id === id)?.params.time))) return undefined;
  return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
}

/** The run's event after a graph moved or renamed its note (`went`: old path → new): the
 *  next graph on the same save judges the note where it is now. */
export function followEvent(event: RunEvent, went: ReadonlyMap<string, string>): RunEvent {
  if (event.kind !== "save" && event.kind !== "command") return event;
  const to = went.get(event.path);
  return to ? { ...event, path: to } : event;
}
