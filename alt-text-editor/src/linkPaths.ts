// Relative-path bookkeeping for markdown links/images.
//
// Pasted screenshots are stored as paths relative to the note that owns them
// (see handleImagePaste in EditorPane). Moving the note therefore invalidates
// every one of those links unless the body is rewritten — that rewrite lives
// here so it stays pure and testable.

import { fenceOpenLen, isFenceCloser } from "./plugins/markdownBlocks";

export const normSlashes = (p: string): string => p.replace(/\\/g, "/");

/** Collapse "." and ".." segments. Leading ".." are kept (they escape the root). */
export function normalizePath(p: string): string {
  const parts = normSlashes(p).split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (seg === "." || seg === "") continue;
    if (seg === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(seg);
  }
  const leadingSlash = normSlashes(p).startsWith("/") ? "/" : "";
  return leadingSlash + out.join("/");
}

export function computeRelativePath(fromDir: string, toAbsolute: string): string {
  const from = normalizePath(fromDir).split("/").filter(Boolean);
  const to = normalizePath(toAbsolute).split("/").filter(Boolean);
  let i = 0;
  while (i < from.length && i < to.length && from[i] === to[i]) i++;
  const ups = from.length - i;
  return [...Array(ups).fill(".."), ...to.slice(i)].join("/");
}

/**
 * True for targets that must never be rewritten: URLs, protocol-relative,
 * absolute POSIX/Windows paths, in-document anchors and mail/data URIs.
 */
export function isExternalTarget(target: string): boolean {
  const t = target.trim();
  if (!t) return true;
  if (t.startsWith("#")) return true;
  if (t.startsWith("/") || t.startsWith("//")) return true;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(t)) return true; // http:, mailto:, data:, C: …
  return false;
}

const isInside = (abs: string, root: string): boolean =>
  abs === root || abs.startsWith(root.endsWith("/") ? root : root + "/");

export interface MoveContext {
  /** Directory the note lived in before the move. */
  oldDir: string;
  /** Directory the note lives in after the move. */
  newDir: string;
  /** Root that was moved: the file itself, or the folder that was dragged. */
  oldRoot: string;
  newRoot: string;
}

/**
 * Re-point one relative target so it still resolves after the move.
 *
 * Targets that travelled along with the note (i.e. sit inside the moved folder)
 * are remapped to their new home first; everything else stays where it was and
 * only the path *from* the note changes.
 */
export function remapTarget(target: string, ctx: MoveContext): string {
  const { oldDir, newDir, oldRoot, newRoot } = ctx;
  const [pathPart, suffix = ""] = splitSuffix(target);
  if (isExternalTarget(pathPart)) return target;

  const decoded = safeDecode(pathPart);
  let abs = normalizePath(normSlashes(oldDir) + "/" + decoded);
  if (isInside(abs, normalizePath(oldRoot))) {
    abs = normalizePath(newRoot) + abs.slice(normalizePath(oldRoot).length);
  }
  const rel = computeRelativePath(newDir, abs);
  // Keep the original encoding style: only re-encode if the source was encoded.
  const out = decoded === pathPart ? rel : encodePathPreservingSlashes(rel);
  return out + suffix;
}

/** Markdown allows a title after the path: (path "Title"). Keep it untouched. */
function splitSuffix(target: string): [string, string] {
  const m = /^(\S*)(\s+.*)$/s.exec(target);
  return m ? [m[1], m[2]] : [target, ""];
}

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

const encodePathPreservingSlashes = (p: string): string =>
  p.split("/").map(encodeURIComponent).join("/");

// Inline links/images: ![alt](target) and [text](target), with the CommonMark
// <...> form for targets containing spaces. The target group is intentionally
// lazy and balanced-paren-free — nested parens in a path are not supported by
// plain CommonMark either, they require the <...> form.
const INLINE_LINK = /(!?\[[^\]]*\]\()(<[^>\n]*>|[^)\n]*)(\))/g;
// Reference definitions: [label]: target "Title"
const REF_DEF = /^([ \t]{0,3}\[[^\]]+\]:[ \t]*)(\S+)(.*)$/gm;

/**
 * Rewrite every relative link/image target in a markdown document so it keeps
 * resolving after the owning note moved. Returns the input unchanged when
 * nothing needed rewriting.
 *
 * Fenced code blocks are skipped: they hold markdown examples and custom-block
 * payloads (excalidraw JSON, …) that must survive a move byte-for-byte.
 */
export function rewriteRelativeLinks(content: string, ctx: MoveContext): string {
  if (normalizePath(ctx.oldDir) === normalizePath(ctx.newDir) &&
      normalizePath(ctx.oldRoot) === normalizePath(ctx.newRoot)) {
    return content;
  }

  const lines = content.split("\n");
  let openLen = 0;
  const rewritten = lines.map((line) => {
    if (openLen > 0) {
      // A note never saved by the app keeps Windows' "\r\n": "```\r" closes the fence too.
      if (isFenceCloser(line.replace(/\r$/, ""), openLen)) openLen = 0;
      return line;
    }
    const opener = fenceOpenLen(line);
    if (opener > 0) { openLen = opener; return line; }
    return rewriteLine(line, ctx);
  });
  return rewritten.join("\n");
}

function rewriteLine(content: string, ctx: MoveContext): string {
  let out = content.replace(INLINE_LINK, (whole, open: string, target: string, close: string) => {
    if (target.startsWith("<") && target.endsWith(">")) {
      const inner = target.slice(1, -1);
      if (isExternalTarget(inner)) return whole;
      return `${open}<${remapTarget(inner, ctx)}>${close}`;
    }
    if (isExternalTarget(target)) return whole;
    return `${open}${remapTarget(target, ctx)}${close}`;
  });

  out = out.replace(REF_DEF, (whole, head: string, target: string, tail: string) => {
    if (isExternalTarget(target)) return whole;
    return `${head}${remapTarget(target, ctx)}${tail}`;
  });

  return out;
}
