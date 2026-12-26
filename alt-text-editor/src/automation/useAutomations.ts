// ── Automations (.node files) ──
// Runs every enabled .node graph of the vault: on a note's save (a few seconds after
// the typing stops, so "status: d…" isn't judged half-typed), on the Schedule nodes'
// times, on ⌘P "Run automations on this note", and on "Run now" — on its own (a save,
// the schedule) only a graph this computer approved (nodeTrust.ts). What a run does is
// planned by nodeRun.ts; this hook only applies it — through the app's own write,
// rename, move (links follow, tabs follow) and Trash — keeps a short history with Undo
// for the canvas, and keeps the journal (automationJournal.ts) in the vault.
//
// Nothing applied here causes a save (the app writes programmatically), so a graph
// can't set itself off. Runs are queued one after another all the same.

import { useCallback, useEffect, useRef, useState } from "react";
import { exists, readTextFile } from "@tauri-apps/plugin-fs";
import { mkdir, vaultErrorText, writeTextFile } from "../vaultFs";
import { STORE_FILE, load } from "../settingsStore";
import { vaultFileContents, vaultContentsReady } from "../vaultFiles";
import { createdTimes, datesKnown, knownSinceTimes, lastChangeTimes } from "../noteDatesStore";
import { dayOf } from "../noteDates";
import { showToast } from "../toast";
import { ask } from "../dialogs";
import { t, tp } from "../i18n";
import { isConflictCopy, parseGraph, strParam, withoutTrash, type NodeGraph } from "./nodeGraph";
import { describeOps, onThisOs, trashName } from "./nodeLabels";
import { applyEditOps } from "./nodeEdits";
import { aiCopyName, splitForAi, withAiBlock } from "./nodeAi";
import { approvedOnly, checkApproval, mustAsk, notApprovedHere } from "./nodeTrust";
import { oneLine } from "../oneLine";
import {
  dueScheduleNodes, followEvent, isAutomationList, isNote, planIsEmpty, planRun, ranMinute, waitsForDates, type RunContext, type RunEvent, type RunPlan,
} from "./nodeRun";
import {
  AUTOMATION_JOURNAL, forgetInAutomationJournal, markDone, markRan, mergeAutomationJournals, parseAutomationJournal, redoInAutomationJournal,
  remapAutomationJournal, serializeAutomationJournal, type AutomationJournal,
} from "./automationJournal";

/** A save is judged this long after the last one of the same note. */
const SAVE_SETTLE_MS = 2000;
/** How often the schedule looks whether a Schedule node is due. */
const SCHEDULE_CHECK_MS = 60 * 1000;
/** The day the schedule ran before it was kept in the vault (one key per computer). */
const LEGACY_DAILY_KEY = "automationDaily";
const HISTORY = 20;

export interface MovedNote { from: string; to: string }

/** The changes one event (a save, a schedule check, a ⌘P pick) made so far without
 *  asking. Too many ask first (CONFIRM_CHANGES_OVER, nodeTrust.ts) — a graph without a
 *  filter would sweep the whole vault into one folder, one save of a list with many old
 *  ticks (the "Ticked links" source) would move them all — counted over all the graphs
 *  the event runs. */
interface ChangeBudget { unasked: number }

/** One note a run touched, for the history. `path`: where it is now (followed when it's
 *  moved later) — what a click opens. `what`: move — the folder (vault-relative); rename —
 *  the name before; edit — what changed; list — how many notes. */
export interface RunDetail { kind: "create" | "move" | "rename" | "edit" | "trash" | "ai" | "list"; path: string; what?: string }

export interface AutomationLogEntry {
  at: number;
  event: RunEvent["kind"];
  moved: number;
  listed: number;
  renamed: number;
  edited: number;
  trashed: number;
  /** Notes the AI answered for (a block below, or a copy). */
  ai?: number;
  /** Notes "Create note" made. */
  created?: number;
  /** Note by note, what it did — the history opens up to these. */
  details?: RunDetail[];
  error?: string;
  /** Puts back what the run did (moves, renames, text changes, the Trash); the notes
   *  whose change stayed, written in since. */
  undo?: () => Promise<string[]>;
  undone?: boolean;
}

export interface AutomationsOptions {
  vaultPath: string | null;
  /** Absolute templates folder — its notes are never handed on by a source. */
  templatesDir: string | null;
  /** Lands every pending autosave (the run reads and rewrites notes on disk). */
  flushSaves(): Promise<void>;
  /** Lands what the panes typed into `path` and haven't written yet. Unlike flushSaves it
   *  closes nothing — a table cell being typed in stays open, and the write that follows
   *  reaches it as a change from outside. */
  settleNote(path: string): Promise<void>;
  /** Moves notes into `toDir` the way the sidebar does; where each one landed. */
  moveNotes(paths: string[], toDir: string): Promise<MovedNote[]>;
  /** Renames a note the way the sidebar does (links follow); its new path, or null
   *  when the name is taken. `name` is without ".md". */
  renameNote(path: string, name: string): Promise<string | null>;
  /** Puts notes in the system Trash without asking; what brings them back, if anything.
   *  Throws when the Trash refused any of them — a `TrashRefused` names what went. */
  trashNotes(paths: string[]): Promise<(() => Promise<void>) | null>;
  /** Writes a note the app's way: disk, the vault map, open panes, the tree. */
  writeNote(path: string, content: string): Promise<void>;
  /** The AI as it's set now: whose it is (Claude, OpenAI) and its answer to `instruction`
   *  for `text` — throws when there's no key, it fails, or the answer was cut off. */
  aiNow(): { service: string; ask(instruction: string, text: string): Promise<string> };
}

