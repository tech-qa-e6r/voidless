import "./frontmatterPanel.css";
import { useEffect, useRef, useState } from "react";
import { TemplateField } from "./TemplateEditor";
import { flowListItems, flowListRaw, scalarText } from "./base/frontmatter";
import { choiceColor } from "./templateFields";
import { getChipStyle } from "./tableOps";

export interface FmField {
  key: string;
  value: string;
  /** Its items, when the value is a list on lines of its own ("tags:" then "  - a"). */
  list?: string[];
  /** The value as the file had it, when that's a "[a, b]": the note's own choices to pick
   *  one from, while the value is still it (parseFmFields). "[…]" typed into a field, or a
   *  block list written back as one, has none — it's text, never buttons under the caret. */
  choices?: string;
}

interface Props {
  fields: FmField[];
  templateFields: TemplateField[];
  onChange: (key: string, value: string) => void;
  /** A choice was clicked: the note under the panel takes the keyboard. */
  onPicked?: () => void;
}

function isOptionsList(value: string): boolean {
  return value.startsWith("[") && value.endsWith("]") && value.length > 2;
}
/** YAML's own list keys (Obsidian's too): "[a, b]" there is the value, not choices to
 *  pick one from — a click replaced every tag with one. */
const LIST_KEYS = new Set(["tags", "tag", "aliases", "alias", "cssclasses", "cssclass"]);

/** Quoted for YAML: in double quotes, or in single ones when it has a quote or a
 *  backslash (no escapes there). */
