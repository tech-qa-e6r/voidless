import { useEffect, useMemo, useRef } from "react";
import "./mergeView.css";
import { t, tp } from "./i18n";
import { diffLines, sideBySide } from "./ai/lineDiff";

interface Props {
  originalPath: string;
  conflictPath: string;
  originalContent: string;
  conflictContent: string;
  onKeepOriginal: () => void;
  onKeepConflict: () => void;
  onClose: () => void;
}

export function MergeView({
  originalPath,
  conflictPath,
  originalContent,
  conflictContent,
  onKeepOriginal,
  onKeepConflict,
  onClose,
}: Props) {
  const origName = originalPath.split("/").pop() ?? originalPath;
  const conflictName = conflictPath.split("/").pop() ?? conflictPath;
  // Both versions line by line, the differences coloured as git shows them: only in the
  // original — red, only in the copy — green, a line changed in place — both. It used to
  // be two plain texts, the differences left to find by eye.
  const rows = useMemo(() => sideBySide(diffLines(originalContent, conflictContent)), [originalContent, conflictContent]);
  const differing = rows.filter((r) => r.kind !== "same").length;
  const diffRef = useRef<HTMLDivElement>(null);
  // Open on the first difference, a third down (scrollTop, not scrollIntoView: that one
  // can drag the whole window along).
  useEffect(() => {
    const box = diffRef.current;
    const first = box?.querySelector<HTMLElement>(".merge-line--del, .merge-line--add");
    if (box && first) box.scrollTop = Math.max(0, first.offsetTop - box.clientHeight / 3);
  }, [rows]);

  // A window like the system's: the focus comes into it — on "Decide later", which loses
  // nothing, so Enter or Space there is safe — Tab goes round its buttons, Esc closes it.
  // The focus stayed on the file list behind it, and Esc did nothing.
  const panelRef = useRef<HTMLDivElement>(null);
  const laterRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { laterRef.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A window opened over this one (⌘P, Quick open) has its own Esc and Tab: Tab in its
      // field went to these buttons, its Esc closed both. Heard in the capture phase, while
      // the focus is still in that field — by the bubble phase its Esc has closed it and the
      // focus is back on these buttons (focusReturn.ts).
      if (e.defaultPrevented) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && !panelRef.current?.contains(focused)) return;
      if (e.key === "Escape") { e.preventDefault(); onClose(); return; }
      if (e.key !== "Tab" || e.altKey || e.metaKey || e.ctrlKey) return;
      const buttons = [...(panelRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
      if (!buttons.length) return;
      e.preventDefault();
      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const step = e.shiftKey ? -1 : 1;
      buttons[at < 0 ? (step > 0 ? 0 : buttons.length - 1) : (at + step + buttons.length) % buttons.length].focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  return (
    <div className="merge-overlay" onClick={onClose}>
      <div className="merge-panel" ref={panelRef} onClick={(e) => e.stopPropagation()}>
        <div className="merge-header">
          <span className="merge-title">⚠ {t("Conflict detected")}</span>
          <button className="merge-close" onClick={onClose}>✕</button>
        </div>
        <div className="merge-files">
          <span className="merge-filename">{origName}</span>
          <span className="merge-vs">{t("vs")}</span>
          <span className="merge-filename merge-filename--conflict">{conflictName}</span>
          <span className="merge-count">{differing ? tp("{n} line differs|{n} lines differ", differing) : t("No differences")}</span>
        </div>
        <div className="merge-cols-head">
          <div className="merge-col-header">{t("Original")}</div>
          <div className="merge-col-header merge-col-header--conflict">{t("Conflict copy")}</div>
        </div>
        <div className="merge-diff" ref={diffRef}>
          {rows.flatMap((r, i) => [
            <div key={`l${i}`} className={`merge-line merge-line--${r.left === null ? "gap" : r.kind === "same" ? "same" : "del"}`}>{r.left ?? ""}</div>,
            <div key={`r${i}`} className={`merge-line merge-line--${r.right === null ? "gap" : r.kind === "same" ? "same" : "add"}`}>{r.right ?? ""}</div>,
          ])}
        </div>
        <div className="merge-actions">
          <button className="merge-btn merge-btn--keep" onClick={onKeepOriginal}>
            {t("Keep original")}
          </button>
          <button className="merge-btn merge-btn--conflict" onClick={onKeepConflict}>
            {t("Keep conflict copy")}
          </button>
          <button className="merge-btn merge-btn--cancel" ref={laterRef} onClick={onClose}>
            {t("Decide later")}
          </button>
        </div>
      </div>
    </div>
  );
}
