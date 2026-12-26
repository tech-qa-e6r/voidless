// Pure helpers for file-template frontmatter fields. Kept out of TemplateEditor.tsx
// (which imports CSS) so they can be reused by App's vault sync and unit-tested.

import { flowListItems, scalarText } from "./base/frontmatter";
import { TAG_PALETTE, safeTagColor } from "./tableOps";

export interface TemplateField {
  key: string;
  value: string;
  /** A choice field's colours, picked in the YAML window: choice → "#rrggbb". A choice
   *  without one takes the palette's colour for its place (choiceColor). Kept with the
   *  templates, never written into notes. */
  colors?: Record<string, string>;
}

// Returns "Пн - dd/mm/yyyy\n...\nПт - dd/mm/yyyy" for the Mon–Fri of the week
// containing `from`. Exported for unit tests.
export function buildWeekList(from: Date): string {
  const day = from.getDay(); // 0=Sun, 1=Mon, …, 6=Sat
  const monday = new Date(from);
  monday.setDate(from.getDate() - (day === 0 ? 6 : day - 1));
  monday.setHours(0, 0, 0, 0);
  const names = ["Mon", "Tue", "Wed", "Thu", "Fri"];
  return names
    .map((name, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      const dd = String(d.getDate()).padStart(2, "0");
      const mm = String(d.getMonth() + 1).padStart(2, "0");
      return `${name} - ${dd}/${mm}/${d.getFullYear()}`;
    })
    .join("\n");
}

/** A date as the app writes one everywhere — 04/10/2026 — on the user's own calendar
 *  (toISOString() is UTC: just after midnight in Moscow it still said yesterday). `sep`
 *  for a file name, which can't hold a slash. */
export function formatDate(d: Date, sep = "/"): string {
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  return `${dd}${sep}${mm}${sep}${d.getFullYear()}`;
}

/** A time as the app writes one everywhere — 21:05, 24-hour, whatever the system's
 *  locale (an English Mac said 09:05 PM for /time while alarms said 21:05). */
export function formatTime(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** {{dateRU}}: 04 11 2026 — Settings lists it with the other variables. */
const dateRU = (d: Date) => formatDate(d, " ");

// Apply {{date}}, {{time}}, {{week}}, {{dateRU}} to a full template file content.
// `dateSep`: "-" when the result names a file.
export function applyTemplateVars(text: string, dateSep = "/"): string {
  const now = new Date();
  const date = formatDate(now, dateSep);
  const time = formatTime(now);
  return text
    .replace(/\{\{date\}\}/g, date)
    .replace(/\{\{time\}\}/g, time)
    .replace(/\{\{week\}\}/g, buildWeekList(now))
    .replace(/\{\{dateRU\}\}/g, dateRU(now));
}

const FM_OPEN = /^(\uFEFF)?---[ \t]*\r?\n/;
const EMPTY_FM = /^(\uFEFF)?---[ \t]*\r?\n---[ \t]*(\r?\n|$)/;

// Extract _fileName from anywhere in the template (frontmatter or bare line).
// Returns the resolved filename and content with the _fileName line removed.
export function extractFileName(text: string): { fileName: string | null; content: string } {
  const lineMatch = text.match(/^_fileName:\s*"?([^"\n]+)"?\s*$/m);
  if (!lineMatch) return { fileName: null, content: text };
  const resolved = applyTemplateVars(lineMatch[1].trim(), "-");
  let content = text.replace(/^_fileName:[^\n]*\n?/m, "");
  // `_fileName` was the YAML's only key (as Settings shows it): the "---" pair left
  // behind is no YAML — a note started "---\n---", two rules, and the folder's fields
  // came as a second block above it. It goes, and the blank line under it too.
  if (FM_OPEN.test(text) && !EMPTY_FM.test(text) && EMPTY_FM.test(content)) {
    content = content.replace(EMPTY_FM, "$1").replace(/^(\uFEFF)?\r?\n/, "$1");
  }
  return { fileName: resolved, content };
}

// Substitute dynamic placeholders in a template value.
export function applyPlaceholders(value: string): string {
  const now = new Date();
  const date = formatDate(now);
  const time = formatTime(now);
  return value
    .replace(/\{\{date\}\}/g, date)
    .replace(/\{\{time\}\}/g, time)
    .replace(/\{\{week\}\}/g, buildWeekList(now))
    .replace(/\{\{dateRU\}\}/g, dateRU(now));
}

// If a field value is an inline list "[a, b, c]", return its options; else null.
export function parseFieldOptions(value: string): string[] | null {
  const v = applyPlaceholders(value);
  if (v.startsWith("[") && v.endsWith("]")) {
    return v.slice(1, -1).split(",").map((p) => p.trim()).filter(Boolean);
  }
  return null;
}

