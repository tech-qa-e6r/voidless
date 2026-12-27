// What a block of a .node canvas is set to: its fields, one to a row, and the line under
// them — what "Run now" would do, or what the block still needs — for the panel on the
// right (NodePanel); the card on the canvas says both in a line (nodeSummary, nodeWarns).

import React from "react";
import { getLang, t, tp } from "../i18n";
import { WEEKDAYS } from "../alarms";
import { FIELD_OPS, strParam, type FieldOp, type GraphNode, type ParamValue } from "./nodeGraph";
import { MAX_PATTERN, NOTE_VARS, absPath, fillNoteName, scheduleTime, textPattern, unknownVars, type FieldStat, type RunPlan } from "./nodeRun";
import { onThisOs, opLabel, trashName } from "./nodeLabels";
import { NumberInput, PathPicker, useFitPopup } from "./PathPicker";
import { Popover, TimeField } from "../pickers";
import { dayOptions, nearestDays } from "../pickerValues";

export interface FieldsContext {
  /** The automation's name (its file's, without ".node") — what ⌘P lists it by. */
  name: string;
  plan: RunPlan | null;
  /** What a node that names a YAML field can pick from (the notes that reach it). */
  fieldStats: ReadonlyMap<string, FieldStat[]>;
  /** Every YAML field of the vault (and of its folders): a {{variable}} named after none
   *  of them is a typo. */
  vaultFields: readonly string[];
  /** Set field blocks whose value takes the field they set (selfFeeding) → that field. */
  feeding: ReadonlyMap<string, string>;
  /** What each card warns about from how the graph is built (nodeWarnings.ts). */
  warnings: ReadonlyMap<string, string[]>;
  /** The graph has an On schedule block — a Ticked links of one note runs then too. */
  hasSchedule: boolean;
  /** Every tag of the vault. */
  tags: string[];
  folders: string[];
  notes: string[];
  /** The templates (F1), by name inside the templates folder. */
  templates: string[];
  vaultPath: string;
  set: (node: GraphNode, key: string, value: ParamValue) => void;
  onOpenNote: (path: string) => void;
  focusCanvas: () => void;
  /** Let a once-per-note block do these notes once more. */
  redo: (node: GraphNode, paths: string[]) => void;
  /** An old block (not on the palette) becomes the one that does it now (upgradeNode). */
  upgrade: (node: GraphNode) => void;
}

const strList = (v: ParamValue | undefined) => (Array.isArray(v) ? v : []);
/** The note a list, log or Ticked links block names today: "Journal/{{date}}" →
 *  "Journal/2026-11-10" — as the run fills it (fillNoteName). */
const filledNote = (node: GraphNode) => fillNoteName(strParam(node.params.file).trim(), Date.now()).replace(/\.md$/i, "");
/** Its name takes {{date}} or {{time}}: which note it is today, said under the field. */
const takesVars = (node: GraphNode) => /\{\{\s*(date|time)\s*\}\}/i.test(strParam(node.params.file));
/** The other {{…}} in a note's name: written as typed, not filled. */
const literalVars = (node: GraphNode) => [...strParam(node.params.file).matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)].map((m) => m[1]).filter((v) => !/^(date|time)$/i.test(v));

/** Under a field naming a note: which note it is today, and the {{…}} that stay as typed. */
function NameHint({ node, today }: { node: GraphNode; today: (note: string) => string }) {
  const literal = literalVars(node);
  return (
    <>
      {takesVars(node) && <div className="nv-hint">{today(filledNote(node))}</div>}
      {literal.length > 0 && <div className="nv-hint nv-warn">{t("Only {{date}} and {{time}} are filled in a note's name — {vars} stays as typed", { vars: literal.map((v) => `{{${v}}}`).join(", ") })}</div>}
    </>
  );
}
/** A "matches regex" that isn't a pattern ("[todo", or too long): the filter sends every note to "no". */
const badPattern = (node: GraphNode) => strParam(node.params.op) === "regex" && textPattern(strParam(node.params.value).trim()) === null;
const num = (v: ParamValue | undefined, fallback: number) => (typeof v === "number" ? v : fallback);

/** Note names for a tooltip: a dozen, then how many more. */
export function names(paths: string[]): string {
  const shown = paths.slice(0, 12).map((p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, ""));
  return shown.join("\n") + (paths.length > shown.length ? `\n… +${paths.length - shown.length}` : "");
}

/** A dropdown of a node's param — drawn by us, not a native select: on Windows the
 *  webview's own popup came out shifted and scaled on a zoomed canvas, while the Mac's
 *  system menu sat right. Keys as a native one: ↑/↓ change it, Enter/Space opens,
 *  Escape closes; once picked, the canvas gets the keys back (⌘Z, Delete). */
