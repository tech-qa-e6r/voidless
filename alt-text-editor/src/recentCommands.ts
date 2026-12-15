// The commands run last, newest first — shared by ⌘P (they open its list and break ties
// when typing) and the "/" menu (its "Recent" group). Kept in the store as `recentCommands`.
import { STORE_FILE, load } from "./settingsStore";

const RECENT_KEY = "recentCommands";
const KEEP = 10;
let recent: string[] = [];
let loading: Promise<void> | null = null;

/** Reads the list from the store once; later calls return the same promise. */
export function loadRecent(): Promise<void> {
  loading ??= (async () => {
    try {
      const saved = await (await load(STORE_FILE)).get<string[]>(RECENT_KEY);
      if (Array.isArray(saved)) recent = saved.filter((x) => typeof x === "string").slice(0, KEEP);
    } catch { /* no store yet */ }
  })();
  return loading;
}

/** The ids run last, newest first. */
export const recentCommandIds = (): readonly string[] => recent;

/** A command just ran (from ⌘P or "/"): it goes to the front. */
export function rememberRun(id: string): void {
  recent = [id, ...recent.filter((x) => x !== id)].slice(0, KEEP);
  void (async () => {
    try { const store = await load(STORE_FILE); await store.set(RECENT_KEY, recent); await store.save(); } catch { /* not kept this time */ }
  })();
}

/** The "/" menu's order: up to `n` of its commands run lately (newest first), then the
 *  rest in their own order, without the ones already above. Pure — see tests. */
export function slashOrder<T extends { id: string }>(cmds: readonly T[], recentIds: readonly string[], n = 5): { recent: T[]; rest: T[] } {
  const byId = new Map<string, T>();
  for (const c of cmds) if (!byId.has(c.id)) byId.set(c.id, c);
  const top: T[] = [];
  for (const id of recentIds) {
    const c = byId.get(id);
    if (c && !top.includes(c)) top.push(c);
    if (top.length >= n) break;
  }
  const taken = new Set(top);
  return { recent: top, rest: cmds.filter((c) => !taken.has(c)) };
}
