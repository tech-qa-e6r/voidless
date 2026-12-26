export interface BaseConfig {
  folder: string;
  columns?: string[];
  groupBy?: string;
  groupOrder?: string[];
  defaultView?: "table" | "cards";
  /** Card order inside columns: a field, or absent = manual (`cardOrder`). */
  sortBy?: string;
  /** `sortBy` reversed: "desc" — the last of a field's options on top (a template listing
   *  Low…High puts High first), Z→A, newest first. Absent = ascending. */
  sortDir?: "asc" | "desc";
  /** Manual card order, paths relative to the vault. */
  cardOrder?: string[];
  title?: string;
  // Folder filter (UI-driven, persisted to the .base file). Paths are relative
  // to the aggregation root (`folder`). Empty/absent list = no folder filtering.
  folderFilterMode?: "include" | "exclude";
  folderFilter?: string[];
}

export interface BaseRecord {
  _path: string;
  _name: string;
  _folder: string; // folder of this note, relative to the base root ("" = root level)
  [key: string]: unknown;
}