const quoted = (v: string) => (/["\\]/.test(v) ? `'${v.replace(/'/g, "''")}'` : `"${v}"`);

/** One item of a list on lines of its own, as an item of a "[a, b]" list: one quoted as
 *  written stays so, another is quoted when the "[…]" would read it otherwise (a comma
 *  splits it, a bracket or "#" ends it…). Its " # comment" isn't the item. */
function flowItem(raw: string): string {
  const quotedAsWritten = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')(\s+#.*)?$/.exec(raw);
  if (quotedAsWritten) return quotedAsWritten[1];
  const hash = raw.search(/\s#/);
  const v = (hash === -1 ? raw : raw.slice(0, hash)).trim();
  if (!/[,[\]{}#"]|:(\s|$)|^[-?:](\s|$)|^[&*!|>'%@`]/.test(v)) return v;
  return quoted(v);
}

/** A list on lines of its own as the "[a, b]" its field shows and writes back when edited:
 *  "Smith, John" stays one item. */
export function blockListText(items: string[]): string {
  return `[${items.map(flowItem).join(", ")}]`;
}

/** A picked choice as the value written: plain when YAML reads it back as it is, quoted
 *  when it'd read as something else ("a: b" a map, "#x" a comment, "[x]" a list, edge
 *  spaces lost); a line break or tab as an escape. */
export function optionValue(text: string): string {
  if (/[\r\n\t]/.test(text)) return JSON.stringify(text);
  const plain = text === text.trim() && !/^[[\]{}>|*&!%@`'",#]|^[-?:](\s|$)|:(\s|$)|\s#/.test(text);
  return plain ? text : quoted(text);
}

/** A value in quotes, whole: "…" or '…'. */
const QUOTED = /^"(?:[^"\\]|\\.)*"$|^'(?:[^']|'')*'$/;

/** A value with a " # comment" after it, quoted or plain. Its input shows it as written,
 *  YAML and all (typedValue keeps the comment a comment): quoted whole, the comment
 *  became part of the value. */
export function hasComment(raw: string): boolean {
  return /^(?:"(?:[^"\\]|\\.)*"|'(?:[^']|'')*')\s+#|^[^#"'].*?\s#/.test(raw.trim());
}

/** A "[a, b]" list as typed, each item one the list reads as written (as flowItem has
 *  it): "[a, b]", "[]", '["[[A]]", "[[B]]"]'. Not a link — "[[Note]]" read as a list in a
 *  list — nor text that only starts and ends with a bracket: "[2027] Report [final]" read
 *  as one item "2027] Report [final", and isn't YAML for Obsidian. */
const isFlowList = (v: string) => /^\[(?!\[).*\]$/.test(v) && flowListRaw(v).every((item) => flowItem(item) === item);

/** Typed into a value shown with its comment, YAML and all: its quotes are on screen, so
 *  a quoted value or a list goes in as typed, not re-quoted, and the " # …" after it stays
 *  a comment; else the value up to the first " #" goes through typedValue's rule — as
 *  typed, it was "s: #urgent" (empty), "s: Waiting: Bob" (Obsidian dropped every
 *  property) or "s: [[Note]]" (a list in a list). */
function withComment(text: string): string {
  const own = (v: string) => QUOTED.test(v.trim()) || isFlowList(v.trim());
  const cuts = [...text.matchAll(/\s#/g)].map((m) => m.index);
  // The first " #" past a whole quoted value or list: one in its quotes is its own.
  const at = own(text) ? undefined : (cuts.find((i) => own(text.slice(0, i))) ?? cuts[0]);
  const value = at === undefined ? text : text.slice(0, at);
  return (QUOTED.test(value.trim()) ? value : typedValue(value)) + (at === undefined ? "" : text.slice(at));
}

/** Typed text as the value written: as typed when YAML reads it back so, or when it's a
 *  "[a, b]" list (the panel writes lists so); quoted when it'd read as something else —
 *  "#urgent" a comment (the board showed an empty status, Obsidian none), "Waiting: Bob"
 *  a map (Obsidian dropped every property of the note), "[[Note]]" a list in a list
 *  (Obsidian lost the link). Edge blanks alone don't quote it: YAML drops them, and they
 *  come and go while one types. `was` is the field's value as the edit began: one quoted
 *  stays quoted, brackets and all — the quotes may be all that keeps "01234", "2026",
 *  "true" or "[draft]" text (as Obsidian writes a text property), and a keystroke used to
 *  turn it into a number or a list — and one with a comment goes in as withComment has it. */
export function typedValue(text: string, was = ""): string {
  if (hasComment(was)) return withComment(text);
  const v = text.trim();
  if (v === "") return text;
  if (QUOTED.test(was.trim())) return /[\r\n\t]/.test(text) ? JSON.stringify(text) : quoted(text);
  if (isFlowList(v)) return text;
  return optionValue(v) === v && !/[\r\n\t]/.test(text) ? text : optionValue(text);
}

/** A value as its input shows it: a quoted one as the text it holds — the quotes
 *  typedValue adds aren't the user's, and showing them moved the caret — anything else as
 *  written. Typed text shows as typed: inputText(typedValue(t, was)) is t, but for a
 *  value with a comment, which FieldRow shows as typed while it's edited. */
export function inputText(raw: string): string {
  const v = raw.trim();
  return QUOTED.test(v) ? scalarText(v) : raw;
}

/** What a click on a choice writes: a template's one as the template has it — as a new
 *  note's default, the board and Update metadata write and compare it (re-quoted, "Done"
 *  for "\"Done\"", Update metadata reset it to the first choice); a note's own one so YAML
 *  reads it back as it is. */
export function choiceValue(opt: string, templateVal: string): string {
  const raw = isOptionsList(templateVal) ? flowListRaw(templateVal)[flowListItems(templateVal).indexOf(opt)] : undefined;
  return raw ?? optionValue(opt);
}

export type FieldView = { options: string[]; picked: string | null } | { options: null; text: string };

/** What a field shows: buttons for a template's choices, or the note's own "[a, b]" as
 *  read (not while it's typed in: `editing`) — split as the list reads, quotes and all —
 *  with the picked one; else an input with its text. A list on lines of its own shows
 *  as "[a, b]" there, and stays an input when typed into. */
export function fieldView(f: FmField, templateVal: string, editing: boolean): FieldView {
  const ownList = LIST_KEYS.has(f.key.toLowerCase());
  // A list on lines of its own shows as "[a, b]": it read as empty, and typing into
  // it replaced every item. Edited, it's written back that way, items kept.
  const blockList = f.list && !f.value ? blockListText(f.list) : null;
  const ownChoices = !ownList && !editing && f.choices !== undefined && f.value === f.choices;
  const source = isOptionsList(templateVal) ? templateVal : ownChoices ? f.value : null;
  const options = source ? flowListItems(source) : [];
  if (options.length) return { options, picked: ownChoices ? null : scalarText(blockList ?? f.value) };
  return { options: null, text: blockList ?? inputText(f.value) };
}

/** The choice a typed prefix lands on: the first, after the one at `from`, that starts with
 *  it (case aside), else the first from the top; -1 for none. Pure — see tests. */
export function typeaheadIndex(options: readonly string[], prefix: string, from = -1): number {
  const p = prefix.toLowerCase();
  if (!p) return -1;
  const n = options.length;
  for (let k = 1; k <= n; k++) {
    const i = (from + k + n) % n;
    if (options[i].toLowerCase().startsWith(p)) return i;
  }
  return -1;
}

/** A choice field as a list that drops down from its value: each choice a chip in its
 *  colour, as a table's tags. The note keeps the focus while it's open (a click on a
 *  button gives none in WebKit), so the list takes ↑/↓, Enter, Esc and letters from the
 *  document before the note sees them; from Tab, the button has the keys. */
function ChoiceSelect({ options, picked, colorOf, onPick }: {
  options: string[];
  picked: string | null;
  colorOf: (choice: string, index: number) => string;
  /** `byMouse`: picked with a click, not from the keyboard. */
  onPick: (choice: string, byMouse: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const pickedAt = picked === null ? -1 : options.indexOf(picked);
  const show = () => { setActive(Math.max(0, pickedAt)); setOpen(true); };
  // The newest state for the document's listeners, set up once per opening.
  const live = useRef({ active, options, onPick });
  live.current = { active, options, onPick };

  useEffect(() => {
    if (!open) return;
    const typed = { text: "", at: 0 };
    const pick = (i: number) => {
      setOpen(false);
      live.current.onPick(live.current.options[i], false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const n = live.current.options.length;
      const take = () => { e.preventDefault(); e.stopPropagation(); };
      if (e.key === "Escape") { take(); setOpen(false); }
      else if (e.key === "ArrowDown") { take(); setActive((a) => (a + 1) % n); }
      else if (e.key === "ArrowUp") { take(); setActive((a) => (a - 1 + n) % n); }
      else if (e.key === "Enter" || (e.key === " " && document.activeElement === buttonRef.current)) { take(); pick(live.current.active); }
      else if (e.key === "Tab") setOpen(false);
      else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
        // Letters find a choice by its start, as in a native list; none reaches the note.
        take();
        typed.text = (Date.now() - typed.at < 1000 ? typed.text : "") + e.key;
        typed.at = Date.now();
        const hit = typeaheadIndex(live.current.options, typed.text, typed.text.length > 1 ? live.current.active - 1 : live.current.active);
        if (hit >= 0) setActive(hit);
      }
      // ⌘X / ⌘V / ⌘Z would act on the note behind the list.
      else if ((e.metaKey || e.ctrlKey) && !e.altKey) take();
    };
    const onDown = (e: MouseEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [open]);

  // The keyboard's choice stays in sight in a long list (CSS pixels both: no zoom maths).
  useEffect(() => {
    const list = listRef.current;
    const row = list?.children[active] as HTMLElement | undefined;
    if (!open || !list || !row) return;
    if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
    else if (row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
  }, [open, active]);

  const value = pickedAt >= 0 ? options[pickedAt] : picked;
  return (
    <div className="fm-select" ref={rootRef}>
      <button
        ref={buttonRef}
        className={`fm-select-value${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        // The note keeps the focus, as with the choice buttons before: ⌘Z right after a pick
        // reaches the note's history (on the button, it reached nothing).
        onMouseDown={(e) => { e.preventDefault(); if (open) setOpen(false); else show(); }}
        onKeyDown={(e) => {
          if (open || e.nativeEvent.isComposing) return;
          if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") { e.preventDefault(); show(); }
        }}
      >
        {value ? (
          <span className="fm-chip" style={pickedAt >= 0 ? getChipStyle(colorOf(options[pickedAt], pickedAt)) : undefined}>{value}</span>
        ) : (
          <span className="fm-select-empty">—</span>
        )}
        <span className="fm-select-caret" aria-hidden>▾</span>
      </button>
      {open && (
        <div className="fm-select-popover" role="listbox" ref={listRef}>
          {options.map((opt, i) => (
            <div
              key={`${i}:${opt}`}
              role="option"
              aria-selected={i === pickedAt}
              className={`fm-select-option${i === active ? " active" : ""}${i === pickedAt ? " selected" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => { if (i !== active) setActive(i); }}
              onClick={() => { setOpen(false); onPick(opt, true); }}
            >
              <span className="fm-chip" style={getChipStyle(colorOf(opt, i))}>{opt}</span>
              {i === pickedAt && <span className="fm-select-check" aria-hidden>✓</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function FieldRow({ f, templateVal, colors, extra, onChange, onPicked }: { f: FmField; templateVal: string; colors?: Record<string, string>; extra: boolean; onChange: Props["onChange"]; onPicked?: () => void }) {
  // While it's typed in, a field stays an input whatever its text reads like. `was`: its
  // value as the edit began (typedValue), null when it isn't being typed in.
  const [was, setWas] = useState<string | null>(null);
  const view = fieldView(f, templateVal, was !== null);
  // The text last typed and what it wrote: the text is shown till the edit ends, while the
  // field still holds what it wrote. A value with a comment shows as written, so quotes
  // typedValue adds there ('"#urgent" # c' for '#urgent # c') appeared under the caret.
  const [typed, setTyped] = useState<{ text: string; wrote: string } | null>(null);
  return (
    <div className={`fm-field${extra ? " fm-field--extra" : ""}`}>
      <span className="fm-key">{f.key}</span>
      {view.options ? (
        <ChoiceSelect
          options={view.options}
          picked={view.picked}
          // A template's choices in the colours picked for them in the YAML window; a
          // note's own "[a, b]" in the palette's.
          colorOf={(c, i) => choiceColor(isOptionsList(templateVal) ? colors : undefined, c, i)}
          // The focus goes to this note, as with a toolbar button: on the list (on <body> in
          // WebKit), ⌘Z right after the click reached nothing to undo it, and left where it
          // was — another pane — it undid that note's typing. Picked from the keyboard it
          // stays where it is, for Tab to go on.
          onPick={(opt, byMouse) => { onChange(f.key, choiceValue(opt, templateVal)); if (byMouse) onPicked?.(); }}
        />
      ) : (
        <input
          className="fm-input"
          value={typed?.wrote === f.value ? typed.text : view.text}
          placeholder="—"
          onFocus={() => { setWas(f.value); setTyped(null); }}
          onBlur={() => { setWas(null); setTyped(null); }}
          onChange={(e) => {
            const wrote = typedValue(e.target.value, was ?? f.value);
            setTyped({ text: e.target.value, wrote });
            onChange(f.key, wrote);
          }}
        />
      )}
    </div>
  );
}

export function FrontmatterPanel({ fields, templateFields, onChange, onPicked }: Props) {
  // Maps, not objects: a note's "constructor:" or "toString:" read Object's function as the
  // template's value, and the panel threw (the window went with it).
  const templateMap = new Map(templateFields.map((f) => [f.key, f]));
  const templateKeys = new Set(templateFields.map((f) => f.key).filter(Boolean));
  // A key repeated in the YAML (hand-edited, or an old bug) shows once — the first
  // wins, as it does for every read — duplicate React keys made rows multiply.
  const seen = new Set<string>();
  const unique = fields.filter((f) => !seen.has(f.key) && !!seen.add(f.key));
  // The folder's fields first, then the note's own (set by hand or by an automation's
  // "Set field" in YAML) — the YAML block is hidden, so a field left out here was nowhere.
  const visibleFields = [...unique.filter((f) => templateKeys.has(f.key)), ...unique.filter((f) => !templateKeys.has(f.key))];

  return (
    <div className="fm-panel">
      {visibleFields.map((f) => (
        <FieldRow
          key={f.key}
          f={f}
          templateVal={templateMap.get(f.key)?.value ?? ""}
          colors={templateMap.get(f.key)?.colors}
          extra={templateKeys.size > 0 && !templateKeys.has(f.key)}
          onChange={onChange}
          onPicked={onPicked}
        />
      ))}
    </div>
  );
}
