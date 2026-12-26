// ── The AI window ──
// One place for everything the AI does here, opened the same way from anywhere (⌘J, the
// sidebar, ⌘P, "/", a right-click): questions about the notes, a text to improve, a board,
// an automation, a reminder. It stands beside the note, and knows what is open and what is
// selected. It writes nothing itself: what it proposes comes as cards, and App carries out
// the one whose button was pressed (applyChange.ts).
//
// Two ways to work, one conversation. Points ticked for the attached text (Improve,
// Shorten…) are one request that returns a text; anything typed goes to the assistant,
// which can search, read and propose (agentLoop.ts).

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { pastExchanges, runAgentLoop, type AgentToolCall } from "./ai/agentLoop";
import { changeAfterMove, type Applied } from "./ai/applyChange";
import { editTokenBudget, type AiService } from "./ai/models";
import { ASSISTANT_SYSTEM, EDIT_ACTIONS, EDIT_SYSTEM, askPrompt, editInstruction, editPrompt } from "./ai/prompts";
import { PROPOSAL_TOOL_DEFS, ProposalDesk, changeLine, sameTarget, type AiChange, type AiProposal } from "./ai/proposals";
import { AiAuthError, isPartialReply, type LlmProvider } from "./ai/provider";
import { DEFAULT_LIMITS, VAULT_TOOL_DEFS, runVaultTool } from "./ai/vaultTools";
import { AiAnswer } from "./AiAnswer";
import { AiModelOptions } from "./AiModelOptions";
import { AiProposalCard, AiTextCard, needsReview, type CardStatus } from "./AiProposalCard";
import { parseBase } from "./base/parseBase";
import { foldPath } from "./vaultPath";
import type { FileTemplate } from "./fileTemplates";
import { IconDatabase, IconFile, IconNodes } from "./icons";
import { pathAfterMove, type PathMove } from "./linkRewrite";
import { t, tp } from "./i18n";
import "./aiPanel.css";

/** A piece of a note, so that what comes back can go to the same place. */
export interface AiSelection {
  paneId: string;
  from: number;
  to: number;
  text: string;
  /** The note it came from (absolute) — an answer goes only there. */
  path?: string;
  /** Selected by the person; else it's the paragraph their caret is in. */
  picked?: boolean;
}

/** What is on screen: what a question may be about. */
export interface AiScreen {
  /** The note, board, automation… and a board's open card (absolute paths). */
  open: string[];
  /** What's selected in the note, else the paragraph with the caret. */
  selection: AiSelection | null;
  /** The note a text would go into, null when none is on screen. */
  note: string | null;
}

/** The vault for one question, everything typed so far in it. */
export interface AiVault { files: Map<string, string>; folders: string[]; templates: FileTemplate[] }

interface Props {
  open: boolean;
  /** Changes each time the window is called: the field takes the keys. */
  called: number;
  /** What's in front of the person right now. */
  look: () => AiScreen;
  /** What the app shows: another file, pane or card is another look. */
  shown: string;
  /** App calls it when a file is renamed or moved: an answer still finds its note. */
  movesRef: React.MutableRefObject<((move: PathMove) => void) | null>;
  provider: LlmProvider;
  /** The services there's a key for: their models can be asked. */
  ready: readonly AiService[];
  model: string;
  onModelChange: (model: string) => void;
  onOpenSettings: () => void;
  vaultPath: string | null;
  /** Folders the AI never sees — the log folder. */
  skipFolders: string[];
  readVault: () => Promise<AiVault>;
  onApply: (change: Exclude<AiChange, { kind: "text" }>) => Promise<Applied>;
  /** Puts a text below the attached one, or at the caret; false — it didn't go in (said there). */
  onInsert: (selection: AiSelection | null, text: string) => boolean;
  onReplace: (selection: AiSelection, text: string) => boolean;
  onSaveNote: (title: string, body: string) => void;
  /** A [[link]] in an answer. */
  onOpenNote: (target: string) => void;
  onOpenPath: (path: string) => void;
  onClose: () => void;
}

interface TurnCard extends AiProposal { status: CardStatus }

