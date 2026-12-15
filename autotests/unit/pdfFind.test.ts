import { describe, it, expect } from "vitest";
import { findHits, findOffsets, foldQuery, pageFindText, type FindRun } from "../../alt-text-editor/src/pdf/pdfFind";

// Find in a PDF: the page's text runs (the text layer's spans) joined into one string,
// case- and accent-insensitive, and matches mapped back to runs and offsets.

const runs = (...parts: (string | [string, "eol"])[]): FindRun[] =>
  parts.map((p) => (typeof p === "string" ? { str: p, hasEOL: false } : { str: p[0], hasEOL: true }));

/** The text each hit covers, read back from the runs. */
function covered(rs: FindRun[], q: string): string[] {
  return findHits(rs, foldQuery(q)).map(({ start, end }) => {
    let s = "";
    for (let i = start.run; i <= end.run; i++) {
      const from = i === start.run ? start.offset : 0;
      const to = i === end.run ? end.offset : rs[i].str.length;
      s += rs[i].str.slice(from, to) + (i < end.run && rs[i].hasEOL ? "⏎" : "");
    }
    return s;
  });
}

describe("foldQuery / pageFindText", () => {
  it("lowers case, takes accents off, opens ligatures", () => {
    expect(foldQuery("Ёлка Café ﬁnal")).toBe("елка cafe final");
  });

  it("keeps й a letter of its own, also written as и and a breve", () => {
    expect(foldQuery("Мой Йод")).toBe("мой йод");
    expect(foldQuery("мои\u0306")).toBe("мой");
  });

  it("makes any run of spaces or a line break one space, and trims", () => {
    expect(foldQuery("  a \t\u00a0 b  ")).toBe("a b");
    expect(pageFindText(runs(["one", "eol"], "two  ", ["", "eol"], "three"))).toBe("one two three");
  });

  it("drops invisible characters", () => {
    expect(foldQuery("in\u00advis\u200bible")).toBe("invisible");
  });

  it("joins a word hyphenated at a line's end, not a dash between words", () => {
    expect(pageFindText(runs(["exam-", "eol"], "ple text"))).toBe("example text");
    expect(pageFindText(runs(["well-", "eol"], "Known"))).toBe("well- known");
    expect(pageFindText(runs(["a -", "eol"], "b"))).toBe("a - b");
    expect(pageFindText(runs("exam-", "ple"))).toBe("exam-ple"); // no line ends there
  });

  it("joins a hyphenated word when the line break is a run of its own (tagged PDFs)", () => {
    expect(pageFindText(runs("an exam-", ["", "eol"], "ple here"))).toBe("an example here");
    expect(pageFindText(runs("well-", ["", "eol"], "Known"))).toBe("well- known");
  });

  it("adds no space at a line break after Chinese or Japanese", () => {
    expect(pageFindText(runs(["这是一个", "eol"], "测试文本"))).toBe("这是一个测试文本");
    expect(pageFindText(runs("これは", ["", "eol"], "テスト"))).toBe("これはテスト");
    expect(pageFindText(runs(["这是", "eol"], "text"))).toBe("这是text");
    expect(pageFindText(runs(["text", "eol"], "这是"))).toBe("text 这是");
  });
});

describe("findOffsets", () => {
  it("finds every match, not overlapping", () => {
    expect(findOffsets("aaaa", "aa")).toEqual([0, 2]);
    expect(findOffsets("abc abc", "abc")).toEqual([0, 4]);
    expect(findOffsets("abc", "")).toEqual([]);
    expect(findOffsets("abc", "x")).toEqual([]);
  });
});

describe("findHits", () => {
  it("maps a match inside one run", () => {
    const rs = runs("Hello world");
    expect(findHits(rs, foldQuery("WORLD"))).toEqual([{ start: { run: 0, offset: 6 }, end: { run: 0, offset: 11 } }]);
  });

  it("maps a match across runs and a line break", () => {
    const rs = runs("The quick", ["brown", "eol"], "fox jumps");
    expect(covered(rs, "quickbrown fox")).toEqual(["quickbrown⏎fox"]);
    expect(covered(rs, "brown fox")).toEqual(["brown⏎fox"]);
  });

  it("finds accented and differently cased text, mapping to the original characters", () => {
    // "é" written as e + a combining accent: two code units in the run, one letter found.
    const rs = runs("Le CAFE\u0301 et l'été");
    expect(covered(rs, "café")).toEqual(["CAFE\u0301"]);
    expect(covered(rs, "ete")).toEqual(["été"]);
  });

  it("finds a hyphenated word whole, covering the hyphen", () => {
    expect(covered(runs(["exam-", "eol"], "ple"), "example")).toEqual(["exam-⏎ple"]);
    expect(covered(runs("an exam-", ["", "eol"], "ple"), "example")).toEqual(["exam-⏎ple"]);
  });

  it("finds Chinese across a line break", () => {
    expect(covered(runs(["这是一个", "eol"], "测试文本"), "一个测试")).toEqual(["一个⏎测试"]);
  });

  it("keeps offsets right after characters outside the BMP and ligatures", () => {
    const rs = runs("𝔄 ﬁne day");
    const [hit] = findHits(rs, foldQuery("fine"));
    expect(hit).toEqual({ start: { run: 0, offset: 3 }, end: { run: 0, offset: 6 } });
    expect(covered(rs, "day")).toEqual(["day"]);
  });

  it("lists matches in page order, as findOffsets counts them", () => {
    const rs = runs(["ab", "eol"], "x ab", "ab");
    const q = foldQuery("ab");
    expect(findHits(rs, q)).toHaveLength(findOffsets(pageFindText(rs), q).length);
    expect(covered(rs, "ab")).toEqual(["ab", "ab", "ab"]);
  });

  it("finds Cyrillic regardless of case and ё", () => {
    expect(covered(runs("ЁЖИК в тумане"), "ежик")).toEqual(["ЁЖИК"]);
    expect(covered(runs("еж и ёж"), "ёж")).toEqual(["еж", "ёж"]);
  });

  it("doesn't take й for и", () => {
    expect(covered(runs("мои свои"), "мой")).toEqual([]);
    expect(covered(runs("мой край"), "мои")).toEqual([]);
    expect(covered(runs("Мой край"), "МОЙ")).toEqual(["Мой"]);
    // Written as и and a breve, on the page or in the query: the match covers both.
    expect(covered(runs("мои\u0306 край"), "мой")).toEqual(["мои\u0306"]);
    expect(covered(runs("мой край"), "мои\u0306")).toEqual(["мой"]);
  });
});
