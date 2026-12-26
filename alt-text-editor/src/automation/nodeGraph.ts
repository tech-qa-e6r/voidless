// Data model + pure editing logic for .node files (automation graphs).
// A .node file is a JSON document — notes flow left to right through the nodes:
//   {
//     "version": 1,
//     "enabled": true,
//     "nodes": [{ "id": "n1", "kind": "saved", "x": 40, "y": 60, "params": { "folder": "" } }],
//     "links": [{ "from": "n1", "port": "out", "to": "n2" }]
//   }
// Sources (no input) hand notes on, filters split them into "yes" and "no", actions
// (no output) do something with what reaches them. What a run does is nodeRun.ts.

import { t, tk } from "../i18n";
import { conflictOriginalName } from "../conflictCopies";
import { WEEKDAYS } from "../alarms";

export type NodeCategory = "source" | "filter" | "action";
export type PortName = "out" | "yes" | "no";
export type FieldOp = "is" | "isNot" | "contains" | "empty" | "notEmpty";
export type ParamValue = string | number | boolean | string[];

export interface GraphNode {
  id: string;
  kind: NodeKind;
  x: number;
  y: number;
  params: Record<string, ParamValue>;
  /** Folded on the canvas into a bar: its head, its dots and a line of what it's set to.
   *  How it looks only — no part of what the graph does (graphBehaviour, its approval). */
  collapsed?: true;
}

export interface GraphLink {
  from: string;
  port: PortName;
  to: string;
}

export interface NodeGraph {
  version: 1;
  enabled: boolean;
  nodes: GraphNode[];
  links: GraphLink[];
  /** The last node number handed out ("n7" → 7). Never handed out again: the journal
   *  keeps what a node did under its id, and a new node under an old id took it over. */
  seq?: number;
}

/** The number of a node id ("n7" → 7), 0 for any other id. */
const idNumber = (id: string) => (/^n\d+$/.test(id) ? Number(id.slice(1)) : 0);

/** A sync conflict copy of a graph ("Auto.conflict.node", Dropbox's and Syncthing's too —
 *  conflictCopies.ts): shown, never run — it would do everything the graph does a second
 *  time, with an empty journal. */
export const isConflictCopy = (path: string) =>
  /\.node$/i.test(path) && conflictOriginalName(path.slice(path.lastIndexOf("/") + 1)) !== null;

// Everything about a kind of node in one place: a new kind is an entry here, its
// fields on the card (NodeView's params) and what it does in a run (nodeRun.ts).
interface KindSpec {
  /** Name on the palette and the card — an i18n key, shown through t(). */
  title: string;
  /** What it does: the tooltip on the palette and on the card's head (i18n key). */
  hint: string;
  category: NodeCategory;
  /** Takes notes in (everything but sources). */
  input: boolean;
  outputs: PortName[];
  defaults: () => Record<string, ParamValue>;
  /** Kept for files that have it, not offered on the palette (a newer kind does it). */
  hidden?: boolean;
  /** Does its thing to a note once (the journal remembers which): an action that
   *  would otherwise grow or rename a note again on every save. */
  oncePerNote?: boolean;
}