/** A template value's choices as the fields panel lists them — the text each holds, a
 *  quoted "a, b" one item — or [] for a plain value. Pure — see tests. */
export function templateChoices(value: string): string[] {
  return value.startsWith("[") && value.endsWith("]") && value.length > 2 ? flowListItems(value) : [];
}

/** The colour of `choice`, the `index`-th of its field: the one picked for it in the YAML
 *  window, else the tag palette's for its place — as a table's tags, so the choices differ
 *  from the start. A colour that isn't one ("red", a style injection from a hand-edited
 *  settings file) is left out: it goes into a chip's style. Pure — see tests. */
export function choiceColor(colors: Record<string, string> | undefined, choice: string, index: number): string {
  const own = colors && Object.hasOwn(colors, choice) ? colors[choice] : undefined;
  return typeof own === "string" && safeTagColor(own) === own ? own : TAG_PALETTE[index % TAG_PALETTE.length];
}

/** The colour of `value` as one of `field`'s choices — case aside, as the board matches
 *  them ("In Progress" in a note is the template's "in progress") — or null when it isn't
 *  one: a value typed by hand, a plain field, no field. Pure — see tests. */
export function valueChoiceColor(field: TemplateField | null | undefined, value: string): string | null {
  if (!field) return null;
  const choices = templateChoices(field.value);
  const v = value.toLowerCase();
  const i = choices.findIndex((c) => c.toLowerCase() === v);
  return i < 0 ? null : choiceColor(field.colors, choices[i], i);
}

/** `field` with colours only for the choices its value still has — a choice renamed or
 *  removed in the YAML window leaves no colour behind; no `colors` once none is left. The
 *  same object when nothing goes. Pure — see tests. */
export function keepChoiceColors(field: TemplateField): TemplateField {
  if (!field.colors) return field;
  const choices = new Set(templateChoices(field.value));
  const kept = Object.entries(field.colors).filter(([c]) => choices.has(c));
  if (kept.length === Object.keys(field.colors).length) return field;
  const { colors: _gone, ...rest } = field;
  return kept.length ? { ...rest, colors: Object.fromEntries(kept) } : rest;
}

// The value a fresh field should get: first option for lists, else the literal
// (with placeholders applied). Matches how new files are built.
export function templateDefaultValue(value: string): string {
  const opts = parseFieldOptions(value);
  return opts ? (opts[0] ?? "") : applyPlaceholders(value);
}

// Reconcile an existing frontmatter value against the template field:
// - list field: keep the current value if it is one of the options
//   (case-insensitive) — as written, or as the text it holds however either is quoted
//   ("@work" written quoted, the template's "Done" written plain, "Smith, John");
//   otherwise fall back to the default (first option).
// - free-form field: keep the current value if present, else the default.
export function reconcileFieldValue(templateValue: string, current: string | undefined): string {
  const opts = parseFieldOptions(templateValue);
  if (opts) {
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    if (current !== undefined && (opts.some((o) => same(o, current)) ||
        flowListItems(applyPlaceholders(templateValue)).some((o) => same(o, scalarText(current))))) {
      return current;
    }
    return opts[0] ?? "";
  }
  return current !== undefined ? current : applyPlaceholders(templateValue);
}

// ── Where the F1 templates live ──
// The setting is kept relative to the vault ("Templates"), so it holds wherever the vault
// sits — an absolute path written on one Mac pointed nowhere on another computer or on
// Windows. A folder outside the vault (or a setting from older builds) stays absolute.

const isAbsolutePath = (p: string) => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(p);
const slashes = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** The folder to read the templates from: a relative setting under the vault's root, an
 *  absolute one as it is; "" — none (or no vault to put a relative one under). */
export function templatesDirFor(setting: string, vaultRoot: string | null): string {
  const s = setting.trim();
  if (!s) return "";
  if (isAbsolutePath(s)) return slashes(s);
  if (!vaultRoot) return "";
  return `${slashes(vaultRoot)}/${slashes(s).replace(/^\.?\//, "")}`;
}

/** The F1 templates as names inside `templatesDir` ("Daily", "Work/Weekly"), from note paths
 *  as the vault tree keys them. On Windows those start with the root as the app holds it
 *  ("C:\\Users\\me\\Vault/Templates/Daily.md") while the folder comes with slashes, and
 *  disks don't tell case — so the two are compared folded. Pure — see tests. */
