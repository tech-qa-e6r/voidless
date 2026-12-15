// ── The AI drawer ──
// One window, two tabs. "Edit text" runs the points ticked for the text it was
// opened on — several at once, as one instruction — and shows the answer as it
// arrives. What it never does is write: the buttons hand the text back to App,
// which inserts it (insert-only) or — after the diff screen, hunk by hunk —
// replaces what the person chose to replace. "Ask your notes" is the vault
// research, kept apart: its answers are about files, not a rewrite of the text.

import { useEffect, useRef, useState } from "react";
import { AiAuthError, isPartialReply, type LlmProvider } from "./ai/provider";
import { EDIT_ACTIONS, EDIT_SYSTEM, editInstruction, editPrompt } from "./ai/prompts";
import { editTokenBudget } from "./ai/models";
import { AiDiffView } from "./AiDiffView";
import { AiResearchPanel } from "./AiResearchPanel";
import "./aiPanel.css";
import { t, tn } from "./i18n";

/** Where the text came from, so a replacement can go back to the same place. */
export interface AiSelection {
  paneId: string;
  from: number;
  to: number;
  text: string;
  /** The note it came from (set when the drawer opens) — an answer goes only there. */
  path?: string;
}

export type AiTab = "edit" | "research";

interface EditProps {
  provider: LlmProvider;
  model: string;
  selection: AiSelection;
  /** Insert-only: the answer goes in below the selection, nothing is removed. */
  onInsertBelow: (selection: AiSelection, text: string) => void;
  /** The person accepted hunks in the diff — this is their edit, not the model's. */
  onReplaceSelection: (selection: AiSelection, text: string) => void;
}

interface Props extends Omit<EditProps, "selection"> {
  tab: AiTab;
  onTabChange: (tab: AiTab) => void;
  /** What "Edit text" works on — null when there was nothing to take. */
  selection: AiSelection | null;
  files: Map<string, string>;
  vaultPath: string | null;
  /** Folders the research never sees — the log folder. */
  skipFolders: string[];
  onSaveNote: (title: string, body: string) => void;
  onOpenNote: (name: string) => void;
  onClose: () => void;
}

/** Floor for the wait; a bigger answer is given proportionally longer to arrive. */
const EDIT_TIMEOUT_MS = 90_000;
const MS_PER_TOKEN = 20;

