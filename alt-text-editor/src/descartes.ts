// The Descartes square: a decision weighed by four questions, each answer rated 1–10.
// In the note it is plain markdown between two hidden comment lines — Obsidian and GitHub
// show a heading per question and a list under it:
//
//   <!-- descartes -->
//   **Decision:** move to Berlin
//   ### What will happen if I do it?
//   - a higher salary — 8
//   ### What will happen if I don't?
//   ### What won't happen if I do it?
//   ### What won't happen if I don't?
//   **Result:** for 8 · against 0 — do it
//   <!-- /descartes -->
//
// Here the block is drawn as a 2×2 square with its sums (descartesBlock.ts) and edited in
// a window (DescartesModal.tsx). For: 1 + 4 (what doing it brings, what not doing it
// would cost); against: 2 + 3 (what things as they are keep, what doing it takes away).
// The result line is worked out anew on every save. Pure — see tests.

export const DESCARTES_HEAD = "<!-- descartes -->";
export const DESCARTES_FOOT = "<!-- /descartes -->";
const HEAD_RE = /^<!-- descartes -->\s*$/;
const FOOT_RE = /^<!-- \/descartes -->\s*$/;
const FENCE_RE = /^\s*(?:```|~~~)/;

export type Quad<T> = [T, T, T, T];
export interface DescartesItem { text: string; score: number | null }
export interface DescartesSquare {
  /** "Decision:" as the note spells it (kept: a note written in another language). */
  decisionLabel: string;
  decision: string;
  /** The four questions as the note spells them. */
  titles: Quad<string>;
  items: Quad<DescartesItem[]>;
}
export type Verdict = "doIt" | "leave" | "draw";
/** The words a new square and its result line are written with (the UI's language). */
export interface DescartesLabels {
  decision: string;
  titles: Quad<string>;
  result: string;
  pro: string;
  con: string;
  verdicts: Record<Verdict, string>;
}

/** The squares in a note by their two marker lines (1-based): a head, then the first
 *  foot after it; one left open is plain text. Lines in a code block are code. */
export function findDescartes(lineAt: (n: number) => string, lines: number): { head: number; foot: number }[] {
  const out: { head: number; foot: number }[] = [];
  let head = 0, fenced = false;
  for (let n = 1; n <= lines; n++) {
    const text = lineAt(n);
    if (FENCE_RE.test(text)) { fenced = !fenced; continue; }
    if (fenced) continue;
    if (!head) { if (HEAD_RE.test(text)) head = n; }
    else if (FOOT_RE.test(text)) { out.push({ head, foot: n }); head = 0; }
    else if (HEAD_RE.test(text)) head = n; // a second head before a foot: the first was left open
  }
  return out;
}

/** After an answer with no rating whose text ends like one ("school changes (2)"): it
 *  isn't a rating. An empty comment — Obsidian shows nothing. */
const UNRATED = "<!---->";

/** A rating at the end of an answer. It starts where its spaces do (`(?<!\s)`): tried from
 *  every space of a long run, each try read the run to its end and the square hung. */
const SCORE_RE = /(?<!\s)(?:\s+[—–-]\s*(10|[1-9])\s*$|\s*\((10|[1-9])\)\s*$|\s+(10|[1-9])\s*\/\s*10\s*$)/;

/** "- a higher salary — 8": the text and its rating (" — 8", " - 8", " (8)", " 8/10"). */
export function parseItem(line: string): DescartesItem {
  const text = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
  if (text.endsWith(UNRATED)) return { text: text.slice(0, -UNRATED.length).trim(), score: null };
  const m = SCORE_RE.exec(text);
  if (!m) return { text, score: null };
  return { text: text.slice(0, m.index).trim(), score: Number(m[1] ?? m[2] ?? m[3]) };
}

/** An answer as the note keeps it — read back the same, a rating-like ending included. */
function itemLine(item: DescartesItem): string {
  const text = oneLine(item.text);
  if (item.score) return `- ${text} — ${item.score}`;
  return parseItem(`- ${text}`).score === null ? `- ${text}` : `- ${text} ${UNRATED}`;
}

/** "**Result:** for 15 · against 9 — do it", as serializeDescartes writes it. */
const RESULT_RE = /^\*\*[^*]+\*\*\s+\S+\s+\d+\s+·\s+\S+\s+\d+\s+—\s+\S.*$/;
/** A line break `.` doesn't cross: such a heading isn't one (as `/^#{1,6}\s+(.*?)\s*#*\s*$/` read it). */
const BREAK_RE = /[\n\r\u2028\u2029]/;

/** "**Decision:** move to Berlin" → its label and the text after it; null when the line
 *  doesn't start so. By hand, as `/^\*\*([^*]+?)\*\*\s*(.*)$/` read it (a line break in the
 *  text: not one) — that regex read a long run of spaces before such a break in quadratic time. */
function boldLabel(line: string): { label: string; text: string } | null {
  const m = /^\*\*([^*]+)\*\*/.exec(line);
  if (!m) return null;
  const text = line.slice(m[0].length).trimStart();
  return BREAK_RE.test(text) ? null : { label: m[1], text };
}

/** "### Title ##" → "Title": the text of a heading, its closing hashes and spaces off; null
 *  when the line isn't one. By hand — the one regex for it read a long run of spaces in
 *  cubic time and hung the square. */
function headingText(line: string): string | null {
  const open = /^#{1,6}\s/.exec(line);
  if (!open) return null;
  const rest = line.slice(open[0].length).trimStart().trimEnd();
  let end = rest.length;
  while (end > 0 && rest[end - 1] === "#") end--;
  const text = rest.slice(0, end).trimEnd();
  return BREAK_RE.test(text) ? null : text;
}

/** A square from the lines between its markers. Nothing is dropped: a line that isn't a
 *  question's heading or the decision is an answer of the question above it — a bold
 *  line, a sub-heading added in Obsidian too; only the result line (the last one, worked
 *  out anew) goes. Questions missing take `labels`' wording. */
export function parseDescartes(lines: readonly string[], labels: Pick<DescartesLabels, "decision" | "titles">): DescartesSquare {
  const sq: DescartesSquare = { decisionLabel: labels.decision, decision: "", titles: [...labels.titles], items: [[], [], [], []] };
  let section = -1;
  /** The questions' heading level ("###"): a heading of another one is an answer. */
  let level = 0;
  let last = lines.length - 1;
  while (last >= 0 && !lines[last].trim()) last--;
  for (const [n, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    const heading = headingText(line);
    const hashes = heading !== null ? line.length - line.replace(/^#+/, "").length : 0;
    if (heading !== null && section < 3 && (!level || hashes === level)) {
      level = hashes;
      section++;
      if (heading) sq.titles[section] = heading;
      continue;
    }
    if (section < 0) {
      const bold = boldLabel(line);
      if (bold && !sq.decision) { sq.decisionLabel = bold.label; sq.decision = bold.text; }
      else sq.decision = sq.decision ? `${sq.decision} ${line}` : line;
      continue;
    }
    // The result line, last of all: worked out anew, not an answer.
    if (n === last && section === 3 && RESULT_RE.test(line)) continue;
    const item = parseItem(heading ?? line);
    if (item.text) sq.items[section].push(item);
  }
  return sq;
}

/** Each question's sum, for (1 + 4), against (2 + 3) and which way it leans — none
 *  while nothing is rated. */
export function scoreSquare(sq: DescartesSquare): { sums: Quad<number>; pro: number; con: number; verdict: Verdict | null } {
  const sums = sq.items.map((list) => list.reduce((s, i) => s + (i.score ?? 0), 0)) as Quad<number>;
  const pro = sums[0] + sums[3], con = sums[1] + sums[2];
  const verdict = !pro && !con ? null : pro > con ? "doIt" : con > pro ? "leave" : "draw";
  return { sums, pro, con, verdict };
}

/** A run of spaces holding a line break → one space. Run by run: a regex around the break
 *  was tried from every space of a long run without one, each time to its end. */
const oneLine = (s: string) => s.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run)).trim();

/** The block as the note keeps it, markers included (no newline after the foot). */
export function serializeDescartes(sq: DescartesSquare, labels: DescartesLabels): string {
  const out = [DESCARTES_HEAD, `**${sq.decisionLabel || labels.decision}** ${oneLine(sq.decision)}`.trimEnd()];
  sq.titles.forEach((title, q) => {
    out.push(`### ${oneLine(title) || labels.titles[q]}`);
    for (const item of sq.items[q]) if (oneLine(item.text)) out.push(itemLine(item));
  });
  const { pro, con, verdict } = scoreSquare(sq);
  // After a blank line: right under the last answer it read as part of it (Obsidian).
  if (verdict) out.push("", `**${labels.result}** ${labels.pro} ${pro} · ${labels.con} ${con} — ${labels.verdicts[verdict]}`);
  out.push(DESCARTES_FOOT);
  return out.join("\n");
}

/** A rating typed or stepped: 1–10, or none. */
export function clampScore(n: number): number | null {
  if (!Number.isFinite(n) || n < 1) return null;
  return Math.min(10, Math.round(n));
}
