// What a card warns about at its foot from how the graph is built alone — no notes read:
// a link that can't do what it looks like it does. Pure — see tests.

import { t } from "../i18n";
import {
  NODE_KINDS, addNode, connect, reachableFrom, refusedAfterNewNote, strParam, type GraphNode, type NodeGraph, type NodeKind, type PortName,
} from "./nodeGraph";
import { kindTitle, onThisOs, portLabel } from "./nodeLabels";
import { perNote } from "./nodeRun";

const strs = (v: unknown) => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
/** A folder as typed in a block ("/Notes/", "notes\\a") → "notes/a", "" for the vault. */
const folderKey = (rel: string) => rel.replace(/\\/g, "/").split("/").map((s) => s.trim()).filter((s) => s && s !== "." && s !== "..").join("/").normalize("NFC").toLowerCase();
/** Is folder `a` the folder `b` or inside it ("" is the whole vault)? */
const within = (a: string, b: string) => !b || a === b || a.startsWith(`${b}/`);
/** Does a folder source watch notes in `dir`: inside its folder, outside its Except? */
const watches = (src: GraphNode, dir: string) =>
  within(dir, folderKey(strParam(src.params.folder))) && !strs(src.params.except).map(folderKey).some((e) => e && within(dir, e));

/** How the graph is built, sorted out once for all its cards — every card asks it of every
 *  source, and a file of 2000 blocks walked millions of times. `from`: where a path of links
 *  leads from a block (itself too), walked once each; `sources` / `made`: the sources and
 *  the Create note blocks a path leads to a block from, in the graph's order. */
interface Built {
  from: (id: string) => Set<string>;
  sources: Map<string, GraphNode[]>;
  made: Map<string, GraphNode[]>;
  out: Map<string, { port: PortName; to: string }[]>;
  byId: Map<string, GraphNode>;
}

function built(graph: NodeGraph): Built {
  const walk = reachableFrom(graph);
  const seen = new Map<string, Set<string>>();
  const from = (id: string) => {
    let got = seen.get(id);
    if (!got) seen.set(id, got = walk(id));
    return got;
  };
  const sources = new Map<string, GraphNode[]>(), made = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) {
    const into = NODE_KINDS[n.kind].category === "source" ? sources : n.kind === "newNote" ? made : null;
    if (!into) continue;
    for (const id of from(n.id)) {
      if (id === n.id) continue;
      const got = into.get(id);
      if (got) got.push(n); else into.set(id, [n]);
    }
  }
  const out = new Map<string, { port: PortName; to: string }[]>();
  for (const l of graph.links) {
    const got = out.get(l.from);
    if (got) got.push(l); else out.set(l.from, [l]);
  }
  return { from, sources, made, out, byId: new Map(graph.nodes.map((n) => [n.id, n])) };
}

/** The warnings of every card of `graph` (only the cards that have some). */
export function allCardWarnings(graph: NodeGraph): Map<string, string[]> {
  const b = built(graph);
  const out = new Map<string, string[]>();
  for (const node of graph.nodes) {
    const said = warningsOf(graph, node, b);
    if (said.length) out.set(node.id, said);
  }
  return out;
}

/** What card `nodeId` of `graph` warns about. */
export function cardWarnings(graph: NodeGraph, nodeId: string): string[] {
  const node = graph.nodes.find((n) => n.id === nodeId);
  return node ? warningsOf(graph, node, built(graph)) : [];
}