export function templateNames(notePaths: readonly string[], templatesDir: string): string[] {
  if (!templatesDir) return [];
  const plain = (p: string) => p.replace(/\\/g, "/").normalize("NFC");
  const dir = `${plain(slashes(templatesDir)).toLowerCase()}/`;
  return notePaths
    .map(plain)
    .filter((p) => p.toLowerCase().startsWith(dir))
    .map((p) => p.slice(dir.length).replace(/\.md$/i, ""))
    .sort((a, b) => a.localeCompare(b));
}

/** The note template mapped to a vault-relative folder in Settings → Folder templates
 *  (`map`: folder → template name), "" for the root. The folder there is typed by hand:
 *  "Projects/", "/Projects", "projects" (as the field's own example spells it) or, on
 *  Windows, "Projects\\Sub" name the folder the tree calls "Projects" — as the disks of
 *  both systems see it — and were saved yet never applied. Pure — see tests. */
export function mappedTemplateFor(map: Readonly<Record<string, string>>, relFolder: string): string | undefined {
  if (map[relFolder]) return map[relFolder];
  const want = mapFolderKey(relFolder);
  for (const [folder, name] of Object.entries(map)) if (name && mapFolderKey(folder) === want) return name;
  return undefined;
}

/** A Folder templates folder as mappedTemplateFor compares it: slashes, no outer ones, NFC, no case.
 *  Not trimmed: Settings trims a row as it saves it, while a folder of the tree may start with a
 *  space (macOS takes " Projects" next to "Projects") — trimmed, the two were one folder here. */
const mapFolderPlain = (p: string) => p.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").normalize("NFC");
const mapFolderKey = (p: string) => mapFolderPlain(p).toLowerCase();

/** Settings → Folder templates after the folder `oldRel` moved to `newRel` (vault-relative,
 *  as the tree spells them): a row naming it or a folder inside it — in any spelling
 *  mappedTemplateFor takes ("projects", "Projects/", "Projects\\Sub") — follows it, as the
 *  tree's spelling. An exact-only re-key left "projects" behind while the lookup had matched
 *  it: the moved notes' "before" had the template's YAML and their "after" didn't, so the
 *  move took its keys, values and all, out of every note. Where two rows land on one folder,
 *  the moved notes keep what they had: a moved row beats one already there (in any spelling
 *  the lookup takes), and among moved ones the lookup's pick (spelled as the tree, then the
 *  first with a template). The same map when nothing moves. Pure — see tests. */
export function remapFolderTemplateMap(map: Record<string, string>, oldRel: string, newRel: string): Record<string, string> {
  const from = mapFolderKey(oldRel);
  if (!from) return map;
  const depth = from.split("/").length;
  // A Map, not an object: a folder named "constructor" or "__proto__" is a row too.
  const out = new Map<string, { name: string; rank: number }>();
  let changed = false;
  for (const [folder, name] of Object.entries(map)) {
    const parts = mapFolderPlain(folder).split("/");
    const rest = parts.slice(depth);
    const moves = parts.length >= depth && mapFolderKey(parts.slice(0, depth).join("/")) === from;
    const next = moves ? [newRel, ...rest].join("/") : folder;
    if (next !== folder) changed = true;
    const rank = !moves ? 0 : name && folder === [oldRel, ...rest].join("/") ? 2 : 1;
    const had = out.get(next);
    if (!had || rank > had.rank || (rank === had.rank && !had.name && name)) out.set(next, { name, rank });
  }
  // A row already there in another spelling ("Archive/projects/work", left from a folder gone
  // since — the destination is new) is one the lookup takes too, and first when it comes
  // first: the moved notes swapped their template's keys for its own. A moved row beats it.
  const movedKeys = new Set([...out].filter(([, row]) => row.rank > 0).map(([folder]) => mapFolderKey(folder)));
  const kept = [...out].filter(([folder, row]) => row.rank > 0 || !movedKeys.has(mapFolderKey(folder)));
  return changed ? Object.fromEntries(kept.map(([folder, row]) => [folder, row.name])) : map;
}

/** What to keep for a folder picked as `path`: relative to the vault when it's inside it,
 *  else the path as it is. Pure — see tests. */
export function templatesSettingFor(path: string, vaultRoot: string | null): string {
  const p = slashes(path.trim());
  if (!p || !isAbsolutePath(p) || !vaultRoot) return path.trim();
  const root = slashes(vaultRoot);
  // A Windows path compares without case, as its file system does.
  const fold = (x: string) => (/^[A-Za-z]:/.test(root) ? x.toLowerCase() : x);
  return fold(p).startsWith(`${fold(root)}/`) ? p.slice(root.length + 1) : p;
}
