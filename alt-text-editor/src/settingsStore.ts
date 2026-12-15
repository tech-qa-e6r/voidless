// The app's single settings file (<appData>/settings.json), and the one-key write used
// all over the settings UI. Lives apart from App.tsx so extracted hooks can persist their
// own settings without importing the component that renders them.
//
// The file is reached only through the backend's settings_* commands
// (src-tauri/src/settings.rs), which know that one file: the store plugin they replace
// opened any path page code named, so a plugin could overwrite ~/.zshrc. `load(STORE_FILE)`
// keeps the plugin's call shape (get/set/delete/save), so call sites read as before.

import { invoke } from "@tauri-apps/api/core";

export const STORE_FILE = "settings.json";

export interface SettingsStore {
  /** undefined when the key isn't there (a stored null stays null). */
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  /** Whether the key was there. */
  delete(key: string): Promise<boolean>;
  /** Write now (a change is also written by itself shortly after, see AUTO_SAVE_MS). */
  save(): Promise<void>;
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

/** As the store plugin did by default: a change reaches the disk this long after the
 *  last one even without save() — a forgotten save() doesn't lose it on a crash. */
export const AUTO_SAVE_MS = 100;

/** The store over the backend commands (`call` is `invoke`; tests pass their own). */
export function createSettingsStore(call: Invoke, autoSaveMs = AUTO_SAVE_MS): SettingsStore {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancelAutoSave = () => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
  };
  const autoSave = () => {
    cancelAutoSave();
    timer = setTimeout(() => {
      timer = null;
      call("settings_save").catch((e: unknown) => console.warn("[settings] auto-save failed", e));
    }, autoSaveMs);
  };
  return {
    async get<T>(key: string) {
      const [value, found] = await call<[T, boolean]>("settings_get", { key });
      return found ? value : undefined;
    },
    async set(key, value) {
      await call("settings_set", { key, value });
      autoSave();
    },
    async delete(key) {
      const had = await call<boolean>("settings_delete", { key });
      if (had) autoSave();
      return had;
    },
    async save() {
      cancelAutoSave();
      await call("settings_save");
    },
  };
}

let shared: SettingsStore | null = null;

/** The settings store — one per app, like the plugin's cache by path. Only
 *  STORE_FILE exists: the backend has no other file to open. */
export async function load(file: string): Promise<SettingsStore> {
  if (file !== STORE_FILE) throw new Error(`No settings file "${file}"`);
  return (shared ??= createSettingsStore(invoke));
}

export async function persistSetting(key: string, value: number | string | boolean) {
  const store = await load(STORE_FILE);
  await store.set(key, value);
  await store.save();
}
