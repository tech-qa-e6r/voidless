// ── What the assistant proposes, as a card ──
// One card a change: what it is, shown the way the person will meet it (a board's columns,
// an automation in words, a note's text, the lines a change takes away), and the button that
// does it. Nothing is written before that button; after it the card takes it back.

import { useMemo, useState, type ReactNode } from "react";
import { AiDiffView } from "./AiDiffView";
import { alarmWords, findAlarmTokens } from "./alarms";
import type { Applied } from "./ai/applyChange";
import { diffLines, type Hunk } from "./ai/lineDiff";
import type { AiChange, ProposalDesk } from "./ai/proposals";
import { AiLink } from "./AiAnswer";
import { kindTitle, portLabel } from "./automation/nodeLabels";
import { NODE_KINDS, parseGraph, topoOrder, type GraphNode, type NodeGraph } from "./automation/nodeGraph";
import { nodeSummary } from "./automation/NodeFields";
import { parseBase } from "./base/parseBase";
import { foldPath } from "./vaultPath";
import { parseFmFields } from "./editorUtils";
import { parseHabits } from "./habits/habitsData";
import { IconDatabase, IconFile, IconFolder, IconHabits, IconNodes } from "./icons";
import { t, tp } from "./i18n";
import { templateChoices } from "./templateFields";

export interface CardStatus {
  /** old: a newer card stands for this one. */
  state: "open" | "busy" | "applied" | "old";
  error?: string;
  /** Absolute path of what it made or changed. */
  path?: string;
  undo?: Applied["undo"];
  /** How many renames and moves the window had heard of when it was applied. */
  since?: number;
}

const nameOf = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1).replace(/\.(md|base|node|habits)$/i, "");
const folderOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");
const kindOf = (rel: string) => /\.(base|node|habits)$/i.exec(rel)?.[1].toLowerCase() ?? "md";

function iconFor(change: AiChange): ReactNode {
  if (change.kind === "move" || change.kind === "folderFields") return <IconFolder />;
  const path = "path" in change ? change.path : "";
  const kind = kindOf(path);
  return kind === "base" ? <IconDatabase /> : kind === "node" ? <IconNodes /> : kind === "habits" ? <IconHabits /> : <IconFile />;
}

function titleFor(change: Exclude<AiChange, { kind: "text" }>): string {
  switch (change.kind) {
    case "create": {
      const kind = kindOf(change.path);
      if (kind === "base") return parseBase(change.content).defaultView === "cards" ? t("New board") : t("New table");
      return kind === "node" ? t("New automation") : kind === "habits" ? t("New habit tracker") : t("New note");
    }
    case "edit": return t("Change");
    case "fields": return t("Set in YAML");
    case "move": return t("Move");
    case "rename": return t("Rename");
    case "folderFields": return t("Fields of new notes");
  }
}

/** Lines of a change around what differs, one line of what stays on each side. */
interface DiffRow { mark: " " | "-" | "+" | "…"; text: string }
export function diffRows(hunks: Hunk[]): DiffRow[] {
  const rows: DiffRow[] = [];
  hunks.forEach((h, i) => {
    if (h.kind === "change") {
      for (const l of h.original) rows.push({ mark: "-", text: l });
      for (const l of h.suggested) rows.push({ mark: "+", text: l });
      return;
    }
    const first = i > 0, last = i < hunks.length - 1;
    const keep = (first ? 1 : 0) + (last ? 1 : 0);
    if (h.original.length <= keep + 1) { for (const l of h.original) rows.push({ mark: " ", text: l }); return; }
    if (first) rows.push({ mark: " ", text: h.original[0] });
    rows.push({ mark: "…", text: "" });
    if (last) rows.push({ mark: " ", text: h.original[h.original.length - 1] });
  });
  // What stays before the first change and after the last one says nothing, nor does a
  // blank line there.
  const idle = (r: DiffRow | undefined) => !!r && (r.mark === "…" || (r.mark !== "-" && !r.text.trim()));
  while (idle(rows[0])) rows.shift();
  while (idle(rows[rows.length - 1])) rows.pop();
  return rows;
}

/** A text as the note will show it: a reminder in words ("⏰ tomorrow 10:00"), not its token. */
export function readable(text: string, now: Date = new Date()): string {
  let out = "", at = 0;
  for (const tok of findAlarmTokens(text, now)) {
    out += `${text.slice(at, tok.index)}⏰ ${alarmWords(tok.spec, now)}`;
    at = tok.index + tok.raw.length;
  }
  return out + text.slice(at);
}

