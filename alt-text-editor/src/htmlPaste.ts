// Text copied from a web page, Google Docs, Word or a chat arrives as HTML next to its
// plain text, and the plain text has lost its links, emphasis, lists and tables. This
// turns the HTML into the Markdown a note is written in. The browser parses the HTML
// (DOMParser, see `parseHtml`); everything after that is pure — see tests.

import { makeMdLink } from "./webLinks";

/** An element as this needs it; text is a plain string. */
export interface HNode { tag: string; attrs: Record<string, string>; children: HChild[] }
export type HChild = HNode | string;

/** The HTML on the clipboard as a tree, or null where there's no DOMParser. */
export function parseHtml(html: string): HNode | null {
  if (typeof DOMParser === "undefined") return null;
  const doc = new DOMParser().parseFromString(html, "text/html");
  return fromDom(doc.body) as HNode | null;
}

function fromDom(node: Node): HChild | null {
  if (node.nodeType === 3) return (node as globalThis.Text).data;
  if (node.nodeType !== 1) return null; // comments (<!--StartFragment-->) and the like
  const el = node as Element;
  const attrs: Record<string, string> = {};
  for (const a of Array.from(el.attributes)) attrs[a.name.toLowerCase()] = a.value;
  const children: HChild[] = [];
  for (const c of Array.from(el.childNodes)) {
    const h = fromDom(c);
    if (h !== null) children.push(h);
  }
  return { tag: el.localName.toLowerCase(), attrs, children };
}

// Nothing of these reaches the note — no text worth keeping, or none at all.
const SKIP = new Set([
  "script", "style", "head", "title", "meta", "link", "noscript", "template", "svg", "math",
  "canvas", "video", "audio", "iframe", "object", "embed", "picture", "source", "track", "map",
  "area", "button", "select", "option", "textarea", "img", "input",
]);
// Blocks set apart by an empty line, as Markdown paragraphs are.
const PARA = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "blockquote", "pre", "table", "hr", "dl", "figure"]);
// Blocks that only start a new line: the <div> lines of Apple Notes and the like.
const LINE = new Set([
  "div", "section", "article", "header", "footer", "main", "aside", "nav", "figcaption",
  "address", "details", "summary", "dt", "dd", "center", "form", "fieldset", "body", "html",
  "li", "tr", "td", "th", "thead", "tbody", "tfoot", "caption",
]);
const isBlock = (tag: string) => PARA.has(tag) || LINE.has(tag);

// X, Facebook, Gmail and Discord draw an emoji as a picture whose alt is the emoji itself
// (Slack's own: ":shortcode:"), and the plain text carries it — skipped with the picture,
// it was lost from a paste. A real picture's alt is a description, or nothing.
const EMOJI_ALT = /^(?:[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}]|\u200d|\ufe0f|\u20e3|[#*0-9](?=\ufe0f?\u20e3)){1,16}$/u;
function emojiAlt(node: HNode): string {
  const alt = (node.attrs.alt ?? "").trim();
  return (EMOJI_ALT.test(alt) && /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u.test(alt)) || /^:[\w+-]{1,50}:$/.test(alt) ? alt : "";
}

interface Ctx {
  bold: boolean; italic: boolean; strike: boolean; mark: boolean;
  /** In a heading: it's bold already, a ** inside only clutters it. */
  heading: boolean;
  /** In a link: no link inside another. */
  link: boolean;
  /** Google Docs marks bold and italic with styles on spans, not with tags. */
  styled: boolean;
  /** One level of a nested list: the note's own — a tab, or two spaces. */
  indent: string;
}

interface Block { text: string; kind: "line" | "para" }

/** The CSS declarations of a style attribute, lower-cased. */
const declarations = (style: string | undefined) =>
  (style ?? "").toLowerCase().split(";").map((d) => d.trim()).filter(Boolean);

/** Bold / italic / struck through by its style. A style copied out of a browser carries
 *  every computed property (headings came out bold that way); only a short one, or one
 *  from Google Docs, is the author's. */
function styleMarks(attrs: Record<string, string>, ctx: Ctx): { bold?: boolean; italic?: boolean; strike?: boolean } {
  const decls = declarations(attrs.style);
  if (decls.length === 0 || (!ctx.styled && decls.length > 6)) return {};
  const get = (prop: string) => decls.filter((d) => d.startsWith(`${prop}:`)).map((d) => d.slice(prop.length + 1).trim()).pop();
  const weight = get("font-weight");
  const deco = `${get("text-decoration") ?? ""} ${get("text-decoration-line") ?? ""}`;
  return {
    bold: weight !== undefined ? /^(bold|bolder|[6-9]00)$/.test(weight) : undefined,
    italic: get("font-style") !== undefined ? get("font-style") === "italic" : undefined,
    strike: deco.includes("line-through") ? true : undefined,
  };
}

const blockMemo = new WeakMap<HNode, boolean>();
/** Whether a block element sits anywhere inside — an inline wrapper around paragraphs
 *  (Google Docs wraps the whole document in a <b>) is a container, not a word. */
function holdsBlock(node: HNode): boolean {
  let v = blockMemo.get(node);
  if (v === undefined) {
    v = node.children.some((c) => typeof c !== "string" && (isBlock(c.tag) || holdsBlock(c)));
    blockMemo.set(node, v);
  }
  return v;
}

const spaces = (s: string) => s.replace(/[\u200b\ufeff]/g, "").replace(/\u00a0/g, " ").replace(/[ \t\r\n\f]+/g, " ");

/** The element's text as written, for code: line breaks kept, a <br> and the end of a
 *  block line each a line break. */
function rawText(node: HChild): string {
  if (typeof node === "string") return node.replace(/\u00a0/g, " ");
  if (node.tag === "br") return "\n";
  if (SKIP.has(node.tag)) return "";
  const inner = node.children.map(rawText).join("");
  return LINE.has(node.tag) || node.tag === "p" ? (inner.endsWith("\n") ? inner : `${inner}\n`) : inner;
}

/** `inner` between `open` and `close`, line by line (emphasis can't cross a line break),
 *  with the spaces at its edges kept outside — `** word**` isn't bold in Markdown. */
function wrap(inner: string, open: string, close = open): string {
  return inner.split("\n").map((seg) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(seg)!;
    return m[2] ? `${m[1]}${open}${m[2]}${close}${m[3]}` : seg;
  }).join("\n");
}

