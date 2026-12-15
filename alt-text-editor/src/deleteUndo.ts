// "Undo" on the toast after a delete. The files went to the system Trash, and nothing
// brings them back from there on every system — so what is deleted is read first, and
// Undo writes it back. Only within limits: a folder of photos isn't worth holding in
// memory; past them the toast has no Undo, and the Trash still has everything.

export interface UndoFile { path: string; data: string | Uint8Array }
export interface UndoBackup { dirs: string[]; files: UndoFile[] }

/** What it takes to read the items about to be deleted. */
export interface ReadFs {
  stat(path: string): Promise<{ isDirectory: boolean; size: number }>;
  readDir(path: string): Promise<{ name: string; isDirectory: boolean }[]>;
  readFile(path: string): Promise<Uint8Array>;
}
/** What it takes to write them back. */
export interface WriteFs {
  exists(path: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  writeTextFile(path: string, data: string): Promise<void>;
  writeFile(path: string, data: Uint8Array): Promise<void>;
}

const TEXT = /\.(md|base|habits|txt|json|canvas|csv|ya?ml|excalidraw|css|js|ts|html?)$/i;
export const UNDO_LIMITS = { bytes: 25 * 1024 * 1024, files: 1000 };
/** Hidden files a folder can hold that nobody misses: Finder's .DS_Store, the ._ files
 *  macOS leaves on other disks, our own atomic-write temps. The Trash keeps them anyway. */
const JUNK = /^(\.DS_Store|\._.+|\..+\.tmp-[0-9a-f]+-[0-9a-f]+)$/i;
/** Hidden entries that can't come back as they were: a code folder (the backend writes
 *  nothing into CODE_DIRS, vault.rs — a restore stopped halfway, an empty folder left)
 *  and an iCloud placeholder of a note not downloaded (written back, a stray file, not
 *  the note). Other hidden ones are tried: on Windows a `.gitkeep` reads and writes
 *  like any file; on macOS the app can't read a dot entry, and that read fails. */
const LOST = /^(\.(git|obsidian|plugins|vscode|claude|idea|zed|cursor|husky|devcontainer)|\..+\.icloud)$/i;
// Text goes back through the text write (the dates journal hears of a note) only when it
// is UTF-8 — its BOM kept: the plain decode dropped an Excel CSV's BOM and turned a
// cp1251 note into U+FFFD. Anything else goes back byte for byte.
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Everything under `paths` (files, and folders whole), or null when it's past the
 *  limits or something can't be read — or can't be brought back whole (LOST). Folders
 *  come before what's inside them. */
export async function collectForUndo(paths: string[], fs: ReadFs, limits = UNDO_LIMITS): Promise<UndoBackup | null> {
  const backup: UndoBackup = { dirs: [], files: [] };
  let bytes = 0;
  const visit = async (path: string): Promise<boolean> => {
    const info = await fs.stat(path);
    if (info.isDirectory) {
      backup.dirs.push(path);
      for (const entry of await fs.readDir(path)) {
        if (JUNK.test(entry.name)) continue;
        if (LOST.test(entry.name)) return false;
        if (!(await visit(`${path}/${entry.name}`))) return false;
      }
      return true;
    }
    bytes += info.size;
    if (bytes > limits.bytes || backup.files.length + 1 > limits.files) return false;
    const raw = await fs.readFile(path);
    let data: string | Uint8Array = raw;
    if (TEXT.test(path)) { try { data = UTF8.decode(raw); } catch { /* not UTF-8: as bytes */ } }
    backup.files.push({ path, data });
    return true;
  };
  try {
    for (const p of paths) if (!(await visit(p))) return null;
  } catch {
    return null;
  }
  return backup;
}

/** The part of a backup at or under `roots`: a Trash that took some of the items and
 *  refused the rest — only what went comes back with Undo (what stayed may be deleted
 *  on its own since, and isn't the Undo's to bring back). */
export function backupUnder(backup: UndoBackup, roots: readonly string[]): UndoBackup {
  const under = (p: string) => roots.some((r) => p === r || p.startsWith(`${r}/`));
  return { dirs: backup.dirs.filter(under), files: backup.files.filter((f) => under(f.path)) };
}

/** Write the backup back; what's been made at a path meanwhile is left alone. The
 *  number of files written. */
export async function restoreBackup(backup: UndoBackup, fs: WriteFs): Promise<number> {
  for (const dir of backup.dirs) if (!(await fs.exists(dir))) await fs.mkdir(dir);
  let written = 0;
  for (const f of backup.files) {
    if (await fs.exists(f.path)) continue;
    if (typeof f.data === "string") await fs.writeTextFile(f.path, f.data);
    else await fs.writeFile(f.path, f.data);
    written++;
  }
  return written;
}