// In palette order.
const KINDS = {
  // ── Sources ──
  // The note that was just saved, if it is in `folder` (vault-relative, "" = all).
  saved: {
    title: tk("On save"),
    hint: tk("When a note is saved, passes that note on. Pick a folder to watch only it."),
    category: "source", input: false, outputs: ["out"], defaults: () => ({ folder: "", except: [] }),
  },
  // Every note in `folder` at `time` ("" = as soon as the app is up) on `days` (none = every day).
  notes: {
    title: tk("On schedule"),
    hint: tk("At a set time (and on Run now) passes on every note of a folder. No days picked — every day."),
    category: "source", input: false, outputs: ["out"], defaults: () => ({ folder: "", except: [], time: "", days: [] }),
  },
  // A note made today, when it's saved.
  created: {
    title: tk("Made today"),
    hint: tk("When a note made today is saved, passes it on — new notes get set up on their own."),
    category: "source", input: false, outputs: ["out"], defaults: () => ({ folder: "", except: [] }),
  },
  // A note it's run on: the open one from ⌘P, or one right-clicked in the sidebar.
  command: {
    title: tk("From ⌘P"),
    hint: tk("Passes on a note you run this automation on: the open one from ⌘P (“Run “Name” on this note”), or one you right-click in the sidebar. Works even when it's off."),
    category: "source", input: false, outputs: ["out"], defaults: () => ({ folder: "", except: [] }),
  },
  // The notes linked from ticked tasks of one note (`file`, vault-relative) — or, with
  // `anywhere`, of whichever note was saved.
  checked: {
    title: tk("Ticked links"),
    hint: tk("Passes on the notes linked in ticked tasks (- [x] [[Note]]) of one note — or, with “In any note”, of any note you save."),
    category: "source", input: false, outputs: ["out"], defaults: () => ({ file: "", anywhere: false }),
  },
  // ── Filters ──
  field: {
    title: tk("YAML field"),
    hint: tk("Splits notes by a YAML field: those that match go to “yes”, the rest to “no”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ field: "", op: "is", value: "" }),
  },
  tag: {
    title: tk("Tag"),
    hint: tk("Notes with the tag (in YAML tags or #tag in the text) go to “yes”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ tag: "" }),
  },
  text: {
    title: tk("Text"),
    hint: tk("Notes whose name or text has the words (or matches the pattern) go to “yes”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ where: "name", op: "contains", value: "" }),
  },
  folder: {
    title: tk("Folder"),
    hint: tk("Notes inside the folder (its subfolders too) go to “yes”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ folder: "" }),
  },
  date: {
    title: tk("Date"),
    hint: tk("Splits notes by when they were made or last changed: “yes” for older (or newer) than N days."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ which: "changed", op: "older", days: 30 }),
  },
  // What "date" does for "changed" + "older"; kept for the files that have it.
  stale: {
    title: tk("Untouched"),
    hint: tk("Splits notes by how long their text went unchanged: older than N days go to “yes”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ days: 30 }), hidden: true,
  },
  tasks: {
    title: tk("Tasks"),
    hint: tk("Notes whose tasks are all ticked (or that have open ones) go to “yes”. Notes without tasks go to “no”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ op: "allDone" }),
  },
  orphan: {
    title: tk("No links to it"),
    hint: tk("Notes no other note links to go to “yes”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({}),
  },
  words: {
    title: tk("Words"),
    hint: tk("Notes with more (or fewer) words than N go to “yes”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ op: "more", n: 100 }),
  },
  limit: {
    title: tk("First N"),
    hint: tk("Sorts the notes and sends the first N to “yes”, the rest to “no”."),
    category: "filter", input: true, outputs: ["yes", "no"], defaults: () => ({ sort: "changed", order: "desc", n: 10 }),
  },
  // ── Actions ──
  // Makes a note (folder + name pattern, from an F1 template if one is picked) and hands
  // it on — the blocks after it fill it. A name without the incoming note's fields
  // ({{date}}) is one note per run; with them ({{name}}), one per note. A note that's
  // there already is handed on as it is, never written over.
  newNote: {
    title: tk("Create note"),
    hint: tk("Makes a note (unless it's there already — then that one) and passes it to the next blocks. Name: {{date}} — one a day, {{name}} — one per incoming note."),
    category: "action", input: true, outputs: ["out"], defaults: () => ({ folder: "", name: "", template: "" }),
  },
  move: {
    title: tk("Move"),
    hint: tk("Moves the notes into a folder; links to them are updated. Undo: the notice or Report → History."),
    category: "action", input: true, outputs: [], defaults: () => ({ folder: "" }),
  },
  setField: {
    title: tk("Set field"),
    hint: tk("Sets or removes a field: a line “field: value” at the end of the note, or in YAML (filters and boards read it). “set if empty” keeps a value that's there. Variables — the { } button."),
    // `where`: "text" — a line at the end of the note; "yaml" — a YAML field.
    category: "action", input: true, outputs: [], defaults: () => ({ field: "", op: "set", value: "", where: "text" }),
  },
  tagEdit: {
    title: tk("Edit tags"),
    hint: tk("Adds a tag to the notes' YAML tags or takes it off there — a #tag in the text stays. {{folder}} tags each note with its folder."),
    category: "action", input: true, outputs: [], defaults: () => ({ tag: "", op: "add" }),
  },
  template: {
    title: tk("Template fields"),
    hint: tk("Adds the YAML fields of a template (F1) the notes don't have yet. Fields they have stay as they are."),
    category: "action", input: true, outputs: [], defaults: () => ({ file: "" }),
  },
  rename: {
    title: tk("Rename"),
    hint: tk("Renames each note once by a pattern: {{name}}, {{created}}, {{date}}, {{folder}}, or a field like {{status}}. Links follow."),
    category: "action", input: true, outputs: [], defaults: () => ({ name: "{{created}} {{name}}" }), oncePerNote: true,
  },
  append: {
    title: tk("Log a line"),
    hint: tk("Adds a line about each note to another note once: {{link}}, {{name}}, {{folder}}, {{date}}, {{time}}."),
    category: "action", input: true, outputs: [], defaults: () => ({ file: "", line: "- {{link}} {{date}}" }), oncePerNote: true,
  },
  // A block of text at the end of each note it gets, once (the journal remembers).
  appendText: {
    title: tk("Add text"),
    hint: tk("Adds text at the end of each note once — after Create note, it fills the new note. Variables — the { } button."),
    category: "action", input: true, outputs: [], defaults: () => ({ text: "" }), oncePerNote: true,
  },
  alarm: {
    title: tk("Reminder"),
    hint: tk("Puts a reminder in each note once: N days from the run, at the time set."),
    category: "action", input: true, outputs: [], defaults: () => ({ days: 1, time: "09:00" }), oncePerNote: true,
  },
  // The AI's version of each note, added below it as a callout (or in a copy) — never in
  // place of the text. Only on "Run now" and ⌘P: every note is a paid request.
  ai: {
    title: tk("AI"),
    hint: tk("Asks the AI to rework each note and adds the answer below it (or makes a copy). Your text stays — “Compare…” on the answer shows both, and you pick what to take. Runs only on Run now and ⌘P."),
    // The instruction in the interface's language: it's the user's text to edit, not a prompt of ours.
    category: "action", input: true, outputs: [], defaults: () => ({ instruction: t("Fix spelling, grammar and punctuation. Change nothing else."), mode: "below" }), oncePerNote: true,
  },
  list: {
    title: tk("List"),
    hint: tk("Writes the notes into a note as a checklist of links (or a table of their fields). Never writes over a note of yours."),
    category: "action", input: true, outputs: [], defaults: () => ({ file: "", title: "", format: "checklist", columns: [] }),
  },
  trash: {
    title: tk("To Trash"),
    hint: tk("Puts the notes in the system Trash — asks every time. Undo: the notice or Report → History."),
    category: "action", input: true, outputs: [], defaults: () => ({}),
  },
} satisfies Record<string, KindSpec>;

export type NodeKind = keyof typeof KINDS;
export const NODE_KINDS: Record<NodeKind, KindSpec> = KINDS;
/** The palette: every kind but the hidden ones, in order. */
export const KIND_ORDER = (Object.keys(NODE_KINDS) as NodeKind[]).filter((k) => !NODE_KINDS[k].hidden);

export const FIELD_OPS: FieldOp[] = ["is", "isNot", "contains", "empty", "notEmpty"];

/** What a block's choice settings may hold — what NodeFields offers for them (a test
 *  compares the two). A graph written by the assistant is checked against it: in a run a
 *  value that isn't here quietly does nothing. */
export const PARAM_CHOICES: Partial<Record<NodeKind, Record<string, readonly string[]>>> = {
  notes: { days: WEEKDAYS },
  field: { op: FIELD_OPS },
  text: { where: ["name", "text"], op: ["contains", "regex"] },
  date: { which: ["changed", "created"], op: ["older", "newer"] },
  tasks: { op: ["allDone", "hasOpen"] },
  words: { op: ["more", "less"] },
  limit: { sort: ["changed", "created", "name"], order: ["asc", "desc"] },
  setField: { op: ["set", "ifEmpty", "clear"], where: ["text", "yaml"] },
  tagEdit: { op: ["add", "remove"] },
  ai: { mode: ["below", "copy"] },
  list: { format: ["checklist", "table"] },
};

const isKind = (k: unknown): k is NodeKind => typeof k === "string" && Object.prototype.hasOwnProperty.call(NODE_KINDS, k);
const isPort = (p: unknown): p is PortName => p === "out" || p === "yes" || p === "no";

/** A param that should be text: anything else reads as "". */
export const strParam = (v: unknown): string => (typeof v === "string" ? v : "");

// Off until the user turns it on: a half-built graph shouldn't fire on the next save.
export const emptyGraph = (): NodeGraph => ({ version: 1, enabled: false, nodes: [], links: [] });

/** More blocks or links than this in a file: not a graph. One built by hand has a few
 *  dozen; thousands are a file made to keep the app busy — the runner reads every .node
 *  of the vault at start, every minute and on every save, opened or not. */
const MAX_NODES = 2000;
const MAX_LINKS = 5000;

/** One param, kept to the type its default has; anything else falls back to the default. */
function cleanParam(def: ParamValue, raw: unknown): ParamValue {
  if (Array.isArray(def)) return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : def;
  if (typeof def === "number") return typeof raw === "number" && Number.isFinite(raw) ? raw : def;
  if (typeof def === "boolean") return typeof raw === "boolean" ? raw : def;
  return typeof raw === "string" ? raw : def;
}

// Throws on unparseable non-empty input so the caller can show the raw text instead
// of mounting an empty canvas that would overwrite the file on the first change.
// Anything else is cleaned up: unknown kinds and dangling or duplicate links go.
export function parseGraph(source: string): NodeGraph {
  if (!source.trim()) return emptyGraph();
  const raw = JSON.parse(source) as Partial<NodeGraph> & { nodes?: unknown; links?: unknown };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("not a graph");
  const rawNodes: unknown[] = Array.isArray(raw.nodes) ? raw.nodes : [];
  const rawLinks: unknown[] = Array.isArray(raw.links) ? raw.links : [];
  if (rawNodes.length > MAX_NODES || rawLinks.length > MAX_LINKS) throw new Error("not a graph");
  const nodes: GraphNode[] = [];
  const ids = new Set<string>();
  for (const n of rawNodes) {
    const node = n as Partial<GraphNode> | null;
    if (!node || typeof node.id !== "string" || !node.id || ids.has(node.id) || !isKind(node.kind)) continue;
    const spec = NODE_KINDS[node.kind];
    const given = (node.params && typeof node.params === "object" ? node.params : {}) as Record<string, unknown>;
    const params: Record<string, ParamValue> = {};
    for (const [key, def] of Object.entries(spec.defaults())) params[key] = cleanParam(def, given[key]);
    // "Set field" wrote YAML only before it had `where`: a graph from then keeps doing so.
    if (node.kind === "setField" && given.where === undefined) params.where = "yaml";
    ids.add(node.id);
    nodes.push({
      id: node.id,
      kind: node.kind,
      x: typeof node.x === "number" && Number.isFinite(node.x) ? node.x : 0,
      y: typeof node.y === "number" && Number.isFinite(node.y) ? node.y : 0,
      params,
      ...(node.collapsed === true ? { collapsed: true as const } : {}),
    });
  }
  // Files from before `seq`: the highest id there is the best one can tell.
  const seq = Math.max(typeof raw.seq === "number" && Number.isFinite(raw.seq) ? Math.floor(raw.seq) : 0, ...nodes.map((n) => idNumber(n.id)));
  return { version: 1, enabled: raw.enabled !== false, nodes, links: cleanLinks(nodes, rawLinks), ...(seq > 0 ? { seq } : {}) };
}

/** The links of a file that connect() would make of them one by one, in their order —
 *  without copying the list and walking every link for each (a file of 2000 blocks took
 *  seconds to parse). */
function cleanLinks(nodes: readonly GraphNode[], raw: readonly unknown[]): GraphLink[] {
  // Blocks by their place in `nodes`: a loop is looked for on every link, so the walk
  // runs on numbers — each block's links out, and the walk that last passed it.
  const at = new Map(nodes.map((n, i) => [n.id, i]));
  const next: number[][] = nodes.map(() => []);
  const seen = new Int32Array(nodes.length);
  let walks = 0;
  /** Do the links kept so far lead from block `a` to block `b`? */
  const leads = (a: number, b: number) => {
    const walk = ++walks;
    const stack = [a];
    seen[a] = walk;
    while (stack.length) {
      const cur = stack.pop()!;
      if (cur === b) return true;
      for (const n of next[cur]) if (seen[n] !== walk) { seen[n] = walk; stack.push(n); }
    }
    return false;
  };
  const made = new Set<string>();
  const links: GraphLink[] = [];
  for (const l of raw) {
    const link = l as Partial<GraphLink> | null;
    if (!link || typeof link.from !== "string" || typeof link.to !== "string" || !isPort(link.port)) continue;
    const { from, port, to } = link;
    const a = at.get(from), b = at.get(to);
    if (a === undefined || b === undefined || !linkable(nodes[a], port, nodes[b])) continue;
    const key = `${a} ${port} ${b}`;
    if (made.has(key) || leads(b, a)) continue;
    made.add(key);
    links.push({ from, port, to });
    next[a].push(b);
  }
  return links;
}

export function serializeGraph(graph: NodeGraph): string {
  return JSON.stringify(graph, null, 2);
}

const nodeById = (graph: NodeGraph, id: string) => graph.nodes.find((n) => n.id === id);

/** Each block → where its links lead, in the links' order. */
function linksOut(links: readonly GraphLink[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const l of links) {
    const to = out.get(l.from);
    if (to) to.push(l.to);
    else out.set(l.from, [l.to]);
  }
  return out;
}

/** Where a path along `next` leads from `from` (itself too) — the walk stops once it
 *  gets to `to`, then the set has it. */
function walk(next: ReadonlyMap<string, readonly string[]>, from: string, to?: string): Set<string> {
  const seen = new Set<string>();
  const stack = [from];
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    if (cur === to) break;
    for (const n of next.get(cur) ?? []) stack.push(n);
  }
  return seen;
}

/** Can `a`'s `port` take a link into `b` at all: both there, two blocks, a port `a`
 *  has, an input `b` has. */
const linkable = (a: GraphNode | undefined, port: PortName, b: GraphNode | undefined) =>
  !!a && !!b && a.id !== b.id && NODE_KINDS[a.kind].outputs.includes(port) && NODE_KINDS[b.kind].input;

/** A fresh node of `kind` at (x, y), with its default params. */
export function addNode(graph: NodeGraph, kind: NodeKind, x: number, y: number): { graph: NodeGraph; id: string } {
  const taken = new Set(graph.nodes.map((n) => n.id));
  let k = Math.max(graph.seq ?? 0, ...graph.nodes.map((n) => idNumber(n.id))) + 1;
  while (taken.has(`n${k}`)) k++;
  const id = `n${k}`;
  const node: GraphNode = { id, kind, x: Math.round(x), y: Math.round(y), params: NODE_KINDS[kind].defaults() };
  return { graph: { ...graph, nodes: [...graph.nodes, node], seq: k }, id };
}

/** The node and every link touching it. */
export function removeNode(graph: NodeGraph, id: string): NodeGraph {
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => n.id !== id),
    links: graph.links.filter((l) => l.from !== id && l.to !== id),
  };
}

export function moveNode(graph: NodeGraph, id: string, x: number, y: number): NodeGraph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? { ...n, x: Math.round(x), y: Math.round(y) } : n)) };
}

