// Wiki links that keep pointing at the same note after it is renamed or moved — or
// after the note holding them moves. Obsidian rewrites them; without this a rename
// left every [[Old name]] in the vault dead, block links included. Pure — see tests.

import { resolveWikiLink } from "./editorUtils";
import { foldPath } from "./vaultPath";

/** A file or a folder going from one path to another. */
export interface PathMove { from: string; to: string }

/** Where `p` is after `move`. */
export function pathAfterMove(p: string, move: PathMove): string {
  if (p === move.from) return move.to;
  if (p.startsWith(`${move.from}/`)) return move.to + p.slice(move.from.length);
  return p;
}

// [[target#anchor|alias]] and ![[embed|width]]; in a table cell the alias bar is "\|".
const LINK_RE = /(!?)\[\[([^[\]\n]+?)\]\]/g;
const PARTS_RE = /^([^#|\\]*?)((?:#.*?)?)((?:\\?\|.*)?)$/;

/** Fenced blocks and code spans: a [[…]] there is text, not a link. */
function codeRanges(text: string): [number, number][] {
  const out: [number, number][] = [];
  let fenceFrom = -1;
  let pos = 0;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      if (fenceFrom < 0) fenceFrom = pos;
      else { out.push([fenceFrom, pos + line.length]); fenceFrom = -1; }
    }
    pos += line.length + 1;
  }
  if (fenceFrom >= 0) out.push([fenceFrom, text.length]);
  for (const m of text.matchAll(/(`+)[^`\n]+?\1/g)) out.push([m.index!, m.index! + m[0].length]);
  return out;
}

const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));

/** The text naming `path` in a link, written the way `old` was: a bare name unless
 *  another file answers to it too (then the shortest path only it answers to — a note
 *  in the same folder wins a tie, as the editor resolves it), the full vault path if
 *  `old` was a path, and ".md" only if `old` had it. */
function linkTargetFor(path: string, old: string, pathsAfter: string[], from: string, vaultRoot: string): string {
  const rel = path.startsWith(`${vaultRoot}/`) ? path.slice(vaultRoot.length + 1) : path;
  const name = (s: string) => (/\.md$/i.test(old) ? s : s.replace(/\.md$/i, ""));
  if (old.includes("/")) return name(rel);
  const bare = (p: string) => p.replace(/\.md$/i, "");
  const answering = (candidate: string) => pathsAfter.filter((p) => bare(p).endsWith(`/${bare(candidate)}`)).length;
  const parts = rel.split("/");
  for (let k = 1; k <= parts.length; k++) {
    const candidate = name(parts.slice(-k).join("/"));
    if (resolveWikiLink(pathsAfter, candidate, from) !== path) continue;
    if (answering(candidate) === 1 || (k === 1 && dirOf(path) === dirOf(from))) return candidate;
  }
  return name(rel);
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/**
 * For one move, a function giving a note's text (the note at `notePath` before the
 * move) with every link that pointed at something the move took elsewhere pointing at
 * it again. Links that still resolve right are left exactly as written; so are ones
 * that pointed nowhere. `pathsBefore` is every file in the vault before the move —
 * notes, pictures, boards. Set up once per move: a vault has thousands of links.
 */
export function linkRewriter(move: PathMove, pathsBefore: string[], vaultRoot: string): (text: string, notePath: string) => string {
  const pathsAfter = pathsBefore.map((p) => pathAfterMove(p, move));
  // Only a name the move touched can resolve differently now: a moved file's old name,
  // its new one (a namesake may now win), or any path through a moved folder. Folded,
  // as links resolve.
  const touched = new Set<string>();
  const key = (p: string) => foldPath(baseName(p));
  pathsBefore.forEach((p, i) => { if (pathsAfter[i] !== p) { touched.add(key(p)); touched.add(key(pathsAfter[i])); } });
  return (text, notePath) => {
    if (!text.includes("[[") || touched.size === 0) return text;
    const noteAfter = pathAfterMove(notePath, move);
    const noteMoved = noteAfter !== notePath;
    const code = codeRanges(text);
    return text.replace(LINK_RE, (whole: string, bang: string, inner: string, offset: number) => {
      const parts = PARTS_RE.exec(inner);
      if (!parts) return whole;
      const [, raw, anchor, alias] = parts;
      let target = raw.trim();
      if (!target) return whole; // [[#heading]]: a spot in this very note
      // [[C# tips]] with no note "C": the note named "C# tips" (made outside the app), as a
      // click opens it (EditorPane) — its rename left the link as it was, dead.
      const named = anchor ? `${raw}${anchor}`.trim() : "";
      if (!noteMoved && !target.includes("/") && !touched.has(key(target)) && !(named && touched.has(key(named)))) return whole;
      if (code.some(([a, b]) => offset >= a && offset < b)) return whole;
      let before = resolveWikiLink(pathsBefore, target, notePath);
      let sub = anchor;
      if (!before && named) {
        before = resolveWikiLink(pathsBefore, named, notePath);
        target = named;
        sub = "";
      }
      if (!before) return whole;
      const want = pathAfterMove(before, move);
      if (resolveWikiLink(pathsAfter, target, noteAfter) === want) return whole;
      return `${bang}[[${linkTargetFor(want, target, pathsAfter, noteAfter, vaultRoot)}${sub}${alias}]]`;
    });
  };
}

/** `linkRewriter` for a single note. */
export function rewriteLinksForMove(
  text: string, notePath: string, move: PathMove, pathsBefore: string[], vaultRoot: string,
): string {
  return linkRewriter(move, pathsBefore, vaultRoot)(text, notePath);
}
