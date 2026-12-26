// File templates: named YAML field sets, each applied to its own folders (subtrees
// included). A folder belongs to at most one template; when marks nest
// (Work → A, Work/Board → B) the deepest mark wins, so Work/Board/x gets B.
// Folders are vault-relative, "" = the whole vault.

import type { TemplateField } from "./templateFields";
import { foldPath } from "./vaultPath";

export interface FileTemplate {
  id: string;
  name: string;
  folders: string[];
  fields: TemplateField[];
}

const trimSlashes = (p: string) => p.replace(/^\/+|\/+$/g, "");

export const newTemplateId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Saved list, or the pre-multi-template single template (fields + folders) as the first one. */
export function loadTemplates(saved: unknown, legacyFields: unknown, legacyFolders: unknown): FileTemplate[] {
  if (Array.isArray(saved)) {
    return saved
      .filter((t): t is FileTemplate => !!t && typeof t === "object" && typeof t.id === "string" && Array.isArray(t.fields) && Array.isArray(t.folders))
      .map((t) => ({ ...t, name: typeof t.name === "string" ? t.name : "Template" }));
  }
  const fields = Array.isArray(legacyFields) ? legacyFields.filter((f) => f && typeof f.key === "string") : [];
  const folders = Array.isArray(legacyFolders) ? legacyFolders.filter((f): f is string => typeof f === "string") : [];
  if (fields.length === 0 && folders.length === 0) return [];
  return [{ id: "t-legacy", name: "Template", folders: folders.map(trimSlashes), fields }];
}

/** Depth of the mark covering `rel` (0 = whole vault), or -1 if `mark` doesn't cover it. */
function markDepth(rel: string, mark: string): number {
  const root = trimSlashes(mark);
  if (root === "") return 0;
  return rel === root || rel.startsWith(`${root}/`) ? root.split("/").length : -1;
}

export function templateForFolder(relFolder: string, templates: FileTemplate[]): FileTemplate | null {
  const rel = trimSlashes(relFolder);
  let best: FileTemplate | null = null;
  let bestDepth = -1;
  for (const t of templates) {
    for (const mark of t.folders) {
      const d = markDepth(rel, mark);
      if (d > bestDepth) { best = t; bestDepth = d; }
    }
  }
  return best;
}

/** The YAML fields a note in `relFolder` gets: keys trimmed (a stray space typed in the
 *  editor must not make "Priority " a different key from the file's "Priority"), blanks dropped. */
export const fieldsForFolder = (relFolder: string, templates: FileTemplate[]): TemplateField[] =>
  (templateForFolder(relFolder, templates)?.fields ?? [])
    .map((f) => ({ ...f, key: f.key.trim() }))
    .filter((f) => f.key);

/** The folders offered for `query` in the YAML window's Folders box, best first: the
 *  folder itself ("work" → Work), one of that name further down (Archive/Work), names
 *  starting with it, folders whose own name does, then any holding it — "Work" + Enter
 *  took Archive/Work, the first in A–Z, and the fields went to the wrong folder. Case
 *  doesn't matter; equals keep `pool`'s order. Pure — see tests. */
export function rankFolderMatches(pool: readonly string[], query: string): string[] {
  const q = foldPath(query.trim());
  if (!q) return [...pool];
  const rank = (folder: string) => {
    const f = foldPath(folder);
    const name = f.slice(f.lastIndexOf("/") + 1);
    return f === q ? 0 : name === q ? 1 : f.startsWith(q) ? 2 : name.startsWith(q) ? 3 : f.includes(q) ? 4 : -1;
  };
  return pool
    .map((folder) => ({ folder, r: rank(folder) }))
    .filter((m) => m.r >= 0)
    .sort((a, b) => a.r - b.r)
    .map((m) => m.folder);
}

/** Toggle `rel` on template `id`; marking it takes it away from any other template. */
export function toggleFolderOn(templates: FileTemplate[], id: string, relFolder: string): FileTemplate[] {
  const rel = trimSlashes(relFolder);
  const owner = templates.find((t) => t.id === id);
  if (!owner) return templates;
  const had = owner.folders.some((f) => trimSlashes(f) === rel);
  return templates.map((t) => {
    const rest = t.folders.filter((f) => trimSlashes(f) !== rel);
    if (t.id !== id) return rest.length === t.folders.length ? t : { ...t, folders: rest };
    return { ...t, folders: had ? rest : [...rest, rel] };
  });
}

/** Re-point marks after a folder move/rename; same array when nothing moved. */
export function remapTemplateFolders(templates: FileTemplate[], oldRel: string, newRel: string): FileTemplate[] {
  let changed = false;
  const next = templates.map((t) => {
    const folders = t.folders.map((f) => {
      const clean = trimSlashes(f);
      if (clean === oldRel) return newRel;
      if (oldRel && clean.startsWith(oldRel + "/")) return newRel + clean.slice(oldRel.length);
      return f;
    });
    if (folders.every((f, i) => f === t.folders[i])) return t;
    changed = true;
    return { ...t, folders };
  });
  return changed ? next : templates;
}