/** trashNotes' Trash took some of the notes and refused the rest (a note Dropbox or an
 *  antivirus holds open: Windows' os error 32): the ones that went, and what brings
 *  those back — they're in the Trash, so they count and the run's Undo returns them. */
export class TrashRefused extends Error {
  readonly gone: string[];
  readonly restore: (() => Promise<void>) | null;
  constructor(message: string, gone: string[], restore: (() => Promise<void>) | null) {
    super(message);
    this.gone = gone;
    this.restore = restore;
  }
}

type UndoStep = () => Promise<string | void>;
/** A run's Undo steps, last first, as a stack. A step judges its note by what the ones
 *  after it put back: an edit's check reads the note with the AI answer under it taken
 *  out, a made note's with the edit in it undone, at the path the moves bring it back
 *  to. So one that throws (a write or the Trash refused: Windows' os error 32) stops
 *  there — going on, the edit under an answer that stayed was taken for "written in
 *  since" and dropped for good, and a retry of the answer alone said "Run undone". The
 *  notes left as they were (written in since), the error, and the steps still to undo
 *  in run order (the one that threw and those before it) — a second Undo resumes there. */
export async function undoSteps(steps: readonly UndoStep[]): Promise<{ kept: string[]; error: string | null; left: UndoStep[] }> {
  const kept: string[] = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    try { const note = await steps[i](); if (note) kept.push(note); }
    catch (err) { return { kept, error: errText(err), left: steps.slice(0, i + 1) }; }
  }
  return { kept, error: null, left: [] };
}

const nodeName = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.node$/i, "");
/** The automation's name in a dialog or a notice: one line, nothing invisible (as the
 *  backend's own dialogs show it) — a file from a shared vault named with line breaks
 *  or a right-to-left mark ("Tidy” moves 0 notes. Nothing is deleted.", blank lines
 *  after) can't pose as the dialog's own words above the real count. */
export const shownName = (path: string) => oneLine(nodeName(path));
const noteLabel = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** A step's error as said: a name Windows can't hold (a template's "con", one ending in a
 *  dot) in the UI's language, without the backend's "forbidden:" tag (vaultErrorText). */
const errText = vaultErrorText;
/** `p` after `from` became `to` (the note itself or anything inside the folder). */
const movedTo = (p: string, from: string, to: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);

/** The scan's copy of the vault follows a note the run moved, renamed or binned right
 *  away — the rescan lands later, and the next graph on the same save reads it first. */
function followInContents(from: string, to: string | null): void {
  const text = vaultFileContents.get(from);
  if (text === undefined) return;
  vaultFileContents.delete(from);
  if (to) vaultFileContents.set(to, text);
}

/** After an Undo: all of it is back, or which notes kept the run's change — typed in
 *  since, they aren't put back (the typing would go), and "undone" alone read as if the
 *  note was back while its next save ran the graph on it again. */
function sayUndone(kept: string[]): void {
  const notes = [...new Set(kept)];
  if (!notes.length) showToast(t("Run undone"), "success");
  else if (notes.length === 1) showToast(t("Undone, except the change in “{note}” — it was edited since", { note: notes[0] }), "info", 8000);
  else showToast(tp("Undone, except the changes in {n} note edited since|Undone, except the changes in {n} notes edited since", notes.length), "info", 8000);
}

/** Each .node file's graph as last parsed, by its text (null: not a graph). */
let parsed = new Map<string, { text: string; graph: NodeGraph | null }>();
const graphOf = (text: string): NodeGraph | null => {
  try { return parseGraph(text); } catch { return null; } // broken JSON: the canvas shows it, the runner leaves it alone
};

/** Every enabled graph of the vault (or every one, `withOff`), from the scan's copy of
 *  the .node files. A file is parsed again only once its text changes: this runs at
 *  start, every minute and on every save. */
export function vaultGraphs(withOff = false): { path: string; graph: NodeGraph }[] {
  const out: { path: string; graph: NodeGraph }[] = [];
  const next = new Map<string, { text: string; graph: NodeGraph | null }>();
  for (const [path, text] of vaultFileContents) {
    if (!/\.node$/i.test(path) || isConflictCopy(path)) continue;
    const was = parsed.get(path);
    const graph = was?.text === text ? was.graph : graphOf(text);
    next.set(path, { text, graph });
    if (graph && (graph.enabled || withOff) && graph.nodes.length) out.push({ path, graph });
  }
  parsed = next;
  return out;
}

/** What a run of `graph` would do, its Text filters' patterns run only when this computer
 *  approved it (RunContext.approved) — whatever asks: the canvas counts a graph from
 *  someone else's vault as soon as it's opened, Run now and ⌘P run one not approved. */
export async function planApproved(graph: NodeGraph, ctx: RunContext, event: RunEvent): Promise<RunPlan> {
  const [{ approved }] = await checkApproval([{ graph }]);
  return planRun(graph, { ...ctx, approved }, event);
}

