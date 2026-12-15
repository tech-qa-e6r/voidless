// A note moved between folders takes on the destination folder's YAML: fields both
// folders define keep their (still valid) value, fields only the destination defines
// are added with defaults, fields only the source defined are dropped. Keys no folder
// template put there (typed by hand, inserted from a template, Obsidian's tags) are
// never touched. A folder's YAML = the file template that owns the folder (see
// fileTemplates.ts), plus the frontmatter of the note template mapped to that exact folder.

import { fmFieldHasLines, getFmFieldRaw, removeFmField, setFmField } from "./editorUtils";
import { fieldsForFolder, templateForFolder, type FileTemplate } from "./fileTemplates";
import { reconcileFieldValue, type TemplateField } from "./templateFields";

export function folderYamlFields(
  relFolder: string,
  templates: FileTemplate[],
  mappedTemplateFields: TemplateField[] | null,
): TemplateField[] {
  const out = [...fieldsForFolder(relFolder, templates)];
  for (const f of mappedTemplateFields ?? []) {
    if (f.key.trim() && !out.some((o) => o.key === f.key)) out.push(f);
  }
  return out;
}

export const sameYamlFields = (a: TemplateField[], b: TemplateField[]): boolean =>
  a.length === b.length && a.every((f, i) => f.key === b[i].key && f.value === b[i].value);

export function conformFrontmatter(content: string, from: TemplateField[], to: TemplateField[]): string {
  const toKeys = new Set(to.map((f) => f.key));
  let next = content;
  for (const f of from) if (!toKeys.has(f.key)) next = removeFmField(next, f.key);
  for (const f of to) {
    // A value on lines of its own (a list, a "|" text) stays as it is: its key line reads
    // "", no option, and the first option was written over the whole list.
    if (fmFieldHasLines(next, f.key)) continue;
    const current = getFmFieldRaw(next, f.key);
    const value = reconcileFieldValue(f.value, current);
    // Only write what changes: rewriting an unchanged key would flatten its list lines.
    if (value !== current) next = setFmField(next, f.key, value);
  }
  return next;
}

/** What closing the YAML window takes out of notes: a field dropped from a template (or a
 *  deleted template's fields). */
export interface DroppedKeys {
  /** Every dropped key, for the question. */
  keys: string[];
  /** The folders to look in, vault-relative ("" = the whole vault), none inside another. */
  folders: string[];
  /** The keys to take out of a note in `relFolder` (a folder under one of `folders`). */
  keysFor: (relFolder: string) => string[];
}

/** A key goes only from the notes of the folders the template that dropped it covered when
 *  the window opened (`before`) or covers now — where the template wrote it — and stays on
 *  a note whose template still has it. Elsewhere it's the user's: the same key typed by
 *  hand in a folder without a template, Obsidian's `tags` in the root (the whole vault
 *  used to be cleaned, on disk, with no undo). null — nothing to clean. Pure — see tests. */
export function planDroppedKeys(before: FileTemplate[], after: FileTemplate[]): DroppedKeys | null {
  const dropped = new Map<string, Set<string>>();
  for (const b of before) {
    const kept = new Set((after.find((a) => a.id === b.id)?.fields ?? []).map((f) => f.key.trim()));
    const gone = new Set(b.fields.map((f) => f.key.trim()).filter((k) => k && !kept.has(k)));
    if (gone.size) dropped.set(b.id, gone);
  }
  const marked = new Set<string>();
  for (const id of dropped.keys()) {
    for (const list of [before, after]) for (const f of list.find((t) => t.id === id)?.folders ?? []) marked.add(f.replace(/^\/+|\/+$/g, ""));
  }
  if (!marked.size) return null;
  // A folder inside another one listed is looked through with it.
  const folders = [...marked].filter((f) => ![...marked].some((o) => o !== f && (o === "" || f.startsWith(`${o}/`)))).sort();
  const keysFor = (relFolder: string) => {
    const out = new Set<string>();
    for (const owner of [templateForFolder(relFolder, before), templateForFolder(relFolder, after)]) {
      for (const k of (owner && dropped.get(owner.id)) ?? []) out.add(k);
    }
    const keep = new Set(fieldsForFolder(relFolder, after).map((f) => f.key));
    return [...out].filter((k) => !keep.has(k));
  };
  return { keys: [...new Set([...dropped.values()].flatMap((s) => [...s]))], folders, keysFor };
}

/** Re-point a vault-relative folder (or anything under it) after a move/rename. */
export function remapRelFolder(rel: string, oldRel: string, newRel: string): string {
  const clean = rel.replace(/^\/+|\/+$/g, "");
  if (clean === oldRel) return newRel;
  if (oldRel && clean.startsWith(oldRel + "/")) return newRel + clean.slice(oldRel.length);
  return clean;
}
