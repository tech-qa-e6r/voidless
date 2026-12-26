import { describe, it, expect } from "vitest";
import {
  splitLinkTarget, anchorInLine, blockAt, findBlock, findHeading, listBlocks, findPhrase,
  newBlockId, anchorInsert, makeBlockLink, shortLabel, findAnchor, refindBlock, headingLinkReaches, headingSlug,
} from "../../alt-text-editor/src/blockLinks";
import { findPageLinks, spotArrow } from "../../alt-text-editor/src/livePreview";

describe("splitLinkTarget", () => {
  it("block in another note", () => expect(splitLinkTarget("Plan#^ab12")).toEqual({ note: "Plan", block: "ab12" }));
  it("block in the same note", () => expect(splitLinkTarget("#^ab12")).toEqual({ note: "", block: "ab12" }));
  it("heading", () => expect(splitLinkTarget("Work/Plan#Goals")).toEqual({ note: "Work/Plan", heading: "Goals" }));
  it("plain page", () => expect(splitLinkTarget("Plan")).toEqual({ note: "Plan" }));
});

describe("anchorInLine", () => {
  it("finds the mark at the end", () => expect(anchorInLine("some text ^ab-1")).toEqual({ from: 9, to: 15, id: "ab-1" }));
  it("needs a space before it", () => expect(anchorInLine("x^ab")).toBeNull());
  it("not in the middle", () => expect(anchorInLine("a ^ab b")).toBeNull());
});

const NOTE = [
  "---",
  "tags: x ^nope",
  "---",
  "# Goals",
  "",
  "First line of a paragraph",
  "second line of it ^para1",
  "",
  "- [ ] buy milk ^item1",
  "- call mom",
  "",
  "```",
  "code ^code1",
  "```",
  "| a | b |",
].join("\n");

describe("findBlock", () => {
  it("a paragraph covers all its lines, the mark on the last", () => {
    const b = findBlock(NOTE, "para1")!;
    expect(NOTE.slice(b.from, b.to)).toBe("First line of a paragraph\nsecond line of it ^para1");
    expect(b.text).toBe("First line of a paragraph second line of it");
  });
  it("a list item is a block of its own, text without the checkbox", () => {
    const b = findBlock(NOTE, "item1")!;
    expect(NOTE.slice(b.from, b.to)).toBe("- [ ] buy milk ^item1");
    expect(b.text).toBe("buy milk");
  });
  it("ignores marks in code and frontmatter", () => {
    expect(findBlock(NOTE, "code1")).toBeNull();
    expect(findBlock(NOTE, "nope")).toBeNull();
  });
  it("is case-insensitive like Obsidian", () => expect(findBlock(NOTE, "PARA1")).not.toBeNull());
  it("reads Windows line ends", () => {
    const crlf = NOTE.replace(/\n/g, "\r\n");
    const b = findBlock(crlf, "item1")!;
    expect(crlf.slice(b.from, b.to)).toBe("- [ ] buy milk ^item1");
  });
});

describe("findHeading / blockAt / listBlocks", () => {
  it("heading by its text", () => expect(findHeading(NOTE, "goals")?.kind).toBe("heading"));
  it("blockAt on a blank line or a table is null", () => {
    expect(blockAt(NOTE, NOTE.indexOf("\n\nFirst") + 1)).toBeNull();
    expect(blockAt(NOTE, NOTE.indexOf("| a"))).toBeNull();
  });
  it("blockAt in the first line of a paragraph gives the whole paragraph", () => {
    expect(blockAt(NOTE, NOTE.indexOf("First"))?.id).toBe("para1");
  });
  it("lists headings and blocks once each, top to bottom", () => {
    expect(listBlocks(NOTE).map((b) => b.text)).toEqual([
      "Goals", "First line of a paragraph second line of it", "buy milk", "call mom",
    ]);
  });
});

