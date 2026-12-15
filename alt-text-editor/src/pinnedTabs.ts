// Pinned tabs: a pinned tab can't be closed by accident (× / middle click / Cmd+W) —
// it has to be unpinned first. Kept by file path, app-wide, so the pin follows the
// file when its tab is dragged to another pane and survives a restart.

import { STORE_FILE, load } from "./settingsStore";

const KEY = "pinnedTabs";

let pinned = new Set<string>();
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((fn) => fn());

async function persist() {
  try {
    const store = await load(STORE_FILE);
    await store.set(KEY, [...pinned]);
    await store.save();
  } catch (e) { console.error("[pinnedTabs] save failed", e); }
}

export async function loadPinnedTabs(): Promise<void> {
  try {
    const store = await load(STORE_FILE);
    const saved = await store.get<string[]>(KEY);
    if (Array.isArray(saved)) { pinned = new Set(saved); emit(); }
  } catch (e) { console.error("[pinnedTabs] load failed", e); }
}

export const isPinned = (path: string) => pinned.has(path);

/** Snapshot for useSyncExternalStore — a new Set on every change. */
export const getPinnedSnapshot = () => pinned;

export function subscribePinned(fn: () => void): () => void {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function setPinned(path: string, on: boolean): void {
  if (pinned.has(path) === on) return;
  pinned = new Set(pinned);
  if (on) pinned.add(path); else pinned.delete(path);
  emit();
  void persist();
}

/** Re-point pins after a move/rename (file or folder prefix). */
export function remapPinnedPaths(set: ReadonlySet<string>, oldPath: string, newPath: string): Set<string> {
  const out = new Set<string>();
  for (const p of set) {
    out.add(p === oldPath ? newPath : p.startsWith(oldPath + "/") ? newPath + p.slice(oldPath.length) : p);
  }
  return out;
}

/** Drop pins for a deleted file or folder. */
export function dropPinnedPaths(set: ReadonlySet<string>, pathOrDir: string): Set<string> {
  return new Set([...set].filter((p) => p !== pathOrDir && !p.startsWith(pathOrDir + "/")));
}

function replaceAll(next: Set<string>) {
  if (next.size === pinned.size && [...next].every((p) => pinned.has(p))) return;
  pinned = next;
  emit();
  void persist();
}

export const retargetPinned = (oldPath: string, newPath: string) => replaceAll(remapPinnedPaths(pinned, oldPath, newPath));
export const forgetPinned = (pathOrDir: string) => replaceAll(dropPinnedPaths(pinned, pathOrDir));
