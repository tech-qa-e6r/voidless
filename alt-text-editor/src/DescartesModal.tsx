// The window a Descartes square is edited in (the format: descartes.ts; in the note:
// descartesBlock.ts). The decision on top, the four questions 2×2, each answer with its
// rating 1–10, the sums and the verdict worked out as you type. Every question ends in an
// empty row: typing there adds an answer. Enter starts the next answer, Backspace in an
// empty one removes it, ↑ ↓ go between answers, ↑ ↓ on a rating step it. Esc, ⌘Enter, a
// click outside or Done write it into the note — one step for ⌘Z.

import React from "react";
import { clampScore, parseItem, scoreSquare, type DescartesSquare, type Quad } from "./descartes";
import { PRO_QUADRANTS, descartesHints, type DescartesFocus } from "./descartesBlock";
import { t } from "./i18n";
import { isModLetter } from "./letterKey";

interface Row { id: number; text: string; score: number | null }

interface Props {
  square: DescartesSquare;
  focus: DescartesFocus;
  /** What it holds after every change — kept by the editor in case the note goes first. */
  onChange?: (square: DescartesSquare) => void;
  onDone: (square: DescartesSquare) => void;
  onDelete: () => void;
}

let nextId = 1;
const row = (text = "", score: number | null = null): Row => ({ id: nextId++, text, score });
/** Each question's answers, and the empty row it always ends in. */
const withDraft = (rows: Row[]): Row[] => (rows.length && !rows[rows.length - 1].text.trim() ? rows : [...rows, row()]);

const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
/** A key that's an IME's (WebKit sends the Enter that picks a candidate with isComposing
 *  false and keyCode 229 — see livePreview's table cells). */
const imeKey = (e: KeyboardEvent | React.KeyboardEvent) => ("nativeEvent" in e ? e.nativeEvent : e).isComposing || e.keyCode === 229;

type WindowKeys = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "isComposing" | "keyCode">;
/** What a key does to the window wherever the focus is: "close" (Esc, ⌘Enter, ⌘W), "tab"
 *  (round its fields), or null. ⌘W closes the window on top — this one, not the app (macOS
 *  took it for its own) — by its letter (letterKey.ts; not Windows' AltGr+W, a "|"), and
 *  while an IME composes too: left to the IME it went on to the menu's Close Window. Esc,
 *  Enter and Tab are then the IME's. ⌘W is Ctrl+W off a Mac (`mac`: the platform, for
 *  tests). Pure but for the layout letterKey learnt — see tests. */
export function windowKey(e: WindowKeys, mac = isMac): "close" | "tab" | null {
  if (isModLetter(e, "w", mac)) return "close";
  const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
  if (e.isComposing || e.keyCode === 229) return null;
  if (e.key === "Escape" || (mod && e.key === "Enter")) return "close";
  return e.key === "Tab" ? "tab" : null;
}