export function setParam(graph: NodeGraph, id: string, key: string, value: ParamValue): NodeGraph {
  return { ...graph, nodes: graph.nodes.map((n) => (n.id === id ? { ...n, params: { ...n.params, [key]: value } } : n)) };
}

/** Does a path of links lead from `from` to `to`? */
export function reaches(graph: NodeGraph, from: string, to: string): boolean {
  return walk(linksOut(graph.links), from, to).has(to);
}

/** Every block a path of links leads to from a block (itself too): the links are sorted
 *  out once, then one walk per block asked about — reaches() for every pair of blocks
 *  went through all the links each time. */
export function reachableFrom(graph: NodeGraph): (from: string) => Set<string> {
  const next = linksOut(graph.links);
  return (from) => walk(next, from);
}

/** Create note → these: it finds its note by folder and name, so moved or renamed away
 *  the note was made again on every run ("X 1", "X 2"), and the Trash got the note it
 *  made — or yours of that name. The folder and the name are Create note's own fields.
 *  Refused when drawn (connect), not when a file is read (cleanLinks): a graph that has
 *  one keeps it, and its approval — the card warns instead (nodeWarnings.ts). */
export const refusedAfterNewNote = (kind: NodeKind) => kind === "move" || kind === "rename" || kind === "trash";

