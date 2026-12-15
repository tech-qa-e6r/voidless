import { describe, it, expect } from "vitest";
import {
  clampScore, findDescartes, parseDescartes, parseItem, scoreSquare, serializeDescartes, type DescartesLabels,
} from "../../alt-text-editor/src/descartes";

const L: DescartesLabels = {
  decision: "Decision:",
  titles: ["What will happen if I do it?", "What will happen if I don't?", "What won't happen if I do it?", "What won't happen if I don't?"],
  result: "Result:",
  pro: "for",
  con: "against",
  verdicts: { doIt: "do it", leave: "leave it", draw: "a draw" },
};
const lines = (s: string) => s.split("\n");
const body = (block: string) => lines(block).slice(1, -1);

describe("Descartes square", () => {
  it("found by its marker lines, not in code, an open one left as text", () => {
    const doc = lines("a\n<!-- descartes -->\nx\n<!-- /descartes -->\n```\n<!-- descartes -->\n<!-- /descartes -->\n```\n<!-- descartes -->\nopen");
    expect(findDescartes((n) => doc[n - 1], doc.length)).toEqual([{ head: 2, foot: 4 }]);
  });

  it("an answer and its rating, however it was typed", () => {
    expect(parseItem("- a higher salary — 8")).toEqual({ text: "a higher salary", score: 8 });
    expect(parseItem("* family near - 10")).toEqual({ text: "family near", score: 10 });
    expect(parseItem("1. growth (7)")).toEqual({ text: "growth", score: 7 });
    expect(parseItem("- quiet 6/10")).toEqual({ text: "quiet", score: 6 });
    expect(parseItem("- move in 2027")).toEqual({ text: "move in 2027", score: null });
    expect(parseItem("- iPhone - 15")).toEqual({ text: "iPhone - 15", score: null });
  });

  it("round trip: what's written reads back the same, the result worked out", () => {
    const sq = parseDescartes([], L);
    sq.decision = "move to Berlin";
    sq.items[0].push({ text: "a higher salary", score: 8 }, { text: "a new language", score: null });
    sq.items[1].push({ text: "family near", score: 9 });
    sq.items[3].push({ text: "growth", score: 7 });
    const text = serializeDescartes(sq, L);
    expect(text).toBe([
      "<!-- descartes -->",
      "**Decision:** move to Berlin",
      "### What will happen if I do it?",
      "- a higher salary — 8",
      "- a new language",
      "### What will happen if I don't?",
      "- family near — 9",
      "### What won't happen if I do it?",
      "### What won't happen if I don't?",
      "- growth — 7",
      "",
      "**Result:** for 15 · against 9 — do it",
      "<!-- /descartes -->",
    ].join("\n"));
    expect(parseDescartes(body(text), L)).toEqual(sq);
  });

  it("a note in another language keeps its words; a line typed by hand is an answer, not lost", () => {
    const ru = parseDescartes(lines("**Решение:** переезд\n### Что будет, если сделаю?\nпросто строка\n- зарплата — 8\n### Что будет, если не сделаю?\n### Чего не будет, если сделаю?\n### Чего не будет, если не сделаю?\n**Итог:** за 8 · против 0 — действуй"), L);
    expect(ru.decisionLabel).toBe("Решение:");
    expect(ru.titles[0]).toBe("Что будет, если сделаю?");
    expect(ru.items[0]).toEqual([{ text: "просто строка", score: null }, { text: "зарплата", score: 8 }]);
    expect(ru.items[3]).toEqual([]);
    expect(serializeDescartes(ru, L)).toContain("**Решение:** переезд\n### Что будет, если сделаю?");
  });

  it("edited in Obsidian: a bold line, a sub-heading stay answers where they are; only our result line goes", () => {
    const sq = parseDescartes(lines([
      "**Decision:** move",
      "### Q1", "- salary — 8", "#### Money", "- more — 5",
      "### Q2", "### Q3", "### Q4", "- growth — 7", "**Main:** can come back",
      "", "**Result:** for 15 · against 0 — do it",
    ].join("\n")), L);
    expect(sq.titles).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    expect(sq.items[0].map((i) => i.text)).toEqual(["salary", "Money", "more"]);
    expect(sq.items[3]).toEqual([{ text: "growth", score: 7 }, { text: "**Main:** can come back", score: null }]);
    // With no result line, the last bold answer is still an answer.
    expect(parseDescartes(lines("### Q1\n### Q2\n### Q3\n### Q4\n**Main:** can come back"), L).items[3]).toEqual([{ text: "**Main:** can come back", score: null }]);
  });

  it("an answer with no rating that ends like one stays unrated, its text whole", () => {
    const sq = parseDescartes([], L);
    sq.items[0].push({ text: "kids change school (2)", score: null }, { text: "Commute 9 - 5", score: null }, { text: "plain", score: null });
    const text = serializeDescartes(sq, L);
    expect(text).toContain("- kids change school (2) <!---->");
    expect(text).toContain("- plain\n");
    expect(parseDescartes(body(text), L)).toEqual(sq);
  });

  it("for is 1 + 4, against 2 + 3; nothing rated — no verdict", () => {
    const sq = parseDescartes([], L);
    expect(scoreSquare(sq).verdict).toBeNull();
    sq.items[1].push({ text: "a", score: 5 });
    sq.items[2].push({ text: "b", score: 2 });
    sq.items[3].push({ text: "c", score: 4 });
    expect(scoreSquare(sq)).toEqual({ sums: [0, 5, 2, 4], pro: 4, con: 7, verdict: "leave" });
    sq.items[0].push({ text: "d", score: 3 });
    expect(scoreSquare(sq).verdict).toBe("draw");
    expect(serializeDescartes(sq, L)).toContain("**Result:** for 7 · against 7 — a draw");
  });

  it("ratings: 1–10 or none", () => {
    expect([clampScore(0), clampScore(1), clampScore(7.4), clampScore(42), clampScore(NaN)]).toEqual([null, 1, 7, 10, null]);
  });
});