describe("block text reads like the screen", () => {
  it("links show their words, pictures and comments drop out", () => {
    const doc = "See [[Plan#^abc123|the goal]]%%x%% and [[Work/Ideas]] or [site](https://a.b) ![[p.png|300]] **now** ==hi==";
    expect(blockAt(doc, 0)!.text).toBe("See the goal and Ideas or site now hi");
  });
  it("italic reads as its words, as bold does; a lone * and snake_case stay", () => {
    expect(blockAt("Text with **bold**, *italic*, _this_ and ~~struck~~.", 0)!.text).toBe("Text with bold, italic, this and struck.");
    expect(blockAt("2 * 3 * 4 and my_var_name", 0)!.text).toBe("2 * 3 * 4 and my_var_name");
  });
  it("a heading with emphasis is found by a link written with or without it", () => {
    const doc = "## *Draft* and **final** plan\n\ntext";
    expect(findHeading(doc, "*Draft* and **final** plan")?.kind).toBe("heading");
    expect(findHeading(doc, "Draft and final plan")?.kind).toBe("heading");
  });
  it("a heading with a link is found by the words it shows", () => {
    const doc = "## Risks of [[Plan|the plan]]\n\ntext";
    expect(findHeading(doc, "Risks of the plan")?.kind).toBe("heading");
  });
  // GitHub and most exporters link a heading by its slug — "This spot is gone" for it.
  it("a heading is found by its GitHub-style slug too", () => {
    const doc = "# Setup guide\n\na\n\n## What's new?\n\nb\n\n## What's new?\n\nc\n\n## 1. Intro\n\n## **Bold** title\n\n## Привет мир";
    const at = (slug: string) => findHeading(doc, slug)?.from;
    expect(at("setup-guide")).toBe(0);
    expect(at("whats-new")).toBe(doc.indexOf("## What's new?"));
    expect(at("whats-new-1")).toBe(doc.lastIndexOf("## What's new?"));
    expect(at("1-intro")).toBe(doc.indexOf("## 1. Intro"));
    expect(at("bold-title")).toBe(doc.indexOf("## **Bold**"));
    expect(at("привет-мир")).toBe(doc.indexOf("## Привет"));
    expect(at("whats-new-2")).toBeUndefined();
    expect(at("nothere")).toBeUndefined();
    // Text with spaces is never a slug.
    expect(at("setup guide")).toBe(0);
    expect(at("whats new")).toBeUndefined();
  });
  it("headingSlug", () => {
    expect(headingSlug("What's new?")).toBe("whats-new");
    expect(headingSlug("C++ & Rust: notes")).toBe("c--rust-notes");
    expect(headingSlug("snake_case-and-dash")).toBe("snake_case-and-dash");
  });
});

describe("findPhrase", () => {
  const b = findBlock(NOTE, "para1")!;
  it("as written", () => {
    const r = findPhrase(NOTE, b, "second line")!;
    expect(NOTE.slice(r.from, r.to)).toBe("second line");
  });
  it("ignoring case", () => expect(findPhrase(NOTE, b, "FIRST LINE")).not.toBeNull());
  it("rewritten phrase → null (the whole block lights up)", () => expect(findPhrase(NOTE, b, "gone")).toBeNull());
});

describe("marking a block", () => {
  it("new id is fresh and has a letter", () => {
    const seq = [0, 0, 0, 0, 0, 0, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1];
    let i = 0;
    const id = newBlockId("x ^aaaaaa", () => seq[i++ % seq.length]);
    expect(id).not.toBe("aaaaaa");
    expect(id).toMatch(/^[a-z0-9]{6}$/);
  });
  it("goes at the end of the last line, trailing spaces dropped", () => {
    const doc = "one\ntwo  \n\nnext";
    const b = blockAt(doc, 0)!;
    const ins = anchorInsert(doc, b, "abc");
    expect(doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to)).toBe("one\ntwo ^abc\n\nnext");
  });
});

