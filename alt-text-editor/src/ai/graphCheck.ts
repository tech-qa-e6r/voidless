// ── An automation the assistant wrote, checked before anyone sees it ──
// parseGraph forgives: a block it doesn't know, a setting of the wrong type or a link that
// can't be are dropped without a word, as a file from a newer build should be. From a model
// that silence is half an automation, so here everything wrong is named — and goes back to
// the model to fix. It also lays the blocks out (the model gives no places) and leaves the
// automation off: only a person turns one on. Pure — see tests.

import {
  KIND_ORDER, NODE_KINDS, PARAM_CHOICES, connect, parseGraph, serializeGraph, strParam, topoOrder,
  type GraphLink, type GraphNode, type NodeGraph, type NodeKind, type ParamValue, type PortName,
} from "../automation/nodeGraph";
import { NODE_W, estimatedHeight, freeSpot } from "../automation/nodeGeometry";
import { MAX_PATTERN, scheduleTime, textPattern } from "../automation/nodeRun";
import { allCardWarnings, refusalReason } from "../automation/nodeWarnings";

export type GraphCheck =
  | { ok: true; graph: NodeGraph; content: string; /** What it can still trip over. */ notes: string[] }
  | { ok: false; problems: string[] };

/** The setting a block does nothing without. */
const NEEDS: Partial<Record<NodeKind, string>> = {
  checked: "file", field: "field", tag: "tag", text: "value", folder: "folder", newNote: "name", move: "folder",
  setField: "field", tagEdit: "tag", template: "file", append: "file", appendText: "text",
  list: "file", rename: "name", ai: "instruction",
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const say = (v: unknown) => JSON.stringify(v) ?? String(v);

/** `was`: the block the file has under this id now. */
function readBlock(raw: unknown, at: number, was: GraphNode | undefined, problems: string[]): GraphNode | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !raw.id) { problems.push(`nodes[${at}] needs an "id" ("n1", "n2"…).`); return null; }
  const name = `${raw.id} (${String(raw.kind)})`;
  const spec = typeof raw.kind === "string" && Object.hasOwn(NODE_KINDS, raw.kind) ? NODE_KINDS[raw.kind as NodeKind] : null;
  // An old file's hidden kind stays: only a new block has to be one the palette offers.
  if (!spec || (spec.hidden && was?.kind !== raw.kind)) { problems.push(`${raw.id}: there is no block kind ${say(raw.kind)}. The kinds: ${KIND_ORDER.join(", ")}.`); return null; }
  const kind = raw.kind as NodeKind;
  const params: Record<string, ParamValue> = spec.defaults();
  // A file from before "where" says nothing of it and means YAML (parseGraph).
  if (was?.kind === "setField" && kind === "setField") params.where = was.params.where;
  if (raw.params !== undefined && !isObj(raw.params)) problems.push(`${name}: "params" must be an object.`);
  for (const [key, value] of Object.entries(isObj(raw.params) ? raw.params : {})) {
    const def = Object.hasOwn(params, key) ? params[key] : undefined;
    if (def === undefined) { problems.push(`${name} has no setting "${key}". It has: ${Object.keys(params).join(", ") || "none"}.`); continue; }
    const fits = Array.isArray(def) ? Array.isArray(value) && value.every((v) => typeof v === "string")
      : typeof def === "number" ? Number.isInteger(value) && (value as number) > 0 : typeof value === typeof def;
    if (!fits) {
      const type = Array.isArray(def) ? "a list of strings" : typeof def === "number" ? "a whole number, 1 or more" : `a ${typeof def}`;
      problems.push(`${name}: "${key}" must be ${type}, not ${say(value)}.`);
      continue;
    }
    const choices = PARAM_CHOICES[kind]?.[key];
    const wrong = choices ? (Array.isArray(value) ? value : [value]).filter((v) => !choices.includes(v as string)) : [];
    if (wrong.length) { problems.push(`${name}: "${key}" can be ${choices!.join(", ")} — not ${wrong.map(say).join(", ")}.`); continue; }
    params[key] = value as ParamValue;
  }
  if (typeof params.time === "string") {
    const time = scheduleTime(params.time);
    if (time === null) problems.push(`${name}: "time" is HH:MM, such as 09:00 — not ${say(params.time)}.`);
    else params.time = time;
  }
  if (kind === "text" && params.op === "regex" && !textPattern(strParam(params.value).trim())) {
    problems.push(`${name}: ${say(params.value)} isn't a regular expression the app takes (JavaScript's, up to ${MAX_PATTERN} characters).`);
  }
  return { id: raw.id, kind, x: Number(raw.x) || 0, y: Number(raw.y) || 0, params, ...(raw.collapsed === true ? { collapsed: true as const } : {}) };
}