interface Turn {
  id: number;
  /** As it's shown: the person's words, or the points they ticked. */
  question: string;
  /** As it was sent: with the context, or the instruction and the text. */
  sent: string;
  selection: AiSelection | null;
  /** Points ticked: a one-shot edit of the attached text. */
  points: string[];
  answer: string;
  activity: string[];
  /** What it's doing right now. */
  doing: string;
  cards: TurnCard[];
  status: "running" | "done" | "error";
  ended?: "limit" | "cut" | "stopped";
  error?: { message: string; auth: boolean };
  /** The vault its cards were made against. */
  desk: ProposalDesk | null;
}

const TOOLS = [...VAULT_TOOL_DEFS, ...PROPOSAL_TOOL_DEFS];
/** A paragraph longer than this isn't sent unasked: the AI reads the note if it needs it. */
const NEAR_LIMIT = 4000;
/** Cards told to the model with the next question: the latest ones matter. */
const CARDS_TOLD = 12;
const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1).replace(/\.(md|base|node|habits)$/i, "");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** A board's card (its id) → the card with its folder's fields: the columns come from them,
 *  so the two are one card and are applied together. Pure — see tests. */
export function boardFields(cards: readonly TurnCard[]): Map<number, TurnCard> {
  const out = new Map<number, TurnCard>();
  for (const c of cards) {
    if (c.change.kind !== "create" || !/\.base$/i.test(c.change.path) || c.status.state === "old") continue;
    const { folder } = parseBase(c.change.content);
    const fields = cards.find((f) => f.change.kind === "folderFields" && f.status.state !== "old"
      && foldPath(f.change.folder) === foldPath(folder === "." ? "" : folder) && ![...out.values()].includes(f));
    if (fields) out.set(c.id, fields);
  }
  return out;
}

/** What a tool call does, for the line under the question. */
function describe({ name, input }: AgentToolCall): string {
  const arg = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  switch (name) {
    case "search_vault": return t("searching for “{query}”", { query: arg("query") });
    case "read_note": return t("reading {path}", { path: arg("path") });
    case "list_notes": return arg("folder") ? t("listing {folder}", { folder: arg("folder") }) : t("listing the vault");
    default: return "";
  }
}

/** The points an answer was asked with, in the order they're shown. */
const pointLabels = (points: string[]) => EDIT_ACTIONS.filter((a) => points.includes(a.id)).map((a) => t(a.label));