/** "moved 2, renamed 1, changed 3" — what a run did, for the notice and the history. */
export function runSummary(e: Pick<AutomationLogEntry, "moved" | "listed" | "renamed" | "edited" | "trashed" | "ai" | "created">): string {
  const parts = [
    e.created && tp("created {n} note|created {n} notes", e.created),
    e.ai && tp("{n} AI suggestion|{n} AI suggestions", e.ai),
    e.moved && tp("moved {n} note|moved {n} notes", e.moved),
    e.renamed && tp("renamed {n} note|renamed {n} notes", e.renamed),
    e.edited && tp("changed {n} note|changed {n} notes", e.edited),
    e.trashed && tp("put {n} note in the {trash}|put {n} notes in the {trash}", e.trashed, { trash: trashName() }),
    e.listed && tp("{n} note in the list|{n} notes in the list", e.listed),
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : t("nothing to do");
}

/** What a run did, said of its one note — "“Meeting” → Archive", "“a” renamed to “b”" —
 *  or null when it touched more than one (lists aside). */
export function oneNote(details: readonly RunDetail[]): string | null {
  const touched = details.filter((d) => d.kind !== "list");
  if (!touched.length || touched.some((d) => d.path !== touched[0].path)) return null;
  const before = touched.find((d) => d.kind === "rename")?.what;
  const note = before ?? noteLabel(touched[0].path);
  const said = touched.map((d) => {
    switch (d.kind) {
      case "move": return `→ ${d.what}`;
      case "rename": return t("renamed to “{name}”", { name: noteLabel(d.path) });
      case "edit": return d.what ?? t("changed");
      case "create": return t("created");
      case "ai": return d.what === "copy" ? t("AI copy made") : t("AI answer added");
      case "trash": return onThisOs(t("put in the Trash"));
      default: return "";
    }
  }).filter(Boolean);
  return t("“{note}” {what}", { note, what: said.join(", ") });
}

export function useAutomations(options: AutomationsOptions) {
  const { vaultPath } = options;
  const [logs, setLogs] = useState<Record<string, AutomationLogEntry[]>>({});
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const saveTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // The callbacks change every App render; the timers fire later and want the latest.
  const optsRef = useRef(options);
  optsRef.current = options;
  const journalRef = useRef<AutomationJournal>({});

  const rel = (p: string) => {
    const root = optsRef.current.vaultPath ?? "";
    return p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
  };

  // ── The journal in the vault: read on open, merged with the disk's before each write ──
  const journalFile = () => (optsRef.current.vaultPath ? `${optsRef.current.vaultPath}/${AUTOMATION_JOURNAL}` : null);
  const readJournal = async (): Promise<AutomationJournal> => {
    const file = journalFile();
    if (!file) return {};
    try { return parseAutomationJournal(await readTextFile(file)); } catch { return {}; }
  };
  const syncJournal = async (change: (j: AutomationJournal) => AutomationJournal) => {
    const file = journalFile();
    if (!file) return;
    const next = change(mergeAutomationJournals(await readJournal(), journalRef.current));
    journalRef.current = next;
    try { await writeTextFile(file, serializeAutomationJournal(next)); }
    catch (e) { console.error("Automations: couldn't write the journal:", e); }
  };
  useEffect(() => {
    journalRef.current = {};
    if (vaultPath) void readJournal().then((j) => { journalRef.current = j; });
  }, [vaultPath]);

  /** A note or folder moved or renamed (by anyone): what was done to it stays done, and
   *  a renamed graph keeps its run history (and the Undo in it). */
  const notePathMoved = useCallback((from: string, to: string) => {
    const a = rel(from), b = rel(to);
    const j = journalRef.current;
    const touched = Object.keys(j).some((g) => g === a || g.startsWith(`${a}/`))
      || Object.values(j).some((g) => Object.values(g.done ?? {}).some((l) => l.some((p) => p === a || p.startsWith(`${a}/`))));
    if (touched) void syncJournal((jj) => remapAutomationJournal(jj, a, b));
    // A note a run touched opens where it is now.
    const follow = (e: AutomationLogEntry) => (e.details?.some((d) => movedTo(d.path, from, to) !== d.path)
      ? { ...e, details: e.details.map((d) => ({ ...d, path: movedTo(d.path, from, to) })) } : e);
    setLogs((prev) => {
      let changed = false;
      const next = Object.fromEntries(Object.entries(prev).map(([k, l]) => {
        const key = movedTo(k, from, to);
        const list = l.map(follow);
        if (key !== k || list.some((e, i) => e !== l[i])) changed = true;
        return [key, list];
      }));
      return changed ? next : prev;
    });
  }, []);

  /** Notes or folders deleted: a note made later under the same name is a new note —
   *  here and, through the journal's `gone`, on the other computer. Checked against the
   *  disk's journal too: the other computer may have done something to them. */
  const notePathsDeleted = useCallback((paths: string[]) => {
    const gone = paths.map(rel);
    void (async () => {
      if (!journalFile()) return;
      journalRef.current = mergeAutomationJournals(await readJournal(), journalRef.current);
      const touched = Object.values(journalRef.current)
        .some((g) => Object.values(g.done ?? {}).some((l) => l.some((p) => gone.some((d) => p === d || p.startsWith(`${d}/`)))));
      if (touched) await syncJournal((jj) => forgetInAutomationJournal(jj, gone));
    })();
  }, []);

  /** "Again" on a once-per-note block: it may do these notes once more. */
  const redoNotes = useCallback(async (graphPath: string, node: string, paths: string[]) => {
    await syncJournal((j) => redoInAutomationJournal(j, rel(graphPath), node, paths.map(rel)));
  }, []);

  // Change times come from the note-dates journal: the disk's are rewritten by every
  // sync and every save (see noteDates.ts).
  const context = (graphPath: string): RunContext => {
    const { vaultPath: root, templatesDir: tpl } = optsRef.current;
    const done = new Map<string, Set<string>>();
    for (const [node, notes] of Object.entries(journalRef.current[rel(graphPath)]?.done ?? {})) {
      done.set(node, new Set(notes.map((n) => `${root}/${n}`)));
    }
    return {
      vaultPath: root ?? "",
      contents: vaultFileContents,
      changedAt: lastChangeTimes(),
      createdAt: createdTimes(),
      knownSince: knownSinceTimes(),
      datesReady: datesKnown(),
      now: Date.now(),
      ignoreDirs: tpl ? [tpl] : [],
      templatesDir: tpl ?? undefined,
      done,
    };
  };

  const record = (path: string, entry: AutomationLogEntry) =>
    setLogs((prev) => ({ ...prev, [path]: [entry, ...(prev[path] ?? [])].slice(0, HISTORY) }));

  /** Apply one graph's plan: text changes, renames, moves, the Trash, then the list notes.
   *  Where the notes it moved or renamed are now (old path → new). `withoutTrash`: the
   *  run planned again without its To Trash blocks — what's done once the Trash is
   *  turned down. */
  const apply = async (path: string, planned: RunPlan, event: RunEvent, budget: ChangeBudget, withoutTrash?: () => Promise<RunPlan>): Promise<Map<string, string>> => {
    const o = optsRef.current;
    const name = shownName(path);
    let plan = planned;
    // A question turned down: the lists aren't written this run. They were planned as if
    // all of it happened — a list beside a Move lost the 25 notes still in place, and
    // their ticks; the next run writes them from what's there.
    let declined = false;
    if (plan.trash.length) {
      const ok = await ask(
        tp("“{name}” is about to put {n} note in the {trash}. Go ahead?|“{name}” is about to put {n} notes in the {trash}. Go ahead?", plan.trash.length, { name, trash: trashName() }),
        { title: t("Automation"), kind: "warning" },
      );
      // Turned down: its notes go through the rest of the run as if there were no Trash
      // block (moved, listed) — the Trash won over everything else in the plan, and a note
      // kept from it was left neither trashed nor moved, and off the list.
      if (!ok) {
        if (withoutTrash) plan = await withoutTrash();
        else { plan = { ...plan, trash: [] }; declined = true; }
      }
    }
    let { moves, renames, edits, creates } = plan;
    const { trash } = plan;
    let planDone = plan.done;
    const changes = moves.length + renames.length + edits.length + plan.creates.length;
    if (mustAsk(budget.unasked, changes)) {
      const before = budget.unasked;
      const ok = await ask(
        before
          ? tp("“{name}” is about to touch {n} more note — {total} in this run with the automations before it. Go ahead?|“{name}” is about to touch {n} more notes — {total} in this run with the automations before it. Go ahead?", changes, { name, total: before + changes })
          : tp("“{name}” is about to touch {n} note. Go ahead?|“{name}” is about to touch {n} notes. Go ahead?", changes, { name }),
        { title: t("Automation"), kind: "warning" },
      );
      // Said yes to: the count starts again. Turned down: the once-per-note actions didn't
      // happen, so they aren't done either — in the journal they'd never happen to those
      // notes again.
      if (ok) budget.unasked = 0;
      else { moves = []; renames = []; edits = []; creates = []; planDone = {}; declined = true; }
    } else budget.unasked += changes;
    await o.flushSaves();
    /** Each puts back a step; a step left alone (its note written in since) names it. */
    const undos: (() => Promise<string | void>)[] = [];
    /** Note by note, for the history and a notice that names the note. */
    const details: RunDetail[] = [];
    // A step that fails (a write refused, a name the disk won't take) is told about and
    // skipped: the rest of the run goes on, and what was done is journalled and undoable.
    const failed: string[] = [];
    /** Where each note is now — renames and moves change it as the run goes. */
    const now = new Map<string, string>();
    const at = (p: string) => now.get(p) ?? p;

    // New notes before anything else: the blocks after "Create note" fill them. One
    // that's on the disk by now (made since the plan) is left as it is.
    let created = 0;
    const notCreated = new Set<string>();
    for (const c of creates) {
      try {
        if (await exists(c.path)) continue;
        if (!(await exists(dirOf(c.path)))) await mkdir(dirOf(c.path), { recursive: true });
        await o.writeNote(c.path, c.content);
      } catch (err) {
        failed.push(`${noteLabel(c.path)}: ${errText(err)}`);
        notCreated.add(c.path);
        continue;
      }
      created++;
      details.push({ kind: "create", path: c.path });
      // Undo runs backwards: by then its text is back to the start — the note goes, to
      // the Trash, unless someone wrote in it since.
      undos.push(async () => {
        const disk = await readTextFile(c.path).catch(() => null);
        if (disk === c.content) await optsRef.current.trashNotes([c.path]);
        else if (disk !== null) return noteLabel(c.path);
      });
    }

    // Text first, on the notes' own paths. Applied to the disk's text: it may have
    // changed since the plan was made.
    let edited = 0;
    for (const e of edits) {
      // Its note couldn't be made: nothing to fill.
      if (notCreated.has(e.path)) continue;
      let current: string | null = null;
      try { current = await readTextFile(e.path); } catch { /* a note "Log a line" makes */ }
      // The note went since the plan (another graph moved it): not made anew empty.
      if (current === null && e.exists) continue;
      const base = current ?? "";
      const next = applyEditOps(base, e.ops);
      if (next === base) continue;
      try {
        if (current === null && !(await exists(dirOf(e.path)))) await mkdir(dirOf(e.path), { recursive: true });
        await o.writeNote(e.path, next);
      } catch (err) {
        failed.push(`${noteLabel(e.path)}: ${errText(err)}`);
        // Its once-per-note lines aren't in: a reminder (done under this note) or the
        // lines "Log a line" wrote here (done under the notes they're about).
        for (const n of e.nodes) {
          const notes = planDone[n];
          if (notes) planDone = { ...planDone, [n]: notes.includes(e.path) ? notes.filter((p) => p !== e.path) : [] };
        }
        continue;
      }
      edited++;
      details.push({ kind: "edit", path: e.path, what: describeOps(e.ops, base) });
      // Put back only if nobody touched the note since; a note the run made stays. Undo
      // runs backwards: by now the renames and moves are undone, the note is at its path.
      if (current !== null) undos.push(async () => {
        const disk = await readTextFile(e.path).catch(() => null);
        if (disk === next) await optsRef.current.writeNote(e.path, base);
        else if (disk !== null) return noteLabel(e.path);
      });
    }

    // The AI, note by note: the answer goes below the note or into a copy, never in place.
    let ai = 0;
    let aiFailed: string | null = null;
    const aiDone: Record<string, string[]> = {};
    let aiPlan = plan.ai;
    // One for the whole run: the notes go where the question said, whatever is picked meanwhile.
    const { service, ask: askAi } = o.aiNow();
    if (aiPlan.length) {
      const ok = await ask(
        tp("“{name}” is about to send {n} note to {service} — one paid request each. Go ahead?|“{name}” is about to send {n} notes to {service} — one paid request each. Go ahead?", aiPlan.length, { name, service }),
        { title: t("Automation"), kind: "warning" },
      );
      if (!ok) aiPlan = [];
    }
    if (aiPlan.length) showToast(tp("{name}: the AI is reading {n} note…|{name}: the AI is reading {n} notes…", aiPlan.length, { name }), "info");
    for (const job of aiPlan) {
      const current = await readTextFile(job.path).catch(() => null);
      if (current === null) continue;
      const { yaml, body } = splitForAi(current);
      if (!body.trim()) continue;
      let answer: string;
      try { answer = (await askAi(job.instruction, body)).trim(); }
      catch (e) { aiFailed = e instanceof Error ? e.message : String(e); break; }
      if (!answer) continue;
      try {
        if (job.mode === "copy") {
          const dir = dirOf(job.path);
          let copy = `${dir}/${aiCopyName(noteLabel(job.path))}.md`;
          for (let k = 2; await exists(copy); k++) copy = `${dir}/${aiCopyName(noteLabel(job.path))} ${k}.md`;
          await o.writeNote(copy, `${yaml}${answer}\n`);
          undos.push(async () => { await optsRef.current.trashNotes([copy]); });
          // The copy lands where the node's source looks: done too, or the next run sends
          // it to the AI again ("a (AI) (AI)", a paid request each).
          (aiDone[job.node] ??= []).push(copy);
          details.push({ kind: "ai", path: copy, what: "copy" });
        } else {
          // The answer took seconds: the typing since is put on the disk first, and the
          // block goes under the note as it is now — under the text read before the
          // request, the write wiped what was typed meanwhile. A note renamed or moved
          // meanwhile isn't made anew at its old path. Only this note's typing: flushing
          // every pane closed the table cell being typed in, at each answer of a batch.
          await o.settleNote(job.path);
          const latest = await readTextFile(job.path).catch(() => null);
          if (latest === null) { failed.push(`${noteLabel(job.path)}: ${t("it was moved or renamed while the AI was answering")}`); continue; }
          const next = withAiBlock(latest, answer);
          await o.writeNote(job.path, next);
          details.push({ kind: "ai", path: job.path });
          undos.push(async () => {
            const disk = await readTextFile(job.path).catch(() => null);
            if (disk === next) await optsRef.current.writeNote(job.path, latest);
            else if (disk !== null) return noteLabel(job.path);
          });
        }
      } catch (err) { failed.push(`${noteLabel(job.path)}: ${errText(err)}`); continue; }
      ai++;
      (aiDone[job.node] ??= []).push(job.path);
    }
    if (aiFailed) showToast(t("{name}: the AI stopped — {error}", { name, error: aiFailed }), "error");

    let renamed = 0;
    const notRenamed = new Set<string>();
    for (const r of renames) {
      if (notCreated.has(r.path)) continue;
      const to = await o.renameNote(r.path, r.name).catch((err) => { failed.push(`${noteLabel(r.path)}: ${errText(err)}`); return null; });
      if (!to) { notRenamed.add(r.path); continue; } // the name is taken: tried again next run
      now.set(r.path, to);
      followInContents(r.path, to);
      renamed++;
      // Under the path it had: resolved to where it ends up once the moves are done.
      details.push({ kind: "rename", path: r.path, what: noteLabel(r.path) });
      const oldName = noteLabel(r.path);
      // Undo runs backwards: the moves are back by now, so the note is where the rename put it.
      undos.push(async () => { await optsRef.current.renameNote(to, oldName); });
    }

    const moved: MovedNote[] = [];
    const byDir = new Map<string, string[]>();
    for (const m of moves) if (!notCreated.has(m.path)) byDir.set(m.toDir, [...(byDir.get(m.toDir) ?? []), at(m.path)]);
    const orig = new Map([...now].map(([a, b]) => [b, a]));
    for (const [dir, paths] of byDir) {
      try {
        if (!(await exists(dir))) await mkdir(dir, { recursive: true });
        // The latest move each time: the one before reloaded the tree it works from.
        for (const m of await o.moveNotes(paths, dir)) {
          moved.push(m);
          details.push({ kind: "move", path: m.to, what: rel(dir) || "/" });
          now.set(orig.get(m.from) ?? m.from, m.to);
          followInContents(m.from, m.to);
        }
      } catch (err) { failed.push(`${noteLabel(dir)}: ${errText(err)}`); }
    }
    if (moved.length) undos.push(async () => {
      const back = new Map<string, string[]>();
      for (const m of moved) back.set(dirOf(m.from), [...(back.get(dirOf(m.from)) ?? []), m.to]);
      for (const [dir, paths] of back) await optsRef.current.moveNotes(paths, dir);
    });

    let trashed = 0;
    let gone: string[] = [];
    if (trash.length) {
      const paths = trash.filter((x) => !notCreated.has(x.path)).map((x) => at(x.path));
      gone = paths;
      let restore: (() => Promise<void>) | null;
      try { restore = await o.trashNotes(paths); }
      catch (err) {
        failed.push(errText(err));
        // Refused halfway: what did go is in the Trash — counted, and back with Undo.
        gone = err instanceof TrashRefused ? err.gone : [];
        restore = err instanceof TrashRefused ? err.restore : null;
      }
      trashed = gone.length;
      for (const p of gone) { followInContents(p, null); details.push({ kind: "trash", path: p }); }
      if (restore) undos.push(restore);
    }

    // A note planned to leave that stayed — its move or rename failed (a file Dropbox held
    // open), the Trash refused it: the lists were planned without it, and wrote it off its
    // list with its tick. As after a No, they wait for the next run.
    const landed = new Set(moved.map((m) => m.from)), binned = new Set(gone);
    const stayed = moves.some((m) => !notCreated.has(m.path) && !landed.has(at(m.path)))
      || renames.some((r) => notRenamed.has(r.path))
      || trash.some((x) => !notCreated.has(x.path) && !binned.has(at(x.path)));
    let listed = 0;
    const refused: string[] = [];
    for (const list of declined || stayed ? [] : plan.lists) {
      let current: string | null = null;
      try { current = await readTextFile(list.path); } catch { /* not there yet */ }
      if (current === list.content) continue;
      // Someone's own note under that name: never written over (checked on the disk's
      // text too — it may have changed since the plan was made).
      if (list.blocked || (current !== null && !isAutomationList(current))) { refused.push(list.path); continue; }
      try {
        if (!(await exists(dirOf(list.path)))) await mkdir(dirOf(list.path), { recursive: true });
        await o.writeNote(list.path, list.content);
      } catch (err) { failed.push(`${noteLabel(list.path)}: ${errText(err)}`); continue; }
      listed += list.items.length;
      details.push({ kind: "list", path: list.path, what: tp("{n} note|{n} notes", list.items.length) });
      // What was there comes back with the rest of the run — the guard above can't tell
      // a list of links someone keeps by hand from one a node wrote.
      const before = current;
      if (before !== null) undos.push(async () => {
        const disk = await readTextFile(list.path).catch(() => null);
        if (disk === list.content) await optsRef.current.writeNote(list.path, before);
        else if (disk !== null) return noteLabel(list.path);
      });
    }
    if (refused.length) {
      showToast(t("{name}: “{note}” isn't a list this automation writes — left as it is", { name, note: noteLabel(refused[0]) }), "error");
    }

    // What the once-per-note actions did, under the notes' paths after the run. A note
    // that couldn't be made had none of it done.
    const renameNodes = new Set(renames.map((r) => r.node));
    const done = [
      ...Object.entries(planDone).map(([node, notes]): [string, string[]] =>
        [node, notes.filter((p) => !notCreated.has(p) && !(renameNodes.has(node) && notRenamed.has(p)))]),
      ...Object.entries(aiDone),
    ].filter(([, notes]) => notes.length);
    // Undo leaves these marked: undone on a save, a rename or a line would be done again
    // by the next save. "Again" on the block is how to have them redone.
    if (done.length) {
      const g = rel(path);
      await syncJournal((j) => done.reduce((acc, [node, notes]) => markDone(acc, g, node, notes.map((p) => rel(at(p)))), j));
    }

    if (failed.length) {
      console.error(`Automation ${path}: steps failed:`, failed);
      showToast(t("Automation “{name}” failed: {error}", { name, error: failed[0] }), "error");
    }

    // Once, from the notice or from the history: a second go moved notes that were back
    // already ("Move failed" for each). The history shows it as undone — found by the
    // entry, not the graph's path (the graph may have been renamed since) — once every
    // step is: a go that stops at a step (undoSteps) throws, and the next resumes there.
    let left: UndoStep[] = undos;
    // The notes left as they were over every go: told once all of it is back — a go
    // that threw said only its error, and the notes kept before it went unsaid.
    const keptAll: string[] = [];
    const undoAll: (() => Promise<string[]>) | undefined = undos.length ? async () => {
      const steps = left;
      if (!steps.length) return [];
      left = [];
      // Typing still waiting to be saved counts: a note someone wrote in isn't put back.
      try { await optsRef.current.flushSaves(); }
      catch (err) { left = steps; throw err; }
      const { kept, error, left: rest } = await undoSteps(steps);
      left = rest;
      keptAll.push(...kept);
      if (error !== null) throw new Error(error);
      setLogs((prev) => Object.fromEntries(Object.entries(prev).map(([k, l]) => [k, l.map((e) => (e.undo === undoAll ? { ...e, undone: true } : e))])));
      return keptAll;
    } : undefined;
    const counts = { moved: moved.length, listed, renamed, edited, trashed, ai, created };
    // Where each note ended up: a note changed and then renamed or moved opens there.
    for (const d of details) if (d.kind === "edit" || d.kind === "rename" || d.kind === "create" || (d.kind === "ai" && d.what !== "copy")) d.path = at(d.path);
    record(path, {
      at: Date.now(), event: event.kind, ...counts, details, undo: undoAll,
      error: aiFailed ?? (failed.length ? failed.join("; ")
        : refused.length ? refused.map((r) => t("“{note}” has your own text — it stays as it is", { note: noteLabel(r) })).join("; ") : undefined),
    });
    const acted = moved.length + renamed + edited + trashed + ai + created;
    // The notes coming back say it themselves; one left as it is (typed in since) is told.
    const undoAction = undoAll ? {
      label: t("Undo"),
      run: () => void undoAll().then(
        (kept) => { if (kept.length) sayUndone(kept); },
        (err) => showToast(t("Couldn't undo: {error}", { error: errText(err) }), "error"),
      ),
    } : undefined;
    // One note touched: the notice names it and says what — "“Meeting” → Archive", as
    // Finder and Gmail do; "moved 1 note" left Undo to be pressed blind.
    const one = oneNote(details);
    if (acted && one) {
      showToast(t("{name}: {what}", { name, what: one }), "success", 8000, undoAction);
    } else if (acted) {
      showToast(t("{name}: {what}", { name, what: runSummary(counts) }), "success", 8000, undoAction);
    } else if ((event.kind === "manual" || event.kind === "command") && listed > 0) {
      // "Run now" wrote a list: say so — "nothing to do" read as if it hadn't.
      showToast(t("{name}: {what}", { name, what: runSummary(counts) }), "success", 8000, undoAction);
    } else if ((event.kind === "manual" || event.kind === "command") && !refused.length && !failed.length) {
      showToast(t("{name}: {what}", { name, what: runSummary(counts) }), "info");
    }
    return now;
  };

  /** Queue a run of every enabled graph this computer approved (or just `only`) for
   *  `event`. Runs of one event share `budget`. */
  const run = useCallback((event: RunEvent, only?: { path: string; graph: NodeGraph }, budget: ChangeBudget = { unasked: 0 }) => {
    const job = queueRef.current.then(async () => {
      if (!optsRef.current.vaultPath) return;
      // Right after the start the vault is still being read: a run then judged part of
      // it (notes taken for orphans, lists cut short). It waits for the scan.
      for (let i = 0; i < 120 && !vaultContentsReady(); i++) await sleep(500);
      const graphs = only ? [only] : await approvedOnly(vaultGraphs());
      if (!graphs.length) return;
      // What the other computer did since (synced in): its once-per-note actions aren't
      // done here again.
      journalRef.current = mergeAutomationJournals(await readJournal(), journalRef.current);
      let ev = event;
      for (const { path, graph } of graphs) {
        try {
          const plan = await planApproved(graph, context(path), ev);
          // Run by hand, not approved here: its patterns didn't run — said, or "nothing to
          // do" read as if no note matched.
          if (plan.held.length && (ev.kind === "manual" || ev.kind === "command")) {
            showToast(t("{name}: the Text block's pattern runs once the automation is on for this computer — no note got past it", { name: shownName(path) }), "info", 8000);
          }
          if (plan.waiting.length && (ev.kind === "manual" || ev.kind === "command")) {
            showToast(t("{name}: the note dates aren't read yet — no note got past the blocks that go by dates; run it again in a moment", { name: shownName(path) }), "info", 8000);
          }
          // Asked for (Run now, ⌘P): applied even when empty — its notice says so.
          const at = ev;
          const replan = async () => planRun(withoutTrash(graph), { ...context(path), approved: (await checkApproval([{ graph }]))[0].approved }, at);
          if (ev.kind === "manual" || ev.kind === "command" || !planIsEmpty(plan)) ev = followEvent(ev, await apply(path, plan, ev, budget, replan));
        } catch (e) {
          console.error(`Automation ${path} failed:`, e);
          record(path, { at: Date.now(), event: event.kind, moved: 0, listed: 0, renamed: 0, edited: 0, trashed: 0, error: String(e) });
          showToast(t("Automation “{name}” failed: {error}", { name: shownName(path), error: errText(e) }), "error");
        }
      }
    });
    queueRef.current = job.catch(() => {});
    return job;
  }, []); // context/apply read everything through optsRef

  /** A note was saved or changed by the app (kanban card moved): judged once it settles. */
  const noteChanged = useCallback((path: string) => {
    if (!isNote(path)) return;
    const timers = saveTimersRef.current;
    const prev = timers.get(path);
    if (prev) clearTimeout(prev);
    timers.set(path, setTimeout(() => {
      timers.delete(path);
      void run({ kind: "save", path });
    }, SAVE_SETTLE_MS));
  }, [run]);

  /** Notes changed by one gesture (a bulk fill on the board): judged as a card move is,
   *  but as one event's worth of asking — a fill that would move 30 notes asks first, as
   *  a save whose graphs would. */
  const notesChanged = useCallback((paths: string[]) => {
    const notes = paths.filter(isNote);
    if (!notes.length) return;
    const timers = saveTimersRef.current;
    for (const p of notes) {
      const prev = timers.get(p);
      if (prev) { clearTimeout(prev); timers.delete(p); }
    }
    // Under a key no note has, so a vault switch drops it with the rest.
    const key = `\0batch:${Date.now()}:${notes[0]}`;
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      const budget = { unasked: 0 };
      for (const p of notes) void run({ kind: "save", path: p }, undefined, budget);
    }, SAVE_SETTLE_MS));
  }, [run]);

  /** The automations with a Command source — each is an entry of its own in ⌘P, by name,
   *  so it's clear what runs. Off ones too: "Off" means it doesn't run on its own, and
   *  ⌘P is asking, like Run now. */
  const commandGraphs = useCallback(() =>
    vaultGraphs(true).filter((g) => g.graph.nodes.some((n) => n.kind === "command")).map((g) => ({ path: g.path, name: nodeName(g.path) })), []);

  /** ⌘P: the automation `graphPath` (or every one with a Command source) on the note. */
  const runCommand = useCallback((path: string, graphPath?: string) => {
    const graphs = vaultGraphs(true).filter((g) => g.graph.nodes.some((n) => n.kind === "command") && (!graphPath || g.path === graphPath));
    if (!graphs.length) {
      showToast(onThisOs(t("No automation starts on this command — add a “From ⌘P” block to one")), "info");
      return Promise.resolve();
    }
    const budget = { unasked: 0 };
    return Promise.all(graphs.map((g) => run({ kind: "command", path }, g, budget)));
  }, [run]);

  /** What a run of `graph` would do right now — the canvas's counts and preview. */
  const preview = useCallback(async (graph: NodeGraph, path: string): Promise<RunPlan> =>
    planApproved(graph, context(path), { kind: "manual" }), []);

  const runNow = useCallback((path: string, graph: NodeGraph) => run({ kind: "manual" }, { path, graph }), [run]);

  /** Undo a run from the history (the canvas). */
  const undoRun = useCallback(async (path: string, at: number) => {
    const entry = (logs[path] ?? []).find((e) => e.at === at);
    if (!entry?.undo || entry.undone) return;
    try {
      sayUndone(await entry.undo()); // marks the entry undone itself
    } catch (e) {
      showToast(t("Couldn't undo: {error}", { error: errText(e) }), "error");
    }
  }, [logs]);

  // The schedule: every minute, the Schedule nodes whose time has come and that haven't
  // run today — today as the vault's journal has it, so a second computer syncing the
  // vault doesn't run them again.
  useEffect(() => {
    if (!vaultPath) return;
    let active = true;
    let legacyDay: string | null | undefined;
    /** Graphs that are on but not approved here, said once each (by fingerprint). */
    const told = new Set<string>();
    const check = async () => {
      if (!active || !vaultContentsReady()) return;
      try {
        if (legacyDay === undefined) {
          // Before the journal, the day was kept per computer: on the day of the update
          // a graph that ran already doesn't run again.
          const store = await load(STORE_FILE);
          legacyDay = (((await store.get(LEGACY_DAILY_KEY)) ?? {}) as Record<string, string>)[vaultPath] ?? null;
        }
        const nowDate = new Date();
        const today = dayOf(nowDate.getTime());
        const checked = await checkApproval(vaultGraphs());
        // On, but not approved here (made or changed elsewhere, or before approvals were
        // kept): they don't run on their own — said once (a vault just opened, a graph
        // synced in), so "why didn't it run" has an answer. Not of one started only from
        // ⌘P: it never runs on its own anyway, and ⌘P runs it as it is.
        const fresh = notApprovedHere(checked).filter((g) => !told.has(g.fingerprint));
        for (const g of fresh) told.add(g.fingerprint);
        if (fresh.length && active) {
          showToast(fresh.length === 1
            ? t("“{name}” isn't on for this computer yet — it won't run on its own until you open it and turn it on.", { name: shownName(fresh[0].path) })
            : tp("{n} automation isn't on for this computer yet — it won't run on its own until you open it and turn it on: {names}.|{n} automations aren't on for this computer yet — they won't run on their own until you open each one and turn it on: {names}.",
              fresh.length, { names: fresh.map((g) => shownName(g.path)).join(", ") }),
          "info", 12000);
        }
        const graphs = checked.filter((g) => g.approved);
        const dueIn = (g: { path: string; graph: NodeGraph }) => {
          const j = journalRef.current[rel(g.path)];
          return dueScheduleNodes(g.graph, j?.ran, nowDate, j?.ranTime);
        };
        if (!graphs.some((g) => dueIn(g).length)) return;
        // Something looks due: the disk's journal may say another computer did it.
        journalRef.current = mergeAutomationJournals(await readJournal(), journalRef.current);
        // One check is one event: its graphs share the "more than 20 changes" count.
        const budget = { unasked: 0 };
        for (const g of graphs) {
          if (!active) return;
          const key = rel(g.path);
          let due = dueIn(g);
          if (legacyDay === today) due = due.filter((id) => strParam(g.graph.nodes.find((n) => n.id === id)?.params.time).trim() !== "");
          // A schedule whose Date blocks would hand nothing on while the dates aren't read
          // waits for them (a minute on), rather than spend today's run on nothing — just
          // that one: another, into Create note alone, makes today's note meanwhile.
          if (!datesKnown()) due = due.filter((id) => !waitsForDates(g.graph, id));
          if (!due.length) continue;
          // The day, and the minute it ran — not the time it was set for: run late (the app
          // was closed, the dates took long), then set to a time between, it ran a second
          // time at once. Moved later than that today, it runs again (dueScheduleNodes).
          await syncJournal((j) => due.reduce((acc, id) => markRan(acc, key, id, today, ranMinute(g.graph, id, nowDate)), j));
          await run({ kind: "daily", due }, { path: g.path, graph: g.graph }, budget);
        }
      } catch (e) { console.error("Automation schedule check failed:", e); }
    };
    const first = setTimeout(() => void check(), 3000);
    const every = setInterval(() => void check(), SCHEDULE_CHECK_MS);
    return () => { active = false; clearTimeout(first); clearInterval(every); };
  }, [vaultPath, run]);

  // A vault switch drops the pending saves of the old one.
  useEffect(() => () => {
    for (const timer of saveTimersRef.current.values()) clearTimeout(timer);
    saveTimersRef.current.clear();
  }, [vaultPath]);

  return { noteChanged, notesChanged, notePathMoved, notePathsDeleted, preview, runNow, runCommand, commandGraphs, undoRun, redoNotes, logs };
}

export type AutomationsHandle = ReturnType<typeof useAutomations>;
