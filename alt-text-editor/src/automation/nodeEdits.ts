// What the automation actions do to a note's text, as ops: planned on the text the run
// saw, applied again to the text on disk when it's written (it may have changed in the
// two seconds between). Every op leaves a text that already has what it asks for as it
// is, so a graph that runs on every save can't keep growing a note. Pure — see tests.

import { parseFrontmatter } from "../base/frontmatter";
import { getFmEnd, getFmFieldRaw, removeFmField, setFmField } from "../editorUtils";
import { applyTemplateVars } from "../templateFields";
import { fieldText, noteBody } from "./nodeNotes";

/** A YAML field as written: its key and its lines (a block list's "- " ones, a "|"
 *  text's indented ones). */
export interface YamlEntry { key: string; lines: string[] }

export type EditOp =
  /** `value` "" with `clear` — the field goes. `inText`: a line `key: value` at the end
   *  of the note's text instead of a YAML field. `ifEmpty`: only where the field has no
   *  value yet — a status set on a new note doesn't undo the one picked by hand later. */
  | { op: "field"; key: string; value: string; clear?: boolean; inText?: boolean; ifEmpty?: boolean }
  | { op: "tag"; tag: string; remove?: boolean }
  /** A line at the end of the note, unless the note already has that very line. */
  | { op: "line"; text: string }
  /** A block of text at the end of the note — every time: the block that asks is
   *  once-per-note ("Add text"), the journal keeps it from growing the note. `blank`: the
   *  note was empty when the run began (just made) — a YAML block on top its readers read
   *  is its YAML, a tag set on it first this run or not. */
  | { op: "text"; text: string; blank?: boolean }
  /** YAML fields the note doesn't have yet, their lines as given (a template's). */
  | { op: "fields"; fields: YamlEntry[] };

/** The note's own spelling of a YAML key ("Status" for "status"), or the key as given. */
export function fmKeyIn(content: string, key: string): string {
  const want = key.trim().toLowerCase();
  return Object.keys(parseFrontmatter(content)).find((k) => k.toLowerCase() === want) ?? key.trim();
}

const cleanTag = (t: string) => t.trim().replace(/^#+/, "");

/** The YAML `tags` of a note (a list, one tag, or "a, b"), without "#". */
export function yamlTags(content: string): string[] {
  const raw = parseFrontmatter(content)[fmKeyIn(content, "tags")];
  const items = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,\s]+/) : [];
  return items.map(cleanTag).filter(Boolean);
}

