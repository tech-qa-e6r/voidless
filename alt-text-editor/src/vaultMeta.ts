// Colours and icons travel with the vault: `_vault-meta.json` in its root, keyed by the
// path inside the vault, reaches the user's other computers through their own cloud
// folder. In the app (and the store's itemColors/itemIcons) they're keyed by absolute path
// as the file tree builds it: the vault root as the app holds it + "/" + the path inside
// it — on Windows "C:\Users\me\Vault/Work", so a "\" root isn't normalised there.
// Outline icons ("lucide:…", itemIcon.ts) are in the file's own `lineIcons`: a version from
// before them reads only `icons`, and would show their text in place of the item's icon.
// Pure logic; App.tsx reads and writes the file.

export const VAULT_META = "_vault-meta.json";

export type PathMap = Record<string, string>;
export interface VaultMeta { colors: PathMap; icons: PathMap }

const prefixOf = (vaultRoot: string) => vaultRoot.replace(/\\/g, "/") + "/";

export const vaultMetaPath = (vaultRoot: string) => prefixOf(vaultRoot) + VAULT_META;

/** Whether a path the file watcher reported is this vault's meta file (Windows reports "\"). */
export function isVaultMetaPath(vaultRoot: string, path: string): boolean {
  return path.replace(/\\/g, "/") === vaultMetaPath(vaultRoot);
}

const slashed = (p: string) => p.replace(/\\/g, "/");

function relativeTo(vaultRoot: string, map: PathMap): PathMap {
  const prefix = prefixOf(vaultRoot);
  const own = vaultRoot + "/";
  const out: PathMap = {};
  // A key in the app's own form wins over an old "/"-only twin of it (see withoutTwins).
  const keys = Object.keys(map).sort((a, b) => Number(a.startsWith(own)) - Number(b.startsWith(own)));
  for (const p of keys) {
    const np = slashed(p);
    if (np.startsWith(prefix)) out[np.slice(prefix.length)] = map[p];
  }
  return out;
}

/** The file's text for the entries inside this vault (other vaults' stay out); written
 *  with "/" whichever computer writes it. */
export function serializeVaultMeta(vaultRoot: string, colors: PathMap, icons: PathMap): string {
  const all = Object.entries(relativeTo(vaultRoot, icons));
  const isLine = ([, v]: [string, string]) => v.startsWith("lucide:");
  const lineIcons = Object.fromEntries(all.filter(isLine));
  return JSON.stringify({
    colors: relativeTo(vaultRoot, colors),
    icons: Object.fromEntries(all.filter((e) => !isLine(e))),
    ...(Object.keys(lineIcons).length && { lineIcons }),
  }, null, 2);
}

function absoluteIn(vaultRoot: string, raw: unknown): PathMap {
  const out: PathMap = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [rel, v] of Object.entries(raw)) if (typeof v === "string") out[`${vaultRoot}/${slashed(rel)}`] = v;
  return out;
}

/** The file's maps keyed as the app keys them (the root as it holds it + "/" + the path
 *  inside); empty for a broken file (a cloud client caught halfway through writing it, say). */
export function parseVaultMeta(vaultRoot: string, text: string): VaultMeta {
  let data: { colors?: unknown; icons?: unknown; lineIcons?: unknown } | null;
  try { data = JSON.parse(text); } catch { return { colors: {}, icons: {} }; }
  if (!data || typeof data !== "object") return { colors: {}, icons: {} };
  return { colors: absoluteIn(vaultRoot, data.colors), icons: { ...absoluteIn(vaultRoot, data.icons), ...absoluteIn(vaultRoot, data.lineIcons) } };
}

/** `map` without the keys that only repeat another one with "\" turned into "/": an older
 *  start-up merge keyed Windows entries "C:/Users/me/Vault/Work" beside the tree's
 *  "C:\Users\me\Vault/Work" — never shown, and folded into the file as the same entry. */
export function withoutTwins(map: PathMap): PathMap {
  const twins = new Set(Object.keys(map).filter((k) => k.includes("\\")).map(slashed));
  return Object.fromEntries(Object.entries(map).filter(([k]) => k.includes("\\") || !twins.has(k)));
}

/** The file over the stored maps: its entries win, one only here stays (a colour removed
 *  on another computer comes back — as it did with the old Drive sync); old "/"-only
 *  twins go (withoutTwins). null when that changes nothing. */
export function mergeVaultMeta(stored: VaultMeta, file: VaultMeta): VaultMeta | null {
  const merged = { colors: withoutTwins({ ...stored.colors, ...file.colors }), icons: withoutTwins({ ...stored.icons, ...file.icons }) };
  const same = (a: PathMap, b: PathMap) => Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k, v]) => b[k] === v);
  return same(merged.colors, stored.colors) && same(merged.icons, stored.icons) ? null : merged;
}

// The file's text as this app last wrote or took it in, per vault. The watcher skips that
// text: the echo of our own write, or an older write of ours read while the next one is on
// its way — taking that would bring back a colour that was just removed. Marked only after
// a write lands, so until then the older text still counts as ours.
const known = new Map<string, string>();

export function markVaultMetaKnown(vaultRoot: string, text: string): void {
  known.set(prefixOf(vaultRoot), text);
}

export function isVaultMetaKnown(vaultRoot: string, text: string): boolean {
  return known.get(prefixOf(vaultRoot)) === text;
}
