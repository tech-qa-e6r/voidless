// ── Table column editor: the single place where a column is configured ──
// Options (the coloured tags a cell can hold), filling the column with one of
// them, and sorting the table by it. Replaces the floating popup that used to
// hang off the header's context menu — same reasons as the alarm editor: one
// window, one set of styles, nothing positioned by measurement that can drift
// off the pane edge under UI zoom.
//
// The modal never touches the editor. It gets the table block as text, builds
// the new block, and hands it back — App writes it through the pane's
// replaceRange, which refuses the write if the note moved on meanwhile.

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  parseTableRow, sortTableRows, fillTableColumn, isCheckboxColumn, setCheckboxColumn, renameColumnValues, nextTagColor,
  columnOptions, type ColOption, type SortDir,
} from "./tableOps";
import {
  splitTableBlock, joinTableBlock, getChipStyle,
  type TableColTarget, type TableColConfig,
} from "./livePreview";
import { moveIndexToGap } from "./tabOrder";
import "./tableColModal.css";
import { t, tp } from "./i18n";
import { isModLetter } from "./letterKey";


interface Props {
  target: TableColTarget;
  /** Write the rebuilt table block back into the note. */
  onApply: (block: string) => void;
  onClose: () => void;
}

export function TableColModal({ target, onApply, onClose }: Props) {
  const { colName, colIndex } = target;
  const block = splitTableBlock(target.raw);
  // `orig`: the name a tag had when the window opened, so a rename reaches the cells.
  // `id`: a stable React key — rows get reordered by drag, and an index key would
  // hand one row's input (and its focus) to another.
  const nextId = useRef(0);
  const [options, setOptions] = useState<(ColOption & { orig?: string; id: number })[]>(
    () => (columnOptions(block.config, colName) ?? []).map((o) => ({ ...o, orig: o.value, id: nextId.current++ }))
  );
  // Drag-to-reorder: the row being dragged and the gap it would land in.
  const [drag, setDrag] = useState<{ from: number; gap: number } | null>(null);

  const startDrag = (e: React.MouseEvent, from: number) => {
    e.preventDefault();
    let gap = from;
    setDrag({ from, gap });
    const onMove = (me: MouseEvent) => {
      const rows = listRef.current?.querySelectorAll<HTMLElement>(".tcm-opt");
      if (!rows) return;
      const i = Array.from(rows).findIndex((r) => {
        const rect = r.getBoundingClientRect();
        return me.clientY < rect.top + rect.height / 2;
      });
      gap = i === -1 ? rows.length : i;
      setDrag({ from, gap });
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      setDrag(null);
      setOptions((prev) => moveIndexToGap(prev, from, gap));
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  const listRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusLast = useRef(false);

  // A freshly added row gets the caret, so adding several tags is just type-Enter-type.
  useEffect(() => {
    if (!focusLast.current) return;
    focusLast.current = false;
    const inputs = listRef.current?.querySelectorAll<HTMLInputElement>(".tcm-opt-text");
    inputs?.[inputs.length - 1]?.focus();
  }, [options.length]);

  /** Tags renamed in the window: old name → new. */
  const renames = (): Map<string, string> => new Map(
    options
      .filter((o) => o.orig && o.value.trim() && o.value.trim() !== o.orig)
      .map((o) => [o.orig!, o.value.trim()]),
  );
  /** The column's rows with the renamed tags rewritten — once, at the start of an action. */
  const rowsNow = () => renameColumnValues(block.rows, colIndex, renames());

  /** Rebuild the whole block: rows as given, options as they stand in the window. */
  const build = (rows: string[]): string => {
    const config: TableColConfig = { ...block.config };
    // Trimmed, as every cell is written: "Done " matched no "Done" cell, and their chips
    // went grey.
    const valid = options.filter((o) => o.value.trim()).map(({ value, color }) => ({ value: value.trim(), color }));
    if (valid.length === 0) delete config[colName];
    else config[colName] = valid;
    // The config on its own line above the header — none at all when it's empty.
    return joinTableBlock(block.header, block.delim, rows, config);
  };

  const apply = (rows: string[]) => { onApply(build(rows)); onClose(); };
  const save = () => apply(rowsNow());
  const saveRef = useRef(save);
  saveRef.current = save;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // The window takes the keyboard when it opens, as the alarm's does: the focus stayed in
  // the note under the dim (or in the header's cell), so Esc never reached the window and
  // what was typed went into the note — the Save after it found the note changed and
  // threw the window's edits away. The note's caret is let go of too: text committed
  // without a key (an input method, the emoji viewer, dictation) went where it still sat.
  // The note gets it back with the focus (focusReturn).
  useLayoutEffect(() => {
    rootRef.current?.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
  }, []);
  // …and keeps it: a right-click on a header opens the window on the press, and the
  // release then opened that header's cell under the dim, which took the typing. The
  // caret the note's focus put back is let go of again, as on opening.
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const root = rootRef.current;
      if (!root || !(e.target instanceof Node) || root.contains(e.target)) return;
      root.focus({ preventScroll: true });
      window.getSelection()?.removeAllRanges();
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, []);

  // Its keys wherever the focus is, as the Descartes square's window does: Esc and ⌘W close
  // it (⌘W closed the note's tab under it), ⌘Enter saves, Tab goes round its fields instead
  // of into the note. App's shortcuts stand aside while it's open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const root = rootRef.current;
      if (!root) return;
      const ime = e.isComposing || e.keyCode === 229;
      const close = isModLetter(e, "w") || (!ime && e.key === "Escape");
      const saveKey = !ime && e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey;
      if (close || saveKey) {
        e.preventDefault();
        e.stopPropagation();
        if (close) closeRef.current();
        else saveRef.current();
        return;
      }
      if (e.key !== "Tab" || ime) return;
      // Every Tab, not only at the ends: WebKit's own Tab skips buttons and colour fields
      // (macOS's default), so from the last option it left the window for the note under
      // the dim — and buttons are reached from the keyboard on both systems.
      e.preventDefault();
      const fields = [...root.querySelectorAll<HTMLElement>("input, button")].filter((el) => el.tabIndex >= 0);
      if (fields.length === 0) return;
      const at = fields.indexOf(document.activeElement as HTMLElement);
      const step = e.shiftKey ? -1 : 1;
      const to = at < 0 ? (e.shiftKey ? fields.length - 1 : 0) : (at + step + fields.length) % fields.length;
      fields[to].focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const addOption = () => {
    focusLast.current = true;
    setOptions((prev) => [...prev, { value: "", color: nextTagColor(prev.map((o) => o.color)), id: nextId.current++ }]);
  };

  const asCheckboxes = isCheckboxColumn(block.rows, colIndex);

  const sort = (dir: SortDir) => {
    const valid = options.filter((o) => o.value.trim());
    apply(sortTableRows(rowsNow(), colIndex, dir, valid.length > 0 ? valid : undefined));
  };

  // Esc, ⌘Enter and Tab are the window's own (above); the rest stays in its fields.
  const onKeyDown = (e: React.KeyboardEvent) => { e.stopPropagation(); };

  // Values already sitting in this column that aren't among the options: sorting puts
  // them after the configured ones, and it's worth saying so before the click.
  const stray = (() => {
    if (options.length === 0) return 0;
    const known = new Set(options.map((o) => o.value.trim().toLowerCase()));
    const seen = new Set<string>();
    for (const row of rowsNow()) {
      const cell = (parseTableRow(row)[colIndex] ?? "").trim().toLowerCase();
      if (cell && !known.has(cell)) seen.add(cell);
    }
    return seen.size;
  })();

  return (
    <div className="tcm-overlay" onMouseDown={onClose}>
      <div className="tcm-modal" ref={rootRef} tabIndex={-1} role="dialog" aria-modal="true"
        onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="tcm-head">
          <span className="tcm-title">{t("Column: {name}", { name: colName || t("untitled") })}</span>
          <button className="tcm-close" onClick={onClose} title={t("Close")}>✕</button>
        </div>

        <div className="tcm-body">
          <div className="tcm-field">
            <label className="tcm-label">{t("Sort rows by this column")}</label>
            <div className="tcm-row">
              <button className="tcm-quick" onClick={() => sort("asc")}>{t("↑ Ascending")}</button>
              <button className="tcm-quick" onClick={() => sort("desc")}>{t("↓ Descending")}</button>
            </div>
            <div className="tcm-hint">
              {options.length === 0
                ? t("Numbers, dates and checkboxes sort by value, everything else alphabetically. Empty cells stay last.")
                : stray > 0
                  ? tp("Rows follow the order of the options below; {n} other value comes after them. Empty cells stay last.|Rows follow the order of the options below; {n} other values come after them. Empty cells stay last.", stray)
                  : t("Rows follow the order of the options below. Empty cells stay last.")}
            </div>
          </div>

          <div className="tcm-field">
            <label className="tcm-label">{t("Cell type")}</label>
            <button
              className={`tcm-toggle ${asCheckboxes ? "tcm-toggle--on" : ""}`}
              role="switch"
              aria-checked={asCheckboxes}
              onClick={() => apply(setCheckboxColumn(rowsNow(), colIndex, !asCheckboxes))}
            >
              <span className="tcm-toggle-track"><span className="tcm-toggle-knob" /></span>
              <span className="tcm-toggle-text">{t("Checkboxes")}</span>
            </button>
            <div className="tcm-hint">
              {asCheckboxes
                ? t("Every cell in this column is a checkbox. Turning this off keeps the text and drops the boxes.")
                : t("Puts a checkbox in front of every cell in this column, keeping whatever text is already there.")}
            </div>
          </div>

          <div className="tcm-field">
            <label className="tcm-label">{t("Options")}</label>
            <div className="tcm-opts" ref={listRef}>
              {options.map((opt, idx) => (
                <div
                  className={[
                    "tcm-opt",
                    drag?.from === idx ? "tcm-opt--dragging" : "",
                    drag && drag.gap !== drag.from && drag.gap !== drag.from + 1
                      ? drag.gap === idx ? "tcm-opt--drop-above" : drag.gap === idx + 1 && idx === options.length - 1 ? "tcm-opt--drop-below" : ""
                      : "",
                  ].join(" ")}
                  key={opt.id}
                >
                  <span className="tcm-opt-grip" title={t("Drag to reorder")} onMouseDown={(e) => startDrag(e, idx)}>⠿</span>
                  <input
                    type="color"
                    className="tcm-opt-color"
                    value={opt.color}
                    onChange={(e) => setOptions((prev) => prev.map((o, i) => i === idx ? { ...o, color: e.target.value } : o))}
                  />
                  <input
                    type="text"
                    className="tcm-opt-text"
                    placeholder={t("Value")}
                    value={opt.value}
                    onChange={(e) => setOptions((prev) => prev.map((o, i) => i === idx ? { ...o, value: e.target.value } : o))}
                    onKeyDown={(e) => {
                      // Enter goes on to the next option, a new one after the last: it did nothing.
                      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      if (!opt.value.trim()) return;
                      const next = listRef.current?.querySelectorAll<HTMLInputElement>(".tcm-opt-text")[idx + 1];
                      if (next) next.focus();
                      else addOption();
                    }}
                  />
                  <button
                    className="tcm-opt-del"
                    title={t("Remove option")}
                    onClick={() => setOptions((prev) => prev.filter((_, i) => i !== idx))}
                  >✕</button>
                </div>
              ))}
              {options.length === 0 && (
                <div className="tcm-hint">{t("No options yet — cells in this column are free text.")}</div>
              )}
            </div>
            <button
              className="tcm-add"
              onClick={addOption}
            >{t("+ Add option")}</button>
          </div>

          <div className="tcm-field">
            <label className="tcm-label">{t("Fill the whole column")}</label>
            <div className="tcm-row tcm-row--wrap">
              {options.filter((o) => o.value.trim()).map((opt, i) => (
                <button
                  key={i}
                  className="tcm-chip"
                  style={getChipStyle(opt.color)}
                  onClick={() => apply(fillTableColumn(rowsNow(), colIndex, opt.value.trim()))}
                >{opt.value}</button>
              ))}
              <button
                className="tcm-quick tcm-quick--danger"
                onClick={() => apply(fillTableColumn(rowsNow(), colIndex, ""))}
              >{t("Clear column")}</button>
            </div>
          </div>
        </div>

        <div className="tcm-foot">
          <span className="tcm-foot-spacer" />
          <button className="tcm-btn" onClick={onClose}>{t("Cancel")}</button>
          <button className="tcm-btn tcm-btn--primary" onClick={save}>{t("Save")}</button>
        </div>
      </div>
    </div>
  );
}