function Choice({ node, param, options, c }: { node: GraphNode; param: string; options: [string, string][]; c: FieldsContext }) {
  const raw = strParam(node.params[param]);
  const value = options.some(([v]) => v === raw) ? raw : options[0][0];
  const at = options.findIndex(([v]) => v === value);
  const [open, setOpen] = React.useState(false);
  const [hi, setHi] = React.useState(at);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  useFitPopup(listRef, open);
  // A click anywhere else closes it, like any menu.
  React.useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open]);
  const pick = (v: string) => {
    setOpen(false);
    if (v !== value) c.set(node, param, v);
    c.focusCanvas();
  };
  const onKey = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (step) {
      e.preventDefault(); e.stopPropagation();
      // Closed, the arrows change the value at once — as a select does on Windows.
      if (open) setHi((h) => Math.max(0, Math.min(options.length - 1, h + step)));
      else { const next = options[Math.max(0, Math.min(options.length - 1, at + step))][0]; if (next !== value) c.set(node, param, next); }
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); e.stopPropagation();
      if (open) pick(options[hi][0]); else { setHi(at); setOpen(true); }
    } else if (e.key === "Escape" && open) {
      e.preventDefault(); e.stopPropagation();
      setOpen(false);
      c.focusCanvas();
    }
  };
  return (
    <div className="nv-choice" ref={rootRef}>
      <button type="button" className="nv-input nv-select" aria-haspopup="listbox" aria-expanded={open}
        onClick={(e) => {
          setHi(at);
          // A click doesn't focus a button in WebKit: the keys would go to the canvas —
          // ↑/↓ dead in the open list, Backspace deleting the block.
          if (open) { setOpen(false); c.focusCanvas(); } else { setOpen(true); e.currentTarget.focus({ preventScroll: true }); }
        }} onKeyDown={onKey}>
        {options[at][1]}
      </button>
      {open && (
        <div className="nv-suggest nv-choice-list" role="listbox" ref={listRef}>
          {options.map(([v, label], i) => (
            <div key={v} role="option" aria-selected={v === value}
              className={`nv-suggest-item${i === hi ? " on" : ""}${v === value ? " nv-choice-item--current" : ""}`}
              onMouseEnter={() => setHi(i)}
              onMouseDown={(e) => { e.preventDefault(); pick(v); }}>
              {label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Sets a field's value as typing would — its own onChange takes it (a picker's draft too). */
function typeInto(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** "{ }" by a text that takes variables: what there is, and what each gives — the fields
 *  of the notes that reach the block too. Picked, it goes in at the caret. Each block had
 *  its own set, known only from a tooltip; a typo quietly gave nothing. */
function VarButton({ node, c, extra = [] }: { node: GraphNode; c: FieldsContext; extra?: [string, string][] }) {
  const [open, setOpen] = React.useState(false);
  const [hi, setHi] = React.useState(0);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  /** The field had the focus when "{ }" was pressed. */
  const inFieldRef = React.useRef(false);
  useFitPopup(listRef, open);
  React.useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!rootRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open]);
  // The highlighted one stays in sight (the list scrolls past ~8 rows).
  React.useEffect(() => {
    const list = listRef.current, item = list?.querySelector<HTMLElement>(".nv-var.on");
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [hi, open]);
  const fieldOf = () => rootRef.current?.closest(".nv-param")?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input.nv-input, textarea.nv-input");
  const own = new Set<string>([...NOTE_VARS, ...extra.map(([v]) => v)]);
  const fields = (c.fieldStats.get(node.id) ?? []).map((f) => f.key).filter((k) => !own.has(k.toLowerCase())).slice(0, 8);
  const vars: [string, string][] = [
    ["name", t("the note's name")],
    ["folder", t("its folder")],
    ["created", t("the day it was made")],
    ["date", t("today")],
    ["time", t("the time now")],
    ...extra,
    ...fields.map((f): [string, string] => [f, t("its YAML field")]),
  ];
  const insert = (name: string) => {
    setOpen(false);
    const field = fieldOf();
    if (!field) return;
    // At the caret the field had (it keeps it after losing the focus to this button).
    field.focus({ preventScroll: true });
    const text = field.value;
    const from = field.selectionStart ?? text.length, to = field.selectionEnd ?? from;
    const token = `{{${name}}}`;
    typeInto(field, text.slice(0, from) + token + text.slice(to));
    const caret = from + token.length;
    requestAnimationFrame(() => { try { field.setSelectionRange(caret, caret); } catch { /* not a text field */ } });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); e.stopPropagation();
      if (!open) { setHi(0); setOpen(true); return; }
      setHi((h) => (h + (e.key === "ArrowDown" ? 1 : -1) + vars.length) % vars.length);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); e.stopPropagation();
      if (open) insert(vars[hi][0]); else { setHi(0); setOpen(true); }
    } else if (e.key === "Escape" && open) {
      e.preventDefault(); e.stopPropagation();
      setOpen(false);
    }
  };
  return (
    <div className="nv-vars" ref={rootRef}>
      <button type="button" className="nv-vars-btn" title={t("Insert a variable")} aria-haspopup="listbox" aria-expanded={open}
        // The field keeps the focus (and its caret) while a variable is picked by the pointer.
        onMouseDown={(e) => { e.preventDefault(); inFieldRef.current = !!fieldOf() && document.activeElement === fieldOf(); }}
        // The field not being typed in, the button takes the focus — ↑ ↓ Enter are the
        // list's, not the canvas's (they moved the card, Backspace deleted it).
        onClick={(e) => { if (!inFieldRef.current) e.currentTarget.focus({ preventScroll: true }); setHi(0); setOpen((o) => !o); }}
        onKeyDown={onKey}>
        {"{ }"}
      </button>
      {open && (
        <div className="nv-suggest nv-vars-list" role="listbox" ref={listRef}>
          {vars.map(([v, what], i) => (
            <div key={v} role="option" aria-selected={i === hi} className={`nv-suggest-item nv-var${i === hi ? " on" : ""}`}
              onMouseEnter={() => setHi(i)} onMouseDown={(e) => { e.preventDefault(); insert(v); }}>
              <span className="nv-var-name">{`{{${v}}}`}</span><span className="nv-var-hint">{what}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** One setting: its name on the left, its control on the right — `wide`: under it. Not a
 *  <label>: a click in an open list would go on to the label's field. */
function Row({ label, wide = false, bad = false, children }: { label: string; wide?: boolean; bad?: boolean; children: React.ReactNode }) {
  return (
    <div className={`nv-param${wide ? " nv-param--wide" : ""}${bad ? " nv-param--bad" : ""}`} role="group" aria-label={label}>
      <span className="nv-param-label nv-param-label--click"
        onClick={(e) => e.currentTarget.closest(".nv-param")?.querySelector<HTMLElement>("input, textarea")?.focus({ preventScroll: true })}>
        {label}
      </span>
      <div className="nv-param-value">{children}</div>
    </div>
  );
}

/** What a list setting holds (the Except folders, a table's columns): a click takes one
 *  off. More than a few are one line — "9 folders" — that opens. */
function Picked({ items, count, onRemove }: { items: string[]; count: string; onRemove: (item: string) => void }) {
  const FEW = 3;
  const [open, setOpen] = React.useState(false);
  if (!items.length) return null;
  const many = items.length > FEW;
  return (
    <>
      {many && <button type="button" className="nv-picked-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "▾" : "▸"} {count}</button>}
      {(open || !many) && (
        <div className="nv-chips">
          {items.map((f) => (
            <span key={f} className="nv-chip" title={`${f}\n${t("Remove")}`} onClick={() => onRemove(f)}>
              <span className="nv-chip-text">{f}</span> <span className="nv-chip-x">×</span>
            </span>
          ))}
        </div>
      )}
    </>
  );
}

function TextParam({ node, param, placeholder, c }: { node: GraphNode; param: string; placeholder?: string; c: FieldsContext }) {
  return (
    <input className="nv-input" value={strParam(node.params[param])} placeholder={placeholder} spellCheck={false}
      onChange={(e) => c.set(node, param, e.target.value)} />
  );
}

/** Folder + "except" folders — what a source watches. */
function FolderScope({ node, c }: { node: GraphNode; c: FieldsContext }) {
  const except = strList(node.params.except);
  return (
    <>
      <Row label={t("Folder")}>
        <PathPicker paths value={strParam(node.params.folder)} options={c.folders} rootLabel="/" placeholder={t("whole vault")} onChange={(v) => c.set(node, "folder", v)} />
      </Row>
      <Row label={t("Except")}>
        <PathPicker
          paths
          value=""
          options={c.folders.filter((f) => !except.includes(f))}
          placeholder={t("+ folder")}
          onChange={(v) => { if (v && !except.includes(v)) c.set(node, "except", [...except, v]); }}
        />
        <Picked items={except} count={tp("{n} folder|{n} folders", except.length)} onRemove={(f) => c.set(node, "except", except.filter((x) => x !== f))} />
      </Row>
    </>
  );
}

/** Mon…Sun as the interface's language writes them. */
function weekdayLabels(): string[] {
  const fmt = new Intl.DateTimeFormat(getLang(), { weekday: "short" });
  // 2026-10-19 is a Monday.
  return WEEKDAYS.map((_, i) => fmt.format(new Date(2026, 9, 19 + i)));
}

function Schedule({ node, c }: { node: GraphNode; c: FieldsContext }) {
  const days = strList(node.params.days);
  const labels = weekdayLabels();
  // Not a time yet ("9", half typed): the schedule waits — and says why.
  const bad = scheduleTime(strParam(node.params.time)) === null;
  return (
    <>
      <Row label={t("Time")}>
        {/* Empty: once a day, as soon as the app is up — the foot says it in words. */}
        <TimeField skin="nv" optional value={strParam(node.params.time)} bad={bad}
          title={bad ? t("Time as 09:30 — until then this schedule doesn't run") : undefined}
          onChange={(v) => c.set(node, "time", v)} onDone={c.focusCanvas} />
      </Row>
      <Row label={t("Days")} wide>
        <div className="nv-days" title={t("No days picked — every day")}>
          {WEEKDAYS.map((d, i) => (
            <button key={d} className={`nv-day${days.includes(d) ? " on" : ""}`}
              // Clicked, the canvas takes the keys back (WebKit leaves them on the page);
              // pressed with Space, the focus stays for the next day.
              onClick={(e) => { c.set(node, "days", days.includes(d) ? days.filter((x) => x !== d) : WEEKDAYS.filter((w) => w === d || days.includes(w))); if (e.detail > 0) c.focusCanvas(); }}>
              {labels[i]}
            </button>
          ))}
        </div>
      </Row>
    </>
  );
}

/** A count and its unit; with `dayList`, its ▾ lists the usual day counts (the box still
 *  takes any number), as the time fields list times. While the list is open its keys
 *  come first in the box (↑/↓ walk it); closed, ↑/↓ step the number again. */
function Count({ node, param, fallback, unit, c, dayList = false }: { node: GraphNode; param: string; fallback: number; unit: (n: number) => string; c: FieldsContext; dayList?: boolean }) {
  const n = num(node.params[param], fallback);
  const set = (v: number) => { if (v !== n) c.set(node, param, v); };
  return (
    <div className="nv-count-row">
      {dayList ? (
        <Popover skin="nv" className="nv-combo" icon={<span className="nv-chevron" />} title={t("Pick a number of days")} onDone={c.focusCanvas}
          list={{ options: dayOptions(unit), value: n, near: nearestDays(n), onPick: set }}>
          {(listKey) => <NumberInput value={n} onCommit={(v) => c.set(node, param, v)} onKeyDown={listKey} />}
        </Popover>
      ) : <NumberInput value={n} onCommit={(v) => c.set(node, param, v)} />}
      <span className="nv-param-unit">{unit(n)}</span>
    </div>
  );
}

const days = (n: number) => tp("day|days", n);

export function NodeFields({ node, c }: { node: GraphNode; c: FieldsContext }): React.ReactNode {
  const p = node.params;
  const set = (key: string) => (v: string) => c.set(node, key, v);
  const noMd = (key: string) => strParam(p[key]).replace(/\.md$/i, "");
  /** The YAML fields a block can name, and the values the one it names has. */
  const stats = c.fieldStats.get(node.id) ?? [];
  const fieldRow = (
    <Row label={t("Field")}>
      <PathPicker value={strParam(p.field)} options={stats.map((f) => f.key)} allowNew placeholder="status" onChange={set("field")} />
    </Row>
  );
  const values = stats.find((f) => f.key.toLowerCase() === strParam(p.field).trim().toLowerCase())?.values ?? [];
  switch (node.kind) {
    case "saved":
    case "created":
    case "command":
      return <FolderScope node={node} c={c} />;
    case "notes":
      return <><Schedule node={node} c={c} /><FolderScope node={node} c={c} /></>;
    case "checked": {
      const anywhere = p.anywhere === true;
      return (
        <>
          <label className="nv-param nv-check">
            <span className="nv-param-label">{t("In any note")}</span>
            <input type="checkbox" checked={anywhere} onChange={() => c.set(node, "anywhere", !anywhere)}
              onClick={(e) => { if (e.detail > 0) c.focusCanvas(); }} />
          </label>
          {!anywhere && (
            <Row label={t("In note")}>
              <PathPicker paths value={noMd("file")} options={c.notes} allowNew placeholder={t("note name")} onChange={set("file")} />
            </Row>
          )}
          {!anywhere && <NameHint node={node} today={(note) => t("Today it's “{note}”", { note })} />}
        </>
      );
    }
    case "field": {
      const op = (FIELD_OPS as string[]).includes(strParam(p.op)) ? (strParam(p.op) as FieldOp) : "is";
      return (
        <>
          {fieldRow}
          <Row label={t("Condition")}><Choice node={{ ...node, params: { ...p, op } }} param="op" options={FIELD_OPS.map((o) => [o, opLabel(o)])} c={c} /></Row>
          {op !== "empty" && op !== "notEmpty" && (
            <Row label={t("Value")}><PathPicker value={strParam(p.value)} options={values} allowNew placeholder="done" onChange={set("value")} /></Row>
          )}
        </>
      );
    }
    case "setField":
      return (
        <>
          {fieldRow}
          <Row label={t("Action")}><Choice node={node} param="op" options={[["set", t("set to")], ["ifEmpty", t("set if empty")], ["clear", t("remove")]]} c={c} /></Row>
          {strParam(p.op) !== "clear" && (
            <Row label={t("Value")}>
              <PathPicker value={strParam(p.value)} options={values} allowNew placeholder="{{date}}" onChange={set("value")} />
              <VarButton node={node} c={c} />
            </Row>
          )}
          <Row label={t("Where to")}><Choice node={node} param="where" options={[["text", t("at the end of the text")], ["yaml", t("in YAML")]]} c={c} /></Row>
          {/* Said all along: a second automation filtering on this field never fired. */}
          {strParam(p.where) !== "yaml" && <div className="nv-hint">{t("Filters, variables and list columns read only YAML — pick “in YAML” for them.")}</div>}
        </>
      );
    case "tag":
      return (
        <Row label={t("Tag")}>
          <PathPicker value={strParam(p.tag)} options={c.tags} allowNew placeholder="project" onChange={set("tag")} />
        </Row>
      );
    case "tagEdit":
      return (
        <>
          <Row label={t("Action")}><Choice node={node} param="op" options={[["add", t("add")], ["remove", t("remove")]]} c={c} /></Row>
          <Row label={t("Tag")}>
            <PathPicker value={strParam(p.tag)} options={c.tags} allowNew placeholder="project" onChange={set("tag")} />
            <VarButton node={node} c={c} />
          </Row>
        </>
      );
    case "text":
      return (
        <>
          <Row label={t("Look in")}><Choice node={node} param="where" options={[["name", t("name")], ["text", t("text")]]} c={c} /></Row>
          <Row label={t("Condition")}><Choice node={node} param="op" options={[["contains", t("contains")], ["regex", t("matches regex")]]} c={c} /></Row>
          <Row label={t("Value")} bad={badPattern(node)}>
            <TextParam node={node} param="value" placeholder={strParam(p.op) === "regex" ? "^\\d{4}-" : t("text to find")} c={c} />
          </Row>
        </>
      );
    case "folder":
      return (
        <Row label={t("Folder")}>
          <PathPicker paths value={strParam(p.folder)} options={c.folders} placeholder={t("e.g. Archive")} onChange={set("folder")} />
        </Row>
      );
    case "date":
      return (
        <>
          <Row label={t("Date")}><Choice node={node} param="which" options={[["changed", t("changed")], ["created", t("created")]]} c={c} /></Row>
          <Row label={t("Condition")}><Choice node={node} param="op" options={[["older", t("more than")], ["newer", t("less than")]]} c={c} /></Row>
          <Row label={t("How many")}><Count node={node} param="days" fallback={30} unit={(n) => tp("day ago|days ago", n)} c={c} dayList /></Row>
        </>
      );
    case "stale":
      return <Row label={t("How many")}><Count node={node} param="days" fallback={30} unit={days} c={c} dayList /></Row>;
    case "tasks":
      return <Row label={t("Condition")}><Choice node={node} param="op" options={[["allDone", t("all ticked")], ["hasOpen", t("some open")]]} c={c} /></Row>;
    case "words":
      return (
        <>
          <Row label={t("Condition")}><Choice node={node} param="op" options={[["more", t("more than")], ["less", t("fewer than")]]} c={c} /></Row>
          <Row label={t("How many")}><Count node={node} param="n" fallback={100} unit={(n) => tp("word|words", n)} c={c} /></Row>
        </>
      );
    case "limit": {
      const byName = strParam(p.sort) === "name";
      return (
        <>
          <Row label={t("Sort by")}><Choice node={node} param="sort" options={[["changed", t("by date changed")], ["created", t("by date created")], ["name", t("by name")]]} c={c} /></Row>
          <Row label={t("Order")}><Choice node={node} param="order" options={byName ? [["asc", "A → Z"], ["desc", "Z → A"]] : [["desc", t("newest first")], ["asc", t("oldest first")]]} c={c} /></Row>
          <Row label={t("How many")}><Count node={node} param="n" fallback={10} unit={(n) => tp("note|notes", n)} c={c} /></Row>
        </>
      );
    }
    case "newNote":
      return (
        <>
          <Row label={t("Folder")}>
            <PathPicker paths value={strParam(p.folder)} options={c.folders} rootLabel="/" allowNew placeholder={t("vault root")} onChange={set("folder")} />
          </Row>
          <Row label={t("Note name")}>
            <TextParam node={node} param="name" placeholder={t("e.g. {{date}}")} c={c} />
            <VarButton node={node} c={c} />
          </Row>
          <Row label={t("Template")}>
            <PathPicker paths value={noMd("template")} options={c.templates} placeholder={t("none — an empty note")} onChange={set("template")} />
          </Row>
        </>
      );
    case "appendText":
      return (
        <Row label={t("Text")} wide>
          <textarea className="nv-input nv-textarea" rows={5} value={strParam(p.text)} spellCheck={false}
            placeholder={t("e.g. ## Plan for {{date}}")} onChange={(e) => c.set(node, "text", e.target.value)} />
          <VarButton node={node} c={c} />
        </Row>
      );
    case "move":
      return (
        <Row label={t("Folder")}>
          <PathPicker paths value={strParam(p.folder)} options={c.folders} allowNew placeholder={t("e.g. Archive")} onChange={set("folder")} />
        </Row>
      );
    case "template":
      return (
        <Row label={t("Template")}>
          <PathPicker paths value={noMd("file")} options={c.templates} placeholder={t("template name")} onChange={set("file")} />
        </Row>
      );
    case "rename":
      return (
        <Row label={t("New name")}>
          <TextParam node={node} param="name" placeholder={t("e.g. {{created}} {{name}}")} c={c} />
          <VarButton node={node} c={c} />
        </Row>
      );
    case "append":
      return (
        <>
          <Row label={t("To note")}>
            <PathPicker paths value={noMd("file")} options={c.notes} allowNew placeholder={t("note name")} onChange={set("file")} />
          </Row>
          <NameHint node={node} today={(note) => t("Today it's “{note}” — each note gets its line once, on the day it first comes", { note })} />
          <Row label={t("Line")}>
            <TextParam node={node} param="line" placeholder="- {{link}} {{date}}" c={c} />
            <VarButton node={node} c={c} extra={[["link", t("a link to it")]]} />
          </Row>
        </>
      );
    case "alarm": {
      // Not a time ("9", "25:00"): the reminder falls back to 09:00 — and says so.
      const bad = scheduleTime(strParam(p.time)) === null;
      return (
        <>
          <Row label={t("When")}><Count node={node} param="days" fallback={1} unit={(n) => tp("day after the run|days after the run", n)} c={c} dayList /></Row>
          <Row label={t("Time")}>
            {/* Empty: 09:00, which the boxes show as their placeholder. */}
            <TimeField skin="nv" value={strParam(p.time)} placeholder={["09", "00"]} bad={bad}
              title={bad ? t("Time as 09:30 — until then the reminder is set for 09:00") : undefined}
              onChange={set("time")} onDone={c.focusCanvas} />
          </Row>
        </>
      );
    }
    case "list": {
      const columns = strList(p.columns);
      return (
        <>
          {/* A note of one's own isn't written over: the list wants a name of its own. */}
          <Row label={t("List note")}>
            <PathPicker paths value={noMd("file")} options={c.notes} allowNew typedFirst placeholder={t("a name — the block makes it")} onChange={set("file")} />
          </Row>
          <NameHint node={node} today={(note) => t("Today it's “{note}”", { note })} />
          <Row label={t("List heading")}>
            <TextParam node={node} param="title" placeholder={t("optional — the list's first line")} c={c} />
          </Row>
          <Row label={t("Format")}><Choice node={node} param="format" options={[["checklist", t("checklist")], ["table", t("table")]]} c={c} /></Row>
          {strParam(p.format) === "table" && (
            <Row label={t("Columns")}>
              <PathPicker value="" options={stats.map((s) => s.key).filter((k) => !columns.includes(k))} allowNew placeholder={t("+ field")}
                onChange={(v) => { if (v && !columns.includes(v)) c.set(node, "columns", [...columns, v]); }} />
              <Picked items={columns} count={tp("{n} field|{n} fields", columns.length)} onRemove={(f) => c.set(node, "columns", columns.filter((x) => x !== f))} />
            </Row>
          )}
        </>
      );
    }
    case "ai":
      return (
        <>
          <Row label={t("What to do")} wide>
            <textarea className="nv-input nv-textarea" rows={5} value={strParam(p.instruction)} spellCheck={false}
              placeholder={t("e.g. Shorten it to five sentences")} onChange={(e) => c.set(node, "instruction", e.target.value)} />
          </Row>
          <Row label={t("Answer")}><Choice node={node} param="mode" options={[["below", t("answer below the note")], ["copy", t("answer in a copy")]]} c={c} /></Row>
        </>
      );
    case "orphan":
    case "trash":
      return null;
  }
}

/** The days a schedule runs on, as the interface writes them; [] for every day. */
const pickedDays = (node: GraphNode): string[] => {
  const picked = strList(node.params.days);
  const labels = weekdayLabels();
  return picked.length < WEEKDAYS.length ? WEEKDAYS.flatMap((d, i) => (picked.includes(d) ? [labels[i]] : [])) : [];
};

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What a block is set to, in one short line — its card says it under its title ("Sat ·
 *  09:00 · 9 exceptions", "→ Movies/Ok"); "" when it has nothing to set or it's empty.
 *  Uses the words of its fields. Pure — see tests. */
export function nodeSummary(node: GraphNode): string {
  const p = node.params;
  const s = (key: string) => strParam(p[key]).trim();
  const note = (key: string) => shortName(s(key));
  const pick = (value: string, options: [string, string][]) => options.find(([v]) => v === value)?.[1] ?? "";
  const join = (...parts: string[]) => parts.filter(Boolean).join(" ");
  const firstLine = (text: string) => text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
  switch (node.kind) {
    case "saved":
    case "created":
    case "command":
    case "notes": {
      const except = strList(p.except).length;
      // A schedule says when first; the whole vault goes without saying there.
      const when = node.kind === "notes"
        ? [pickedDays(node).map(capital).join(", ") || capital(t("every day")), scheduleTime(s("time")) || s("time") || t("when opened")] : [];
      return [
        ...when,
        s("folder") || (when.length ? "" : capital(t("whole vault"))),
        except ? tp("{n} exception|{n} exceptions", except) : "",
      ].filter(Boolean).join(" · ");
    }
    case "checked":
      return p.anywhere === true ? t("In any note") : note("file");
    case "field": {
      const op = (FIELD_OPS as string[]).includes(s("op")) ? (s("op") as FieldOp) : "is";
      return s("field") ? join(s("field"), opLabel(op), op === "empty" || op === "notEmpty" ? "" : s("value")) : "";
    }
    case "setField": {
      if (!s("field")) return "";
      // Where it's written comes first: filters read only YAML, and a long value cuts the end.
      const op = s("op"), where = s("where") === "yaml" ? "YAML" : capital(t("text"));
      const what = op === "clear" ? join(t("remove"), s("field"))
        : op === "ifEmpty" ? join(s("field"), t("set if empty"), s("value")) : `${s("field")}: ${s("value")}`;
      return `${where} · ${what}`;
    }
    case "tag":
      return s("tag") ? `#${s("tag").replace(/^#/, "")}` : "";
    case "tagEdit":
      return s("tag") ? join(pick(s("op"), [["add", t("add")], ["remove", t("remove")]]), `#${s("tag").replace(/^#/, "")}`) : "";
    case "text":
      return s("value") ? join(pick(s("where"), [["name", t("name")], ["text", t("text")]]), pick(s("op"), [["contains", t("contains")], ["regex", t("matches regex")]]), s("value")) : "";
    case "folder":
      return s("folder");
    case "date": {
      const n = num(p.days, 30);
      return join(pick(s("which"), [["changed", t("changed")], ["created", t("created")]]), pick(s("op"), [["older", t("more than")], ["newer", t("less than")]]), String(n), tp("day ago|days ago", n));
    }
    case "stale":
      return join(String(num(p.days, 30)), days(num(p.days, 30)));
    case "tasks":
      return pick(s("op"), [["allDone", t("all ticked")], ["hasOpen", t("some open")]]);
    case "words": {
      const n = num(p.n, 100);
      return join(pick(s("op"), [["more", t("more than")], ["less", t("fewer than")]]), String(n), tp("word|words", n));
    }
    case "limit": {
      const n = num(p.n, 10);
      const asc = s("order") === "asc";
      // "First N" is the title: the number alone leaves room for which end comes first, then the date it goes by; a name's A → Z says both.
      const by = s("sort") === "name" ? [asc ? "A → Z" : "Z → A"]
        : [asc ? t("oldest first") : t("newest first"), s("sort") === "created" ? t("by date created") : t("by date changed")];
      return [String(n), ...by].join(" · ");
    }
    case "newNote":
      return join(`→ ${s("folder") || "/"}`, s("name"));
    case "move":
      return s("folder") ? `→ ${s("folder")}` : "";
    case "template":
      return note("file");
    case "rename":
      return s("name");
    case "append":
    case "list":
      return s("file") ? `→ ${note("file")}` : "";
    case "appendText":
      return firstLine(s("text"));
    case "alarm": {
      const n = num(p.days, 1);
      return join(String(n), tp("day after the run|days after the run", n), scheduleTime(s("time")) || "09:00");
    }
    case "ai":
      return firstLine(s("instruction"));
    case "orphan":
    case "trash":
      return "";
  }
}

const warn = (text: string) => <span className="nv-warn">{text}</span>;

/** When a Schedule source fires, in words: "Mon, Thu at 09:00". */
function scheduleLine(node: GraphNode): React.ReactNode {
  const time = scheduleTime(strParam(node.params.time));
  if (time === null) return warn(t("Time as 09:30 — until then this schedule doesn't run"));
  const days = pickedDays(node).join(", ");
  if (!time) return <span>{days ? t("{days}, as soon as Voidless is open", { days }) : t("Once a day, as soon as Voidless is open")}</span>;
  return (
    <span title={t("Closed at that time, Voidless runs it when it opens later that day.")}>
      {days ? t("{days} at {time}", { days, time }) : t("Every day at {time}", { time })}
    </span>
  );
}

/** "Inbox" for "Projects/Inbox.md". */
const shortName = (rel: string) => rel.slice(rel.lastIndexOf("/") + 1).replace(/\.md$/i, "");

/** What a block says at its foot: a field still to fill first, then what Run now would
 *  do — or, with nothing linked into it, that it isn't connected: "moves 0 notes" read as
 *  "none matched". */
export function NodeFooter({ node, c, unlinked = false }: { node: GraphNode; c: FieldsContext; unlinked?: boolean }): React.ReactNode {
  const said = footerText(node, c, unlinked);
  // A {{…}} named after no variable and no field anywhere in the vault: said, not filled
  // with nothing (a rename waiting forever, a tag left empty). A field the notes here
  // haven't filled yet isn't one — the rename waits for it on purpose.
  const unknown = unknownVars(varTexts(node), c.vaultFields, node.kind === "append" ? ["link"] : []);
  const fed = c.feeding.get(node.id);
  const unknownWarn = unknown.length ? warn(t("Not a variable or a field of any note: {vars}", { vars: unknown.map((v) => `{{${v}}}`).join(", ") }))
    // It does nothing: "[Archived] {{title}}" in title would grow on every run.
    : fed ? warn(t("Reads the field it sets ({field}) — it would grow every run, so it's skipped", { field: `{{${fed}}}` }))
    : null;
  const built = c.warnings.get(node.id) ?? [];
  if (!unlinked && !unknownWarn && !built.length) return said;
  return (
    <>
      {unknownWarn}
      {built.map((w) => <React.Fragment key={w}>{warn(w)}</React.Fragment>)}
      {said}
      {unlinked && warn(t("Not connected — drag a link here from another block's dot"))}
    </>
  );
}

/** The warnings among what a block says at its foot, as text: its card on the canvas has
 *  room for a mark and the first one only. */
export function nodeWarns(node: GraphNode, c: FieldsContext, unlinked = false): string[] {
  const walk = (at: React.ReactNode): string[] => React.Children.toArray(at).flatMap((el) => {
    if (!React.isValidElement<{ className?: string; children?: React.ReactNode }>(el)) return [];
    const { className, children } = el.props;
    return className === "nv-warn" ? [React.Children.toArray(children).join("")] : walk(children);
  });
  return walk(NodeFooter({ node, c, unlinked }));
}

/** The texts of a block that take variables. */
function varTexts(node: GraphNode): string {
  const p = node.params;
  switch (node.kind) {
    case "setField": return strParam(p.value);
    case "tagEdit": return strParam(p.tag);
    case "appendText": return strParam(p.text);
    case "append": return strParam(p.line);
    case "rename":
    case "newNote": return strParam(p.name);
    default: return "";
  }
}

function footerText(node: GraphNode, c: FieldsContext, unlinked: boolean): React.ReactNode {
  const p = node.params;
  const plan = c.plan;
  // Nothing reaches it on Run now (its source is "From ⌘P"): no count — "changes 0 notes"
  // beside a Run now that's off read as broken.
  const reached = !plan || !!plan.inputs[node.id];
  const counted = (paths: string[] | undefined, say: (n: number) => string) =>
    paths && !unlinked && reached ? <span title={paths.length ? names(paths) : undefined}>{say(paths.length)}</span> : null;
  const editedBy = () => plan?.edits.filter((e) => e.nodes.includes(node.id)).map((e) => e.path);
  // A once-per-note block skips what it did before — removing a reminder by hand doesn't
  // bring it back. Said here, with a way to do those notes again.
  const before = plan?.already[node.id] ?? [];
  const withBefore = (main: React.ReactNode) => (before.length ? (
    <>
      {main}
      <span className="nv-dim" title={names(before)}>{t("done before: {n}", { n: before.length })}</span>
      <button className="nv-link-btn" title={t("Include these notes again on the next run")} onClick={() => c.redo(node, before)}>{t("again")}</button>
    </>
  ) : main);
  switch (node.kind) {
    case "move":
      if (!strParam(p.folder).trim()) return warn(t("Pick a folder — until then it does nothing"));
      return counted(plan?.moves.filter((m) => m.node === node.id).map((m) => m.path), (n) => tp("Run now moves {n} note|Run now moves {n} notes", n));
    case "list": {
      if (!strParam(p.file).trim()) return warn(t("Name the note — until then it does nothing"));
      const list = plan?.lists.find((l) => l.node === node.id);
      const rel = filledNote(node);
      return (
        <>
          {list?.blocked && warn(t("That note has your own text — it stays as it is"))}
          {list && !list.blocked && counted(list.items, (n) => tp("{n} note in the list|{n} notes in the list", n))}
          {/* Written on the first run — until then there is nothing to open. */}
          {c.notes.includes(rel) && (
            <button className="nv-link-btn" onClick={() => c.onOpenNote(absPath(c.vaultPath, `${rel}.md`))}>{t("Open")}</button>
          )}
        </>
      );
    }
    case "field":
    case "setField":
      if (!strParam(p.field).trim()) return warn(t("Pick a field — until then it does nothing"));
      return node.kind === "setField" ? counted(editedBy(), (n) => tp("Run now changes {n} note|Run now changes {n} notes", n)) : null;
    case "tag":
    case "tagEdit":
      if (!strParam(p.tag).trim()) return warn(t("Name the tag — until then it does nothing"));
      return node.kind === "tagEdit" ? counted(editedBy(), (n) => tp("Run now changes {n} note|Run now changes {n} notes", n)) : null;
    case "text":
      if (badPattern(node)) {
        return warn(strParam(p.value).trim().length > MAX_PATTERN
          ? t("Pattern longer than {n} characters — every note goes to “no”", { n: MAX_PATTERN })
          : t("Not a valid pattern — every note goes to “no”"));
      }
      // Not approved here: the pattern wasn't run, so the counts after it aren't known.
      if (plan?.held.includes(node.id)) return warn(t("The pattern runs once the automation is on for this computer — until then no note gets past"));
      return strParam(p.value).trim() ? null : warn(t("Type what to look for — until then it does nothing"));
    case "folder":
      return strParam(p.folder).trim() ? null : warn(t("Pick a folder — until then it does nothing"));
    case "date":
    case "stale":
    case "limit": {
      const waiting = plan?.waiting.includes(node.id) ? warn(t("The note dates aren't read yet — until they are, no note gets past")) : null;
      // Kept for old files only, not on the palette (NODE_KINDS' hidden): looked for there,
      // it read as lost. It says which block does it now — and becomes that one.
      if (node.kind === "stale") return (
        <>
          {waiting}
          <span className="nv-dim">{t("Old block — Date does the same")}</span>
          <button className="nv-link-btn" title={t("Becomes Date set the same way — the same notes go to “yes”")} onClick={() => c.upgrade(node)}>{t("replace")}</button>
        </>
      );
      if (waiting) return waiting;
      // The dates are days: who's first among a day's notes is decided by name.
      return node.kind === "limit" && strParam(p.sort) !== "name" ? <span className="nv-dim">{t("Dates are days — notes from the same day go by name")}</span> : null;
    }
    case "template":
      // Its choice is the F1 templates: none there, nothing to pick — say where they come from.
      if (!strParam(p.file).trim()) return warn(c.templates.length ? t("Pick a template — until then it does nothing") : t("No notes in the templates folder yet"));
      return counted(editedBy(), (n) => tp("Run now changes {n} note|Run now changes {n} notes", n));
    // A source says when it fires — only "Command" said it, and "any time" on a schedule
    // read as "at any moment".
    case "saved": {
      const folder = strParam(p.folder).trim();
      return <span>{folder ? t("2 s after a note in “{folder}” is saved", { folder: shortName(folder) }) : t("2 s after any note is saved")}</span>;
    }
    case "created": {
      const folder = strParam(p.folder).trim();
      return <span>{folder ? t("When a note made today in “{folder}” is saved", { folder: shortName(folder) }) : t("When a note made today is saved")}</span>;
    }
    case "notes":
      return scheduleLine(node);
    case "command":
      // Where it's run from — ⌘P and a note's menu list every automation with this block by its name.
      return <span title={onThisOs(t("In ⌘P: Run “{name}” on this note", { name: c.name }))}>{onThisOs(t("Runs on a note from ⌘P or its right-click menu"))}</span>;
    case "checked": {
      if (p.anywhere === true) return <span>{t("When any note is saved: the notes its ticked tasks link to")}</span>;
      const file = strParam(p.file).trim();
      if (!file) return warn(t("Name the note — until then it does nothing"));
      // The schedule's run reads the note's ticks too (the review example: ticked → moved that day).
      return <span>{c.hasSchedule
        ? t("When “{note}” is saved, and at this automation's schedule: the notes its ticked tasks link to", { note: shortName(file) })
        : t("When “{note}” is saved: the notes its ticked tasks link to", { note: shortName(file) })}</span>;
    }
    case "rename": {
      if (!strParam(p.name).trim()) return warn(t("Type the new name — until then it does nothing"));
      const renames = plan?.renames.filter((r) => r.node === node.id);
      if (!renames || unlinked || !reached) return null;
      const example = renames[0] ? `${names([renames[0].path])} → ${renames[0].name}` : undefined;
      // A name that comes out the same for several notes ({{date}}): one gets it, the rest
      // were tried again on every run while the count promised them all.
      const clash = plan?.clashes[node.id] ?? [];
      return withBefore(
        <>
          {clash.length > 0 && (
            <span className="nv-warn" title={names(clash.map((x) => x.path))}>
              {tp("{n} note can't be renamed to “{note}” — that name is taken; add {{name}}|{n} notes can't be renamed to “{note}” — that name is taken; add {{name}}", clash.length, { note: clash[0].name })}
            </span>
          )}
          <span title={example}>{tp("Run now renames {n} note|Run now renames {n} notes", renames.length)}</span>
        </>,
      );
    }
    case "append":
      if (!strParam(p.file).trim()) return warn(t("Name the note — until then it does nothing"));
      if (!strParam(p.line).trim()) return warn(t("Type the line — until then it does nothing"));
      return withBefore(counted(plan?.done[node.id] ?? (plan ? [] : undefined), (n) => tp("Run now adds {n} line|Run now adds {n} lines", n)));
    case "newNote": {
      if (!strParam(p.name).trim()) return warn(t("Name the note — until then it does nothing"));
      const made = plan?.creates.filter((x) => x.node === node.id).map((x) => x.path);
      return counted(made, (n) => tp("Run now creates {n} note|Run now creates {n} notes", n));
    }
    case "appendText":
      if (!strParam(p.text).trim()) return warn(t("Type the text — until then it does nothing"));
      return withBefore(counted(plan?.done[node.id] ?? (plan ? [] : undefined), (n) => tp("Run now adds text to {n} note|Run now adds text to {n} notes", n)));
    case "alarm":
      return withBefore(counted(plan?.done[node.id] ?? (plan ? [] : undefined), (n) => tp("Run now sets {n} reminder|Run now sets {n} reminders", n)));
    case "ai":
      if (!strParam(p.instruction).trim()) return warn(t("Say what to do — until then it does nothing"));
      return withBefore(counted(plan?.ai.filter((x) => x.node === node.id).map((x) => x.path), (n) => tp("Run now asks the AI about {n} note|Run now asks the AI about {n} notes", n)));
    case "trash":
      return counted(plan?.trash.filter((x) => x.node === node.id).map((x) => x.path), (n) => tp("Run now puts {n} note in the {trash}|Run now puts {n} notes in the {trash}", n, { trash: trashName() }));
    default:
      return null;
  }
}
