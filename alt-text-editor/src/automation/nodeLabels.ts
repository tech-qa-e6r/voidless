// What the canvas of a .node file calls things. Kinds carry their own names
// (NODE_KINDS); the rest — categories, ports, YAML comparisons — is here.

import { t, tp } from "../i18n";
import { NODE_KINDS, type FieldOp, type NodeCategory, type NodeKind, type PortName } from "./nodeGraph";
import { applyEditOp, type EditOp } from "./nodeEdits";

const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
/** The system's name for it: the Trash on a Mac, the Recycle Bin on Windows. */
export const trashName = () => (isMac ? t("Trash") : t("Recycle Bin"));

/** Windows words in a text written for a Mac: Ctrl+P for ⌘P, the Recycle Bin for the
 *  Trash (the Russian «корзина» is both). */
export const onThisOs = (s: string): string =>
  isMac ? s : s.replace(/⌘P/g, "Ctrl+P").replace(/\bsystem Trash\b/g, "Recycle Bin").replace(/\bTrash\b/g, "Recycle Bin");

export const kindTitle = (kind: NodeKind): string => onThisOs(t(NODE_KINDS[kind].title));
export const kindHint = (kind: NodeKind): string => onThisOs(t(NODE_KINDS[kind].hint));

export function categoryTitle(c: NodeCategory): string {
  if (c === "source") return t("Sources");
  if (c === "filter") return t("Filters");
  return t("Actions");
}

export function categoryHint(c: NodeCategory): string {
  if (c === "source") return t("Where notes come from, and when the automation runs");
  if (c === "filter") return t("Split the notes into “yes” and “no”");
  return t("What happens to the notes that reach them");
}

export function portLabel(port: PortName | "in"): string {
  if (port === "yes") return t("yes");
  if (port === "no") return t("no");
  return t("notes");
}

export function opLabel(op: FieldOp): string {
  switch (op) {
    case "is": return t("is");
    case "isNot": return t("is not");
    case "contains": return t("contains");
    case "empty": return t("is empty");
    case "notEmpty": return t("is not empty");
  }
}

/** What a run does to a note's text, in a few words — "status: done, +#project, + line" —
 *  so the preview and the history say more than "changes 3 notes". Given the text it
 *  starts from, only what changes it is said: a field "set if empty" that has a value, a
 *  template field the note has, a line the log has already aren't. */
export function describeOps(ops: readonly EditOp[], before?: string): string {
  let text = before;
  // Of a template's fields, the ones the note doesn't have yet ("+ 1 field", not all 3).
  const added = new Map<EditOp, number>();
  const doing = before === undefined ? ops : ops.filter((o) => {
    const was = text!;
    if (o.op === "fields") added.set(o, o.fields.filter((f) => applyEditOp(was, { op: "fields", fields: [f] }) !== was).length);
    text = applyEditOp(was, o);
    return text !== was;
  });
  const lines = doing.filter((o): o is Extract<EditOp, { op: "line" }> => o.op === "line");
  const parts: string[] = [];
  for (const o of doing) {
    if (o.op === "field") parts.push(o.clear ? `−${o.key}` : `${o.key}: ${o.value}`);
    else if (o.op === "tag") parts.push(`${o.remove ? "−" : "+"}#${o.tag}`);
    else if (o.op === "text") parts.push(t("+ text"));
    else if (o.op === "fields") parts.push(tp("+ {n} field|+ {n} fields", added.get(o) ?? o.fields.length));
  }
  // A log note gets a line per note: counted, not listed.
  if (lines.length === 1) parts.push(`+ ${lines[0].text.length > 40 ? `${lines[0].text.slice(0, 39)}…` : lines[0].text}`);
  else if (lines.length > 1) parts.push(tp("+ {n} line|+ {n} lines", lines.length));
  return parts.join(", ");
}
