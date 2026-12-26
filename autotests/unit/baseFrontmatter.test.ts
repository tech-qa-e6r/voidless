import { describe, it, expect } from "vitest";
import { parseFrontmatter } from "../../alt-text-editor/src/base/frontmatter";

describe("parseFrontmatter (aggregator)", () => {
  it("reads scalar fields", () => {
    expect(parseFrontmatter("---\ntitle: Hello\nstatus: done\n---\nbody")).toEqual({
      title: "Hello",
      status: "done",
    });
  });

  it("reads inline [a, b] arrays", () => {
    expect(parseFrontmatter("---\ntags: [a, b, c]\n---")).toEqual({ tags: ["a", "b", "c"] });
  });

  it("strips quotes from scalars and array items", () => {
    expect(parseFrontmatter('---\ntitle: "Hi"\ntags: ["x", "y"]\n---')).toEqual({
      title: "Hi",
      tags: ["x", "y"],
    });
  });

  it("returns {} when there is no frontmatter block", () => {
    expect(parseFrontmatter("plain note, no fm")).toEqual({});
  });

  it("returns {} when the frontmatter block is never closed", () => {
    expect(parseFrontmatter("---\ntitle: x")).toEqual({});
  });

  it("reads block lists — how Obsidian writes tags and aliases", () => {
    expect(parseFrontmatter("---\ntags:\n  - work\n  - \"q3\"\naliases:\n- Plan\nstatus: todo\n---\n")).toEqual({
      tags: ["work", "q3"],
      aliases: ["Plan"],
      status: "todo",
    });
  });

  it("indented lines don't become fields of their own", () => {
    const fm = "---\nstatus: todo\nmeta:\n  owner: me\n  due: 2026-10-01\nlinks:\n  - url: http://x\n---\n";
    expect(parseFrontmatter(fm)).toEqual({ status: "todo", links: ["url: http://x"] });
  });

  it("| and > text is one value; comments and an empty key", () => {
    const fm = "---\n# a comment\nabout: |\n  line one\n  line two\nstatus: done # finished\nurl: http://x.com/#top\nempty:\n---\n";
    expect(parseFrontmatter(fm)).toEqual({ about: "line one line two", status: "done", url: "http://x.com/#top", empty: "" });
  });

  // As YAML reads it: kept whole, '"Done" # c' was a column of its own on the board.
  it("a quoted value's comment isn't the value; a ' #' in its quotes is", () => {
    const fm = "---\na: \"Waiting: Bob\" # c\nb: 'it''s'  # c\nc: \"x # y\"\nd: \"x\"#y\ne: 15\" # c\nl:\n- \"p\" # q\n---\n";
    expect(parseFrontmatter(fm)).toEqual({ a: "Waiting: Bob", b: "it's", c: "x # y", d: '"x"#y', e: '15"', l: ["p"] });
  });

  it("CRLF line ends and a byte-order mark (Windows notes)", () => {
    expect(parseFrontmatter("\uFEFF---\r\nstatus: todo\r\ntags:\r\n  - a\r\n---\r\nbody")).toEqual({ status: "todo", tags: ["a"] });
  });

  it("the block ends at a --- line of its own, not at ---- or a --- inside a value", () => {
    expect(parseFrontmatter("---\nnote: a --- b\n----\nstatus: x\n---\n")).toEqual({ note: "a --- b", status: "x" });
  });
  it("quoted values are the text they hold: '' in single quotes, \\\" in double ones", () => {
    expect(parseFrontmatter("---\na: 'it''s'\nb: \"say \\\"hi\\\"\"\nc: \"C:\\\\x\"\n---\n")).toEqual({ a: "it's", b: 'say "hi"', c: "C:\\x" });
  });

  it("an inline array splits on commas outside quotes only", () => {
    expect(parseFrontmatter("---\npeople: [\"Smith, John\", Ann]\n---\n")).toEqual({ people: ["Smith, John", "Ann"] });
    expect(parseFrontmatter("---\npeople: ['Doe, Jane', 'it''s, ok']\n---\n")).toEqual({ people: ["Doe, Jane", "it's, ok"] });
    expect(parseFrontmatter("---\na: [\"say \\\"x, y\\\"\", b]\n---\n")).toEqual({ a: ['say "x, y"', "b"] });
  });

  it("inline arrays: unquoted items, spaces, a trailing comma, empty ones", () => {
    expect(parseFrontmatter("---\na: [ x ,y,  z w ,]\nb: []\nc: [ ]\nd: [it's, b]\n---\n")).toEqual({
      a: ["x", "y", "z w"], b: [], c: [], d: ["it's", "b"],
    });
  });

  // …its lone quote kept, as written (see "a lone quote at an item's or value's edge").
  it("an unclosed quote in an inline array splits as before", () => {
    expect(parseFrontmatter("---\na: [\"x, y]\n---\n")).toEqual({ a: ["\"x", "y"] });
  });

  // A quote that closes inside the item ("'90s, it's") didn't quote it: the item is plain.
  it("a quote closing mid-item doesn't swallow the next comma", () => {
    expect(parseFrontmatter("---\naliases: [Nineties, '90s, it's]\n---\n")).toEqual({ aliases: ["Nineties", "'90s", "it's"] });
    expect(parseFrontmatter("---\na: [\"x\" y, z]\n---\n")).toEqual({ a: ["\"x\" y", "z"] });
    expect(parseFrontmatter("---\na: [ 'x, y' , z ]\n---\n")).toEqual({ a: ["x, y", "z"] });
    expect(parseFrontmatter("---\na: [\"p, q\", \"r]\n---\n")).toEqual({ a: ["p, q", "\"r"] });
  });

  // nodeEdits writes a multi-line value as a JSON string: Bases, cards and filters showed
  // its "\n" as such.
  it("a double-quoted value's escapes are the characters they stand for", () => {
    expect(parseFrontmatter("---\nweek: \"Mon - a\\nTue - b\"\nt: \"a\\tb\\r\\/\\u00e9\\u263A\"\nodd: \"a\\qb\"\nl: [\"x\\ny\"]\nm:\n  - \"p\\nq\"\n---\n")).toEqual({
      week: "Mon - a\nTue - b", t: "a\tb\r/é☺", odd: "a\\qb", l: ["x\ny"], m: ["p\nq"],
    });
    expect(parseFrontmatter("---\nw: \"C:\\\\new\"\ns: 'a\\nb'\n---\n")).toEqual({ w: "C:\\new", s: "a\\nb" });
  });

  // A quote that doesn't both open and close an item is part of it: inch marks lost their ".
  it("a lone quote at an item's or value's edge is kept", () => {
    expect(parseFrontmatter("---\nsize: [13\", 15\", 17\"]\nwho: [Jones', Smith]\nwhen: ['til, now]\nmark: 15\"\nera: '90s\n---\n")).toEqual({
      size: ['13"', '15"', '17"'], who: ["Jones'", "Smith"], when: ["'til", "now"], mark: '15"', era: "'90s",
    });
  });

  it("column-0 \"- …\" lines under a key with a value aren't its list", () => {
    expect(parseFrontmatter("---\nDate: 28/10/2026\n- bought milk\nstatus: x\n---\n")).toEqual({ Date: "28/10/2026", status: "x" });
  });

  it("a comment inside a column-0 list doesn't end it", () => {
    expect(parseFrontmatter("---\ntags:\n- a\n# old\n- b\nstatus: x\n---\n")).toEqual({ tags: ["a", "b"], status: "x" });
    expect(parseFrontmatter("---\ntags:\n  - a\n\n  # old\n\n  - b\n---\n")).toEqual({ tags: ["a", "b"] });
  });

  // Hand-typed backslashes (a Windows path, a regex) aren't escapes: read as escapes,
  // "C:\Users\new\tasks" showed a line break and a tab in tables, cards and filters.
  it("a double-quoted value with a backslash that isn't an escape reads as written", () => {
    expect(parseFrontmatter('---\nsource: "C:\\Users\\new\\tasks"\nre: "\\d+\\s\\w"\nmix: "say \\"hi\\" \\d \\\\"\n---\n')).toEqual({
      source: "C:\\Users\\new\\tasks", re: "\\d+\\s\\w", mix: 'say "hi" \\d \\',
    });
    expect(parseFrontmatter('---\nl: ["C:\\new\\x", "\\U0041"]\nm:\n  - "D:\\temp\\Docs"\n---\n')).toEqual({
      l: ["C:\\new\\x", "\\U0041"], m: ["D:\\temp\\Docs"],
    });
  });

  // \f \b \a \v \e \0, \N \_ \L \P stand for characters notes don't hold: typed, they're
  // LaTeX's \frac, \beta, \Lambda or a regex's \b.
  it("LaTeX and a regex's word bounds read as written", () => {
    expect(parseFrontmatter('---\nf: "\\frac{a}{b}"\nr: "\\bword\\b"\ng: "\\alpha + \\Lambda"\np: "D:\\Projects\\new"\n---\n')).toEqual({
      f: "\\frac{a}{b}", r: "\\bword\\b", g: "\\alpha + \\Lambda", p: "D:\\Projects\\new",
    });
  });

  it("written escapes (JSON's, YAML's hex ones) still read as what they stand for", () => {
    expect(parseFrontmatter('---\nw: "C:\\\\Users\\\\new"\nj: "a\\nb\\t\\"c\\"\\/"\nh: "\\x41\\u0042\\U0001F600\\ d"\n---\n')).toEqual({
      w: "C:\\Users\\new", j: 'a\nb\t"c"/', h: "AB\u{1F600} d",
    });
  });
});

