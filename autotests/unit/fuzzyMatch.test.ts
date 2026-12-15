import { describe, it, expect } from "vitest";
import { matchScore } from "../../alt-text-editor/src/fuzzyMatch";

describe("matchScore — ⌘P / ⌘O", () => {
  it("letters in order: word starts and runs rank higher", () => {
    expect(matchScore("Insert Table", "tbl")).toBeGreaterThan(matchScore("Insert Bullet List", "tbl"));
  });
  it("ranks a start over word starts over contains over letters in order", () => {
    expect(matchScore("Insert Table", "ins")).toBe(4);
    expect(matchScore("Insert Table", "ins tab")).toBe(3);
    expect(matchScore("Insert Table", "table")).toBe(3);
    expect(matchScore("Toggle Strikethrough", "rike")).toBe(2);
    expect(matchScore("Insert Table", "tbl")).toBeGreaterThanOrEqual(1);
    expect(matchScore("Insert Table", "tbl")).toBeLessThan(2);
  });
  it("no match, and an empty query matching everything", () => {
    expect(matchScore("Insert Table", "zzz")).toBe(-1);
    expect(matchScore("Insert Table", "tab ins")).toBe(-1); // words out of order
    expect(matchScore("Anything", "  ")).toBe(0);
  });
  it("any alphabet, any case", () => {
    expect(matchScore("Вставить таблицу", "вст таб")).toBe(3);
    expect(matchScore("Projects/Sub/Deep", "SUB")).toBe(3);
  });
});

describe("matchScore — letters in order, kept in one word", () => {
  it("'tbl' puts Insert Table over Link to block (its t starts a filler word)", () => {
    expect(matchScore("Insert Table", "tbl")).toBeGreaterThan(matchScore("Link to block", "tbl"));
    expect(matchScore("Toggle Table of Contents", "tbl")).toBeGreaterThan(matchScore("Link to block", "tbl"));
  });
  it("letters that each start a word still rank highest", () => {
    expect(matchScore("Insert Code Block", "icb")).toBeGreaterThan(matchScore("Insert Table", "itb"));
    expect(matchScore("Code Block", "cb")).toBeLessThan(2);
  });
});

describe("matchScore — how a letter is spelled", () => {
  it("a name stored decomposed (NFD) matches the same name typed", () => {
    expect(matchScore("Отчёт".normalize("NFD"), "отчёт")).toBe(4);
    expect(matchScore("Мой план".normalize("NFD"), "мой")).toBe(4);
    expect(matchScore("Café".normalize("NFD"), "café")).toBe(4);
    expect(matchScore("Café", "café".normalize("NFD"))).toBe(4);
  });
  it("ё typed as е, either way round, but й isn't и", () => {
    expect(matchScore("Ёлка", "елка")).toBe(4);
    expect(matchScore("Елка", "ёлка")).toBe(4);
    expect(matchScore("Мой план", "мои")).toBe(-1);
  });
});
