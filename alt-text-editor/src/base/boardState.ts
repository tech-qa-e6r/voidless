// Kanban board logic kept pure (tests in autotests/unit/boardState.test.ts): which
// columns a board shows, how cards are ordered inside one, where a dragged card lands,
// and how the board's settings are written back into its .base file.

import type { BaseRecord } from "./types";
import { parseBase } from "./parseBase";
import { isCommaThousandsColumn, isMonthFirstColumn, parseCellDate, parseCellNumber } from "../tableOps";
import { parseFieldOptions, type TemplateField } from "../templateFields";

/** Column of a card with no value in the grouping field. */
export const EMPTY_GROUP = "—";

const isAbsolutePath = (p: string) => /^(\/|[A-Za-z]:[\\/])/.test(p.trim());

/** `p` without its trailing slashes. A loop: a regex tried from every slash of a long run
 *  read it to its end each time, and a board folder of slashes slowed every render. */
function withoutTrailingSlashes(p: string): string {
  let end = p.length;
  while (end > 0 && (p[end - 1] === "/" || p[end - 1] === "\\")) end--;
  return p.slice(0, end);
}

/**
 * A path from a .base file (its `folder`, a `cardOrder` entry) as an absolute path:
 * vault-relative, with "." or "" for the vault root, or absolute (old boards). Built
 * without "/./" or "//" — a card path spelled `vault/./note.md` is the same file as the
 * tab's `vault/note.md` on disk, but not to anything that compares paths (rename,
 * delete, external changes), so the card pane would miss them.
 */
export function resolveVaultPath(vaultPath: string, p: string): string {
  const trimmed = withoutTrailingSlashes(p.trim());
  if (isAbsolutePath(trimmed)) return trimmed;
  const rel = trimmed.split(/[\\/]+/).filter((s) => s && s !== ".").join("/");
  const vault = withoutTrailingSlashes(vaultPath);
  return rel ? `${vault}/${rel}` : vault;
}

export const groupValue = (rec: BaseRecord, groupBy: string): string => {
  const v = rec[groupBy];
  return v === undefined || v === null || v === "" ? EMPTY_GROUP : String(v);
};

/**
 * Columns in display order: every option the template declares for the field — even
 * with no cards yet, so a card can be dragged into it — then values found only in
 * notes, then the no-value column if any card has no value. Matching is
 * case-insensitive ("in progress" in the template is "In Progress" in a note).
 */
export function boardColumns(records: BaseRecord[], groupBy: string, options: string[] | null | undefined): string[] {
  const found: string[] = [];
  let hasEmpty = false;
  for (const r of records) {
    const g = groupValue(r, groupBy);
    if (g === EMPTY_GROUP) { hasEmpty = true; continue; }
    if (!found.includes(g)) found.push(g);
  }
  const opts = options ?? [];
  const out = opts.map((o) => found.find((f) => f.toLowerCase() === o.toLowerCase()) ?? o);
  for (const f of found) if (!out.some((o) => o.toLowerCase() === f.toLowerCase())) out.push(f);
  if (hasEmpty || out.length === 0) out.push(EMPTY_GROUP);
  return out;
}

/**
 * A field's options (the order columns and sorting follow): from the board folder's
 * template, else from the template of the notes on the board — a board over the vault
 * root filtered to one templated folder showed its statuses in the order notes were
 * found. `fieldsFor(path)` = the fields a note's own folder template defines.
 */
export function fieldOptions(
  field: string,
  boardFields: TemplateField[],
  recs: BaseRecord[],
  fieldsFor: (notePath: string) => TemplateField[],
): string[] | null {
  const f = boardField(field, boardFields, recs, fieldsFor);
  return f ? parseFieldOptions(f.value) : null;
}

/** The template field behind a board's `field`, found as fieldOptions finds its options:
 *  the board folder's template, else the notes' own. Its choices' colours paint the
 *  columns and the values on the cards. Pure — see tests. */
export function boardField(
  field: string,
  boardFields: TemplateField[],
  recs: BaseRecord[],
  fieldsFor: (notePath: string) => TemplateField[],
): TemplateField | null {
  const own = boardFields.find((f) => f.key === field);
  if (own) return own;
  for (const r of recs) {
    const f = fieldsFor(r._path).find((x) => x.key === field);
    if (f) return f;
  }
  return null;
}

export const sameGroup = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * A board's notes without the fields another folder's template gives them. A board
 * whose folder has a template (`boardKeys`) is about that template's fields; a
 * subfolder with a template of its own would otherwise put its own statuses on the
 * cards, in the table and in Group by. Fields no template defines (typed into the
 * note by hand) stay, and a board with no template of its own hides nothing.
 * `keysFor(rec)` = the fields the note's own template defines (same per folder).
 */