// The parser as it read before the crafted-note fixes: a long run of spaces in a heading,
// an answer or the decision took seconds to read (the note hung as its square was drawn).
const OLD_HEADING_RE = /^#{1,6}\s+(.*?)\s*#*\s*$/;
const OLD_SCORE_RE = /\s+[—–-]\s*(10|[1-9])\s*$|\s*\((10|[1-9])\)\s*$|\s+(10|[1-9])\s*\/\s*10\s*$/;
const oldOneLine = (s: string) => s.replace(/\s*\r?\n\s*/g, " ").trim();
function oldParseItem(line: string) {
  const text = line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
  if (text.endsWith("<!---->")) return { text: text.slice(0, -7).trim(), score: null };
  const m = OLD_SCORE_RE.exec(text);
  if (!m) return { text, score: null };
  return { text: text.slice(0, m.index).trim(), score: Number(m[1] ?? m[2] ?? m[3]) };
}
/** parseDescartes(["## Q", line]) as it read before: `line` opens the second question or is an answer of the first. */
function oldUnderQuestion(raw: string) {
  const sq = parseDescartes(["## Q"], L);
  const line = raw.trim();
  if (!line) return sq;
  const m = OLD_HEADING_RE.exec(line);
  const hashes = m ? line.length - line.replace(/^#+/, "").length : 0;
  if (m && hashes === 2) { if (m[1]) sq.titles[1] = m[1]; return sq; }
  const item = oldParseItem(m ? m[1] : line);
  if (item.text) sq.items[0].push(item);
  return sq;
}

/** Seeded strings from `parts`: the same every run. */
function randomLines(parts: string[], count: number, seed = 7): string[] {
  let s = seed;
  const next = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x80000000; };
  return Array.from({ length: count }, () => {
    let out = "";
    for (let n = 1 + Math.floor(next() * 10); n > 0; n--) out += parts[Math.floor(next() * parts.length)];
    return out;
  });
}
const timed = (fn: () => void) => { const t0 = performance.now(); fn(); return performance.now() - t0; };