/** `#tag` in the text below the YAML (not a heading's "# ", not inside a link or code). */
export function inlineTags(content: string): string[] {
  const body = noteBody(content);
  const out: string[] = [];
  let inFence = false;
  for (const line of body.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const plain = line.replace(/`[^`]*`/g, "").replace(/\[\[[^\]]*\]\]/g, "").replace(/\]\([^)]*\)/g, "");
    for (const m of plain.matchAll(/(?:^|[\s(])#([\p{L}\p{N}_/-]+)/gu)) if (!/^\d+$/.test(m[1])) out.push(m[1]);
  }
  return out;
}

/** Does the note carry `tag` (YAML or inline)? Case doesn't matter; "a" covers "a/b". */
export function hasTag(content: string, tag: string): boolean {
  const want = cleanTag(tag).toLowerCase();
  if (!want) return false;
  return [...yamlTags(content), ...inlineTags(content)].some((t) => {
    const have = t.toLowerCase();
    return have === want || have.startsWith(`${want}/`);
  });
}

function setTags(content: string, tags: string[]): string {
  const key = fmKeyIn(content, "tags");
  if (tags.length === 0) return getFmFieldRaw(content, key) === undefined ? content : removeFmField(content, key);
  return setFmField(content, key, `[${tags.join(", ")}]`);
}

/** {{date}} (today, 2026-10-19) and {{time}} in a value an action writes. */
export function fillValue(text: string, now: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  return text.replace(/\{\{\s*date\s*\}\}/gi, date).replace(/\{\{\s*time\s*\}\}/gi, `${pad(now.getHours())}:${pad(now.getMinutes())}`);
}

/** A value filled in from a note, as YAML can hold it: quoted when bare it would read
 *  as something else — " #2" a comment, "Re: x" a map, "[[Note]]" a list in a list,
 *  "#1" nothing, edge spaces lost. `list`: the brackets were typed ("[{{a}}, b]"), a
 *  list is meant. Double quotes (as Obsidian writes them) unless the value has a quote
 *  or a backslash (an escape there), then single ones. Lines ({{week}}'s) and tabs (strict
 *  readers take none bare) as escapes in double quotes — a JSON string is one YAML reads. */
export function yamlScalar(value: string, list = false): string {
  const v = value;
  if (list && /^\[.*\]$|^\{.*\}$/.test(v)) return v;
  if (/[\r\n\t]/.test(v)) return JSON.stringify(v);
  const plain = v === v.trim() && !/^[[\]{}>|*&!%@`'",#]|^[-?:](\s|$)|:(\s|$)|\s#/.test(v);
  if (plain) return v;
  if (!/["\\]/.test(v)) return `"${v}"`;
  return `'${v.replace(/'/g, "''")}'`;
}

/** What a variable brings, inside double quotes typed by hand: its quotes, backslashes,
 *  lines and tabs as escapes — a JSON string's inside, which YAML reads. */
export const inDoubleQuotes = (v: string) => JSON.stringify(v).slice(1, -1);

/** What fills a text's variables ({{date}}, {{status}}…); `escape` makes what each one
 *  brings fit where it goes (inside quotes). */
export type FillVars = (text: string, escape?: (value: string) => string) => string;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A field kept as a line of the note's text (below the YAML, which stays as it is):
 *  the last line that starts with `key:` gets the value — a field set on every save
 *  stays one line — or the line goes at the end; `clear` takes it out. Lines in code
 *  blocks aren't fields. */
export function setTextField(content: string, key: string, value: string, clear = false, ifEmpty = false): string {
  const name = key.trim();
  if (!name) return content;
  const body = noteBody(content);
  const head = content.slice(0, content.length - body.length);
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const isField = new RegExp(`^${escapeRe(name)}\\s*:`, "i");
  let at = -1, inFence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) inFence = !inFence;
    else if (!inFence && isField.test(l)) at = i;
  });
  // One line: a value with lines ({{week}}'s, a field's "\n") over two was written anew
  // over its first one on every save.
  const line = `${name}: ${value.replace(/\r?\n|\r/g, " ")}`.trimEnd();
  if (clear) {
    if (at < 0) return content;
    lines.splice(at, 1);
    return head + lines.join(eol);
  }
  if (at >= 0) {
    if (lines[at] === line || (ifEmpty && lines[at].slice(lines[at].indexOf(":") + 1).trim())) return content;
    lines[at] = line;
    return head + lines.join(eol);
  }
  const sep = content === "" || content.endsWith("\n") ? "" : eol;
  return `${content}${sep}${line}${eol}`;
}