export function withoutForeignFields(
  recs: BaseRecord[],
  boardKeys: string[],
  keysFor: (rec: BaseRecord) => string[],
): BaseRecord[] {
  if (boardKeys.length === 0) return recs;
  const board = new Set(boardKeys);
  const byFolder = new Map<string, string[]>();
  return recs.map((rec) => {
    const folder = rec._folder ?? "";
    let foreign = byFolder.get(folder);
    if (!foreign) {
      foreign = keysFor(rec).filter((k) => !board.has(k) && !k.startsWith("_"));
      byFolder.set(folder, foreign);
    }
    if (!foreign.some((k) => k in rec)) return rec;
    const out: BaseRecord = { ...rec };
    for (const k of foreign) delete out[k];
    return out;
  });
}

/**
 * The board's text filter: a card matches on its title, its folder or any field value
 * — not on `_path`, where the vault's own location ("Users", "Documents", the vault
 * name) would make a word match every card.
 */
export function recordMatches(rec: BaseRecord, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return Object.entries(rec).some(([key, v]) => {
    if (key === "_path" || v === undefined || v === null) return false;
    return (Array.isArray(v) ? v.join(", ") : String(v)).toLowerCase().includes(q);
  });
}

/** A field value as the text it reads as ("" when blank). */
const fieldText = (v: unknown): string =>
  v === undefined || v === null ? "" : Array.isArray(v) ? v.join(", ") : String(v).trim();

/**
 * Orders two non-blank field values: dates by the day they name (28/09/2026 — the
 * "Insert date" order — or ISO), numbers by value ("1 234" after "999"), the rest
 * naturally ("2" before "10"). `dayFirst` = false for a month-first field (US dates),
 * `commaThousands` for one that writes "$1,200" (isCommaThousandsColumn).
 */
