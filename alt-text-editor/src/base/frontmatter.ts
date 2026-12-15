// Minimal YAML-frontmatter reader used to aggregate note metadata for Bases.
// Top-level keys only: `key: value` scalars, inline `[a, b]` arrays, block lists
// (`key:` then `- item` lines — how Obsidian writes tags) and `|`/`>` text. Nested
// maps are skipped rather than read line by line, where every indented `a: b` became
// a field of its own. Pure (no I/O) so it can be unit-tested in isolation.

/** A double-quoted value's escapes that writers use for text — JSON's among them (the
 *  automations write a multi-line value as a JSON string); \xXX \uXXXX \UXXXXXXXX too. */
const ESCAPES: Record<string, string> = { n: "\n", t: "\t", "\t": "\t", r: "\r", " ": " ", '"': '"', "\\": "\\", "/": "/" };
/** YAML's escapes for characters a note's fields don't hold (NUL, bell, backspace, form
 *  feed, ESC, NEL, NBSP, line/paragraph separators): typed, they're LaTeX's \frac, \beta,
 *  \Lambda, a regex's \b, a path's \Projects — a value with one is read as written. */
const RARE_ESCAPES = new Set(["0", "a", "b", "v", "f", "e", "N", "_", "L", "P"]);
const ESCAPE_RE = /\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[^]|$)/g;

/** A double-quoted value's inside as the text it holds: its escapes are what they stand
 *  for when every backslash starts one (as Obsidian and the automations write them). A
 *  backslash that doesn't — "C:\Users\new", "\d+", "\frac{a}{b}" — is hand-typed text:
 *  then only \" and \\ are unescaped, the rest reads as written. */
