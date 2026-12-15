// How an automation is put together, on one screen: the empty canvas shows it, and the
// toolbar's "?" opens the same sheet over a canvas that has blocks.

import React from "react";
import { t } from "../i18n";
import { onThisOs } from "./nodeLabels";

/** {{name}}, {{date}}: typed as they are, so they look like code. */
const withVars = (s: string): React.ReactNode[] =>
  s.split(/(\{\{\w+\}\})/).map((part, i) => (i % 2 ? <code key={i} className="nv-sheet-var">{part}</code> : part));

/** "Label: Block names — what for": the block names stand out, the label and the gloss are
 *  quieter. The label is what comes before the first ": " ahead of any " — "; both languages
 *  write the rows with the same marks. */
function sheetRow(s: string): React.ReactNode {
  const dash = s.indexOf(" — ");
  const colon = s.indexOf(": ");
  const label = colon >= 0 && (dash < 0 || colon < dash) ? s.slice(0, colon + 1) : "";
  const rest = label ? s.slice(colon + 2) : s;
  const d = rest.indexOf(" — ");
  return (
    <>
      {label && <span className="nv-sheet-quiet">{label} </span>}
      <span className="nv-sheet-names">{withVars(d >= 0 ? rest.slice(0, d) : rest)}</span>
      {d >= 0 && <span className="nv-sheet-quiet">{withVars(rest.slice(d))}</span>}
    </>
  );
}

/** The sheet itself; its container (the empty canvas, the popover) sets the width and is
 *  the CSS container the columns fold to one by. */
export function NodeCheatSheet() {
  const columns: [string, string, string[]][] = [
    ["source", t("When — the source"), [
      t("On save — react to an edit, one note at a time"),
      t("Made today — set up a new note"),
      t("On schedule — a whole folder once a day; dates and “old” only here"),
      t("From ⌘P — by hand on one note (and for AI)"),
      t("Ticked links — a checklist as a remote: tick a [[note]]"),
    ]],
    ["filter", t("Which notes — filters, yes / no"), [
      t("Content: YAML field, Tag, Text, Tasks, Words"),
      t("Place: Folder"),
      t("Time: Date — after On schedule"),
      t("Links: No links to it"),
      t("Pick: First N"),
    ]],
    ["action", t("What to do — the action"), [
      t("Sort: Move, Rename (with {{name}}), To Trash"),
      t("Mark: Set field, Edit tags, Template fields"),
      t("Write: Add text, Log a line, Reminder"),
      t("Collect: List — a checklist in one note"),
      t("Create: Create note — {{date}} one a day, {{name}} one per note"),
      t("AI — only on Run now and ⌘P"),
    ]],
  ];
  const formula = t("Every automation: When? → Which notes? → What to do?");
  const at = formula.indexOf(": ");
  const rule = t("Orange on a card means it won't work this way — it says why.");
  const word = rule.search(/\s/);
  return (
    <>
      <div className="nv-sheet-formula">
        <span className="nv-sheet-quiet">{formula.slice(0, at + 1)}</span>{formula.slice(at + 1)}
      </div>
      <div className="nv-sheet-cols">
        {columns.map(([cat, head, rows]) => (
          <div key={cat} className={`nv-sheet-col nv-sheet-col--${cat}`}>
            <div className="nv-sheet-head">{head}</div>
            {/* ⌘P and the Trash under the names Windows gives them, as the blocks say. */}
            {rows.map((row) => <div key={row} className="nv-sheet-row">{sheetRow(onThisOs(row))}</div>)}
          </div>
        ))}
      </div>
      <div className="nv-sheet-line">
        <span className="nv-warn">{rule.slice(0, word)}</span>{rule.slice(word)}
      </div>
      <div className="nv-sheet-line">{t("Drag from a block's dot to link it — let go on the empty canvas to pick the next block right there. / finds any block.")}</div>
      <div className="nv-sheet-line">{t("Drag on the empty canvas to select; move around with two fingers, the middle button or Space + drag.")}</div>
      <div className="nv-sheet-line">{t("Too many blocks? A double click on a block's title (or its ▾) folds it into a bar that says what it's set to; the right-click menu folds all the selected ones.")}</div>
    </>
  );
}