// Q6: its lines were listed as blocks — a mark on its foot line turned the whole square into
// raw text, on an answer it ate the rating ("- salary — 8 ^abc").
describe("a Descartes square holds no blocks", () => {
  const SQUARE = [
    "<!-- descartes -->", "**Decision:** move", "### What will happen if I do it?", "- salary — 8",
    "### What will happen if I don't?", "### What won't happen if I do it?", "### What won't happen if I don't?",
    "", "**Result:** for 8 · against 0 — do it", "<!-- /descartes -->",
  ].join("\n");
  const doc = `Intro\n${SQUARE}\nAfter it\n\n- item`;
  it("none of its lines is listed for \"Link to block\" — the text right above and below it stays its own", () => {
    expect(listBlocks(doc).map((b) => b.text)).toEqual(["Intro", "After it", "item"]);
  });
  it("the caret on its edge finds no block to copy a link to, nor a mark or heading in it", () => {
    expect(blockAt(doc, doc.indexOf("<!-- descartes")) ).toBeNull();
    expect(blockAt(doc, doc.indexOf("<!-- /descartes"))).toBeNull();
    expect(findHeading(doc, "What will happen if I do it?")).toBeNull();
    expect(findBlock(doc.replace("- salary — 8", "- salary — 8 ^abc"), "abc")).toBeNull();
  });
  it("App's mark finds it again by its text: an answer of a square isn't found (the mark refused)", () => {
    // markBlock / insertBlockLink re-find a picked block with listBlocks by its text.
    expect(listBlocks(doc).find((b) => b.text === "salary — 8")).toBeUndefined();
    expect(listBlocks(doc).find((b) => b.text.startsWith("Result"))).toBeUndefined();
  });
  it("in a code block it's code — its lines are as before (none listed either)", () => {
    expect(listBlocks("```\n" + SQUARE + "\n```\nx").map((b) => b.text)).toEqual(["x"]);
  });
  it("an unclosed one is plain text, listed as before (its comment line is a comment, as any is)", () => {
    expect(listBlocks("<!-- descartes -->\n### Q\n- a — 1").map((b) => b.text)).toEqual(["Q", "a — 1"]);
  });
});

describe("makeBlockLink + findPageLinks", () => {
  it("builds an Obsidian link with the phrase comment", () => {
    expect(makeBlockLink("Plan", "^ab12", "see [this]", "buy milk")).toBe("[[Plan#^ab12|see this]]%%buy milk%%");
  });
  it("same note has no note name", () => expect(makeBlockLink("", "^ab12", "here")).toBe("[[#^ab12|here]]"));
  it("the phrase comes back as part of the token", () => {
    const [tok] = findPageLinks("go [[Plan#^ab12|there]]%%buy milk%% now");
    expect(tok).toMatchObject({ target: "Plan#^ab12", label: "there", phrase: "buy milk", raw: "[[Plan#^ab12|there]]%%buy milk%%" });
  });
  it("a comment after a page link is not swallowed", () => {
    const [tok] = findPageLinks("[[Plan]]%%note%%");
    expect(tok.raw).toBe("[[Plan]]");
    expect(tok.phrase).toBeUndefined();
  });
  it("shortLabel drops markup from selected words, keeps snake_case", () => {
    expect(shortLabel("**important** and *this* one", 200)).toBe("important and this one");
    expect(shortLabel("see [[Plan|the plan]] now", 200)).toBe("see the plan now");
    expect(shortLabel("my_var stays", 200)).toBe("my_var stays");
  });
  it("shortLabel drops a task's list prefix, outline numbers included", () => {
    expect(shortLabel("  1.2. [ ] buy milk", 200)).toBe("buy milk");
    expect(shortLabel("- [x] buy milk", 200)).toBe("buy milk");
  });
  it("shortLabel cuts on a word", () => {
    expect(shortLabel("a very long paragraph that goes on and on and on forever", 20)).toBe("a very long…");
  });
});