const unescapeDouble = (inner: string): string => {
  let typed = false;
  const out = inner.replace(ESCAPE_RE, (_, e: string) => {
    const code = e.length > 1 ? parseInt(e.slice(1), 16) : -1;
    const ch = code > 0x10ffff ? undefined : code >= 0 ? String.fromCodePoint(code) : RARE_ESCAPES.has(e) ? undefined : ESCAPES[e];
    if (ch === undefined) typed = true;
    return ch ?? "";
  });
  return typed ? inner.replace(/\\(["\\])/g, "$1") : out;
};

/** A quoted YAML value as the text it holds: '' is one ' in single quotes; in double
 *  ones \" \\ \n \uXXXX… are what they stand for (see unescapeDouble). A quote that
 *  doesn't both open and close it is its own — 15", Jones', 'til read as written. */
const unquote = (s: string) => {
  const v = s.trim();
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1).replace(/''/g, "'");
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) return unescapeDouble(v.slice(1, -1));
  return v;
};

/** Where the quote opening an item at `at` closes, or -1. */
const closingQuote = (inner: string, at: number): number => {
  const q = inner[at];
  for (let k = at + 1; k < inner.length; k++) {
    if (q === '"' && inner[k] === "\\") k++; // \" stays inside
    else if (q === "'" && inner[k] === "'" && inner[k + 1] === "'") k++; // ''
    else if (inner[k] === q) return k;
  }
  return -1;
};

/** An inline `[a, "b, c"]` array's items as written: a comma inside quotes doesn't split
 *  ("Smith, John" is one person). An item is quoted only if a quote opens it and closes
 *  it — `'90s, it's` is two plain items, not one quoted across the comma; any other item
 *  runs to the next comma. */
const inlineItems = (inner: string): string[] => {
  const items: string[] = [];
  for (let k = 0; k <= inner.length; ) {
    const open = k + inner.slice(k).search(/\S|$/);
    let end = -1;
    if (inner[open] === '"' || inner[open] === "'") {
      const close = closingQuote(inner, open);
      const tail = close === -1 ? null : /^\s*(?=,|$)/.exec(inner.slice(close + 1));
      if (tail) end = close + 1 + tail[0].length;
    }
    if (end === -1) {
      const comma = inner.indexOf(",", k);
      end = comma === -1 ? inner.length : comma;
    }
    items.push(inner.slice(k, end));
    k = end + 1;
  }
  return items;
};

/** An inline `[a, "b, c"]` list's items as written, quotes and all (empty ones dropped). */
export const flowListRaw = (list: string): string[] =>
  inlineItems(list.trim().slice(1, -1)).map((s) => s.trim()).filter((s) => unquote(s) !== "");

/** …and as the text they hold, one for one. */
export const flowListItems = (list: string): string[] => flowListRaw(list).map(unquote);

/** A value as the text it holds: a quoted one unquoted, either without its trailing
 *  ` # comment` — kept, '"Done" # c' was another column, and not the template's Done. */
export const scalarText = (raw: string): string => {
  const v = raw.trim();
  const commented = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s+#/.exec(v);
  if (commented) return unquote(commented[1]);
  if (/^["']/.test(v)) return unquote(v);
  const hash = v.search(/\s#/);
  return (hash === -1 ? v : v.slice(0, hash)).trim();
};

/** Where the block of the top-level key on line `at` ends (exclusive, `stop` at most): past
 *  its child lines — indented ones, and `- item` ones at column 0 when the key has no value
 *  of its own (Obsidian writes lists so; under `Date: 1` they aren't Date's). Blank and
 *  comment lines are the key's only between children: after the last one they aren't (a
 *  comment over the next key, a blank line ending the YAML). In a `|`/`>` text an indented
 *  `#` line is text. The one rule for reading (here) and editing (setFmField) a key. */
export function keyBlockEnd(lines: readonly string[], at: number, stop = lines.length): number {
  const val = lines[at].slice(lines[at].indexOf(":") + 1).trim();
  const bare = val === "" || val.startsWith("#");
  const text = /^[|>]/.test(val);
  let end = at + 1;
  for (let i = at + 1; i < stop; i++) {
    const line = lines[i];
    const body = line.trim();
    if (!body) continue; // between children, or after them
    if (/^\s/.test(line)) {
      if (text || !body.startsWith("#")) end = i + 1;
      continue; // an indented comment: as a blank line
    }
    if (line.startsWith("#")) continue; // a comment: as a blank line
    if (bare && /^-(\s|$)/.test(line)) end = i + 1;
    else break;
  }
  return end;
}

export function parseFrontmatter(raw: string): Record<string, unknown> {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trimEnd() !== "---") return {};
  const end = lines.findIndex((l, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(l));
  if (end === -1) return {};

  const data: Record<string, unknown> = {};
  let i = 1;
  // The lines under the key just read (see keyBlockEnd).
  const childLines = (): string[] => {
    const stop = keyBlockEnd(lines, i - 1, end);
    const out = lines.slice(i, stop);
    i = stop;
    return out;
  };
  while (i < end) {
    const line = lines[i++];
    if (!line.trim() || /^[\s#-]/.test(line)) continue; // blank, comment, stray child
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (val.startsWith("[") && val.endsWith("]")) {
      data[key] = flowListItems(val);
    } else if (/^[|>][+-]?$/.test(val)) {
      // A comment at column 0 in it is a comment, not text.
      data[key] = childLines().filter((l) => !l.startsWith("#")).map((l) => l.trim()).filter(Boolean).join(" ");
    } else if (val === "" || val.startsWith("#")) {
      const children = childLines().filter((l) => l.trim() && !l.trim().startsWith("#"));
      if (children.length && children.every((l) => /^\s*-(\s|$)/.test(l))) {
        data[key] = children.map((l) => scalarText(l.replace(/^\s*-\s?/, ""))).filter((s) => s !== "");
      } else if (children.length === 0) {
        data[key] = "";
      }
      // else a nested map: not a card field
    } else {
      data[key] = scalarText(val);
      childLines(); // a scalar's continuation lines aren't keys either
    }
  }
  return data;
}
