import { describe, it, expect } from "vitest";
import { parseInline, parseWhatsNew, groupEntries } from "../../alt-text-editor/src/whatsNewMarkdown";
import { applyLangSetting } from "../../alt-text-editor/src/i18n";
import { buildWhatsNewContent } from "../../alt-text-editor/src/whatsNew";

describe("inline spans", () => {
  it("reads bold, italic and code", () => {
    expect(parseInline("a **b** *c* `d`")).toEqual([
      { kind: "text", text: "a " },
      { kind: "bold", text: "b" },
      { kind: "text", text: " " },
      { kind: "italic", text: "c" },
      { kind: "text", text: " " },
      { kind: "code", text: "d" },
    ]);
  });

  it("reads both link forms", () => {
    expect(parseInline("see [the docs](https://x.dev/a) and https://y.dev")).toEqual([
      { kind: "text", text: "see " },
      { kind: "link", text: "the docs", href: "https://x.dev/a" },
      { kind: "text", text: " and " },
      { kind: "link", text: "https://y.dev", href: "https://y.dev" },
    ]);
  });

  it("leaves plain text alone", () => {
    expect(parseInline("nothing to mark up")).toEqual([{ kind: "text", text: "nothing to mark up" }]);
    expect(parseInline("")).toEqual([]);
  });

  it("does not mistake a lone asterisk for italics", () => {
    expect(parseInline("2 * 3 = 6")).toEqual([{ kind: "text", text: "2 * 3 = 6" }]);
  });
});

describe("blocks", () => {
  it("reads headings and paragraphs", () => {
    const blocks = parseWhatsNew("# Title\n\nsome text\n\n## Section");
    expect(blocks.map((b) => b.kind)).toEqual(["h1", "p", "h2"]);
    expect(blocks[1]).toEqual({ kind: "p", spans: [{ kind: "text", text: "some text" }] });
  });

  it("keeps a wrapped tour entry as one item", () => {
    const blocks = parseWhatsNew("1. **AI** — does things\n   across two lines\n\n2. Next");
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({ kind: "item", marker: "1." });
    expect(blocks[0].spans.map((s) => s.text).join("")).toBe("AI — does things across two lines");
    expect(blocks[1]).toMatchObject({ kind: "item", marker: "2." });
  });

  it("ends a block at a blank line", () => {
    expect(parseWhatsNew("one\n\ntwo").map((b) => b.kind)).toEqual(["p", "p"]);
  });

  // A Windows checkout hands the bundled file over with CRLF endings, and the
  // heading/item anchors do not match across a stray \r — the whole screen came out
  // as one run of plain paragraphs.
  it("reads CRLF line endings the same as LF", () => {
    const crlf = "# What's new:\r\n\r\n## Inside\r\n\r\n1. **AI** — does things\r\n";
    expect(parseWhatsNew(crlf).map((b) => b.kind)).toEqual(["h1", "h2", "item"]);
    expect(parseWhatsNew(crlf)[0].spans.map((s) => s.text).join("")).toBe("What's new:");
  });

  it("reads a line of screenshots as one block, Windows line ends too", () => {
    const blocks = parseWhatsNew("1. **A** — text\r\n\r\n![[a.webp|420]] ![[b.webp]]\r\n");
    expect(blocks[1]).toEqual({ kind: "shots", shots: [{ name: "a.webp", width: 420 }, { name: "b.webp", width: null }] });
  });

  it("an image token inside a sentence stays text", () => {
    expect(parseWhatsNew("see ![[a.webp]] here")[0].kind).toBe("p");
  });

  it("reads the real What's new text end to end", () => {
    const blocks = parseWhatsNew(buildWhatsNewContent("26.8.27.1"));
    expect(blocks[0]).toMatchObject({ kind: "h1" });
    // Every numbered entry of the tour survives as its own item.
    const items = blocks.filter((b) => b.kind === "item");
    expect(items.length).toBeGreaterThan(10);
    // And the changelog and support links on top are links, not stray text.
    const links = blocks.flatMap((b) => ("spans" in b ? b.spans : [])).filter((s) => s.kind === "link");
    expect(links.some((l) => l.href === "https://github.com/tech-qa-e6r/voidless/releases")).toBe(true);
    expect(links.some((l) => l.href === "https://github.com/tech-qa-e6r/voidless/issues")).toBe(true);
  });
});

// Each entry is one piece, as on the site: the picture lines under it all go with it.
// Laid out block by block, only the first line sat under the entry's text.
describe("groupEntries", () => {
  it("takes every line of pictures into its entry, with its number and title", () => {
    const units = groupEntries(parseWhatsNew("9. **Link + split** — a `/` b\n\n![[a.webp|10]]\n![[b.webp|20]] ![[c.webp]]\n\n10. **Next** — x"));
    expect(units).toEqual([
      {
        kind: "entry", num: "09", title: "Link + split",
        spans: [{ kind: "text", text: "a " }, { kind: "code", text: "/" }, { kind: "text", text: " b" }],
        shots: [[{ name: "a.webp", width: 10 }], [{ name: "b.webp", width: 20 }, { name: "c.webp", width: null }]],
      },
      { kind: "entry", num: "10", title: "Next", spans: [{ kind: "text", text: "x" }], shots: [] },
    ]);
  });

  it("pictures before any entry stay on their own; an entry without a bold lead keeps its text", () => {
    const units = groupEntries(parseWhatsNew("intro\n\n![[w.webp|900]]\n\n1. plain entry"));
    expect(units.map((u) => u.kind)).toEqual(["p", "shots", "entry"]);
    expect(units[2]).toMatchObject({ num: "01", title: null, spans: [{ kind: "text", text: "plain entry" }] });
  });

  it("every entry of the real guide has its title, in both languages", () => {
    for (const lang of ["en", "ru"] as const) {
      applyLangSetting(lang, undefined);
      try {
        const entries = groupEntries(parseWhatsNew(buildWhatsNewContent("26.10.7.1"))).filter((u) => u.kind === "entry");
        expect(entries.length).toBeGreaterThan(5);
        expect(entries.every((e) => e.kind === "entry" && e.title)).toBe(true);
      } finally {
        applyLangSetting("en", undefined);
      }
    }
  });
});