function warningsOf(graph: NodeGraph, node: GraphNode, b: Built): string[] {
  const out: string[] = [];
  const { from } = b;
  const upstream = b.sources.get(node.id) ?? [];
  const made = b.made.get(node.id) ?? [];
  // After Create note (a file drawn before connect() refused it, or a filter between):
  // the note found by folder and name is taken away from there — made again on every run.
  if (made.length && refusedAfterNewNote(node.kind)) {
    out.push(node.kind === "trash"
      ? onThisOs(t("After Create note it puts the note made — or yours of that name — in the Trash"))
      : t("After Create note it makes the note again on every run — set the folder and the name in Create note itself"));
  }
  // After Create note fed by more than a schedule: the note handed on may be there already
  // (today's) — set again on every save, what was changed or taken off by hand came back.
  const often = made.some((m) => (b.sources.get(m.id) ?? []).some((s) => s.kind !== "notes"));
  if (often && node.kind === "setField" && (strParam(node.params.op) || "set") === "set") {
    out.push(t("After Create note it runs on that note on every run, even one that's there already — pick “set if empty”"));
  } else if (often && (node.kind === "template" || (node.kind === "tagEdit" && strParam(node.params.op) !== "remove"))) {
    out.push(t("After Create note it runs on that note on every run, even one that's there already — what you take off comes back"));
  }
  // A filter whose "yes" and "no" lead into one block: it gets every note.
  if (NODE_KINDS[node.kind].category === "filter") {
    const links = b.out.get(node.id) ?? [];
    const yes = new Set(links.filter((l) => l.port === "yes").map((l) => l.to));
    const both = links.find((l) => l.port === "no" && yes.has(l.to));
    const into = both && b.byId.get(both.to);
    if (into) out.push(t("“{yes}” and “{no}” both lead to “{block}” — the filter changes nothing", { yes: portLabel("yes"), no: portLabel("no"), block: kindTitle(into.kind) }));
  }
  switch (node.kind) {
    case "newNote": {
      // One per note, made where its source looks: it never takes them back itself (the
      // journal keeps them), but that source's other blocks get them as any note.
      if (!perNote(strParam(node.params.name))) break;
      const folder = strParam(node.params.folder).trim();
      const dir = folderKey(folder);
      const after = from(node.id);
      // An action the source reaches past no filter that leads here too: one behind the
      // same gate ("Folder: Meetings" before both) never gets a note made elsewhere.
      const ungated = (s: GraphNode) => {
        const seen = new Set<string>(), stack = [...(b.out.get(s.id) ?? []).map((l) => l.to)];
        while (stack.length) {
          const id = stack.pop()!;
          const n = b.byId.get(id);
          if (seen.has(id) || !n || id === node.id || after.has(id)) continue;
          seen.add(id);
          if (NODE_KINDS[n.kind].category === "action") return true;
          if (NODE_KINDS[n.kind].category === "filter" && from(id).has(node.id)) continue;
          stack.push(...(b.out.get(id) ?? []).map((l) => l.to));
        }
        return false;
      };
      const src = upstream.find((s) => (s.kind === "saved" || s.kind === "created" || s.kind === "notes") && watches(s, dir) && ungated(s));
      if (!src) break;
      out.push(dir
        ? t("The notes it makes are among those “{source}” passes on, so its other blocks get them too — to keep them out, add “{folder}” to its Except", { source: kindTitle(src.kind), folder })
        : t("The notes it makes are among those “{source}” passes on, so its other blocks get them too — give them a folder of their own and add it to its Except", { source: kindTitle(src.kind) }));
      break;
    }
    case "orphan":
      // Every note Ticked links in any note hands on is linked from the tick itself.
      if (upstream.some((s) => s.kind === "checked" && s.params.anywhere === true)) {
        out.push(t("Every note from Ticked links in any note is linked from its tick — none goes to “{yes}”", { yes: portLabel("yes") }));
      }
      break;
    case "date":
    case "stale": {
      // On a save the note was changed just now — Made today's, made today too: the answer
      // is the same every time ("more than 30 days" never), while the count shows Run now's.
      if (!upstream.length || made.length) break;
      if (upstream.every((s) => s.kind === "created")) {
        out.push(t("Notes from Made today were made and changed today — on a save this always says the same; use On schedule"));
      } else if ((node.kind === "stale" || strParam(node.params.which) !== "created") && upstream.every((s) => s.kind === "saved" || s.kind === "created")) {
        out.push(t("A note just saved was changed today — on a save this always says the same; use On schedule"));
      }
      break;
    }
    case "list": {
      // A note that stopped passing (older now, linked now) leaves the list only when it's
      // saved itself — unless a schedule goes through the same filter.
      const single = upstream.filter((s) => s.kind === "saved" || s.kind === "created" || s.kind === "command" || (s.kind === "checked" && s.params.anywhere === true));
      const judges = graph.nodes.filter((f) => (f.kind === "date" || f.kind === "stale" || f.kind === "orphan") && from(f.id).has(node.id));
      const fedBy = (f: GraphNode) => b.sources.get(f.id) ?? [];
      const leavers = judges.filter((f) => !fedBy(f).some((s) => s.kind === "notes")).flatMap((f) => fedBy(f).filter((s) => single.includes(s)));
      if (leavers.length) {
        // From ⌘P never fires on a save: the note leaves when ⌘P is run on it again.
        out.push(leavers.every((s) => s.kind === "command")
          ? onThisOs(t("A note leaves this list only when you run ⌘P on it — link On schedule into the same filter"))
          : t("A note leaves this list only when it's saved itself — link On schedule into the same filter"));
      }
      // A schedule writes it anew from its folder, a save adds one it doesn't watch — it's
      // there until the next schedule. A save inside what the schedule watches is fine.
      const dirOf = (s: GraphNode) => folderKey(strParam(s.params.folder));
      const exceptOf = (s: GraphNode) => strs(s.params.except).map(folderKey).filter(Boolean);
      const covers = (n: GraphNode, s: GraphNode) => within(dirOf(s), dirOf(n))
        && exceptOf(n).every((e) => (!within(e, dirOf(s)) && !within(dirOf(s), e)) || exceptOf(s).some((x) => within(e, x)));
      const schedules = upstream.filter((s) => s.kind === "notes");
      if (schedules.length && upstream.some((s) => (s.kind === "saved" || s.kind === "created") && !schedules.some((n) => covers(n, s)))) {
        out.push(t("A save adds to this list, the schedule writes it anew from its own folder — they watch different notes"));
      }
      break;
    }
    case "ai":
      // Paid requests run only when asked for: on its source's own trigger it does nothing.
      // Which ⌘P it names is the one that reaches it.
      if (upstream.some((s) => s.kind !== "command")) {
        out.push(onThisOs(upstream.some((s) => s.kind === "command")
          ? t("Doesn't run on a save or a schedule — only on Run now and ⌘P")
          : graph.nodes.some((n) => n.kind === "command")
            ? t("Doesn't run on a save or a schedule — only on Run now; link From ⌘P into it to run it on one note")
            : t("Doesn't run on a save or a schedule — only on Run now; add a From ⌘P block to run it on one note")));
      }
      break;
    case "folder": {
      // The source watches one folder: inside the filter's, "no" never gets a note; outside
      // it (or the filter's folder left out of it), "yes" never does.
      const folder = strParam(node.params.folder).trim();
      const f = folderKey(folder);
      const watching = upstream.every((s) => s.kind === "saved" || s.kind === "notes" || s.kind === "created" || s.kind === "command");
      if (!f || !upstream.length || made.length || !watching) break;
      const dirOf = (s: GraphNode) => folderKey(strParam(s.params.folder));
      if (upstream.every((s) => within(dirOf(s), f))) {
        out.push(t("Every note here is in “{folder}” — “{no}” never gets one", { folder, no: portLabel("no") }));
      } else if (upstream.every((s) => (!within(f, dirOf(s)) && !within(dirOf(s), f)) || strs(s.params.except).map(folderKey).some((e) => e && within(f, e)))) {
        out.push(t("No note here is in “{folder}” — “{yes}” never gets one", { folder, yes: portLabel("yes") }));
      }
      break;
    }
  }
  return out;
}