/** connect() without what a link drawn by hand sets up on its block — pasted cards keep
 *  their fields as they were copied. */
function link(graph: NodeGraph, from: string, port: PortName, to: string): NodeGraph | null {
  const a = nodeById(graph, from), b = nodeById(graph, to);
  if (!a || !b || !linkable(a, port, b)) return null;
  if (graph.links.some((l) => l.from === from && l.port === port && l.to === to)) return null;
  if (a.kind === "newNote" && refusedAfterNewNote(b.kind)) return null;
  // A filter's "yes" and "no" into one block: it gets every note, the filter changes nothing.
  if (graph.links.some((l) => l.from === from && l.to === to)) return null;
  if (reaches(graph, to, from)) return null;
  return { ...graph, links: [...graph.links, { from, port, to }] };
}

/**
 * The graph with a link from `from`'s `port` into `to`, or null when it can't be made:
 * a port the node doesn't have, a node without an input, a link onto itself, one that
 * already exists, one that closes a loop (notes would go round forever), a filter's
 * other port already into the same block, or Create note into Move, Rename or the Trash.
 * An input takes any number of links — what reaches it is their union.
 * A fresh Set field (no field named, nothing linked into it yet) linked after Create note
 * is set to "set if empty": the note handed on may be there already (today's), and "set"
 * put its status back on every save. One already set up keeps what it does for the notes
 * it gets — its card warns instead.
 */
