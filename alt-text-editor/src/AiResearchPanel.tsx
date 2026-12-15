// ── Asking about the vault ──
// The "Ask your notes" tab of the AI drawer. The model searches and reads notes
// through the read-only tools and answers here. Nothing here writes to an existing note: the only way an answer
// reaches the vault is "Save as note", which creates a new file under a name
// nothing else has.

import { useRef, useState } from "react";
import { runAgentLoop } from "./ai/agentLoop";
import { RESEARCH_SYSTEM } from "./ai/prompts";
import type { AiMessage, LlmProvider } from "./ai/provider";
import { AiAuthError } from "./ai/provider";
import { DEFAULT_LIMITS, VAULT_TOOL_DEFS, runVaultTool, type VaultToolContext } from "./ai/vaultTools";
import "./aiPanel.css";
import { t } from "./i18n";

interface Props {
  provider: LlmProvider;
  model: string;
  files: Map<string, string>;
  vaultPath: string | null;
  /** Folders the model never sees — the log folder. */
  skipFolders: string[];
  onSaveNote: (title: string, body: string) => void;
  onOpenNote: (name: string) => void;
}

interface Turn {
  question: string;
  answer: string;
  activity: string[];
  status: "running" | "done" | "error";
  error?: string;
  /** The search was capped rather than finished. */
  limited?: boolean;
}

/** "reading Work/plan.md" — what the panel shows while the model works. */
function describe(name: string, input: Record<string, unknown>): string {
  const arg = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  if (name === "search_vault") return t("searching for “{query}”", { query: arg("query") });
  if (name === "read_note") return t("reading {path}", { path: arg("path") });
  if (name === "list_notes") return arg("folder") ? t("listing {folder}", { folder: arg("folder") }) : t("listing the vault");
  return name;
}

/** Renders [[wiki links]] in an answer as things you can click. */
function withLinks(text: string, onOpen: (name: string) => void) {
  return text.split(/(\[\[[^\]]+\]\])/g).map((part, i) => {
    const match = /^\[\[([^\]]+)\]\]$/.exec(part);
    if (!match) return <span key={i}>{part}</span>;
    const name = match[1];
    return (
      <button key={i} className="ai-link" onClick={() => onOpen(name)}>{name}</button>
    );
  });
}

export function AiResearchPanel({
  provider, model, files, vaultPath, skipFolders, onSaveNote, onOpenNote,
}: Props) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const running = turns.some((t) => t.status === "running");

  const patchLast = (patch: (turn: Turn) => Turn) =>
    setTurns((prev) => prev.map((t, i) => (i === prev.length - 1 ? patch(t) : t)));

  const ask = (question: string) => {
    const controller = new AbortController();
    abortRef.current = controller;
    // Only the finished exchanges travel with the next question — tool traffic
    // stays behind, or a third question would re-send two notes' worth of text.
    const history: AiMessage[] = turns
      .filter((t) => t.status === "done")
      .flatMap((t) => [
        { role: "user" as const, text: t.question },
        { role: "assistant" as const, text: t.answer },
      ]);

    setTurns((prev) => [...prev, { question, answer: "", activity: [], status: "running" }]);

    const ctx: VaultToolContext = { files, vaultPath, skipFolders, limits: DEFAULT_LIMITS };
    runAgentLoop({
      provider,
      model,
      system: RESEARCH_SYSTEM,
      question,
      history,
      tools: VAULT_TOOL_DEFS,
      runTool: (call) => runVaultTool(ctx, call.name, call.input),
      signal: controller.signal,
      onText: (delta) => patchLast((t) => ({ ...t, answer: t.answer + delta })),
      onToolCall: (call) =>
        patchLast((t) => ({ ...t, activity: [...t.activity, describe(call.name, call.input)], answer: "" })),
    })
      .then((result) =>
        patchLast((t) => ({ ...t, answer: result.text.trim(), status: "done", limited: result.hitStepLimit })),
      )
      .catch((e: unknown) => {
        if (controller.signal.aborted) {
          patchLast((t) => ({ ...t, status: "done" }));
          return;
        }
        const message = e instanceof Error ? e.message : String(e);
        const error = e instanceof AiAuthError ? t("{message} (Settings → Claude API key)", { message }) : message;
        patchLast((turn) => ({ ...turn, status: "error", error }));
      });
  };

  const submit = () => {
    const question = input.trim();
    if (!question || running || !vaultPath) return;
    setInput("");
    ask(question);
  };

  return (
    <>
      <div className="ai-body">
        {turns.length === 0 && (
          <div className="ai-hint">
            {vaultPath
              ? t("Ask about anything in the vault. The model can search and read your notes — it cannot change or delete them.")
              : t("Open a vault first")}
          </div>
        )}
        {turns.map((turn, i) => (
          <div key={i} className="ai-turn">
            <div className="ai-question">{turn.question}</div>
            {turn.activity.map((line, j) => (
              <div key={j} className="ai-activity">· {line}</div>
            ))}
            {turn.status === "error" ? (
              <div className="ai-error">{turn.error}</div>
            ) : (
              <div className="ai-answer">
                {withLinks(turn.answer, onOpenNote)}
                {turn.status === "running" && <span className="ai-caret">▍</span>}
              </div>
            )}
            {turn.limited && (
              <div className="ai-activity">· {t("stopped searching after the step limit — ask again to dig further")}</div>
            )}
            {turn.status === "done" && turn.answer && (
              <button className="ai-btn ai-btn--small" onClick={() => onSaveNote(turn.question, turn.answer)}>
                {t("Save as note")}
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="ai-custom">
        <input
          className="ai-custom-input"
          placeholder={running ? t("Working…") : t("Ask about your notes…")}
          disabled={!vaultPath}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          // Not the Enter that picks an IME candidate (WebKit: keyCode 229): it sent a paid
          // request with the question half typed.
          onKeyDown={(e) => { if (e.key === "Enter" && !(e.nativeEvent.isComposing || e.keyCode === 229)) submit(); }}
        />
        <div className="ai-actions ai-actions--inline">
          {running ? (
            <button className="ai-btn" onClick={() => abortRef.current?.abort()}>{t("Stop")}</button>
          ) : (
            <button className="ai-btn ai-btn--primary" disabled={!input.trim() || !vaultPath} onClick={submit}>{t("Ask")}</button>
          )}
        </div>
      </div>
    </>
  );
}
