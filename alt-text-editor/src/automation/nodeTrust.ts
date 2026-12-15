// ── Which .node automations run on their own on this computer ──
// A .node file comes in with the vault — a shared folder, an archive, a starter vault,
// the other computer through sync — and a graph runs with nobody at the keys (on a
// save, on its schedule). So it runs on its own only once this installation approved
// it: the SHA-256 of what it does is kept in the app's settings, as a plugin's code
// is (PluginManager's fingerprint). Turning it on in its canvas approves it; an edit
// made here keeps it approved (the new text's fingerprint takes the old one's place);
// an edit that came from elsewhere takes it off until it's turned on here again. Run
// now and ⌘P are asked for by hand, by name — they run without it.
//
// What it does = its blocks, their settings and the links. Not where the cards sit,
// the id counter or On/Off: a card moved on the other computer doesn't take a graph
// off here, and On/Off is the file's own say on top of the approval.
//
// The approvals are read from the settings like any key and changed only by the
// backend's own commands (src-tauri/src/trust.rs, which keeps the list's rules):
// settings_set refuses the key, and approving a graph asks in a native dialog first —
// the canvas's On is page code, which a plugin could press itself.

import { invoke } from "@tauri-apps/api/core";
import { getLang } from "../i18n";
import { load, STORE_FILE } from "../settingsStore";
import { vaultFileContents } from "../vaultFiles";
import { NODE_KINDS, isConflictCopy, parseGraph, type NodeGraph } from "./nodeGraph";

const APPROVED_KEY = "approvedNodeGraphs";

/** More changes than this in one event (a save, a schedule check, a ⌘P pick) ask first
 *  — counted over every graph the event runs, not per graph: ten graphs of 20 changes
 *  each were 200 changes nobody was asked about. */
export const CONFIRM_CHANGES_OVER = 20;

/** Must `changes` more ask first, after `unasked` changes the same event made without asking? */
export function mustAsk(unasked: number, changes: number): boolean {
  return changes > 0 && unasked + changes > CONFIRM_CHANGES_OVER;
}

/** What a graph does, as text — the part an approval is bound to (params in key order,
 *  so the same settings written in another order are the same graph). */
export function graphBehaviour(graph: NodeGraph): string {
  return JSON.stringify({
    nodes: graph.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      params: Object.fromEntries(Object.entries(n.params).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    })),
    links: graph.links.map((l) => ({ from: l.from, port: l.port, to: l.to })),
  });
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export const graphFingerprint = (graph: NodeGraph): Promise<string> => sha256Hex(graphBehaviour(graph));

/** Does the graph start by itself — on a save, its schedule, a note made today, ticked
 *  links (nodeRun's sourceOutput)? One started only on a note ("From ⌘P", the sidebar's
 *  right-click) or with no source never does, so it has nothing to wait for here. */
export const startsOnItsOwn = (graph: NodeGraph): boolean =>
  graph.nodes.some((n) => NODE_KINDS[n.kind].category === "source" && n.kind !== "command");

/** The checked graphs that would run on their own but aren't approved here — what "isn't
 *  on for this computer yet" is said of. */
export function notApprovedHere<T extends { graph: NodeGraph; approved: boolean }>(checked: readonly T[]): T[] {
  return checked.filter((g) => !g.approved && startsOnItsOwn(g.graph));
}

/** The fingerprint of a .node file's text, as the runner reads it; null when it isn't a
 *  graph (the runner leaves those alone). */
export async function textFingerprint(source: string): Promise<string | null> {
  let graph: NodeGraph;
  try { graph = parseGraph(source); } catch { return null; }
  return graphFingerprint(graph);
}

// ── The approvals in the settings ──

let cached: Promise<string[]> | null = null;
/** Writes one after another: two at once read the same list and one lost the other's. */
let writing: Promise<unknown> = Promise.resolve();

function approvedList(): Promise<string[]> {
  cached ??= (async () => {
    const store = await load(STORE_FILE);
    const raw = await store.get<unknown>(APPROVED_KEY);
    return Array.isArray(raw) ? raw.filter((f): f is string => typeof f === "string") : [];
  })().catch((e) => {
    // Unreadable: nothing runs on its own this time, and the next look tries again.
    console.error("Automations: couldn't read the approvals:", e);
    cached = null;
    return [];
  });
  return cached;
}

/** Queued at once, so a read right after waits for it (settledList). `change` asks the
 *  backend and gives the list it answered, or null when nothing changed. */
