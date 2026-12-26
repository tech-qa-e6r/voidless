// ── Line diff behind the "show me what changed" view ──
// The AI never replaces text on its own; a rewrite is shown as hunks and the
// person accepts the ones they want. That makes every deletion a click someone
// made, which is the whole point — so the diff has to be readable and the
// rebuild has to be exact.

export interface Hunk {
  /** "same" lines are identical on both sides and are never a choice. */
  kind: "same" | "change";
  original: string[];
  suggested: string[];
}

/** Past this many lines the table below costs more than the view is worth. */
const LCS_LINE_LIMIT = 2000;

export function diffLines(original: string, suggested: string): Hunk[] {
  const a = original.split("\n");
  const b = suggested.split("\n");
  if (a.length > LCS_LINE_LIMIT || b.length > LCS_LINE_LIMIT) {
    return [{ kind: "change", original: a, suggested: b }];
  }

  // Longest common subsequence over lines: table[i][j] = LCS length of a[i:], b[j:].
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }

  const hunks: Hunk[] = [];
  const push = (kind: Hunk["kind"], orig: string[], sugg: string[]) => {
    const last = hunks[hunks.length - 1];
    if (last && last.kind === kind) {
      last.original.push(...orig);
      last.suggested.push(...sugg);
    } else {
      hunks.push({ kind, original: orig, suggested: sugg });
    }
  };

  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push("same", [a[i]], [b[j]]);
      i++;
      j++;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      push("change", [a[i]], []);
      i++;
    } else {
      push("change", [], [b[j]]);
      j++;
    }
  }
  if (i < a.length) push("change", a.slice(i), []);
  if (j < b.length) push("change", [], b.slice(j));
  return hunks;
}

/** The text that results from accepting exactly the hunks marked true. */
export function rebuild(hunks: Hunk[], accepted: readonly boolean[]): string {
  const lines: string[] = [];
  hunks.forEach((hunk, index) => {
    if (hunk.kind === "same") lines.push(...hunk.original);
    else lines.push(...(accepted[index] ? hunk.suggested : hunk.original));
  });
  return lines.join("\n");
}

/** What `a` and `b` each changed in `base`, together — or null where they changed the same
 *  lines (or ones side by side: which goes first isn't known). Pure — see tests. */
export function mergeLines(base: string, a: string, b: string): string | null {
  if (b === base || a === b) return a;
  const edits = (to: string) => {
    let at = 0;
    return diffLines(base, to).flatMap((h) => {
      const from = at;
      at += h.original.length;
      return h.kind === "same" ? [] : [{ from, to: at, lines: h.suggested }];
    });
  };
  const mine = edits(a), theirs = edits(b);
  if (mine.some((x) => theirs.some((y) => x.from <= y.to && y.from <= x.to))) return null;
  const lines = base.split("\n");
  for (const e of [...mine, ...theirs].sort((x, y) => y.from - x.from)) lines.splice(e.from, e.to - e.from, ...e.lines);
  return lines.join("\n");
}

/** How many hunks are actually a decision — the diff view's "3 changes" count. */
export function changeCount(hunks: Hunk[]): number {
  return hunks.filter((h) => h.kind === "change").length;
}

/** One row of a side-by-side view: a line of each version, or null where the other side
 *  has a line this one doesn't. `kind`: same — alike on both sides; mod — a line changed
 *  in place; del — only on the left; add — only on the right. */
export interface SideRow { left: string | null; right: string | null; kind: "same" | "mod" | "del" | "add" }

/** The hunks as aligned rows, the way git shows a diff side by side: a changed block
 *  pairs its lines off, and what is left over stands across from a gap. Pure — see tests. */
export function sideBySide(hunks: Hunk[]): SideRow[] {
  const rows: SideRow[] = [];
  for (const h of hunks) {
    if (h.kind === "same") {
      for (const line of h.original) rows.push({ left: line, right: line, kind: "same" });
      continue;
    }
    for (let k = 0; k < Math.max(h.original.length, h.suggested.length); k++) {
      const left = k < h.original.length ? h.original[k] : null;
      const right = k < h.suggested.length ? h.suggested[k] : null;
      rows.push({ left, right, kind: left !== null && right !== null ? "mod" : left !== null ? "del" : "add" });
    }
  }
  return rows;
}