function inlineCode(node: HNode): string {
  const raw = rawText(node).replace(/\s*\n\s*/g, " ");
  if (!raw.trim()) return raw;
  const longest = Math.max(0, ...(raw.match(/`+/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(longest + 1);
  const pad = raw.startsWith("`") || raw.endsWith("`") ? " " : "";
  return `${fence}${pad}${raw}${pad}${fence}`;
}

function link(node: HNode, ctx: Ctx): string {
  const text = inlineOf(node.children, { ...ctx, link: true });
  const href = (node.attrs.href ?? "").trim();
  if (ctx.link || !/^(https?:|mailto:)/i.test(href)) return text;
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text.replace(/\s*\n\s*/g, " "))!;
  const label = m[2];
  if (!label) return ""; // a picture that links somewhere: the picture isn't kept either
  const bare = href.replace(/^https?:\/\//i, "").replace(/\/$/, "");
  const url = href.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
  const out = /^https?:/i.test(href) && (label === href || label === bare) ? url : makeMdLink(label, url);
  return `${m[1]}${out}${m[3]}`;
}

function inlineNode(node: HNode, ctx: Ctx): string {
  const tag = node.tag;
  if (tag === "br") return "\n";
  if (tag === "img") return emojiAlt(node);
  if (SKIP.has(tag)) return "";
  if (tag === "code" || tag === "kbd" || tag === "samp" || tag === "tt") return inlineCode(node);
  if (tag === "a") return link(node, ctx);
  let bold = false, italic = false, strike = false, mark = false;
  if (tag === "b" || tag === "strong") bold = styleMarks(node.attrs, { ...ctx, styled: true }).bold !== false;
  else if (tag === "i" || tag === "em") italic = styleMarks(node.attrs, { ...ctx, styled: true }).italic !== false;
  else if (tag === "s" || tag === "del" || tag === "strike") strike = true;
  else if (tag === "mark") mark = true;
  else if (tag === "span" || tag === "font") {
    const s = styleMarks(node.attrs, ctx);
    bold = !!s.bold; italic = !!s.italic; strike = !!s.strike;
  }
  bold &&= !ctx.bold && !ctx.heading;
  italic &&= !ctx.italic;
  strike &&= !ctx.strike;
  mark &&= !ctx.mark;
  let out = inlineOf(node.children, {
    ...ctx, bold: ctx.bold || bold, italic: ctx.italic || italic, strike: ctx.strike || strike, mark: ctx.mark || mark,
  });
  if (mark) out = wrap(out, "==");
  if (strike) out = wrap(out, "~~");
  if (italic) out = wrap(out, "*");
  if (bold) out = wrap(out, "**");
  return out;
}

function inlineOf(children: HChild[], ctx: Ctx): string {
  let out = "";
  for (const c of children) {
    if (typeof c === "string") out += spaces(c);
    else if (isBlock(c.tag)) out += `\n${inlineOf(c.children, ctx)}\n`;
    else out += inlineNode(c, ctx);
  }
  return out;
}

/** Inline text as lines: spaces collapsed, each line trimmed. "" for a line holding
 *  only a <br> (an empty line on screen), null for nothing at all. */
function cleanLines(buf: string): string | null {
  const lines = buf.split("\n").map((l) => l.replace(/ {2,}/g, " ").trim());
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  while (lines.length && lines[0] === "") lines.shift();
  if (lines.length === 0) return buf.includes("\n") ? "" : null;
  return lines.join("\n");
}

function blocksOf(children: HChild[], ctx: Ctx): Block[] {
  const out: Block[] = [];
  let buf = "";
  const flush = () => {
    const t = cleanLines(buf);
    buf = "";
    if (t !== null) out.push({ text: t, kind: "line" });
  };
  for (const c of children) {
    if (typeof c === "string") buf += spaces(c);
    else if (c.tag === "img") buf += emojiAlt(c);
    else if (SKIP.has(c.tag)) continue;
    else if (isBlock(c.tag)) { flush(); out.push(...blockNode(c, ctx)); }
    else if (holdsBlock(c)) { flush(); out.push(...blocksOf(c.children, ctx)); }
    else buf += inlineNode(c, ctx);
  }
  flush();
  return out;
}

/** Blocks as Markdown: a paragraph-like block set apart by an empty line, lines of a
 *  <div> one under another, an empty line where the page had one. */
function joinBlocks(blocks: Block[]): string {
  let out = "";
  let prev: Block | null = null;
  for (const b of blocks) {
    if (!prev) {
      if (b.text === "") continue;
      out = b.text; prev = b; continue;
    }
    if (b.text === "") {
      if (prev.kind === "para" || prev.text === "") continue;
      out += "\n"; prev = b; continue;
    }
    const gap = prev.kind === "para" || b.kind === "para" ? (prev.text === "" ? "\n" : "\n\n") : "\n";
    out += gap + b.text;
    prev = b;
  }
  return out.replace(/\n+$/, "");
}

const para = (text: string): Block[] => (text ? [{ text, kind: "para" }] : []);

function blockNode(node: HNode, ctx: Ctx): Block[] {
  const tag = node.tag;
  const h = /^h([1-6])$/.exec(tag);
  if (h) {
    const text = inlineOf(node.children, { ...ctx, heading: true }).replace(/\s*\n\s*/g, " ").replace(/ {2,}/g, " ").trim();
    return para(text ? `${"#".repeat(Number(h[1]))} ${text}` : "");
  }
  switch (tag) {
    case "p": return para(joinBlocks(blocksOf(node.children, ctx)));
    case "ul": case "ol": return para(listOf(node, ctx, 0).join("\n"));
    case "li": return para(itemOf(node, "-", ctx, 0).join("\n"));
    case "blockquote": {
      const inner = joinBlocks(blocksOf(node.children, ctx));
      return para(inner ? inner.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n") : "");
    }
    case "pre": return para(codeBlock(node));
    case "hr": return [{ text: "---", kind: "para" }];
    case "table": return tableOf(node, ctx);
    default: return blocksOf(node.children, ctx);
  }
}

function codeBlock(node: HNode): string {
  const code = rawText(node).replace(/^\n/, "").replace(/\s+$/, "");
  if (!code) return "";
  const classes = [node.attrs.class ?? "", ...node.children.map((c) => (typeof c === "string" ? "" : c.attrs.class ?? ""))].join(" ");
  const lang = /(?:^|\s)(?:language|lang)-([\w#+.-]+)/.exec(classes)?.[1] ?? "";
  const longest = Math.max(0, ...(code.match(/`{3,}/g) ?? []).map((r) => r.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${code}\n${fence}`;
}

/** The first checkbox of a list item, not looking into its sublists. */
function itemBox(node: HNode): string | null {
  for (const c of node.children) {
    if (typeof c === "string") continue;
    if (c.tag === "ul" || c.tag === "ol") continue;
    if (c.tag === "input" && (c.attrs.type ?? "").toLowerCase() === "checkbox") return "checked" in c.attrs ? "[x] " : "[ ] ";
    const inner = itemBox(c);
    if (inner) return inner;
  }
  return null;
}

function itemOf(node: HNode, marker: string, ctx: Ctx, depth: number): string[] {
  const pad = ctx.indent.repeat(depth);
  const out: string[] = [];
  let content: HChild[] = [];
  const flushText = () => {
    // The empty line between an item's paragraphs goes (the list stays tight), but not one
    // inside a code block: that is the code's own.
    let fence = "";
    const text = joinBlocks(blocksOf(content, ctx)).split("\n").filter((l) => {
      const f = /^(`{3,}|~{3,})/.exec(l)?.[1];
      if (f && (!fence || (f[0] === fence[0] && f.length >= fence.length && l.trim() === f))) fence = fence ? "" : f;
      return l !== "" || fence !== "";
    }).join("\n");
    content = [];
    if (!text) return;
    for (const line of text.split("\n")) {
      out.push(out.length === 0 ? `${pad}${marker} ${itemBox(node) ?? ""}${line}` : line ? `${pad}${ctx.indent}${line}` : "");
    }
  };
  for (const c of node.children) {
    if (typeof c !== "string" && (c.tag === "ul" || c.tag === "ol")) {
      flushText();
      if (out.length === 0) out.push(`${pad}${marker} ${itemBox(node) ?? ""}`.trimEnd());
      out.push(...listOf(c, ctx, depth + 1));
    } else content.push(c);
  }
  flushText();
  if (out.length === 0) out.push(`${pad}${marker} ${itemBox(node) ?? ""}`.trimEnd());
  return out;
}

