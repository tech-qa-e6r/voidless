// The rewrite, shown rather than applied. Every removed line on this screen goes
// only because someone left its hunk ticked and pressed Apply — the model has no
// way to reach the document itself.

import { useEffect, useMemo, useRef, useState } from "react";
import { diffLines, rebuild, changeCount } from "./ai/lineDiff";
import { t, tp } from "./i18n";

interface Props {
  original: string;
  suggested: string;
  onApply: (text: string) => void;
  onClose: () => void;
}

type ReviewKeys = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "isComposing" | "keyCode">;
/** What a key does to the review wherever the focus is: Esc closes, ⌘/Ctrl+Enter applies.
 *  An IME's key stays its own (WebKit sends the one that ends a composition with
 *  isComposing false and keyCode 229: Esc dropping a candidate closed the review), and
 *  Ctrl+Alt is AltGr on Windows, a character. Pure — see tests. */
export function reviewKey(e: ReviewKeys): "close" | "apply" | null {
  if (e.isComposing || e.keyCode === 229) return null;
  if (e.key === "Escape") return "close";
  return e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey ? "apply" : null;
}

export function AiDiffView({ original, suggested, onApply, onClose }: Props) {
  const hunks = useMemo(() => diffLines(original, suggested), [original, suggested]);
  const [accepted, setAccepted] = useState<boolean[]>(() => hunks.map(() => true));
  const changes = changeCount(hunks);
  const taken = hunks.filter((h, i) => h.kind === "change" && accepted[i]).length;

  const toggle = (index: number) =>
    setAccepted((prev) => prev.map((v, i) => (i === index ? !v : v)));
  const apply = () => { if (changes > 0) onApply(rebuild(hunks, accepted)); };

  // Esc closes and ⌘/Ctrl+Enter applies, as in a dialog. Caught in the capture phase and
  // kept here: the note under the overlay may hold the focus ("Compare…" on the AI's block),
  // and its ⌘Enter added a line, its Esc reached the note.
  const keysRef = useRef({ apply, onClose });
  keysRef.current = { apply, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = reviewKey(e);
      if (action === "close") keysRef.current.onClose();
      else if (action === "apply") keysRef.current.apply();
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  // The rest of the keys are the window's too: typing went into the note under it, which
  // the review was of. On the scrolling part, so the arrows and Space scroll it; focusReturn
  // gives the note the focus back when the window goes.
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => { bodyRef.current?.focus({ preventScroll: true }); }, []);

  return (
    // Closed by a press on the overlay itself: a text selection dragged out of a hunk ends
    // its click on the overlay (their common ancestor), and that closed the review.
    <div className="ai-diff-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="ai-diff-panel" onClick={(e) => e.stopPropagation()}>
        <div className="ai-diff-header">
          <span>{t("Review changes")}</span>
          <button className="ai-icon-btn" onClick={onClose}>✕</button>
        </div>

        <div className="ai-diff-body" ref={bodyRef} tabIndex={-1}>
          {hunks.map((hunk, index) =>
            hunk.kind === "same" ? (
              <pre key={index} className="ai-diff-same">{hunk.original.join("\n")}</pre>
            ) : (
              <div key={index} className={`ai-diff-hunk${accepted[index] ? " ai-diff-hunk--on" : ""}`}>
                <label className="ai-diff-toggle">
                  <input type="checkbox" checked={accepted[index]} onChange={() => toggle(index)} />
                  <span>{accepted[index] ? t("Taking the new version") : t("Keeping yours")}</span>
                </label>
                {hunk.original.length > 0 && (
                  <pre className="ai-diff-old">{hunk.original.map((l) => `- ${l}`).join("\n")}</pre>
                )}
                {hunk.suggested.length > 0 && (
                  <pre className="ai-diff-new">{hunk.suggested.map((l) => `+ ${l}`).join("\n")}</pre>
                )}
              </div>
            ),
          )}
        </div>

        <div className="ai-diff-actions">
          <span className="ai-diff-count">
            {changes === 0 ? t("No differences") : tp("{taken} of {n} change selected|{taken} of {n} changes selected", changes, { taken })}
          </span>
          <button className="ai-btn ai-btn--cancel" onClick={onClose}>{t("Cancel")}</button>
          <button
            className="ai-btn ai-btn--primary"
            disabled={changes === 0}
            onClick={apply}
          >
            {t("Apply to note")}
          </button>
        </div>
      </div>
    </div>
  );
}