export function connect(graph: NodeGraph, from: string, port: PortName, to: string): NodeGraph | null {
  const next = link(graph, from, port, to);
  const b = nodeById(graph, to);
  const fresh = b?.kind === "setField" && strParam(b.params.op) === "set" && !strParam(b.params.field).trim() && !graph.links.some((l) => l.to === to);
  if (next && fresh && nodeById(graph, from)?.kind === "newNote") return setParam(next, to, "op", "ifEmpty");
  return next;
}

/** `graph` without its To Trash blocks and their links — what a run does once the Trash
 *  was turned down: the notes it would have taken go on through the rest. */
export function withoutTrash(graph: NodeGraph): NodeGraph {
  const gone = new Set(graph.nodes.filter((n) => n.kind === "trash").map((n) => n.id));
  return { ...graph, nodes: graph.nodes.filter((n) => !gone.has(n.id)), links: graph.links.filter((l) => !gone.has(l.from) && !gone.has(l.to)) };
}

export function disconnect(graph: NodeGraph, link: GraphLink): NodeGraph {
  return {
    ...graph,
    links: graph.links.filter((l) => !(l.from === link.from && l.port === link.port && l.to === link.to)),
  };
}

/** Nodes in an order where every node comes after everything feeding it. */
export function topoOrder(graph: NodeGraph): GraphNode[] {
  const byId = new Map<string, GraphNode>();
  for (const n of graph.nodes) if (!byId.has(n.id)) byId.set(n.id, n);
  const next = linksOut(graph.links);
  const indeg = new Map(graph.nodes.map((n) => [n.id, 0]));
  for (const l of graph.links) indeg.set(l.to, (indeg.get(l.to) ?? 0) + 1);
  // The queue is the order: a node goes in once all that feeds it is in.
  const queue = graph.nodes.filter((n) => indeg.get(n.id) === 0);
  for (let i = 0; i < queue.length; i++) {
    for (const to of next.get(queue[i].id) ?? []) {
      const left = (indeg.get(to) ?? 0) - 1;
      indeg.set(to, left);
      const n = left === 0 ? byId.get(to) : undefined;
      if (n) queue.push(n);
    }
  }
  return queue;
}

