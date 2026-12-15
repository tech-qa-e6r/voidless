import { describe, it, expect } from "vitest";
import { treeToMarkdown, markdownForPaste, looksLikeMarkdown, fitToEmptyItem, fitAround, headingWords, type HNode } from "../../alt-text-editor/src/htmlPaste";

// The app parses with the browser's DOMParser; Node has none, so the tests read their
// (well-formed) HTML with this small stand-in.
const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "col", "wbr", "source"]);
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
function parse(html: string): HNode {
  const root: HNode = { tag: "body", attrs: {}, children: [] };
  const stack: HNode[] = [root];
  const re = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) { top.children.push(m[5].replace(/&(#39|[a-z]+);/g, (_, e: string) => ENT[e] ?? `&${e};`)); continue; }
    if (m[1]) { const i = stack.map((n) => n.tag).lastIndexOf(m[1].toLowerCase()); if (i > 0) stack.length = i; continue; }
    if (!m[2]) continue;
    const attrs: Record<string, string> = {};
    for (const a of (m[3] ?? "").matchAll(/([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? "";
    const el: HNode = { tag: m[2].toLowerCase(), attrs, children: [] };
    top.children.push(el);
    if (!VOID.has(el.tag) && !m[4]) stack.push(el);
  }
  return root;
}
const md = (html: string) => treeToMarkdown(parse(html), html.includes("docs-internal-guid"));
const paste = (html: string, plain: string) => markdownForPaste(parse(html), html, plain);

describe("HTML → Markdown", () => {
  it("links, bold, italic, strike, highlight and code inside a paragraph", () => {
    expect(md('<p>Read <a href="https://ex.org/a">the docs</a>, <b>now</b> and <em>slowly</em>, <s>not</s> <mark>this</mark> <code>x = 1</code>.</p>'))
      .toBe("Read [the docs](https://ex.org/a), **now** and *slowly*, ~~not~~ ==this== `x = 1`.");
  });

  it("a link whose text is its address stays a bare address; a page-relative one keeps just its text", () => {
    expect(md('<p><a href="https://ex.org/">https://ex.org/</a> <a href="https://ex.org/x">ex.org/x</a> <a href="/local">here</a></p>'))
      .toBe("https://ex.org/ https://ex.org/x here");
  });

  it("spaces at the edge of emphasis go outside it", () => {
    expect(md("<p>a<b> bold </b>b</p>")).toBe("a **bold** b");
  });

  it("brackets and spaces don't break the link", () => {
    expect(md('<p><a href="https://en.wikipedia.org/wiki/A_(b) c">A [b]</a></p>')).toBe("[A \\[b\\]](https://en.wikipedia.org/wiki/A_%28b%29%20c)");
  });

  it("headings, paragraphs and a rule, an empty line between", () => {
    expect(md("<h1>Title</h1><p>One</p><hr><h3><strong>Sub</strong></h3><p>Two<br>lines</p>"))
      .toBe("# Title\n\nOne\n\n---\n\n### Sub\n\nTwo\nlines");
  });

  it("lists, nested and numbered from their start, tasks with their boxes", () => {
    expect(md("<ul><li>a<ul><li>a1</li></ul></li><li>b</li></ul>")).toBe("- a\n\t- a1\n- b");
    expect(md('<ol start="3"><li>c</li><li><p>d</p><p>more</p></li></ol>')).toBe("3. c\n4. d\n\tmore");
    expect(md('<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox"> open</li></ul>')).toBe("- [x] done\n- [ ] open");
  });

  it("a sublist Google Docs puts beside the items", () => {
    expect(md("<ul><li>a</li><ul><li>a1</li></ul><li>b</li></ul>")).toBe("- a\n\t- a1\n- b");
  });

  it("nested lists take the note's indent: a tab, or two spaces in a note indented so", () => {
    const html = "<ul><li>a<ul><li>a1</li></ul></li></ul>";
    expect(treeToMarkdown(parse(html), false, "  ")).toBe("- a\n  - a1");
    expect(paste(html, "a a1")?.markdown).toBe("- a\n\t- a1");
  });

  it("a quote and a code block with its language", () => {
    expect(md("<blockquote><p>Said</p><p>twice</p></blockquote>")).toBe("> Said\n>\n> twice");
    expect(md('<p>Run:</p><pre><code class="language-sh">ls -la\n  cd x</code></pre>')).toBe("Run:\n\n```sh\nls -la\n  cd x\n```");
  });

  it("a table, | and line breaks in cells kept", () => {
    expect(md("<table><thead><tr><th>Name</th><th>Note</th></tr></thead><tbody><tr><td>a|b</td><td>one<br>two</td></tr><tr><td>c</td></tr></tbody></table>"))
      .toBe("| Name | Note |\n| --- | --- |\n| a\\|b | one<br>two |\n| c |  |");
  });

  it("a one-cell layout table is just its text", () => {
    expect(md("<table><tr><td><p>Hello</p></td></tr></table>")).toBe("Hello");
  });

  it("<div> lines stay one under another, an empty <div><br></div> stays an empty line (Apple Notes)", () => {
    expect(md("<div>one</div><div>two</div><div><br></div><div>three</div>")).toBe("one\ntwo\n\nthree");
  });

  it("scripts, styles, pictures and buttons leave nothing behind", () => {
    expect(md('<style>p{}</style><p>Text<img src="x.png"><button>Buy</button></p><script>x()</script>')).toBe("Text");
    expect(md('<p>Text <img src="x.png" alt="A cat on a sofa"></p>')).toBe("Text");
  });

  it("an emoji drawn as a picture (X, Facebook, Slack) stays as its alt text", () => {
    expect(md('<span>Great <img alt="😄" src="https://abs-0.twimg.com/emoji/v2/svg/1f604.svg"> work</span>')).toBe("Great 😄 work");
    expect(md('<p>Flag <img alt="🇺🇦"> family <img alt="👨‍👩‍👧"> keycap <img alt="1️⃣"> :<img alt=":party_parrot:"></p>'))
      .toBe("Flag 🇺🇦 family 👨‍👩‍👧 keycap 1️⃣ ::party_parrot:");
    expect(md('<p><img alt="123"> <img alt="#"></p>')).toBe("");
  });

  it("a code block inside a list item keeps its empty lines", () => {
    expect(md("<ul><li>Run:<pre>line1\n\nline3</pre></li><li>next</li></ul>")).toBe("- Run:\n\t```\n\tline1\n\n\tline3\n\t```\n- next");
    expect(md("<ul><li><p>one</p><p>two</p></li></ul>")).toBe("- one\n\ttwo");
  });

  it("Google Docs: bold and italic from span styles; its <b> wrapper isn't bold", () => {
    const gd = '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-size:11pt;font-family:Arial;color:#000000;background-color:transparent;font-weight:700;font-style:normal;font-variant:normal;text-decoration:none;vertical-align:baseline;white-space:pre-wrap;">Bold</span><span style="font-size:11pt;font-family:Arial;font-weight:400;font-style:italic;white-space:pre-wrap;"> it</span></p></b>';
    expect(md(gd)).toBe("**Bold** *it*");
  });

  it("a long browser-computed style isn't read as the author's bold", () => {
    const chrome = '<span style="color: rgb(0, 0, 0); font-family: Arial; font-size: 32px; font-style: normal; font-variant-ligatures: normal; font-weight: 700; letter-spacing: normal; orphans: 2; text-align: start;">Heading word</span>';
    expect(md(chrome)).toBe("Heading word");
    expect(md('<span style="font-weight: bold">short</span>')).toBe("**short**");
  });
});

describe("what a paste puts in", () => {
  it("converted Markdown when the HTML has something the plain text lost", () => {
    expect(paste('<p>See <a href="https://ex.org">this</a></p>', "See this")).toEqual({ markdown: "See [this](https://ex.org)" });
    expect(paste("<ul><li>a</li><li>b</li></ul>", "a\nb")).toEqual({ markdown: "- a\n- b" });
  });

  it("the plain text when the HTML adds nothing", () => {
    expect(paste("<p>Just text</p>", "Just text")).toEqual({ markdown: null });
  });

  it("the plain text when it already is Markdown (Obsidian, Notion)", () => {
    expect(paste("<ul><li>one</li></ul>", "- [ ] one\n- [ ] two")).toEqual({ markdown: null });
    expect(paste("<p><strong>x</strong></p>", "**x**")).toEqual({ markdown: null });
  });

  it("the plain text for code out of an editor (VS Code, JetBrains), whose indents only it keeps", () => {
    expect(paste('<div style="color: #d4d4d4;white-space: pre;"><div><span style="font-weight: bold;">if</span> (a) {</div><div>  b();</div></div>', "if (a) {\n  b();")).toEqual({ markdown: null });
    expect(paste('<pre style="background:#2b2b2b"><span>x = 1</span></pre>', "x = 1")).toEqual({ markdown: null });
    expect(paste('<div style="font-family: Menlo, monospace; white-space: pre-wrap;"><div>if (a) {</div><div>  b();</div></div>', "if (a) {\n  b();")).toEqual({ markdown: null });
    // A code font named alone, with no "monospace" after it: as text, "**if**" lost the indents.
    for (const font of ["'Fira Code'", "'Cascadia Code'", "Source Code Pro", "Lucida Console", "Inconsolata", "Monaco", "Hack", "'FiraCode Nerd Font'", "HackGen"]) {
      const html = `<div style="font-family: ${font}; white-space: pre-wrap;"><div><span style="font-weight: bold;">if</span> (a) {</div><div>    b();</div></div>`;
      expect(paste(html, "if (a) {\n    b();"), font).toEqual({ markdown: null });
    }
  });

  it("a chat message in a pre-wrap wrapper is text, not code: its link stays", () => {
    const slack = '<meta charset="utf-8"><span style="color: rgb(29, 28, 29); font-family: Slack-Lato, sans-serif; font-size: 15px; white-space: pre-wrap; display: inline !important;">see <a href="https://example.com/spec">the spec</a> today</span>';
    expect(paste(slack, "see the spec today")).toEqual({ markdown: "see [the spec](https://example.com/spec) today" });
    // "code" inside a text font's name ("Encode", "Codec") isn't a code font.
    for (const font of ["'Encode Sans', sans-serif", "'Codec Pro', sans-serif", "Hackney"]) {
      const html = `<div style="font-family: ${font}; white-space: pre-wrap;">see <a href="https://x.y/z">the docs</a> now</div>`;
      expect(paste(html, "see the docs now"), font).toEqual({ markdown: "see [the docs](https://x.y/z) now" });
    }
  });

  it("an emoji picture's alt matches the plain text, so a paste without links keeps the plain text", () => {
    expect(paste('<span>Great <img alt="😄" src="https://abs-0.twimg.com/emoji/v2/svg/1f604.svg"> work</span>', "Great 😄 work")).toEqual({ markdown: null });
  });

  it("nothing at all for a copied picture — that paste is the picture's", () => {
    expect(paste('<img src="https://ex.org/a.png">', "")).toBeNull();
  });
});

describe("looksLikeMarkdown", () => {
  it("knows Markdown from prose", () => {
    expect(looksLikeMarkdown("# Title\nText")).toBe(true);
    expect(looksLikeMarkdown("see [[Plan]]")).toBe(true);
    expect(looksLikeMarkdown("a [link](https://x.y)")).toBe(true);
    expect(looksLikeMarkdown("Plain words, 3 - 2 = 1.")).toBe(false);
  });
});

describe("a pasted list on an empty list item", () => {
  it("takes the item's place, at its indent", () => {
    expect(fitToEmptyItem("- ", "- a\n- b")).toBe("- a\n- b");
    expect(fitToEmptyItem("  - [ ] ", "- a\n  - a1")).toBe("  - a\n    - a1");
    expect(fitToEmptyItem("- ", "Just text")).toBeNull();
    expect(fitToEmptyItem("- item", "- a")).toBeNull();
  });
});

describe("Markdown pasted into the middle of a line", () => {
  it("a block starts on a line of its own, and text after the caret moves off it", () => {
    expect(fitAround("Notes: ", "", "## Plan\n\nText")).toBe("\n## Plan\n\nText");
    expect(fitAround("", " tail", "| a |\n| --- |\n| 1 |")).toBe("| a |\n| --- |\n| 1 |\n");
    expect(fitAround("see ", " now", "[the plan](https://x.y)")).toBe("[the plan](https://x.y)");
    expect(fitAround("   ", "", "- a")).toBe("- a");
  });
});

// A title copied from a page, a chat answer or a note went in as a heading — on a line of
// its own, splitting the paragraph it was pasted into.
describe("headingWords — one heading pasted goes in as its words", () => {
  it("a heading line, any level, closing hashes too", () => {
    expect(headingWords("# Plan")).toBe("Plan");
    expect(headingWords("### Q3 **goals**")).toBe("Q3 **goals**");
    expect(headingWords("## Plan ##\r\n")).toBe("Plan");
  });

  it("not a heading, or more than one line: nothing to do", () => {
    expect(headingWords("#hashtag")).toBeNull();
    expect(headingWords("# ")).toBeNull();
    expect(headingWords("Plan")).toBeNull();
    expect(headingWords("# Plan\n\nThe text under it")).toBeNull();
    expect(headingWords("####### seven")).toBeNull();
  });

  it("a page's <h1> becomes \"# …\" Markdown first — that's the one taken as words", () => {
    const html = "<h1>Getting started</h1>";
    const res = markdownForPaste(parse(html), html, "Getting started");
    expect(res && res.markdown && headingWords(res.markdown)).toBe("Getting started");
    // A heading with text under it stays Markdown: a heading and its paragraph.
    const two = "<h2>Plan</h2><p>Ship it</p>";
    const res2 = markdownForPaste(parse(two), two, "Plan\nShip it");
    expect(res2?.markdown && headingWords(res2.markdown)).toBeNull();
  });
});
