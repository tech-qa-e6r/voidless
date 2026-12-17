import { BaseRecord } from "./types";

export type FolderFilterMode = "include" | "exclude";

// True if a record's folder is the selected folder or nested under it.
// "" selects only root-level notes (not the whole tree).
export function folderIsUnder(recFolder: string, selected: string): boolean {
  if (selected === "") return recFolder === "";
  return recFolder === selected || recFolder.startsWith(selected + "/");
}

// The folders the filter offers, sorted: every folder the board's scan walked (`scanned`,
// empty ones too — built from the notes alone, a folder without one wasn't listed), plus
// the notes' folders and their ancestors; "" = root level, listed when notes lie there.
export function deriveFolders(records: BaseRecord[], scanned: string[] = []): string[] {
  const set = new Set<string>(scanned);
  for (const r of records) {
    const f = r._folder ?? "";
    set.add(f);
    let parts = f ? f.split("/") : [];
    while (parts.length > 1) {
      parts = parts.slice(0, -1);
      set.add(parts.join("/"));
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

// Whether a record passes the folder filter. Empty selection = no filtering.
export function recordPassesFolderFilter(
  recFolder: string,
  mode: FolderFilterMode,
  selected: string[],
): boolean {
  if (selected.length === 0) return true;
  const inSelected = selected.some((f) => folderIsUnder(recFolder, f));
  return mode === "exclude" ? !inSelected : inSelected;
}