// ── Ready-made graphs ("Examples" on an empty canvas) ──
// Folders are left blank on purpose: a move with no folder does nothing, so an
// example dropped in can't start shuffling notes before the user picks one.

/** Notes marked `status: done` go to a folder as soon as they are saved. */
export function routingExample(): NodeGraph {
  let g = emptyGraph();
  const src = addNode(g, "saved", 40, 80); g = src.graph;
  const filter = addNode(g, "field", 330, 80); g = filter.graph;
  g = setParam(g, filter.id, "field", "status");
  g = setParam(g, filter.id, "value", "done");
  const move = addNode(g, "move", 620, 60); g = move.graph;
  g = connect(g, src.id, "out", filter.id) ?? g;
  g = connect(g, filter.id, "yes", move.id) ?? g;
  return g;
}

/** Notes nobody touched for a month are listed in a review note; ticking one there
 *  moves it to a folder. */
export function reviewExample(listFile: string, title: string): NodeGraph {
  let g = emptyGraph();
  const src = addNode(g, "notes", 40, 60); g = src.graph;
  const stale = addNode(g, "date", 330, 60); g = stale.graph;
  const list = addNode(g, "list", 620, 40); g = list.graph;
  g = setParam(g, list.id, "file", listFile);
  g = setParam(g, list.id, "title", title);
  const ticked = addNode(g, "checked", 40, 300); g = ticked.graph;
  g = setParam(g, ticked.id, "file", listFile);
  const move = addNode(g, "move", 330, 300); g = move.graph;
  g = connect(g, src.id, "out", stale.id) ?? g;
  g = connect(g, stale.id, "yes", list.id) ?? g;
  g = connect(g, ticked.id, "out", move.id) ?? g;
  return g;
}