function listOf(node: HNode, ctx: Ctx, depth: number): string[] {
  const ordered = node.tag === "ol";
  let n = ordered ? Math.max(0, parseInt(node.attrs.start ?? "1", 10) || 1) : 0;
  const out: string[] = [];
  for (const c of node.children) {
    if (typeof c === "string") continue;
    if (c.tag === "li") out.push(...itemOf(c, ordered ? `${n++}.` : "-", ctx, depth));
    // Google Docs nests a sublist right inside the list, beside its items.
    else if (c.tag === "ul" || c.tag === "ol") out.push(...listOf(c, ctx, depth + 1));
    // A wrapper around items is see-through; anything else in a list is an item of it.
    else if (!SKIP.has(c.tag)) {
      out.push(...(holdsItem(c) ? listOf({ ...c, tag: node.tag }, ctx, depth) : itemOf(c, ordered ? `${n++}.` : "-", ctx, depth)));
    }
  }
  return out;
}

const holdsItem = (node: HNode): boolean => node.children.some((c) => typeof c !== "string" && (c.tag === "li" || holdsItem(c)));

/** The rows of `table` — its own, not those of a table inside a cell. */
function rowsOf(node: HNode): HNode[] {
  const rows: HNode[] = [];
  for (const c of node.children) {
    if (typeof c === "string") continue;
    if (c.tag === "tr") rows.push(c);
    else if (c.tag === "thead" || c.tag === "tbody" || c.tag === "tfoot") rows.push(...rowsOf(c));
  }
  return rows;
}

