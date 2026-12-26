// Files dropped on the window from Finder/Explorer are copied into the vault: into the
// folder row under the pointer, else the vault's root. The window's native drop stays
// off (tauri.conf.json `dragDropEnabled: false` — it gave page code read access to
// whatever was dropped), so a dropped file arrives as its bytes only (the DOM File API):
// no path, no access to the folder it came from. The copy is written like any other
// vault file (vaultFs → vault.rs checks). The original isn't moved: that would mean
// deleting outside the vault, which the app can't do and shouldn't be able to.
// Pure here — App.tsx reads the drop and writes the files.

import { IMAGE_EXTS } from "./vaultImages";
import { foldPath } from "./vaultPath";

/** Bigger files aren't copied: the bytes go through memory and over IPC in one piece. */
export const IMPORT_MAX_BYTES = 100 * 1024 * 1024;

/** The other kinds the sidebar lists. A file of a kind it doesn't list would land in the
 *  vault unseen. */
const LISTED_EXTS = new Set([".md", ".pdf", ".base", ".habits", ".node"]);

const extOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
};

/** Can a file of this name go into the vault — a kind the sidebar lists? */
export const importable = (name: string): boolean => IMAGE_EXTS.has(extOf(name)) || LISTED_EXTS.has(extOf(name));

/** A dropped file's name as it may sit in the vault: no control characters, none of
 *  the ones Windows refuses in a name, not hidden (a leading dot), no trailing dots or
 *  spaces, not a name Windows reserves (CON, NUL, COM1…). */
export function importName(name: string): string {
  let n = name.replace(/\p{Cc}/gu, "").replace(/[\\/:*?"<>|]/g, "-").trim();
  n = n.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(n)) n = `_${n}`;
  return n || "file";
}

/** `name`, or "name 2.ext", "name 3.ext"… — the first that no name in `taken` has. Those are
 *  folded (foldPath): a name the disk takes for one that's there, by its case or by how an
 *  "й" is kept, would be written over that file. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(foldPath(name))) return name;
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let i = 2; ; i++) {
    const next = `${base} ${i}${ext}`;
    if (!taken.has(foldPath(next))) return next;
  }
}

export interface DroppedFile {
  name: string;
  size: number;
  /** A folder (or an entry the drop gave no file for). */
  folder: boolean;
}

export type ImportSkip = "folder" | "type" | "size";

/** Which dropped files are copied and under what names (free in the target folder, whose
 *  names, folded, are `taken`, and among themselves), and which are left out and why. Pure. */
export function planImport(
  dropped: readonly DroppedFile[],
  taken: ReadonlySet<string>,
  max = IMPORT_MAX_BYTES,
): { copy: { index: number; name: string }[]; skip: { name: string; why: ImportSkip }[] } {
  const names = new Set(taken);
  const copy: { index: number; name: string }[] = [];
  const skip: { name: string; why: ImportSkip }[] = [];
  dropped.forEach((f, index) => {
    if (f.folder) { skip.push({ name: f.name, why: "folder" }); return; }
    const clean = importName(f.name);
    if (!importable(clean)) { skip.push({ name: f.name, why: "type" }); return; }
    if (f.size > max) { skip.push({ name: f.name, why: "size" }); return; }
    const name = freeName(clean, names);
    names.add(foldPath(name));
    copy.push({ index, name });
  });
  return { copy, skip };
}
