// The file watcher's paths against the paths the app holds.
//
// The watcher reports what the OS gives it: on Windows "C:\Users\me\Vault\Work\a.md",
// "\" only, while the app holds a file as the tree builds it — the vault root as picked,
// then "/" and the path inside ("C:\Users\me\Vault/Work/a.md"). Compared as they came, an
// open note never matched its own change on Windows: a synced edit wasn't shown, and the
// next keystroke saved the old text over it (its version went to a .conflict copy).

import { VAULT_META } from "./vaultMeta";
import { PDF_MARKS_FILE } from "./pdf/pdfMarks";
import { DATES_FILE } from "./noteDates";
import { AUTOMATION_JOURNAL } from "./automation/automationJournal";

/** One separator form: "\" made "/", runs of them one (a vault at a drive's root, "E:\",
 *  holds its notes as "E:\/Notes/a.md"). For comparing only — never a path to use. */
export const slashPath = (p: string): string => p.replace(/[\\/]+/g, "/");

/** Two paths naming one file, whatever separators each came with. */
export const samePath = (a: string, b: string): boolean => slashPath(a) === slashPath(b);

/** The part of `path` inside the vault, "/"-separated; null for the root itself or a
 *  path outside it. */
function relIn(root: string, path: string): string | null {
  const base = slashPath(root).replace(/\/$/, "");
  const p = slashPath(path);
  if (!p.startsWith(base + "/") || p.length === base.length + 1) return null;
  return p.slice(base.length + 1).replace(/\/$/, "");
}

/** A watcher path in the app's own form (the root as the app holds it + "/" + the path
 *  inside), the key the vault map and the tree use; null outside the vault. */
export function appPathOf(root: string, path: string): string | null {
  const rel = relIn(root, path);
  return rel === null ? null : `${root}/${rel}`;
}

// The app's own journals in the vault's root: their own code takes a change in (the
// colours, the PDF marks) or reads them when it needs them (dates, automations). None is
// in the tree or among the note texts.
const OWN_FILES = new Set([VAULT_META, PDF_MARKS_FILE, DATES_FILE, AUTOMATION_JOURNAL]);
// An iCloud stub, ".<name>.md.icloud": a note evicted from this disk — the scan notes it.
const ICLOUD_STUB = /^\.(.+\.md)\.icloud$/i;

/** A folder Windows keeps at a drive's root — a vault there ("D:\") holds them too, and so
 *  does a USB drive used on Windows, on a Mac: "System Volume Information" can never be
 *  listed ("Access is denied"), so every scan missed a folder; "$RECYCLE.BIN" holds
 *  deleted files under "$R…" names, whose alarms rang. Neither holds notes: the scan and
 *  the watcher skip them right under the vault's root. */
export const isDriveSystemFolder = (name: string): boolean => /^(system volume information|\$recycle\.bin)$/i.test(name);

/**
 * Whether a change at `path` can alter what the vault scan (App's loadFiles) finds — the
 * tree and the note texts. Not inside a hidden entry, which the scan skips: a dot-folder
 * (.git, .obsidian — written all the time while Obsidian or a git client runs alongside),
 * our own atomic-write temps (".a.md.tmp-…"), save an iCloud stub; not in node_modules
 * or target; not in a drive's system folders (isDriveSystemFolder); not one of the app's
 * own journals. A path outside the vault: can't tell, so yes.
 */
export function scanSees(root: string, path: string): boolean {
  const rel = relIn(root, path);
  if (rel === null) return true;
  const parts = rel.split("/");
  if (parts.length === 1 && OWN_FILES.has(parts[0])) return false;
  if (isDriveSystemFolder(parts[0])) return false;
  for (let i = 0; i < parts.length; i++) {
    const name = parts[i];
    if (name.startsWith(".")) return i === parts.length - 1 && ICLOUD_STUB.test(name);
    if (name === "node_modules" || name === "target") return false;
  }
  return true;
}

/** An event saying the OS dropped events (macOS FSEvents' MustScanSubDirs, under a big
 *  sync or git checkout): what changed under its path is unknown, so only a full scan
 *  can tell. It arrives as `type: "other"` with `attrs: { flag: "Rescan", info: "rescan:
 *  kernel dropped" }` — plugin-fs builds notify with serialization-compat-6, where the
 *  flag keeps its Rust name; the debouncer passes no other "other" event on. The flag is
 *  compared in any case, should notify's serde names change. */
export function needsRescan(event: { type?: unknown; attrs?: unknown }): boolean {
  const attrs = event.attrs as { flag?: unknown } | null | undefined;
  return event.type === "other" || String(attrs?.flag ?? "").toLowerCase() === "rescan";
}

/** Whether `path` lies inside the folder `dir` (not the folder itself), whatever
 *  separators each came with — an open note under a folder macOS asks to rescan. */
export const isInside = (dir: string, path: string): boolean => relIn(dir, path) !== null;

/** What burstUnchanged asks about a path (in the app's form, appPathOf). */
export interface BurstLookup {
  /** The text the app holds for a note (the vault map); undefined for anything else. */
  held: (path: string) => string | undefined;
  /** Whether the tree lists the path, as a file or a folder. */
  listed: (path: string) => boolean;
  /** The note's text on disk; rejects when it's gone. */
  read: (path: string) => Promise<string>;
  /** Whether a folder is there on disk; false or a rejection when it isn't. */
  isFolder: (path: string) => Promise<boolean>;
}

/** A bigger burst isn't checked path by path: the full scan is cheaper then. */
export const BURST_CHECK_MAX = 50;

/**
 * Whether a burst of watcher paths leaves what the vault scan finds as the app holds it
 * already, so the full rescan (a read of every note) can be skipped. Only when each
 * path is listed in the tree and is either a note whose text on disk is the text held
 * (our own save's echo, mostly) or a folder still there with a path inside it in the
 * same burst (Windows reports the folder of a file written in it). A folder alone is a
 * change of its own: one replaced in a single move reports only itself. So is a path
 * the tree doesn't list (a new file; a note written back after it was deleted
 * elsewhere, which the map holds again but the tree doesn't), a picture or a PDF, a
 * path outside the vault, or more than BURST_CHECK_MAX paths.
 */
export async function burstUnchanged(root: string, paths: string[], at: BurstLookup): Promise<boolean> {
  if (paths.length > BURST_CHECK_MAX) return false;
  const items: string[] = [];
  for (const p of paths) {
    const item = appPathOf(root, p);
    if (item === null || !at.listed(item)) return false;
    items.push(item);
  }
  const checks = items.map((p) => {
    const text = at.held(p);
    if (text !== undefined) return at.read(p).then((disk) => disk === text, () => false);
    if (!items.some((q) => q.startsWith(p + "/"))) return Promise.resolve(false);
    return at.isFolder(p).then((yes) => yes === true, () => false);
  });
  return (await Promise.all(checks)).every(Boolean);
}