/** The rows' texts, readable — but for two sides that would read the same (a reminder that
 *  only lasts longer): those as they're written. */
export function rowTexts(rows: DiffRow[], now: Date = new Date()): string[] {
  const words = rows.map((r) => readable(r.text, now));
  return rows.map((r, i) => (rows.some((o, j) => o.mark !== r.mark && o.text !== r.text && words[j] === words[i]) ? r.text : words[i]));
}

/** More of a change than this isn't read at a glance: it's looked through before it's taken. */
const GLANCE_ROWS = 16;
const PREVIEW_LINES = 9;

/** True for a change whose card can't show all it takes away — it goes through the review.
 *  Notes only: a board, an automation or a tracker is taken whole or not at all — some of
 *  the lines without the others would be a file that doesn't open. */
export function needsReview(change: AiChange): boolean {
  if (change.kind !== "edit" || kindOf(change.path) !== "md") return false;
  const rows = diffRows(diffLines(change.before, change.after));
  return rows.length > GLANCE_ROWS && rows.some((r) => r.mark === "-");
}

const Pill = ({ children, mark }: { children: ReactNode; mark?: "+" | "-" }) => (
  <span className={`ai-pill${mark === "+" ? " is-new" : mark === "-" ? " is-old" : ""}`}>{mark === "+" ? "+ " : mark === "-" ? "− " : ""}{children}</span>
);

/** What a new text of a tracker does to it: its habits, and how many days get a tick or
 *  lose one. `before` empty — a new tracker. Pure — see tests. */
export function habitsChange(before: string, after: string): { habits: { name: string; mark?: "+" | "-" }[]; ticked: number; unticked: number } {
  const [was, now] = [parseHabits(before), parseHabits(after)];
  const ticks = (data: typeof was) => new Set(Object.entries(data.checks).flatMap(([month, by]) =>
    Object.entries(by).flatMap(([id, days]) => days.map((day) => `${month}:${id}:${day}`))));
  const [had, has] = [ticks(was), ticks(now)];
  const old = (id: number, name: string) => was.habits.some((h) => h.id === id && h.name === name);
  return {
    habits: [
      ...now.habits.map((h) => ({ name: h.name, mark: !before.trim() || old(h.id, h.name) ? undefined : "+" as const })),
      ...was.habits.filter((h) => !now.habits.some((x) => x.id === h.id && x.name === h.name)).map((h) => ({ name: h.name, mark: "-" as const })),
    ],
    ticked: [...has].filter((x) => !had.has(x)).length,
    unticked: [...had].filter((x) => !has.has(x)).length,
  };
}

function TrackerPreview({ before, after }: { before: string; after: string }) {
  const change = useMemo(() => { try { return habitsChange(before, after); } catch { return null; } }, [before, after]);
  if (!change) return null; // checked before it became a card
  const { habits, ticked, unticked } = change;
  return (
    <>
      <div className="ai-pills">{habits.map((h, i) => <Pill key={i} mark={h.mark}>{h.name}</Pill>)}</div>
      {ticked > 0 && <div className="ai-card-line">{tp("{n} day ticked|{n} days ticked", ticked)}</div>}
      {unticked > 0 && <div className="ai-card-line is-old">{tp("{n} tick taken off|{n} ticks taken off", unticked)}</div>}
    </>
  );
}

function NotePreview({ content }: { content: string }) {
  const [all, setAll] = useState(false);
  const { fields, body } = useMemo(() => {
    const note = parseFmFields(content);
    return { fields: note.fields, body: note.body.trim() };
  }, [content]);
  const lines = body.split("\n");
  const cut = !all && lines.length > PREVIEW_LINES + 2;
  return (
    <>
      {fields.length > 0 && <div className="ai-pills">{fields.map((f) => <Pill key={f.key}>{f.key}: {f.value || "—"}</Pill>)}</div>}
      {body && <pre className="ai-card-text">{readable(cut ? lines.slice(0, PREVIEW_LINES).join("\n") : body)}</pre>}
      {cut && <div className="ai-more"><AiLink onClick={() => setAll(true)}>{tp("Show {n} more line|Show {n} more lines", lines.length - PREVIEW_LINES)}</AiLink></div>}
    </>
  );
}

