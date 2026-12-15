import { BaseRecord } from "./types";

export type FolderFilterMode = "include" | "exclude";

// True if a record's folder is the selected folder or nested under it.
// "" selects only root-level notes (not the whole tree).
export function folderIsUnder(recFolder: string, selected: string): boolean {
  if (selected === "") return recFolder === "";
  return recFolder === selected || recFolder.startsWith(selected + "/");
}

// All folders present in the records plus their ancestors, sorted; "" = root level.
export function deriveFolders(records: BaseRecord[]): string[] {
  const set = new Set<string>();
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
