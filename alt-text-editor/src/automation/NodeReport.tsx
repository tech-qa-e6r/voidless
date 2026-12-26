// The panel on the right of a .node canvas: what "Run now" would do, note by note (a
// dry run — nothing is touched), and the history of the runs with an Undo for each.

import React from "react";
import { getLang, t, tp } from "../i18n";
import type { RunPlan } from "./nodeRun";
import { runSummary, type AutomationLogEntry, type RunDetail } from "./useAutomations";
import { describeOps, onThisOs, trashName } from "./nodeLabels";

const noteLabel = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");

function eventLabel(e: AutomationLogEntry["event"]): string {
  switch (e) {
    case "save": return t("on save");
    case "daily": return t("on schedule");
    case "command": return onThisOs(t("from ⌘P"));
    case "manual": return t("Run now");
  }
}

/** One note of a past run: what happened to it; its name opens it where it is now. */
function detailRow(d: RunDetail, rel: (p: string) => string, open: (path: string) => void): React.ReactNode {
  const name = <button className="nv-link-btn nv-report-note" title={rel(d.path)} onClick={() => open(d.path)}>{noteLabel(d.path)}</button>;
  switch (d.kind) {
    case "move": return <>{name} → {d.what || "/"}</>;
    case "rename": return <>{d.what} → {name}</>;
    case "edit": return <>{name} <span className="nv-report-gist">{d.what}</span></>;
    case "create": return <>{name} <span className="nv-report-gist">{t("created")}</span></>;
    case "ai": return <>{name} <span className="nv-report-gist">{d.what === "copy" ? t("the AI's copy") : t("the AI's answer")}</span></>;
    case "list": return <>{name} <span className="nv-report-gist">{d.what}</span></>;
    case "trash": return <>{noteLabel(d.path)} <span className="nv-report-gist">{onThisOs(t("in the Trash"))}</span></>;
  }
}

interface NodeReportProps {
  initialTab?: "plan" | "history";
  plan: RunPlan | null;
  log: AutomationLogEntry[];
  vaultPath: string;
  onUndo: (at: number) => void;
  onOpenNote: (path: string) => void;
  /** What an empty preview says instead of "nothing to do" (a graph run only on a note). */
  emptyText?: string;
}

export function NodeReport({ initialTab = "plan", plan, log, vaultPath, onUndo, onOpenNote, emptyText }: NodeReportProps) {
  const [tab, setTab] = React.useState<"plan" | "history">(initialTab);
  /** The runs opened up to their notes (by time). */
  const [opened, setOpened] = React.useState<ReadonlySet<number>>(new Set());
  const toggle = (at: number) => setOpened((o) => { const n = new Set(o); if (n.has(at)) n.delete(at); else n.add(at); return n; });
  const timeFmt = new Intl.DateTimeFormat(getLang(), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const rel = (p: string) => p.slice(vaultPath.length + 1).replace(/\.md$/i, "");
  // A note the run would make isn't there to open yet: its name, not a link.
  const toMake = new Set([...(plan?.creates.map((c) => c.path) ?? []), ...(plan?.edits.filter((e) => !e.exists).map((e) => e.path) ?? [])]);
  const note = (path: string) => (toMake.has(path) ? <>{noteLabel(path)}</> : (
    <button className="nv-link-btn nv-report-note" title={rel(path)} onClick={() => onOpenNote(path)}>{noteLabel(path)}</button>
  ));

  const sections: { title: string; rows: React.ReactNode[] }[] = plan ? [
    { title: tp("Create {n} note|Create {n} notes", plan.creates.length), rows: plan.creates.map((x) => <>{noteLabel(x.path)} · {rel(x.path.slice(0, x.path.lastIndexOf("/"))) || "/"}</>) },
    { title: tp("Move {n} note|Move {n} notes", plan.moves.length), rows: plan.moves.map((m) => <>{note(m.path)} → {rel(m.toDir) || "/"}</>) },
    { title: tp("Rename {n} note|Rename {n} notes", plan.renames.length), rows: plan.renames.map((r) => <>{note(r.path)} → {r.name}</>) },
    // What each change is, not only which note: Undo was pressed blind.
    { title: tp("Change {n} note|Change {n} notes", plan.edits.length), rows: plan.edits.map((e) => <>{note(e.path)} <span className="nv-report-gist">{describeOps(e.ops, e.before)}</span></>) },
    { title: tp("Put {n} note in the {trash}|Put {n} notes in the {trash}", plan.trash.length, { trash: trashName() }), rows: plan.trash.map((x) => note(x.path)) },
    { title: tp("Ask the AI about {n} note|Ask the AI about {n} notes", plan.ai.length), rows: plan.ai.map((x) => note(x.path)) },
    // Someone's own note under the list's name: shown, and said that it stays as it is.
    ...plan.lists.map((l) => ({
      title: l.blocked ? t("“{note}” has your own text — it stays as it is", { note: noteLabel(l.path) }) : t("List “{note}”: {n}", { note: noteLabel(l.path), n: l.items.length }),
      rows: l.blocked ? [note(l.path)] : l.items.map((p) => note(p)),
    })),
  ].filter((s) => s.rows.length) : [];

  return (
    <aside className="nv-report" onPointerDown={(e) => e.stopPropagation()}>
      <div className="nv-report-tabs">
        <button className={`nv-report-tab${tab === "plan" ? " on" : ""}`} onClick={() => setTab("plan")}>{t("Preview")}</button>
        <button className={`nv-report-tab${tab === "history" ? " on" : ""}`} onClick={() => setTab("history")}>{t("History")}</button>
      </div>
      <div className="nv-report-body">
        {tab === "plan" && (
          sections.length === 0
            ? <div className="nv-report-empty">{emptyText ?? t("Nothing to do right now.")}</div>
            : sections.map((s, i) => (
              <div key={i} className="nv-report-section">
                <div className="nv-report-title">{s.title}</div>
                {s.rows.slice(0, 200).map((r, j) => <div key={j} className="nv-report-row">{r}</div>)}
                {s.rows.length > 200 && <div className="nv-report-row">… +{s.rows.length - 200}</div>}
              </div>
            ))
        )}
        {tab === "history" && (
          log.length === 0
            ? <div className="nv-report-empty">{t("No runs yet since the app started.")}</div>
            : log.map((e) => (
              <div key={e.at} className="nv-report-run">
                <div className="nv-report-run-head">
                  <span>{timeFmt.format(e.at)} · {eventLabel(e.event)}</span>
                  {e.undo && !e.undone && <button className="nv-link-btn" onClick={() => onUndo(e.at)}>{t("Undo")}</button>}
                  {e.undone && <span className="nv-report-undone">{t("undone")}</span>}
                </div>
                {/* A run that partly failed opens up too: its Undo shouldn't be pressed blind. */}
                {e.error && <div className="nv-warn">{e.error}</div>}
                {e.details?.length ? (
                  <button className="nv-report-toggle" aria-expanded={opened.has(e.at)} onClick={() => toggle(e.at)}>
                    <span className="nv-report-caret">{opened.has(e.at) ? "▾" : "▸"}</span>{runSummary(e)}
                  </button>
                ) : !e.error && <div className="nv-report-row">{runSummary(e)}</div>}
                {opened.has(e.at) && e.details?.map((d, i) => (
                  <div key={i} className="nv-report-row nv-report-detail">{detailRow(d, rel, onOpenNote)}</div>
                ))}
              </div>
            ))
        )}
      </div>
    </aside>
  );
}