/** A note made today gets a YAML field — the field is left blank, so nothing is written
 *  until it's named. */
export function inboxExample(): NodeGraph {
  let g = emptyGraph();
  const src = addNode(g, "created", 40, 80); g = src.graph;
  const set = addNode(g, "setField", 330, 80); g = set.graph;
  g = setParam(g, set.id, "value", "inbox");
  // A new note is judged on every save of its first day: a status changed by hand stays.
  g = setParam(g, set.id, "op", "ifEmpty");
  g = setParam(g, set.id, "where", "yaml"); // a status boards and filters read
  g = connect(g, src.id, "out", set.id) ?? g;
  return g;
}

/** Notes that become `status: done` get a line in a log note (left unnamed). */
export function doneLogExample(): NodeGraph {
  let g = emptyGraph();
  const src = addNode(g, "saved", 40, 80); g = src.graph;
  const filter = addNode(g, "field", 330, 80); g = filter.graph;
  g = setParam(g, filter.id, "field", "status");
  g = setParam(g, filter.id, "value", "done");
  const log = addNode(g, "append", 620, 60); g = log.graph;
  g = connect(g, src.id, "out", filter.id) ?? g;
  g = connect(g, filter.id, "yes", log.id) ?? g;
  return g;
}

/** A daily note at a set time, with a few lines in it — the name is left blank, so no
 *  note is made until it's named. */
export function dailyExample(): NodeGraph {
  let g = emptyGraph();
  const src = addNode(g, "notes", 40, 80); g = setParam(src.graph, src.id, "time", "09:00");
  const make = addNode(g, "newNote", 330, 80); g = make.graph;
  const fill = addNode(g, "appendText", 620, 80); g = setParam(fill.graph, fill.id, "text", "- [ ] ");
  g = connect(g, src.id, "out", make.id) ?? g;
  g = connect(g, make.id, "out", fill.id) ?? g;
  return g;
}

/** `graph` with every node of `extra` added beside it (to the right), ids made unique. */
export function addGraph(graph: NodeGraph, extra: NodeGraph): NodeGraph {
  const right = graph.nodes.length ? Math.max(...graph.nodes.map((n) => n.x)) + 320 : 0;
  const top = graph.nodes.length ? Math.min(...graph.nodes.map((n) => n.y)) : 0;
  return pasteNodes(graph, extra, right, top).graph;
}

// ── Cards copied and pasted (⌘C / ⌘X / ⌘V / ⌘D) ──

/** Cards taken off a canvas: the nodes and the links between them. */
export interface NodeClip { nodes: GraphNode[]; links: GraphLink[] }

const cloneParams = (p: Record<string, ParamValue>) =>
  Object.fromEntries(Object.entries(p).map(([k, v]) => [k, Array.isArray(v) ? [...v] : v]));

/** The nodes `ids` with the links among them — a link to a card left behind isn't taken. */
/** `graph` with the blocks `ids` folded into bars (`fold`) or unfolded — the same graph
 *  when none changes. Only how they look: what the graph does stays. Pure — see tests. */
export function foldNodes(graph: NodeGraph, ids: readonly string[], fold: boolean): NodeGraph {
  const want = new Set(ids);
  let changed = false;
  const nodes = graph.nodes.map((n) => {
    if (!want.has(n.id) || (n.collapsed === true) === fold) return n;
    changed = true;
    if (fold) return { ...n, collapsed: true as const };
    const { collapsed: _folded, ...open } = n;
    return open;
  });
  return changed ? { ...graph, nodes } : graph;
}