type FolderFields = Extract<AiChange, { kind: "folderFields" }>["fields"];

/** A folder's fields: a name and its value, or the choices it offers. */
function FieldRows({ fields }: { fields: FolderFields }) {
  return (
    <div className="ai-fields">
      {fields.map((f) => {
        const options = templateChoices(f.value);
        return <div key={f.key}><b>{f.key}</b>{options.length ? options.map((o) => <Pill key={o}>{o}</Pill>) : <span>{f.value || "—"}</span>}</div>;
      })}
    </div>
  );
}

function BoardPreview({ content, desk, fields = [] }: { content: string; desk: ProposalDesk | null; fields?: FolderFields }) {
  const base = parseBase(content);
  const folder = base.folder === "." ? "" : base.folder;
  const cards = base.defaultView === "cards" && base.groupBy;
  const columns = cards ? (base.groupOrder?.length ? base.groupOrder : desk?.choices(folder, base.groupBy!) ?? []) : base.columns ?? [];
  const others = fields.filter((f) => f.key !== base.groupBy);
  return (
    <>
      <div className="ai-card-line">
        {folder ? t("Notes of “{folder}”", { folder }) : t("Notes of the whole vault")}
        {cards ? ` · ${t("columns by {field}", { field: base.groupBy! })}` : ""}
      </div>
      {columns.length > 0 && <div className="ai-columns">{columns.map((c) => <span key={c} className={cards ? "ai-column" : "ai-pill"}>{c}</span>)}</div>}
      {others.length > 0 && <FieldRows fields={others} />}
    </>
  );
}

/** What a new text of an automation does to it: the blocks that are new, set otherwise or
 *  linked otherwise (ids), and those it takes out or changes, as they were. Pure — see tests. */
export function graphChange(before: NodeGraph, after: NodeGraph): { fresh: Set<string>; gone: GraphNode[] } {
  const set = (n: GraphNode) => JSON.stringify([n.kind, Object.entries(n.params).sort(([a], [b]) => (a < b ? -1 : 1))]);
  const ways = (g: NodeGraph, id: string) => g.links.filter((l) => l.to === id).map((l) => `${l.from}:${l.port}`).sort().join();
  const same = (a: GraphNode, b: GraphNode | undefined) => !!b && set(a) === set(b);
  const was = (id: string) => before.nodes.find((x) => x.id === id);
  return {
    fresh: new Set(after.nodes.filter((n) => !same(n, was(n.id)) || ways(after, n.id) !== ways(before, n.id)).map((n) => n.id)),
    gone: before.nodes.filter((n) => !same(n, after.nodes.find((x) => x.id === n.id))),
  };
}

function AutomationPreview({ content, before }: { content: string; before?: string }) {
  const parsed = useMemo(() => {
    try {
      const now = parseGraph(content);
      return { graph: now, change: before === undefined ? null : graphChange(parseGraph(before), now) };
    } catch { return null; } // checked before it became a card
  }, [content, before]);
  if (!parsed) return null;
  const { graph, change } = parsed;
  const order = topoOrder(graph);
  return (
    <>
      <div className="ai-steps">
        {order.map((n, i) => {
          const from = graph.links.filter((l) => l.to === n.id);
          const prev = order[i - 1];
          // One arrow from the block right above says it; any other way in is named.
          const straight = from.length === 1 && prev && from[0].from === prev.id;
          const port = (p: string) => (p === "out" ? "" : portLabel(p as "yes" | "no"));
          const way = straight ? `↓ ${port(from[0].port)}`
            : from.map((l) => `↳ ${[kindTitle(graph.nodes.find((x) => x.id === l.from)!.kind), port(l.port)].filter(Boolean).join(": ")}`).join("   ");
          const said = nodeSummary(n);
          return (
            <div key={n.id}>
              {way.trim() && <div className="ai-step-way">{way}</div>}
              <div className={`ai-step ai-step--${NODE_KINDS[n.kind].category}${change?.fresh.has(n.id) ? " is-new" : ""}`}>
                <b>{change?.fresh.has(n.id) && "+ "}{kindTitle(n.kind)}</b>{said && <span>{said}</span>}
              </div>
            </div>
          );
        })}
        {change?.gone.map((n) => <div key={n.id} className="ai-step is-old"><b>− {kindTitle(n.kind)}</b><span>{nodeSummary(n)}</span></div>)}
      </div>
      <div className="ai-card-line">{t("Switched off until you turn it on.")}</div>
    </>
  );
}