export function applyEditOp(content: string, e: EditOp): string {
  switch (e.op) {
    case "field": {
      if (e.inText) return setTextField(content, e.key, e.value, e.clear, e.ifEmpty);
      const key = fmKeyIn(content, e.key);
      if (!key) return content;
      if (e.clear) return getFmFieldRaw(content, key) === undefined ? content : removeFmField(content, key);
      if (e.ifEmpty && fieldText(content, key).trim()) return content;
      return getFmFieldRaw(content, key) === e.value ? content : setFmField(content, key, e.value);
    }
    case "tag": {
      const tag = cleanTag(e.tag);
      if (!tag) return content;
      const tags = yamlTags(content);
      const has = tags.some((t) => t.toLowerCase() === tag.toLowerCase());
      if (e.remove) return has ? setTags(content, tags.filter((t) => t.toLowerCase() !== tag.toLowerCase())) : content;
      return has ? content : setTags(content, [...tags, tag]);
    }
    case "line": {
      const text = e.text.replace(/\r?\n/g, " ").trimEnd();
      if (!text.trim() || content.split(/\r?\n/).some((l) => l.trimEnd() === text)) return content;
      const sep = content === "" || content.endsWith("\n") ? "" : "\n";
      return `${content}${sep}${text}\n`;
    }
    case "text": {
      // Blank lines at the end go, not the last line's spaces: "- [ ] " is a task to type in.
      const text = e.text.replace(/\r\n/g, "\n").replace(/\n\s*$/, "");
      if (!text.trim()) return content;
      // A text with its own YAML on top, into a note with text already (a tag set this
      // run first — the order the links were drawn in): its fields go into the note's
      // YAML, the rest below. A second "---" block lower down was plain text. Only real
      // YAML: a text merely framed by "---" lines is text. A note empty when the run began
      // (just made — a tag may be set on it first) takes a block its readers read ("agenda:
      // Q4: roadmap", "attendees: @team") as its YAML; a note's YAML from before only YAML.
      const own = ownYaml(text, e.blank || !content.trim());
      if (own && content.trim()) {
        let out = content;
        const missing: string[] = [];
        for (const { key, lines } of own.entries) {
          // "meta:" where the note has "Meta:" (fields under it too) is that field.
          const have = noteKey(out, key);
          if (have === undefined) { missing.push(...lines); continue; }
          // Tags the note has (one added this run): the text's join them, none is lost —
          // and no broken one ("[a") gets in.
          if (have.toLowerCase() === "tags") {
            for (const tag of yamlTags(`---\n${lines.join("\n")}\n---\n`)) if (!/[[\]{}]/.test(tag)) out = applyEditOp(out, { op: "tag", tag });
          }
        }
        // As written in the text — a block list, quotes, "Smith, John" as one item.
        if (missing.length) out = addFmLines(out, missing);
        const rest = text.slice(own.end).replace(/^\n+/, "");
        if (!rest.trim()) return out;
        const end = getFmEnd(out);
        // Nothing below the YAML yet: the rest goes right under it, as a note made so.
        if (!out.slice(end).trim()) return `${out.slice(0, end).replace(/\s*$/, "\n")}${rest}\n`;
        return `${out.replace(/\s+$/, "")}\n\n${rest}\n`;
      }
      const base = content.replace(/\s+$/, "");
      // Into an empty note, a text framed by "---" that's clearly no YAML ("Shopping:" over
      // "- [ ] milk", prose) stays text: off line 1, where it would be the note's YAML.
      const lead = !base && !own && getFmEnd(text) ? "\n" : "";
      // Its own YAML as typed, a tags list without the "#"s YAML can't read ("[#daily]").
      const typed = own ? text.slice(0, own.end).replace(/^tags[ \t]*:.*(?:\n[ \t,\]}].*)*/im, tagHashes) + text.slice(own.end) : text;
      return `${base}${base ? "\n\n" : ""}${lead}${typed}\n`;
    }
    case "fields": {
      let out = content;
      // As written in the template, as Add text's YAML goes in.
      for (const f of e.fields) if (f.key.trim() && noteKey(out, f.key) === undefined) out = addFmLines(out, f.lines);
      return out;
    }
  }
}

export const applyEditOps = (content: string, ops: EditOp[]): string => ops.reduce(applyEditOp, content);

/** A quoted scalar: '' is a ' in single quotes; in double ones a "\" is one of YAML's
 *  escapes ("C:\Users" is none — YAML stops there). */
const QUOTED = String.raw`"(?:[^"\\]|\\(?:[0abtnvfre "/\\N_LP\t]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}))*"|'(?:[^']|'')*'`;
const QUOTED_TOP = new RegExp(`^(?:${QUOTED})`);
/** The quoted items of a flow list or map: a quote opens one only where an item (or a
 *  map's value) starts — "[it's, 'a']" has one. */
const QUOTED_ITEMS = new RegExp(`(?<=(?:^|[[{,]|:\\s)\\s*)(?:${QUOTED})`, "g");

/** A plain (unquoted) key or value can't start with one of YAML's signs: "**Mood**",
 *  "> Tip", "[[Alice]]", "`code`", "%done", "@me", "&x", "!x", "| a |" aren't text to it.
 *  "-", "?", ":" are signs only before a space ("-5" is a number). */