/** Why a link can't be made, when the canvas has no words of its own for it. */
function whyNot(graph: NodeGraph, from: string, port: PortName, to: string): string {
  const a = graph.nodes.find((n) => n.id === from), b = graph.nodes.find((n) => n.id === to);
  const missing = [a ? "" : from, b ? "" : to].filter(Boolean);
  if (!a || !b) return `there is no block ${missing.join(" or ")}`;
  const out = NODE_KINDS[a.kind].outputs;
  if (!out.length) return `${a.id} (${a.kind}) is an action: nothing goes on from it`;
  if (!out.includes(port)) return `${a.id} (${a.kind}) has no output "${port}", it has: ${out.join(", ")}`;
  if (!NODE_KINDS[b.kind].input) return `${b.id} (${b.kind}) is a source: nothing goes into it`;
  return refusalReason(graph, from, port, to) ?? "it would close a loop";
}

/** What a card with many settings (On schedule, List, AI) takes past its estimated height. */
const ROOM = 100;

/** Blocks in columns by how far they are from a source, each beside what feeds it. Those
 *  `was` has stay where the person put them. */
function layOut(graph: NodeGraph, was?: NodeGraph): NodeGraph {
  const heights = new Map(graph.nodes.map((n) => [n.id, estimatedHeight(n.kind) + ROOM]));
  const placed: GraphNode[] = graph.nodes.flatMap((n) => {
    const old = was?.nodes.find((m) => m.id === n.id);
    return old ? [{ ...n, x: old.x, y: old.y }] : [];
  });
  const at = new Map(placed.map((n) => [n.id, n]));
  for (const n of topoOrder(graph)) {
    if (at.has(n.id)) continue;
    const feeds = graph.links.filter((l) => l.to === n.id).flatMap((l) => at.get(l.from) ?? []);
    const x = feeds.length ? Math.max(...feeds.map((f) => f.x)) + NODE_W + 54 : 40;
    const y = feeds.length ? Math.min(...feeds.map((f) => f.y)) : 60;
    const spot = { ...n, ...freeSpot(placed, heights, x, y, heights.get(n.id)!) };
    placed.push(spot);
    at.set(n.id, spot);
  }
  return { ...graph, nodes: graph.nodes.map((n) => at.get(n.id) ?? n) };
}

/** `source` as a .node file the app can take — or what's wrong with it. `was`: the graph
 *  the file holds now, when it's a change of one. */