describe("a block link's arrow follows its target", () => {
  const doc = "See [[#^abc12|this]] here\n\nTarget para ^abc12\n\n## Goals\n";
  const at = doc.indexOf("[[");
  it("↓ / ↑ to a spot in this note, → into another", () => {
    expect(spotArrow("#^abc12", at, () => doc)).toBe("↓");
    expect(spotArrow("#^abc12", doc.length, () => doc)).toBe("↑");
    expect(spotArrow("#Goals", at, () => doc)).toBe("↓");
    let read = 0;
    expect(spotArrow("Plan#^abc12", at, () => { read++; return doc; })).toBe("→");
    expect(read).toBe(0); // another note's link doesn't read this one
  });
  it("? once the target's mark is gone", () => {
    expect(spotArrow("#^abc12", at, () => doc.replace(" ^abc12", ""))).toBe("?");
    expect(spotArrow("#Missing", at, () => doc)).toBe("?");
  });
});

describe("callouts", () => {
  const doc = [
    "Before",
    "<!-- callout #4c8dff --> Plan",
    "First line",
    "second line",
    "<!-- /callout -->",
    "<!-- callout #e5534b --> ",
    "- untitled item",
    "<!-- /callout -->",
  ].join("\n");

  it("a callout reads as its title, not its comment", () => {
    const b = blockAt(doc, doc.indexOf("Plan"))!;
    expect(b.text).toBe("Plan");
    expect(doc.slice(b.from, b.to)).toContain("second line");
    expect(doc.slice(b.lastFrom, b.lastTo)).toBe("<!-- callout #4c8dff --> Plan");
  });

  it("an untitled callout reads as its first line", () => {
    expect(blockAt(doc, doc.indexOf("#e5534b"))!.text).toBe("untitled item");
  });

  it("a paragraph inside stops at the comment lines, the foot isn't a block", () => {
    const b = blockAt(doc, doc.indexOf("First"))!;
    expect(b.text).toBe("First line second line");
    expect(blockAt(doc, doc.indexOf("<!-- /callout")) ).toBeNull();
  });

  it("the mark goes on the head line, so the foot still closes the callout", () => {
    const b = blockAt(doc, doc.indexOf("Plan"))!;
    const ins = anchorInsert(doc, b, "abc123");
    const marked = doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to);
    expect(marked).toContain("<!-- callout #4c8dff --> Plan ^abc123\n");
    expect(findBlock(marked, "abc123")!.text).toBe("Plan");
  });

  it("the picker lists the callout and what's inside it", () => {
    expect(listBlocks(doc).map((b) => b.text)).toEqual(["Before", "Plan", "First line second line", "untitled item", "untitled item"]);
  });
});

