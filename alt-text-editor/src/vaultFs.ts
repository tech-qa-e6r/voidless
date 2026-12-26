// Disk writes, confined to the open vault by the Rust side (src-tauri/src/vault.rs).
// Same names and call shapes as the @tauri-apps/plugin-fs functions they replace,
// which the webview is no longer allowed to call: a plugin-fs write grant can't be
// narrowed to a vault chosen at runtime, so it had to cover all of $HOME. Reads
// (readTextFile, readDir, stat, exists, watch) still come from plugin-fs.
import { invoke } from "@tauri-apps/api/core";
import { t } from "./i18n";

/** Told of every text write and rename that went through — the note-dates journal
 *  (noteDatesStore.ts) keeps its hashes and paths in step with what the app wrote.
 *  Byte writes (pasted images, Duplicate, Undo of a binary file) aren't reported. */
export interface VaultWriteListener {
  wrote(path: string, contents: string): void;
  renamed(from: string, to: string): void;
}
let writeListener: VaultWriteListener | null = null;
export function setVaultWriteListener(listener: VaultWriteListener | null): void {
  writeListener = listener;
}

/** Atomic (temp file + rename) and only inside the vault. */
export const writeTextFile = async (path: string, contents: string): Promise<void> => {
  await invoke("vault_write_text", { path, contents });
  try { writeListener?.wrote(path, contents); } catch (e) { console.error("write listener failed:", e); }
};

/** Atomic (temp file + rename) and only inside the vault. */
export const writeFile = (path: string, data: Uint8Array): Promise<void> =>
  invoke("vault_write_bytes", data, { headers: { path: encodeURIComponent(path) } });

/** Both ends must be inside the vault; an existing target is refused (only the entry
 *  itself under another case or letter composition may be there). */
export const rename = async (from: string, to: string): Promise<void> => {
  await invoke("vault_rename", { from, to });
  try { writeListener?.renamed(from, to); } catch (e) { console.error("rename listener failed:", e); }
};

export const mkdir = (path: string, options?: { recursive?: boolean }): Promise<void> =>
  invoke("vault_mkdir", { path, recursive: !!options?.recursive });

/** Permanent delete of one file — for the app's own temp files only. Anything the
 *  user deletes goes to the OS trash via the `trash_paths` command. */
export const remove = (path: string): Promise<void> => invoke("vault_remove", { path });

/** A failed write, rename or mkdir as the user reads it. vault.rs refuses a new name
 *  Windows can't hold ("Misc.", "con.md") in English, with a "forbidden:" tag for code:
 *  that one comes in the UI's language; anything else (an OS error) goes as it is. */
export function vaultErrorText(e: unknown): string {
  const text = e instanceof Error ? e.message : String(e);
  const name = /^forbidden: Windows can't use the name "(.*)"$/s.exec(text)?.[1];
  return name === undefined ? text : t("Windows can't use the name “{name}”", { name });
}