const holdsTable = (node: HNode): boolean => node.children.some((c) => typeof c !== "string" && (c.tag === "table" || holdsTable(c)));

function tableOf(node: HNode, ctx: Ctx): Block[] {
  const rows = rowsOf(node).map((r) => r.children.filter((c): c is HNode => typeof c !== "string" && (c.tag === "td" || c.tag === "th")));
  const cols = Math.max(0, ...rows.map((r) => r.length));
  // A table used for layout (one cell, or tables inside cells) — its text, not a grid.
  if (rows.length === 0 || cols === 0 || (cols === 1 && rows.length < 2) || rows.some((r) => r.some(holdsTable))) {
    return blocksOf(node.children, ctx);
  }
  const cell = (c: HNode | undefined) => (c ? joinBlocks(blocksOf(c.children, ctx)) : "")
    .replace(/\n+/g, "<br>").replace(/\|/g, "\\|").trim();
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const grid = rows.map((r) => Array.from({ length: cols }, (_, i) => cell(r[i])));
  return para([line(grid[0]), line(grid[0].map(() => "---")), ...grid.slice(1).map(line)].join("\n"));
}

/** The tree as Markdown, nested lists indented with `indent` a level. */
export function treeToMarkdown(root: HNode, fromGoogleDocs = false, indent = "\t"): string {
  const ctx: Ctx = { bold: false, italic: false, strike: false, mark: false, heading: false, link: false, styled: fromGoogleDocs, indent };
  return joinBlocks(blocksOf(root.children, ctx));
}

/** Whether plain text already is Markdown — a copy out of Obsidian, Notion or another
 *  note: its own text then is the one to paste. */
