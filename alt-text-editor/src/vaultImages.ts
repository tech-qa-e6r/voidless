// Image embeds that don't encode a location: `![[shot.png]]`.
//
// A relative path breaks the moment either end moves — and moves made outside the
// app (Finder, Obsidian, a sync from another device) never run our rewrite code at
// all. Resolving by filename against the whole vault removes the problem instead of
// patching it: neither the note nor the image has a fixed home any more.
//
// Same syntax Obsidian uses, so the vault keeps rendering there.

/** The pictures the app shows (the sidebar lists, the preview opens, a drop copies in). */
export const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]);

/** `![[name.png]]` / `![[name.png|400]]`. Name may contain spaces and slashes. Obsidian's
 *  `|400x300` is taken too, by its width (the height follows the picture's own shape). */
export const EMBED_RE = /!\[\[([^[\]\n|]+)(?:\|(\d+)(?:x\d+)?)?\]\]/g;

/** A picture name `![[…]]` can't spell: "[" "]" and "|" end the embed early. "#" and "^"
 *  are fine here — the embed finds its picture by the whole name (unlike a note's [[…]],
 *  where they start a heading or a block; editorUtils' unlinkableName). */
export const unembeddableName = (name: string): boolean => /[[\]|\n]/.test(name);

export interface ParsedEmbed { name: string; width: number | null }

/** Parse the inside of an embed (`shot.png|400`). Returns null if it's empty. */
export function parseEmbed(inner: string): ParsedEmbed | null {
  const trimmed = inner.trim();
  if (!trimmed) return null;
  const bar = trimmed.lastIndexOf("|");
  if (bar === -1) return { name: trimmed, width: null };
  const width = parseInt(trimmed.slice(bar + 1), 10);
  const name = trimmed.slice(0, bar).trim();
  if (!name) return null;
  return isNaN(width) ? { name: trimmed, width: null } : { name, width };
}

/** Serialize back to markdown — the inverse of parseEmbed. */
export const serializeEmbed = (name: string, width: number | null): string =>
  width ? `![[${name}|${width}]]` : `![[${name}]]`;

const norm = (p: string) => p.replace(/\\/g, "/");
const basename = (p: string) => norm(p).split("/").pop() ?? "";
const dirname = (p: string) => { const n = norm(p); return n.slice(0, n.lastIndexOf("/")); };

/** The type a picture's bytes go into a blob with, by its extension. An SVG needs its
 *  real one: raster bytes are sniffed whatever the type says, but a blob typed
 *  "image/svg" (no "+xml") never decodes, so an .svg showed as an empty box. */
export function imageMime(path: string): string {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (ext === "svg") return "image/svg+xml";
  if (ext === "jpg") return "image/jpeg";
  return `image/${ext || "png"}`;
}

/**
 * Find the vault file an embed name refers to.
 *
 * A name containing a slash is treated as a path suffix (`sub/shot.png`), which is
 * how a user disambiguates two files sharing a basename. Otherwise it matches on
 * basename; when several files match, the one sitting next to the note wins, so a
 * per-folder attachment beats a same-named file across the vault.
 */
export function resolveVaultImage(
  imagePaths: string[],
  name: string,
  fromPath: string | null,
): string | undefined {
  // Spelled exactly as the file first; failing that, in any case and Unicode form, as
  // Obsidian finds it and both systems' disks take it: `shot.png` is `Shot.PNG`, and a
  // typed (composed) "й" is the decomposed one a Mac zip or an old HFS+ disk left.
  const exact = resolveVaultImageBy(imagePaths, name, fromPath, (p) => p);
  // A name with no extension (`![[Note]]`, a note's transclusion) names no picture in
  // any spelling: not folded again over every picture, on each keystroke and caret move.
  if (exact !== undefined || !/\.[^./\\]+$/.test(name.trim())) return exact;
  return resolveVaultImageBy(imagePaths, name, fromPath, (p) => p.normalize("NFC").toLowerCase());
}

function resolveVaultImageBy(
  imagePaths: string[],
  name: string,
  fromPath: string | null,
  fold: (p: string) => string,
): string | undefined {
  const wanted = fold(norm(name.trim()));
  if (!wanted) return undefined;

  if (wanted.includes("/")) {
    const bySuffix = imagePaths.find((p) => {
      const n = fold(norm(p));
      return n === wanted || n.endsWith(`/${wanted}`);
    });
    if (bySuffix) return bySuffix;
  }

  const matches = imagePaths.filter((p) => fold(basename(p)) === wanted);
  if (matches.length <= 1) return matches[0];

  if (fromPath) {
    const dir = dirname(fromPath);
    const sameDir = matches.find((p) => dirname(p) === dir);
    if (sameDir) return sameDir;
  }
  return matches[0];
}