describe("Descartes square: crafted lines read in linear time, ordinary ones as before", () => {
  it("an answer's rating reads as before, however it ends", () => {
    const parts = ["a", " ", "  ", "\t", "-", "—", "–", "(", ")", "1", "0", "5", "9", "10", "/", "x", "\u2028", "<!---->", "- ", "1. "];
    const endings = [" - 5", " — 10", "(7)", " 3/10", " 10 / 10", "  -  9", " -15", "(0)", " 1 0/10", "\t–\t1", " (10)  "];
    const all = [...randomLines(parts, 6000), ...randomLines(parts, 3000, 5).map((s, i) => s + endings[i % endings.length])];
    let rated = 0;
    for (const line of all) {
      expect(parseItem(line), JSON.stringify(line)).toEqual(oldParseItem(line));
      if (oldParseItem(line).score !== null) rated++;
    }
    expect(rated).toBeGreaterThan(1000); // the strings do end like ratings, often enough
    for (const line of ["- a higher salary — 8", "* family near - 10", "1. growth (7)", "- quiet 6/10", "- quiet 10 / 10", "- a(3)", "(4)", "- iPhone - 15", "- a -  9  ", "- kids change school (2) <!---->"]) {
      expect(parseItem(line)).toEqual(oldParseItem(line));
    }
  });

  it("a heading opens a question, or is an answer, as before", () => {
    const parts = ["#", "##", "###", "#######", " ", "  ", "\t", "a", "b c", "\u2028", "\u00a0", "x#", "# "];
    let headings = 0;
    for (const line of randomLines(parts, 6000, 11)) {
      expect(parseDescartes(["## Q", line], L), JSON.stringify(line)).toEqual(oldUnderQuestion(line));
      if (OLD_HEADING_RE.test(line.trim())) headings++;
    }
    expect(headings).toBeGreaterThan(500);
    for (const line of ["## Title", "## Title ##", "## Title #  ", "## a # b", "## #", "## ", "### Sub — 5", "####### x", "##\u2028x"]) {
      expect(parseDescartes(["## Q", line], L)).toEqual(oldUnderQuestion(line));
    }
  });

  it("the decision and its bold label read as before", () => {
    const OLD_BOLD_LABEL_RE = /^\*\*([^*]+?)\*\*\s*(.*)$/;
    /** The lines above the first question, as parseDescartes read them before. */
    const oldDecision = (raws: string[]) => {
      const sq = parseDescartes([], L);
      for (const raw of raws) {
        const line = raw.trim();
        if (!line) continue;
        const bold = OLD_BOLD_LABEL_RE.exec(line);
        if (bold && !sq.decision) { sq.decisionLabel = bold[1]; sq.decision = bold[2]; }
        else sq.decision = sq.decision ? `${sq.decision} ${line}` : line;
      }
      return sq;
    };
    const parts = ["**", "*", "a", "b c", ":", " ", "  ", "\t", "\u00a0", "\u2028", "\u2029", "\r", "\n", "\r\n", "**Decision:**", "x*y"];
    let labelled = 0;
    const firsts = randomLines(parts, 4000, 17);
    const seconds = randomLines(parts, 4000, 19);
    for (const [i, rest] of firsts.entries()) {
      const one = ["**" + rest];
      const two = [i % 2 ? "**" + rest : rest, "**" + seconds[i]];
      expect(parseDescartes(one, L), JSON.stringify(one)).toEqual(oldDecision(one));
      expect(parseDescartes(two, L), JSON.stringify(two)).toEqual(oldDecision(two));
      if (OLD_BOLD_LABEL_RE.test(one[0].trim())) labelled++;
    }
    expect(labelled).toBeGreaterThan(500);
    for (const line of ["**Decision:** move to Berlin", "**Решение:**move", "**a**", "**a** \u2028 b", "**a**\u2028b", "**a** b\rc", "**a\nb** c", "** a ** b", "****", "**a*b** c"]) {
      expect(parseDescartes([line], L)).toEqual(oldDecision([line]));
    }
  });

  it("text is put on one line as before", () => {
    const parts = ["a", " ", "\n", "\r", "\r\n", "\t", "\u2028", "b", "  \n  "];
    for (const text of randomLines(parts, 4000, 3)) {
      const sq = parseDescartes([], L);
      sq.decision = text;
      expect(serializeDescartes(sq, L).split("\n")[1], JSON.stringify(text)).toBe(`**Decision:** ${oldOneLine(text)}`.trimEnd());
    }
  });

  it("long runs of spaces don't hang the square", () => {
    const pad = " ".repeat(40_000);
    expect(timed(() => expect(parseDescartes(["### a" + " ".repeat(5_000) + "x"], L).titles[0]).toBe("a" + " ".repeat(5_000) + "x"))).toBeLessThan(200);
    expect(timed(() => expect(parseItem("- a" + pad + "b").score).toBeNull())).toBeLessThan(200);
    expect(timed(() => expect(parseItem("- a" + pad + "(b").score).toBeNull())).toBeLessThan(200);
    expect(timed(() => expect(parseItem("- a" + pad + "- 7").score).toBe(7))).toBeLessThan(200);
    const sq = parseDescartes([], L);
    sq.decision = "a" + pad + "b";
    expect(timed(() => serializeDescartes(sq, L))).toBeLessThan(200);
    // A bold decision label, then spaces and a line break `.` doesn't cross: not a label.
    for (const br of ["\u2028", "\u2029", "\r", "\n"]) {
      const line = "**a**" + pad + "b" + br + "c";
      expect(timed(() => expect(parseDescartes([line], L)).toMatchObject({ decisionLabel: L.decision, decision: line }))).toBeLessThan(200);
    }
    expect(timed(() => expect(parseDescartes(["**a**" + pad + "b"], L)).toMatchObject({ decisionLabel: "a", decision: "b" }))).toBeLessThan(200);
    // The last line under the fourth question, tried as the result line.
    for (const tail of ["**R:** for 1 · against 2 —" + pad + "\u2028x\u2028y", "**R:** " + "x 1 ".repeat(10_000), "**R:**" + pad + "x" + pad + "1" + pad + "·"]) {
      expect(timed(() => expect(parseDescartes(["## a", "## b", "## c", "## d", tail], L).items[3]).toHaveLength(1))).toBeLessThan(200);
    }
  });
});