function EditTab({ provider, model, selection, onInsertBelow, onReplaceSelection }: EditProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const [own, setOwn] = useState("");
  /** The points the answer on screen was asked with. */
  const [ran, setRan] = useState<string[]>([]);
  const [output, setOutput] = useState("");
  const [status, setStatus] = useState<"idle" | "running" | "done" | "error">("idle");
  const [error, setError] = useState<{ message: string; auth: boolean } | null>(null);
  const [showDiff, setShowDiff] = useState(false);
  // The answer stopped before its end (token budget, or Stop): what is in the box is not
  // a rewrite of the whole selection, so it must not be offered as one.
  const [truncated, setTruncated] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const instruction = editInstruction(picked, own);
  const canSubmit = status !== "running" && instruction.length > 0;

  const toggle = (id: string) =>
    setPicked((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));

  const submit = () => {
    if (!canSubmit) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRan(picked);
    setOutput("");
    setError(null);
    setTruncated(false);
    setShowDiff(false);
    setStatus("running");
    const maxTokens = editTokenBudget(selection.text);
    provider
      .send(
        {
          model,
          system: EDIT_SYSTEM,
          messages: [{ role: "user", text: editPrompt(instruction, selection.text) }],
          maxTokens,
          // A rewrite of a paragraph is not what deep reasoning is for.
          effort: "low",
          signal: controller.signal,
          timeoutMs: Math.max(EDIT_TIMEOUT_MS, maxTokens * MS_PER_TOKEN),
        },
        (delta) => setOutput((prev) => prev + delta),
      )
      .then((reply) => {
        // Fills the box in one go when the platform couldn't stream the body.
        setOutput(reply.text.trim());
        // Only "refusal" used to be looked at, so a cut-off rewrite arrived looking
        // finished — and the diff, which ticks every hunk by default, turned the part the
        // model never reached into a deletion of the user's own text, one click away.
        if (isPartialReply(reply.stopReason)) setTruncated(true);
        setStatus("done");
      })
      .catch((e: unknown) => {
        // Cancelled on purpose (Stop, or the panel closing) — the click that
        // cancelled it already said what the panel should show.
        if (controller.signal.aborted) return;
        setError({ message: e instanceof Error ? e.message : String(e), auth: e instanceof AiAuthError });
        setStatus("error");
      });
  };

  const stop = () => {
    abortRef.current?.abort();
    const partial = output.trim();
    setStatus(partial ? "done" : "error");
    if (!partial) setError({ message: t("Stopped."), auth: false });
    else setTruncated(true); // stopped mid-answer — half a rewrite, same rule
  };

  const ready = status === "done" && output.trim().length > 0;
  /** Continue alone answers with new text only — as a "rewrite" it would drop the original. */
  const continuationOnly = ran.length === 1 && ran[0] === "continue";
  /** A half-answer can be added or copied; it cannot stand in for the whole selection. */
  const canReplace = ready && !truncated && !continuationOnly;

  return (
    <>
      <div className="ai-source">
        <div className="ai-source-label">{t("Your text")}</div>
        <pre className="ai-source-text">{selection.text}</pre>
      </div>

      <div className="ai-points">
        <div className="ai-presets">
          {EDIT_ACTIONS.map((a) => (
            <button
              key={a.id}
              className={`ai-chip${picked.includes(a.id) ? " is-on" : ""}`}
              aria-pressed={picked.includes(a.id)}
              onClick={() => toggle(a.id)}
            >
              {t(a.label)}
            </button>
          ))}
        </div>
        <div className="ai-submit-row">
          <input
            className="ai-custom-input"
            placeholder={t("Your own instruction (optional)…")}
            value={own}
            onChange={(e) => setOwn(e.target.value)}
            // Not the Enter that picks an IME candidate (WebKit: keyCode 229): it sent a paid
            // request with the instruction half typed.
            onKeyDown={(e) => { if (e.key === "Enter" && !(e.nativeEvent.isComposing || e.keyCode === 229)) submit(); }}
          />
          <button className="ai-btn ai-btn--primary" disabled={!canSubmit} onClick={submit}>{t("Submit")}</button>
        </div>
      </div>

      <div className="ai-body">
        {status === "idle" ? (
          <div className="ai-hint">{t("Tick what the AI should do — several work together — then Submit.")}</div>
        ) : status === "error" ? (
          <div className="ai-error">
            {error?.message}
            {error?.auth && <div className="ai-error-hint">{t("Settings → Claude API key")}</div>}
          </div>
        ) : (
          <pre className="ai-output">
            {output}
            {status === "running" && <span className="ai-caret">▍</span>}
          </pre>
        )}
      </div>

      {truncated && (
        <div className="ai-note">
          {t("The answer stopped before its end. It can be inserted below or copied — but not applied as a rewrite, which would drop the part it never wrote.")}
        </div>
      )}

      {status !== "idle" && (
        <div className="ai-actions">
          {status === "running" ? (
            <button className="ai-btn" onClick={stop}>{t("Stop")}</button>
          ) : (
            <>
              <button
                className="ai-btn ai-btn--primary"
                disabled={!ready}
                onClick={() => onInsertBelow(selection, output.trim())}
                title={t("Adds the answer below your text — nothing is removed")}
              >
                {t("Insert below")}
              </button>
              <button
                className="ai-btn"
                disabled={!canReplace}
                onClick={() => setShowDiff(true)}
                title={
                  continuationOnly ? t("A continuation adds text — insert it below")
                    : truncated ? t("The answer was cut off — a partial rewrite cannot replace your text")
                    : undefined
                }
              >
                {t("Show diff…")}
              </button>
              <button className="ai-btn" disabled={!ready} onClick={() => void navigator.clipboard.writeText(output.trim())}>
                {t("Copy")}
              </button>
            </>
          )}
        </div>
      )}

      {showDiff && (
        <AiDiffView
          original={selection.text}
          suggested={output.trim()}
          onApply={(text) => {
            onReplaceSelection(selection, text);
            setShowDiff(false);
          }}
          onClose={() => setShowDiff(false)}
        />
      )}
    </>
  );
}

export function AiPanel({
  provider, model, tab, onTabChange, selection, onInsertBelow, onReplaceSelection,
  files, vaultPath, skipFolders, onSaveNote, onOpenNote, onClose,
}: Props) {
  const tabButton = (id: AiTab, label: string) => (
    <button role="tab" aria-selected={tab === id} className={`ai-tab${tab === id ? " is-on" : ""}`} onClick={() => onTabChange(id)}>
      {label}
    </button>
  );
  return (
    <div className="ai-panel">
      <div className="ai-header">
        <div className="ai-tabs" role="tablist">
          {tabButton("edit", t("Edit text"))}
          {tabButton("research", t("Ask your notes"))}
        </div>
        {/* Alone in its corner: next to the model's name it read as "remove the model". */}
        <button className="ai-icon-btn" onClick={onClose} title={t("Close the AI panel")}>✕</button>
      </div>

      {/* Both stay mounted: switching tabs keeps a running answer and the conversation. */}
      <div className="ai-pane" hidden={tab !== "edit"}>
        {selection ? (
          // A new text to work on starts the tab over.
          <EditTab
            key={`${selection.paneId}:${selection.from}:${selection.to}`}
            provider={provider}
            model={model}
            selection={selection}
            onInsertBelow={onInsertBelow}
            onReplaceSelection={onReplaceSelection}
          />
        ) : (
          <div className="ai-body">
            <div className="ai-hint">{t("Nothing to work on: select text or put the caret in a paragraph, then open this again.")}</div>
          </div>
        )}
      </div>
      <div className="ai-pane" hidden={tab !== "research"}>
        <AiResearchPanel
          provider={provider}
          model={model}
          files={files}
          vaultPath={vaultPath}
          skipFolders={skipFolders}
          onSaveNote={onSaveNote}
          onOpenNote={onOpenNote}
        />
      </div>

      <div className="ai-footer">{tn("Model: {model}", { model: <span className="ai-model">{model}</span> })}</div>
    </div>
  );
}