describe("a crafted note's links to its own headings are read in linear time, ordinary text as before", () => {
  // A line's text as it read before: these regexes ran over "[" (or, for *italic*, to the
  // end of the line) from every start, and each link to a spot in the note read it again.
  const OLD_ITALIC_RE = /(^|[^\w*\\])([*_])(?=[^\s*_])(.*?[^\s\\])\2(?![\w*])/g;
  const oldReadable = (text: string) => {
    const a = /[ \t]\^([A-Za-z0-9-]+)[ \t]*$/.exec(text);
    return (a ? text.slice(0, a.index) : text)
      .replace(/^<!-- callout #[0-9a-fA-F]{6} -->/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\s*([-*+]|\d+(?:\.\d+)*[.)])\s+(\[[ xX]\]\s+)?/, "")
      .replace(/^>\s?/, "")
      .replace(/!\[\[[^\]\n]*\]\]/g, "")
      .replace(/\[\[([^\]|\n]+?)(?:\\?\|([^\]\n]+))?\]\](?:%%[^%\n]*%%)?/g, (_m, target: string, alias?: string) =>
        (alias ?? target.replace(/#.*$/, "").split("/").pop() ?? "").trim())
      .replace(/!\[[^\]\n]*\]\([^)\n]*\)/g, "")
      .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, "$1")
      .replace(/%%[^%\n]*%%/g, "")
      .replace(/@⏰\[[^\]\n]*\]/g, "⏰")
      .replace(/\*\*|__|==|~~|`/g, "").replace(OLD_ITALIC_RE, "$1$3")
      .replace(/\s+/g, " ")
      .trim();
  };
  let seed = 13;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
  const pick = (parts: string[], n: number) => Array.from({ length: n }, () => parts[Math.floor(next() * parts.length)]).join("");
  // Processor time: the clock on the wall also counts the test files running beside this one.
  const timed = (fn: () => void) => { const at = process.cpuUsage(); fn(); const { user, system } = process.cpuUsage(at); return (user + system) / 1000; };

  it("emphasis reads as before, however the marks fall", () => {
    const parts = ["*", "_", "**", "__", " ", "a", "b", "\\", "1", "\t", "\u2028", "!", "(", ")", "]", "%%", "x_y", "é", "-", " ^ab", "==", " *a b*", "_c_", "*d*e"];
    let italic = 0;
    for (let n = 0; n < 8000; n++) {
      const line = "x " + pick(parts, 1 + Math.floor(next() * 12));
      expect(blockAt(line, 0)?.text, JSON.stringify(line)).toBe(oldReadable(line));
      if (OLD_ITALIC_RE.test(line)) italic++;
      OLD_ITALIC_RE.lastIndex = 0;
    }
    expect(italic).toBeGreaterThan(1000);
  });

  it("links, pictures, comments and alarms read as before", () => {
    const parts = [
      "[[Plan#^x|the goal]]", "[[Work/Plan]]", "[[Note#Head]]", "[[a\\|b]]", "%%p%%", "![[img.png|300]]", "![alt](a.png)", "[link](http://x)",
      "[wiki](https://en.wikipedia.org/wiki/Foo_(bar))", "@⏰[2026-06-09 10:00]", " ", "a", "*", "_", "**", "[x]", "]", "(", ")", "|", "#",
      // A target's "#…" goes only after its last line break, as `/#.*$/` read it.
      "[[a#b\u2028c]]", "[[a\u2028b#c]]", "[[x#y\r#z]]", "[[#h\u2029]]", "[[a#b#c|al]]", "[[p/q#r]]", "\u2028", "\r", "\u2029", "#\u2028",
    ];
    // linesOf keeps a line's text without its "\r" — what readable() is given.
    const asRead = (line: string) => (line.endsWith("\r") ? line.slice(0, -1) : line);
    for (let n = 0; n < 4000; n++) {
      const line = ["x ", "# ", "- [ ] ", "> ", "1.2. "][n % 5] + pick(parts, 1 + Math.floor(next() * 8));
      expect(blockAt(line, 0)?.text, JSON.stringify(line)).toBe(oldReadable(asRead(line)));
    }
    for (const line of ["[text [nested]](url)", "see [1] and [2](url)", "- [ ] [link](url) ^b1", "[a](u) [b](v) ![c](w) [d](x"]) {
      expect(blockAt(line, 0)?.text).toBe(oldReadable(line));
    }
  });

  it("a heading of brackets or marks doesn't hang the links to the note's headings", () => {
    const heads = ["[".repeat(32_000), " *a".repeat(16_000), "![[".repeat(16_000), "![a](".repeat(12_000), "[a](".repeat(12_000), "@⏰[".repeat(16_000), "[[a|".repeat(12_000), "[".repeat(32_000) + "]x"];
    for (const head of heads) {
      const doc = `# ${head}\n\nsee [[#nothere]]`;
      expect(timed(() => expect(findHeading(doc, "nothere")).toBeNull()), head.slice(0, 8)).toBeLessThan(200);
    }
    const para = "x" + " *a".repeat(16_000) + " ^abc";
    expect(timed(() => expect(findBlock(para, "abc")?.id).toBe("abc"))).toBeLessThan(200);
  });

  it("a link's target of hashes before a line break doesn't hang them either", () => {
    // `.` stops at these, so `/#.*$/` was tried from every "#" to the break.
    for (const br of ["\u2028", "\u2029", "\r"]) {
      const doc = `# [[${"#".repeat(32_000)}${br}]]\n\nsee [[#t1]] [[#t2]] [[#t3]] [[#t4]] [[#t5]]`;
      expect(timed(() => {
        for (let i = 1; i <= 5; i++) expect(findHeading((" " + doc).slice(1), `t${i}`)).toBeNull();
      }), JSON.stringify(br)).toBeLessThan(200);
      expect(blockAt(doc, 0)?.text).toBe("#".repeat(32_000)); // after its break: no "#…" to cut
      const small = `# [[a${"#".repeat(50)}${br}b#c]] [[x${br}y]]`;
      expect(blockAt(small, 0)?.text).toBe(oldReadable(small));
    }
  });

  it("a thousand links to different spots read the note once", () => {
    // One huge heading of ordinary text, then many headings and marked lines.
    const doc = [
      `# ${"word *it* [[a|b]] ".repeat(30_000)}`,
      ...Array.from({ length: 1000 }, (_, i) => `## Part *${i}*\nline ${i} ^m${i}`),
    ].join("\n");
    const starts: number[] = [];
    for (let at = doc.indexOf("\n## Part "); at >= 0; at = doc.indexOf("\n## Part ", at + 1)) starts.push(at + 1);
    const found: unknown[][] = [];
    expect(timed(() => {
      for (let i = 0; i < 1000; i++) {
        const d = i % 100 !== 50 ? doc : (" " + doc).slice(1); // now and then a new string, as doc.toString() gives
        found.push([findHeading(d, `Part ${i}`)?.text, findHeading(d, `part *${i}*`)?.from, findHeading(d, `t${i}`), findBlock(d, `M${i}`)?.text, findBlock(d, `x${i}`)]);
      }
      // Ten fresh copies of a ~540 KB note: a generous bound for a busy full run; the
      // per-link rescan this guards against took minutes.
    })).toBeLessThan(1000);
    expect(found).toEqual(Array.from({ length: 1000 }, (_, i) => [`Part ${i}`, starts[i], null, `line ${i}`, null]));
    // One long paragraph with a mark on every line: it's one block, read once.
    const para = Array.from({ length: 5000 }, (_, i) => `w *${i}* [[a|b]] ^p${i}`).join("\n");
    const ids: (string | undefined)[] = [];
    expect(timed(() => { for (let i = 0; i < 1000; i++) ids.push(findBlock(para, `p${i * 5}`)?.id); })).toBeLessThan(1000);
    expect(ids).toEqual(Array.from({ length: 1000 }, () => "p4999"));
    expect(findBlock(para, "p7")?.text).toBe(Array.from({ length: 5000 }, (_, i) => `w ${i} b`).join(" "));
  });

  it("found as before: the first heading or mark of its name, a copy each time", () => {
    const doc = [
      "---", "title: x ^fm", "---",
      "# Same", "a ^dup", "", "```", "# Code", "b ^code", "```",
      "## *Same*", "c ^DUP", "", "| row | ^row", "", "p1", "p2 ^mid", "p3 ^end",
      "<!-- callout #ff0000 --> Note ^cal", "inside", "<!-- /callout -->",
    ].join("\n");
    expect(findHeading(doc, "same")).toMatchObject({ kind: "heading", text: "Same" });
    expect(findHeading(doc, "same")?.from).toBe(doc.indexOf("# Same"));
    expect(findHeading(doc, "Code")).toBeNull();
    expect(findBlock(doc, "fm")).toBeNull();
    expect(findBlock(doc, "code")).toBeNull();
    expect(findBlock(doc, "dup")?.text).toBe("a");
    expect(findBlock(doc, "row")).toBeNull(); // a table row: the first such mark, and no block
    expect(findBlock(doc, "mid")).toEqual(findBlock(doc, "end"));
    expect(findBlock(doc, "mid")).toMatchObject({ text: "p1 p2 p3", id: "end" });
    expect(findBlock(doc, "cal")).toMatchObject({ text: "Note", id: "cal" });
    const a = findBlock(doc, "dup")!;
    a.text = "changed";
    expect(findBlock(doc, "dup")?.text).toBe("a");
  });

  it("many links to spots in one note read it once, and again once it changes", () => {
    const doc = Array.from({ length: 300 }, (_, i) => `## Part ${i} ${"[[a|b]] *c* ".repeat(80)}\ntext ^m${i}`).join("\n\n");
    const copies = Array.from({ length: 100 }, () => (" " + doc).slice(1)); // a new string per draw, as doc.toString() gives
    expect(timed(() => {
      for (const [i, d] of copies.entries()) {
        expect(findHeading(d, "nothere")).toBeNull();
        expect(findBlock(d, `m${i % 3}`)?.id).toBe(`m${i % 3}`);
      }
    })).toBeLessThan(200);
    const changed = doc + "\n\n## nothere";
    expect(findHeading(changed, "nothere")?.kind).toBe("heading");
    expect(findHeading(doc, "nothere")).toBeNull();
    expect(findBlock(doc + " ^zz", "zz")?.id).toBe("zz");
  });
});