const NAMES_SHOWN = 6;
function Names({ paths }: { paths: string[] }) {
  return (
    <div className="ai-names">
      {paths.slice(0, NAMES_SHOWN).map((p) => <div key={p} title={p}>{nameOf(p)}</div>)}
      {paths.length > NAMES_SHOWN && <div className="ai-names-more">{t("and {n} more", { n: paths.length - NAMES_SHOWN })}</div>}
    </div>
  );
}

/** Boards over a folder grouped by one of these fields: the change is their columns. */
function boardsWith(desk: ProposalDesk | null, folder: string, fields: FolderFields): string[] {
  return [...(desk?.vault.files ?? [])].flatMap(([path, text]) => {
    if (!/\.base$/i.test(path)) return [];
    const base = parseBase(text);
    return foldPath(base.folder === "." ? "" : base.folder) === foldPath(folder) && fields.some((f) => f.key === base.groupBy) ? [nameOf(path)] : [];
  });
}

function Preview({ change, desk, fields }: { change: Exclude<AiChange, { kind: "text" }>; desk: ProposalDesk | null; fields?: FolderFields }) {
  switch (change.kind) {
    case "create":
    case "edit": {
      const kind = kindOf(change.path);
      const now = change.kind === "create" ? change.content : change.after;
      if (kind === "node") return <AutomationPreview content={now} before={change.kind === "edit" ? change.before : undefined} />;
      if (kind === "habits") return <TrackerPreview before={change.kind === "edit" ? change.before : ""} after={now} />;
      if (change.kind === "create") return kind === "base" ? <BoardPreview content={now} desk={desk} fields={fields} /> : <NotePreview content={now} />;
      const rows = diffRows(diffLines(change.before, change.after));
      const texts = rowTexts(rows);
      const shown = needsReview(change) ? rows.slice(0, PREVIEW_LINES) : rows;
      return (
        <div className="ai-diff">
          {shown.map((r, i) => <div key={i} className={r.mark === "-" ? "is-old" : r.mark === "+" ? "is-new" : undefined}>{r.mark === "…" ? "…" : `${r.mark} ${texts[i]}`}</div>)}
          {shown.length < rows.length && <div>{tp("{n} more line|{n} more lines", rows.length - shown.length)}</div>}
        </div>
      );
    }
    case "fields":
      return (
        <>
          <div className="ai-pills">{change.fields.map((f) => <Pill key={f.key}>{f.key}: {f.value || "—"}</Pill>)}</div>
          {change.paths.length > 1 && <Names paths={change.paths} />}
        </>
      );
    case "move": return <Names paths={change.paths} />;
    case "rename": return null;
    case "folderFields": {
      const boards = boardsWith(desk, change.folder, change.fields);
      return (
        <>
          <FieldRows fields={change.fields} />
          {boards.length > 0 && <div className="ai-card-line">{t("Columns of the board {names}", { names: boards.map((b) => `“${b}”`).join(", ") })}</div>}
        </>
      );
    }
  }
}

function nameFor(change: Exclude<AiChange, { kind: "text" }>): { name: string; where: string } {
  switch (change.kind) {
    case "create":
    case "edit": return { name: nameOf(change.path), where: folderOf(change.path) };
    case "rename": return { name: `${nameOf(change.path)} → ${nameOf(change.to)}`, where: folderOf(change.path) };
    case "move": return { name: `→ ${change.folder || t("the top of the vault")}`, where: tp("{n} file|{n} files", change.paths.length) };
    case "fields": return { name: change.paths.length === 1 ? nameOf(change.paths[0]) : tp("{n} note|{n} notes", change.paths.length), where: "" };
    case "folderFields": return { name: change.folder || t("the whole vault"), where: "" };
  }
}

interface Props {
  change: Exclude<AiChange, { kind: "text" }>;
  status: CardStatus;
  /** The answer is still being written: the card may change yet. */
  waiting: boolean;
  /** The only thing to press here; one of several is quieter than "Apply all". */
  main: boolean;
  /** A board's folder fields, applied with it. */
  fields?: AiChange;
  desk: ProposalDesk | null;
  /** `change`: with the parts picked in the review. */
  onApply: (change?: AiChange) => void;
  onUndo: () => void;
  onOpen: () => void;
}