export function checkGraph(source: string, was?: NodeGraph): GraphCheck {
  let raw: unknown;
  try { raw = JSON.parse(source); }
  catch (e) { return { ok: false, problems: [`It isn't valid JSON: ${e instanceof Error ? e.message : String(e)}`] }; }
  if (!isObj(raw) || !Array.isArray(raw.nodes) || !raw.nodes.length) return { ok: false, problems: ['It needs "nodes": a list of blocks, and "links" between them.'] };
  if (raw.links !== undefined && !Array.isArray(raw.links)) return { ok: false, problems: ['"links" must be a list.'] };
  // Of a list of blocks and links the reader refuses only one too long.
  try { parseGraph(source); } catch { return { ok: false, problems: ["It has more blocks or links than the app takes."] }; }

  const problems: string[] = [];
  const nodes: GraphNode[] = [];
  raw.nodes.forEach((n, i) => {
    const old = was?.nodes.find((m) => isObj(n) && m.id === n.id);
    const node = readBlock(n, i, old, problems);
    if (!node) return;
    // The journal keeps what a block did, and to which notes, under its id: a new one under
    // an old id takes that over.
    const gone = !!was && !old && /^n\d+$/.test(node.id) && Number(node.id.slice(1)) <= (was.seq ?? 0);
    const other = !!old && old.kind !== node.kind && NODE_KINDS[old.kind].oncePerNote && NODE_KINDS[node.kind].oncePerNote;
    if (nodes.some((m) => m.id === node.id)) problems.push(`Two blocks are called ${node.id}.`);
    else if (gone || other) problems.push(`${node.id} was another block: call the new one n${(was?.seq ?? 0) + 1} or higher.`);
    else nodes.push(node);
  });
  let graph: NodeGraph = { version: 1, enabled: false, nodes, links: [], ...(was?.seq ? { seq: was.seq } : {}) };
  // With a block missing every link to it would be named wrong too: the blocks first.
  if (problems.length) return { ok: false, problems };

  const wanted = ((raw.links as unknown[] | undefined) ?? []).flatMap((l): GraphLink[] => {
    if (!isObj(l) || typeof l.from !== "string" || typeof l.to !== "string") { problems.push('A link is { "from": "n1", "port": "out", "to": "n2" }.'); return []; }
    const kind = nodes.find((n) => n.id === l.from)?.kind;
    return [{ from: l.from, port: (l.port ?? (kind && NODE_KINDS[kind].category === "filter" ? "yes" : "out")) as PortName, to: l.to }];
  });
  const same = (a: GraphLink) => (b: GraphLink) => a.from === b.from && a.port === b.port && a.to === b.to;
  // A link the file has already may be one the canvas no longer draws (Create note → Move,
  // from before that was refused): the file's reader keeps it, and so does a change of it.
  const own = wanted.filter((l) => was?.links.some(same(l)));
  graph = parseGraph(serializeGraph({ ...graph, links: own }));
  for (const l of wanted) {
    if (graph.links.some(same(l))) continue;
    const next = connect(graph, l.from, l.port, l.to);
    if (next) graph = next;
    else problems.push(`The link ${l.from} → ${l.to} can't be made: ${whyNot(graph, l.from, l.port, l.to)}.`);
  }
  if (!nodes.some((n) => NODE_KINDS[n.kind].category === "source")) {
    problems.push(`It has no source — a block notes come from: ${KIND_ORDER.filter((k) => NODE_KINDS[k].category === "source").join(", ")}.`);
  }
  if (problems.length) return { ok: false, problems };

  // Through the file's own reader: what the canvas will make of it is what's shown.
  graph = parseGraph(serializeGraph(layOut(graph, was)));
  const notes: string[] = [];
  for (const n of graph.nodes) {
    const need = n.params.anywhere === true ? undefined : NEEDS[n.kind];
    if (need && !strParam(n.params[need]).trim()) notes.push(`${n.id} (${n.kind}) has an empty "${need}" and does nothing until it's filled in.`);
    if (NODE_KINDS[n.kind].input && !graph.links.some((l) => l.to === n.id)) notes.push(`Nothing is linked into ${n.id} (${n.kind}).`);
    if (NODE_KINDS[n.kind].category !== "action" && !graph.links.some((l) => l.from === n.id)) notes.push(`Nothing goes on from ${n.id} (${n.kind}).`);
  }
  for (const [id, said] of allCardWarnings(graph)) notes.push(...said.map((s) => `${id}: ${s}`));
  return { ok: true, graph, content: serializeGraph(graph), notes };
}
