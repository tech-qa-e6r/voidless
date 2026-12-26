// ── Just enough Markdown for the What's new screen ──
// The text it renders is one file we write ourselves (src/demo/whats_new.md), so
// this covers what that file actually uses — headings, a numbered tour, bold,
// italic, code, links, lines of screenshots — and nothing else. A full parser would be a dependency and
// a rendering surface for text that is never user-supplied.

export interface Span {
  kind: "text" | "bold" | "italic" | "code" | "link";
  text: string;
  /** Links only: where it goes. */
  href?: string;
}

export type Block =
  | { kind: "h1" | "h2" | "p"; spans: Span[] }
  /** A line of screenshots, `![[name.webp|width]]` side by side (files in src/demo/guide). */
  | { kind: "shots"; shots: { name: string; width: number | null }[] }
  /** A numbered tour entry; `marker` is what stands in front of it ("1."). */
  | { kind: "item"; marker: string; spans: Span[] };

const INLINE = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\([^)]+\)|https?:\/\/[^\s)]+)/g;

/** Splits one line's text into styled runs. Anything unmatched stays plain text. */
export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let at = 0;
  const plain = (upTo: number) => {
    if (upTo > at) spans.push({ kind: "text", text: text.slice(at, upTo) });
  };
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const start = match.index;
    plain(start);
    if (token.startsWith("`")) spans.push({ kind: "code", text: token.slice(1, -1) });
    else if (token.startsWith("**")) spans.push({ kind: "bold", text: token.slice(2, -2) });
    else if (token.startsWith("*")) spans.push({ kind: "italic", text: token.slice(1, -1) });
    else if (token.startsWith("[")) {
      const cut = token.indexOf("](");
      spans.push({ kind: "link", text: token.slice(1, cut), href: token.slice(cut + 2, -1) });
    } else spans.push({ kind: "link", text: token, href: token });
    at = start + token.length;
  }
  plain(text.length);
  return spans;
}

const HEADING = /^(#{1,2})\s+(.*)$/;
const SHOTS_LINE = /^\s*(!\[\[[^\]|]+(\|\d+)?\]\]\s*)+$/;
const SHOT = /!\[\[([^\]|]+)(?:\|(\d+))?\]\]/g;
const ITEM = /^(\d+\.)\s+(.*)$/;

/**
 * Lines into blocks. A blank line ends a block; an indented line continues the one
 * above it, which is how the tour's entries wrap across several lines.
 */
export function parseWhatsNew(markdown: string): Block[] {
  const blocks: Block[] = [];
  let open: { kind: "p" | "item"; marker?: string; text: string } | null = null;
  const close = () => {
    if (!open) return;
    blocks.push(
      open.kind === "item"
        ? { kind: "item", marker: open.marker ?? "", spans: parseInline(open.text) }
        : { kind: "p", spans: parseInline(open.text) },
    );
    open = null;
  };

  // Split on CRLF as well as LF: the file is bundled with ?raw, and a Windows
  // checkout hands it over with \r still on every line. `$` in HEADING/ITEM is not
  // allowed to match before one (no /m flag), so on the Windows build every heading
  // and numbered entry silently fell through to a plain paragraph.
  for (const line of markdown.split(/\r?\n/)) {
    if (line.trim() === "") { close(); continue; }
    if (SHOTS_LINE.test(line)) {
      close();
      blocks.push({
        kind: "shots",
        shots: [...line.matchAll(SHOT)].map((m) => ({ name: m[1].trim(), width: m[2] ? Number(m[2]) : null })),
      });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      close();
      blocks.push({ kind: heading[1] === "#" ? "h1" : "h2", spans: parseInline(heading[2].trim()) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      close();
      open = { kind: "item", marker: item[1], text: item[2].trim() };
      continue;
    }
    // Everything up to the next blank line is one block — that is how the tour's
    // entries wrap across several lines.
    if (open) open.text += ` ${line.trim()}`;
    else open = { kind: "p", text: line.trim() };
  }
  close();
  return blocks;
}

/** One tour entry as one piece, as on voidless.app/guide: its number, its title, its
 *  text and every line of pictures under it. Laid out from the blocks, a picture line
 *  sat under its entry only when it came first — the next ones fell back to the edge. */
export interface Entry {
  kind: "entry";
  /** "01", "26" — the site's numbering. */
  num: string;
  /** The entry's bold lead ("**Tasks + progress** — …"), or null when it has none. */
  title: string | null;
  spans: Span[];
  shots: { name: string; width: number | null }[][];
}

export type Unit = Exclude<Block, { kind: "item" }> | Entry;

/** Blocks into what the screen draws: each entry with its own pictures. Pure — see tests. */
export function groupEntries(blocks: Block[]): Unit[] {
  const units: Unit[] = [];
  for (const block of blocks) {
    const last = units[units.length - 1];
    if (block.kind === "shots" && last?.kind === "entry") {
      last.shots.push(block.shots);
      continue;
    }
    if (block.kind !== "item") {
      units.push(block);
      continue;
    }
    const [lead, after] = block.spans;
    const titled = lead?.kind === "bold" && after?.kind === "text" && /^\s*—\s*/.test(after.text);
    const spans = titled
      ? [{ ...after, text: after.text.replace(/^\s*—\s*/, "") }, ...block.spans.slice(2)].filter((s) => s.text !== "")
      : block.spans;
    units.push({
      kind: "entry",
      num: block.marker.replace(/\.$/, "").padStart(2, "0"),
      title: titled ? lead.text : null,
      spans,
      shots: [],
    });
  }
  return units;
}
