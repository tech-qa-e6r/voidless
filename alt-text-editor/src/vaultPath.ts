// Paths that vault text spells out — a note's `![](…)`, a board's `folder:`, a template's
// `_fileName:` — checked against the open vault before anything touches the disk. Pure and
// lexical, with no I/O on purpose: plugin-fs looks at a path (exists, is_symlink) before its
// scope refuses it, and on Windows a look at //host/share is an SMB connection to that host —
// a read receipt and the user's NTLM hash for whoever wrote the note. Tests:
// autotests/unit/vaultPath.test.ts.

/**
 * `path` with "/" for separators and "." / ".." resolved, or null when it isn't a plain
 * absolute path: relative, drive-relative ("C:foo"), a device path (\\?\…, \\.\…), a URL
 * (file://…), a ".." above its top, or a name of dots and spaces only ("...", ". .", ".. " —
 * Windows trims some of them into "." or ".."). A UNC path (//host/share/…) keeps its host
 * and share as its top, so only a vault on that same share contains it.
 */
export function plainAbsolute(path: string): string | null {
  if (path.includes("\0")) return null;
  const p = path.replace(/\\/g, "/");
  let top: string;
  let rest: string;
  if (p.startsWith("//")) {
    const unc = /^\/\/([^/]+)\/([^/]+)(\/.*)?$/.exec(p);
    if (!unc || unc[1] === "?" || unc[1] === ".") return null;
    top = `//${unc[1]}/${unc[2]}`;
    rest = unc[3] ?? "";
  } else if (/^[A-Za-z]:\//.test(p)) {
    top = p.slice(0, 2);
    rest = p.slice(2);
  } else if (p.startsWith("/")) {
    top = "";
    rest = p;
  } else {
    return null;
  }
  const names: string[] = [];
  for (const name of rest.split("/")) {
    if (name === "" || name === ".") continue;
    if (name === "..") {
      if (!names.length) return null;
      names.pop();
    } else if (/^[. ]+$/.test(name)) {
      return null;
    } else {
      names.push(name);
    }
  }
  return `${top}/${names.join("/")}`;
}

/** A path or a name as the disk compares it. macOS and Windows don't tell "Vault" from
 *  "vault", and macOS doesn't tell an "й" kept as one character (a keyboard's, an AI's) from
 *  one kept as two, "и" and its breve (Finder's). Names written by different hands are
 *  compared by this. */
export const foldPath = (path: string) => path.normalize("NFC").toLowerCase();

/** Is `path` the vault root or inside it — lexically (see plainAbsolute), without case.
 *  False when either one isn't a plain absolute path, or no vault is open. */
export function insideVault(root: string | null | undefined, path: string): boolean {
  const r = root ? plainAbsolute(root) : null;
  const p = plainAbsolute(path);
  if (r === null || p === null) return false;
  const fr = foldPath(r);
  const fp = foldPath(p);
  return fp === fr || fp.startsWith(fr.endsWith("/") ? fr : `${fr}/`);
}

/** The file a note names (a picture's `![](src)`) as the path to read: relative to the
 *  note's folder `fromDir`, or absolute — null unless it lands inside the vault. A file://
 *  URL and a drive-relative "C:pic.png" are no file of the vault. */
export function resolveInVault(root: string | null | undefined, fromDir: string, ref: string): string | null {
  const r = ref.replace(/\\/g, "/");
  if (/^file:/i.test(r) || /^[A-Za-z]:(?!\/)/.test(r)) return null;
  const absolute = r.startsWith("/") || /^[A-Za-z]:\//.test(r);
  const path = plainAbsolute(absolute ? r : `${fromDir.replace(/\\/g, "/")}/${r}`);
  return path !== null && insideVault(root, path) ? path : null;
}