export function compareFieldValues(a: string, b: string, dayFirst = true, commaThousands = false): number {
  const da = parseCellDate(a, dayFirst), db = parseCellDate(b, dayFirst);
  if (da !== null && db !== null) return da - db;
  const na = parseCellNumber(a, commaThousands), nb = parseCellNumber(b, commaThousands);
  if (na !== null && nb !== null) return na - nb;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

/**
 * Records ordered by one field (the board's table, a column's cards): in the template's
 * option order when it has options, else by value (see compareFieldValues); blanks stay
 * last in both directions, and ties go by title A→Z in both — reversed, cards of one
 * priority read Z→A.
 */
export function sortRecords(
  recs: BaseRecord[],
  key: string,
  dir: "asc" | "desc",
  options?: string[] | null,
): BaseRecord[] {
  const sign = dir === "desc" ? -1 : 1;
  const opts = (options ?? []).map((o) => o.toLowerCase());
  const dayFirst = !isMonthFirstColumn(recs.map((r) => fieldText(r[key])));
  const commaThousands = isCommaThousandsColumn(recs.map((r) => fieldText(r[key])));
  const byTitle = (a: BaseRecord, b: BaseRecord) =>
    String(a._name).localeCompare(String(b._name), undefined, { numeric: true });
  return [...recs].sort((a, b) => {
    const va = fieldText(a[key]), vb = fieldText(b[key]);
    if (!va || !vb) return va === vb ? byTitle(a, b) : va ? -1 : 1;
    if (opts.length) {
      const ia = opts.indexOf(va.toLowerCase()), ib = opts.indexOf(vb.toLowerCase());
      if (ia !== ib) return ((ia === -1 ? Infinity : ia) - (ib === -1 ? Infinity : ib)) * sign;
    }
    return compareFieldValues(va, vb, dayFirst, commaThousands) * sign || byTitle(a, b);
  });
}

/**
 * Cards of one column. `sortBy` "" = manual: by position in `manualOrder`, cards not
 * placed yet after them by title. Otherwise by the field — in the template's option
 * order when it has options, else by value (dates, numbers, naturally) — `dir` "desc"
 * reversed (a template listing Low…High had High at the bottom with no way up), with
 * blanks last and the title breaking ties.
 */
export function sortCards(
  recs: BaseRecord[],
  sortBy: string,
  sortOptions: string[] | null | undefined,
  manualOrder: string[],
  dir: "asc" | "desc" = "asc",
): BaseRecord[] {
  const byTitle = (a: BaseRecord, b: BaseRecord) =>
    String(a._name).localeCompare(String(b._name), undefined, { numeric: true });
  if (!sortBy) {
    const pos = new Map(manualOrder.map((p, i) => [p, i]));
    return [...recs].sort((a, b) => {
      const pa = pos.get(a._path), pb = pos.get(b._path);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return byTitle(a, b);
    });
  }
  return sortRecords(recs, sortBy, dir, sortOptions);
}

/**
 * The manual order after dropping `moved` before `beforePath` (null = at the end of
 * `targetColumn`). `displayed` = every visible card in board order; entries of the
 * old order that aren't visible (filtered out) keep their place after them.
 */
export function reorderCards(
  oldOrder: string[],
  displayed: string[],
  moved: string,
  beforePath: string | null,
  targetColumn: string[],
): string[] {
  const shown = new Set(displayed);
  const full = [...displayed, ...oldOrder.filter((p) => !shown.has(p))].filter((p) => p !== moved);
  let at: number;
  if (beforePath && beforePath !== moved && full.includes(beforePath)) {
    at = full.indexOf(beforePath);
  } else {
    const last = [...targetColumn].reverse().find((p) => p !== moved && full.includes(p));
    at = last ? full.indexOf(last) + 1 : displayed.filter((p) => p !== moved).length;
  }
  full.splice(at, 0, moved);
  return full;
}

/**
 * Rewrite top-level keys of a .base file, keeping everything else (comments, other
 * keys, --- fences). A string sets `key: value`, an array writes a `- "item"` list,
 * null removes the key. Existing keys are replaced in place, new ones appended.
 */
export function updateBaseKeys(content: string, patch: Record<string, string | string[] | null>): string {
  const lines = content.split("\n");
  let start = 0;
  let end = lines.length;
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (/^-{2,3}\s*$/.test(lines[i].trim())) { start = 1; end = i; break; }
    }
  }
  const body = lines.slice(start, end);
  const render = (key: string, v: string | string[]): string[] =>
    Array.isArray(v) ? [`${key}:`, ...v.map((x) => `  - "${x.replace(/"/g, "")}"`)] : [`${key}: ${v}`];

  const done = new Set<string>();
  const out: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const m = body[i].match(/^([A-Za-z_][\w-]*)\s*:/);
    const key = m?.[1];
    if (!key || !(key in patch)) { out.push(body[i]); continue; }
    // Skip the key's own list lines.
    let j = i + 1;
    while (j < body.length && /^\s+-\s+/.test(body[j])) j++;
    i = j - 1;
    if (done.has(key)) continue;
    done.add(key);
    const v = patch[key];
    if (v !== null) out.push(...render(key, v));
  }
  while (out.length && out[out.length - 1].trim() === "") out.pop();
  for (const [key, v] of Object.entries(patch)) {
    if (!done.has(key) && v !== null) out.push(...render(key, v));
  }
  const next = [...lines.slice(0, start), ...out, ...lines.slice(end)].join("\n");
  return content.endsWith("\n") && !next.endsWith("\n") ? next + "\n" : next;
}

/** `p` after `from` (a file or a folder) moved to `to`; unchanged when it's neither. */
export const movedPath = (p: string, from: string, to: string): string =>
  p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p;

/**
 * A .base file's text after `from` moved to `to` (absolute paths): the board's `folder`
 * follows when it is, or sits inside, what moved, and `cardOrder` entries follow moved
 * notes — otherwise renaming the folder empties the board and a renamed card drops out
 * of its hand-made place. The same text when nothing in it pointed there.
 */
export function remapBaseAfterMove(content: string, vaultPath: string, from: string, to: string): string {
  const vault = resolveVaultPath(vaultPath, ".");
  const toRel = (abs: string) => (abs === vault ? "." : abs.startsWith(vault + "/") ? abs.slice(vault.length + 1) : abs);
  const cfg = parseBase(content);
  const patch: Record<string, string | string[]> = {};
  const folder = typeof cfg.folder === "string" ? cfg.folder : "";
  const folderAbs = resolveVaultPath(vaultPath, folder);
  const folderNext = movedPath(folderAbs, from, to);
  if (folderNext !== folderAbs) {
    patch.folder = isAbsolutePath(folder) ? folderNext : `"${toRel(folderNext).replace(/"/g, "")}"`;
  }
  if (Array.isArray(cfg.cardOrder)) {
    let changed = false;
    const order = cfg.cardOrder.map((rel) => {
      const abs = resolveVaultPath(vaultPath, rel);
      const next = movedPath(abs, from, to);
      if (next === abs) return rel;
      changed = true;
      return toRel(next);
    });
    if (changed) patch.cardOrder = order;
  }
  return Object.keys(patch).length ? updateBaseKeys(content, patch) : content;
}