function updateApproved(change: (list: string[]) => Promise<string[] | null>): Promise<void> {
  const job = writing.then(async () => {
    const next = await change(await approvedList());
    if (next) cached = Promise.resolve(next);
  });
  writing = job.catch((e) => console.error("Automations: couldn't keep the approval:", e));
  return writing as Promise<void>;
}

/** The approvals once the writes on their way have landed — a canvas turned on a moment
 *  ago reads as on. */
async function settledList(): Promise<string[]> {
  await writing;
  return approvedList();
}

/** Each graph with its fingerprint and whether this computer approved it. */
export async function checkApproval<T extends { graph: NodeGraph }>(graphs: readonly T[]): Promise<(T & { fingerprint: string; approved: boolean })[]> {
  const list = new Set(await settledList());
  return Promise.all(graphs.map(async (g) => {
    const fingerprint = await graphFingerprint(g.graph);
    return { ...g, fingerprint, approved: list.has(fingerprint) };
  }));
}

/** The graphs this computer approved — the ones that may run on their own. */
export async function approvedOnly<T extends { graph: NodeGraph }>(graphs: readonly T[]): Promise<T[]> {
  const checked = await checkApproval(graphs);
  return graphs.filter((_, i) => checked[i].approved);
}

/** Does the graph in this .node text run on its own here (once it's on)? */
export async function isTextApproved(source: string): Promise<boolean> {
  const fp = await textFingerprint(source);
  return fp !== null && (await settledList()).includes(fp);
}

/** Turned on here, in the canvas of the .node file at `path`: the graph this text holds
 *  runs on its own from now on — once the backend's native dialog is answered yes. One
 *  approved already (turned off and on again) isn't asked about. True when approved. */
export async function approveText(source: string, path: string): Promise<boolean> {
  let approved = false;
  await updateApproved(async (list) => {
    const fingerprint = await textFingerprint(source);
    if (!fingerprint) return null;
    if (list.includes(fingerprint)) { approved = true; return null; }
    const next = await invoke<string[] | null>("node_trust_approve", { path, fingerprint, lang: getLang() });
    approved = next !== null;
    return next;
  });
  return approved;
}

/** Per .node file: the approved graph the canvas's edits carry on from, while the last
 *  one didn't carry it (its write failed, or the file moved on before the backend read
 *  it) — `after` is the text that edit made, the base the canvas's next edit stands on.
 *  Only an edit on exactly that text falls back to it: a graph that came in from
 *  elsewhere since (a sync) has another base and stays off. */
const carriedFrom = new Map<string, { from: string; after: string }>();

/** The canvas at `path` writes `after` on top of `before` (the file's text its graph
 *  stands on — useGraphHistory's `base`): an approved graph stays approved. `written`
 *  says whether the file now holds `after`. Called as the write starts, so whatever reads
 *  the approvals next waits for this one; the backend is asked only once the write has
 *  settled — it reads the file and carries the approval only when the file holds `after`
 *  (trust.rs node_trust_edited). After a failed write the file still has the old graph,
 *  and it still runs; the next edit carries it on. The old fingerprint stays only while
 *  another .node file (a copy) has it. One that wasn't approved stays off (an edit here
 *  doesn't approve what came from elsewhere — turning it on does). */
export function graphEditedHere(path: string, before: string, after: string, written: Promise<boolean>): Promise<void> {
  // The other .node files as they are now: one with the old graph (a copy) keeps it.
  const others = [...vaultFileContents].filter(([p]) => p !== path && /\.node$/i.test(p) && !isConflictCopy(p));
  // Caught at once: a write that throws is one that didn't land, not an unhandled error.
  const landed = written.then((ok) => ok === true, () => false);
  return updateApproved(async (list) => {
    const [base, to] = await Promise.all([textFingerprint(before), textFingerprint(after)]);
    const pending = carriedFrom.get(path);
    const from = base && list.includes(base) ? base
      : pending && pending.after === before && list.includes(pending.from) ? pending.from
      : null;
    if (!from || !to || from === to) return null;
    await landed;
    let copy: string | null = null;
    for (const [p, text] of others) if ((await textFingerprint(text)) === from) { copy = p; break; }
    const next = await invoke<string[]>("node_trust_edited", { path, from, to, copy });
    if (next.includes(to)) carriedFrom.delete(path);
    else carriedFrom.set(path, { from, after });
    return next;
  });
}