export function AiPanel(props: Props) {
  const { open, called, look, shown, provider, ready, model, onModelChange, onOpenSettings, vaultPath, skipFolders, onClose, movesRef } = props;
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [points, setPoints] = useState<string[]>([]);
  const [screen, setScreen] = useState<AiScreen>(look);
  /** What was taken off by hand (its ×) stays off: a file's path, a selection's key. */
  const [dropped, setDropped] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const nextIdRef = useRef(1);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** The conversation follows what's being written, unless scrolled up. */
  const followRef = useRef(true);
  /** One card at a time: they change the same vault. */
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  /** Every rename and move since the window opened: a card is taken back where its files are now. */
  const movesLogRef = useRef<PathMove[]>([]);
  const turnsRef = useRef(turns);
  turnsRef.current = turns;

  const hasKey = ready.length > 0;
  const running = turns.some((x) => x.status === "running");
  const keyOf = (s: AiSelection) => `${s.path}:${s.from}:${s.text}`;
  // Selected text is attached and shown; a paragraph that only has the caret goes with the
  // note's own mention (`near`, as it's sent).
  const attached = screen.selection?.picked && !dropped.includes(keyOf(screen.selection)) ? screen.selection : null;
  const mentioned = screen.open.filter((p) => !dropped.includes(p));
  const rel = (path: string) => (vaultPath && path.startsWith(`${vaultPath}/`) ? path.slice(vaultPath.length + 1) : path);

  const lookRef = useRef(look);
  lookRef.current = look;
  const lookAgain = useCallback(() => setScreen((was) => {
    const now = lookRef.current();
    return JSON.stringify(now) === JSON.stringify(was) ? was : now;
  }), []);

  useEffect(() => () => abortRef.current?.abort(), []);
  // Without a key there's one thing to press; the field is there once there's something to ask.
  useEffect(() => { if (open) (inputRef.current ?? bodyRef.current?.querySelector("button"))?.focus({ preventScroll: true }); }, [open, called, hasKey]);
  // After this render's effects: App's own (what's active now) run later than these.
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(lookAgain, 0);
    return () => window.clearTimeout(timer);
  }, [open, called, shown, lookAgain]);
  // Text selected in the note is attached as it's selected. A caret that only moves isn't
  // followed — the line under the field would change with every word typed in the note; it's
  // looked at when the field takes the keys.
  const pickedRef = useRef(false);
  pickedRef.current = !!screen.selection?.picked;
  useEffect(() => {
    if (!open) return;
    let timer = 0;
    const onSelection = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { if (pickedRef.current || lookRef.current().selection?.picked) lookAgain(); }, 150);
    };
    document.addEventListener("selectionchange", onSelection);
    return () => { window.clearTimeout(timer); document.removeEventListener("selectionchange", onSelection); };
  }, [open, lookAgain]);

  // A note renamed or moved while its answer was open: Insert, Replace and the cards go to it
  // where it is now.
  useEffect(() => {
    movesRef.current = (move) => {
      movesLogRef.current.push(move);
      const to = (path: string) => pathAfterMove(path, move);
      // A rename or a move that's carried out keeps the names it was carried out with.
      const said = (c: TurnCard) => c.status.state !== "open" && (c.change.kind === "rename" || c.change.kind === "move");
      const sel = (s: AiSelection | null) => (s?.path ? { ...s, path: to(s.path) } : s);
      setTurns((prev) => prev.map((x) => ({
        ...x,
        selection: sel(x.selection),
        cards: x.cards.map((c) => ({
          ...c,
          change: vaultPath && !said(c) ? changeAfterMove(c.change, vaultPath, move) : c.change,
          status: c.status.path ? { ...c.status, path: to(c.status.path) } : c.status,
        })),
      })));
      setScreen((was) => ({ open: was.open.map(to), note: was.note && to(was.note), selection: sel(was.selection) }));
    };
    return () => { movesRef.current = null; };
  }, [movesRef, vaultPath]);
  // Points are for the attached text: without one there's nothing to improve.
  useEffect(() => { if (!attached) setPoints([]); }, [attached]);

  // The field is as tall as what's typed in it, up to a third of the window or so.
  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 200)}px`;
  }, [input, open]);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el && followRef.current) el.scrollTop = el.scrollHeight;
  }, [turns]);

  const patch = useCallback((id: number, change: (turn: Turn) => Turn) => {
    setTurns((prev) => prev.map((x) => (x.id === id ? change(x) : x)));
  }, []);
  const patchCard = (turnId: number, cardId: number, status: Partial<CardStatus>) =>
    patch(turnId, (x) => ({ ...x, cards: x.cards.map((c) => (c.id === cardId ? { ...c, status: { ...c.status, ...status } } : c)) }));

  const newChat = () => {
    abortRef.current?.abort();
    setTurns([]);
    setPoints([]);
    inputRef.current?.focus();
  };

  // ── Asking ──

  /** Ticked points: one request, one text back. */
  const runEdit = async (turn: Turn, selection: AiSelection, signal: AbortSignal) => {
    const reply = await provider.send(
      {
        model,
        system: EDIT_SYSTEM,
        messages: [{ role: "user", text: turn.sent }],
        maxTokens: editTokenBudget(selection.text),
        // A rewrite of a paragraph is not what deep reasoning is for.
        effort: "low",
        signal,
      },
      (delta) => patch(turn.id, (x) => ({ ...x, answer: x.answer + delta })),
    );
    patch(turn.id, (x) => ({ ...x, answer: reply.text.trim(), status: "done", ended: isPartialReply(reply.stopReason) ? "cut" : undefined }));
  };

  /** Anything typed: the assistant, with its tools. */
  const runAsk = async (turn: Turn, question: string, selection: AiSelection | null, earlier: Turn[], signal: AbortSignal) => {
    const vault = await props.readVault();
    const cards = earlier.flatMap((x) => x.cards);
    const said = (c: TurnCard) => (c.status.state === "applied" ? "applied" : c.status.state === "old" ? "replaced by a newer card" : "not applied yet");
    const sent = askPrompt(question, {
      now: new Date(),
      mac: isMac,
      open: mentioned.map(rel).join(", with its card "),
      text: selection ? { text: selection.text, path: selection.path && rel(selection.path), picked: !!selection.picked } : undefined,
      cards: cards.slice(-CARDS_TOLD).map((c) => `${changeLine(c.change)} — ${said(c)}`),
    });
    const desk = new ProposalDesk({
      vault: { files: vault.files, vaultPath, skipFolders, limits: DEFAULT_LIMITS, templates: vault.templates },
      folders: vault.folders,
      templates: vault.templates,
      waiting: cards.filter((c) => c.status.state === "open").map((c) => c.change),
      hasNote: lookRef.current().note !== null,
      hasText: selection !== null,
      onChange: (list) => setTurns((prev) => prev.map((x) => {
        if (x.id === turn.id) {
          return { ...x, cards: list.map((p) => ({ ...p, status: x.cards.find((c) => c.id === p.id)?.status ?? { state: "open" } })) };
        }
        // A card of an earlier answer about the same file: this one took it in.
        const old = (c: TurnCard) => c.status.state === "open" && list.some((p) => sameTarget(p.change, c.change));
        return x.cards.some(old) ? { ...x, cards: x.cards.map((c) => (old(c) ? { ...c, status: { state: "old" } } : c)) } : x;
      })),
    });
    patch(turn.id, (x) => ({ ...x, sent, desk }));
    const result = await runAgentLoop({
      provider,
      model,
      system: ASSISTANT_SYSTEM,
      question: sent,
      history: pastExchanges(earlier.map((x) => ({ ...x, answer: x.answer || (x.cards.length ? "I proposed the cards." : "") }))),
      tools: TOOLS,
      runTool: (call) => (desk.has(call.name) ? desk.run(call.name, call.input) : runVaultTool(desk.vault, call.name, call.input)),
      signal,
      onText: (delta) => patch(turn.id, (x) => ({ ...x, answer: x.answer + delta, doing: "" })),
      onToolStart: (name) => {
        const reads = VAULT_TOOL_DEFS.some((d) => d.name === name) || name === "voidless_help";
        patch(turn.id, (x) => ({ ...x, doing: reads ? "" : t("Preparing a card…") }));
      },
      onToolCall: (call) => {
        const line = describe(call);
        patch(turn.id, (x) => ({ ...x, activity: line ? [...x.activity, line] : x.activity, answer: "", doing: "" }));
      },
    });
    patch(turn.id, (x) => ({
      ...x, answer: result.text.trim(), status: "done",
      ended: result.cutOff ? "cut" : result.hitStepLimit ? "limit" : undefined,
    }));
  };

  const canSend = hasKey && !!vaultPath && !running && (input.trim().length > 0 || points.length > 0);

  const submit = () => {
    if (!canSend) return;
    const question = input.trim();
    const edit = attached && points.length ? points : [];
    const here = lookRef.current().selection;
    const near = here && !here.picked && here.text.length <= NEAR_LIMIT && mentioned.includes(here.path ?? "") ? here : null;
    const selection = attached ?? near;
    const controller = new AbortController();
    abortRef.current = controller;
    const earlier = turnsRef.current;
    const turn: Turn = {
      id: nextIdRef.current++,
      question: edit.length ? [...pointLabels(edit), question].filter(Boolean).join(" · ") : question,
      sent: edit.length ? editPrompt(editInstruction(edit, question), attached!.text) : question,
      selection,
      points: edit,
      answer: "", activity: [], doing: "", cards: [], status: "running",
      desk: null,
    };
    followRef.current = true;
    setTurns((prev) => [...prev, turn]);
    setInput("");
    setPoints([]);
    (edit.length ? runEdit(turn, attached!, controller.signal) : runAsk(turn, question, selection, earlier, controller.signal))
      .catch((e: unknown) => {
        // Stopped on purpose: what was written so far stays, marked as unfinished.
        if (controller.signal.aborted) { patch(turn.id, (x) => ({ ...x, answer: x.answer.trim(), status: "done", ended: "stopped" })); return; }
        const message = e instanceof Error ? e.message : String(e);
        patch(turn.id, (x) => ({ ...x, status: "error", error: { message, auth: e instanceof AiAuthError } }));
      });
  };

  // ── Cards ──

  const applyCard = async (turnId: number, card: TurnCard, change: AiChange = card.change): Promise<Applied | null> => {
    if (change.kind === "text") return null;
    patchCard(turnId, card.id, { state: "busy", error: undefined });
    try {
      const done = await props.onApply(change);
      patchCard(turnId, card.id, { state: "applied", path: done.path, undo: done.undo, since: movesLogRef.current.length });
      return done;
    } catch (e) {
      patchCard(turnId, card.id, { state: "open", error: e instanceof Error ? e.message : String(e) });
      return null;
    }
  };
  const enqueue = <T,>(work: () => Promise<T>): Promise<T> => {
    const next = queueRef.current.then(work, work);
    queueRef.current = next.catch(() => {});
    return next;
  };

  /** A board, an automation or a tracker just made is what the person wants to see; a note
   *  too, when it's all there is. */
  const show = (made: (Applied | null)[], cards: TurnCard[]) => {
    const files = cards.flatMap((c, i) => (c.change.kind === "create" && made[i]?.path ? [made[i]!.path!] : []));
    const first = files.find((p) => /\.base$/i.test(p)) ?? files.find((p) => /\.(node|habits)$/i.test(p)) ?? (files.length === 1 ? files[0] : undefined);
    if (first) props.onOpenPath(first);
  };
  /** The latest a card is: a click may come from a picture of it a moment old. */
  const cardNow = (turnId: number, cardId: number) => turnsRef.current.find((x) => x.id === turnId)?.cards.find((c) => c.id === cardId);
  const applyAll = (turn: Turn, cards: TurnCard[], change?: AiChange) => void enqueue(async () => {
    const fields = boardFields(turn.cards);
    const made: (Applied | null)[] = [];
    for (const card of cards) {
      // The columns first: a board over a folder without them shows none.
      const first = fields.get(card.id);
      if (first && cardNow(turn.id, first.id)?.status.state === "open" && !(await applyCard(turn.id, first))) { made.push(null); continue; }
      if (cardNow(turn.id, card.id)?.status.state === "open") made.push(await applyCard(turn.id, card, change));
      else made.push(null);
    }
    // One note of several is made: opening each would run ahead of the person.
    const notes = turn.cards.filter((c) => c.change.kind === "create").length;
    if (cards.length === 1 && notes > 1 && /\.md$/i.test(made[0]?.path ?? "")) return;
    show(made, cards);
  });
  const undo = (turn: Turn, card: TurnCard) => void enqueue(async () => {
    const fields = boardFields(turn.cards).get(card.id);
    for (const { id } of fields ? [card, fields] : [card]) {
      const now = cardNow(turn.id, id);
      if (!now?.status.undo) continue;
      patchCard(turn.id, id, { state: "busy", error: undefined });
      try {
        await now.status.undo(movesLogRef.current.slice(now.status.since));
        patchCard(turn.id, id, { state: "open", path: undefined, undo: undefined });
      } catch (e) {
        patchCard(turn.id, id, { state: "applied", error: e instanceof Error ? e.message : String(e) });
        return;
      }
    }
  });

  // ── Drawing ──

  /** The text of a one-shot edit, or of a "text" card. */
  const textCard = (turn: Turn, text: string, mode: "replace" | "add", status: CardStatus, setStatus: (s: CardStatus) => void) => {
    const { selection } = turn;
    // Continue alone answers with new text only — as a rewrite it would drop the original.
    const original = selection && mode === "replace" ? selection.text : null;
    return (
      <AiTextCard
        text={text}
        title={turn.points.length ? pointLabels(turn.points).join(" · ") : t("Text for the note")}
        original={original}
        running={turn.status === "running"}
        partial={!!turn.points.length && (turn.ended === "cut" || turn.ended === "stopped")}
        status={status}
        into={selection?.path ? nameOf(selection.path) : screen.note ? nameOf(screen.note) : null}
        onInsert={() => { if (props.onInsert(selection, text)) setStatus({ state: "applied" }); }}
        onReplace={(picked) => { if (selection && props.onReplace(selection, picked)) setStatus({ state: "applied" }); }}
      />
    );
  };

  const drawTurn = (turn: Turn) => {
    const isEdit = turn.points.length > 0;
    const waiting = turn.status === "running";
    const fields = boardFields(turn.cards);
    const within = new Set([...fields.values()].map((c) => c.id));
    const shown = turn.cards.filter((c) => !within.has(c.id));
    const toApply = shown.filter((c) => c.change.kind !== "text" && c.status.state === "open" && !needsReview(c.change));
    const plain = !isEdit && turn.status === "done" && !!turn.answer && !turn.cards.length;
    return (
      <div key={turn.id} className="ai-turn">
        <div className="ai-question">
          {turn.selection?.picked && <div className="ai-question-about">“{oneLine(turn.selection.text).slice(0, 90)}”</div>}
          {turn.question}
        </div>
        {turn.activity.length > 0 && (
          waiting || turn.activity.length <= 3
            ? turn.activity.map((line, i) => <div key={i} className="ai-activity">{line}</div>)
            : (
              <details className="ai-activity-all">
                <summary>{tp("{n} step|{n} steps", turn.activity.length)}</summary>
                {turn.activity.map((line, i) => <div key={i} className="ai-activity">{line}</div>)}
              </details>
            )
        )}
        {isEdit && (turn.answer || waiting) && textCard(
          turn, turn.answer, turn.points.length === 1 && turn.points[0] === "continue" ? "add" : "replace",
          turn.cards[0]?.status ?? { state: "open" },
          (status) => patch(turn.id, (x) => ({ ...x, cards: [{ id: 1, change: { kind: "text", text: x.answer, mode: "add" }, status }] })),
        )}
        {!isEdit && shown.map((card) => (card.change.kind === "text"
          ? <div key={card.id}>{textCard(turn, card.change.text, card.change.mode, card.status, (status) => patchCard(turn.id, card.id, status))}</div>
          : (
            <AiProposalCard
              key={card.id}
              change={card.change}
              status={{ ...card.status, error: card.status.error ?? fields.get(card.id)?.status.error }}
              waiting={waiting}
              main={toApply.length <= 1}
              fields={fields.get(card.id)?.change}
              desk={turn.desk}
              onApply={(change) => applyAll(turn, [card], change)}
              onUndo={() => undo(turn, card)}
              onOpen={() => { if (card.status.path) props.onOpenPath(card.status.path); }}
            />
          )))}
        {!waiting && toApply.length > 1 && (
          <button className="ai-btn ai-btn--primary ai-apply-all" onClick={() => applyAll(turn, toApply)}>
            {t("Apply all ({n})", { n: toApply.length })}
          </button>
        )}
        {!isEdit && (turn.answer || waiting) && (
          turn.answer
            ? <AiAnswer text={turn.answer} onOpenNote={props.onOpenNote} caret={waiting} />
            : <div className="ai-doing">{turn.doing || t("Thinking…")}</div>
        )}
        {turn.error && (
          <div className="ai-error">
            {turn.error.message}
            {turn.error.auth && <button className="ai-btn ai-btn--small" onClick={onOpenSettings}>{t("Open Settings")}</button>}
          </div>
        )}
        {turn.ended === "stopped" && <div className="ai-activity">{t("Stopped.")}</div>}
        {turn.ended === "cut" && !isEdit && <div className="ai-activity">{t("The answer broke off — ask to go on.")}</div>}
        {turn.ended === "limit" && <div className="ai-activity">{t("It stopped after the step limit — ask again to go further.")}</div>}
        {plain && (
          <div className="ai-turn-foot">
            <button className="ai-text-btn" onClick={() => void navigator.clipboard.writeText(turn.answer)}>{t("Copy")}</button>
            <button className="ai-text-btn" onClick={() => props.onSaveNote(turn.question, turn.answer)}>{t("Save as note")}</button>
          </div>
        )}
      </div>
    );
  };

  const example = (icon: React.ReactNode, text: string) => (
    <button className="ai-example" onClick={() => { setInput(text); inputRef.current?.focus(); }}>
      <span className="ai-card-icon">{icon}</span>{text}
    </button>
  );

  return (
    // Takes the focus itself: WebKit gives a clicked button none, and Esc went to the page.
    <aside className="ai-panel" hidden={!open} tabIndex={-1} aria-label={t("AI")}>
      <div className="ai-header">
        <span className="ai-title">✨ {t("AI")}</span>
        {hasKey && (
          <select className="ai-model" value={model} title={t("The model that answers")} onChange={(e) => onModelChange(e.target.value)}>
            <AiModelOptions ready={ready} brief />
          </select>
        )}
        {turns.length > 0 && <button className="ai-text-btn" onClick={newChat}>{t("New chat")}</button>}
        <button className="ai-icon-btn" onClick={onClose} title={t("Close (Esc)")}>✕</button>
      </div>

      <div
        className="ai-body"
        ref={bodyRef}
        onScroll={(e) => { const el = e.currentTarget; followRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      >
        {!hasKey ? (
          <div className="ai-empty">
            <p>{t("The AI works with your own API key, from Claude or OpenAI: you pay them for what you use, and the key stays on this computer.")}</p>
            <button className="ai-btn ai-btn--primary" onClick={onOpenSettings}>{t("Add the key in Settings")}</button>
          </div>
        ) : !vaultPath ? (
          <div className="ai-empty"><p>{t("Open a vault first")}</p></div>
        ) : turns.length === 0 ? (
          <div className="ai-empty">
            <p>{t("Ask about your notes, or say what to make — it comes as a card, and nothing changes until you press Apply.")}</p>
            {example(<IconFile />, t("What did I plan for this week?"))}
            {example(<IconDatabase />, t("Make a task board: to do, in progress, done"))}
            {example(<IconNodes />, t("When a note's status is done, move it to Archive"))}
            {example("⏰", t("Remind me tomorrow at 10:00 to call the bank"))}
          </div>
        ) : turns.map(drawTurn)}
      </div>

      {hasKey && vaultPath && <div className="ai-foot">
        {(mentioned.length > 0 || attached) && (
          <div className="ai-context">
            {mentioned.map((path) => (
              <span key={path} className="ai-context-chip" title={t("Open now — the AI knows it, and where your cursor is: {path}", { path: rel(path) })}>
                <span>{nameOf(path)}</span>
                <button aria-label={t("Don't mention it")} title={t("Don't mention it")} onClick={() => setDropped((d) => [...d, path])}>×</button>
              </span>
            ))}
            {attached && (
              <span className="ai-context-chip ai-context-chip--text" title={attached.text.slice(0, 600)}>
                <span>{t("Selected:")} “{oneLine(attached.text).slice(0, 80)}”</span>
                <button aria-label={t("Don't send the text")} title={t("Don't send the text")} onClick={() => setDropped((d) => [...d, keyOf(attached)])}>×</button>
              </span>
            )}
          </div>
        )}
        {attached && (
          <div className="ai-points">
            {EDIT_ACTIONS.map((a) => (
              <button
                key={a.id}
                className={`ai-chip${points.includes(a.id) ? " is-on" : ""}`}
                aria-pressed={points.includes(a.id)}
                onClick={() => { setPoints((p) => (p.includes(a.id) ? p.filter((x) => x !== a.id) : [...p, a.id])); inputRef.current?.focus(); }}
              >
                {t(a.label)}
              </button>
            ))}
          </div>
        )}
        <div className="ai-input-row">
          <textarea
            ref={inputRef}
            className="ai-input"
            rows={1}
            placeholder={points.length ? t("Anything to add? (optional)") : t("Ask, or say what to do…")}
            value={input}
            onFocus={lookAgain}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              // Not the Enter that picks an IME candidate (WebKit: keyCode 229): it sent a
              // paid request with the question half typed.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              submit();
            }}
          />
          {running
            ? <button className="ai-send" onClick={() => abortRef.current?.abort()} title={t("Stop")}>■</button>
            : <button className="ai-send ai-send--on" disabled={!canSend} onClick={submit} title={t("Send (Enter; Shift+Enter — a new line)")}>↑</button>}
        </div>
        <div className="ai-foot-hint">{t("{keys} opens this from anywhere", { keys: isMac ? "⌘J" : "Ctrl+J" })}</div>
      </div>}
    </aside>
  );
}