/** A block of a kind kept only for old files (NODE_KINDS' hidden) as the block that does
 *  it now — the same id, place, fold and links (the ports are the same): "Untouched" N
 *  days is "Date": changed, more than N days ago. Any other block as it is. Pure — see tests. */
export function upgradeNode(node: GraphNode): GraphNode {
  if (node.kind !== "stale") return node;
  return { ...node, kind: "date", params: { which: "changed", op: "older", days: typeof node.params.days === "number" ? node.params.days : 30 } };
}

/** `graph` with the blocks `ids` as upgradeNode makes them — the same graph when none is old. */
export function upgradeNodes(graph: NodeGraph, ids: readonly string[]): NodeGraph {
  let changed = false;
  const nodes = graph.nodes.map((n) => {
    const up = ids.includes(n.id) ? upgradeNode(n) : n;
    if (up !== n) changed = true;
    return up;
  });
  return changed ? { ...graph, nodes } : graph;
}

export function copyNodes(graph: NodeGraph, ids: readonly string[]): NodeClip | null {
  const nodes = graph.nodes.filter((n) => ids.includes(n.id)).map((n) => ({ ...n, params: cloneParams(n.params) }));
  if (!nodes.length) return null;
  return { nodes, links: graph.links.filter((l) => ids.includes(l.from) && ids.includes(l.to)).map((l) => ({ ...l })) };
}

/** `clip` put into `graph`, moved by (dx, dy), under this graph's next ids (a copy never
 *  gets old ones: the journal keeps what a node did under its id) — and those ids.
 *  `keep`: cards cut and put back into their own graph keep the ids still free, and with
 *  them what they did — a moved Rename doesn't rename every note again. */
export function pasteNodes(graph: NodeGraph, clip: NodeClip, dx: number, dy: number, keep = false): { graph: NodeGraph; ids: string[] } {
  let g = graph;
  const ids = new Map<string, string>();
  for (const copied of clip.nodes) {
    // An old block comes in as the one that does it now: pasted as it was, it was a block
    // the palette doesn't have — looked for there, it read as lost.
    const n = upgradeNode(copied);
    if (keep && !g.nodes.some((m) => m.id === n.id)) {
      const node: GraphNode = { ...n, x: Math.round(n.x + dx), y: Math.round(n.y + dy), params: cloneParams(n.params) };
      g = { ...g, nodes: [...g.nodes, node], seq: Math.max(g.seq ?? 0, idNumber(n.id)) };
      ids.set(n.id, n.id);
      continue;
    }
    const made = addNode(g, n.kind, n.x + dx, n.y + dy);
    // A folded bar stays one (⌘D, ⌘C ⌘V) — as a cut put back does.
    const fold = n.collapsed ? { collapsed: true as const } : {};
    g = { ...made.graph, nodes: made.graph.nodes.map((m) => (m.id === made.id ? { ...m, params: cloneParams(n.params), ...fold } : m)) };
    ids.set(n.id, made.id);
  }
  for (const l of clip.links) {
    const from = ids.get(l.from), to = ids.get(l.to);
    if (from && to) g = link(g, from, l.port, to) ?? g;
  }
  return { graph: g, ids: [...ids.values()] };
}

/** What a step from `before` to `after` brought, to show it (⌘Z, ⇧⌘Z): the cards added
 *  or changed (moved, a field) — else the links added — else the cards a removed link
 *  joined. A card that went has nothing left to show. */
export function changedBetween(before: NodeGraph, after: NodeGraph): { nodes: string[]; links: GraphLink[] } {
  const was = new Map(before.nodes.map((n) => [n.id, JSON.stringify(n)]));
  const nodes = after.nodes.filter((n) => was.get(n.id) !== JSON.stringify(n)).map((n) => n.id);
  if (nodes.length) return { nodes, links: [] };
  const same = (a: GraphLink) => (b: GraphLink) => a.from === b.from && a.port === b.port && a.to === b.to;
  const added = after.links.filter((l) => !before.links.some(same(l)));
  if (added.length) return { nodes: [], links: added };
  const ids = new Set(after.nodes.map((n) => n.id));
  const ends = before.links.filter((l) => !after.links.some(same(l))).flatMap((l) => [l.from, l.to]).filter((id) => ids.has(id));
  return { nodes: [...new Set(ends)], links: [] };
}