export default function DescartesModal({ square, focus, onChange, onDone, onDelete }: Props) {
  const [decision, setDecision] = React.useState(square.decision);
  const [rows, setRows] = React.useState<Quad<Row[]>>(() => square.items.map((list) => withDraft(list.map((i) => row(i.text, i.score)))) as Quad<Row[]>);
  const rootRef = React.useRef<HTMLDivElement>(null);
  /** A row to put the caret in after the next render (one just added or removed). */
  const focusNext = React.useRef<{ id: number; at: "end" | "start" } | null>(null);
  const hints = descartesHints();

  const current = (): DescartesSquare => ({
    ...square,
    decision: decision.trim(),
    items: rows.map((list) => list.filter((r) => r.text.trim()).map((r) => ({ text: r.text.trim(), score: r.score }))) as Quad<DescartesSquare["items"][0]>,
  });
  const done = () => onDone(current());
  const doneRef = React.useRef(done);
  doneRef.current = done;
  const { sums, pro, con, verdict } = scoreSquare(current());
  React.useEffect(() => { onChange?.(current()); }, [decision, rows]);

  // The window has the keyboard while it's open, wherever the focus went (a click on
  // its empty space left it on the page): Esc, ⌘Enter and ⌘W close it, Tab goes round
  // its fields — it wandered into the note under the dim. App's shortcuts stand aside.
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = rootRef.current;
      const key = root && windowKey(e);
      if (!root || !key) return;
      if (key === "close") {
        e.preventDefault();
        e.stopPropagation();
        doneRef.current();
        return;
      }
      const fields = [...root.querySelectorAll<HTMLElement>("input, button")].filter((el) => el.tabIndex >= 0);
      const at = fields.indexOf(document.activeElement as HTMLElement);
      const to = at < 0 ? (e.shiftKey ? fields.length - 1 : 0) : e.shiftKey && at === 0 ? fields.length - 1 : !e.shiftKey && at === fields.length - 1 ? 0 : -1;
      if (to < 0) return;
      e.preventDefault();
      fields[to].focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const textField = (id: number) => rootRef.current?.querySelector<HTMLInputElement>(`[data-row="${id}"]`);
  // Opened on what was clicked: the decision, or a question's empty row.
  React.useLayoutEffect(() => {
    const el = focus === "decision"
      ? rootRef.current?.querySelector<HTMLInputElement>(".descartes-decision")
      : textField(rows[focus][rows[focus].length - 1].id);
    el?.focus();
  }, []); // once, on opening
  React.useLayoutEffect(() => {
    const want = focusNext.current;
    if (!want) return;
    focusNext.current = null;
    const el = textField(want.id);
    if (!el) return;
    el.focus();
    const at = want.at === "end" ? el.value.length : 0;
    el.setSelectionRange(at, at);
  });

  const update = (q: number, fn: (list: Row[]) => Row[]) =>
    setRows((all) => all.map((list, i) => (i === q ? withDraft(fn(list)) : list)) as Quad<Row[]>);
  const setRow = (q: number, id: number, patch: Partial<Row>) => update(q, (list) => list.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  const onRowKey = (q: number, index: number, e: React.KeyboardEvent<HTMLInputElement>, isScore: boolean) => {
    if (imeKey(e)) return;
    const list = rows[q];
    const r = list[index];
    if (e.key === "Enter" && !(e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      if (!r.text.trim()) return; // the empty row: nothing to start after
      const next = list[index + 1];
      if (next && !next.text.trim()) { textField(next.id)?.focus(); return; }
      const fresh = row();
      focusNext.current = { id: fresh.id, at: "start" };
      update(q, (l) => [...l.slice(0, index + 1), fresh, ...l.slice(index + 1)]);
      return;
    }
    if (isScore) {
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        e.preventDefault();
        const step = e.key === "ArrowUp" ? 1 : -1;
        setRow(q, r.id, { score: clampScore((r.score ?? 0) + step) ?? (step > 0 ? 1 : null) });
      }
      return;
    }
    if (e.key === "Backspace" && !r.text && index < list.length - 1) {
      // An empty answer goes; the caret to the one above (or on to the next).
      e.preventDefault();
      const to = list[index - 1] ?? list[index + 1];
      focusNext.current = { id: to.id, at: "end" };
      update(q, (l) => l.filter((x) => x.id !== r.id));
      return;
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const to = list[index + (e.key === "ArrowUp" ? -1 : 1)];
      if (!to) return;
      e.preventDefault();
      textField(to.id)?.focus();
    }
  };

  /** A list pasted into an answer: an answer per line, " — 8" read as its rating (an
   *  input keeps no line breaks — it glued them into one). */
  const onPaste = (q: number, r: Row, e: React.ClipboardEvent<HTMLInputElement>) => {
    const lines = e.clipboardData.getData("text/plain").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    const fresh = lines.map(parseItem).filter((i) => i.text).map((i) => row(i.text, i.score));
    if (!fresh.length) return;
    focusNext.current = { id: fresh[fresh.length - 1].id, at: "end" };
    update(q, (list) => {
      const i = list.findIndex((x) => x.id === r.id);
      return r.text.trim() ? [...list.slice(0, i + 1), ...fresh, ...list.slice(i + 1)] : [...list.slice(0, i), ...fresh, ...list.slice(i + 1)];
    });
  };

  /** A press on the window's empty space keeps the focus — in a question's, it goes to
   *  that question's empty row. */
  const onPress = (e: React.MouseEvent) => {
    e.stopPropagation();
    const target = e.target as HTMLElement;
    if (target.closest("input, button")) return;
    e.preventDefault();
    const q = target.closest<HTMLElement>(".descartes-modal-q");
    const index = q ? [...q.parentElement!.children].indexOf(q) : -1;
    if (index >= 0) textField(rows[index][rows[index].length - 1].id)?.focus();
  };

  return (
    <div className="descartes-overlay" onMouseDown={done}>
      <div className="descartes-modal" ref={rootRef} role="dialog" aria-modal="true" aria-label={t("Descartes square")}
        onMouseDown={onPress}>
        <div className="descartes-modal-head">
          <span className="descartes-modal-kind">{square.decisionLabel}</span>
          <input className="descartes-input descartes-decision" value={decision} placeholder={t("What are you deciding? E.g. move to another city")}
            spellCheck={false} onChange={(e) => setDecision(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.metaKey || e.ctrlKey || imeKey(e)) return;
              e.preventDefault();
              textField(rows[0][0].id)?.focus();
            }} />
        </div>
        <div className="descartes-modal-grid">
          {rows.map((list, q) => (
            <div key={q} className={`descartes-modal-q descartes-modal-q--${PRO_QUADRANTS[q] ? "pro" : "con"}`}>
              <div className="descartes-modal-q-head">
                <span className="descartes-modal-q-title">{q + 1}. {square.titles[q]}</span>
                <span className="descartes-modal-q-tag">{PRO_QUADRANTS[q] ? t("for") : t("against")}</span>
                <span className="descartes-modal-q-sum">{sums[q] || ""}</span>
              </div>
              {list.map((r, i) => {
                const draft = i === list.length - 1;
                return (
                  <div key={r.id} className="descartes-row">
                    <input className="descartes-input" data-row={r.id} value={r.text} spellCheck={false}
                      placeholder={draft ? (list.length === 1 ? hints[q] : t("Add an answer")) : undefined}
                      onChange={(e) => setRow(q, r.id, { text: e.target.value })}
                      onPaste={(e) => onPaste(q, r, e)}
                      onKeyDown={(e) => onRowKey(q, i, e, false)} />
                    <input className="descartes-input descartes-score" inputMode="numeric" maxLength={2}
                      value={r.score ?? ""} placeholder={draft ? "" : "1–10"} title={t("How much it matters, 1–10 (↑ ↓)")}
                      tabIndex={draft && !r.text ? -1 : 0}
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        const digits = e.target.value.replace(/\D/g, "");
                        setRow(q, r.id, { score: digits ? clampScore(Number(digits)) : null });
                      }}
                      onKeyDown={(e) => onRowKey(q, i, e, true)} />
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="descartes-modal-foot">
          {verdict ? (
            <>
              <span className="cm-descartes-tally cm-descartes-tally--pro">{t("For")} {pro}</span>
              <span className="cm-descartes-bar"><span className="cm-descartes-bar-pro" style={{ width: `${Math.round((pro / (pro + con)) * 100)}%` }} /></span>
              <span className="cm-descartes-tally cm-descartes-tally--con">{t("Against")} {con}</span>
              <span className={`cm-descartes-verdict cm-descartes-verdict--${verdict}`}>
                {verdict === "doIt" ? t("Do it") : verdict === "leave" ? t("Leave it as it is") : t("A draw")}
              </span>
            </>
          ) : (
            <span className="cm-descartes-dim">{t("Rate the answers 1–10 — the sums and the verdict appear here")}</span>
          )}
          <span className="descartes-spacer" />
          <button className="descartes-btn descartes-btn--danger" onClick={onDelete}>{t("Delete square")}</button>
          <span className="descartes-keys">{isMac ? "⌘↵" : "Ctrl+Enter"}</span>
          <button className="descartes-btn descartes-btn--primary" onClick={done}>{t("Done")}</button>
        </div>
      </div>
    </div>
  );
}