/** Blocks a save feeds, and how: their counts are Run now's — on a save only the note saved
 *  goes through ("saved"), or the notes ticked in it ("ticks": Ticked links in any note). */
export function saveFedNodes(graph: NodeGraph): Map<string, "saved" | "ticks"> {
  const from = reachableFrom(graph);
  const out = new Map<string, "saved" | "ticks">();
  for (const src of graph.nodes) {
    const how = src.kind === "saved" || src.kind === "created" ? "saved" : src.kind === "checked" && src.params.anywhere === true ? "ticks" : null;
    if (!how) continue;
    for (const id of from(src.id)) if (!out.has(id) || how === "saved") out.set(id, how);
  }
  return out;
}

/** Why connect() won't link `from`'s `port` into `to`, said where a link was refused (a
 *  palette click after a selected card, a link let go on a card) — or null when there's
 *  nothing to say (a loop, the same link twice: the card dims, as ever). */
export function refusalReason(graph: NodeGraph, from: string, port: PortName, to: string): string | null {
  const a = graph.nodes.find((n) => n.id === from), b = graph.nodes.find((n) => n.id === to);
  if (!a || !b || connect(graph, from, port, to)) return null;
  if (a.kind === "newNote" && refusedAfterNewNote(b.kind)) return t("Not after Create note — it sets the folder and the name itself");
  if (graph.links.some((l) => l.from === from && l.to === to && l.port !== port)) {
    return t("The filter's other side leads here already — with both, it would split nothing");
  }
  return null;
}

/** The block search for a link let go from `from`'s `port`: each kind that connect()
 *  refuses there (`refused`: why, or "" — nothing to say), or whose card would warn once
 *  linked (`warn`: the first thing it says). Kinds not in the map are fine. */
export function linkMarks(graph: NodeGraph, from: string, port: PortName, kinds: readonly NodeKind[]): Map<NodeKind, { refused?: string; warn?: string }> {
  const out = new Map<NodeKind, { refused?: string; warn?: string }>();
  // Every kind is the same new block at the end of the same link: how the graph is built
  // is sorted out once (a block that takes notes in and has no links out changes nothing
  // of it for the others).
  let shape: Built | null = null;
  for (const kind of kinds) {
    const made = addNode(graph, kind, 0, 0);
    const linked = connect(made.graph, from, port, made.id);
    if (!linked) {
      out.set(kind, { refused: refusalReason(made.graph, from, port, made.id) ?? "" });
      continue;
    }
    const said = warningsOf(linked, linked.nodes.find((n) => n.id === made.id)!, shape ??= built(linked));
    if (said.length) out.set(kind, { warn: said[0] });
  }
  return out;
}