export function AiProposalCard({ change, status, waiting, main, fields, desk, onApply, onUndo, onOpen }: Props) {
  const [review, setReview] = useState(false);
  const { name, where } = nameFor(change);
  const long = useMemo(() => needsReview(change), [change]);
  const { state } = status;
  return (
    <div className={`ai-card is-${state}`}>
      <div className="ai-card-head">
        <span className="ai-card-icon">{iconFor(change)}</span>
        <span className="ai-card-title">{titleFor(change)}</span>
        <b title={"path" in change ? change.path : undefined}>{name}</b>
        {where && <span className="ai-card-where">{where}</span>}
      </div>
      {state !== "old" && <div className="ai-card-body"><Preview change={change} desk={desk} fields={fields?.kind === "folderFields" ? fields.fields : undefined} /></div>}
      {status.error && <div className="ai-error">{status.error}</div>}
      <div className="ai-card-foot">
        {state === "old" ? <span className="ai-card-said">{t("A newer version is below")}</span>
          : state === "applied" ? (
            <>
              <span className="ai-card-said is-done">✓ {t("Applied")}</span>
              {status.path && <button className="ai-btn" onClick={onOpen}>{t("Open")}</button>}
              <button className="ai-btn ai-btn--quiet" onClick={onUndo}>{t("Undo")}</button>
            </>
          ) : (
            <button className={`ai-btn${main ? " ai-btn--primary" : ""}`} disabled={waiting || state === "busy"} onClick={() => (long ? setReview(true) : onApply())}>
              {long ? t("Show diff…") : t("Apply")}
            </button>
          )}
      </div>
      {review && change.kind === "edit" && (
        <AiDiffView
          original={change.before}
          suggested={change.after}
          onApply={(after) => { setReview(false); onApply({ ...change, after }); }}
          onClose={() => setReview(false)}
        />
      )}
    </div>
  );
}

// ── A text for the note ──

interface TextProps {
  text: string;
  /** What it was asked with ("Improve · Shorten"), else that it's a text for the note. */
  title: string;
  /** The text it can stand in for; null — it can only be added. */
  original: string | null;
  running: boolean;
  /** It broke off: it can be added or copied, not take the place of a whole text. */
  partial: boolean;
  status: CardStatus;
  /** Where it would go: the note's name; null — no note is on screen. */
  into: string | null;
  onInsert: () => void;
  onReplace: (text: string) => void;
}

export function AiTextCard({ text, title, original, running, partial, status, into, onInsert, onReplace }: TextProps) {
  const [review, setReview] = useState(false);
  const [copied, setCopied] = useState(false);
  const canReplace = original !== null && !partial;
  const done = status.state === "applied";
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }); };
  return (
    <div className={`ai-card is-${status.state}`}>
      <div className="ai-card-head">
        <span className="ai-card-icon">✨</span>
        <b>{title}</b>
        {into && <span className="ai-card-where">{into}</span>}
      </div>
      <pre className="ai-card-text ai-card-text--whole">{readable(text)}{running && <span className="ai-caret">▍</span>}</pre>
      {partial && !running && (
        <div className="ai-note">
          {t("The answer stopped before its end. It can be inserted below or copied — but not applied as a rewrite, which would drop the part it never wrote.")}
        </div>
      )}
      {status.error && <div className="ai-error">{status.error}</div>}
      {!running && (
        <div className="ai-card-foot">
          {done && <span className="ai-card-said is-done">✓ {t("In the note")}</span>}
          {canReplace && (
            <button className={`ai-btn${done ? "" : " ai-btn--primary"}`} onClick={() => setReview(true)} title={t("Your text and this one side by side — you pick what to take")}>
              {t("Replace…")}
            </button>
          )}
          <button
            className={`ai-btn${canReplace || done ? "" : " ai-btn--primary"}`}
            disabled={!into}
            onClick={onInsert}
            title={into ? t("Adds the answer below your text — nothing is removed") : t("Open a note first")}
          >
            {t("Insert below")}
          </button>
          <button className="ai-btn ai-btn--quiet" onClick={copy}>{copied ? t("Copied") : t("Copy")}</button>
        </div>
      )}
      {review && original !== null && (
        <AiDiffView original={original} suggested={text} onApply={(picked) => { setReview(false); onReplace(picked); }} onClose={() => setReview(false)} />
      )}
    </div>
  );
}