export function looksLikeMarkdown(text: string): boolean {
  if (/^\s{0,3}(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|```|~~~)/m.test(text)) return true;
  return /\*\*[^*\n]+\*\*|__[^_\n]+__|\[[^\]\n]+\]\([^)\s]+\)|\[\[[^\]\n]+\]\]|==[^=\n]+==|~~[^~\n]+~~|`[^`\n]+`/.test(text);
}

/** Every word of the tree, for telling a copied picture (no text) from copied text. */
function textOf(node: HChild): string {
  if (typeof node === "string") return node;
  return SKIP.has(node.tag) ? "" : node.children.map(textOf).join("");
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * What a paste of `html` (with `plain` beside it) should put in the note:
 * - `null` — the HTML holds no text (a copied picture): leave the paste to the rest;
 * - `{ markdown: null }` — paste the plain text: it already is Markdown, the HTML adds
 *   nothing to it, or it's code out of an editor (VS Code, JetBrains) whose lines and
 *   indents only the plain text keeps;
 * - `{ markdown }` — the HTML as Markdown.
 */
export function markdownForPaste(tree: HNode | null, html: string, plain: string, indent = "\t"): { markdown: string | null } | null {
  if (!tree || !squash(textOf(tree))) return null;
  if (plain.trim() && looksLikeMarkdown(plain)) return { markdown: null };
  // Code copied out of an editor: one preformatted block for the whole of it.
  const top = tree.children.filter((c): c is HNode => typeof c !== "string" && !SKIP.has(c.tag));
  // VS Code writes `white-space: pre`. A chat app's message is `pre-wrap` too (the browser
  // copies the wrapper's style), and was taken for code — its links were lost — so that one
  // counts only in a monospace font. Code fonts named without a generic "monospace" after
  // them (Fira Code, Lucida Console, Inconsolata, Monaco…) count too: as text, the code
  // lost its indents. "Code" and "Hack" only as a word of the name (FiraCode's too): inside
  // one ("Encode Sans", "Codec Pro") they took a text font for code.
  const pre = (n: HNode) => {
    const style = n.attrs.style ?? "";
    const words = style.replace(/([a-z])([A-Z])/g, "$1 $2");
    return n.tag === "pre" || /white-space\s*:\s*pre(?![-\w])/i.test(style)
      || (/white-space\s*:\s*(?:pre-wrap|break-spaces)/i.test(style) && /font-family\s*:[^;]*(?:mono|courier|consol|menlo|monaco|iosevka|\b(?:code|hack)\b)/i.test(words));
  };
  if (top.length === 1 && pre(top[0])) return { markdown: null };
  const markdown = treeToMarkdown(tree, html.includes("docs-internal-guid"), indent);
  if (!markdown.trim() || squash(markdown) === squash(plain)) return { markdown: null };
  return { markdown };
}

/** The words of a paste that is one heading and nothing else ("# Plan", "## Plan ##" →
 *  "Plan"), or null. A title copied from a page, a chat answer or a note goes in as
 *  text: as a heading it split the paragraph it was pasted into. Pure — see tests. */
export function headingWords(text: string): string | null {
  const s = text.replace(/\r\n?/g, "\n").trim();
  if (!s || s.includes("\n")) return null;
  const m = /^#{1,6}[ \t]+(.*?)(?:[ \t]+#+)?$/.exec(s);
  return m && m[1].trim() ? m[1].trim() : null;
}

/** The pasted Markdown fitted to the line it lands on: on an empty list item ("- ",
 *  "  1. ", "- [ ] ") a pasted list takes the item's place, at its indent — not
 *  "- - a". Null when nothing needs fitting. Pure — see tests. */
export function fitToEmptyItem(lineText: string, markdown: string): string | null {
  const item = /^(\s*)(?:[-*+]|\d+(?:\.\d+)*\.)\s+(?:\[[ xX]\]\s*)?$/.exec(lineText);
  if (!item || !/^(?:[-*+]|\d+\.)\s/.test(markdown)) return null;
  return markdown.split("\n").map((l) => (l ? item[1] + l : l)).join("\n");
}

// A line that is a block of its own in Markdown: a heading, an item, a quote, a table
// row, a code fence or a rule.
const BLOCK_LINE = /^(#{1,6}\s|[-*+]\s|\d+\.\s|>|\||```|---$)/;

/** The pasted Markdown fitted between the text left and right of the caret on its line:
 *  a block starting it goes onto a line of its own (pasted after "Notes: " a heading
 *  read "Notes: ## Plan" — no heading), and text after the caret moves off a block that
 *  ends it (into a table's last row, say). Pure — see tests. */
export function fitAround(before: string, after: string, markdown: string): string {
  let out = markdown;
  if (before.trim() && BLOCK_LINE.test(out)) out = `\n${out}`;
  if (after.trim() && BLOCK_LINE.test(out.slice(out.lastIndexOf("\n") + 1))) out = `${out}\n`;
  return out;
}