const plainStart = (s: string) => !/^[,[\]{}#&*!|>'"%@`]|^[-?:](\s|$)/.test(s);

/** A key and where its value starts, as YAML reads a line (`rest`: after its indent and
 *  "- "s): a space or the line's end after the ":" ("see https://x" is no key); the key in
 *  quotes ("'a: b': x") or plain — "🎯 goal", "What's next", "Вес (кг)", not "**Mood**",
 *  "?q" or "notes #1" (a comment). The key is as the note's own lines are read (topKey in
 *  editorUtils): up to the first ":". */
function keyAt(rest: string): { key: string; at: number } | null {
  const q = QUOTED_TOP.exec(rest)?.[0].length ?? 0;
  const quoted = q ? /^ *:(?= |$)/.exec(rest.slice(q)) : null;
  const colon = rest.indexOf(":");
  if (!quoted) {
    const key = rest.slice(0, colon);
    if (colon <= 0 || !/^:( |$)/.test(rest.slice(colon)) || !plainStart(key) || /^\?|\s#/.test(key)) return null;
  }
  return { key: rest.slice(0, colon).trim(), at: quoted ? q + quoted[0].length : colon + 1 };
}

/** A top-level key line's key and where its value starts (see keyAt). */
const keyLine = (line: string) => (/^[\s#-]/.test(line) ? null : keyAt(line));

/** A YAML line's parts: the indent of each "- " that opens it ("- - a": two), its key if
 *  it has one and that key's indent, and its value — what's after them. */
function lineParts(line: string): { items: number[]; key: string | null; keyIndent: number; valueAt: number; value: string } {
  const items: number[] = [];
  let at = /^ */.exec(line)![0].length;
  for (let m = /^-( +|$)/.exec(line.slice(at)); m; m = /^-( +|$)/.exec(line.slice(at))) {
    items.push(at);
    at += m[0].length;
  }
  const kv = keyAt(line.slice(at));
  const valueAt = kv ? at + kv.at : at;
  return { items, key: kv?.key ?? null, keyIndent: at, valueAt, value: line.slice(valueAt).trim() };
}

/** How deep in brackets a flow value ends ("[a, [b" → 2), quoted text left out — 0 once
 *  it closes: "[a, b] # see [y" is closed, its comment's "[" none of it. */
function flowDepth(s: string): number {
  let depth = 0;
  for (const ch of s.replace(QUOTED_ITEMS, "x")) {
    if (ch === "[" || ch === "{") depth++;
    else if ((ch === "]" || ch === "}") && --depth <= 0) return 0;
  }
  return depth;
}

/** What YAML can't read in a flow list or map (quoted text as \uE000): a comment (it eats
 *  the "]"), "#" opening an item ("[#a]" — the same), an empty item, an item (or a map's
 *  value) a "-", "?" or another sign starts ("[- a]", "[**a**]", "[@me]", an unclosed
 *  quote), a "? ", text after a quoted item or a list ('["a" b]', "[[A]] x"), a list right
 *  after text ("[3 - [ ] t]"), two ": " in an item ("[a: b: c]"), a map for a key
 *  ("{{title}}"). */
const FLOW_BAD = /\s#|[[{,]#|[[{,]\s*,|(?:[[{,]|:\s)\s*([-?](\s|[,\]}])|[*&!%@`|>'"])|\?\s|\uE000\s*[^\s,\]}:]|[\]}]\s*[^\s,\]}]|[^\s[{,:]\s*[[{]|:\s[^,[\]{}]*:\s|\{\s*[[{]/;

/** A tags list's "#"s ("[#daily, #work]"): the tag blocks drop them, YAML can't read them. */
const tagHashes = (s: string) => s.replace(/([[,]\s*)#+(?=[^\s#,\]])/g, "$1");

/** Is `v` a quoted scalar that closes, with nothing after it but a comment? */
function quotedClosed(v: string): boolean {
  const q = QUOTED_TOP.exec(v)?.[0].length ?? 0;
  return q > 0 && /^(\s+#.*)?$/.test(v.slice(q));
}

/** Does a value that opens a flow list or map close it — with its own bracket — with
 *  nothing after but a comment, and nothing YAML can't read inside (FLOW_BAD)? "[a, b",
 *  "[ ] milk", "[[Home]] is great", "{a]" aren't YAML. */
function flowClosed(value: string): boolean {
  const bare = value.replace(QUOTED_ITEMS, "\uE000");
  const open: string[] = [];
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === "[" || bare[i] === "{") open.push(bare[i] === "[" ? "]" : "}");
    else if (bare[i] === "]" || bare[i] === "}") {
      if (open.pop() !== bare[i]) return false;
      if (!open.length) return /^(\s+#.*)?\s*$/.test(bare.slice(i + 1)) && !FLOW_BAD.test(bare.slice(0, i + 1));
    }
  }
  return false;
}

/** What YAML makes of a value (a key's, a list item's): nothing — "" or a comment, its
 *  list or map on the lines below — a "|" text's header, a flow list or map, a scalar;
 *  null where it can't read it: "**milk**", "@john", "> Tip", "call Bob: urgent",
 *  '"a" b', "[a, b". */
function valueKind(v: string): "none" | "block" | "flow" | "scalar" | null {
  if (!v || v.startsWith("#")) return "none";
  if (/^[|>]/.test(v)) return /^[|>]([1-9]?[+-]?|[+-][1-9])(\s+#.*)?$/.test(v) ? "block" : null;
  if (/^[[{]/.test(v)) return flowClosed(v) ? "flow" : null;
  if (/^["']/.test(v)) return quotedClosed(v) ? "scalar" : null;
  // A plain one, up to its comment (" #"): no ": " in it — "Re: x" would be a map.
  return plainStart(v) && !/:(\s|$)/.test(v.replace(/\s#.*$/, "")) ? "scalar" : null;
}

/** The lines between a YAML block's "---" lines (`end`: getFmEnd's). */
function fmInner(text: string, end: number): string[] {
  const inner = text.slice(0, end).split(/\r?\n/).slice(1, -1);
  while (inner.length && !inner[inner.length - 1].trim()) inner.pop();
  if (inner.length && /^---\s*$/.test(inner[inner.length - 1])) inner.pop();
  return inner;
}

/** A YAML block's fields, each with its lines as written (a flow list over several lines
 *  as one), or null where the lines aren't YAML — prose framed by "---", a checklist
 *  ("Shopping:" over "- [ ] milk"), "**Mood**:", "Todo: call Bob: urgent", a tab for an
 *  indent, a key at a list's "- " indent. A value going on in the line below ("a: b" over
 *  "  c") is none either: rare, and never Obsidian's. */
function yamlEntries(inner: readonly string[]): YamlEntry[] | null {
  const entries: YamlEntry[] = [];
  // The maps and lists a line can be in, by the indent of their keys or "- "s. `own`: a
  // list at its key's own indent ("tags:\n- a"), which the key's next sibling ends.
  let levels: { at: number; list: boolean; own?: boolean }[] = [];
  // A key or "- " with no value on its line: its map or list may follow, deeper — or, a
  // key's list, at its indent.
  let bare: { at: number; key: boolean } | null = null;
  // In a "|" text: its lines are those indented deeper than its key or "- " (blockAt),
  // and as deep as its first one (blockIn, 0 until there is one).
  let blockAt = -1, blockIn = 0;
  for (let i = 0; i < inner.length; i++) {
    let line = inner[i];
    const last = entries[entries.length - 1];
    const indent = /^ */.exec(line)![0].length;
    if (blockAt >= 0 && (!line.trim() || (indent > blockAt && indent >= blockIn))) {
      if (line.trim() && !blockIn) blockIn = indent;
      last.lines.push(line);
      continue;
    }
    blockAt = -1;
    // Between the fields: blank lines and comments go; in a field they're its own.
    if (/^#/.test(line) || (!last && /^\s*(#|$)/.test(line))) continue;
    // A tab indents nothing in YAML, and strict readers take none in a value either.
    if (line.includes("\t")) return null;
    if (!line.trim() || /^\s+#/.test(line)) { last.lines.push(line); continue; }
    let p = lineParts(line);
    // A tags list's "#"s go (see tagHashes): "tags: [#daily]" holds the tags it's read for.
    const tags = indent === 0 && !p.items.length && p.key?.toLowerCase() === "tags";
    if (tags) p = lineParts((line = tagHashes(line)));
    // The indent of the line's last key or "- ": its value's (a join below keeps it).
    const nodeAt = p.key !== null ? p.keyIndent : p.items[p.items.length - 1] ?? -1;
    // A flow list or map over several lines ("tags: [a,\n  b]", "]" at a line's start),
    // or on the line under its key ("tags:\n  [a, b]"), as one line: what YAML reads, and
    // what the note's readers (a tag block's) can read. A comment in it would end it; a
    // key going on to the next line ("[a\n  b: c]") is none.
    const under = inner[i + 1] ?? "";
    const below = !p.value && nodeAt >= 0 && /^[[{]/.test(under.trim()) && /^ */.exec(under)![0].length > nodeAt;
    if (below || (/^[[{]/.test(p.value) && flowDepth(p.value) > 0)) {
      const pieces = [line.trimEnd()];
      let flow = p.value;
      do {
        if (++i >= inner.length || inner[i].includes("\t")) return null;
        pieces.push(inner[i].trim());
        flow += `\n${inner[i].trim()}`;
      } while (flowDepth(flow) > 0);
      if (tags) flow = tagHashes(flow);
      const bare = flow.replace(QUOTED_ITEMS, "\uE000");
      if (/(^|\s)#/.test(bare) || /[[{,]\s*[^\s,[\]{}][^,[\]{}]*\n[^,[\]{}]*:(\s|$)/.test(bare)) return null;
      line = pieces.reduce((a, b) => a + (!b || /[[{]$/.test(a) || /^[\]},]/.test(b) ? "" : " ") + b);
      p = lineParts((line = tags ? tagHashes(line) : line));
    }
    // A line with no key and no "- " is text: prose, or a value going on.
    if (p.key === null && !p.items.length) return null;
    if (indent === 0 && p.key !== null && !p.items.length) {
      entries.push({ key: p.key, lines: [line] });
      levels = [{ at: 0, list: false }];
    } else {
      if (!last) return null;
      // Its first key or "- " goes into the map or list open at its indent, or one it opens
      // under a bare key or "- " above: "  b: 1" under "  - a" is neither.
      const list = p.items.length > 0;
      if (bare && (indent > bare.at || (bare.key && list && indent === bare.at))) levels.push({ at: indent, list, own: indent === bare.at });
      else {
        const top = () => levels[levels.length - 1];
        while (levels.length && (top().at > indent || (top().own && top().at === indent && !list))) levels.pop();
        if (!levels.length || top().at !== indent || top().list !== list) return null;
      }
      last.lines.push(line);
    }
    // The rest of the line opens its own: "- - a" a list in a list, "- name: A" a map.
    for (const at of p.items.slice(1)) levels.push({ at, list: true });
    if (p.key !== null && p.items.length) levels.push({ at: p.keyIndent, list: false });
    const kind = valueKind(p.value);
    // A task ("- [ ] milk", "- [x]") is no list in a list.
    if (!kind || (p.key === null && /^\[[ xX]\](\s|$)/.test(p.value))) return null;
    bare = kind === "none" ? { at: nodeAt, key: p.key !== null } : null;
    if (kind === "block") [blockAt, blockIn] = [nodeAt, 0];
  }
  for (const e of entries) while (!e.lines[e.lines.length - 1].trim()) e.lines.pop();
  return entries;
}

/** A task ("- [ ] milk", "1. [x] call"): markdown, never YAML. */
const TASK = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\](\s|$)/;

/** A YAML block's fields as the note's own readers (parseFrontmatter) take them — each
 *  top-level key line with the lines under it: indented ones, "- " items, comments,
 *  blank lines — or null where it's clearly no YAML: no key, a line of text ("> Tip",
 *  "**Mood**:", prose), a task. "agenda: Q4: roadmap", "attendees: @team" are fields. */
function looseEntries(inner: readonly string[]): YamlEntry[] | null {
  const entries: YamlEntry[] = [];
  for (const line of inner) {
    const kv = keyLine(line);
    if (kv) entries.push({ key: kv.key, lines: [line] });
    else if (/^#/.test(line) || (!entries.length && !line.trim())) continue;
    else if (entries.length && !TASK.test(line) && /^(\s|-(\s|$)|$)/.test(line)) entries[entries.length - 1].lines.push(line);
    else return null;
  }
  for (const e of entries) {
    while (!e.lines[e.lines.length - 1].trim()) e.lines.pop();
    if (/^tags$/i.test(e.key)) e.lines = tagHashes(e.lines.join("\n")).split("\n");
  }
  return entries.length ? entries : null;
}

/** A text's YAML block on top, if it is one: each field with its lines as written, and
 *  where the block ends. Null for a text merely framed by "---" lines — "---\nNotes\n---"
 *  is text, not YAML. `loose`: a block the note's readers read is one (looseEntries). */
export function ownYaml(text: string, loose = false): { entries: YamlEntry[]; end: number } | null {
  const end = getFmEnd(text);
  const inner = end ? fmInner(text, end) : [];
  const entries = end ? yamlEntries(inner) ?? (loose ? looseEntries(inner) : null) : null;
  return entries?.length ? { entries, end } : null;
}

/** The note's own spelling of a top-level YAML key, in any case ("Meta" for "meta") — a
 *  map of fields too, which parseFrontmatter leaves out — or undefined. Its lines read as
 *  setFmField and getFmFieldRaw read them (topKey in editorUtils). */
function noteKey(content: string, key: string): string | undefined {
  const end = getFmEnd(content);
  const want = key.trim().toLowerCase();
  for (const line of end ? fmInner(content, end) : []) {
    const colon = line.indexOf(":");
    if (/^\s/.test(line) || colon <= 0) continue;
    const have = line.slice(0, colon).trim();
    if (have.toLowerCase() === want) return have;
  }
  return undefined;
}

/** `lines` added at the end of the note's YAML (made if it has none), as they are. */
function addFmLines(content: string, lines: string[]): string {
  const end = getFmEnd(content);
  if (!end) {
    // Made on top as setFmField makes it: an empty note keeps a line under it.
    const bom = content.startsWith("\uFEFF") ? "\uFEFF" : "";
    return `${bom}---\n${lines.join("\n")}\n---\n${content.slice(bom.length) || "\n"}`;
  }
  const head = content.slice(0, end);
  const eol = head.includes("\r\n") ? "\r\n" : "\n";
  const close = head.lastIndexOf("\n---") + 1; // the closing line's start
  return content.slice(0, close) + lines.join(eol) + eol + content.slice(close);
}

/** A text with its variables as "x": "{{date}}" isn't a "{…}" map. */
const shapeOf = (s: string) => s.replace(/\{\{[^{}]*\}\}/g, "x");

/** YAML lines with their variables filled (`fill`). A bare value (a field's, a list item's,
 *  a nested key's) is quoted where YAML needs it — {{week}}'s five lines, "@Inbox", "Re: x",
 *  a "{{title}}" F1 doesn't fill (a map to YAML) — a comment after it kept as one. In quotes
 *  typed by hand what a variable brings is escaped for them — its lines as "\n"s, in single
 *  quotes (which can't hold one) the value turned double-quoted. A list, a map: filled as
 *  they are; a "|" text's lines are its text. */
function fillYamlLines(lines: readonly string[], fill: FillVars): string[] {
  let blockAt = -1;
  return lines.flatMap((line) => {
    const indent = /^ */.exec(line)![0];
    const inBlock = blockAt >= 0 && (!line.trim() || indent.length > blockAt);
    if (!inBlock) blockAt = -1;
    const p = inBlock ? null : lineParts(line);
    const valued = !!p && (p.key !== null || p.items.length > 0);
    const raw = valued ? line.slice(p.valueAt).trim() : "";
    const shape = shapeOf(raw);
    if (valued && /^[|>]/.test(shape)) blockAt = p.key !== null ? p.keyIndent : p.items[p.items.length - 1];
    if (!line.includes("{{")) return [line];
    if (valued && shape && !/^[[{|>#]/.test(shape)) {
      // A key is one line ({{week}} in it too).
      const key = fill(line.slice(0, p.valueAt)).replace(/\r?\n|\r/g, " ").trimEnd();
      if (shape.startsWith('"')) return [`${key} ${fill(raw, inDoubleQuotes)}`];
      if (shape.startsWith("'")) {
        const filled = fill(raw, (v) => v.replace(/'/g, "''"));
        const q = /^'((?:[^']|'')*)'/.exec(filled);
        return [`${key} ${q && /[\r\n]/.test(q[1]) ? JSON.stringify(q[1].replace(/''/g, "'")) + filled.slice(q[0].length) : filled}`];
      }
      const hash = raw.search(/\s#/);
      const value = (hash < 0 ? raw : raw.slice(0, hash)).trim();
      const comment = hash < 0 ? "" : raw.slice(hash);
      return [`${key} ${yamlScalar(fill(value))}${comment}`];
    }
    const filled = fill(line);
    // {{week}}'s lines indented as a block text's go on, or under a field's line.
    const under = indent + (valued ? "  " : "");
    return filled.split("\n").map((l, i) => (i ? under + l : l));
  });
}

/** F1's variables ({{date}}, {{time}}, {{week}}, {{dateRU}}) filled as F1 fills them. */
const fillTemplateVars: FillVars = (s, escape = (v) => v) =>
  s.replace(/\{\{(?:date|time|week|dateRU)\}\}/g, (m) => escape(applyTemplateVars(m)));

/** Add text's text with its variables filled (`fill`): a YAML block on top that goes in as
 *  YAML (ownYaml; `loose` as the text op's `blank`) as YAML holds them (fillYamlLines) —
 *  "project: {{folder}}" with "@Inbox", "up: {{name}}" with "Re: x" stay fields. Text, a
 *  block that goes in as text too, as is. */
export function fillText(text: string, fill: FillVars, loose = false): string {
  const end = getFmEnd(text);
  if (!end) return fill(text);
  const block = text.slice(0, end);
  const eol = /\r?\n$/.exec(block)?.[0] ?? "";
  const lines = block.slice(0, block.length - eol.length).split(/\r?\n/);
  const yaml = [lines[0], ...fillYamlLines(lines.slice(1, -1), fill), lines[lines.length - 1]].join("\n") + eol + fill(text.slice(end));
  return ownYaml(yaml, loose) ? yaml : fill(text);
}

/** A template's scalars over several lines, folded onto their field's line as YAML folds
 *  them: "desc: one" over "  two" is "desc: one two", '"one' over '  two"' one quoted
 *  value, a lone value under a bare key ("k:" over "  {{date}}") that key's. A "|" text's
 *  lines, a flow list's or map's, nested keys and items stay as they are. */
function foldScalars(lines: readonly string[]): string[] {
  const out: string[] = [];
  const deeper = (l: string | undefined, at: number) => l !== undefined && /^ */.exec(l)![0].length > at;
  // A line a plain value goes on in: deeper than its key or "- ", none itself, no comment.
  const goesOn = (l: string | undefined, at: number) => {
    if (!deeper(l, at) || !l!.trim() || /^\s*#/.test(l!)) return false;
    const p = lineParts(l!);
    return p.key === null && !p.items.length;
  };
  // Lines of a "|" text (deeper than `blockAt`), of a flow left open (`flow`).
  let blockAt = -1, flow = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (flow || (blockAt >= 0 && (!line.trim() || deeper(line, blockAt)))) {
      out.push(line);
      if (flow && flowDepth((flow += `\n${shapeOf(line)}`)) <= 0) flow = "";
      continue;
    }
    blockAt = -1;
    const p = lineParts(line);
    const at = p.key !== null ? p.keyIndent : p.items[p.items.length - 1] ?? -1;
    const pieces = [p.value];
    let j = i + 1;
    if (at >= 0 && !p.value && goesOn(lines[j], at) && !/^[[\]{}|>,&*!%@`]/.test(shapeOf(lines[j].trim()))) pieces[0] = lines[j++].trim();
    const first = shapeOf(pieces[0]);
    if (at < 0 || !first) j = i + 1;
    else if (/^[|>]/.test(first)) blockAt = at;
    else if (/^[[{]/.test(first)) flow = flowDepth(first) > 0 ? first : "";
    else if (/^["']/.test(first)) {
      // To where its quote closes; a blank line in it is a line break.
      while (!quotedClosed(pieces.join(" ")) && j < lines.length && (!lines[j].trim() || deeper(lines[j], at))) pieces.push(lines[j++].trim());
      if (!quotedClosed(pieces.join(" "))) j = i + 1;
    } else if (plainStart(first) && !/\s#/.test(first)) while (goesOn(lines[j], at)) pieces.push(lines[j++].trim());
    if (j === i + 1) { out.push(line); continue; }
    let value = pieces.reduce((a, b) => (!b ? `${a}\n` : `${a}${a.endsWith("\n") ? "" : " "}${b}`));
    if (value.includes("\n") && value.startsWith('"')) value = value.replace(/\n/g, "\\n");
    const q = value.includes("\n") ? /^'((?:[^']|'')*)'/.exec(value) : null;
    if (q) value = JSON.stringify(q[1].replace(/''/g, "'")) + value.slice(q[0].length);
    out.push(`${line.slice(0, p.valueAt).trimEnd()} ${value}`);
    i = j - 1;
  }
  return out;
}

/** Fields as the old reading saw them (parseFrontmatter's), written anew — a value
 *  quoted where YAML needs it, a list as a block list: what YAML can't read as it is
 *  ("title: [Draft", "- [ ] buy", "status:draft") still comes in. A nested map doesn't. */
function fieldsRead(lines: readonly string[]): YamlEntry[] {
  return Object.entries(parseFrontmatter(`---\n${lines.join("\n")}\n---\n`))
    .filter(([key]) => keyLine(`${key}:`))
    .map(([key, v]) => ({
      key,
      lines: !Array.isArray(v) ? [`${key}: ${yamlScalar(String(v ?? ""))}`.trimEnd()]
        : v.length ? [`${key}:`, ...v.map((x) => `  - ${yamlScalar(String(x))}`)] : [`${key}: []`],
    }));
}

/** The YAML fields of a template note (F1 templates), its variables filled — each with
 *  its lines as written: a list item "Smith, John" stays one, quotes and brackets kept.
 *  Field by field: one YAML can't read doesn't take the others with it. */
export function templateFields(template: string): YamlEntry[] {
  const end = getFmEnd(template);
  const fields: string[][] = [];
  // A flow list or map a field's line leaves open ("list: [", "rel: [a,"): its lines, at
  // column 0 too ("a,", "b"), are the field's.
  let flow = "";
  for (const line of end ? fmInner(template, end) : []) {
    if (!fields.length || (!flow && /^[^\s#\-\]},]/.test(line))) {
      fields.push([]);
      const v = lineParts(shapeOf(line)).value;
      flow = /^[[{]/.test(v) && /[[{,]$/.test(v) && flowDepth(v) > 0 ? v : "";
    } else if (flow && flowDepth((flow += `\n${shapeOf(line).trim()}`)) <= 0) flow = "";
    fields[fields.length - 1].push(line);
  }
  return fields
    .flatMap((lines) => {
      const filled = fillYamlLines(foldScalars(lines), fillTemplateVars);
      return yamlEntries(filled) ?? fieldsRead(filled);
    })
    .filter((e) => e.key !== "_fileName");
}