describe("a table's settings line is no block", () => {
  const cfg = '<!-- table-columns: {"State":{"type":"select"}} -->';
  it("the paragraph right above a table ends before it: the mark goes on the paragraph", () => {
    const doc = `Tasks for today\n${cfg}\n| Name | State |\n| --- | --- |\n| a | b |\n`;
    const b = blockAt(doc, 3)!;
    expect(b.text).toBe("Tasks for today");
    expect(doc.slice(b.lastFrom, b.lastTo)).toBe("Tasks for today");
    const ins = anchorInsert(doc, b, "abc");
    expect((doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to)).split("\n").slice(0, 2)).toEqual(["Tasks for today ^abc", cfg]);
  });
  it("isn't listed for \"Link to block\", nor found at the caret", () => {
    const doc = `Notes about it\n\n${cfg}\n| a | b |\n| --- | --- |\n`;
    expect(listBlocks(doc).map((b) => b.text)).toEqual(["Notes about it"]);
    expect(blockAt(doc, doc.indexOf("table-columns"))).toBeNull();
  });
  it("text around a comment in a line is still text", () => {
    expect(listBlocks("a <!-- x --> b\n<!-- y --> c <!-- z -->\n").map((b) => b.text)).toEqual(["a <!-- x --> b <!-- y --> c <!-- z -->"]);
  });
});

describe("outline numbers (1.1.) are list items", () => {
  it("each is a block of its own, the mark on its own line", () => {
    const doc = "1. One\n1.1. Sub a\n1.2. Sub b\n2. Two\n";
    const b = blockAt(doc, doc.indexOf("Sub a"))!;
    expect(b.text).toBe("Sub a");
    expect(doc.slice(b.lastFrom, b.lastTo)).toBe("1.1. Sub a");
    expect(listBlocks(doc).map((x) => x.text)).toEqual(["One", "Sub a", "Sub b", "Two"]);
  });
  it("a number in a sentence stays text", () => {
    expect(blockAt("2026.11 was busy\nand so on\n", 0)?.text).toBe("2026.11 was busy and so on");
  });
});

describe("refindBlock: the picked block, not the first that reads the same", () => {
  const doc = "# Dup\n\n- Call mom\n- Buy milk\n- Call mom\n";
  it("the second \"Call mom\" stays the second", () => {
    const second = blockAt(doc, doc.lastIndexOf("Call"))!;
    expect(refindBlock(doc, second)?.from).toBe(second.from);
    const first = blockAt(doc, doc.indexOf("Call"))!;
    expect(refindBlock(doc, first)?.from).toBe(first.from);
  });
  it("after an edit between them, the nearest one by where it was", () => {
    const second = blockAt(doc, doc.lastIndexOf("Call"))!;
    const edited = doc.replace("Buy milk", "Buy milk and bread");
    expect(refindBlock(edited, second)?.from).toBe(edited.lastIndexOf("- Call"));
  });
  it("text written above both since it was read: the same copy, not the nearer one", () => {
    // The picker read a closed note from the scan, a sync then wrote above both items.
    const read = "# Dup\n\n- Call mom\n" + "words ".repeat(16) + "\n\n- Call mom\n";
    const second = blockAt(read, read.lastIndexOf("Call"))!;
    const now = "Synced in. " + "x".repeat(190) + "\n\n" + read;
    // Nearest where it was is the first one now…
    expect(refindBlock(now, second)?.from).toBe(now.indexOf("- Call"));
    // …but the text it was read from says it is the second.
    expect(refindBlock(now, second, read)?.from).toBe(now.lastIndexOf("- Call"));
    const first = blockAt(read, read.indexOf("Call"))!;
    expect(refindBlock(now, first, read)?.from).toBe(now.indexOf("- Call"));
  });
  it("a copy added or gone since: the nearest where it was", () => {
    const read = "- Call mom\n- Buy milk\n- Call mom\n";
    const second = blockAt(read, read.lastIndexOf("Call"))!;
    const now = read + "- Call mom\n";
    expect(refindBlock(now, second, read)?.from).toBe(second.from);
    expect(refindBlock("- Buy milk\n- Call mom\n", second, read)?.from).toBe(11);
    // A block that wasn't in the text it was said to be read from: by where it was.
    expect(refindBlock(read, second, "nothing here\n")?.from).toBe(second.from);
  });
  it("gone, or another kind: none", () => {
    const b = blockAt(doc, doc.indexOf("Buy"))!;
    expect(refindBlock(doc.replace("Buy milk", "Buy bread"), b)).toBeNull();
    expect(refindBlock("## Buy milk\n", b)).toBeNull();
  });
  it("a heading's text names only the first of its name", () => {
    const week = "## Mon\n### Done\nx\n## Tue\n### Done\ny\n";
    const mon = blockAt(week, week.indexOf("Done"))!;
    const tue = blockAt(week, week.lastIndexOf("Done"))!;
    expect(headingLinkReaches(week, mon)).toBe(true);
    expect(headingLinkReaches(week, tue)).toBe(false);
    expect(refindBlock(week, tue)?.from).toBe(tue.from);
    // Its mark makes it reachable: the mark's line is still the heading.
    const ins = anchorInsert(week, tue, "t1");
    const marked = week.slice(0, ins.from) + ins.insert + week.slice(ins.to);
    expect(findBlock(marked, "t1")?.from).toBe(tue.from);
    expect(findBlock(marked, "t1")?.kind).toBe("heading");
  });
});

describe("findAnchor finds a mark a line was written after", () => {
  it("on its own line, not the paragraph's last", () => {
    const doc = "line one ^abc\nline two\n";
    expect(findBlock(doc, "abc")).toBeTruthy();
    expect(findAnchor(doc, "abc")).toEqual({ from: 8, to: 13 });
    expect(findAnchor("line one ^abc\n", "abc")).toEqual({ from: 8, to: 13 });
    expect(findAnchor(doc, "zzz")).toBeNull();
  });
  it("CRLF: the \"\\r\" stays out", () => {
    expect(findAnchor("a ^x1\r\nb\r\n", "x1")).toEqual({ from: 1, to: 5 });
  });
});
