import { ViewPlugin, DecorationSet, ViewUpdate, Decoration, EditorView, WidgetType, keymap, highlightSpecialChars } from "@codemirror/view";
import { indentMore, indentLess, undo, redo } from "@codemirror/commands";
import { Range, StateField, StateEffect, EditorState, EditorSelection, Extension, Annotation, Transaction, Prec, ChangeSet, type Line, type Text, type TransactionSpec } from "@codemirror/state";
import { syntaxTree, ensureSyntaxTree, foldedRanges, foldable, foldEffect } from "@codemirror/language";
import { openUrl } from "@tauri-apps/plugin-opener";
import { readFile } from "@tauri-apps/plugin-fs";
import { shortenUrl } from "./urlDisplay";
import { toCssPx } from "./uiZoom";
import { parseTableRow, serializeRow, moveColumnInRow, insertCellInRow, parseClipboardGrid, pasteGridIntoRows, gridToHtmlTable, cellSpans, setCellText, rowIndent, cellToEditText, editTextToCell, parseCellLines, toggleCellCheckbox, listContinuation, isCheckboxColumn, editedColumnWidth, tagMenuAnchorY, keyBelongsToCellRange, stepOpenCell, sanitizeTableConfig, columnOptions, getChipStyle, isDelimiterRow, type CellDir, type ColOption, type TableColConfig } from "./tableOps";

// Re-exported so table consumers keep importing the column-config surface from here.
export type { ColOption, TableColConfig };
import { EMBED_RE, parseEmbed, serializeEmbed, resolveVaultImage, imageMime } from "./vaultImages";
import { cellLinkChoices, type CellLinkChoice } from "./tableOps";
import { caretInStoredCell, tagsAfterHeaderPaste } from "./tableOps";
import { resolveInVault, plainAbsolute } from "./vaultPath";
import { findAlarmTokens, nextOccurrence, alarmChipLabel, CATCH_UP_MS, type AlarmSpec } from "./alarms";
import { findMatches, MATCH_CAP } from "./searchOps";
import { parseWebLink } from "./webLinks";
import { t, tk } from "./i18n";
import { showToast } from "./toast";
import { splitLinkTarget, anchorInLine, findBlock, findHeading, blockAt } from "./blockLinks";
import { flashSpotField } from "./flashLine";
import { blockRemoval } from "./blockInsert";
import { toggleInlineMark } from "./editorUtils";
import { isLetterKey } from "./letterKey";
import { htmlTableRows, parseClipboardColumn } from "./tableOps";
import { MapMode, type ChangeDesc } from "@codemirror/state";
import { landedEditOffset } from "./tableOps";
import { markDrawn, viewportMoved } from "./viewportRedraw";
import { renumberChanges, nextSiblingLine, indentWidth, type NumberingEdit } from "./listNumbering";
import { atomicLineBlocks } from "./lineOps";
import { clickCount } from "./clickSelect";
import { revealHold, revealPos, revealMoved } from "./revealHold";

// ── Wiki-link navigation registry for table cells ────────────────────────────


// ── File list provider for wiki-link autocomplete in table cells ──────────────
let _tableFilesProvider: (() => string[]) | null = null;
export function registerTableFiles(_view: EditorView, fn: () => string[]): void {
  _tableFilesProvider = fn;
}

// ── Table column config ────────────────────────────────────────────────────────

// The `<!-- table-columns: {…} -->` comment is read by position, not by regex: `\s* .*? \s*`
// around the JSON backtracked cubically over a run of blanks with no `-->` after it, and
// a 3 KB note hung the editor as it opened. The reading is the old regexes' to the letter,
// `.` included: the trimmed JSON holds no line break (a line here can hold U+2028).
const CONFIG_OPEN = "<!--", CONFIG_KEY = "table-columns:", CONFIG_CLOSE = "-->";
const BLANK_RE = /\s/;
const LINE_BREAK_RE = /[\n\r\u2028\u2029]/;

/** The first non-blank at or after `i`, or `end`. */
function skipBlanks(s: string, i: number, end = s.length): number {
  while (i < end && BLANK_RE.test(s[i])) i++;
  return i;
}

/** Where the run of blanks that ends at `i` starts, at `start` the earliest. */
function blanksBefore(s: string, i: number, start = 0): number {
  while (i > start && BLANK_RE.test(s[i - 1])) i--;
  return i;
}

/** The first line break at or after `from`, or the length. */
function nextLineBreak(s: string, from: number): number {
  while (from < s.length && !LINE_BREAK_RE.test(s[from])) from++;
  return from;
}

/** The last line break before `end`, or -1. */
function lastLineBreak(s: string, end: number): number {
  while (end > 0 && !LINE_BREAK_RE.test(s[end - 1])) end--;
  return end - 1;
}

// Note text, so the JSON is taken only in the shape the table uses (sanitizeTableConfig):
// a column that isn't a list used to throw while drawing, and a colour reached CSS as is.
function parseTableConfig(line: string): TableColConfig | null {
  const s = line.trim();
  if (!s.startsWith(CONFIG_OPEN) || !s.endsWith(CONFIG_CLOSE)) return null;
  const key = skipBlanks(s, CONFIG_OPEN.length);
  if (!s.startsWith(CONFIG_KEY, key)) return null;
  const json = s.slice(key + CONFIG_KEY.length, s.length - CONFIG_CLOSE.length).trim();
  if (LINE_BREAK_RE.test(json)) return null;
  try { return sanitizeTableConfig(JSON.parse(json)); } catch { return null; }
}

export function serializeTableConfig(config: TableColConfig): string {
  return `<!-- table-columns: ${JSON.stringify(config)} -->`;
}

/** Rename a column-config key (preserving order) so a column's options survive a header
 *  rename — config is keyed by column name, so without this the tags would be orphaned. */
export function renameConfigKey(config: TableColConfig, oldName: string, newName: string): TableColConfig {
  const out: TableColConfig = {};
  for (const [k, v] of Object.entries(config)) out[k === oldName ? newName : k] = v;
  return out;
}

// The config comment is hidden, so editing above the table can delete its trailing
// newline and glue it to the header line: `<!-- table-columns: {…} -->| h |`.

// Parse a config comment glued to the front of the header line; returns the parsed
// config and the leftover header text, or null if the line isn't a glued config.
// What /^(<!--\s*table-columns:\s*.*?\s*-->)(.+)$/ took: the first `-->` with text
// after it, neither the JSON before it nor that text holding a line break.
export function parseTableConfigPrefix(line: string): { config: TableColConfig; rest: string } | null {
  if (!line.startsWith(CONFIG_OPEN)) return null;
  const key = skipBlanks(line, CONFIG_OPEN.length);
  if (!line.startsWith(CONFIG_KEY, key)) return null;
  const json = skipBlanks(line, key + CONFIG_KEY.length);
  const firstBreak = nextLineBreak(line, json);
  const lastBreak = lastLineBreak(line, line.length);
  for (let close = line.indexOf(CONFIG_CLOSE, json); close >= 0; close = line.indexOf(CONFIG_CLOSE, close + CONFIG_CLOSE.length)) {
    if (firstBreak < blanksBefore(line, close, json)) return null; // a line break in the JSON, and in any longer one
    const rest = close + CONFIG_CLOSE.length;
    if (rest < line.length && lastBreak < rest) {
      const config = parseTableConfig(line.slice(0, rest));
      return config ? { config, rest: line.slice(rest) } : null;
    }
  }
  return null;
}

// A tag chip's colours live in tableOps (the YAML panel's choices use them too).
export { getChipStyle };

function applyChipStyle(el: HTMLElement, color: string): void {
  const s = getChipStyle(color);
  el.style.background = s.background;
  el.style.color = s.color;
  el.style.border = s.border;
}

// Zero-width invisible widget used by replace decorations that hide bracket
// syntax (e.g. [[ ]] and == ==). A bare Decoration.replace({}) without a
// widget can cause CM6's scanTile to dereference an undefined child node when
// the user clicks near the hidden range, producing a TypeError crash.
//
// IMPORTANT: do NOT use `display:none` here. A display:none span has no layout
// box, so CM6's coordsAtPos returns null at the concealed position. When such a
// conceal sits at the START of a line (heading `# `, `==`, `[[`), drawSelection
// can't measure that line and silently skips its selection rectangle — so a
// whole-document selection (Cmd+A) becomes invisible on every concealed line.
// The box must keep the line's HEIGHT too: `font-size:0` made it zero-height, and a
// caret resting against the conceal measured as a zero-height rectangle — so it
// stayed invisible next to a hidden `` ` ``, `==` or `[[` until you typed or left the
// line. A zero-width space in a zero-width inline-block paints nothing, takes no
// width, and measures exactly as tall as the surrounding text.
//
// Two traps in that shape:
//   • `overflow:hidden` moves an inline-block's baseline to its bottom edge, which
//     lifted the caret ~3px above the text beside every conceal.
//   • plain `display:inline` measures fine for the caret but loses the selection
//     rectangle on lines that START with a conceal — the original June bug.
class HiddenWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const span = document.createElement("span");
    span.style.cssText = "display:inline-block;width:0;line-height:normal";
    span.textContent = "​";
    return span;
  }
  ignoreEvent() { return true; }
}
const hiddenWidget = new HiddenWidget();

// Hover-only "copy" glyph pinned next to an inline `code` pill. Absolutely
// positioned so it never shifts the text when it fades in.
class InlineCodeCopyWidget extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: InlineCodeCopyWidget) { return other.text === this.text; }
  toDOM() {
    const btn = document.createElement("span");
    btn.className = "cm-live-code-copy";
    btn.textContent = "⧉";
    btn.title = t("Copy code");
    btn.addEventListener("mousedown", (e) => {
      e.preventDefault(); // keep the caret where it is
      e.stopPropagation();
      void navigator.clipboard.writeText(this.text).catch(() => {});
      btn.textContent = "✓";
      btn.classList.add("copied");
      setTimeout(() => { btn.textContent = "⧉"; btn.classList.remove("copied"); }, 1200);
    });
    return btn;
  }
  ignoreEvent() { return true; }
}

// Block-level counterpart of HiddenWidget. A bare `Decoration.replace({ block: true })`
// (no widget) collapses a block but leaves CM6's scanTile dereferencing an undefined
// child → TypeError crash when the user clicks near it. An empty hidden block keeps a
// real DOM node so scanning stays valid.
class HiddenBlockWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const div = document.createElement("div");
    div.style.cssText = "display:none";
    return div;
  }
  ignoreEvent() { return true; }
}
const hiddenBlockWidget = new HiddenBlockWidget();

class LinkWidget extends WidgetType {
  constructor(readonly title: string, readonly url: string, readonly isRaw: boolean = false) { super(); }
  eq(other: LinkWidget) { return other.title === this.title && other.url === this.url; }
  
  private getDisplayTitle(): string {
    if (!this.isRaw) return this.title;
    return shortenUrl(this.url);
  }

  toDOM(view: EditorView) {
    const el = document.createElement("span");
    el.className = "cm-live-link";
    el.textContent = this.getDisplayTitle();
    el.style.color = "#00ccff";
    el.style.cursor = "pointer";
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      let cleanUrl = this.url.trim();
      if (cleanUrl.startsWith("(") && cleanUrl.endsWith(")")) cleanUrl = cleanUrl.slice(1, -1);
      if (cleanUrl.match(/^(https?:\/\/|mailto:)/i)) {
        openUrl(cleanUrl).catch(console.error);
        return;
      }
      // `[the plan](Projects/Plan.md)`, `[setup](#Setup)` — how Obsidian (wiki links off),
      // GitHub and Notion exports link notes. Blue, with a pointer, they did nothing. They
      // open like a page button, but a missing note isn't made: the path may just be wrong.
      const targets = noteLinkTargets(cleanUrl, view.state.field(imageContextField).filePath);
      if (!targets.length) return;
      const exists = _pageLinkExistsRegistry.get(view);
      const found = targets.find((tg) => { const { note } = splitLinkTarget(tg); return !note || !!exists?.(note); });
      if (!found) {
        const name = splitLinkTarget(targets[targets.length - 1]).note;
        if (linkTargetIsNote(name)) showToast(t("No note called \"{name}\"", { name }), "error");
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      _pageLinkNavRegistry.get(view)?.(found, mod && e.shiftKey ? "split" : mod ? "tab" : "here");
    });
    return el;
  }
}

/** Whether a markdown link's missing target is a note, which a click reports gone. A path
 *  spells its file out: only a .md (or no extension) is a note. Report.docx, data.csv
 *  were "No note called…" — they're attachments, which this doesn't open. An extension
 *  starts with a letter: "Daily/06.11.2026" and "Specs/v1.2" are notes named by a date
 *  or a version, and a click on one gone did nothing at all. Pure — see tests. */
export function linkTargetIsNote(name: string): boolean {
  const ext = /\.([a-z][a-z0-9]{0,4})$/i.exec(name.split("/").pop() ?? "")?.[1];
  return isNoteTarget(name) && (!ext || /^md$/i.test(ext));
}

/** Where a markdown link's destination points among the notes, best first: the path from
 *  the folder of the note it's in, then the same path as a name (Obsidian writes the
 *  shortest one that's unique, from anywhere). `<…>` and `%20` are undone; "#Setup" stays
 *  a spot in this note. Empty for an address (anything with a scheme). Pure — see tests. */
export function noteLinkTargets(dest: string, notePath: string): string[] {
  let d = dest.trim().replace(/\s+(?:"[^"]*"|'[^']*')$/, ""); // a "title" after it
  if (d.startsWith("<") && d.endsWith(">")) d = d.slice(1, -1);
  if (!d || /^[a-z][a-z0-9+.-]*:/i.test(d)) return [];
  const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  const hash = d.indexOf("#");
  const path = decode(hash < 0 ? d : d.slice(0, hash)).replace(/\\/g, "/");
  const spot = hash < 0 ? "" : "#" + decode(d.slice(hash + 1));
  if (!path) return spot.length > 1 ? [spot] : [];
  const dir = notePath.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
  const out: string[] = [];
  const fromHere = path.startsWith("/") ? null : plainAbsolute(`${dir}/${path}`);
  if (fromHere) out.push(fromHere + spot);
  const asName = path.replace(/^(?:\.{1,2}\/|\/)+/, "");
  if (asName) out.push(asName + spot);
  return out;
}

// ── Vault image index (for `![[name.png]]` embeds) ───────────────────────────
// Supplied by App, which already scans every image in the vault for the sidebar.

const _vaultImagesRegistry = new WeakMap<EditorView, () => string[]>();

/** Dispatched (no doc change) when the index changed, so embeds re-resolve. */
export const vaultImagesEffect = StateEffect.define<null>();

export function registerVaultImages(view: EditorView, fn: () => string[]): void {
  _vaultImagesRegistry.set(view, fn);
  view.dispatch({ effects: vaultImagesEffect.of(null) });
}

const vaultImagesFor = (view: EditorView): string[] => _vaultImagesRegistry.get(view)?.() ?? [];

// ── Vault root (for `![](path)` pictures) ────────────────────────────────────
// Supplied by the pane: a path a note spells out is read only inside the open vault.

const _vaultRootRegistry = new WeakMap<EditorView, () => string | null>();

export function registerVaultRoot(view: EditorView, fn: () => string | null): void {
  _vaultRootRegistry.set(view, fn);
}

/**
 * Character range of the `![[name]]` embed containing (or nearest after) `pos`.
 * Scans the line rather than the syntax tree — the markdown parser doesn't model
 * embeds — and matches on name so a line holding several embeds picks the right one.
 */
function embedRangeAt(
  state: EditorState,
  pos: number,
  name: string,
): { from: number; to: number } | null {
  const line = state.doc.lineAt(pos);
  const re = new RegExp(EMBED_RE);
  let m: RegExpExecArray | null;
  let fallback: { from: number; to: number } | null = null;
  while ((m = re.exec(line.text)) !== null) {
    const parsed = parseEmbed(m[1] + (m[2] ? `|${m[2]}` : ""));
    if (parsed?.name !== name) continue;
    const from = line.from + m.index;
    const to = from + m[0].length;
    if (pos >= from && pos <= to) return { from, to };
    fallback ??= { from, to };
  }
  return fallback;
}

// ── Image context (current file path, needed for relative path resolution) ──

export const imageContextEffect = StateEffect.define<{ filePath: string }>();

export const imageContextField = StateField.define<{ filePath: string }>({
  create: () => ({ filePath: "" }),
  update: (val, tr) => {
    for (const e of tr.effects) {
      if (e.is(imageContextEffect)) return e.value;
    }
    return val;
  },
});

/** The file a `![](src)` picture reads: relative to the note's folder, or absolute — null
 *  unless it is inside the open vault (vaultPath.ts). On Windows `![](//host/share/a.png)`
 *  made the app connect to that host as soon as the note was shown. */
export function imageFilePath(vaultRoot: string | null | undefined, notePath: string, src: string): string | null {
  const fileDir = notePath.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
  return resolveInVault(vaultRoot, fileDir, src);
}

/** A `![](dest)` destination as the file it names: `<my shot.png>` unwrapped and
 *  `my%20shot.png` decoded, as Obsidian (wiki links off), Typora and GitHub write them —
 *  read as is, those pictures were "not found". The raw text when it doesn't decode
 *  (a bare "100%.png"). Pure — see tests. */
export function imageFileRef(dest: string): string {
  const s = dest.startsWith("<") && dest.endsWith(">") ? dest.slice(1, -1) : dest;
  try { return decodeURIComponent(s); } catch { return s; }
}

// Pictures in notes, by file — two caches shared by every editor:
// - natural sizes, kept for the session (a couple of numbers each). A picture is drawn at
//   its real size at once, before its file is read: with a run of screenshots above, the
//   text used to jump about and the scroll was thrown back down. `null` = the file can't
//   be read or decoded, so nothing keeps retrying it.
// - blob URLs of the last hundred or so used, so a picture scrolled back into view needs
//   no new read. A picture overwritten under the same name shows the old one until then.
const _imageSizes = new Map<string, { w: number; h: number } | null>();
const _imageUrls = new Map<string, string>();
const IMAGE_URLS_KEPT = 120;
/** Text column width last seen — what a picture without its own width shrinks to. */
let _imageColumnWidth = 0;

function imageUrl(path: string): string | undefined {
  const url = _imageUrls.get(path);
  if (url) { _imageUrls.delete(path); _imageUrls.set(path, url); } // most recent last
  return url;
}

function keepImageUrl(path: string, url: string): void {
  _imageUrls.delete(path);
  _imageUrls.set(path, url);
  while (_imageUrls.size > IMAGE_URLS_KEPT) {
    const oldest = _imageUrls.keys().next().value as string;
    URL.revokeObjectURL(_imageUrls.get(oldest)!);
    _imageUrls.delete(oldest);
  }
}

// Sizes of a note's pictures are read in the background as soon as the note is shown,
// not when each one scrolls into view: a picture CodeMirror hasn't measured counts as one
// line of text, and finding out it is 600px tall mid-scroll is the jump. Each file once,
// two at a time; a batch that learned sizes rebuilds the decorations so they take effect.
const _sizeQueue: { view: EditorView; path: string }[] = [];
const _sizeQueued = new Set<string>();
let _sizeRunning = 0;
const _sizeRefresh = new WeakMap<EditorView, ReturnType<typeof setTimeout>>();

function queueImageSize(view: EditorView, path: string): void {
  if (_imageSizes.has(path) || _sizeQueued.has(path)) return;
  _sizeQueued.add(path);
  _sizeQueue.push({ view, path });
  pumpImageSizes();
}

function pumpImageSizes(): void {
  while (_sizeRunning < 2 && _sizeQueue.length) {
    const { view, path } = _sizeQueue.shift()!;
    _sizeRunning++;
    readFile(path).then((data) => new Promise<void>((done) => {
      if (_imageSizes.has(path)) { done(); return; }
      const url = URL.createObjectURL(new Blob([data], { type: imageMime(path) }));
      const probe = new Image();
      probe.onload = () => {
        _imageSizes.set(path, { w: probe.naturalWidth, h: probe.naturalHeight });
        // Its URL is kept only while there is room — never at the cost of pictures in use.
        if (!_imageUrls.has(path) && _imageUrls.size < IMAGE_URLS_KEPT) keepImageUrl(path, url);
        else URL.revokeObjectURL(url);
        done();
      };
      probe.onerror = () => { _imageSizes.set(path, null); URL.revokeObjectURL(url); done(); };
      probe.src = url;
    })).catch(() => { _imageSizes.set(path, null); /* missing file — its widget says so */ }).finally(() => {
      _sizeRunning--;
      _sizeQueued.delete(path);
      if (_imageSizes.get(path)) {
        clearTimeout(_sizeRefresh.get(view));
        _sizeRefresh.set(view, setTimeout(() => {
          try { view.dispatch({ effects: vaultImagesEffect.of(null) }); } catch { /* view gone */ }
        }, 120));
      }
      pumpImageSizes();
    });
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly width: number | null,
    readonly src: string,
    readonly markFrom: number,
    readonly markTo: number,
    /**
     * Set for `![[name.png]]` embeds. The src then holds the already-resolved
     * absolute path (looked up by filename across the vault) and this holds the
     * name to write back when the image is resized.
     */
    readonly embedName: string | null = null,
    /** Its size was known when the decoration was made — when that changes, CodeMirror
     *  must take the widget as new to pick up its height. */
    readonly sized: boolean = false,
  ) { super(); }

  eq(other: ImageWidget): boolean {
    return other.alt === this.alt && other.width === this.width &&
      other.src === this.src && other.embedName === this.embedName && other.sized === this.sized;
  }

  /** Drawn height from the remembered size; embeds only (theirs is an absolute path). */
  get estimatedHeight(): number {
    const known = this.embedName ? _imageSizes.get(this.src) : undefined;
    if (!known || !known.w) return -1;
    const column = _imageColumnWidth || known.w;
    const shown = Math.min(this.width ?? known.w, column);
    return Math.round((shown * known.h) / known.w) + 8; // + the 4px margins
  }

  toDOM(view: EditorView): HTMLElement {
    const { filePath } = view.state.field(imageContextField);
    const absolutePath = this.embedName ? this.src : imageFilePath(_vaultRootRegistry.get(view)?.(), filePath, imageFileRef(this.src));

    const wrapper = document.createElement("span");
    wrapper.className = "cm-image-widget";
    wrapper.setAttribute("contenteditable", "false");

    const img = document.createElement("img");
    img.className = "cm-image-img";
    img.alt = this.alt;
    if (this.width) img.style.width = this.width + "px";

    _imageColumnWidth = view.contentDOM.clientWidth || _imageColumnWidth;
    // A known size goes on before the picture loads (width attribute + ratio, capped by
    // max-width like the picture itself), so the box never starts out empty.
    const sizeTo = (nw: number, nh: number) => {
      if (!nw || !nh) return;
      img.width = nw;
      img.style.aspectRatio = `${nw} / ${nh}`;
    };
    const w = wrapper as HTMLElement & { _objectUrl?: string; _destroyed?: boolean };
    const size = absolutePath && _imageSizes.get(absolutePath);
    if (size) sizeTo(size.w, size.h);
    const cached = absolutePath && imageUrl(absolutePath);
    if (absolutePath === null) {
      // Outside the vault (another host, "../../", a device path): never read, like a missing file.
      img.alt = t("[not found: {src}]", { src: this.src });
    } else if (cached) {
      img.src = cached;
    } else {
      readFile(absolutePath).then(data => {
        const blob = new Blob([data], { type: imageMime(absolutePath) });
        const url = URL.createObjectURL(blob);
        // If the widget was already destroyed while readFile was in flight, revoke now —
        // otherwise destroy() ran before _objectUrl existed and the URL would leak.
        if (w._destroyed) { URL.revokeObjectURL(url); return; }
        w._objectUrl = url;
        img.addEventListener("load", () => {
          if (w._destroyed) return;
          // The cache owns the URL from here on (unless the background read got there
          // first — then this one stays the widget's own); the new height gets measured.
          if (!_imageSizes.get(absolutePath)) _imageSizes.set(absolutePath, { w: img.naturalWidth, h: img.naturalHeight });
          if (!_imageUrls.has(absolutePath)) {
            keepImageUrl(absolutePath, url);
            w._objectUrl = undefined;
          }
          sizeTo(img.naturalWidth, img.naturalHeight);
          view.requestMeasure();
        }, { once: true });
        img.src = url;
      }).catch(() => {
        img.alt = t("[not found: {src}]", { src: this.src });
      });
    }

    const handle = document.createElement("span");
    handle.className = "cm-image-resize-handle";
    handle.title = t("Drag to resize");

    let startX = 0;
    let startW = 0;

    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      startX = e.clientX;
      startW = img.offsetWidth || this.width || 300;

      // The pointer moves in client pixels, the width is CSS pixels: under the interface
      // zoom the edge ran ahead of the pointer (90px of drag widened it by 135 at 150%).
      const widthAt = (x: number) => Math.max(50, startW + toCssPx(x - startX));
      const onMove = (ev: MouseEvent) => {
        img.style.width = widthAt(ev.clientX) + "px";
      };
      const onUp = (ev: MouseEvent) => {
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
        // A click on the handle isn't a resize: it wrote the picture's current width
        // into the note — a width pinned that nobody asked for, and an undo step.
        if (Math.abs(ev.clientX - startX) < 3) {
          img.style.width = this.width ? this.width + "px" : "";
          return;
        }
        const finalW = Math.round(widthAt(ev.clientX));
        // Resolve the image's CURRENT range from the widget's live DOM position
        // instead of the captured markFrom/markTo, which go stale if the document
        // changed during the drag (external reload, sync, edit above) and would
        // otherwise overwrite the wrong fragment.
        const pos = view.posAtDOM(wrapper);

        // `![[name]]` isn't an Image node in the markdown tree (the parser sees a
        // bare `!` next to a wiki link), so its range comes from a line scan.
        if (this.embedName) {
          const range = embedRangeAt(view.state, pos, this.embedName);
          if (!range) return;
          view.dispatch({
            changes: { ...range, insert: serializeEmbed(this.embedName, finalW) },
            userEvent: "input",
          });
          return;
        }

        const baseAlt = this.alt.split("|")[0];
        // SyntaxNode type derived from syntaxTree — @lezer/common isn't a direct dep,
        // so it can't be imported by name under pnpm's strict node_modules.
        type SNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
        let node: SNode | null = syntaxTree(view.state).resolveInner(pos, 1);
        while (node && node.name !== "Image") node = node.parent;
        if (!node) return;
        // Only the `![alt|width]` part is rewritten: the destination stays as written
        // (`<my shot.png>`, `%20`, a "title" after it).
        const altEnd = node.getChildren("LinkMark").find((c) => view.state.sliceDoc(c.from, c.to) === "]");
        if (!altEnd) return;
        view.dispatch({
          changes: { from: node.from, to: altEnd.to, insert: `![${baseAlt}|${finalW}]` },
          userEvent: "input",
        });
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });

    wrapper.appendChild(img);
    wrapper.appendChild(handle);
    return wrapper;
  }

  destroy(dom: HTMLElement): void {
    const w = dom as HTMLElement & { _objectUrl?: string; _destroyed?: boolean };
    w._destroyed = true; // tells an in-flight readFile().then to revoke instead of assign
    if (w._objectUrl) URL.revokeObjectURL(w._objectUrl);
  }

  ignoreEvent(): boolean { return false; }
}

// ── Frontmatter ──────────────────────────────────────────────────────────────

function getFmBlockEnd(state: EditorState): number {
  if (state.doc.lines < 3) return 0;
  let firstLine = state.doc.line(1).text;
  if (firstLine.startsWith("\ufeff")) firstLine = firstLine.slice(1);
  if (firstLine !== "---") return 0;

  // Cap raised 200 → 1000 lines so large frontmatter still renders/conceals
  // (cf. the char-window cap in EditorPane's FM transactionFilter).
  for (let i = 2; i <= Math.min(state.doc.lines, 1000); i++) {
    const line = state.doc.line(i).text;
    if (line === "---") {
      const cl = state.doc.line(i);
      // cl.to + 1 = start of line AFTER closing ---. Keeps the block decoration's `to`
      // at a line boundary; matches the cursor position set on file open (getFmEnd).
      return Math.min(cl.to + 1, state.doc.length);
    }
  }
  return 0;
}

// Block decorations must come from a StateField — ViewPlugin block decorations
// are not supported in CM6 and are silently ignored.
const frontmatterField = StateField.define<DecorationSet>({
  create(state) { return makeFmDeco(state); },
  update(deco, tr) {
    if (tr.docChanged || tr.selection) return makeFmDeco(tr.state);
    return deco;
  },
  provide: f => EditorView.decorations.from(f),
});

export function makeFmDeco(state: EditorState): DecorationSet {
  const end = getFmBlockEnd(state);
  if (!end || end >= state.doc.length) return Decoration.none;
  if (state.selection.main.head >= end) {
    // A block replace that ends at a line's start pulls that line into its own line
    // block: a heading right under the closing --- took the YAML's gutter number, and a
    // click on it asked line 1 for a fold. Only a blank line may go with the block.
    const next = state.doc.lineAt(end);
    const to = next.text.trim() ? end - 1 : end;
    return Decoration.set([Decoration.replace({ block: true, widget: hiddenBlockWidget }).range(0, to)]);
  }
  return Decoration.none;
}

// Trailing punctuation belongs to the sentence, not to the address: a link at the end
// of a sentence must not swallow the full stop, and a bracket only counts as the URL's
// own when it has a partner inside it (`…/Москва_(река)` keeps its pair). `*_~` too, as
// GFM's autolinks have it: `**see https://a.io/docs**` closes the bold, not the address.
export function trimUrlTail(url: string): string {
  let out = url;
  for (;;) {
    const last = out[out.length - 1];
    if (!last) break;
    if (".,;:!?'\"«»…*_~".includes(last)) { out = out.slice(0, -1); continue; }
    const pair = last === ")" ? "(" : last === "]" ? "[" : last === "}" ? "{" : "";
    if (pair) {
      const opens = out.split(pair).length - 1;
      const closes = out.split(last).length - 1;
      if (closes > opens) { out = out.slice(0, -1); continue; }
    }
    break;
  }
  return out;
}

// Chinese, Japanese and Korean are written without spaces, so an address runs straight
// into the sentence: `官网：https://example.com。下一句` took the whole sentence into the
// link (shown as punycode). Full-width and CJK punctuation never belong to an address,
// and a CJK letter right after a Latin letter or digit starts the sentence again
// (`访问https://example.com获取`); one after `/`, `=` or `.` is the address's own
// (`…/wiki/北京`, `https://例子.测试`). Cyrillic and other spaced scripts run on as before.
const BARE_URL_RE = /https?:\/\/[^\s<>`|\\\u3000-\u303f\ufe30-\ufe4f\uff00-\uffef]+/g;
const CJK_AFTER_LATIN_RE = /[A-Za-z0-9][\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/;

/** The bare addresses in `text`: where each starts and how far it goes. `stops` — offsets
 *  an address can't run past: the closing `==`/`~~` of a highlight or strike around it
 *  (`=` may end a real address, `?id=YQ==`). Pure — see bareUrls.test.ts. */
export function findBareUrls(text: string, stops: number[] = []): { index: number; url: string }[] {
  const out: { index: number; url: string }[] = [];
  const re = new RegExp(BARE_URL_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    let raw = m[0];
    const glued = CJK_AFTER_LATIN_RE.exec(raw);
    if (glued) {
      raw = raw.slice(0, glued.index + 1);
      re.lastIndex = m.index + raw.length; // an address right after the sentence is found too
    }
    const stop = stops.find((s) => s > m!.index && s < m!.index + raw.length);
    if (stop !== undefined) raw = raw.slice(0, stop - m.index);
    raw = trimUrlTail(raw);
    if (raw) out.push({ index: m.index, url: raw });
  }
  return out;
}

// Deliberately without "URL": a bare address has a URL node of its own, and that is
// exactly the case this is meant to let through. A destination inside `[text](url)`
// is a URL node too, but it sits under Link, which is on the list.
const URL_OWNER_NODES = ["Link", "Image", "ReferenceLink", "Autolink", "InlineCode", "FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "HTMLTag", "Comment", "CommentBlock"];

/** True when the address is already part of markup that renders it itself. */
export function urlOwnedByMarkup(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (URL_OWNER_NODES.includes(n.name)) return true;
  }
  return false;
}

// Code is literal. The ==highlight== and ~~strike~~ scans below are plain regexes over
// the text, so without this a code block lost the operators of `a == 1 || b == 2` (the
// middle came out highlighted) and `~~x~~` between backticks rendered struck.
const CODE_NODES = ["InlineCode", "CodeText", "FencedCode", "CodeBlock"];

/** True when `pos` sits inside inline code or a code block. */
export function posInCode(state: EditorState, pos: number): boolean {
  for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) {
    if (CODE_NODES.includes(n.name)) return true;
  }
  return false;
}

/** True when the line (from its first non-blank character) is inside a code block. A
 *  block only: a line that merely starts with inline code ("`git` status") is text, and
 *  a selection from it lost the list rules — Tab indented "1. a" under it as code. */
export function lineInCode(state: EditorState, line: { from: number; text: string }): boolean {
  for (let n: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(line.from + /^\s*/.exec(line.text)![0].length, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText)$/.test(n.name)) return true;
  }
  return false;
}

/** One `==highlight==` / `~~strike~~` span. The text inside neither starts nor ends with
 *  a space (or a marker), as markdown-it-mark and GFM require: "if x == 1 and y == 2"
 *  lost both operators and highlighted " 1 and y ". */
export const HIGHLIGHT_RE = /==(?=[^=\s])[^=\n]*?[^=\s]==/;
export const STRIKE_RE = /~~(?=[^~\s])[^~\n]*?[^~\s]~~/;
/** The same while being typed: the span closing right where typing left the caret may end
 *  in a space. Typing words into an auto-closed "==|==", each space ("==two |==") turned
 *  the highlight off for a keystroke. */
export const HIGHLIGHT_TYPING_RE = /==(?=[^=\s])[^=\n]*?==/;
export const STRIKE_TYPING_RE = /~~(?=[^~\s])[^~\n]*?~~/;
/** `===red===`: the red highlight, ours (Obsidian shows it as a highlight with an "=" on
 *  each side). Found before the yellow one, which would take the "==red==" inside it. */
export const RED_RE = /===(?=[^=\s])[^=\n]*?[^=\s]===/;
export const RED_TYPING_RE = /===(?=[^=\s])[^=\n]*?===/;

/** `==x==` / `~~x~~` spans in `text` (found at doc offset `from`), leaving out any whose
 *  opening OR closing marker sits in code: in "a == b `x == 1`" the `==` inside the
 *  backticks must not close a highlight opened in the prose before it. `re` matches one
 *  span; `inCode` is posInCode for the state; `typing` — the caret typing left, and the
 *  loose rule for a span closing right at it; `mark` — the marker's length (3 for
 *  `===red===`). See codeLiteral.test.ts. */
export function markedSpans(text: string, from: number, re: RegExp, inCode: (pos: number) => boolean, typing?: { caret: number; re: RegExp }, mark = 2): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const rx = new RegExp(re.source, "g");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const start = from + m.index;
    const end = start + m[0].length;
    if (inCode(start) || inCode(end - mark)) continue;
    out.push({ start, end });
  }
  if (typing && !out.some((s) => s.start < typing.caret && typing.caret < s.end)) {
    // Every opening is tried (a span that didn't close at the caret may hold the opening
    // of the one that does), and only one closing there is kept.
    const loose = new RegExp(typing.re.source, "g");
    while ((m = loose.exec(text)) !== null) {
      loose.lastIndex = m.index + 1;
      const start = from + m.index;
      const end = start + m[0].length;
      if (end - mark !== typing.caret || inCode(start) || inCode(end - mark) || out.some((s) => s.start < end && start < s.end)) continue;
      out.push({ start, end });
      out.sort((a, b) => a.start - b.start);
      break;
    }
  }
  return out;
}

/** `typedTo` — where the caret stands after the user's last typing, or -1 (see inlinePlugin). */
function buildInlineDecorations(view: EditorView, typedTo = -1): DecorationSet {
  const marks: Range<Decoration>[] = [];
  const replaces: Range<Decoration>[] = [];
  // Where a highlight's or strike's closing marker starts: a bare address inside ends there.
  const urlStops: number[] = [];
  const { state } = view;
  // Marks open around the caret, not the selection's head (revealHold.ts); -1: nowhere.
  const reveal = revealPos(state);
  const cursorLine = reveal >= 0 ? state.doc.lineAt(reveal).number : -1;
  const fmBlockEnd = getFmBlockEnd(state);
  // Char ranges of tables currently rendered as a widget — skip inline decorations
  // inside them so they don't overlap the block replace (which would throw / double up).
  const tableRanges = renderedTableRanges(state);
  // Parse down to the bottom of the screen first (a bounded slice): a note opened at a
  // remembered caret far down is otherwise decorated from a tree that stops above it.
  const visibleTo = view.visibleRanges.length ? view.visibleRanges[view.visibleRanges.length - 1].to : 0;
  const tree = ensureSyntaxTree(state, visibleTo, 25) ?? syntaxTree(state);

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        const type = node.type.name;
        if (tableRanges.some((r) => node.from >= r.from && node.from < r.to)) return false;
        const onCursorLine = state.doc.lineAt(node.from).number === cursorLine;
        // Links/images stay collapsed unless the caret is strictly INSIDE the markup —
        // a caret on the same line (or right next to the edges) must not expand them.
        const cursorPos = reveal;
        const cursorInside = cursorPos > node.from && cursorPos < node.to;

        // Inline image: replace ![alt|width](src) with image widget
        if (type === "Image") {
          if (!cursorInside) {
            // The parts as the grammar found them: a regex over the text missed a
            // destination with brackets in it ("image(1).png", valid CommonMark) and
            // took a "title" after it for part of the file name.
            const urlNode = node.node.getChild("URL");
            const altEnd = node.node.getChildren("LinkMark").find((c) => state.doc.sliceString(c.from, c.to) === "]");
            if (urlNode && altEnd && state.doc.sliceString(node.from, node.from + 2) === "![") {
              const altFull = state.doc.sliceString(node.from + 2, altEnd.from);
              const parts = altFull.split("|");
              const alt = parts[0];
              const widthStr = parts[1];
              const width = widthStr ? parseInt(widthStr) : null;
              const src = state.doc.sliceString(urlNode.from, urlNode.to);
              const file = imageFileRef(src);
              if (!/^(https?:\/\/|data:)/i.test(file)) {
                replaces.push(
                  Decoration.replace({ widget: new ImageWidget(alt, width && !isNaN(width) ? width : null, src, node.from, node.to) })
                    .range(node.from, node.to)
                );
              }
            }
          }
          return false; // skip Image children regardless
        }

        // Web links [word](https://…) belong to webLinkPlugin (atomic, never revealed).
        if (type === "Link" && parseWebLink(state.doc.sliceString(node.from, node.to))) return false;

        // Alias support: if the caret isn't inside, replace [title](url) with just title
        if (!cursorInside && (type === "Link" || type === "ReferenceLink")) {
          const fullText = state.doc.sliceString(node.from, node.to);
          const match = fullText.match(/^\[(.*?)\]\((.*?)\)$/);
          if (match) {
            const title = match[1];
            const url = match[2];
            replaces.push(Decoration.replace({ 
              widget: new LinkWidget(title || url, url) 
            }).range(node.from, node.to));
            return false;
          }
        }
        
        if (type === "ATXHeading1") {
          marks.push(Decoration.mark({ class: "cm-live-h1" }).range(node.from, node.to));
        } else if (type === "ATXHeading2") {
          marks.push(Decoration.mark({ class: "cm-live-h2" }).range(node.from, node.to));
        } else if (type === "ATXHeading3") {
          marks.push(Decoration.mark({ class: "cm-live-h3" }).range(node.from, node.to));
        } else if (type === "ATXHeading4" || type === "ATXHeading5" || type === "ATXHeading6") {
          // Their "#### " is hidden like any heading's: unstyled, they read as body text.
          marks.push(Decoration.mark({ class: `cm-live-h${type.slice(-1)}` }).range(node.from, node.to));
        } else if (type === "SetextHeading1" || type === "SetextHeading2") {
          // Text over a line of === or --- is a heading (a --- right under a paragraph is
          // no rule). The underline is hidden below, so the text has to look like one — it
          // read as a plain line over an empty one. Not while the caret is on the underline:
          // "- " typed to start a list right under a paragraph is one for a moment, and the
          // line above flashed up into a heading. The frontmatter's closing --- makes one
          // of its lines too: that block is hidden whole.
          const underline = node.node.getChild("HeaderMark");
          const underlineLine = underline ? state.doc.lineAt(underline.from) : null;
          const textTo = underlineLine ? underlineLine.from - 1 : node.to;
          if (textTo > node.from && underlineLine?.number !== cursorLine && !(fmBlockEnd > 0 && node.from < fmBlockEnd)) {
            marks.push(Decoration.mark({ class: type === "SetextHeading1" ? "cm-live-h1" : "cm-live-h2" }).range(node.from, textTo));
          }
        } else if (type === "StrongEmphasis") {
          marks.push(Decoration.mark({ class: "cm-live-bold" }).range(node.from, node.to));
        } else if (type === "Emphasis") {
          marks.push(Decoration.mark({ class: "cm-live-italic" }).range(node.from, node.to));
        } else if (type === "InlineCode") {
          // Pill the inner text — but only while the caret is outside. Editing inside
          // shows the raw `code`, like every other marker in the editor: with the pill
          // still drawn, the revealed backticks hung outside its padding as strays and
          // the caret's own position drifted around the pill's box.
          const first = node.node.firstChild;
          const last = node.node.lastChild;
          const innerFrom = first?.name === "CodeMark" ? first.to : node.from;
          const innerTo = last?.name === "CodeMark" ? last.from : node.to;
          if (innerTo > innerFrom && !cursorInside) {
            marks.push(Decoration.mark({ class: "cm-live-code" }).range(innerFrom, innerTo));
            // Copy affordance: side -1 keeps it right after the pill and before the
            // concealed closing backtick, so CSS can reach it as `:hover +` sibling
            // (or as a descendant, if CM6 tucks it inside the mark span).
            marks.push(
              Decoration.widget({ widget: new InlineCodeCopyWidget(state.doc.sliceString(innerFrom, innerTo)), side: -1 })
                .range(innerTo),
            );
          }
        } else if (type === "URL" || (type === "Link" && node.node.getChild("URL")) || type === "LinkUrl" || type === "LinkText" || type === "ReferenceLink" || type === "Reference") {
          // A link only with an address. The grammar takes any "[words]" for one — a
          // reference whose definition may come later — and "[" closes itself, so the
          // words typed between brackets lost them and turned blue: a link to nowhere.
          // A bare address is only what the scan below takes for it (findBareUrls): the
          // grammar's autolink runs on into CJK text glued to it ("…/docs了解更多"),
          // which then showed blue after the address's label.
          let to = node.to;
          const parent = node.node.parent?.name;
          if (type === "URL" && parent !== "Link" && parent !== "Image" && parent !== "Autolink") {
            const bare = findBareUrls(state.doc.sliceString(node.from, node.to))[0];
            if (bare && bare.index === 0 && bare.url.length > 0) to = node.from + bare.url.length;
          }
          marks.push(Decoration.mark({
            class: "cm-live-link",
            attributes: { style: "color: #00ccff !important; cursor: pointer !important;" }
          }).range(node.from, to));
        }

        // A rule is its own `---` gone transparent with a line painted over the row
        // (App.css), so showing the dashes for editing changes nothing but a class. A
        // widget in their place was 41px taller than the raw line: the note jumped
        // whenever the caret or a drag's head came onto it.
        if (type === "HorizontalRule" && !(fmBlockEnd > 0 && node.from < fmBlockEnd)) {
          const drawn = !onCursorLine;
          marks.push(Decoration.line({ class: drawn ? "cm-live-hr-row cm-live-hr-drawn" : "cm-live-hr-row" }).range(state.doc.lineAt(node.from).from));
          if (drawn) marks.push(Decoration.mark({ class: "cm-live-hr-text" }).range(node.from, node.to));
        }

        if (!onCursorLine) {
          if (type === "HeaderMark") {
            // skip HeaderMark inside frontmatter — block replace handles hiding it
            if (fmBlockEnd > 0 && node.from < fmBlockEnd) return;
            const lineEnd = state.doc.lineAt(node.from).to;
            const hideTo = Math.min(node.to + 1, lineEnd);
            if (hideTo > node.from) {
              replaces.push(Decoration.replace({ widget: hiddenWidget }).range(node.from, hideTo));
            }
          }
        }
        // Inline marks: hide unless cursor is strictly inside the parent element
        // (not just anywhere on the same line) — prevents line-width jump on click
        // Brackets round words with no address are text and stay in sight (see above).
        const bareBracket = type === "LinkMark" && node.node.parent?.name === "Link" && !node.node.parent.getChild("URL");
        if (!bareBracket && (type === "EmphasisMark" || type === "LinkMark" || type === "CodeMark")) {
          const parent = node.node.parent;
          const cursorInsideParent = parent
            ? cursorPos > parent.from && cursorPos < parent.to
            : onCursorLine;
          if (!cursorInsideParent) {
            replaces.push(Decoration.replace({ widget: hiddenWidget }).range(node.from, node.to));
          }
        }
      },
    });
  }

  // Image embeds ![[name.png]] — resolved by filename against the whole vault, so
  // neither moving the note nor moving the image can break them. Scanned here (not
  // via the syntax tree) because the markdown parser sees `!` + a wiki link.
  // The whole note, not just what's on screen: a picture's decoration carries its height
  // (ImageWidget.estimatedHeight), and dropping it when it scrolls away made CodeMirror
  // forget that height — the note shrank above the viewport and the scroll jumped.
  const { filePath: embedFromPath } = state.field(imageContextField);
  const embedRanges = state.doc.length < 2_000_000 ? [{ from: 0, to: state.doc.length }] : view.visibleRanges;
  for (const { from, to } of embedRanges) {
    const text = state.doc.sliceString(from, to);
    const re = new RegExp(EMBED_RE);
    let m;
    while ((m = re.exec(text)) !== null) {
      const start = from + m.index;
      const end = start + m[0].length;
      const cursorPos = reveal;
      if (cursorPos > start && cursorPos < end) continue; // editing → show raw markup
      // Code is literal: "Use `![[shot.png]]` to embed" showed the picture inside the
      // pill, a ```md sample its pictures (or "not found" marks).
      if (posInCode(state, start) || (fmBlockEnd > 0 && start < fmBlockEnd)) continue;

      const parsed = parseEmbed(m[1] + (m[2] ? `|${m[2]}` : ""));
      if (!parsed) continue;
      const resolved = resolveVaultImage(vaultImagesFor(view), parsed.name, embedFromPath || null);
      if (!resolved) {
        // Not in the vault: the markup stays, to be fixed, but marked as missing — it read
        // as plain text. Only a picture's name: ![[Note]] isn't an embed here.
        if (/\.(png|jpe?g|gif|webp|svg)$/i.test(parsed.name)) {
          marks.push(Decoration.mark({
            class: "cm-embed-missing",
            attributes: { "data-missing": t("not found"), title: t("No picture called “{name}” in the vault", { name: parsed.name }) },
          }).range(start, end));
        }
        continue;
      }
      queueImageSize(view, resolved);
      replaces.push(
        Decoration.replace({
          widget: new ImageWidget(parsed.name, parsed.width, resolved, start, end, parsed.name, !!_imageSizes.get(resolved)),
        }).range(start, end),
      );
    }
  }

  // ==text== highlight conceal — scanning the full text for reliable matching
  const typingAt = (re: RegExp) => typedTo >= 0 ? { caret: typedTo, re } : undefined;
  for (const { from, to } of view.visibleRanges) {
    const text = state.doc.sliceString(from, to);
    // ===red=== first: the yellow rule would take the "==red==" inside it.
    const reds = markedSpans(text, from, RED_RE, (p) => posInCode(state, p), typingAt(RED_TYPING_RE), 3);
    for (const { start, end } of reds) {
      const innerFrom = start + 3;
      const innerTo = end - 3;
      marks.push(Decoration.mark({ class: "cm-live-red" }).range(innerFrom, innerTo));
      urlStops.push(innerTo);
      if (!(reveal > start && reveal < end)) {
        replaces.push(Decoration.replace({ widget: hiddenWidget }).range(start, innerFrom));
        replaces.push(Decoration.replace({ widget: hiddenWidget }).range(innerTo, end));
      }
    }
    for (const { start, end } of markedSpans(text, from, HIGHLIGHT_RE, (p) => posInCode(state, p), typingAt(HIGHLIGHT_TYPING_RE))) {
      if (reds.some((r) => r.start < end && start < r.end)) continue;
      const innerFrom = start + 2;
      const innerTo = end - 2;
      const cursorPos = reveal;
      // Strictly inside, as for bold and italic: a caret just past the closing "==" (a
      // click at the line's end) showed the markers, and the line widened under it.
      const cursorInside = cursorPos > start && cursorPos < end;
      // Highlight the text always (like bold/strikethrough) so it stays styled
      // while typing; hide the == markers only when the cursor isn't inside.
      marks.push(Decoration.mark({ class: "cm-live-highlight" }).range(innerFrom, innerTo));
      urlStops.push(innerTo);
      if (!cursorInside) {
        replaces.push(Decoration.replace({ widget: hiddenWidget }).range(start, innerFrom));
        replaces.push(Decoration.replace({ widget: hiddenWidget }).range(innerTo, end));
      }
    }
  }

  // ~~text~~ strikethrough conceal — same pattern as wiki-links
  for (const { from, to } of view.visibleRanges) {
    const text = state.doc.sliceString(from, to);
    for (const { start, end } of markedSpans(text, from, STRIKE_RE, (p) => posInCode(state, p), typingAt(STRIKE_TYPING_RE))) {
      const innerFrom = start + 2;
      const innerTo = end - 2;
      const cursorPos = reveal;
      const cursorInside = cursorPos > start && cursorPos < end;
      // Strike the text always (like bold/italic) so it shows while typing;
      // hide the ~~ markers only when the cursor isn't inside the span.
      marks.push(Decoration.mark({ class: "cm-live-strikethrough" }).range(innerFrom, innerTo));
      urlStops.push(innerTo);
      if (!cursorInside) {
        replaces.push(Decoration.replace({ widget: hiddenWidget }).range(start, innerFrom));
        replaces.push(Decoration.replace({ widget: hiddenWidget }).range(innerTo, end));
      }
    }
  }

  // ── Bare URLs → shortened link ───────────────────────────────────────────
  // Found by scanning rather than by taking the markdown tree's `URL` node: the
  // tree cuts an address short where its own autolink rules disagree with what a
  // browser would take. `https://user:pass@host/x` is the clear case — the email
  // rule wins and claims only `pass@host`, leaving `https://user:` behind as plain
  // text, i.e. a link that looks broken in half.
  //
  // Everything this must stay out of is already guarded: inside a rendered table
  // (its block replace would collide), inside frontmatter, and inside markup that
  // owns its own URL — a `[text](url)` destination, an `<autolink>`, a code span or
  // a fenced block. Overlapping replaces are dropped wholesale further down, so a
  // miss here degrades to the raw address rather than to a thrown exception.
  for (const { from, to } of view.visibleRanges) {
    const text = state.doc.sliceString(from, to);
    const stops = urlStops.filter((s) => s >= from && s <= to).map((s) => s - from);
    for (const { index, url: raw } of findBareUrls(text, stops)) {
      const start = from + index;
      const end = start + raw.length;
      if (fmBlockEnd > 0 && start < fmBlockEnd) continue;
      if (tableRanges.some((r) => start >= r.from && start < r.to)) continue;
      if (state.doc.sliceString(Math.max(0, start - 1), start) === "<") continue; // <autolink>
      if (urlOwnedByMarkup(state, start)) continue;
      const cursorPos = reveal;
      // Caret inside → show it raw. Right after it too while it's being typed (the caret
      // always sits at its end then): the label hid the path and its typos, and an IME
      // composition glued to it was drawn twice, in the label and as the typed text.
      if (cursorPos > start && (cursorPos < end || (cursorPos === end && typedTo === end))) continue;
      replaces.push(Decoration.replace({ widget: new LinkWidget("", raw, true) }).range(start, end));
    }
  }

  replaces.sort((a, b) => a.from - b.from || b.to - a.to);
  const cleanReplaces: Range<Decoration>[] = [];
  let lastTo = -1;
  for (const d of replaces) {
    if (d.from >= lastTo) { cleanReplaces.push(d); lastTo = d.to; }
  }

  const all = [...marks, ...cleanReplaces].sort((a, b) =>
    a.from !== b.from ? a.from - b.from : b.to - a.to
  );
  return Decoration.set(all, true);
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    /** The caret after the user's last typing, until it moves (-1: none). A rebuild for
     *  another reason — the parse catching up a moment later — mustn't fold the address
     *  being typed into its label. */
    typedTo = -1;
    constructor(view: EditorView) {
      this.decorations = buildInlineDecorations(view);
      markDrawn(this, view);
    }
    update(update: ViewUpdate) {
      const sel = update.state.selection.main;
      // Selecting alone redraws nothing: only the reveal moving does (revealHold.ts).
      const moved = revealMoved(update);
      if (update.docChanged) this.typedTo = sel.empty && update.transactions.some((tr) => tr.isUserEvent("input")) ? sel.head : -1;
      else if (moved && revealPos(update.state) !== this.typedTo) this.typedTo = -1;
      // The vault image index arrives asynchronously (App scans the vault after
      // mount), so an already-built decoration set can hold embeds that resolved to
      // nothing. Without this the embed stays raw text until the user happens to
      // type something.
      const indexChanged = update.transactions.some((tr) =>
        tr.effects.some((e) => e.is(vaultImagesEffect)));
      // The markdown tree is parsed in slices: right after a note opens — scrolled down
      // to its remembered caret — it may not reach the screen yet, and everything below
      // the parsed part came out raw. It stayed raw after the parse caught up, until a
      // click or a scroll happened to rebuild, so redo the decorations when the tree grows.
      const treeChanged = syntaxTree(update.startState) !== syntaxTree(update.state);
      if (update.docChanged || moved || viewportMoved(this, update) || indexChanged || treeChanged) {
        this.decorations = buildInlineDecorations(update.view, this.typedTo);
        markDrawn(this, update.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

// ── Checkbox (task list) decorations ─────────────────────────────────────

// ── @⏰ alarm block ────────────────────────────────────────────────────────
// The token renders as one atomic, read-only block: the caret steps over it and
// backspace removes it whole, so a stray keystroke can never leave a half-eaten
// "@⏰[2026-08-2". Everything about the alarm is edited in the modal, opened by
// the block's gear button.

const _alarmEditRegistry = new WeakMap<EditorView, (from: number, to: number, spec: AlarmSpec, raw: string) => void>();

/** App hands the editor a callback that opens the alarm modal for one token. */
export function registerAlarmEdit(
  view: EditorView,
  fn: (from: number, to: number, spec: AlarmSpec, raw: string) => void,
): void {
  _alarmEditRegistry.set(view, fn);
}

/** Where a chip's token is now: read from its DOM when it's used, not captured when it was
 *  drawn. Chips (alarms, page and block links, web links) are told apart by what they show,
 *  so typing above a page of them redraws none — and one drawn at another spot may stand
 *  for this one. */
function chipRange(view: EditorView, el: HTMLElement, len: number): { from: number; to: number } {
  const from = view.posAtDOM(el);
  return { from, to: from + len };
}

class AlarmWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly spec: AlarmSpec,
    /** The exact token text — the modal checks it still sits there before writing. */
    readonly raw: string,
  ) { super(); }

  // The token's text, not only its label: "every day 09:00" reads the same at 15 and at 60
  // minutes, and the chip kept for the old token handed the modal its old duration and
  // text — the next Save found the note "changed" and wrote nothing.
  eq(other: AlarmWidget): boolean {
    return other.raw === this.raw && other.label === this.label;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-chip-block cm-alarm-block";

    const label = document.createElement("span");
    label.className = "cm-chip-label";
    label.textContent = t("ALARM");
    wrap.appendChild(label);

    const when = document.createElement("span");
    when.className = "cm-chip-text";
    when.textContent = this.label;
    wrap.appendChild(when);

    const gear = document.createElement("button");
    gear.className = "cm-chip-btn";
    gear.title = t("Alarm settings");
    gear.textContent = "⚙";
    const open = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      const { from, to } = chipRange(view, wrap, this.raw.length);
      _alarmEditRegistry.get(view)?.(from, to, this.spec, this.raw);
    };
    gear.addEventListener("mousedown", open);
    // The whole block opens the editor too — the gear is the affordance, not a target
    // the user should have to hit.
    wrap.addEventListener("dblclick", open);
    wrap.appendChild(gear);
    return wrap;
  }

  ignoreEvent(): boolean { return true; }
}

function buildAlarmDecos(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const now = new Date();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    for (const tok of findAlarmTokens(text, now)) {
      const start = from + tok.index;
      const end = start + tok.raw.length;
      const time = nextOccurrence(tok.spec, now.getTime() - CATCH_UP_MS) ?? new Date(`${tok.spec.date}T${tok.spec.time}`).getTime();
      ranges.push(
        Decoration.replace({
          widget: new AlarmWidget(alarmChipLabel(tok.spec, time, now), tok.spec, tok.raw),
        }).range(start, end)
      );
    }
  }
  return Decoration.set(ranges, true);
}

/** The day turned while the note stood open: its chips are redrawn. */
const alarmDayEffect = StateEffect.define<null>();

const alarmPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    // "today 09:00" / "tomorrow 09:00" go by the day: in a note left open overnight
    // tomorrow's alarm still read "tomorrow". The day is checked every minute and when
    // the window comes back (a timer sleeps with the laptop).
    day = new Date().toDateString();
    readonly checkDay: () => void;
    readonly timer: ReturnType<typeof setInterval>;
    constructor(view: EditorView) {
      this.decorations = buildAlarmDecos(view);
      markDrawn(this, view);
      this.checkDay = () => {
        const day = new Date().toDateString();
        if (day === this.day) return;
        this.day = day;
        if (this.decorations.size) view.dispatch({ effects: alarmDayEffect.of(null) });
      };
      this.timer = setInterval(this.checkDay, 60_000);
      window.addEventListener("focus", this.checkDay);
    }
    update(u: ViewUpdate) {
      const dayTurned = u.transactions.some((tr) => tr.effects.some((e) => e.is(alarmDayEffect)));
      if (u.docChanged || viewportMoved(this, u) || dayTurned) { this.decorations = buildAlarmDecos(u.view); markDrawn(this, u.view); }
    }
    destroy() {
      clearInterval(this.timer);
      window.removeEventListener("focus", this.checkDay);
    }
  },
  {
    decorations: (v) => v.decorations,
    // Atomic: arrows, selection and backspace treat the block as a single character.
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
  }
);

// ── Page links: [[Name]] shown as a button ──────────────────────────────────
// The file keeps plain [[Name]] (Obsidian-compatible, renames repoint it); the editor
// shows an atomic block in the alarm's shape: the page name + ✎. A click opens the page
// (⌘/Ctrl-click beside), ✎ picks another page. A link to a note that isn't there is
// faded, and a click makes the note (as Obsidian does). Links come from the "Link to
// page" tool or from typing [[ (EditorPane's completion).

/** How a page link opens — the sidebar's clicks: plain = this tab, ⌘/Ctrl or middle = new tab, ⇧⌘/⇧Ctrl = split. */
export type PageOpenMode = "here" | "tab" | "split";
const _pageLinkNavRegistry = new WeakMap<EditorView, (target: string, mode: PageOpenMode, phrase?: string) => void>();
export function registerPageLinkNav(view: EditorView, fn: (target: string, mode: PageOpenMode, phrase?: string) => void): void {
  _pageLinkNavRegistry.set(view, fn);
}

/** Whether a note answers to a link's name — EditorPane reads the vault for it. */
const _pageLinkExistsRegistry = new WeakMap<EditorView, (note: string) => boolean>();
export function registerPageLinkExists(view: EditorView, fn: (note: string) => boolean): void {
  _pageLinkExistsRegistry.set(view, fn);
}

// A link to one of these is to a file, not a note: never made on a click…
const NOT_A_NOTE_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif|heic|pdf|base|habits|canvas|mp3|m4a|wav|mp4|mov|zip)$/i;

/** Whether `note` (a link's note part) names a note — something a click could create. */
export function isNoteTarget(note: string): boolean {
  return note.trim() !== "" && !NOT_A_NOTE_RE.test(note.trim());
}

// …of these the app opens itself (the picture and PDF preview), so it can tell one is gone.
const PREVIEW_FILE_RE = /\.(png|jpe?g|gif|webp|svg|pdf)$/i;

/** A link to a note that isn't there (yet): shown faded, made on a click (as in Obsidian).
 *  A picture or a PDF that isn't in the vault is faded too, though nothing makes it. */
function pageLinkMissing(view: EditorView, target: string): boolean {
  const { note } = splitLinkTarget(target);
  if (!isNoteTarget(note) && !PREVIEW_FILE_RE.test(note.trim())) return false;
  const exists = _pageLinkExistsRegistry.get(view);
  // [[C# tips]] (in a table cell too): the note "C# tips", when there's no "C" (below).
  return exists ? !exists(note) && !(target.includes("#") && exists(target)) : false;
}

/** [[C# tips]] when no note "C" is there but one named "C# tips" is (made outside the app):
 *  a link to that note, as a click opens it (EditorPane) — drawn as the heading "tips" of a
 *  "C", it read "tips →" and its hint "This spot is gone". A block link (#^) is never one:
 *  no vault lookups for the links the app writes. */
function namedWithHash(view: EditorView, target: string): boolean {
  const { note, block } = splitLinkTarget(target);
  const exists = _pageLinkExistsRegistry.get(view);
  return !!note && block === undefined && !!exists && !exists(note) && exists(target);
}

const _pageLinkEditRegistry = new WeakMap<EditorView, (from: number, to: number) => void>();
export function registerPageLinkEdit(view: EditorView, fn: (from: number, to: number) => void): void {
  _pageLinkEditRegistry.set(view, fn);
}

export interface PageLinkToken { index: number; raw: string; target: string; label: string; phrase?: string }

/** `[[target]]` / `[[target|label]]` in `text`; `![[…]]` embeds are not links. A block
 *  link's phrase comment glued to it (`[[N#^id|x]]%%phrase%%`, blockLinks.ts) is part of
 *  the token. Pure — see tests. */
export function findPageLinks(text: string): PageLinkToken[] {
  const out: PageLinkToken[] = [];
  const re = /\[\[([^[\]\n]+?)\]\](?:%%([^%\n]+)%%)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > 0 && text[m.index - 1] === "!") continue;
    // `\|` too: the alias pipe comes escaped from tables, and Obsidian reads it anywhere.
    const [target, alias] = m[1].split(/\\?\|/);
    const t = target.trim();
    if (!t) continue;
    // Only a link into a note carries a phrase; after a page link it's just a comment.
    const hasPhrase = m[2] !== undefined && t.includes("#");
    const raw = hasPhrase ? m[0] : `[[${m[1]}]]`;
    if (!hasPhrase) re.lastIndex = m.index + raw.length;
    out.push({
      index: m.index, raw, target: t, label: (alias ?? "").trim() || t.split("/").pop()!,
      ...(hasPhrase ? { phrase: m[2].trim() } : {}),
    });
  }
  return out;
}

class PageLinkWidget extends WidgetType {
  /** `len` — the token's length; where it is comes from the DOM (chipRange). */
  constructor(readonly target: string, readonly label: string, readonly len: number, readonly missing: boolean) { super(); }

  eq(other: PageLinkWidget): boolean {
    return other.target === this.target && other.label === this.label && other.len === this.len
      && other.missing === this.missing;
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap: HTMLElement = buildPageChip(view, this.target, this.label, () => {
      const { from, to } = chipRange(view, wrap, this.len);
      _pageLinkEditRegistry.get(view)?.(from, to);
    }, this.missing);
    linkMenuOn(wrap, view, () => {
      const { from, to } = chipRange(view, wrap, this.len);
      return { kind: "page", from, to, raw: view.state.sliceDoc(from, to), url: this.target };
    });
    return wrap;
  }

  ignoreEvent(): boolean { return true; }
}

/** The page button: `[[target]]` as a chip that opens the note — here, or with ⌘ in a new
 *  tab, ⌘⇧ a split, the middle button a new tab. `onEdit` backs its ✎ (point it at another
 *  page). The same button in the text (PageLinkWidget) and in table cells. No "PAGE" tag
 *  in front of the name: the button itself says it's a link. */
function buildPageChip(view: EditorView, target: string, label: string, onEdit: () => void, missing = pageLinkMissing(view, target)): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "cm-chip-block cm-page-block" + (missing ? " cm-page-block--missing" : "");
  wrap.title = missing && !isNoteTarget(splitLinkTarget(target).note)
    ? t("“{target}” isn't in the vault", { target })
    : missing
    ? t("“{target}” doesn't exist yet — a click creates it · ⌘/Ctrl-click: in a new tab · ⇧⌘/⇧Ctrl-click: in a split", { target })
    : t("Open “{target}” · ⌘/Ctrl-click: new tab · ⇧⌘/⇧Ctrl-click: split", { target });

  const name = document.createElement("span");
  name.className = "cm-chip-text";
  name.textContent = label;
  wrap.appendChild(name);

  const edit = document.createElement("button");
  edit.className = "cm-chip-btn";
  edit.title = t("Link to another page");
  edit.textContent = "✎";
  edit.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // A right press is the menu's (isSecondaryPress): the page picker opened beside it on
    // a Mac, and on Windows took the focus before the late contextmenu came.
    if (isSecondaryPress(e)) return;
    onEdit();
  });
  wrap.appendChild(edit);

  // No caret placement (or middle-button autoscroll) on press; the release opens the page.
  wrap.addEventListener("mousedown", (e) => { if (e.button === 0 || e.button === 1) e.preventDefault(); });
  wrap.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest(".cm-chip-btn")) return;
    e.preventDefault();
    const mod = e.metaKey || e.ctrlKey;
    const mode: PageOpenMode = mod && e.shiftKey ? "split" : mod ? "tab" : "here";
    _pageLinkNavRegistry.get(view)?.(target, mode);
  });
  wrap.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    _pageLinkNavRegistry.get(view)?.(target, "tab");
  });
  return wrap;
}

/** ✎ on a page button inside a cell: find that link in the row's line — within its cell,
 *  the same count of identical links before it — and hand its range to the page picker. */
function editCellPageLink(view: EditorView, chip: HTMLElement, raw: string): void {
  const cell = chip.closest<HTMLElement>("td, th");
  const row = parseInt(cell?.dataset.row ?? "", 10);
  const col = parseInt(cell?.dataset.col ?? "", 10);
  if (!cell || isNaN(row) || isNaN(col)) return;
  const nth = Array.from(cell.querySelectorAll<HTMLElement>(".cm-page-block")).filter((c) => c.dataset.raw === raw).indexOf(chip);
  const table = afterOpenCell(view, cell.closest<HTMLTableElement>("table"));
  if (!table || nth < 0) return;
  const { headerNo } = tableGeom(view, table);
  const line = view.state.doc.line(headerNo + row);
  const span = cellSpans(line.text)[col];
  if (!span) return;
  let at = span.from - 1;
  for (let k = 0; k <= nth; k++) {
    at = line.text.indexOf(raw, at + 1);
    if (at < 0 || at + raw.length > span.to) return;
  }
  _pageLinkEditRegistry.get(view)?.(line.from + at, line.from + at + raw.length);
}

function buildPageLinkDecos(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  let docText: string | null = null; // read once, and only for a link into this note
  const doc = () => docText ??= view.state.doc.toString();
  for (const { from, to } of view.visibleRanges) {
    // Code is literal: `[[x]]` in backticks or a code block stays text. The markdown
    // grammar has no page links, so the tree is only asked where the code is.
    const code: { from: number; to: number }[] = [];
    syntaxTree(view.state).iterate({
      from, to,
      enter: (node) => {
        if (node.name === "InlineCode" || node.name === "FencedCode" || node.name === "CodeBlock") {
          code.push({ from: node.from, to: node.to });
          return false;
        }
      },
    });
    for (const tok of findPageLinks(view.state.doc.sliceString(from, to))) {
      const start = from + tok.index;
      const end = start + tok.raw.length;
      if (code.some((c) => start < c.to && end > c.from)) continue;
      const widget = tok.target.includes("#") && !namedWithHash(view, tok.target)
        ? new BlockLinkWidget(tok.target, tok.raw.includes("|") ? tok.label : "", tok.phrase ?? "", tok.raw.length, spotArrow(tok.target, start, doc))
        : new PageLinkWidget(tok.target, tok.label, tok.raw.length, pageLinkMissing(view, tok.target));
      ranges.push(Decoration.replace({ widget }).range(start, end));
    }
  }
  return Decoration.set(ranges, true);
}

// ── Block links: [[Note#^id|word]] as a word in the sentence ─────────────────
// Not a button: it reads as part of the text (link colour) with a small arrow saying
// where it goes — ↑/↓ to a spot in this note, → to another note. Hover shows the start
// of the target; a click goes there and flashes it (another note opens in a new tab;
// ⌘/Ctrl-click: this tab, ⇧⌘/⇧Ctrl-click: split). See blockLinks.ts for the format.

/** The start of the spot a link points at, for its hover hint — App reads other notes. */
const _blockPreviewRegistry = new WeakMap<EditorView, (target: string) => string | null>();
export function registerBlockPreview(view: EditorView, fn: (target: string) => string | null): void {
  _blockPreviewRegistry.set(view, fn);
}

/** A block link's arrow: → into another note; ↑/↓ to its spot in this one (`at` — the
 *  link's position), "?" when that spot is gone. Worked out with every redraw, not once
 *  when the link was drawn: deleting the target's mark below the link left ↓ until
 *  something above the link changed. Pure — see blockLinks.test.ts. */
export function spotArrow(target: string, at: number, doc: () => string): "→" | "↑" | "↓" | "?" {
  const spot = splitLinkTarget(target);
  if (spot.note) return "→";
  const block = spot.block ? findBlock(doc(), spot.block) : spot.heading ? findHeading(doc(), spot.heading) : null;
  return block ? (block.from < at ? "↑" : "↓") : "?";
}

class BlockLinkWidget extends WidgetType {
  /** `len` — the token's length; where it is comes from the DOM (chipRange). */
  constructor(readonly target: string, readonly label: string, readonly phrase: string, readonly len: number, readonly arrow: string) { super(); }

  eq(other: BlockLinkWidget): boolean {
    return other.target === this.target && other.label === this.label && other.phrase === this.phrase
      && other.len === this.len && other.arrow === this.arrow;
  }

  toDOM(view: EditorView): HTMLElement {
    const spot = splitLinkTarget(this.target);
    const el = document.createElement("span");
    el.className = "cm-spot-ref" + (this.arrow === "?" ? " cm-spot-ref--broken" : "");
    const text = document.createElement("span");
    text.className = "cm-spot-ref-text";
    text.textContent = this.label || spot.heading || spot.note || t("link");
    el.appendChild(text);

    const arrow = document.createElement("span");
    arrow.className = "cm-spot-ref-arrow";
    arrow.textContent = this.arrow;
    el.appendChild(arrow);

    // The hint is read when the pointer arrives, so it is never older than the target.
    el.addEventListener("mouseenter", () => {
      const preview = _blockPreviewRegistry.get(view)?.(this.target);
      const where = spot.note ? `${spot.note} · ` : "";
      el.title = preview ? `${where}${preview}` : t("This spot is gone — its block was deleted or moved out");
    });
    el.addEventListener("mousedown", (e) => { if (e.button === 0 || e.button === 1) e.preventDefault(); });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      const mod = e.metaKey || e.ctrlKey;
      const mode: PageOpenMode = mod && e.shiftKey ? "split" : mod ? "here" : "tab";
      _pageLinkNavRegistry.get(view)?.(this.target, mode, this.phrase || undefined);
    });
    el.addEventListener("auxclick", (e) => {
      if (e.button !== 1) return;
      e.preventDefault();
      _pageLinkNavRegistry.get(view)?.(this.target, "tab", this.phrase || undefined);
    });
    linkMenuOn(el, view, () => {
      const { from, to } = chipRange(view, el, this.len);
      return { kind: "block", from, to, raw: view.state.sliceDoc(from, to), url: this.target };
    });
    return el;
  }

  ignoreEvent(): boolean { return true; }
}

// ── Block marks: the " ^id" at the end of a linked block ─────────────────────
// Kept out of sight: the line reads as plain text, and only hovering it shows a faint
// 🔗 where the mark is — a click lists the links that point here. The mark is atomic,
// the caret at the end of the line stands in front of it, and typing, deleting and
// selecting there act on the text, not the mark, so writing on never breaks a link.

const _anchorClickRegistry = new WeakMap<EditorView, (id: string, x: number, y: number) => void>();
export function registerAnchorClick(view: EditorView, fn: (id: string, x: number, y: number) => void): void {
  _anchorClickRegistry.set(view, fn);
}

class BlockAnchorWidget extends WidgetType {
  constructor(readonly id: string) { super(); }
  eq(other: BlockAnchorWidget): boolean { return other.id === this.id; }

  toDOM(view: EditorView): HTMLElement {
    // No width of its own: the caret on either side of the mark sits right after the text.
    const el = document.createElement("span");
    el.className = "cm-block-anchor";
    const icon = document.createElement("span");
    icon.className = "cm-block-anchor-icon";
    icon.textContent = "🔗";
    el.appendChild(icon);
    el.title = t("Links point here — click to see them");
    el.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      _anchorClickRegistry.get(view)?.(this.id, e.clientX, e.clientY);
    });
    return el;
  }

  ignoreEvent(): boolean { return true; }
}

/** The mark on the line at `pos`, as document positions, or null. Tables and code don't count. */
function anchorOnLine(state: EditorState, pos: number): { from: number; to: number; id: string } | null {
  const line = state.doc.lineAt(pos);
  if (/^\s*\|/.test(line.text)) return null;
  const a = anchorInLine(line.text);
  if (!a) return null;
  const node = syntaxTree(state).resolveInner(line.from + a.from, 1);
  for (let n: typeof node | null = node; n; n = n.parent) {
    if (n.name === "FencedCode" || n.name === "CodeBlock" || n.name === "InlineCode") return null;
  }
  return { from: line.from + a.from, to: line.from + a.to, id: a.id };
}

/** What is about to happen to the caret on a marked line (headsAroundMarks). */
export type MarkStep = "put" | "delete" | "type" | "back" | "forward";

/** Heads of `sel` moved to the right side of a mark (null: none to move). "put" — a caret
 *  the user put down right after a mark (End, ⌘→, a click past the end, ↓ into a short
 *  line) goes in front of it, where it shows. Before a key: "delete" (Backspace), "type"
 *  (an IME's first key) and "back" (←, ⇧← with `extend`) put a head right after a mark in
 *  front of it, so ⌥⌫ / Ctrl+⌫ deletes a word, Backspace a whole emoji and ← moves visibly,
 *  as on a line without one; "forward" (→, ⇧→) puts a head in front of a mark behind it, so
 *  → reaches the next line in one press. A selection running from inside the line to
 *  behind its mark (⇧End, a drag past the line's end) ends in front of it for "delete" and
 *  "type": an IME's composition replaced the mark with the text (no filter acts on one),
 *  and ⌫ after ⇧End at the line's end — the mark alone selected — deleted just the mark.
 *  Other selections stay as they are (⌘A ⌫ takes the mark too). On a line holding only
 *  its mark the caret stands at the line's start: Backspace there takes the line, mark and
 *  all, unless the line above is its own paragraph's (strandedMarks). Pure — see
 *  blockMarkKeys.test.ts. */
export function headsAroundMarks(state: EditorState, sel: EditorSelection, step: MarkStep, extend = false): EditorSelection | null {
  const { doc } = state;
  const fwd = step === "forward";
  let moved = false;
  const ranges = sel.ranges.map((r) => {
    if (!r.empty && (step === "delete" || step === "type")) {
      const a = r.to === doc.lineAt(r.to).to ? anchorOnLine(state, r.to) : null;
      if (!a || r.to !== a.to || r.from > a.from || r.from <= doc.lineAt(a.from).from) return r;
      moved = true;
      return r.head === r.to ? EditorSelection.range(r.anchor, a.from, r.goalColumn) : EditorSelection.range(a.from, r.head, r.goalColumn);
    }
    if (!r.empty && !((step === "back" || fwd) && extend)) return r;
    if (!fwd && r.head !== doc.lineAt(r.head).to) return r; // a mark ends its line: cheap test first
    const a = anchorOnLine(state, r.head);
    if (!a) return r;
    const line = doc.lineAt(a.from);
    if (fwd ? r.head !== a.from || line.number >= doc.lines : r.head !== a.to) return r;
    moved = true;
    const head = fwd ? a.to : a.from;
    // ⇧→ from in front of the mark: the selection starts there, not behind the mark.
    return r.empty && !(fwd && extend) ? EditorSelection.cursor(head, r.assoc, r.bidiLevel ?? undefined, r.goalColumn) : EditorSelection.range(r.anchor, head, r.goalColumn);
  });
  return moved ? EditorSelection.create(ranges, sel.mainIndex) : null;
}

/** A caret the user puts right after a mark stands in front of it (headsAroundMarks). Left
 *  there, whatever came next went behind the invisible mark: ⌥⌫ / Ctrl+⌫ deleted just the
 *  mark (the links to the block broke, and nothing on screen changed), a paste or ⌘B landed
 *  behind it (no mark any more), ← moved over nothing. It runs last (filters run from the
 *  last registered to the first): the task and table caret filters registered before it
 *  put ← from a task's text behind the mark of the task above. */
const caretBeforeMark = Prec.highest(EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select")) return tr;
  const sel = headsAroundMarks(tr.startState, tr.selection, "put");
  return sel ? [tr, { selection: sel, sequential: true }] : tr;
}));

/** What a typed or deleted change takes from the end of a marked line, it takes in front
 *  of the mark: typing over ⇧End's selection, or one dragged past the line's end, used to
 *  replace the invisible mark with it. The mark goes back at the end of the change's first
 *  line: Enter over ⇧End's selection put it alone on the new line, which then took the
 *  links. Only a change over all of the line's text takes the mark too (the block's text
 *  is gone), as does Find's replace of exactly the mark by nothing. A cut is left alone:
 *  the clipboard holds the mark, and a paste back doubled it. A change bringing the mark
 *  along isn't given a second one; one wrapping it (⌘B over ⇧End: "**bar ^id**") has it
 *  moved to the line's end. Changes in the new document. Pure — see blockMarkKeys.test.ts. */
export function keptMarks(tr: Transaction): { from: number; to?: number; insert?: string }[] {
  const keep: { from: number; to?: number; insert?: string }[] = [];
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete")) || tr.isUserEvent("input.type.compose") || tr.isUserEvent("delete.cut")) return keep;
  const { startState } = tr;
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (fromA === toA) return;
    const line = startState.doc.lineAt(toA);
    if (toA !== line.to || fromA <= line.from) return;
    const a = anchorOnLine(startState, toA);
    // A replace (Find) of exactly the mark by nothing. Not Delete over the hidden mark alone
    // (End, ⇧End): it showed no change and broke the links.
    if (!a || fromA > a.from || (fromA === a.from && !inserted.length && tr.isUserEvent("input.replace"))) return;
    const end = inserted.lines > 1 ? inserted.line(1).length : inserted.length;
    const text = inserted.toString();
    const own = new RegExp(`[ \\t]\\^${a.id}(?![\\w-])`).exec(text);
    if (!own) keep.push({ from: fromB + end, insert: startState.sliceDoc(a.from, a.to) });
    else if (own.index < end && /\S/.test(text.slice(own.index + own[0].length, end))) {
      keep.push({ from: fromB + own.index, to: fromB + own.index + own[0].length }, { from: fromB + end, insert: own[0] });
    }
  });
  return keep;
}

/** Marks a delete would glue, with no text of their own, onto a line outside their block:
 *  ⌘⌫ (or ⌫ letter by letter) empties a marked line, and the next ⌫ — or Delete at the end
 *  of the line above — joined the bare mark onto the paragraph above; every link to the
 *  deleted block quietly pointed at that one. A line holding only " ^id" reads as text, so
 *  one below a blank line already joined the paragraph over it once the blank line went.
 *  The mark goes with its line — unless the delete starts inside its own block (the line
 *  above is the same paragraph's): the block is still there, and the mark ends that line.
 *  Not a cut: a paste back puts the text in front of the mark again. Ranges in the new
 *  document. Pure — see blockMarkKeys.test.ts. */
export function strandedMarks(tr: Transaction): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  if (!tr.docChanged || !tr.isUserEvent("delete") || tr.isUserEvent("delete.cut")) return out;
  const { startState } = tr;
  const { doc } = startState;
  let text: string | undefined;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (inserted.length || fromA >= doc.lineAt(toA).from) return; // no line break taken out
    const a = anchorOnLine(startState, toA);
    if (!a || toA > a.from || doc.sliceString(toA, a.from).trim()) return;
    // Rare (a delete joining a text-less marked line): reading the whole note is fine here.
    const block = blockAt(text ??= doc.toString(), a.from);
    if (!block || fromA >= block.from) return;
    out.push({ from: tr.changes.mapPos(a.from, 1), to: tr.changes.mapPos(a.to, -1) });
  });
  return out;
}

/** What an edit puts right behind a mark — ⌫ at the start of the line below (the mirror of
 *  Delete in front of it, deleteOverAnchor), closeBrackets or a quote wrapping ⇧End's
 *  selection (its ")" goes in at the line's end), a paste at a caret the app left there —
 *  goes in front of it: the mark moves to the end of the line. Glued behind it, the text
 *  read as part of the id ("^abc12next"): it vanished into the hidden mark and the links
 *  broke, or the mark showed as raw text. A delete joining the next line onto a line
 *  holding nothing but its mark, a block of no text, takes the mark instead: that line
 *  looked empty and is gone, and the mark would have named the joined block. Changes in the
 *  new document. Pure — see blockMarkKeys.test.ts. */
export function gluedBehindMarks(tr: Transaction): { from: number; to?: number; insert?: string }[] {
  const out: { from: number; to?: number; insert?: string }[] = [];
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete")) || tr.isUserEvent("input.type.compose")) return out;
  const { startState } = tr;
  const { doc } = startState;
  let text: string | undefined;
  tr.changes.iterChanges((fromA, toA, fromB, _toB, inserted) => {
    if (fromA !== doc.lineAt(fromA).to) return; // a mark ends its line: cheap test first
    const a = anchorOnLine(startState, fromA);
    if (!a || fromA !== a.to) return;
    const rest = doc.lineAt(toA);
    const glued = inserted.lines > 1 ? inserted.line(1).text : inserted.toString() + doc.sliceString(toA, rest.to);
    // Enter or a blank line joined: the mark still ends its line. Nothing but a mark: Delete's
    // own join put this line's mark there (deleteOverAnchor).
    if (!/\S/.test(glued) || anchorInLine(glued)?.from === 0) return;
    const mark = { from: tr.changes.mapPos(a.from, 1), to: tr.changes.mapPos(a.to, -1) };
    const block = inserted.length ? null : blockAt(text ??= doc.toString(), a.from);
    if (block && !block.text) { out.push(mark); return; }
    const end = inserted.lines > 1 ? fromB + glued.length : tr.changes.mapPos(rest.to, 1);
    out.push(mark, { from: end, insert: startState.sliceDoc(a.from, a.to) });
  });
  return out;
}
const markKeptOnEdit = EditorState.transactionFilter.of((tr) => {
  const fix = [...keptMarks(tr), ...strandedMarks(tr), ...gluedBehindMarks(tr)];
  return fix.length ? [tr, { changes: fix, sequential: true }] : tr;
});

function buildAnchorDecos(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const { doc } = view.state;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const a = anchorOnLine(view.state, line.from);
      if (a) ranges.push(Decoration.replace({ widget: new BlockAnchorWidget(a.id) }).range(a.from, a.to));
      pos = line.to + 1;
    }
  }
  return Decoration.set(ranges, true);
}

const blockAnchorPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildAnchorDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      if (u.docChanged || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) { this.decorations = buildAnchorDecos(u.view); markDrawn(this, u.view); }
    }
  },
  {
    decorations: (v) => v.decorations,
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
  }
);

/** Typing right after a mark (the caret at the very end of the line) goes in front of it.
 *  Not an IME's composition: moved in front, its first step left the browser's composition
 *  behind the mark — "に日本" for 日本, a Korean syllable twice. anchorBackspace puts the
 *  caret in front before a composition starts. */
const anchorTypeBefore = EditorView.inputHandler.of((view, from, to, text) => {
  if (from !== to || text.includes("\n") || view.compositionStarted) return false;
  const a = anchorOnLine(view.state, from);
  if (!a || from !== a.to) return false;
  view.dispatch({
    changes: { from: a.from, insert: text },
    selection: { anchor: a.from + text.length },
    userEvent: "input.type",
  });
  return true;
});

/** Enter right in front of a mark — where the caret sits after typing at the end of a
 *  marked line — starts the new line after the mark. The mark used to go down with the
 *  caret (and lose its space): the links to that paragraph or list item then pointed at
 *  the new line, or at nothing. The usual Enter runs once the caret has stepped over. */
const anchorEnter = Prec.highest(keymap.of(["Enter", "Shift-Enter", "Mod-Enter"].map((key) => ({
  key,
  run: (view: EditorView) => {
    const sel = view.state.selection.main;
    if (!sel.empty) return false;
    const a = anchorOnLine(view.state, sel.head);
    if (a && sel.head === a.from) view.dispatch({ selection: { anchor: a.to } });
    return false;
  },
}))));

/** Delete (fn+⌫) at the end of a marked line joins the next line, as it would without the
 *  mark — the mark moves to the end of the joined line. It used to delete the invisible
 *  mark (or glue the next line onto it) and quietly break the links to the block. On a
 *  line holding nothing but its mark — it looks empty — Delete takes that line, as on an
 *  empty line, and the mark with it (it used to go to the end of the next line, and the
 *  links with it) — unless the line is part of a paragraph with text: the block is still
 *  there, so the mark ends the joined line, or the line above when the paragraph ends
 *  here. The hidden mark alone selected (End then ⇧End, ⇧→ at the note's end) is a caret
 *  at the line's end: Delete removed just the mark, with nothing to see. Exported for
 *  blockMarkKeys.test.ts (it reads only state and dispatch). */
export function deleteOverAnchor(view: EditorView): boolean {
  const sel = view.state.selection.main;
  const a = anchorOnLine(view.state, sel.from);
  if (!a || (sel.empty ? sel.head !== a.from && sel.head !== a.to : sel.from !== a.from || sel.to !== a.to)) return false;
  const { doc } = view.state;
  const line = doc.lineAt(a.from);
  if (line.number >= doc.lines) return true; // nothing after it: keep the mark
  const next = doc.line(line.number + 1);
  const bare = !doc.sliceString(line.from, a.from).trim();
  const block = bare ? blockAt(doc.toString(), a.from) : null;
  const mark = view.state.sliceDoc(a.from, a.to);
  const join = { changes: [{ from: a.from, to: next.from, insert: "" }, { from: next.to, insert: mark }], selection: { anchor: a.from } };
  const spec = !bare || (block && block.to > line.to) ? join // its block goes on below
    : block && block.from < line.from ? { changes: { from: line.from - 1, to: a.from }, selection: { anchor: next.from - (a.from - line.from + 1) } }
    : { changes: { from: line.from, to: next.from }, selection: { anchor: line.from } };
  view.dispatch({ ...spec, userEvent: "delete.forward" });
  return true;
}
// Ctrl-D is forward delete on macOS only (elsewhere it selects the next occurrence). The
// word and line forms too (⌥⌦ / Ctrl+Delete, ⌘⌦): at the end of a line they join the next
// one as well, and from in front of the mark they deleted just the mark. So does a Mac's
// ⌃K (to the line's end): from in front of the mark it deleted it, and the mark was put
// back (keptMarks) — a keypress that changed nothing, where ⌃K at a line's end joins the next.
const anchorDelete = Prec.highest(keymap.of([{ key: "Delete", run: deleteOverAnchor }, { mac: "Ctrl-d", run: deleteOverAnchor },
  { key: "Mod-Delete", mac: "Alt-Delete", run: deleteOverAnchor }, { mac: "Mod-Delete", run: deleteOverAnchor },
  { mac: "Ctrl-k", run: deleteOverAnchor }]));

/** Backspace right after a mark deletes the last letter before it, not the mark — as do
 *  ⌥⌫ / Ctrl+⌫, ⇧⌫ and ⌃H, ← and its ⌥ / ⇧ / Ctrl forms, and an IME's first key (keyCode
 *  229, before its composition starts): the head goes in front of the mark first
 *  (headsAroundMarks) and the stock command runs from there, so a flag or a ZWJ family goes
 *  whole. A caret only lands there after the app put it there (caretBeforeMark moves the
 *  user's) — a note reopened at it, an undo. → in front of a mark hops over it first, so
 *  it reaches the next line in one press. ⌘⌫ clears the text in front of the mark — the line
 *  then looks empty, typing on it keeps the links, and ⌫ there takes it with its mark
 *  unless it joins its own paragraph's line (strandedMarks); ⌘← and ⌘→ go to the line's
 *  ends anyway. Also the filters that keep the caret and edits in front of a mark. */
const anchorBackspace: Extension = [caretBeforeMark, markKeptOnEdit, Prec.highest(EditorView.domEventHandlers({
  keydown(e, view) {
    if (e.metaKey) return false;
    const k = e.keyCode, emacs = e.ctrlKey && !e.altKey && navigator.platform.toUpperCase().includes("MAC");
    // An IME's key while its composition runs (Korean ends one syllable and starts the
    // next on the same key) moves nothing: the caret already stands in front of the mark,
    // and a selection set under a running composition can cut it short.
    const step: MarkStep | null = k === 229 ? (view.compositionStarted ? null : "type")
      : e.key === "Backspace" || (emacs && k === 72) ? "delete" // ⌃H
      : e.key === "ArrowLeft" || (emacs && k === 66) ? "back" // ⌃B
      // Not Ctrl+Alt+→: that is forward through the notes on Windows (App).
      : (e.key === "ArrowRight" && !(e.ctrlKey && e.altKey)) || (emacs && k === 70) ? "forward" // ⌃F
      : null;
    const sel = step && headsAroundMarks(view.state, view.state.selection, step, e.shiftKey);
    if (sel) view.dispatch({ selection: sel });
    return false;
  },
}))];

const pageLinkPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildPageLinkDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      // The tree too: it says where the code is (links there stay text), and it is
      // parsed in slices after a note opens.
      // And the vault's files: a note made or deleted turns its links whole or faded.
      const filesChanged = u.transactions.some((tr) => tr.effects.some((e) => e.is(vaultImagesEffect)));
      if (u.docChanged || filesChanged || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) { this.decorations = buildPageLinkDecos(u.view); markDrawn(this, u.view); }
    }
  },
  {
    decorations: (v) => v.decorations,
    // Atomic like the alarm block: arrows skip it, Backspace removes it whole.
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
  }
);

// ── Web links: [word](https://…) as one atomic link ──────────────────────────
// The word stays in the sentence (link colour + ↗); the caret never unfolds it into
// markup. Click opens the browser; right-click brings the editor's link menu (the
// widget handles it itself — CodeMirror skips its own handlers for widget events).

/** Right-click on a link block (web link or PAGE button): what it is and where. */
export interface LinkBlockInfo { kind: "web" | "page" | "block"; from: number; to: number; raw: string; url: string }
const _linkMenuRegistry = new WeakMap<EditorView, (info: LinkBlockInfo, x: number, y: number) => void>();
export function registerLinkMenu(view: EditorView, fn: (info: LinkBlockInfo, x: number, y: number) => void): void {
  _linkMenuRegistry.set(view, fn);
}
function linkMenuOn(el: HTMLElement, view: EditorView, info: () => LinkBlockInfo): void {
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    _linkMenuRegistry.get(view)?.(info(), e.clientX, e.clientY);
  });
}

class WebLinkWidget extends WidgetType {
  /** `len` — the token's length; where it is comes from the DOM (chipRange). */
  constructor(readonly text: string, readonly url: string, readonly len: number) { super(); }

  eq(other: WebLinkWidget): boolean {
    return other.text === this.text && other.url === this.url && other.len === this.len;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-web-link";
    el.title = this.url;
    const text = document.createElement("span");
    text.className = "cm-web-link-text";
    text.textContent = this.text;
    el.appendChild(text);
    const arrow = document.createElement("span");
    arrow.className = "cm-web-link-arrow";
    arrow.textContent = "↗";
    el.appendChild(arrow);
    el.addEventListener("mousedown", (e) => { if (e.button === 0) e.preventDefault(); });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      openUrl(this.url).catch(console.error);
    });
    linkMenuOn(el, view, () => {
      const { from, to } = chipRange(view, el, this.len);
      return { kind: "web", from, to, raw: view.state.sliceDoc(from, to), url: this.url };
    });
    return el;
  }

  ignoreEvent(): boolean { return true; }
}

function buildWebLinkDecos(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  const tree = syntaxTree(view.state);
  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from, to,
      enter: (node) => {
        if (node.name !== "Link") return;
        const link = parseWebLink(view.state.sliceDoc(node.from, node.to));
        if (link) ranges.push(Decoration.replace({ widget: new WebLinkWidget(link.text || link.url, link.url, node.to - node.from) }).range(node.from, node.to));
        return false;
      },
    });
  }
  return Decoration.set(ranges, true);
}

const webLinkPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildWebLinkDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      if (u.docChanged || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) { this.decorations = buildWebLinkDecos(u.view); markDrawn(this, u.view); }
    }
  },
  {
    decorations: (v) => v.decorations,
    // Atomic like the PAGE button: arrows skip it, Backspace removes it whole.
    provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.decorations ?? Decoration.none),
  }
);

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly pos: number) { super(); }

  eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.pos === this.pos;
  }

  toDOM(view: EditorView): HTMLElement {
    const el = document.createElement("input") as HTMLInputElement;
    el.type = "checkbox";
    el.checked = this.checked;
    el.className = "cm-task-checkbox";
    el.setAttribute("data-pos", String(this.pos));
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      // Only a plain first press of the main button ticks. A ticked task sinks below the
      // open ones and the next one moves up under the pointer into this very box, so the
      // second press of a double-click ticked that one too (a triple-click, three). A
      // right-click (⌃-click on a Mac) is a menu gesture, not a tick. The count is ours
      // (clickSelect), not event.detail: that follows the system's double-click interval,
      // long on macOS, so ticking a list down at a steady pace dropped every press after
      // the first. The box ignores its events for CodeMirror, so this is the press's count.
      if (e.button !== 0 || clickCount(e) !== 1 || (e.ctrlKey && /Mac/i.test(navigator.platform))) return;
      const p = parseInt((e.currentTarget as HTMLElement).getAttribute("data-pos")!);
      // The note is the truth, not the box: the box can be reused for the new state
      // before the browser's own click lands on it. So the line's text decides.
      const line = view.state.doc.lineAt(p);
      if (!TASK_LINE_RE.test(line.text)) return;
      const plan = planTaskToggle(view.state.doc.toJSON(), line.number - 1, line.number - 1);
      // A click leaves the scroll where it is.
      if (plan) applyTaskPlan(view, plan, false);
    });
    // The toggle above already redrew the box. The browser's own click on it would
    // flip it once more — a ticked box on an open task, and the next click then did
    // nothing.
    el.addEventListener("click", (e) => e.preventDefault());
    return el;
  }

  updateDOM(dom: HTMLElement): boolean {
    (dom as HTMLInputElement).checked = this.checked;
    dom.setAttribute("data-pos", String(this.pos));
    return true;
  }

  ignoreEvent(): boolean { return true; }
}

const TASK_LINE_RE = /^(\s*)(?:[-*+]|\d+(?:\.\d+)*\.)\s+\[([ xX])\]/;
/** A line's indent in columns, a tab reaching the next multiple of four — what the eye
 *  sees, and what the list code (numbering, Enter) goes by. Counting characters made a
 *  tab one column: "\t- a" and "    - b" stood side by side on screen, but the tasks
 *  code took b for a's sub-task. */
const leadOf = (text: string) => indentWidth(/^\s*/.exec(text)![0]);
/** A code fence: what lies between two of them is literal text, never a task. */
const FENCE_RE = /^\s*(?:```|~~~)/;

/** A fenced block the scan is in: its marker, and the column where the text of the list
 *  item holding it starts (0 at the root). */
export interface OpenFence { char: string; len: number; container: number }

/** One line of a scan for fenced code: whether the line is code (a fence or inside one)
 *  and the fence still open after it. `container` is the text column of the list item
 *  the line would open a fence in (0: none). As CommonMark (and the grammar that draws
 *  the code) has it: a backtick fence's info string holds no backtick ("```npm i```
 *  installs" is inline code — taken for a fence, it hid every list label below it); a
 *  fence is one only under four columns past its container, and is closed only by its
 *  own marker, at least as long, under four columns past it too; one inside a list item
 *  ends with the item, at a line less indented than the item's text — left open while
 *  being typed, it hid the rest of the list. Measured from the fence's own indent, a
 *  root fence indented a space or two ended at its first unindented line of code, and
 *  its closing fence opened a new one. Pure — see tests. */
export function fenceStep(fence: OpenFence | null, text: string, container = 0): { code: boolean; fence: OpenFence | null } {
  const lead = indentWidth(/^\s*/.exec(text)![0]);
  if (fence && (text.trim() === "" || lead >= fence.container)) {
    const close = /^\s*(`{3,}|~{3,})\s*$/.exec(text);
    const closes = close && lead - fence.container < 4 && close[1][0] === fence.char && close[1].length >= fence.len;
    return { code: true, fence: closes ? null : fence };
  }
  const open = lead - container < 4 ? /^(\s*)(`{3,}(?!.*`)|~{3,})/.exec(text) : null;
  return open ? { code: true, fence: { char: open[2][0], len: open[2].length, container } } : { code: false, fence: null };
}

/** The column where a list item line's text starts, or null for any other line: past the
 *  marker and its spaces, or one past the marker when it's followed by five or more (code
 *  in the item) or by nothing — CommonMark's rule, which says what the item holds. */
export function itemTextColumn(text: string): number | null {
  const m = /^(\s*)([-*+]|\d+(?:\.\d+)*[.)])([ \t]+|$)/.exec(text);
  if (!m) return null;
  const marker = indentWidth(m[1]) + m[2].length;
  const at = indentWidth(m[0]); // tabs reach the next multiple of four, digits count one
  return at - marker >= 5 || m[0].length === text.length ? marker + 1 : at;
}

/** The tasks nested under line `idx` (0-based): among the deeper-indented lines below
 *  it, up to the first blank one — the run its progress bar counts. */
function nestedTaskRows(lines: string[], idx: number): number[] {
  const indent = leadOf(lines[idx]);
  const rows: number[] = [];
  let fenced = false;
  for (let i = idx + 1; i < lines.length; i++) {
    if (lines[i].trim() === "" || leadOf(lines[i]) <= indent) break;
    if (FENCE_RE.test(lines[i])) fenced = !fenced;
    else if (!fenced && TASK_LINE_RE.test(lines[i])) rows.push(i);
  }
  return rows;
}

/** The tasks line `idx` is nested under, nearest first. A plain item or a line of text
 *  on the way passes the chain on; a blank line ends it. */
function parentTaskRows(lines: string[], idx: number): number[] {
  let indent = leadOf(lines[idx]);
  const rows: number[] = [];
  for (let i = idx - 1; i >= 0 && indent > 0; i--) {
    if (lines[i].trim() === "") break;
    const lead = leadOf(lines[i]);
    if (lead >= indent) continue;
    indent = lead;
    if (TASK_LINE_RE.test(lines[i])) rows.push(i);
  }
  return rows;
}

/** Reordering a toggled task sinks it below its checked siblings — but only inside
 *  its own group: the block stops at the first line indented less than the target,
 *  so a nested item never falls past its parent's level. Each sibling moves with
 *  everything nested under it, sub-tasks and plain lines alike; a blank line or a
 *  plain line at the siblings' own level ends the block. Returns the rewritten block
 *  (0-based, inclusive) or null when nothing moves. Pure — see tests. */
export function planTaskSort(
  docLines: string[],
  targetIdx: number,
): { from: number; to: number; lines: string[]; order: number[] } | null {
  const target = docLines[targetIdx]?.match(TASK_LINE_RE);
  if (!target) return null;
  const indent = leadOf(docLines[targetIdx]);
  // A sibling task heads a group; a deeper line belongs to the group above it.
  const kind = (i: number): "head" | "nested" | "end" => {
    const text = docLines[i];
    if (text.trim() === "") return "end";
    const lead = leadOf(text);
    if (lead > indent) return "nested";
    return lead === indent && TASK_LINE_RE.test(text) ? "head" : "end";
  };

  // Deeper lines right above the first sibling belong to whatever ended the block
  // (a plain item, the parent's own text) — they stay where they are.
  let start = targetIdx, end = targetIdx;
  for (let i = targetIdx - 1; i >= 0; i--) {
    const k = kind(i);
    if (k === "end") break;
    if (k === "head") start = i;
  }
  while (end < docLines.length - 1 && kind(end + 1) !== "end") end++;
  if (start === end) return null;

  const groups: { lines: string[]; head: number; checked: boolean }[] = [];
  for (let i = start; i <= end; i++) {
    if (kind(i) === "head") {
      groups.push({ lines: [docLines[i]], head: i, checked: TASK_LINE_RE.exec(docLines[i])![2] !== " " });
    } else {
      groups[groups.length - 1].lines.push(docLines[i]);
    }
  }

  const sorted = [...groups].sort((a, b) => {
    // 1. A freshly unchecked target goes back to the very top
    if (a.head === targetIdx && !a.checked) return -1;
    if (b.head === targetIdx && !b.checked) return 1;
    // 2. Unchecked before checked
    if (a.checked !== b.checked) return (a.checked ? 1 : 0) - (b.checked ? 1 : 0);
    // 3. Among checked ones the target settles at the bottom
    if (a.checked) {
      if (a.head === targetIdx) return 1;
      if (b.head === targetIdx) return -1;
    }
    return a.head - b.head;
  });

  // Numbers belong to the places, not to the items: "1." stays first whichever item
  // moves there. The file is what Obsidian and GitHub number the list by, and a list
  // reading "2. 3. 1." there started at 2.
  const NUM_RE = /^(\s*)(\d+(?:\.\d+)*\.)/;
  const slots = groups.map((g) => NUM_RE.exec(g.lines[0])?.[2]);
  const lines = sorted.flatMap((g, k) => {
    const num = NUM_RE.exec(g.lines[0]);
    const want = slots[k];
    if (!num || !want || num[2] === want) return g.lines;
    return [num[1] + want + g.lines[0].slice(num[0].length), ...g.lines.slice(1)];
  });
  if (lines.every((t, i) => t === docLines[start + i])) return null;
  // `order[k]` — which original line ends up at `from + k` (lets the caller follow
  // folds and other per-line state to their new place; its number may have changed).
  const order = sorted.flatMap(g => g.lines.map((_, j) => g.head + j));
  return { from: start, to: end, lines, order };
}

/**
 * ⌘L on lines `first..last` (0-based), and a click on a box (one line): a line that isn't
 * a task becomes one (a list item gets its box, plain text the "- [ ] " in front); when
 * all of them already are, they're ticked — or, all ticked already, unticked — along with
 * everything nested under them, and the tasks above follow: unticked with them, ticked
 * once all of their sub-tasks are. Each sinks or rises in its group. `order[k]` is the
 * original index of the line now at `k`, so the caller can follow the caret and the
 * folds. Null: nothing to do. Pure — see tests.
 */
export function planTaskToggle(
  docLines: string[], first: number, last: number,
): { lines: string[]; order: number[] } | null {
  const lines = [...docLines];
  let order = lines.map((_, i) => i);
  const rows: number[] = [];
  for (let i = first; i <= last; i++) if (lines[i].trim() !== "" || first === last) rows.push(i);
  if (rows.length === 0) return null;

  const open = rows.filter((i) => !TASK_LINE_RE.test(lines[i]));
  if (open.length) {
    for (const i of open) {
      const item = /^(\s*)([-*+]|\d+(?:\.\d+)*\.)(\s+)(.*)$/.exec(lines[i]);
      const lead = /^\s*/.exec(lines[i])![0];
      lines[i] = item ? `${item[1]}${item[2]} [ ] ${item[4]}` : `${lead}- [ ] ${lines[i].slice(lead.length)}`;
    }
    return { lines, order };
  }

  const ticked = (i: number) => TASK_LINE_RE.exec(lines[i])![2] !== " ";
  const tick = rows.some((i) => !ticked(i));
  /** Puts the new state into line `i`'s box; true when that changed it. */
  const set = (i: number) => {
    if (ticked(i) === tick) return false;
    const at = TASK_LINE_RE.exec(lines[i])![0].length - 2; // the character between the brackets
    lines[i] = lines[i].slice(0, at) + (tick ? "x" : " ") + lines[i].slice(at + 1);
    return true;
  };
  const changed = rows.filter((i) => set(i));
  if (changed.length === 0) return null;

  // A task is done when everything nested under it is. So the new state goes down to
  // all of its sub-tasks; an untick goes up to every task above it, and a tick to each
  // one whose sub-tasks are now all ticked — deepest first, so a parent sees its own
  // sub-parents settled.
  const below = new Set(rows.flatMap((r) => nestedTaskRows(lines, r)));
  for (const i of below) set(i);
  const above = [...new Set(rows.flatMap((r) => parentTaskRows(lines, r)))]
    .filter((i) => !below.has(i) && !rows.includes(i))
    .sort((a, b) => leadOf(lines[b]) - leadOf(lines[a]));
  for (const i of above) {
    if ((!tick || nestedTaskRows(lines, i).every(ticked)) && set(i)) changed.push(i);
  }

  // Deepest first: sorting a group only moves lines inside its own block, which never
  // holds a shallower item — so the items still to sort keep their places. Top to
  // bottom within a depth: each sinks under the one before, keeping the note's order.
  // Sub-tasks that followed their parent keep their order under it.
  const depth = (i: number) => leadOf(docLines[i]);
  for (const t of changed.filter((i) => !below.has(i)).sort((a, b) => depth(b) - depth(a) || a - b)) {
    const plan = planTaskSort(lines, order.indexOf(t));
    if (!plan) continue;
    lines.splice(plan.from, plan.lines.length, ...plan.lines);
    const moved = plan.order.map((i) => order[i]);
    order = [...order.slice(0, plan.from), ...moved, ...order.slice(plan.from + moved.length)];
  }
  return { lines, order };
}

/** ⌘L: `planTaskToggle` on the selected lines. Not in code. */
export function toggleTasks(view: EditorView): boolean {
  const state = view.state;
  if (state.readOnly || state.selection.ranges.length > 1) return false;
  const sel = state.selection.main;
  type SNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
  for (let n: SNode | null = syntaxTree(state).resolveInner(sel.head, -1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText|InlineCode)$/.test(n.name)) return false;
  }
  const firstLine = state.doc.lineAt(sel.from);
  let lastLine = state.doc.lineAt(sel.to);
  if (!sel.empty && sel.to === lastLine.from && lastLine.number > firstLine.number) lastLine = state.doc.line(lastLine.number - 1);
  const plan = planTaskToggle(state.doc.toJSON(), firstLine.number - 1, lastLine.number - 1);
  if (plan) applyTaskPlan(view, plan, true);
  return true;
}

/** Writes a `planTaskToggle` result as one step of ⌘Z: only the lines between the first
 *  and the last changed one are rewritten, and collapsed items stay collapsed. A caret
 *  on those lines follows its line; `scroll` keeps it in sight (⌘L — a click on a box
 *  leaves the view where it is). */
function applyTaskPlan(view: EditorView, plan: { lines: string[]; order: number[] }, scroll: boolean) {
  const state = view.state;
  const old = state.doc.toJSON();
  let a = 0, b = old.length - 1;
  while (a < old.length && plan.lines[a] === old[a]) a++;
  while (b > a && plan.lines[b] === old[b]) b--;
  if (a >= old.length) return;

  const from = state.doc.line(a + 1).from;
  const to = state.doc.line(b + 1).to;
  const foldedHeads: number[] = [];
  foldedRanges(state).between(from, to, (f) => {
    const idx = state.doc.lineAt(f).number - 1;
    if (idx >= a && idx <= b && !foldedHeads.includes(idx)) foldedHeads.push(idx);
  });

  const insert = plan.lines.slice(a, b + 1).join(state.lineBreak);
  const tr = state.update({ changes: { from, to, insert } });
  // The caret stays on its line, at the same distance from the line's end (a box added
  // in front shifts the text, not the caret's place in it). Off the rewritten lines the
  // change maps it by itself.
  const sel = state.selection.main;
  const touched = (pos: number) => pos >= from && pos <= to;
  let selection: { anchor: number } | undefined;
  if (touched(sel.head) || touched(sel.anchor)) {
    const headLine = state.doc.lineAt(sel.head);
    const caretLine = tr.newDoc.line(plan.order.indexOf(headLine.number - 1) + 1);
    selection = { anchor: Math.max(caretLine.from, caretLine.to - (headLine.to - sel.head)) };
  }
  view.dispatch({ changes: tr.changes, selection, scrollIntoView: scroll, userEvent: "input" });

  const effects = [];
  for (const oldIdx of foldedHeads) {
    const l = view.state.doc.line(plan.order.indexOf(oldIdx) + 1);
    const range = foldable(view.state, l.from, l.to);
    if (range) effects.push(foldEffect.of(range));
  }
  if (effects.length) view.dispatch({ effects });
}

export function sortTasks(view: EditorView, pos: number) {
  const state = view.state;
  const line = state.doc.lineAt(pos);
  const plan = planTaskSort(state.doc.toJSON(), line.number - 1);
  if (!plan) return;

  const from = state.doc.line(plan.from + 1).from;
  const to = state.doc.line(plan.to + 1).to;

  // The sort replaces the whole block, so folds living inside it die with the old
  // text — ticking an item used to spring every collapsed sibling open. Remember
  // which lines head a fold and re-fold them where the plan puts them.
  const foldedHeads: number[] = [];
  foldedRanges(state).between(from, to, (f) => {
    const idx = state.doc.lineAt(f).number - 1;
    if (idx >= plan.from && idx <= plan.to && !foldedHeads.includes(idx)) foldedHeads.push(idx);
  });

  // Follow the toggled line to its new place — by the plan's order, not by its text:
  // its number may have changed on the way.
  const slot = plan.order.indexOf(line.number - 1);
  let newOffset = 0;
  for (let k = 0; k < slot; k++) newOffset += plan.lines[k].length + 1;
  // Same distance from the line's end (cursor may be on a different line — clamped).
  const fromEnd = Math.max(0, Math.min(line.to - state.selection.main.head, line.text.length));
  const newAnchor = from + newOffset + Math.max(0, plan.lines[slot].length - fromEnd);

  view.dispatch({
    changes: { from, to, insert: plan.lines.join("\n") },
    selection: { anchor: newAnchor },
    scrollIntoView: true,
  });

  if (foldedHeads.length === 0) return;
  const effects = [];
  for (const oldIdx of foldedHeads) {
    const slot = plan.order.indexOf(oldIdx);
    if (slot < 0) continue;
    const l = view.state.doc.line(plan.from + slot + 1);
    const range = foldable(view.state, l.from, l.to);
    if (range) effects.push(foldEffect.of(range));
  }
  if (effects.length) view.dispatch({ effects });
}

// ── Task progress bar ─────────────────────────────────────────────────────
// A task flush against the left wall is the item itself; everything tabbed under
// it is a part of that item. So such a line carries a small bar with the share of
// its parts already ticked, and nothing has to be inserted for it to show up.
// `%%progress%%` at the end of a line is how the bar used to be asked for by hand;
// it still works, so notes that already carry the token keep their bar and never
// show the raw text. The token is an Obsidian comment, so the file still reads
// clean anywhere else.

const PROGRESS_TOKEN = "%%progress%%";

/** Where the `%%progress%%` that ends a line starts, the blanks before it included; -1
 *  without one. The match of /\s*%%progress%%\s*$/, found by hand: unanchored, the regex
 *  went quadratic over a long run of blanks in any visible line. Exported for tests. */
export function progressTokenAt(text: string): number {
  if (!text.includes(PROGRESS_TOKEN)) return -1;
  const end = text.trimEnd().length;
  return text.endsWith(PROGRESS_TOKEN, end) ? blanksBefore(text, end - PROGRESS_TOKEN.length) : -1;
}

type Progress = { done: number; total: number };
/** Reads line `i` (0-based), or undefined past the end. */
type LineAt = (i: number) => string | undefined;

/** Ticked/total among the tasks nested under `idx`. A list item owns the deeper-
 *  indented lines below it; a plain line (a heading, "Project:") owns the list that
 *  immediately follows it, at any indent. A blank line ends the run either way —
 *  what follows it reads as a separate checklist, so it isn't counted.
 *  Takes a line reader rather than the document: the editor walks only the run
 *  under one line, instead of copying every line of the file on each keystroke. */
function progressOver(lineAt: LineAt, idx: number, count: number): Progress {
  const head = lineAt(idx) ?? "";
  const token = progressTokenAt(head);
  const own = token < 0 ? head : head.slice(0, token);
  const isItem = /^\s*(?:[-*+]|\d+(?:\.\d+)*\.)\s/.test(own);
  const indent = leadOf(own);
  let done = 0, total = 0;
  let fenced = false;
  for (let i = idx + 1; i < count; i++) {
    const text = lineAt(i) ?? "";
    if (text.trim() === "") break;
    const lineIndent = leadOf(text);
    if (isItem ? lineIndent <= indent : lineIndent < indent) break;
    // A code block nested in the item is its text: "- [ ]" in there isn't a part.
    if (isItem && FENCE_RE.test(text)) { fenced = !fenced; continue; }
    if (fenced) continue;
    const task = text.match(TASK_LINE_RE);
    if (task) { total++; if (task[2] !== " ") done++; }
    else if (!isItem && !/^\s*(?:[-*+]|\d+(?:\.\d+)*\.)\s/.test(text)) break;
  }
  return { done, total };
}

/** Ticked/total among the tasks nested under `idx`. Pure. */
export function taskProgress(lines: string[], idx: number): Progress {
  return progressOver((i) => lines[i], idx, lines.length);
}

/** The bar a line draws on its own, or null for a line that draws none: only a
 *  task flush against the left wall gets one, and only once something is nested
 *  under it. An indented task is a part of the one above it, not an item with a
 *  tally of its own. */
function autoProgressAt(lineAt: LineAt, idx: number, count: number): Progress | null {
  const m = lineAt(idx)?.match(TASK_LINE_RE);
  if (!m || m[1].length > 0) return null;
  const p = progressOver(lineAt, idx, count);
  return p.total ? p : null;
}

/** Array-taking `autoProgressAt`, for tests. Pure. */
export function autoProgress(lines: string[], idx: number): Progress | null {
  return autoProgressAt((i) => lines[i], idx, lines.length);
}

class ProgressWidget extends WidgetType {
  constructor(readonly done: number, readonly total: number) { super(); }
  eq(other: ProgressWidget): boolean { return other.done === this.done && other.total === this.total; }
  toDOM(): HTMLElement {
    const pct = this.total ? Math.round((this.done / this.total) * 100) : 0;
    const el = document.createElement("span");
    el.className = "cm-progress" +
      (pct === 100 ? " cm-progress-full" : this.done === 0 ? " cm-progress-empty" : "");
    el.title = `${this.done} / ${this.total}`;
    const track = el.appendChild(document.createElement("span"));
    track.className = "cm-progress-track";
    const fill = track.appendChild(document.createElement("span"));
    fill.className = "cm-progress-fill";
    fill.style.width = `${pct}%`;
    const label = el.appendChild(document.createElement("span"));
    label.className = "cm-progress-label";
    label.textContent = `${pct}%`;
    return el;
  }
  ignoreEvent(): boolean { return true; }
}

function buildProgressDecos(view: EditorView): DecorationSet {
  const { state } = view;
  const doc = state.doc;
  const reveal = revealPos(state);
  const cursorLine = reveal >= 0 ? doc.lineAt(reveal).number : -1;
  const lineAt: LineAt = (i) => (i >= 0 && i < doc.lines ? doc.line(i + 1).text : undefined);
  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = doc.lineAt(pos);
      const token = progressTokenAt(line.text);
      if (posInCode(state, line.from + /^\s*/.exec(line.text)![0].length)) {
        // Code is literal: no bar, the token stays text.
      } else if (token >= 0) {
        // Caret on the line reveals the raw token, so it can be edited or deleted.
        if (line.number !== cursorLine) {
          const { done, total } = progressOver(lineAt, line.number - 1, doc.lines);
          // The replace both conceals the token and draws the bar in its place. With
          // nothing nested yet there's no bar to draw, so the token just stays hidden
          // and the bar appears as soon as the first checkbox lands under the line.
          decos.push(
            Decoration.replace({ widget: total ? new ProgressWidget(done, total) : hiddenWidget })
              .range(line.from + token, line.to),
          );
        }
      } else {
        // No token: the line earns its bar by being a task at the left wall with
        // parts under it. Drawn after the text, so it never moves the caret.
        const auto = autoProgressAt(lineAt, line.number - 1, doc.lines);
        if (auto) {
          decos.push(
            Decoration.widget({ widget: new ProgressWidget(auto.done, auto.total), side: 1 }).range(line.to),
          );
        }
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(decos, true);
}

const taskProgressPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildProgressDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      if (u.docChanged || revealMoved(u) || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) { this.decorations = buildProgressDecos(u.view); markDrawn(this, u.view); }
    }
  },
  { decorations: (v) => v.decorations }
);

function buildCheckboxDecos(view: EditorView): DecorationSet {
  const replaces: Range<Decoration>[] = [];
  const marks: Range<Decoration>[] = [];
  const { state } = view;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = state.doc.lineAt(pos);
      // Any list marker, outline numbers ("1.2.") too — the tasks code counts those.
      const m = line.text.match(/^(\s*)([-*+]|\d+(?:\.\d+)*\.)(\s+)\[([ xX])\]/);
      // Code is literal: "- [ ]" in a code block is text, not a box to tick.
      if (m && !posInCode(state, line.from + m[1].length)) {
        const bracketPos = line.from + m[0].length - 3;
        const checked = m[4] !== " ";
        // The bullet is redundant once the checkbox is drawn, so "- [ ]" collapses
        // into the single checkbox widget (a number keeps its marker — that one
        // carries the list's own numbering). One replace rather than a separate
        // hidden span: a click anywhere in the prefix then lands on the checkbox
        // instead of dropping the caret into concealed text, where a double-click
        // used to select the invisible "- " and light up every other bullet.
        const from = /^[-*+]$/.test(m[2]) ? line.from + m[1].length : bracketPos;
        replaces.push(
          Decoration.replace({ widget: new CheckboxWidget(checked, bracketPos) })
            .range(from, bracketPos + 3)
        );
        if (checked) {
          // opacity for entire line
          marks.push(Decoration.line({ class: "cm-task-line-done" }).range(line.from));
          // strikethrough from after "] " to end of line
          const textStart = line.from + m[0].length + /^[ \t]*/.exec(line.text.slice(m[0].length))![0].length;
          if (textStart < line.to) {
            marks.push(Decoration.mark({ class: "cm-task-done" }).range(textStart, line.to));
          }
        }
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(
    [...replaces, ...marks].sort((a, b) => a.from - b.from || a.to - b.to),
    true
  );
}

const checkboxPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildCheckboxDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      if (u.docChanged || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) { this.decorations = buildCheckboxDecos(u.view); markDrawn(this, u.view); }
    }
  },
  { decorations: (v) => v.decorations }
);

// ── The caret on a task line ──────────────────────────────────────────────
// A bulleted task's "- [ ] " is drawn as the box alone, so everything left of the text
// is hidden markup and indentation. ⌘←, Home, a click left of the box or ↑/↓ put the
// caret there, and whatever was typed next went in front of the "-": "Z- [ ] task" —
// no task any more. The caret goes to the start of the text instead, and ← from there
// on to the line above, as if the hidden part weren't there.

/** Where a caret the user moved to `head` on a bulleted task line should be, or null
 *  where it is. `oldHead` — where it was, in the same document. Pure — see tests. */
export function taskCaretTarget(lineText: string, lineFrom: number, head: number, oldHead: number, prevLineEnd: number | null): number | null {
  // A numbered task shows its number, so the caret may stand in front of it; only the
  // box hides markup. The two places inside its "[ ]" drew the caret at the box's edge:
  // two presses of ← that moved nothing on screen. The caret steps over the box.
  const num = /^(\s*\d+(?:\.\d+)*\.\s+)\[[ xX]\]/.exec(lineText);
  if (num) {
    const box = lineFrom + num[1].length;
    if (head <= box || head >= box + 3) return null;
    return head < oldHead ? box : box + 3;
  }
  const m = /^\s*[-*+]\s+\[[ xX]\][ \t]?/.exec(lineText);
  if (!m) return null;
  const textStart = lineFrom + m[0].length;
  if (head >= textStart || head < lineFrom) return null;
  // ← from the start of the text: one step left — into the space before it, or (no
  // text yet) over the box.
  const stepLeft = oldHead === textStart && (head === textStart - 1 || textStart === lineFrom + lineText.length);
  return stepLeft && prevLineEnd !== null ? prevLineEnd : textStart;
}

// ── The caret arriving on a heading ──────────────────────────────────────
// A heading's "# " is hidden while the caret is on another line, as a zero-width widget
// right where its text starts. ↑/↓ (or a click left of the text) onto it is a tie for
// CodeMirror's hit test between the widget and the text, which it breaks at random: in
// WebKit the caret landed before the "#" about every third time, and what was typed
// next — "Z# Table" — was no heading any more. Coming from another line, the caret goes
// after the "# ", where Chromium always puts it; ← and Home on the line still reach col 0.

/** Where a caret that came onto a heading line at `head` should be: after its marker
 *  (`markTo`, + the space the conceal hides with it), or null where it is. Pure — see tests. */
export function headingCaretTarget(lineFrom: number, lineTo: number, markTo: number, head: number): number | null {
  const textStart = Math.min(markTo + 1, lineTo);
  return head >= lineFrom && head < textStart ? textStart : null;
}

function headingCaretAt(state: EditorState, line: Line, head: number): number | null {
  const lead = /^ {0,3}(?=#)/.exec(line.text);
  if (!lead) return null;
  const mark = syntaxTree(state).resolveInner(line.from + lead[0].length, 1);
  if (mark.name !== "HeaderMark" || !/^ATXHeading/.test(mark.parent?.name ?? "")) return null;
  const fmEnd = getFmBlockEnd(state);
  if (fmEnd > 0 && line.from < fmEnd) return null;
  return headingCaretTarget(line.from, line.to, mark.to, head);
}

// The line the caret was on when the left button went down, for as long as it's held.
// CodeMirror reads the pointer again on every move during a press (one that starts
// outside the selection, from the first pixel) and selects anew. After the first select
// put the caret after a heading's "# ", that "# " shows under the pointer, so a pixel of
// jitter re-read the "#" and the caret went before it after all, from the heading's own
// line now.
let pointerPress: { doc: Text; line: number } | null = null;

/** A left press began in `state`, or (null) the press ended. Exported for tests. */
export function notePointerPress(state: EditorState | null): void {
  pointerPress = state ? { doc: state.doc, line: state.doc.lineAt(state.selection.main.head).number } : null;
}

const pointerPressWatch = EditorView.domEventObservers({
  mousedown(event, view) {
    if (event.button !== 0) return;
    notePointerPress(view.state);
    // On the window, so after the document, where CodeMirror ends the press (and may select once more).
    (view.dom.ownerDocument.defaultView ?? window).addEventListener("mouseup", () => notePointerPress(null), { once: true });
  },
});

const caretIntoTaskTextFilter = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged || !tr.isUserEvent("select") || tr.selection.ranges.length > 1) return tr;
  const sel = tr.selection.main;
  const pointer = tr.isUserEvent("select.pointer");
  const doc = tr.startState.doc;
  const line = doc.lineAt(sel.head);
  const old = tr.startState.selection.main;
  // ↑/↓ carry a goal column; ⌘↑, Home and ← don't, and stay as CodeMirror put them. A
  // press counts from the line it began on, however many times it selected since.
  const cameFrom = pointer && pointerPress?.doc === doc ? pointerPress.line : doc.lineAt(old.head).number;
  if (cameFrom !== line.number && (pointer || (sel.empty && sel.goalColumn !== undefined))) {
    const target = headingCaretAt(tr.startState, line, sel.head);
    // A press that hasn't left the "# " (now shown under it) stays a caret at the text;
    // a drag out into the text is the user's.
    if (target !== null && sel.from >= line.from && sel.to <= target) return [tr, { selection: EditorSelection.create([EditorSelection.cursor(target, 1, undefined, sel.goalColumn)]), sequential: true }];
  }
  // A drag may take a task's box in (it's drawn from the box); the keyboard stops below.
  if (!sel.empty && pointer) return tr;
  // So may a selection the keyboard didn't grow from its anchor: a find-bar match, ⌘A,
  // ⌘L. A search for "[x]" was widened to "[x] ", and Replace, which takes only the match
  // itself, stepped from match to match replacing none.
  if (!sel.empty && (tr.isUserEvent("select.search") || sel.anchor !== old.anchor)) return tr;
  // A selection's head is kept out of the hidden prefix too: ⇧⌘← or ⇧Home took in the
  // invisible "- [ ] ", and the retyped text replaced the box with it. The anchor stays.
  // Not a head at the very start of the line coming from another one: that's whole lines
  // taken in (⇧↓ from a line start, ⌘L), ending where the task's line begins.
  if (!sel.empty && sel.head === line.from && doc.lineAt(old.head).number !== line.number) return tr;
  const prevLineEnd = line.number > 1 ? doc.line(line.number - 1).to : null;
  const target = taskCaretTarget(line.text, line.from, sel.head, sel.empty ? (old.empty ? old.head : -1) : old.head, prevLineEnd);
  // In code the "- [ ]" is text you can see, and the caret goes where it was put.
  if (target === null || posInCode(tr.startState, line.from + /^\s*/.exec(line.text)![0].length)) return tr;
  return [tr, { selection: sel.empty ? { anchor: target } : { anchor: sel.anchor, head: target }, sequential: true }];
});
const caretIntoTaskText: Extension = [caretIntoTaskTextFilter, pointerPressWatch];

// ── Numbered list hierarchical labels ─────────────────────────────────────

class HierarchicalNumWidget extends WidgetType {
  constructor(readonly label: string) { super(); }
  eq(other: HierarchicalNumWidget): boolean { return other.label === this.label; }
  toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = "cm-list-num";
    el.textContent = this.label + ".";
    return el;
  }
}

// Hierarchical label ("2.1.3") per line number, for every numbered list line in
// the doc. Shared by the label widgets and the hanging-indent plugin, which needs
// the rendered width of the same prefix.
const _labelsByDoc = new WeakMap<Text, Map<number, string>>();
export function computeListLabels(state: EditorState): Map<number, string> {
  // Both the labels and the hanging indent ask on every caret move, and each ask walked
  // the whole note. The answer depends on the text alone, and a Text is immutable.
  const known = _labelsByDoc.get(state.doc);
  if (known) return known;
  const labels = new Map<number, string>();
  const stack: { indent: number; counter: number }[] = [];
  // Code is literal: "3. third step" in a fenced block is drawn as typed, not as "1.",
  // and counts for no list around it.
  let fence: OpenFence | null = null;
  // Text columns of the list items (bullets too) still open, innermost last: a fence in
  // one ends with it. A line less indented than an item's text closes the item — unless
  // it carries on the paragraph above (a "lazy" line, which stays in the item).
  const items: number[] = [];
  let para = false;

  for (let ln = 1; ln <= state.doc.lines; ln++) {
    const text = state.doc.line(ln).text;
    const body = text.trim();
    const col = itemTextColumn(text);
    const lazy = para && col === null && !/^(?:#{1,6}(?:\s|$)|>|```|~~~)/.test(body);
    const lead = leadOf(text);
    if (body !== "" && !lazy) while (items.length > 0 && items[items.length - 1] > lead) items.pop();
    const step = fenceStep(fence, text, items.length > 0 ? items[items.length - 1] : 0);
    const opened = step.fence !== null && step.fence !== fence;
    fence = step.fence;
    // Paragraph text, which the next line may carry on: not code, a bare marker or a heading.
    para = !step.code && body !== "" && !/^(?:[-*+]|\d+(?:\.\d+)*[.)])$/.test(body) && !/^#{1,6}(?:\s|$)/.test(body);
    if (step.code) {
      if (opened && !/^\s/.test(text)) stack.length = 0; // a root-level fence ends the list, as text does
      continue;
    }
    if (col !== null) items.push(col);
    const m = text.match(/^(\s*)(\d+(?:\.\d+)*)\. /);
    if (m) {
      const indent = m[1].length;
      while (stack.length > 0 && stack[stack.length - 1].indent > indent) stack.pop();
      if (stack.length > 0 && stack[stack.length - 1].indent === indent) {
        stack[stack.length - 1].counter++;
      } else {
        stack.push({ indent, counter: 1 });
      }
      labels.set(ln, stack.map((s) => s.counter).join("."));
    } else {
      // A bullet item ends the numbered list at its level (and any deeper), as in
      // CommonMark and listNumbering.ts: "1. A / - x / 1. C" drew 3 over the C.
      const bullet = /^(\s*)[-*+]\s/.exec(text);
      if (bullet) {
        while (stack.length > 0 && stack[stack.length - 1].indent >= bullet[1].length) stack.pop();
      } else if (text.trim() !== "" && !/^\s/.test(text)) {
        stack.length = 0; // a root-level line of text
      }
    }
  }
  _labelsByDoc.set(state.doc, labels);
  return labels;
}

function buildNumberedListDecos(view: EditorView): DecorationSet {
  const { state } = view;
  const labels = computeListLabels(state);

  // Pass 2: replace raw numbers on all visible lines except when cursor is inside the prefix
  const cursorPos = revealPos(state);
  const widgets: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      const label = labels.get(line.number);
      if (label) {
        const m = line.text.match(/^(\s*)(\d+(?:\.\d+)*)\./);
        // An indented code block (no fence for the labels' scan to see) is literal too.
        if (m && !posInCode(state, line.from + m[1].length)) {
          const numFrom = line.from + m[1].length;
          const numTo = numFrom + m[2].length + 1;
          // Skip only if cursor is directly inside the number prefix
          if (cursorPos < numFrom || cursorPos > numTo) {
            widgets.push(
              Decoration.replace({ widget: new HierarchicalNumWidget(label) })
                .range(numFrom, numTo)
            );
          }
        }
      }
      pos = line.to + 1;
    }
  }

  return Decoration.set(widgets, true);
}

const numberedListPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildNumberedListDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      if (u.docChanged || revealMoved(u) || viewportMoved(this, u) || syntaxTree(u.startState) !== syntaxTree(u.state)) { this.decorations = buildNumberedListDecos(u.view); markDrawn(this, u.view); }
    }
  },
  { decorations: (v) => v.decorations }
);

// ── Hanging indent for wrapped list lines ─────────────────────────────────
// A wrapped list item used to restart at column 0, so long nested items broke the
// visual indent. Each list line gets padding-left = width of its rendered prefix
// plus the matching negative text-indent: the first row lands exactly where it did
// before, every wrapped row aligns under the item's text.
// Widths mix `ch` (monospace text) with px for the two widgets that replace text:
// the checkbox (14px box + 6px margin) and the numbered label's 4px margin.
const CHECKBOX_PX = 20;
const NUM_LABEL_PX = 4;
const CM_LINE_PAD_PX = 6; // CM6's own .cm-line padding-left

export function listPrefixWidth(text: string, label: string | undefined, rawNumber: boolean): { ch: number; px: number } | null {
  const m = text.match(/^(\s*)([-*+]|\d+(?:\.\d+)*\.)(\s+)(\[[ xX]\](\s*))?/);
  if (!m) return null;
  const isTask = !!m[4];
  const bullet = /^[-*+]$/.test(m[2]);
  // A tab is drawn four columns wide: counted as one, the wrapped rows of an item
  // indented with tabs started three columns left of its text.
  let ch = indentWidth(m[1]);
  let px = 0;
  if (bullet) {
    // On task lines the bullet and its spacing are concealed (see buildCheckboxDecos).
    if (!isTask) ch += m[2].length + m[3].length;
  } else {
    ch += (label && !rawNumber ? label.length + 1 : m[2].length) + m[3].length;
    px += NUM_LABEL_PX;
  }
  if (isTask) { px += CHECKBOX_PX; ch += m[5].length; }
  return ch || px ? { ch, px } : null;
}

/** Prefix width in resolved px, capped at a third of the line — in a narrow pane a
 *  deep item's prefix would otherwise eat the whole width and wrap the text one
 *  character per row.
 *
 *  Resolved px, not `calc(… , 33%)`: CM6's drawSelection reads the line's
 *  `text-indent` with `parseInt(getComputedStyle(...))`, and a calc holding a
 *  percentage stays unresolved in the computed value → NaN → every selection
 *  rectangle silently vanishes (the range still exists, so Delete removed text
 *  that never looked selected). Pure — see tests. */
export function hangingIndentPx(w: { ch: number; px: number }, charWidth: number, lineWidth: number): number {
  const cap = lineWidth > 0 ? lineWidth / 3 : Infinity;
  return Math.min(w.ch * charWidth + w.px, cap);
}

function buildHangingIndentDecos(view: EditorView): DecorationSet {
  const { state } = view;
  const labels = computeListLabels(state);
  const cursorPos = revealPos(state);
  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      // Mirror numberedListPlugin: while the caret sits in the number prefix the raw
      // number is shown, so measure that instead of the label — only there: anywhere
      // else on the line the label still shows, and measuring the raw "1." for "2.1."
      // pulled the wrapped rows left of the text.
      const num = /^(\s*)(\d+(?:\.\d+)*)\./.exec(line.text);
      const numFrom = num ? line.from + num[1].length : -1;
      const rawNumber = !!num && cursorPos >= numFrom && cursorPos <= numFrom + num[2].length + 1;
      const w = listPrefixWidth(line.text, labels.get(line.number), rawNumber);
      // In code a list marker is text: no hanging indent (as no label, no box).
      if (w && !lineInCode(state, line)) {
        const total = hangingIndentPx(w, view.defaultCharacterWidth, view.contentDOM.clientWidth);
        decos.push(Decoration.line({
          attributes: { style: `padding-left: ${(CM_LINE_PAD_PX + total).toFixed(2)}px; text-indent: ${(-total).toFixed(2)}px` },
        }).range(line.from));
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(decos, true);
}

const hangingIndentPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = buildHangingIndentDecos(view); markDrawn(this, view); }
    update(u: ViewUpdate) {
      // geometryChanged: the cap follows the pane width, so a resize must rebuild.
      if (u.docChanged || revealMoved(u) || viewportMoved(this, u) || u.geometryChanged || syntaxTree(u.startState) !== syntaxTree(u.state)) {
        this.decorations = buildHangingIndentDecos(u.view);
        markDrawn(this, u.view);
      }
    }
  },
  { decorations: (v) => v.decorations }
);

// ── Search Highlighting ───────────────────────────────────────────────────

export const searchAnnotation = Annotation.define<string>();

/** Every match of `q` lit — the same matcher as the find bar and the replace buttons
 *  (searchOps): the lit spans, the count and the rewritten ones must never disagree. */
function searchMarks(doc: Text, q: string): DecorationSet {
  if (!q) return Decoration.none;
  return Decoration.set(findMatches(doc.toString(), q, 0, MATCH_CAP).map((at) =>
    Decoration.mark({ class: "cm-search-match" }).range(at, at + q.length)), true);
}

/** The current match: the selection when it sits exactly on a match of `q` — what the
 *  find bar's "2/3" counts — or -1. */
function currentMatchAt(state: EditorState, q: string): number {
  const { from, to } = state.selection.main;
  return q && to - from === q.length && findMatches(state.sliceDoc(from, to), q, 0, 1)[0] === 0 ? from : -1;
}

type SearchMarks = { q: string; deco: DecorationSet; cur: number; pop: boolean; curDeco: DecorationSet };

// The query is kept with the marks: an edit while the bar is open finds them again. Only
// moved along, a match typed in stayed dark, one broken by a letter stayed lit, an undo
// of Replace All lit nothing — while the bar's count (recounted on every edit) moved on.
// The current match gets a mark of its own (solid, App.css); its class flips between
// two (`pop0`/`pop1`, two keyframe names) each time it moves to another match, so the
// "pop" plays again even where CM keeps the old element.
export const editorSearchEffect = StateField.define<SearchMarks>({
  create() { return { q: "", deco: Decoration.none, cur: -1, pop: false, curDeco: Decoration.none }; },
  update(value, tr) {
    const query = tr.annotation(searchAnnotation);
    const q = query ?? value.q;
    const deco = query !== undefined || (tr.docChanged && q) ? searchMarks(tr.state.doc, q) : value.deco;
    const cur = currentMatchAt(tr.state, q);
    const was = value.cur < 0 ? -1 : tr.changes.mapPos(value.cur);
    if (deco === value.deco && q === value.q && cur === was && (cur < 0 || !tr.docChanged)) return value;
    const pop = cur >= 0 && cur !== was ? !value.pop : value.pop;
    const curDeco = cur < 0 ? Decoration.none
      : Decoration.set(Decoration.mark({ class: `cm-search-current cm-search-pop${pop ? 1 : 0}` }).range(cur, cur + q.length));
    return { q, deco, cur, pop, curDeco };
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.deco),
    EditorView.decorations.from(f, (v) => v.curDeco),
    // While the bar is open the selection's other occurrences (cm-textMatch) go unmarked,
    // and the selection's own wash goes off the current match (App.css).
    EditorView.editorAttributes.from(f, (v): Record<string, string> =>
      v.cur >= 0 ? { class: "cm-find-open cm-search-on-current" } : v.q ? { class: "cm-find-open" } : {}),
  ],
});

// ── Tab / Shift-Tab / Enter for list lines ───────────────────────────────
// A number is a list marker only with its dot (`1.`, `1.2.`), as everywhere else here:
// with the dot optional, "10 apples" + Enter went on with "11 " and "3.5 kg" with "3.6 ".
const LIST_LINE_RE = /^\s*(?:\d+(?:\.\d+)*\.|[-*+])\s/;
const INDENT = "  "; // 2 spaces per level

// Obsidian indents lists with tabs, and a vault's notes come with them. Two spaces put in
// front of a tab moved nothing in Obsidian or GitHub (a tab reaches the same stop either
// way) and only looked indented here; ⇧Tab took two characters — two tabs, two levels.
// A level is whatever the line is indented with: a tab where it starts with one, two
// spaces where it starts with a space, and on an unindented line the note's own style —
// a tab in a note that has none yet, as Obsidian does.

/** The note's indent style: that of its first indented list line, a tab when there's none. */
export function docIndentUnit(lineAt: (n: number) => string, lines: number): string {
  for (let n = 1; n <= Math.min(lines, 2000); n++) {
    const m = /^([ \t]+)(?:[-*+]|\d+(?:\.\d+)*\.)\s/.exec(lineAt(n));
    if (m) return m[1][0] === "\t" ? "\t" : INDENT;
  }
  return "\t";
}

/** What one Tab puts in front of `text`. Pure — see tests. */
export function indentUnit(text: string, docUnit: string): string {
  return text[0] === "\t" ? "\t" : text[0] === " " ? INDENT : docUnit;
}

/** How much one ⇧Tab takes off the front of `leading`: a tab, or up to two spaces. Pure — see tests. */
export function dedentLength(leading: string): number {
  if (leading[0] === "\t") return 1;
  return /^ {1,2}/.exec(leading)?.[0].length ?? 0;
}

// With spaces, a level is the list's structure, not two columns: in CommonMark (Obsidian,
// GitHub) a sub-item of "1. " needs three spaces, so Tab's two left it a sibling there
// while the editor drew it nested; ⇧Tab took a 3-space sub-item to one space — still
// nested here, flat elsewhere — and a 4-space one needed two presses per level.

/** The column an item's text starts at — past its marker and the spaces after it, as
 *  CommonMark counts them: where its sub-items must reach. Pure — see tests. */
export function itemContentColumn(text: string): number {
  const m = /^(\s*)([-*+]|\d+(?:\.\d+)*\.)( *)/.exec(text);
  if (!m) return indentWidth(/^\s*/.exec(text)![0]);
  const gap = m[3].length >= 1 && m[3].length <= 4 ? m[3].length : 1;
  return indentWidth(m[1]) + m[2].length + gap;
}

/** Tab on list line `n` (1-based; `lineAt` gives a line's text): the column it nests at,
 *  under the item above it at its own level — that item's sub-items' column, never less
 *  than its text's. Null when there's no such item (a list's first item, the first
 *  sub-item, an item under a paragraph): indented with nothing to go under, it was a
 *  code block or the paragraph's text in other apps. Pure — see tests. */
export function nestColumn(lineAt: (n: number) => string, n: number): number | null {
  const own = indentWidth(/^\s*/.exec(lineAt(n))![0]);
  let children: number | null = null;
  for (let k = n - 1; k >= 1; k--) {
    const text = lineAt(k);
    if (text.trim() === "") continue;
    const w = indentWidth(/^\s*/.exec(text)![0]);
    if (w > own) { if (LIST_LINE_RE.test(text)) children = Math.min(children ?? w, w); continue; }
    if (w < own || !LIST_LINE_RE.test(text)) return null;
    return Math.max(itemContentColumn(text), children ?? 0);
  }
  return null;
}

/** ⇧Tab (or Enter on an empty item) on list line `n`: the column of its parent item —
 *  the nearest item above that sits shallower — where it comes out to; 0 when there's
 *  none. Pure — see tests. */
export function parentColumn(lineAt: (n: number) => string, n: number): number {
  const own = indentWidth(/^\s*/.exec(lineAt(n))![0]);
  for (let k = n - 1; k >= 1; k--) {
    const text = lineAt(k);
    if (text.trim() === "") continue;
    const w = indentWidth(/^\s*/.exec(text)![0]);
    if (w < own && (w === 0 || LIST_LINE_RE.test(text))) return w;
  }
  return 0;
}

/** How many characters off the front of `leading` make up at most `cols` columns. Pure — see tests. */
export function cutColumns(leading: string, cols: number): number {
  let w = 0, i = 0;
  for (; i < leading.length; i++) {
    const next = leading[i] === "\t" ? w + 4 - (w % 4) : w + 1;
    if (next > cols) break;
    w = next;
  }
  return i;
}

// One pass over a list line: indent, marker (`-`/`*`/`+` or `1.`/`1.1.`), an optional
// checkbox, and the content. The checkbox is matched for BOTH marker kinds and its
// trailing space is optional — matching it only after `- ` (with a space) is what made
// `1. [ ] task` and `- [ ]task` continue as plain items with the checkbox dropped.
const LIST_ITEM_RE = /^(\s*)([-*+]|\d+(?:\.\d+)*\.)\s+(\[[ xX]\]\s*)?(.*)/s;

/** The prefix a new item after `line` should start with (`- [ ] `, `2. `, …). Pure — see tests. */
export function listItemPrefix(marker: string, hasCheckbox: boolean): string {
  const box = hasCheckbox ? "[ ] " : "";
  if (!/\d/.test(marker)) return `${marker} ${box}`; // bullet keeps its own glyph
  const isDotted = marker.endsWith(".");
  const parts = marker.split(".").filter(Boolean);
  const last = parseInt(parts[parts.length - 1], 10);
  if (!isNaN(last)) parts[parts.length - 1] = String(last + 1);
  return parts.join(".") + (isDotted ? ". " : " ") + box;
}

/** `spec` plus, in the same transaction, the ordered-list numbers it puts out of step
 *  (listNumbering.ts). `edit` names the lines it touched, in the document after it. */
export function withNumbering(state: EditorState, spec: TransactionSpec, edit: (doc: Text) => NumberingEdit): TransactionSpec {
  const tr = state.update({ ...spec, filter: false });
  const fixes = renumberChanges(tr.newDoc, edit(tr.newDoc));
  if (fixes.length === 0) return spec;
  const fixSet = ChangeSet.of(fixes, tr.newDoc.length);
  return {
    ...spec,
    changes: tr.changes.compose(fixSet),
    ...(spec.selection ? { selection: tr.newSelection.map(fixSet) } : {}),
  };
}

/** The siblings that came after the moved lines at their old indent — they count on
 *  from what precedes them now. `oldIndent` maps each moved line to its old indent. */
function followersOf(doc: Text, oldIndent: Map<number, number>): Pick<NumberingEdit, "followers" | "startFor"> {
  const moved = new Set(oldIndent.keys());
  const followers: number[] = [];
  const startFor = new Map<number, string>();
  for (const [n, w] of oldIndent) {
    const k = nextSiblingLine(doc, n, w, moved);
    if (k === null) continue;
    followers.push(k);
    const own = /^\s*(\d+(?:\.\d+)*\.)\s/.exec(doc.line(n).text);
    if (own && !startFor.has(k)) startFor.set(k, own[1]);
  }
  return { followers, startFor };
}

const CHECKED_ITEM_RE = /^\s*(?:[-*+]|\d+(?:\.\d+)*\.)\s+\[[xX]\]/;

/** When every item after line `n` at its `indent`, up to where their parent ends, is
 *  ticked: the last line of that run (their own children included). Otherwise null. */
function checkedTailEnd(state: EditorState, n: number, indent: number): number | null {
  let end: number | null = null;
  for (let k = n + 1; k <= state.doc.lines; k++) {
    const text = state.doc.line(k).text;
    if (text.trim() === "") break;
    const w = indentWidth(/^\s*/.exec(text)![0]);
    if (w > indent) { if (end !== null) end = k; else return null; continue; }
    if (w < indent || !CHECKED_ITEM_RE.test(text)) return w < indent ? end : null;
    end = k;
  }
  return end;
}

/** Move the empty item on `line` to just past the ticked run ending on line `tailEnd`,
 *  as `replacement` ("" leaves an empty line there — the list is left). */
function dispatchPastTail(view: EditorView, line: { number: number; from: number; to: number; length: number }, tailEnd: number, replacement: string): void {
  const { state } = view;
  const at = state.doc.line(tailEnd).to;
  // Positions after the move: the item's own line (and its break) is gone from above.
  const caret = at - (line.length + 1) + 1 + replacement.length;
  view.dispatch(withNumbering(state, {
    changes: [{ from: line.from, to: line.to + 1, insert: "" }, { from: at, insert: "\n" + replacement }],
    selection: { anchor: caret },
    userEvent: "input",
    scrollIntoView: true,
  }, () => ({ touched: [tailEnd], followers: [line.number] })));
}

// ── Closing a code block ──────────────────────────────────────────────────
// ``` + Enter opened a code block that ran to the end of the note: everything below
// turned into code until a closing fence was typed somewhere. Enter at the end of an
// opening fence that nothing closes puts the closing one in and the caret between.

/** Enter at the end of an unclosed opening fence: the block closed, the caret inside. Exported for tests. */
export function fenceEnter(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  if (sel.head !== line.to) return false;
  const m = /^(\s*)(`{3,}|~{3,})([^`]*)$/.exec(line.text);
  if (!m) return false;
  type SNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
  let block: SNode | null = null;
  for (let n: SNode | null = syntaxTree(state).resolveInner(line.from + m[1].length, 1); n; n = n.parent) {
    if (n.name === "FencedCode") { block = n; break; }
  }
  // Ours only when this line opens the block and no fence closes it.
  if (!block || state.doc.lineAt(block.from).number !== line.number) return false;
  let marks = 0;
  for (let c = block.firstChild; c; c = c.nextSibling) if (c.name === "CodeMark") marks++;
  if (marks >= 2) return false;
  const br = state.lineBreak;
  const insert = `${br}${m[1]}${br}${m[1]}${m[2]}`;
  view.dispatch({ changes: { from: line.to, insert }, selection: { anchor: line.to + 1 + m[1].length }, userEvent: "input", scrollIntoView: true });
  return true;
}

// ── Backspace at the start of a heading ─────────────────────────────────────
// The "## " of a heading is hidden, so Backspace at the start of its words has nothing
// visible to delete: it took the space and left "##Words" — no heading any more, the
// hashes now shown glued to the text. It takes the whole marker now, as it does for a
// list's "- " and a quote's "> " (and as Notion, Typora and Docs do).

/** Backspace with the caret right after a heading's "# ": the line without it. Exported for tests. */
export function headingBackspace(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  const m = /^(#{1,6})[ \t]+/.exec(line.text);
  if (!m || sel.head !== line.from + m[0].length) return false;
  type SNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
  for (let n: SNode | null = syntaxTree(state).resolveInner(line.from, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText)$/.test(n.name)) return false;
  }
  view.dispatch({ changes: { from: line.from, to: sel.head }, selection: { anchor: line.from }, userEvent: "delete" });
  return true;
}

// ── Backspace right after a list item's marker ──────────────────────────────
// CodeMirror's markdown Backspace takes a list marker whole only on a list's first item;
// on the others it put spaces in its place — the line became the item above's
// continuation, the caret stayed out where the words start, and an emptied task took a
// third press to go. Every item now loses its marker the way the first one does (and a
// heading its "# "): the line keeps its own indent, the caret goes where the marker was.
// Spaces between the marker and the words are text: Backspace takes them one at a time
// (CodeMirror turned a caret between two of them into a continuation line), and the
// caret stays where the words start. A task with words keeps its box and the space
// after it — removing a stray space took the box too, and "- [ ]text" is no task to
// GFM or Obsidian. With only that space left, Backspace joins the words onto the list
// line above (as checklist apps do) or, with none, does nothing. A bullet's own single
// space still goes with the bullet.

/** Backspace in the marker of a list item ("- ", "1. ", "- [ ] "): spare spaces after the
 *  marker go one at a time (an empty item's too); an empty item then loses its marker, its
 *  indent kept; a task with words keeps its box (its words join the list line above).
 *  Exported for tests. */
export function listMarkerBackspace(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  // A quote's or callout's "> " in front is kept, like the indent.
  const m = /^((?:[ \t]*>)*[ \t]*)((?:[-+*]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?)([ \t]*)/.exec(line.text);
  if (!m) return false;
  const from = line.from + m[1].length;
  const markEnd = from + m[2].length; // after "-", "1." or the box's "]"
  const gapEnd = markEnd + m[3].length; // where the words start
  const task = m[2].endsWith("]");
  // A numbered task shows its number: the caret can stand between it and the box.
  const num = task ? /^(\d{1,9}[.)])([ \t]+)/.exec(m[2]) : null;
  const boxAt = num ? from + num[0].length : -1;
  const inNumGap = num !== null && sel.head > from + num[1].length && sel.head <= boxAt;
  // "2." with nothing after it yet: its "." goes, as a lone "-" does.
  const loneNumber = !task && !m[3] && /^\d/.test(m[2]) && sel.head === markEnd && markEnd === line.to;
  // A bullet needs its space ("-abc" is no list), and its caret stands after one.
  if (!inNumGap && !loneNumber && (task ? sel.head < markEnd : !m[3] || sel.head <= markEnd)) return false;
  if (sel.head > gapEnd) return false;
  const fmEnd = getFmBlockEnd(state);
  if (fmEnd > 0 && line.from < fmEnd) return false;
  // A list item by the grammar: not code, not a setext underline ("text" over "- ").
  let item = false;
  type SNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
  for (let n: SNode | null = syntaxTree(state).resolveInner(from, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText)$/.test(n.name)) return false;
    if (n.name === "ListItem") item = true;
  }
  if (!item) return false;
  const cut = (a: number, b: number, caret: number, userEvent: string) =>
    view.dispatch({ changes: { from: a, to: b }, selection: { anchor: caret }, userEvent });
  const gap = m[3].length;
  if (loneNumber) {
    cut(sel.head - 1, sel.head, sel.head - 1, "delete.backward");
    return true;
  }
  // Between a number and its box: a spare space goes; the number's own space takes the
  // number, and the task stays a task ("- [ ]") — CodeMirror made it a continuation.
  if (num && inNumGap) {
    if (num[2].length > 1) {
      const at = Math.max(sel.head - 1, from + num[1].length + 1);
      cut(at, at + 1, at, "delete.backward");
    } else {
      view.dispatch({ changes: { from, to: boxAt, insert: "- " }, selection: { anchor: from + 5 + Math.min(gap, 1) }, userEvent: "delete.backward" });
    }
    return true;
  }
  // An empty item down to its marker's own space, a bullet's last space, a box with no
  // space ("- [ ]text"): the marker. An empty item's spare spaces go one at a time first,
  // as they do before words — "2.  " lost its whole marker to a press meant for a space.
  if ((gapEnd === line.to && gap <= 1) || (task ? gap === 0 : sel.head === gapEnd && gap === 1)) {
    cut(from, gapEnd, from, "delete");
    return true;
  }
  // A spare space: one goes, the marker's own space and the caret after it stay.
  if (gap > 1) {
    const at = Math.max(sel.head - 1, markEnd + 1);
    cut(at, at + 1, at, "delete.backward");
    return true;
  }
  // A task with words and just its box's space: join the words onto the line above when
  // that line is part of a list; otherwise the key does nothing — the box stays.
  if (line.number > 1) {
    const prev = state.doc.line(line.number - 1);
    const lead = /^(?:[ \t]*>)*[ \t]*/.exec(prev.text)![0].length;
    if (lead < prev.length) {
      let list = false;
      for (let n: SNode | null = syntaxTree(state).resolveInner(prev.from + lead, 1); n; n = n.parent) {
        if (/^(FencedCode|CodeBlock|CodeText)$/.test(n.name)) { list = false; break; }
        if (n.name === "ListItem") list = true;
      }
      if (list) cut(prev.to, gapEnd, prev.to, "delete.backward");
    }
  }
  return true;
}

// ── Leaving a quote ──────────────────────────────────────────────────────
// CodeMirror's markdown Enter turned an empty `> ` line into a blank line inside the
// quote and left it only on the second empty one — a list is left on the first, as is
// a quote in Obsidian. Enter on a line of bare markers now leaves the quote (a nested
// one steps out one level); ⇧Enter is the way to a blank line inside it. The way out
// keeps a blank line under the quote: text typed straight under `> q` is still the
// quote's (a lazy continuation) — the next Enter put a `> ` back in front of it.

/** A line holding nothing but quote markers (`> `, `> > `, `>`), outside code. */
function emptyQuoteLine(state: EditorState): { from: number; to: number; indent: string; depth: number } | null {
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return null;
  const line = state.doc.lineAt(sel.head);
  const m = /^([ \t]*)((?:>[ \t]*)+)$/.exec(line.text);
  if (!m) return null;
  type SNode = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;
  for (let n: SNode | null = syntaxTree(state).resolveInner(line.from, 1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|CodeText)$/.test(n.name)) return null;
  }
  return { from: line.from, to: line.to, indent: m[1], depth: m[2].split(">").length - 1 };
}

/** Enter on an empty quote line: out of the quote, or one level up — past a blank line
 *  of the level left behind. Exported for tests. */
export function quoteEnter(view: EditorView): boolean {
  const q = emptyQuoteLine(view.state);
  if (!q) return false;
  const outer = q.depth - 1;
  const insert = outer === 0
    ? `\n${q.indent}`
    : `${q.indent}${Array(outer).fill(">").join(" ")}\n${q.indent}${"> ".repeat(outer)}`;
  // A bare `>` just above (a ⇧Enter, or what stepping out of a nested quote left) would
  // end the quote with an empty line of it — it becomes the blank line instead.
  let from = q.from;
  if (outer === 0 && q.from > 0) {
    const above = view.state.doc.lineAt(q.from - 1);
    if (above.text.trimEnd() === `${q.indent}>`) from = above.from;
  }
  view.dispatch({ changes: { from, to: q.to, insert }, selection: { anchor: from + insert.length }, userEvent: "input" });
  return true;
}

/** ⇧Enter on an empty quote line: a blank line inside the quote, the caret on a new
 *  quote line under it. Exported for tests. */
export function quoteShiftEnter(view: EditorView): boolean {
  const q = emptyQuoteLine(view.state);
  if (!q) return false;
  const insert = `${q.indent}${Array(q.depth).fill(">").join(" ")}\n${q.indent}${"> ".repeat(q.depth)}`;
  view.dispatch({ changes: { from: q.from, to: q.to, insert }, selection: { anchor: q.from + insert.length }, userEvent: "input" });
  return true;
}

/** ⇧Enter in a list item's text: a line break inside the item, the new line indented to
 *  where the item's text starts — at column 0 it drew as a plain line outside the item,
 *  though Obsidian and GitHub read it as the item's text. Exported for tests. */
export function listShiftEnter(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  const m = /^(\s*)([-*+]|\d+(?:\.\d+)*\.)\s/.exec(line.text);
  if (!m || sel.head - line.from < m[0].length || posInCode(state, line.from + m[1].length)) return false;
  // The spaces at the break go, as with a plain Enter.
  let from = sel.head, to = sel.head;
  while (from > line.from + m[0].length && line.text[from - line.from - 1] === " ") from--;
  while (to < line.to && line.text[to - line.from] === " ") to++;
  const indent = m[1] + " ".repeat(itemContentColumn(line.text) - indentWidth(m[1]));
  // One position for the line break, whatever it's made of (CRLF on a Windows note).
  view.dispatch({ changes: { from, to, insert: state.lineBreak + indent }, selection: { anchor: from + 1 + indent.length }, userEvent: "input", scrollIntoView: true });
  return true;
}

// ── Enter on a ticked task ───────────────────────────────────────────────────
// Ticked items sink below the open ones, so Enter at the end of a ticked one makes the
// new open item where the open ones end: just above the ticked run it's part of — the
// ticked siblings right above it, at its own indent and under the same parent. Walking
// up across every ticked line instead put the new item under another parent, or between
// an item and its own ticked children, which it then took over.

/** Enter at the end of a ticked bullet task: a new open task above its ticked run.
 *  Elsewhere in the line, or over a selection, it's an ordinary Enter. Exported for
 *  tests — only `state` and `dispatch` are used, so a stub view works. */
export function checkedTaskEnter(view: EditorView): boolean {
  const { state } = view;
  const sel = state.selection.main;
  if (!sel.empty || state.selection.ranges.length > 1) return false;
  const line = state.doc.lineAt(sel.head);
  const m = /^(\s*)([-*+]) \[[xX]\] (.*)$/.exec(line.text);
  if (!m || !m[3].trim() || sel.head !== line.to || lineInCode(state, line)) return false;
  const indent = indentWidth(m[1]);
  let top = line.number;
  for (let n = line.number - 1; n >= 1; n--) {
    const text = state.doc.line(n).text;
    if (text.trim() === "") break;
    const w = indentWidth(/^\s*/.exec(text)![0]);
    if (w > indent) continue; // nested under the sibling above — moves on with it
    if (w < indent || !/^\s*[-*+] \[[xX]\]/.test(text)) break;
    top = n;
  }
  const at = state.doc.line(top).from;
  const item = `${m[1]}${m[2]} [ ] `;
  view.dispatch({
    changes: { from: at, insert: item + state.lineBreak },
    selection: { anchor: at + item.length },
    userEvent: "input",
    scrollIntoView: true,
  });
  return true;
}

/** Exported for tests — only `state` and `dispatch` are used, so a stub view works. */
export function listEnter(view: EditorView): boolean {
  const { state } = view;
  // Several carets: CodeMirror's own Enter breaks each line — this one kept only the main.
  if (state.selection.ranges.length > 1) return false;
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.head);

  const m = line.text.match(LIST_ITEM_RE);
  // Code is literal: a diff's "- old", a YAML "  - ", a sample "1. step" are text there.
  // CodeMirror's own Enter then breaks the line, keeping its indentation.
  if (!m || lineInCode(state, line)) return false;
  const [, indent, marker, checkbox, content] = m;

  // If content is empty (just a prefix like "  - [ ] " or "  1. "), exit or dedent
  if (!content.trim()) {
    // Ticked items sink below the open ones, so a new item typed after the last open
    // one sits above them. Left there, the dedented (or emptied) line took the ticked
    // siblings under it as its own children; it goes past them instead.
    const tailEnd = checkedTailEnd(state, line.number, indentWidth(indent));
    if (indent[0] === "\t" || indent.length >= INDENT.length) {
      // Dedent one level, keeping the item's own kind (a tab is a level of its own: an
      // empty "\t- " used to leave the list, "\t\t- " to drop two levels); with spaces, to
      // the parent item's column, as ⇧Tab does
      const cut = indent[0] === "\t" ? 0 : cutColumns(indent, indentWidth(indent) - parentColumn((n) => state.doc.line(n).text, line.number));
      const newIndent = indent.slice(cut || dedentLength(indent));
      const prefix = /\d/.test(marker)
        ? "1. " + (checkbox ? "[ ] " : "")
        : listItemPrefix(marker, !!checkbox);
      const replacement = newIndent + prefix;
      if (tailEnd !== null) {
        dispatchPastTail(view, line, tailEnd, replacement);
        return true;
      }
      view.dispatch(withNumbering(state, {
        changes: { from: line.from, to: line.to, insert: replacement },
        selection: { anchor: line.from + replacement.length },
        userEvent: "input",
        scrollIntoView: true,
      }, (doc) => ({ touched: [line.number], ...followersOf(doc, new Map([[line.number, indentWidth(indent)]])) })));
    } else {
      // Root-level empty item — exit list
      if (tailEnd !== null) {
        dispatchPastTail(view, line, tailEnd, "");
        return true;
      }
      view.dispatch(withNumbering(state, {
        changes: { from: line.from, to: line.to, insert: "" },
        selection: { anchor: line.from },
        userEvent: "input",
        scrollIntoView: true,
      }, (doc) => ({ touched: [], ...followersOf(doc, new Map([[line.number, indentWidth(indent)]])) })));
    }
    return true;
  }

  // Caret inside the item's prefix (before its checkbox or marker, e.g. arrowed to the
  // start of the line): splitting there cut the prefix in two — `- [ ] - [ ] text`.
  // Instead an empty item opens above and this one moves down whole, caret staying
  // with its text (Obsidian does the same).
  const prefixLen = line.text.length - content.length;
  if (sel.empty && sel.from <= line.from + prefixLen) {
    const above = indent + marker + " " + (checkbox ? "[ ] " : "") + "\n";
    view.dispatch(withNumbering(state, {
      changes: { from: line.from, insert: above },
      selection: { anchor: line.from + above.length + prefixLen },
      userEvent: "input",
      scrollIntoView: true,
    }, () => ({ touched: [line.number] })));
    return true;
  }

  // Enter at the end of an item with sub-items. Put right under it, the new item came
  // out between the two, and the sub-items were the new, empty item's from then on.
  // - Collapsed: the new item goes after everything folded under it (the fold stays).
  // - Expanded: it opens the sub-list instead, as its first item and of its kind — as
  //   in Workflowy, Logseq and Notion.
  // - Text of its own under it rather than a sub-list: after all of that.
  let at = sel.from, to = sel.to;
  let prefix = indent + listItemPrefix(marker, !!checkbox);
  if (sel.empty && sel.head === line.to) {
    let hiddenTo = -1;
    foldedRanges(state).between(line.to, line.to, (from, end) => { if (from === line.to) hiddenTo = end; });
    const own = indentWidth(indent);
    const deeper = (n: number) => {
      const text = state.doc.line(n).text;
      return text.trim() !== "" && indentWidth(/^\s*/.exec(text)![0]) > own;
    };
    if (hiddenTo > line.to) {
      at = to = hiddenTo;
    } else if (line.number < state.doc.lines && deeper(line.number + 1)) {
      const child = LIST_ITEM_RE.exec(state.doc.line(line.number + 1).text);
      if (child) {
        prefix = child[1] + child[2] + " " + (child[3] ? "[ ] " : "");
      } else {
        at = to = state.doc.line(branchEnd(state.doc, line.number)).to;
      }
    }
  }
  const insert = "\n" + prefix;
  const newLine = state.doc.lineAt(at).number + 1;
  // Every Enter here scrolls to the new item, as a plain Enter does: typing a list at the
  // window's bottom edge made each new bullet below sight until a letter was typed.
  view.dispatch(withNumbering(state, {
    changes: { from: at, to, insert },
    selection: { anchor: at + insert.length },
    userEvent: "input",
    scrollIntoView: true,
  }, () => ({ touched: [newLine] })));

  return true;
}

// ── "[[" is text ─────────────────────────────────────────────────────────
// A page link goes in from "/" → Link to page, or ⌘P. Typed, "[[" came out as "[[]]",
// and the first letter inside already made a link of it: the link drew as a button and
// pushed the caret past "]]", so the rest of the word landed outside — "[[a]]bc". The
// second "[" is just a "[" now, and the "]" the first one brought along goes; a link
// typed out in full, "]]" and all, is still a link.

/** Typing "[" right after a "[": no pair, and the first one's "]" goes. Code keeps its
 *  pairs. Exported for tests — only `state` and `dispatch` are used. */
export function secondBracketInput(view: EditorView, from: number, to: number, text: string): boolean {
  if (text !== "[" || from !== to) return false;
  const { state } = view;
  if (state.sliceDoc(from - 1, from) !== "[" || posInCode(state, from)) return false;
  const paired = state.sliceDoc(from, from + 1) === "]";
  view.dispatch({ changes: { from, to: paired ? from + 1 : from, insert: "[" }, selection: { anchor: from + 1 }, userEvent: "input.type" });
  return true;
}
// Ahead of closeBrackets (basicSetup), which would pair it.
const plainDoubleBracket = Prec.high(EditorView.inputHandler.of(secondBracketInput));

// ── "-- " → "— " ───────────────────────────────────────────────────────────
// Two hyphens and a space make an em dash, as in Word and Docs. The system's own dash
// substitution stays off (lib.rs): it rewrote typing behind the editor's back, in code
// too. Not in code, where "--" is a flag ("--help"); not in "---" (a rule, the YAML
// fence) or "<!--". The dash is a step of its own: ⌘Z right after it brings "--" back.

/** Space typed right after "--": the space, then the dash. Exported for tests — only
 *  `state` and `dispatch` are used. */
export function emDashInput(view: EditorView, from: number, to: number, text: string): boolean {
  if (text !== " " || from !== to) return false;
  const { state } = view;
  if (state.sliceDoc(from - 2, from) !== "--" || /[-!<]/.test(state.sliceDoc(from - 3, from - 2))) return false;
  if (posInCode(state, from - 1)) return false;
  view.dispatch({ changes: { from, insert: " " }, selection: { anchor: from + 1 }, userEvent: "input.type" });
  view.dispatch({ changes: { from: from - 2, to: from, insert: "—" }, userEvent: "input.autocorrect" });
  return true;
}
const emDashOnSpace = EditorView.inputHandler.of(emDashInput);

/** Should typing `=` complete a highlight pair? True when exactly one `=` sits before
 *  the caret (so this keystroke makes `==`) and no `=` follows it. Pure — see tests. */
export function shouldAutoCloseHighlight(before: string, after: string): boolean {
  return /(^|[^=])=$/.test(before) && !after.startsWith("=");
}

// The pair the last `==` put in (where its opening and closing `==` start), kept while
// the caret stays between them — as closeBrackets keeps the brackets it added. Only a
// pair of our own is stepped out of: typing the closing `==` by habit gave "==hi====".
// `len`: 2 for `==yellow==`, 3 for `===red===`.
type HighlightPair = { open: number; close: number; len: number };
const setHighlightPair = StateEffect.define<HighlightPair | null>();
const highlightPairField = StateField.define<HighlightPair | null>({
  create: () => null,
  update(pair, tr) {
    for (const e of tr.effects) if (e.is(setHighlightPair)) return e.value;
    if (!pair) return null;
    const open = tr.changes.mapPos(pair.open, -1);
    const close = tr.changes.mapPos(pair.close, 1); // text typed at the close goes inside
    const head = tr.state.selection.main.head;
    const run = "=".repeat(pair.len);
    const intact = tr.state.sliceDoc(open, open + pair.len) === run && tr.state.sliceDoc(close, close + pair.len) === run;
    return intact && head >= open + pair.len && head <= close ? { open, close, len: pair.len } : null;
  },
});

/** A typed `=`. The second of a pair auto-closes it into `==|==`, mirroring what
 *  closeBrackets does for `[` and `(` (Markdown's highlight marker isn't a bracket, so
 *  CM6 never paired it on its own); not in code, where `a == b` is an operator. At the
 *  close of a pair it put in: `=` right after the opening of `==|==` makes the red pair
 *  `===|===` (alone on a line under text, a setext underline: the run `===`), and one
 *  more `=` there a plain run `====`, not seven;
 *  the closing marker typed by habit ("==hi=|==", "===hi==|===") steps the caret out
 *  ("==hi==|"), as over a `)`. Exported for tests — only `state` and `dispatch` are used. */
export function highlightInput(view: EditorView, from: number, to: number, text: string): boolean {
  if (text !== "=" || from !== to) return false;
  const { state } = view;
  // The `=` before the caret, as emDashInput does: posInCode(from) enters a code span
  // that starts at the caret, so "text =|`code`" counted as code and stopped pairing.
  if (posInCode(state, from - 1)) return false;
  const pair = state.field(highlightPairField, false);
  if (pair && from === pair.close) {
    if (pair.close === pair.open + pair.len) {
      // Alone on a line right under text it's a setext underline ("Title" over "==="):
      // a run, as before, not a red pair.
      const line = state.doc.lineAt(from);
      const underText = line.from === pair.open && line.to === pair.close + 2 && line.number > 1 && state.doc.line(line.number - 1).text.trim() !== "";
      if (pair.len === 2 && underText) {
        view.dispatch({ changes: { from, to: from + 2, insert: "=" }, selection: { anchor: from + 1 }, effects: setHighlightPair.of(null), userEvent: "input.type" });
      } else if (pair.len === 2) {
        // `==|==` → `===|===`: the typed `=` plus a closing `===` in place of `==`.
        view.dispatch({ changes: { from, to: from + 2, insert: "====" }, selection: { anchor: from + 1 }, effects: setHighlightPair.of({ open: from - 2, close: from + 1, len: 3 }), userEvent: "input.type" });
      } else {
        view.dispatch({ changes: { from, to: from + 3, insert: "=" }, selection: { anchor: from + 1 }, effects: setHighlightPair.of(null), userEvent: "input.type" });
      }
      return true;
    }
    // The `=`s typed just before the caret inside the pair: one short of the marker, this
    // one completes it — they go, and the caret steps over the closing marker.
    const typed = /=*$/.exec(state.sliceDoc(pair.open + pair.len, from))![0].length;
    if (typed === pair.len - 1) {
      view.dispatch({ changes: { from: from - typed, to: from }, selection: { anchor: from - typed + pair.len }, effects: setHighlightPair.of(null), userEvent: "input.type" });
      return true;
    }
    return false; // an `=` inside the highlight ("==a=1==")
  }
  const line = state.doc.lineAt(from);
  if (!shouldAutoCloseHighlight(state.sliceDoc(line.from, from), state.sliceDoc(from, line.to))) return false;
  view.dispatch({
    changes: { from, to, insert: "===" }, // the typed `=` plus the closing pair
    selection: { anchor: from + 1 },
    effects: setHighlightPair.of({ open: from - 1, close: from + 1, len: 2 }),
    userEvent: "input.type",
  });
  return true;
}
export const highlightAutoClose: Extension = [highlightPairField, EditorView.inputHandler.of(highlightInput)];

/** The last line nested under line `n` (1-based) — the deeper-indented ones below it,
 *  blank lines between them included — or `n` itself when nothing is. */
function branchEnd(doc: Text, n: number): number {
  const own = indentWidth(/^\s*/.exec(doc.line(n).text)![0]);
  let last = n;
  for (let k = n + 1; k <= doc.lines; k++) {
    const text = doc.line(k).text;
    if (text.trim() === "") continue;
    if (indentWidth(/^\s*/.exec(text)![0]) <= own) break;
    last = k;
  }
  return last;
}

// Tab and ⇧Tab move a list item with everything nested under it, as in Workflowy,
// Logseq, Notion and ⌥↑/↓ here. Moving the line alone left its sub-items behind: they
// went to the item above, or, on ⇧Tab, stayed deeper and became its siblings' children.

/** The last line a selection takes in: one that ends at the start of the next line (a
 *  triple click, ⇧↓) doesn't take that line — Tab indented it too. */
function selectionLastLine(state: EditorState): Line {
  const sel = state.selection.main;
  const line = state.doc.lineAt(sel.to);
  return !sel.empty && sel.to === line.from && line.from > sel.from ? state.doc.line(line.number - 1) : line;
}

/** A line's quote or callout marks ("> ", "> > "), "" for none. */
const quotePrefix = (text: string) => /^[ \t]*(?:>[ \t]?)+/.exec(text)?.[0] ?? "";
const quoteDepth = (prefix: string) => prefix.split(">").length - 1;

/** The lines Tab and ⇧Tab work on, read past the quote marks of line `n`: a list in a
 *  callout nests after its "> " — Tab pushed the "> " itself right, and at four spaces
 *  the line left the callout. A line of another quote depth reads as text that ends the
 *  list. `from` is where a line's own text starts. Null `n`: the lines as they are (a
 *  selection over several). */
function listLinesFrom(state: EditorState, n: number | null): { quoted: boolean; text: (k: number) => string; from: (k: number) => number } {
  const depth = n === null ? 0 : quoteDepth(quotePrefix(state.doc.line(n).text));
  if (depth === 0) return { quoted: false, text: (k) => state.doc.line(k).text, from: (k) => state.doc.line(k).from };
  return {
    quoted: true,
    text: (k) => { const t = state.doc.line(k).text, q = quotePrefix(t); return quoteDepth(q) === depth ? t.slice(q.length) : "\u0000"; },
    from: (k) => { const l = state.doc.line(k); return l.from + quotePrefix(l.text).length; },
  };
}

/** `branchEnd` over lines read by `text`. */
function branchEndIn(text: (k: number) => string, total: number, n: number): number {
  const own = indentWidth(/^\s*/.exec(text(n))![0]);
  let last = n;
  for (let k = n + 1; k <= total; k++) {
    const t = text(k);
    if (t.trim() === "") continue;
    if (indentWidth(/^\s*/.exec(t)![0]) <= own) break;
    last = k;
  }
  return last;
}

/** Tab with the caret off a list line (or in code): an indent at the caret, as in a text
 *  editor — indenting the whole line pushed code under the caret along (python's
 *  "    return a" went to six spaces). In text, never one that turns the line into an
 *  indented code block: drawn as text here, it was code in Obsidian and GitHub, and ⌘L,
 *  links and marks stopped working on it. */
function tabAtCaret(view: EditorView): boolean {
  const { state } = view;
  if (state.readOnly) return false;
  const at = state.selection.main.head;
  const line = state.doc.lineAt(at);
  const leading = /^\s*/.exec(line.text)![0];
  // A code block, by the line's text: in the indent of a 4-space code line the caret is in
  // no code node yet, and Tab there was refused as making code. Not inline code at the
  // caret: before "`npm i` to install" Tab made the line an indented code block.
  const inCode = lineInCode(state, line);
  // At the end of a line of text a tab, as Obsidian puts in: two spaces there are a hard
  // line break in Markdown (a <br> in Obsidian and GitHub), a tab isn't.
  const col = at - line.from;
  const atTextEnd = !inCode && line.text.slice(col).trim() === "" && line.text.slice(0, col).replace(/^[\s>]*/, "") !== "";
  const unit = atTextEnd || (inCode && leading.includes("\t")) ? "\t" : INDENT;
  const tr = state.update({ changes: { from: at, insert: unit }, selection: { anchor: at + unit.length }, scrollIntoView: true, userEvent: "input.indent" });
  if (!inCode && indentMakesCode(tr)) return true;
  view.dispatch(tr);
  return true;
}

/** Whether an indent turns a line of text into an indented code block it wasn't: drawn as
 *  text here, it was code in Obsidian and GitHub, and ⌘L, links and marks stopped working
 *  on it. Code already may go deeper. Only an indent in front of a line's text (a quote's
 *  marks may come first) can do it, so that's where each changed line is read. */
function indentMakesCode(tr: Transaction): boolean {
  const old = tr.startState, next = tr.state;
  if (next.doc.lines !== old.doc.lines) return false;
  const lines: number[] = [];
  tr.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
    for (let n = next.doc.lineAt(fromB).number; n <= next.doc.lineAt(toB).number; n++) if (lines[lines.length - 1] !== n) lines.push(n);
  });
  if (lines.length === 0) return false;
  const upTo = next.doc.line(lines[lines.length - 1]).to;
  const codeAt = (tree: ReturnType<typeof syntaxTree> | null, l: Line) => {
    const at = l.from + /^[\s>]*/.exec(l.text)![0].length;
    for (let n = tree?.resolveInner(at, 1) ?? null; n; n = n.parent) if (n.name === "CodeBlock") return true;
    return false;
  };
  const newTree = ensureSyntaxTree(next, upTo, 200), oldTree = ensureSyntaxTree(old, Math.min(upTo, old.doc.length), 200);
  return lines.some((n) => {
    const l = next.doc.line(n);
    return l.text.replace(/^[\s>]*/, "") !== "" && codeAt(newTree, l) && !codeAt(oldTree, old.doc.line(n));
  });
}

/** CodeMirror's indent of the selected lines, refused where it makes text code (indentMakesCode). */
function indentMoreInText(view: EditorView): boolean {
  const got: { tr?: Transaction } = {};
  if (!indentMore({ state: view.state, dispatch: (tr) => { got.tr = tr; } }) || !got.tr) return false;
  if (!indentMakesCode(got.tr)) view.dispatch(got.tr);
  return true;
}

/** Tab: one level in. On a list line the item takes its sub-items along; a selection
 *  takes every line in it, and the sub-items of the last ones. Exported for tests. */
export function indentListLines(view: EditorView): boolean {
  const { state } = view;
  // Several carets: CodeMirror's own indent takes every caret's lines — this took the main one's.
  if (state.selection.ranges.length > 1) return indentMore(view);
  const sel = state.selection.main;
  const firstLine = state.doc.lineAt(sel.from);
  const lastLine = selectionLastLine(state);
  const multiLine = firstLine.number !== lastLine.number;
  const lines = listLinesFrom(state, multiLine ? null : firstLine.number);
  const head = lines.text(firstLine.number);
  // Off a list, or in code (a YAML "- x" got a tab, which YAML forbids): an indent at the
  // caret; a selection indents its lines.
  const inCode = lineInCode(state, { from: lines.from(firstLine.number), text: head });
  if (!multiLine && (inCode || !LIST_LINE_RE.test(head))) return sel.empty ? tabAtCaret(view) : inCode ? indentMore(view) : indentMoreInText(view);
  if (inCode) return indentMore(view);
  let last = lastLine.number;
  for (let n = firstLine.number; n <= lastLine.number; n++) {
    if (LIST_LINE_RE.test(lines.text(n))) last = Math.max(last, branchEndIn(lines.text, state.doc.lines, n));
  }
  const changes: { from: number; to: number; insert: string }[] = [];
  const oldIndent = new Map<number, number>();
  const docUnit = docIndentUnit(lines.text, state.doc.lines);
  // An item nests under the item above it at its level (nestColumn) — with spaces, at
  // that item's text, its branch moving as far. A list's first item has nothing to nest
  // under and stays: indented, it was a code block or the paragraph's text elsewhere.
  const nest = LIST_LINE_RE.test(head) ? nestColumn(lines.text, firstLine.number) : null;
  if (!multiLine && nest === null) return true;
  const spaces = nest === null || indentUnit(head, docUnit) !== INDENT ? INDENT : " ".repeat(nest - indentWidth(/^\s*/.exec(head)![0]));
  for (let n = firstLine.number; n <= last; n++) {
    const text = lines.text(n);
    if (text.trim() === "") continue;
    const unit = indentUnit(text, docUnit);
    changes.push({ from: lines.from(n), to: lines.from(n), insert: unit === INDENT ? spaces : unit });
    oldIndent.set(n, indentWidth(/^\s*/.exec(text)![0]));
  }
  if (changes.length === 0) return true;
  const tr = state.update(lines.quoted ? { changes } : withNumbering(state, { changes },
    (doc) => ({ touched: [...oldIndent.keys()], ...followersOf(doc, oldIndent) })));
  // A selection from a list's first item (or a paragraph) went in as far as code: refused,
  // as Tab on that one line is.
  if (!indentMakesCode(tr)) view.dispatch(tr);
  return true;
}

/** ⇧Tab: one level out, an item with its sub-items — with spaces, to its parent item's
 *  column (parentColumn). An item already at the left wall stays, and its sub-items with
 *  it — they don't come out from under it. Exported for tests. */
export function outdentListLines(view: EditorView): boolean {
  const { state } = view;
  if (state.selection.ranges.length > 1) return indentLess(view);
  const sel = state.selection.main;
  const firstLine = state.doc.lineAt(sel.from);
  const lastLine = selectionLastLine(state);
  const multiLine = firstLine.number !== lastLine.number;
  const lines = listLinesFrom(state, multiLine ? null : firstLine.number);
  const first = lines.text(firstLine.number);
  if (lineInCode(state, { from: lines.from(firstLine.number), text: first }) || (!multiLine && !LIST_LINE_RE.test(first))) return indentLess(view);
  const changes: { from: number; to: number; insert: string }[] = [];
  const oldIndent = new Map<number, number>();
  for (let n = firstLine.number; n <= lastLine.number; ) {
    const head = lines.text(n);
    const isItem = LIST_LINE_RE.test(head);
    const end = isItem ? branchEndIn(lines.text, state.doc.lines, n) : n;
    const headLeading = /^\s*/.exec(head)![0];
    if (headLeading) {
      const cols = isItem && headLeading[0] !== "\t" ? indentWidth(headLeading) - parentColumn(lines.text, n) : 0;
      for (let k = n; k <= end; k++) {
        const text = lines.text(k);
        const leading = /^\s*/.exec(text)![0];
        if (!leading || text.trim() === "") continue;
        changes.push({ from: lines.from(k), to: lines.from(k) + (cutColumns(leading, cols) || dedentLength(leading)), insert: "" });
        oldIndent.set(k, indentWidth(leading));
      }
    }
    n = end + 1;
  }
  if (changes.length) view.dispatch(lines.quoted ? { changes } : withNumbering(state, { changes },
    (doc) => ({ touched: [...oldIndent.keys()], ...followersOf(doc, oldIndent) })));
  return true;
}

export const listIndentKeymap = keymap.of([
  { key: "Tab", run: indentListLines },
  { key: "Shift-Tab", run: outdentListLines },
  { key: "Backspace", run: headingBackspace },
  { key: "Backspace", run: listMarkerBackspace },
  { key: "Enter", run: fenceEnter },
  { key: "Enter", run: listEnter },
  { key: "Enter", run: quoteEnter },
  { key: "Shift-Enter", run: quoteShiftEnter },
  { key: "Shift-Enter", run: listShiftEnter },
]);

// ── List indent guide lines ────────────────────────────────────────────────

const GUIDE_COLOR = "#a4650040";
const GUIDE_MAX_LEVEL = 5;

/** Columns per nesting level: four in a list indented with tabs (a tab is drawn four
 *  wide), two with spaces. Read off the line's own indent. */
export function listGuideStep(text: string): number {
  return /^\s*/.exec(text)![0].includes("\t") ? 4 : 2;
}

/** Nesting level of a list line (0 = top level), or null if it isn't a list item. A tab
 *  counts as a level of its own — counting spaces only, a list indented with tabs (as
 *  Obsidian writes them) got no guides at all. */
export function listGuideLevel(text: string): number | null {
  const m = text.match(/^(\s*)([-*+]|\d+(?:\.\d+)*\.)\s/);
  if (!m) return null;
  return Math.min(Math.floor(indentWidth(m[1]) / listGuideStep(text)), GUIDE_MAX_LEVEL);
}

/** One 1px vertical rule at the given nesting level, as a background layer. */
function guideLayer(level: number, step: number): string {
  const x = `calc(20px + ${(level - 1) * step}ch)`;
  const x1 = `calc(21px + ${(level - 1) * step}ch)`;
  return `linear-gradient(to right, transparent ${x}, ${GUIDE_COLOR} ${x}, ${GUIDE_COLOR} ${x1}, transparent ${x1})`;
}

/** Inline background for a list line: a full-height rule per level it sits under,
 *  plus — when the next line is deeper — a half-height stub in the lower half of
 *  this line, so the children's rule starts at their parent instead of floating
 *  as a detached segment. Built inline rather than via `cm-list-guide-N` classes
 *  because background-image layers from separate CSS rules can't be merged. */
export function listGuideStyle(level: number | null, nextLevel: number | null, step = 2): string | null {
  if (level === null) return null;
  const layers: string[] = [];
  const sizes: string[] = [];
  const positions: string[] = [];
  for (let i = 1; i <= level; i++) {
    layers.push(guideLayer(i, step));
    sizes.push("100% 100%");
    positions.push("0 0");
  }
  if (nextLevel !== null && nextLevel > level && level + 1 <= GUIDE_MAX_LEVEL) {
    layers.push(guideLayer(level + 1, step));
    sizes.push("100% 50%");
    positions.push("0 100%");
  }
  if (!layers.length) return null;
  return `background-image: ${layers.join(", ")}; background-size: ${sizes.join(", ")};`
    + ` background-position: ${positions.join(", ")}; background-repeat: no-repeat;`;
}

function buildListGuideDecos(view: EditorView): DecorationSet {
  const { state } = view;
  const decos: Range<Decoration>[] = [];
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);
      const next = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null;
      const style = listGuideStyle(listGuideLevel(line.text), next ? listGuideLevel(next.text) : null, listGuideStep(line.text));
      if (style) {
        decos.push(Decoration.line({ class: "cm-list-guide", attributes: { style } }).range(line.from));
      }
      pos = line.to + 1;
    }
  }
  return Decoration.set(decos);
}

const listIndentGuidePlugin = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = buildListGuideDecos(view); markDrawn(this, view); }
  update(u: ViewUpdate) {
    if (u.docChanged || viewportMoved(this, u)) { this.decorations = buildListGuideDecos(u.view); markDrawn(this, u.view); }
  }
}, { decorations: v => v.decorations });

/** A list item's marker and a task's box: drawn as a bullet, a number or a checkbox. */
const LIST_MARKER_RE = /^\s*(?:[-*+]|\d+(?:\.\d+)*\.)\s+(?:\[[ xX]\](?=\s|$))?/;

/** What the other occurrences of the selection `from`–`to` are found by — its text, in
 *  any case — or null when they aren't outlined: a selection over more than one line,
 *  or one starting in a list item's marker (a drag to the left over a task takes in its
 *  "- [ ]", and every item of a checklist with the same text got outlined, box and all),
 *  or one without a letter or digit ("-", "|", "#" match markup all over the note).
 *  Pure — see tests. */
export function selectionMatchQuery(doc: Text, from: number, to: number): string | null {
  if (from === to || to - from > 200) return null;
  const line = doc.lineAt(from);
  if (to > line.to) return null;
  const marker = LIST_MARKER_RE.exec(line.text);
  if (marker && from < line.from + marker[0].length) return null;
  const query = doc.sliceString(from, to);
  return /[\p{L}\p{N}]/u.test(query) ? query : null;
}

/** Where the outlines go: each match of `query` in the `ranges` on screen, in any case,
 *  but the selection itself — by the find bar's matcher (findMatches). Offsets into a
 *  lowercased copy of the text slid one character right per "İ" before them (it lowers
 *  to two code units). Pure — see tests. */
export function selectionMatchRanges(doc: Text, ranges: readonly { from: number; to: number }[], query: string, sel: { from: number; to: number }): { from: number; to: number }[] {
  const out: { from: number; to: number }[] = [];
  for (const { from, to } of ranges) {
    for (const idx of findMatches(doc.sliceString(from, to), query)) {
      const m = { from: from + idx, to: from + idx + query.length };
      if (m.from !== sel.from || m.to !== sel.to) out.push(m);
    }
  }
  return out;
}

// The class is our own: basicSetup's highlightSelectionMatches marks every selection's
// matches, case-sensitive and over lines, as `cm-selectionMatch` — that one is drawn as
// nothing (EditorPane's theme).
const caseInsensitiveSelectionHighlight = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = this.build(view); markDrawn(this, view); }
  update(u: ViewUpdate) {
    if (u.selectionSet || u.docChanged || viewportMoved(this, u)) { this.decorations = this.build(u.view); markDrawn(this, u.view); }
  }
  build(view: EditorView): DecorationSet {
    const { state } = view;
    const sel = state.selection.main;
    const query = selectionMatchQuery(state.doc, sel.from, sel.to);
    if (query === null) return Decoration.none;
    const deco = selectionMatchRanges(state.doc, view.visibleRanges, query, sel).map((m) => Decoration.mark({ class: "cm-textMatch" }).range(m.from, m.to));
    return Decoration.set(deco, true);
  }
}, { decorations: v => v.decorations });

// ── GFM tables ────────────────────────────────────────────────────────────────
// Render pipe tables (Obsidian reading-mode / Jira style) as a real <table> when
// the cursor isn't inside the block; editing a row reveals the raw markdown.

type TableBlock = { from: number; to: number; fromLine: number; toLine: number; lines: string[]; config: TableColConfig | null; configLineNo: number };

// Column config lives on a line of its own right above the header:
//   <!-- table-columns: {…} -->
//   | Name | Status |
//   | --- | --- |
// The one place GFM leaves a table intact: appended to the delimiter row (its home
// before 04.10.2026) it stopped being a delimiter, and Obsidian and GitHub showed the
// whole table as a paragraph. The line is hidden here, and the table's guards count it
// as part of the table, so edits around it can't glue it to the header or the line
// above (what drove it off this line in June). Older homes — the delimiter row, glued
// to the header, stuck to the end of the line above — are still read, and
// tableConfigMoves brings them here.

/** The config comment at the end of `text` (or all of it), split off. What
 *  /^(.*?)\s*(<!--\s*table-columns:\s*.*?\s*-->)\s*$/ took: from the first comment
 *  whose JSON, up to the closing `-->`, holds no line break; nor may the text before it. */
export function splitDelimiterConfig(text: string): { delim: string; config: TableColConfig | null } {
  const none = { delim: text, config: null };
  if (!text.includes(CONFIG_KEY)) return none;
  const end = text.trimEnd().length;
  if (!text.endsWith(CONFIG_CLOSE, end)) return none;
  const close = end - CONFIG_CLOSE.length;
  const lastBreak = lastLineBreak(text, blanksBefore(text, close));
  for (let open = text.indexOf(CONFIG_OPEN); open >= 0 && open < close; open = text.indexOf(CONFIG_OPEN, open + 1)) {
    const key = skipBlanks(text, open + CONFIG_OPEN.length);
    if (!text.startsWith(CONFIG_KEY, key)) continue;
    const json = skipBlanks(text, key + CONFIG_KEY.length, close);
    if (json < close && lastBreak >= json) continue;
    const delimEnd = blanksBefore(text, open);
    if (nextLineBreak(text, 0) < delimEnd) return none;
    return { delim: text.slice(0, delimEnd), config: parseTableConfig(text.slice(open, end)) };
  }
  return none;
}

/** The config line right above header line `headerNo` (1-based), or -1. */
export function configLineAbove(doc: Text, headerNo: number): number {
  if (headerNo <= 1) return -1;
  const { delim, config } = splitDelimiterConfig(doc.line(headerNo - 1).text);
  return config && delim.trim() === "" ? headerNo - 1 : -1;
}

/** The edits that bring every table's column config home (see above) — off the
 *  delimiter row, the header's front or the end of the line above, onto a line of its
 *  own above the header, merged into one already there. Pure — see tests. */
export function tableConfigMoves(doc: Text): { from: number; to: number; insert: string }[] {
  const changes: { from: number; to: number; insert: string }[] = [];
  let inFence = false;
  for (let i = 1; i < doc.lines; i++) {
    const line = doc.line(i);
    if (/^\s*(```|~~~)/.test(line.text)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const delim = doc.line(i + 1);
    if (!line.text.includes("|") || !isTableDelimiter(delim.text)) continue;
    const home = configLineAbove(doc, i);
    let found: TableColConfig | null = null;
    const onDelim = splitDelimiterConfig(delim.text);
    if (onDelim.config) {
      found = onDelim.config;
      changes.push({ from: delim.from, to: delim.to, insert: onDelim.delim.trimEnd() });
    }
    const glued = parseTableConfigPrefix(line.text);
    const gluedLen = glued ? line.text.length - glued.rest.length : 0;
    if (glued) found = { ...glued.config, ...found };
    if (home < 0 && i > 1) {
      const prev = doc.line(i - 1);
      const stuck = splitDelimiterConfig(prev.text);
      if (stuck.config && stuck.delim.trim() !== "") {
        found = { ...stuck.config, ...found };
        changes.push({ from: prev.from, to: prev.to, insert: stuck.delim.trimEnd() });
      }
    }
    if (!found) continue;
    if (home > 0) {
      const homeLine = doc.line(home);
      const merged = { ...splitDelimiterConfig(homeLine.text).config, ...found };
      changes.push({ from: homeLine.from, to: homeLine.to, insert: serializeTableConfig(merged) });
      if (gluedLen) changes.push({ from: line.from, to: line.from + gluedLen, insert: "" });
    } else {
      changes.push({ from: line.from, to: line.from + gluedLen, insert: `${serializeTableConfig(found)}\n` });
    }
  }
  return changes;
}

/** A table block as the column window gets it — from its config line, if it has one,
 *  to its last row — in parts, the config read from wherever it sits. */
export function splitTableBlock(raw: string): { header: string; delim: string; rows: string[]; config: TableColConfig } {
  const lines = raw.split("\n");
  let config: TableColConfig = {};
  const first = splitDelimiterConfig(lines[0] ?? "");
  if (first.config && first.delim.trim() === "") { config = first.config; lines.shift(); }
  const glued = parseTableConfigPrefix(lines[0] ?? "");
  const onDelim = splitDelimiterConfig(lines[1] ?? "");
  return {
    header: glued ? glued.rest : (lines[0] ?? ""),
    delim: onDelim.delim,
    rows: lines.slice(2),
    config: { ...config, ...glued?.config, ...onDelim.config },
  };
}

/** The block back as text: the config on its own line above the header (no line for
 *  an empty one), then the header, the delimiter and the rows. */
export function joinTableBlock(header: string, delim: string, rows: string[], config: TableColConfig): string {
  const head = Object.keys(config).length > 0 ? [serializeTableConfig(config)] : [];
  return [...head, header, delim.trimEnd(), ...rows].join("\n");
}

// A delimiter row: must contain a pipe (so a lone "---" stays an HR/setext rule)
// and only dashes/colons/spaces/pipes (after any trailing config comment is split off).
// Exported for tests.
export function isTableDelimiter(text: string): boolean {
  const { delim } = splitDelimiterConfig(text);
  return delim.includes("|") && isDelimiterRow(delim);
}

function parseAligns(delim: string): ("left" | "center" | "right" | "")[] {
  return parseTableRow(delim).map((c) => {
    const l = c.startsWith(":");
    const r = c.endsWith(":");
    return l && r ? "center" : r ? "right" : l ? "left" : "";
  });
}

const unescapePipe = (s: string) => s.replace(/\\\|/g, "|");

/** Minimal inline renderer for a table cell: links, bold, code, else text.
 *  Cells with `<br>` line breaks and/or list items are rendered line-by-line
 *  (bullets/checkboxes get glyphs; checkboxes toggle in place). */
function renderCellInto(el: HTMLElement, src: string, option?: ColOption, view?: EditorView): void {
  el.classList.remove("cm-cell-control");
  if (option) {
    const chip = document.createElement("span");
    chip.className = "cm-table-chip";
    chip.textContent = src;
    applyChipStyle(chip, option.color);
    el.appendChild(chip);
    return;
  }
  const cellLines = parseCellLines(src);
  if (cellLines.length > 1 || cellLines[0].kind !== "text") {
    cellLines.forEach((ln, idx) => {
      const row = document.createElement("div");
      row.className = "cm-table-cell-line";
      if (ln.kind === "check") {
        const cb = document.createElement("span");
        cb.className = "cm-table-check" + (ln.checked ? " checked" : "");
        cb.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
        cb.addEventListener("click", (e) => {
          e.stopPropagation();
          if (view) toggleCheckboxInCell(view, el, idx);
        });
        row.appendChild(cb);
        if (ln.checked) row.classList.add("cm-table-line-done");
      } else if (ln.kind === "bullet") {
        const dot = document.createElement("span");
        dot.className = "cm-table-bullet";
        dot.textContent = "•";
        row.appendChild(dot);
      }
      renderInlineInto(row, ln.content, view);
      el.appendChild(row);
    });
    return;
  }
  renderInlineInto(el, src, view);
}

/** Locate the cell's table coordinates from its data attributes and flip the
 *  checkbox on the given line straight in the document. */
function toggleCheckboxInCell(view: EditorView, cell: HTMLElement, lineIdx: number): void {
  const row = parseInt(cell.dataset.row ?? "", 10);
  const col = parseInt(cell.dataset.col ?? "", 10);
  if (isNaN(row) || isNaN(col)) return;
  // A cell open elsewhere lands first — its commit may rebuild this very table.
  const table = afterOpenCell(view, cell.closest<HTMLTableElement>("table"));
  if (!table) return;
  const { headerNo, totalLines } = tableGeom(view, table);
  if (row >= totalLines) return;
  const line = view.state.doc.line(headerNo + row);
  const raw = unescapePipe(parseTableRow(line.text)[col] ?? "");
  const next = toggleCellCheckbox(raw, lineIdx);
  if (next === raw) return;
  const changes = cellChange(view, headerNo, row, col, next);
  if (changes.length) view.dispatch({ changes, userEvent: "input" });
}

// Inline markdown a cell renders. A pipe inside a cell comes escaped — `[[Note\|Alias]]`,
// `![[pic.png\|200]]`, as Obsidian and the cell editor write them — so names stop before
// the backslash. Bold, italic, strikethrough and highlight nest (their text renders too).
// No "[" inside a link's parts (text, URL, name, alias): with one allowed, every "[" of a
// long run read on to the cell's end, quadratic in its length. A link starts after the
// last "[" before it — `[[[Note]]]` is "[", the Note button, "]".
const CELL_INLINE_RE = new RegExp([
  /\[([^[\]]+)\]\(([^)[]+)\)/.source, // 1-2 [text](url)
  /(https?:\/\/[^\s|]+)/.source, // 3 bare url
  /\*\*([^*]+)\*\*/.source, // 4 bold
  /`([^`]+)`/.source, // 5 code
  /\[\[([^[\]|\\]+)(?:\\?\|([^[\]]+))?\]\]/.source, // 6-7 wiki link, alias
  /!\[\[([^[\]|\\]+)(?:\\?\|(\d+)(?:x\d+)?)?\]\]/.source, // 8-9 vault image, width (Obsidian's |WxH by its width, as EMBED_RE)
  /\*([^*\s][^*]*?)\*/.source, // 10 italic
  /~~([^~]+)~~/.source, // 11 strikethrough
  /==([^=]+)==/.source, // 12 highlight
  /===([^=]+)===/.source, // 13 red highlight (at its start the yellow one finds no text and fails)
].join("|"), "g");

// A cell longer than this shows as plain text: no one formats a page of text inside a
// cell, and a note can't make a table slow to draw by stuffing one.
const CELL_INLINE_MAX = 4096;

/** The inline markdown in a cell's text, match by match. Exported for tests. */
export function cellInlineMatches(src: string): RegExpExecArray[] {
  return src.length > CELL_INLINE_MAX ? [] : [...src.matchAll(CELL_INLINE_RE)];
}

/** The corner grip a picture has in the text, for a picture in a cell: drag it, and the
 *  width lands in the cell as `![[pic.png\|240]]`. `src` is the embed as the row holds it. */
function cellImageGrip(view: EditorView, img: HTMLImageElement, src: string, name: string): HTMLElement {
  const grip = document.createElement("span");
  grip.className = "cm-image-resize-handle";
  grip.title = t("Drag to resize");
  grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation(); // not a click into the cell — that opens its editor
    if (isSecondaryPress(e)) return; // the menu's press: it wrote a width, moved or not
    const cell = grip.closest<HTMLElement>("[data-row][data-col]");
    const table = grip.closest<HTMLTableElement>("table.cm-live-table");
    const outer = table?.parentElement;
    if (!cell || !table || !outer) return;
    const row = parseInt(cell.dataset.row!), col = parseInt(cell.dataset.col!);
    // Which of the cell's pictures: the same embed can sit in one cell twice.
    const nth = Array.from(cell.querySelectorAll<HTMLImageElement>("img.cm-table-img")).filter((i) => i.dataset.src === src).indexOf(img);
    if (nth < 0) return;
    const chrome = boxChromeWidth(cell);
    const colEl = table.querySelector("colgroup")?.children[col] as HTMLElement | undefined;
    const maxW = Math.max(50, renderedWidth(outer) - boxChromeWidth(outer) - chrome);
    const startX = e.clientX, startW = img.offsetWidth;
    const widthAt = (x: number) => Math.round(Math.min(maxW, Math.max(50, startW + toCssPx(x - startX))));
    const onMove = (ev: MouseEvent) => {
      const w = widthAt(ev.clientX);
      img.style.width = `${w}px`;
      img.style.maxHeight = "none";
      // A pinned column doesn't grow for its content: it widens with the picture.
      if (table.style.tableLayout === "fixed" && colEl && parseFloat(colEl.style.width) < w + chrome) colEl.style.width = `${w + chrome}px`;
    };
    const onUp = (ev: MouseEvent) => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      const w = widthAt(ev.clientX);
      const live = afterOpenCell(view, table); // a cell typed into meanwhile lands first
      if (!live?.isConnected) return;
      const { headerNo } = tableGeom(view, live);
      if (headerNo + row > view.state.doc.lines) return;
      const line = view.state.doc.line(headerNo + row);
      const span = cellSpans(line.text)[col];
      if (!span) return;
      const text = line.text.slice(span.from, span.to);
      let at = -1;
      for (let k = 0; k <= nth; k++) { at = text.indexOf(src, at + 1); if (at < 0) return; }
      // A column sized by hand keeps its size across the rebuild — make room in it.
      const saved = _colWidths.get(view)?.get(headerKey(view.state.doc.line(headerNo).text));
      if (saved?.[col] && parseFloat(saved[col]) < w + chrome) saved[col] = `${w + chrome}px`;
      const from = line.from + span.from + at;
      view.dispatch({ changes: { from, to: from + src.length, insert: serializeEmbed(name, w).replace("|", "\\|") }, userEvent: "input" });
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  return grip;
}

/** Styled text that may hold more of it: the inner markdown renders too. */
function renderStyled(el: HTMLElement, tag: string, cls: string, inner: string, view?: EditorView): void {
  const span = document.createElement(tag);
  if (cls) span.className = cls;
  renderInlineInto(span, inner, view);
  el.appendChild(span);
}

// Blob URLs of cell pictures by file, shared by every table. Each edit rebuilds the
// table, and a fresh URL per rebuild left the picture blank until the file was read
// again: the row collapsed, then sprang back open. A URL the page has already shown
// comes back at once, size and all. The least recently used go past a few dozen; a
// picture overwritten under the same name shows the old one until then.
const _cellImageUrls = new Map<string, string>();
const CELL_IMAGE_URLS_KEPT = 48;

function cellImageUrl(path: string, data: Uint8Array): string {
  const known = _cellImageUrls.get(path);
  if (known) return known;
  const url = URL.createObjectURL(new Blob([data], { type: imageMime(path) }));
  _cellImageUrls.set(path, url);
  if (_cellImageUrls.size > CELL_IMAGE_URLS_KEPT) {
    const oldest = _cellImageUrls.keys().next().value as string;
    URL.revokeObjectURL(_cellImageUrls.get(oldest)!);
    _cellImageUrls.delete(oldest);
  }
  return url;
}

/** A vault image in a cell, read like the note's own embeds (by name, from the note's
 *  folder outward). */
function loadCellImage(view: EditorView, img: HTMLImageElement, name: string): void {
  const { filePath } = view.state.field(imageContextField);
  const path = resolveVaultImage(vaultImagesFor(view), name, filePath || null);
  const missing = () => { img.alt = t("[not found: {src}]", { src: name }); };
  if (!path) { missing(); return; }
  const known = _cellImageUrls.get(path);
  if (known) {
    _cellImageUrls.delete(path); // most recently used goes last
    _cellImageUrls.set(path, known);
    img.src = known;
    return;
  }
  readFile(path).then((data) => { img.src = cellImageUrl(path, data); }).catch(missing);
}

function renderInlineInto(el: HTMLElement, src: string, view?: EditorView): void {
  let last = 0;
  for (const m of cellInlineMatches(src)) {
    if (m.index > last) el.appendChild(document.createTextNode(unescapePipe(src.slice(last, m.index))));
    if (m[1] !== undefined) {
      const url = m[2];
      // Only a web or mail address opens, as in the text. Any other ("Notes/a.md", an
      // "#anchor") is a span: as an <a> it swallowed the click, which then opened
      // neither the address nor the cell for editing.
      const web = /^(https?:\/\/|mailto:)/i.test(url);
      const a: HTMLElement = document.createElement(web ? "a" : "span");
      a.textContent = m[1];
      a.className = "cm-live-link";
      if (web) {
        a.style.cursor = "pointer";
        a.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
          // The left button only: a right-click is for the table's menu, not a visit.
          if (isSecondaryPress(e)) return;
          openUrl(url).catch(console.error);
        });
      }
      el.appendChild(a);
    } else if (m[3] !== undefined) {
      // The sentence's full stop or closing bracket isn't the address's (trimUrlTail, as
      // in the text): "see https://a.com/x." opened ".../x." — the tail stays text.
      const rawUrl = trimUrlTail(m[3]) || m[3];
      const a = document.createElement("a");
      a.textContent = shortenUrl(rawUrl);
      a.title = rawUrl;
      a.className = "cm-live-link";
      a.style.cursor = "pointer";
      a.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isSecondaryPress(e)) return; // as above
        openUrl(rawUrl).catch(console.error);
      });
      el.appendChild(a);
      if (rawUrl.length < m[3].length) el.appendChild(document.createTextNode(unescapePipe(m[3].slice(rawUrl.length))));
    } else if (m[4] !== undefined) {
      renderStyled(el, "strong", "", m[4], view);
    } else if (m[5] !== undefined) {
      const c = document.createElement("code");
      c.textContent = m[5];
      el.appendChild(c);
    } else if (m[6] !== undefined) {
      // The same page button as in the text, not a bare coloured word.
      const target = m[6].trim();
      const label = (m[7] ?? "").trim() || target.split("/").pop()!;
      if (!view) { el.appendChild(document.createTextNode(label)); }
      else {
        const raw = m[0];
        const chip = buildPageChip(view, target, label, () => editCellPageLink(view, chip, raw));
        chip.dataset.raw = raw;
        el.appendChild(chip);
      }
    } else if (m[8] !== undefined) {
      const img = document.createElement("img");
      img.className = "cm-table-img";
      img.alt = m[8].trim();
      img.dataset.src = m[0];
      // A width the grip set is the user's pick: shown as is, not capped to a thumbnail.
      if (m[9]) { img.style.width = `${m[9]}px`; img.style.maxHeight = "none"; }
      const wrap = document.createElement("span");
      wrap.className = "cm-table-img-wrap";
      wrap.appendChild(img);
      if (view) {
        loadCellImage(view, img, m[8].trim());
        wrap.appendChild(cellImageGrip(view, img, m[0], m[8].trim()));
      }
      el.appendChild(wrap);
    } else if (m[10] !== undefined) {
      renderStyled(el, "em", "cm-live-italic", m[10], view);
    } else if (m[11] !== undefined) {
      renderStyled(el, "span", "cm-live-strikethrough", m[11], view);
    } else if (m[12] !== undefined) {
      renderStyled(el, "span", "cm-live-highlight", m[12], view);
    } else if (m[13] !== undefined) {
      renderStyled(el, "span", "cm-live-red", m[13], view);
    }
    last = m.index + m[0].length;
  }
  if (last < src.length) el.appendChild(document.createTextNode(unescapePipe(src.slice(last))));
}

// ── Per-table cell-range selection ────────────────────────────────────────────
interface CellRange { r1: number; c1: number; r2: number; c2: number; }
const _tableSelections = new WeakMap<HTMLTableElement, CellRange | null>();
// Removes the document listeners a live range selection keeps (keys + outside clicks).
const _tableSelCleanup = new WeakMap<HTMLTableElement, () => void>();

/** Copy a selected cell range to the clipboard: a lone cell as bare text, anything
 *  bigger as a markdown table (selecting the header brings a delimiter row along). */
function copyCellRange(view: EditorView, table: HTMLTableElement, range: CellRange): void {
  const { headerNo } = tableGeom(view, table);
  const minR = Math.min(range.r1, range.r2), maxR = Math.max(range.r1, range.r2);
  const minC = Math.min(range.c1, range.c2), maxC = Math.max(range.c1, range.c2);
  const rows: string[][] = [];
  for (let r = minR; r <= maxR; r++) {
    if (r === 1) continue; // the delimiter row is structure, not data
    const targetNo = headerNo + r;
    if (targetNo < 1 || targetNo > view.state.doc.lines) continue;
    const cells = parseTableRow(view.state.doc.line(targetNo).text);
    rows.push(cells.slice(minC, maxC + 1));
  }
  if (rows.length === 0) return;
  if (rows.length === 1 && rows[0].length === 1) {
    // One cell is just its text — a table of one would paste as a table into Docs or Mail
    // — with its line breaks as breaks, not as "<br>".
    void navigator.clipboard.writeText(cellToEditText(unescapePipe(rows[0][0] ?? ""))).catch(() => {});
    return;
  }
  const md = rows.map(serializeRow);
  if (minR === 0) md.splice(1, 0, serializeRow(Array(maxC - minC + 1).fill("---")));
  writeCellsToClipboard(md.join("\n"), rows);
}

/** Cells onto the clipboard twice over: markdown for notes and our own tables, and an
 *  HTML table for spreadsheets — Google Sheets and Excel spread that one into cells.
 *  Markdown alone if the webview won't take both. */
function writeCellsToClipboard(markdown: string, rows: string[][]): void {
  const plainOnly = () => navigator.clipboard.writeText(markdown).catch(() => {});
  try {
    const item = new ClipboardItem({
      "text/plain": new Blob([markdown], { type: "text/plain" }),
      "text/html": new Blob([gridToHtmlTable(rows)], { type: "text/html" }),
    });
    navigator.clipboard.write([item]).catch(plainOnly);
  } catch {
    void plainOnly();
  }
}

/** The rows of the HTML table the clipboard carries beside its text (a spreadsheet's
 *  range, a web page's table) — 0 with none. */
const clipboardTableRows = (data: DataTransfer | null) => htmlTableRows(data?.getData("text/html") ?? "");

/** Spread a grid over the table at `headerNo` from cell (`row` line index, `col`) on,
 *  growing it to fit. The pasted range stays selected, as in a spreadsheet: ⌘C and
 *  Delete work on it. `lastLineIdx`: the table's last line, as an index from the header. */
function pasteGridAt(view: EditorView, headerNo: number, lastLineIdx: number, row: number, col: number, grid: string[][]): void {
  const first = view.state.doc.line(headerNo);
  const last = view.state.doc.line(headerNo + lastLineIdx);
  const lines: string[] = [];
  for (let n = first.number; n <= last.number; n++) lines.push(view.state.doc.line(n).text);
  const { delim, config } = splitDelimiterConfig(lines[1]);
  lines[1] = delim;
  const next = pasteGridIntoRows(lines, row, col, grid);
  // A header renamed by the paste keeps its column's tags (on the line above, or still on
  // the delimiter row) and the table its widths and sideways scroll, as a typed rename
  // does (cellChange) — see tagsAfterHeaderPaste.
  const home = row === 0 ? configLineAbove(view.state.doc, headerNo) : -1;
  const homeLine = home > 0 ? view.state.doc.line(home) : null;
  const renamedTags = row === 0 ? tagsAfterHeaderPaste(homeLine ? splitDelimiterConfig(homeLine.text).config : config, lines[0], next[0]) : null;
  if (row === 0) carryTableLayout(view, lines[0], next[0]);
  const changes: { from: number; to: number; insert: string }[] = [];
  if (homeLine && renamedTags) changes.push({ from: homeLine.from, to: homeLine.to, insert: serializeTableConfig(renamedTags) });
  if (config) next[1] = `${next[1].trimEnd()} ${serializeTableConfig(!homeLine && renamedTags ? renamedTags : config)}`;
  changes.push({ from: first.from, to: last.to, insert: next.join("\n") });
  view.dispatch({ changes, userEvent: "input.paste" });
  const pasted = tableAt(view, view.state.doc.line(headerNo).from); // the config line above may have changed length
  if (pasted) {
    const lastRow = row === 0 ? (grid.length > 1 ? grid.length : 0) : row + grid.length - 1;
    _setRange(pasted, { r1: row, c1: col, r2: lastRow, c2: col + Math.max(...grid.map((r) => r.length)) - 1 }, view);
  }
  // Pasted in a cell, the field went with the rebuild and the focus fell to the page: the
  // app took the next ⌘X for its own and marked the note for a move as the range was cut.
  // A range lives with the note focused, as one made by a drag.
  keepNoteFocus(view);
}

function _setRange(table: HTMLTableElement, range: CellRange | null, view: EditorView): void {
  _tableSelections.set(table, range);
  table.querySelectorAll<HTMLElement>(".cm-cell-sel").forEach((el) => el.classList.remove("cm-cell-sel"));
  table.querySelectorAll<HTMLElement>(".cm-row-sel").forEach((el) => el.classList.remove("cm-row-sel"));
  if (range) {
    const minR = Math.min(range.r1, range.r2), maxR = Math.max(range.r1, range.r2);
    const minC = Math.min(range.c1, range.c2), maxC = Math.max(range.c1, range.c2);
    // Header (th, row 0) and body (td) cells alike carry data-row/data-col.
    table.querySelectorAll<HTMLElement>("[data-row][data-col]").forEach((el) => {
      const r = parseInt(el.dataset.row!), c = parseInt(el.dataset.col!);
      if (r >= minR && r <= maxR && c >= minC && c <= maxC) {
        el.classList.add("cm-cell-sel");
        el.closest("tr")?.classList.add("cm-row-sel");
      }
    });
  }
  _tableSelCleanup.get(table)?.();
  if (!range) return;
  // Empty the selected cells — one change per row (clearing several columns of a row at
  // once avoids overlapping ranges); each cell's text alone, as a cell edit writes it.
  const clearCells = (cur: CellRange) => {
    const { headerNo } = tableGeom(view, table);
    const minR2 = Math.min(cur.r1, cur.r2), maxR2 = Math.max(cur.r1, cur.r2);
    const minC2 = Math.min(cur.c1, cur.c2), maxC2 = Math.max(cur.c1, cur.c2);
    const changes: { from: number; to: number; insert: string }[] = [];
    for (let r = minR2; r <= maxR2; r++) {
      if (r === 1) continue; // never touch the delimiter row
      const targetNo = headerNo + r;
      if (targetNo < 1 || targetNo > view.state.doc.lines) continue;
      const line = view.state.doc.line(targetNo);
      const count = parseTableRow(line.text).length;
      let text = line.text;
      for (let c = minC2; c <= Math.min(maxC2, count - 1); c++) text = setCellText(text, c, "");
      if (text !== line.text) changes.push({ from: line.from, to: line.to, insert: text });
    }
    if (changes.length) view.dispatch({ changes, userEvent: "input" });
    _setRange(table, null, view);
  };
  const handler = (e: KeyboardEvent) => {
    const cur = _tableSelections.get(table);
    if (!cur || !table.isConnected) { _setRange(table, null, view); return; }
    const t = e.target instanceof HTMLElement ? e.target : null;
    const where = t && table.contains(t) ? "table" : t === view.contentDOM ? "editor" : "elsewhere";
    if (!keyBelongsToCellRange(t, where)) { _setRange(table, null, view); return; }
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault(); e.stopPropagation();
      _setRange(table, null, view);
    } else if ((e.metaKey || e.ctrlKey) && (e.code === "KeyC" || e.key.toLowerCase() === "c")) {
      e.preventDefault(); e.stopPropagation();
      copyCellRange(view, table, cur);
    } else if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.code === "KeyX" || e.key.toLowerCase() === "x")) {
      // ⌘X as in a spreadsheet: the cells to the clipboard, then emptied. The note keeps
      // the focus under a range, and its empty selection cut the caret's whole line.
      e.preventDefault(); e.stopPropagation();
      copyCellRange(view, table, cur);
      clearCells(cur);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault(); e.stopPropagation();
      clearCells(cur);
    } else if (e.key === "Enter" || e.key === "Tab" || (e.key.length === 1 && !e.metaKey && !(e.ctrlKey && !e.altKey))) {
      // Typing goes into the cell the range started from, as in a spreadsheet — a letter
      // replaces its text, Enter or Tab opens it — not into the note at its caret, hidden
      // by the table or off screen. A tag or checkbox cell has no text to type into.
      e.preventDefault(); e.stopPropagation();
      _setRange(table, null, view);
      const cell = table.querySelector<HTMLElement>(`[data-row="${cur.r1}"][data-col="${cur.c1}"]`);
      if (!cell || cell.classList.contains("cm-cell-control")) return;
      cell.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      const field = cell.querySelector("textarea");
      if (field && e.key.length === 1) {
        field.value = e.key;
        field.setSelectionRange(1, 1);
        field.dispatchEvent(new Event("input"));
      }
    }
  };
  // ⌘V pastes over the range from its top-left cell, as in a spreadsheet (a grid spreads,
  // plain text is that one cell's) — it went into the note at the hidden caret.
  const onPaste = (e: ClipboardEvent) => {
    const cur = _tableSelections.get(table);
    if (!cur || !table.isConnected) { _setRange(table, null, view); return; }
    const t = e.target instanceof HTMLElement ? e.target : null;
    const where = t && table.contains(t) ? "table" : t === view.contentDOM ? "editor" : "elsewhere";
    if (!keyBelongsToCellRange(t, where)) { _setRange(table, null, view); return; }
    e.preventDefault(); e.stopPropagation();
    const text = e.clipboardData?.getData("text/plain") ?? "";
    const htmlRows = clipboardTableRows(e.clipboardData);
    const grid = parseClipboardGrid(text, htmlRows)
      ?? parseClipboardColumn(text, htmlRows)
      ?? (text.trim() ? [[text]] : null);
    if (!grid) return; // a picture: no cell to put it in from here
    const { headerNo, totalLines } = tableGeom(view, table);
    pasteGridAt(view, headerNo, totalLines - 1, Math.min(cur.r1, cur.r2), Math.min(cur.c1, cur.c2), grid);
  };
  // A click anywhere outside the table ends the selection, as it does for text.
  const onOutsideDown = (e: MouseEvent) => {
    if (!(e.target instanceof Node) || !table.contains(e.target)) _setRange(table, null, view);
  };
  document.addEventListener("keydown", handler, true);
  document.addEventListener("paste", onPaste, true);
  document.addEventListener("mousedown", onOutsideDown, true);
  _tableSelCleanup.set(table, () => {
    document.removeEventListener("keydown", handler, true);
    document.removeEventListener("paste", onPaste, true);
    document.removeEventListener("mousedown", onOutsideDown, true);
    _tableSelCleanup.delete(table);
  });
}

function _clearTableSel(table: HTMLTableElement): void {
  _tableSelCleanup.get(table)?.();
  _tableSelections.delete(table);
}

// ── The open cell editor ──────────────────────────────────────────────────────
// At most one per view. Everything that rebuilds a table or swaps the note lands its
// text first: a table control keeps the focus (its mousedown is prevented), so the
// cell never blurs, and neither WebKit nor Chromium fires blur when the rebuilt table
// drops the <textarea> — the typed text used to go with it.
interface OpenCell {
  /** Write the cell into the document now; the changes, or null if nothing changed. */
  commit: () => ChangeSet | null;
  /** Close without writing (its note was deleted). */
  discard: () => void;
  /** Land the cell, then give the document position its caret maps to — where what comes
   *  next goes in when a picker or a save dialog takes the focus first (a page link, an
   *  image). */
  caretPoint: () => number | null;
  /** Carry the table's place through an edit of the note (openCellTracker). */
  map: (changes: ChangeSet) => void;
}

/** The open cell's table place — its header line's start — through an edit, or -1 once
 *  the edit took the header's first character: the note swapped in whole (another one
 *  opened while the cell was open, its own table at that place reading the same) or the
 *  table rewritten from its top. Nothing then tells it's the table the cell came from. A
 *  plain mapPos kept a place at the start of a replaced range where it was, and the cell
 *  was written into the note just opened. Exported for tests. */
export function mapOpenCellPlace(changes: ChangeDesc, pos: number): number {
  return pos < 0 ? -1 : changes.mapPos(pos, 1, MapMode.TrackAfter) ?? -1;
}

// Saves an image pasted into a cell the way a paste in the text does (the save dialog,
// the vault's _files), resolving to its `![[name]]` — or null, cancelled. Set per view by
// the editor pane, which owns the vault and the dialog.
const _cellImageSavers = new WeakMap<EditorView, (image: Blob, type: string) => Promise<string | null>>();
export function registerCellImagePaste(view: EditorView, save: (image: Blob, type: string) => Promise<string | null>): void {
  _cellImageSavers.set(view, save);
}
const _openCells = new WeakMap<EditorView, OpenCell>();
const _openCellByTable = new WeakMap<HTMLTableElement, OpenCell>();

/** Land the text of the cell being edited, if any. Callers that hold table elements
 *  from before use the returned changes to find the table that replaced them. */
export function commitOpenTableCell(view: EditorView): ChangeSet | null {
  return _openCells.get(view)?.commit() ?? null;
}

/** Another pane whose open cell has the focus (the same note in two panes, mostly): the
 *  editor view it belongs to, or null. */
function otherPaneOpenCell(view: EditorView): EditorView | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLTextAreaElement) || view.dom.contains(active) || !active.closest(".cm-cell-editing")) return null;
  const editor = active.closest<HTMLElement>(".cm-editor");
  const other = editor ? EditorView.findFromDOM(editor) : null;
  return other && other !== view && _openCells.has(other) ? other : null;
}

/** "Link to page" while a cell is being typed in: the document position of that cell's
 *  caret, the cell written first. Null when no cell is open (the link goes in the text). */
export function openCellLinkPoint(view: EditorView): number | null {
  return _openCells.get(view)?.caretPoint() ?? null;
}

/** Close the cell being edited without writing it — the note it belongs to is gone. */
export function discardOpenTableCell(view: EditorView): void {
  _openCells.get(view)?.discard();
}

/** A table cell landed as the window went (⌘Tab / Alt+Tab), as a place to open it again:
 *  its table's header and its row's line, by position — carried through edits meanwhile
 *  (mapAwayCell) — and the row and the cell as written. Not the row's number: a row synced
 *  in above moved the cell down, and the row that took its number (an empty one, a
 *  repeated value) got the caret. */
export type AwayCellPlace = { headerFrom: number; rowFrom: number; rowTo: number; rowText: string; colIndex: number; cell: string };

/** The place of cell (rowLineIdx, colIndex) of the table whose header started at
 *  `headerFrom` before `changes` — the cell's own write, which can move the header: a
 *  column renamed takes its options along on the config line above. Null with no such
 *  cell. Exported for tests. */
export function awayCellPlace(state: EditorState, headerFrom: number, rowLineIdx: number, colIndex: number, changes: ChangeDesc | null): AwayCellPlace | null {
  const { doc } = state;
  const header = doc.lineAt(changes ? changes.mapPos(headerFrom, 1) : headerFrom);
  if (header.number + rowLineIdx > doc.lines) return null;
  const row = doc.line(header.number + rowLineIdx);
  const span = cellSpans(row.text)[colIndex];
  if (!span) return null;
  return { headerFrom: header.from, rowFrom: row.from, rowTo: row.to, rowText: row.text, colIndex, cell: row.text.slice(span.from, span.to).trim() };
}

/** Carry an away cell's place through an edit of the note: the header and the row's start
 *  go with their first character (mapOpenCellPlace — another note swapped in whole), the
 *  row's end with its last one (the row deleted, merged with the next line). */
export function mapAwayCell<T extends AwayCellPlace>(place: T, changes: ChangeDesc): T {
  return {
    ...place,
    headerFrom: mapOpenCellPlace(changes, place.headerFrom),
    rowFrom: mapOpenCellPlace(changes, place.rowFrom),
    rowTo: place.rowTo < 0 ? -1 : changes.mapPos(place.rowTo, -1, MapMode.TrackBefore) ?? -1,
  };
}

/** Where an away cell is now — its table's header and its row in it — or null when nothing
 *  says it's the same cell: its table or its row gone, a line break into the row, the cell
 *  no longer reading as written (a sync rewrote it). A change to another of the row's cells
 *  keeps it. Exported for tests. */
export function awayCellTarget(state: EditorState, away: AwayCellPlace): { headerFrom: number; rowLineIdx: number } | null {
  const { doc } = state;
  if (away.headerFrom < 0 || away.rowTo < away.headerFrom || away.rowTo > doc.length) return null;
  const header = doc.lineAt(away.headerFrom);
  const block = findTables(state).find((b) => b.from === away.headerFrom);
  // The row is the line still ending where it did. Its start is where it was too — unless
  // a row was synced in or out right above it: a sync's slice (changedSlice) starts past
  // the "| …" both rows begin with, so it took this row's start. Then the line has to read
  // exactly as written.
  const row = doc.lineAt(away.rowTo);
  if (!block || header.from !== away.headerFrom || row.to !== away.rowTo || row.to > block.to) return null;
  if (row.from !== away.rowFrom && row.text !== away.rowText) return null;
  const rowLineIdx = row.number - header.number;
  if (rowLineIdx < 0 || rowLineIdx === 1) return null; // the `| --- |` row has no cells
  const span = cellSpans(row.text)[away.colIndex];
  if (!span || row.text.slice(span.from, span.to).trim() !== away.cell) return null;
  return { headerFrom: header.from, rowLineIdx };
}

// A cell landed as the window went, to open again as it comes back: its place and the
// selection in its edit text.
type AwayCell = AwayCellPlace & { anchor: number; head: number };
const _awayCells = new WeakMap<EditorView, AwayCell>();

/** The window is back: open the cell it took away again, the caret where it was — unless
 *  something else has the focus, or the cell isn't the one any more (awayCellTarget):
 *  then it stays closed, its text in the note. */
function reopenAwayCell(view: EditorView): void {
  const away = _awayCells.get(view);
  _awayCells.delete(view);
  if (!away || !view.dom.isConnected || _openCells.has(view)) return;
  const active = document.activeElement;
  if (active && active !== document.body && active !== view.contentDOM) return;
  const at = awayCellTarget(view.state, away);
  if (!at) return;
  // Where the note was left, not scrolled back to the cell: it may have been scrolled
  // while the window was away (a trackpad on macOS, scrolling inactive windows on
  // Windows), and on Windows the click that brings the window back lands after this —
  // on whatever the jump put under the pointer. Typing reveals the cell, as in any field.
  reopenCell(view, at.headerFrom, at.rowLineIdx, away.colIndex, false);
  const putCaret = (): boolean => {
    const field = document.activeElement;
    if (!(field instanceof HTMLTextAreaElement) || !view.dom.contains(field)) return false;
    const end = field.value.length;
    field.setSelectionRange(Math.min(away.anchor, away.head, end), Math.min(Math.max(away.anchor, away.head), end), away.head < away.anchor ? "backward" : "forward");
    return true;
  };
  // reopenCell opens it at once, or a frame later when the table isn't drawn yet.
  if (!putCaret()) requestAnimationFrame(() => { putCaret(); });
}

/** The rendered table whose header line starts at `headerFrom`. */
function tableAt(view: EditorView, headerFrom: number): HTMLTableElement | null {
  for (const table of Array.from(view.dom.querySelectorAll<HTMLTableElement>("table.cm-live-table"))) {
    try {
      if (view.state.doc.lineAt(view.posAtDOM(table)).from === headerFrom) return table;
    } catch { /* not in the document (any more) */ }
  }
  return null;
}

// ── Column widths a resize set ────────────────────────────────────────────────
// GFM has no syntax for them, and every edit rebuilds the table from its text — widths
// dragged by hand used to snap back with the next cell typed. Kept for the session per
// view, keyed by the header line; a new column set (added, moved, deleted) starts over.
const _colWidths = new WeakMap<EditorView, Map<string, string[]>>();

const headerKey = (headerLine: string) => parseTableConfigPrefix(headerLine)?.rest ?? headerLine;

// ── Sideways scroll of a wide table ───────────────────────────────────────────
// The rebuilt table is a new scroller, and it started at the left edge: typing in a
// column scrolled into view threw the table back to its start. Kept like the widths.
const _scrollX = new WeakMap<EditorView, Map<string, number>>();

function rememberColWidths(view: EditorView, headerLine: string, colgroup: HTMLElement): void {
  let byHeader = _colWidths.get(view);
  if (!byHeader) { byHeader = new Map(); _colWidths.set(view, byHeader); }
  const cols = Array.from(colgroup.children).filter((c) => !c.classList.contains("cm-table-ctrl")) as HTMLElement[];
  byHeader.set(headerKey(headerLine), cols.map((c) => c.style.width));
}

/** A renamed header keeps its table's widths and sideways scroll. */
function carryTableLayout(view: EditorView, oldHeader: string, newHeader: string): void {
  const byHeader = _colWidths.get(view);
  const widths = byHeader?.get(headerKey(oldHeader));
  if (byHeader && widths) byHeader.set(headerKey(newHeader), widths);
  const scrolls = _scrollX.get(view);
  const x = scrolls?.get(headerKey(oldHeader));
  if (scrolls && x !== undefined) scrolls.set(headerKey(newHeader), x);
}

/** Commit the open cell, then hand back the table to act on: the commit rebuilds the
 *  widget it wrote into, so an element taken before it may be detached by now. */
function afterOpenCell(view: EditorView, table: HTMLTableElement | null): HTMLTableElement | null {
  if (!table) return null;
  let headerFrom: number;
  try { headerFrom = view.state.doc.lineAt(view.posAtDOM(table)).from; } catch { return null; }
  const changes = commitOpenTableCell(view);
  if (!changes || table.isConnected) return table;
  return tableAt(view, changes.mapPos(headerFrom));
}

/** A table op can take the focused element with it — the open cell's field in a row
 *  that's gone, the table under a menu. The focus then fell to the page, and ⌘Z did
 *  nothing: it goes back to the note. A cell or a window the op opened keeps it. */
function keepNoteFocus(view: EditorView): void {
  const active = document.activeElement;
  if (!active || active === document.body) view.focus();
}

/** How long a two-click control (delete table / column) stays armed after the first. */
const ARM_MS = 4000;

const IS_MAC = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
/** A press that brings up a menu, not a click: the right or middle button, or ⌃-click on
 *  a Mac (the left button with Control, which WebKit reports as such). */
const isSecondaryPress = (e: MouseEvent) => e.button !== 0 || (IS_MAC && e.ctrlKey);

class TableWidget extends WidgetType {
  constructor(readonly lines: string[], readonly config: TableColConfig | null) { super(); }
  eq(other: TableWidget): boolean {
    return other.lines.length === this.lines.length && other.lines.every((l, i) => l === this.lines[i])
      && JSON.stringify(other.config) === JSON.stringify(this.config);
  }
  // `dom` is the outer wrapper, not the <table> the selection is keyed by. Passing it
  // straight through left a dead table's key listener behind: Backspace in the next
  // note "cleared cells" at a position CM made up for the detached table.
  destroy(dom: HTMLElement): void {
    const table = dom.querySelector<HTMLTableElement>("table.cm-live-table");
    if (!table) return;
    _clearTableSel(table);
    // Dropped under an open cell: scrolled far out of view (the commit finds the table
    // in the note and writes the cell there), or rebuilt by a change nobody committed it
    // for (the note rewritten from outside) — then, with its row gone or changed, the
    // commit hands the text to the user instead of dropping it.
    const open = _openCellByTable.get(table);
    if (open) queueMicrotask(() => open.commit());
  }
  toDOM(view: EditorView): HTMLElement {
    const table = document.createElement("table");
    table.className = "cm-live-table";
    table.setAttribute("contenteditable", "false");
    const aligns = parseAligns(this.lines[1]);
    const header = parseTableRow(this.lines[0]);
    const cols = header.length;
    const cfg = this.config;

    // <colgroup> lets the resizer set per-column widths without touching cells.
    // One extra <col> backs the trailing control column (add-column / delete-row).
    const colgroup = document.createElement("colgroup");
    header.forEach(() => colgroup.appendChild(document.createElement("col")));
    const ctrlCol = document.createElement("col");
    ctrlCol.className = "cm-table-ctrl";
    colgroup.appendChild(ctrlCol);
    table.appendChild(colgroup);
    // Widths the user dragged this session outlive the rebuild an edit causes.
    const savedWidths = _colWidths.get(view)?.get(headerKey(this.lines[0]));
    if (savedWidths && savedWidths.length === cols && savedWidths.every(Boolean)) {
      savedWidths.forEach((w, k) => { (colgroup.children[k] as HTMLElement).style.width = w; });
      table.style.tableLayout = "fixed";
    }

    // Attach inline-edit to a cell: click swaps it for an <input> of the raw markdown;
    // Enter/blur/Esc commit it back to the document, Tab moves to the next cell.
    const wireCell = (cell: HTMLElement, raw: string, rowLineIdx: number, colIndex: number) => {
      const colName = header[colIndex] ?? "";
      const options = columnOptions(cfg, colName);
      // A cell that holds nothing but checkboxes is a control, not text: clicking it
      // ticks the box and never opens an editor, so the `- [ ]` markup can't be typed
      // over. Its labels are edited by turning the column back to text in the column
      // window (right-click the header).
      const checkOnly = rowLineIdx > 0 && raw.trim() !== "" && parseCellLines(unescapePipe(raw)).every((l) => l.kind === "check");
      const matchOption = options?.find((o) => o.value === unescapePipe(raw)) ?? undefined;
      renderCellInto(cell, raw, matchOption, view); // clears the marker class, so set it after
      // A cell is a control when clicking it gives something other than a caret: a
      // column with options opens its list (empty cells included — that's how a tag
      // gets picked in the first place), a checkbox cell ticks.
      if (checkOnly || (rowLineIdx > 0 && (options?.length ?? 0) > 0)) cell.classList.add("cm-cell-control");
      if (checkOnly) cell.classList.add("cm-cell-checkonly"); // no editor to open with the keyboard
      cell.dataset.row = String(rowLineIdx);
      cell.dataset.col = String(colIndex);
      // Body cells get the table's own right-click menu (a header's opens its column window).
      if (rowLineIdx >= 2) {
        cell.addEventListener("contextmenu", (e) => {
          // In the cell's own text field the webview's menu (cut, copy, paste) is the one.
          if ((e.target as HTMLElement).closest("textarea")) return;
          e.preventDefault();
          e.stopPropagation();
          showCellMenu(view, table, rowLineIdx, colIndex, e.clientX, e.clientY);
        });
      }
      cell.addEventListener("mousedown", (e) => {
        if (e.isTrusted) _tableEntry.delete(view); // a click, not an arrow, puts the caret here
        const t = e.target as HTMLElement;
        if (t.closest("a, .cm-table-resizer, .cm-table-drag-grip, .cm-table-col-drag-grip, .cm-page-block, .cm-table-check")) return;
        if (t.tagName === "INPUT" || t.tagName === "TEXTAREA") return;
        e.preventDefault(); // prevent native text-selection and default browser drag
        e.stopPropagation();
        // A right (or middle) press opens no editor and ticks no box: it's for the menu.
        // WebView2 fires contextmenu after mouseup, so an editor opened on the way up
        // took the click, and Windows got the webview's Cut/Copy/Paste instead of ours.
        if (e.isTrusted && isSecondaryPress(e)) return;
        // One box, one cell: a click anywhere in it is a click on the box. A cell with
        // several lines keeps to the boxes themselves — there'd be no telling which
        // line the empty space belongs to.
        if (checkOnly) {
          if (e.isTrusted && parseCellLines(unescapePipe(raw)).length === 1) toggleCheckboxInCell(view, cell, 0);
          return;
        }
        // Another cell is open: land it first. Writing it rebuilds the table, and this
        // element with it — the click is replayed on the new one, opening this cell.
        // One open in another pane lands too, as a click away from it does, and the focus
        // comes here: this press is prevented, so that field kept the focus and blurred
        // only once this cell's tag list had opened — the edit it mirrored in rebuilt the
        // table under the list, and every pick was dropped.
        const owner = _openCells.has(view) ? view : otherPaneOpenCell(view);
        if (owner) {
          const headerFrom = view.state.doc.lineAt(view.posAtDOM(table)).from;
          const changes = commitOpenTableCell(owner);
          if (owner !== view) view.focus();
          if (changes && !table.isConnected) {
            reopenCell(view, changes.mapPos(headerFrom), rowLineIdx, colIndex);
            return;
          }
        }
        // Synthetic event from reopenCell — open editor directly, skip drag machinery.
        if (!e.isTrusted) {
          const cellOptions = rowLineIdx === 0 ? undefined : (options ?? undefined);
          startCellEdit(view, table, cell, aligns[colIndex] || "", unescapePipe(raw), rowLineIdx, colIndex, undefined, cellOptions, !_opensInPlace.has(e));
          return;
        }
        const startX = e.clientX, startY = e.clientY;
        let moved = false;
        const onMove = (me: MouseEvent) => {
          if (!moved && (Math.abs(me.clientX - startX) > 4 || Math.abs(me.clientY - startY) > 4)) {
            moved = true;
            // A range lives with the note focused, as text selected by a drag does. The
            // press is prevented, so the focus stayed where it was (a folder clicked in the
            // file tree), and the app took ⌘X there for its own as the cells were cut.
            if (document.activeElement !== view.contentDOM) view.focus();
          }
          if (moved) {
            const el = document.elementFromPoint(me.clientX, me.clientY);
            const tc = el?.closest<HTMLElement>("[data-row][data-col]");
            if (tc && tc.closest("table") === table) {
              // Header cells (row 0) select too — so Cmd+C can grab the top row.
              const er = parseInt(tc.dataset.row!);
              const ec = parseInt(tc.dataset.col!);
              _setRange(table, { r1: rowLineIdx, c1: colIndex, r2: er, c2: ec }, view);
            }
          }
        };
        const onUp = (ue: MouseEvent) => {
          document.removeEventListener("mousemove", onMove);
          document.removeEventListener("mouseup", onUp);
          if (!moved) {
            _setRange(table, null, view);
            const cellOptions = rowLineIdx === 0 ? undefined : (options ?? undefined);
            startCellEdit(view, table, cell, aligns[colIndex] || "", unescapePipe(raw), rowLineIdx, colIndex, ue, cellOptions);
          }
        };
        document.addEventListener("mousemove", onMove);
        document.addEventListener("mouseup", onUp);
      });
    };

    // A small control that runs `fn` without disturbing the caret. A cell being typed
    // in lands first, and `fn` gets the table as it is after that. With `armHint` it takes
    // two clicks: the first arms it (red, plus the hint), the second — within a few
    // seconds — acts, so a stray click in a corner can't take a whole table or column.
    const makeCtrl = (cls: string, glyph: string, title: string, fn: (table: HTMLTableElement) => void, armHint?: string) => {
      const el = document.createElement("span");
      el.className = cls;
      el.textContent = glyph;
      el.title = title;
      let armedUntil = 0;
      el.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (isSecondaryPress(e)) return; // a right-click on the row's × took the row
        if (armHint && Date.now() > armedUntil) {
          armedUntil = Date.now() + ARM_MS;
          el.classList.add("cm-ctrl-armed");
          showToast(armHint, "info", ARM_MS);
          setTimeout(() => { if (Date.now() >= armedUntil) el.classList.remove("cm-ctrl-armed"); }, ARM_MS);
          return;
        }
        armedUntil = 0;
        el.classList.remove("cm-ctrl-armed");
        const current = afterOpenCell(view, table);
        if (current) fn(current);
        keepNoteFocus(view);
      });
      return el;
    };

    const thead = document.createElement("thead");
    const htr = document.createElement("tr");
    header.forEach((cell, i) => {
      const th = document.createElement("th");
      if (aligns[i]) th.style.textAlign = aligns[i];
      // Dragged narrower than its name, a header ends in "…" — the full name on hover.
      th.title = unescapePipe(cell);
      th.appendChild(makeColDragGrip(view, table, th, i));
      th.appendChild(makeColResizer(table, colgroup, i, () => rememberColWidths(view, this.lines[0], colgroup)));
      th.appendChild(makeCtrl("cm-table-delcol", "×", t("Delete column"), (tb) => deleteTableColumn(view, tb, i), t("Click × again to delete the column")));
      wireCell(th, cell, 0, i);
      th.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const current = afterOpenCell(view, table);
        if (current) openColModal(view, current, i);
      });
      htr.appendChild(th);
    });
    // Trailing control column header: add a column.
    const addColTh = document.createElement("th");
    addColTh.className = "cm-table-ctrl";
    addColTh.appendChild(makeCtrl("cm-table-addcol", "+", t("Add column"), (tb) => addTableColumn(view, tb)));
    htr.appendChild(addColTh);
    thead.appendChild(htr);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    for (let r = 2; r < this.lines.length; r++) {
      const rowCells = parseTableRow(this.lines[r]);
      const tr = document.createElement("tr");
      for (let i = 0; i < cols; i++) {
        const td = document.createElement("td");
        if (aligns[i]) td.style.textAlign = aligns[i];
        if (i === 0) {
          td.classList.add("cm-table-drag-cell");
          td.appendChild(makeRowDragGrip(view, table, tr, r));
        }
        wireCell(td, rowCells[i] ?? "", r, i);
        tr.appendChild(td);
      }
      // Trailing control cell: delete this row.
      const ctrlTd = document.createElement("td");
      ctrlTd.className = "cm-table-ctrl";
      ctrlTd.appendChild(makeCtrl("cm-table-delrow", "×", t("Delete row"), (tb) => {
        const sel = _tableSelections.get(tb) ?? null;
        // The selected rows go only by a × on one of them; another row's × is that row's.
        if (sel && Math.min(sel.r1, sel.r2) !== Math.max(sel.r1, sel.r2)
          && r >= Math.min(sel.r1, sel.r2) && r <= Math.max(sel.r1, sel.r2)) {
          deleteRowRange(view, tb, sel);
          _clearTableSel(tb);
        } else {
          deleteTableRow(view, tb, r);
        }
      }));
      tr.appendChild(ctrlTd);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);

    // Explicit "add row" affordance (Enter/Tab off the last cell also adds one).
    const tfoot = document.createElement("tfoot");
    const ftr = document.createElement("tr");
    const ftd = document.createElement("td");
    ftd.colSpan = cols; // span only the real columns, not the control gutter
    ftd.className = "cm-table-addrow";
    ftd.textContent = "+";
    ftd.addEventListener("mousedown", (e) => {
      e.preventDefault();
      if (isSecondaryPress(e)) return;
      const tb = afterOpenCell(view, table);
      if (!tb) return;
      const hLine = view.state.doc.lineAt(view.posAtDOM(tb));
      const dataRows = tb.querySelectorAll("tbody tr").length;
      const lastLine = view.state.doc.line(hLine.number + dataRows + 1);
      const boxes = checkboxColumnsOf(view, hLine.number, dataRows + 2, cols);
      view.dispatch({ changes: { from: lastLine.to, insert: "\n" + rowIndent(lastLine.text) + buildEmptyRow(cols, boxes) }, userEvent: "input" });
      reopenCell(view, hLine.from, dataRows + 2, 0);
    });
    ftr.appendChild(ftd);
    // Bottom-right corner (control gutter): copy the whole table as markdown.
    const copyTd = document.createElement("td");
    copyTd.className = "cm-table-ctrl";
    const copyBtn = makeCtrl("cm-table-copy", "⧉", t("Copy table"), (tb) => {
      // From the document, not this widget's lines: a cell typed into just now is in
      // there, not here.
      const md = tableMarkdown(view, tb);
      writeCellsToClipboard(md, md.split("\n").filter((_, i) => i !== 1).map(parseTableRow));
      const btn = tb.querySelector<HTMLElement>(".cm-table-copy");
      if (!btn) return;
      btn.textContent = "✓";
      setTimeout(() => { btn.textContent = "⧉"; }, 1200);
    });
    copyTd.appendChild(copyBtn);
    copyTd.appendChild(makeCtrl("cm-table-deltable", "×", t("Delete table"), (tb) => deleteWholeTable(view, tb), t("Click × again to delete the table")));
    ftr.appendChild(copyTd);
    tfoot.appendChild(ftr);
    table.appendChild(tfoot);

    const outer = document.createElement("div");
    outer.className = "cm-live-table-outer";
    outer.appendChild(table);
    let scrolls = _scrollX.get(view);
    if (!scrolls) { scrolls = new Map(); _scrollX.set(view, scrolls); }
    const key = headerKey(this.lines[0]);
    outer.addEventListener("scroll", () => scrolls.set(key, outer.scrollLeft), { passive: true });
    const x = scrolls.get(key);
    // Once CM has put the table on the page — it isn't yet, so there's nothing to scroll.
    if (x) queueMicrotask(() => { outer.scrollLeft = x; });
    return outer;
  }
  // Atomic for CM: clicks/keys inside are ours (inline cell editing), so the caret
  // never lands in the block and the raw pipes are never shown.
  ignoreEvent(): boolean { return true; }
}

/** An empty body row with the given column count: "|  |  |". */
export function buildEmptyRow(cols: number, boxes?: boolean[]): string {
  return "| " + Array.from({ length: Math.max(1, cols) }, (_, c) => boxes?.[c] ? "- [ ]" : "").join(" | ") + " |";
}

/** Which columns hold nothing but checkboxes, so a row added below carries on being
 *  one: a plain empty cell there would be a text field in a column of controls. */
function checkboxColumnsOf(view: EditorView, headerNo: number, totalLines: number, cols: number): boolean[] {
  const rows: string[] = [];
  for (let r = 2; r < totalLines; r++) {
    if (headerNo + r <= view.state.doc.lines) rows.push(view.state.doc.line(headerNo + r).text);
  }
  return Array.from({ length: cols }, (_, c) => isCheckboxColumn(rows, c));
}

/** The cell at (row line index, column) holds only checkboxes — it opens no editor. */
function isCheckOnlyCell(table: HTMLTableElement, row: number, col: number): boolean {
  return !!table.querySelector(`[data-row="${row}"][data-col="${col}"]`)?.classList.contains("cm-cell-checkonly");
}

/** Block geometry behind a rendered <table>: 1-based header line, char offset, line count. */
function tableGeom(view: EditorView, table: HTMLTableElement): { headerNo: number; headerFrom: number; totalLines: number } {
  const headerLine = view.state.doc.lineAt(view.posAtDOM(table));
  const dataRows = table.querySelectorAll("tbody tr").length;
  return { headerNo: headerLine.number, headerFrom: headerLine.from, totalLines: dataRows + 2 };
}

/** The table as markdown, straight from the document — without the column config
 *  riding on the delimiter row (or glued to the header by old builds). */
function tableMarkdown(view: EditorView, table: HTMLTableElement): string {
  const { headerNo, totalLines } = tableGeom(view, table);
  const lines: string[] = [];
  for (let r = 0; r < totalLines && headerNo + r <= view.state.doc.lines; r++) lines.push(view.state.doc.line(headerNo + r).text);
  if (lines.length > 0) lines[0] = parseTableConfigPrefix(lines[0])?.rest ?? lines[0];
  if (lines.length > 1) lines[1] = splitDelimiterConfig(lines[1]).delim;
  return lines.join("\n");
}

/** An element's rendered border-box width in CSS px, fractions kept (offsetWidth rounds). */
function renderedWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  const w = parseFloat(cs.width) || 0;
  if (cs.boxSizing === "border-box") return w;
  return w + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
}

/** Scroll a cell into view by the least distance: in a wide table's own scroller, then
 *  in the note. focus() did it by itself, but WebKit centres an element that is wholly
 *  off screen — ↓ past the bottom edge made the note leap half a page. A cell taller
 *  than the view shows its top. */
function revealCell(view: EditorView, cell: HTMLElement): void {
  const r = cell.getBoundingClientRect();
  const outer = cell.closest<HTMLElement>(".cm-live-table-outer");
  if (outer) {
    const o = outer.getBoundingClientRect();
    if (r.left < o.left) outer.scrollLeft -= toCssPx(o.left - r.left);
    else if (r.right > o.right) outer.scrollLeft += toCssPx(Math.min(r.right - o.right, r.left - o.left));
  }
  const margin = 5; // CM's own scroll margin
  const sc = view.scrollDOM.getBoundingClientRect();
  const above = sc.top + margin - r.top;
  const below = r.bottom - (sc.bottom - margin);
  if (above > 0) view.scrollDOM.scrollTop -= toCssPx(above);
  else if (below > 0) view.scrollDOM.scrollTop += toCssPx(Math.min(below, -above));
}

/** Horizontal padding + borders — for a cell, what its column needs on top of the text. */
function boxChromeWidth(el: HTMLElement): number {
  const cs = getComputedStyle(el);
  return parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
}

/** Pin every column at the width it renders at right now, so swapping a cell's text
 *  for the editor (or dragging one column's edge) can't reflow the rest. Measured
 *  exactly: pinning at offsetWidth/scrollWidth (the latter counts the resizer grip
 *  hanging past the edge) made the table jump a few px wider on the first click into
 *  it. `keepSet` leaves widths the resizer already set. Returns the widths. */
function pinColumnWidths(table: HTMLTableElement, keepSet: boolean): number[] {
  const ths = Array.from(table.querySelectorAll<HTMLElement>("thead tr th:not(.cm-table-ctrl)"));
  const cols = Array.from(table.querySelector("colgroup")?.children ?? []) as HTMLElement[];
  const widths = ths.map(renderedWidth); // all measured before any is written
  widths.forEach((w, k) => { if (cols[k] && !(keepSet && cols[k].style.width)) cols[k].style.width = `${w}px`; });
  table.style.tableLayout = "fixed";
  return widths;
}

function tableOp<T extends unknown[]>(name: string, fn: (...args: T) => void): (...args: T) => void {
  return (...args) => {
    try { fn(...args); }
    catch (e) { console.error(`[table] ${name} failed`, e); }
  };
}

/** Apply a per-row column transform to the delimiter row while preserving its trailing
 *  `<!-- table-columns: {…} -->` config. Without this, re-serializing the delimiter wraps
 *  the comment as a cell (adds a trailing `|`), which breaks the `-->$` config regex — the
 *  column config is lost and a phantom column appears. */
export function rewriteDelimiterRow(text: string, transform: (delimOnly: string) => string): string {
  const { delim, config } = splitDelimiterConfig(text);
  const rewritten = transform(delim);
  if (!config) return rewritten;
  return `${rewritten.trimEnd()} ${serializeTableConfig(config)}`;
}

/** Append a column to every row of the table block, then open its header for typing
 *  the name — the caret used to drop below the table, and the header needed a click. */
const addTableColumn = tableOp("addTableColumn", (view: EditorView, table: HTMLTableElement) => {
  const { headerNo, headerFrom, totalLines } = tableGeom(view, table);
  const newCol = table.querySelectorAll("thead th:not(.cm-table-ctrl)").length;
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let r = 0; r < totalLines; r++) {
    const line = view.state.doc.line(headerNo + r);
    const addCell = (d: string) => { const cells = parseTableRow(d); cells.push(r === 1 ? "---" : ""); return serializeRow(cells); };
    const insert = r === 1 ? rewriteDelimiterRow(line.text, addCell) : addCell(line.text);
    // The row keeps its indent: a table inside a list item stays in it.
    changes.push({ from: line.from, to: line.to, insert: rowIndent(line.text) + insert });
  }
  view.dispatch({ changes, userEvent: "input" });
  reopenCell(view, headerFrom, 0, newCol);
});

/** A new empty column at `index` (0 = far left), its header opened for typing the name. */
const insertTableColumnAt = tableOp("insertTableColumnAt", (view: EditorView, table: HTMLTableElement, index: number) => {
  const { headerNo, headerFrom, totalLines } = tableGeom(view, table);
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let r = 0; r < totalLines; r++) {
    const line = view.state.doc.line(headerNo + r);
    const insert = r === 1
      ? rewriteDelimiterRow(line.text, (d) => insertCellInRow(d, index, "---"))
      : insertCellInRow(line.text, index, "");
    changes.push({ from: line.from, to: line.to, insert: rowIndent(line.text) + insert });
  }
  view.dispatch({ changes, userEvent: "input" });
  reopenCell(view, headerFrom, 0, index);
});

/** A new empty body row above or below `rowLineIdx`, its first cell opened for typing. */
const insertTableRow = tableOp("insertTableRow", (view: EditorView, table: HTMLTableElement, rowLineIdx: number, where: "above" | "below") => {
  const { headerNo, headerFrom, totalLines } = tableGeom(view, table);
  const cols = table.querySelectorAll("thead th:not(.cm-table-ctrl)").length;
  const line = view.state.doc.line(headerNo + rowLineIdx);
  const row = rowIndent(line.text) + buildEmptyRow(cols, checkboxColumnsOf(view, headerNo, totalLines, cols));
  view.dispatch({
    changes: where === "above" ? { from: line.from, insert: row + "\n" } : { from: line.to, insert: "\n" + row },
    userEvent: "input",
  });
  reopenCell(view, headerFrom, where === "above" ? rowLineIdx : rowLineIdx + 1, 0);
});

/** The right-click menu of a body cell: rows and columns around it, its column's window,
 *  deleting. Styled as the app's own menus; a cell being typed in lands first. */
function showCellMenu(view: EditorView, table: HTMLTableElement, rowLineIdx: number, colIndex: number, x: number, y: number): void {
  document.getElementById("cm-table-cell-menu")?.remove();
  const menu = document.createElement("div");
  menu.id = "cm-table-cell-menu";
  menu.className = "context-menu";
  const dismiss = () => {
    menu.remove();
    document.removeEventListener("mousedown", onOutside, true);
    document.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", dismiss);
  };
  const onOutside = (e: MouseEvent) => { if (!menu.contains(e.target as Node)) dismiss(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); dismiss(); } };
  const item = (label: string, run: (table: HTMLTableElement) => void, danger = false) => {
    const el = document.createElement("div");
    el.className = "context-menu-item" + (danger ? " delete" : "");
    el.textContent = label;
    // The press keeps the focus (an open cell, the note); the item runs on the click, as
    // the app's other menus do — Enter on the highlighted item clicks it (menuKeys.ts).
    el.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      const current = afterOpenCell(view, table);
      if (current) run(current);
      keepNoteFocus(view);
    });
    menu.appendChild(el);
  };
  const sep = () => { const el = document.createElement("div"); el.className = "context-menu-sep"; menu.appendChild(el); };
  // As in the text: a page button, picked in the search window, at the end of the cell.
  item(t("Link to page…"), (tb) => {
    const pos = cellEndPos(view, tb, rowLineIdx, colIndex);
    if (pos !== null) _pageLinkEditRegistry.get(view)?.(pos, pos);
  });
  sep();
  item(t("Insert row above"), (tb) => insertTableRow(view, tb, rowLineIdx, "above"));
  item(t("Insert row below"), (tb) => insertTableRow(view, tb, rowLineIdx, "below"));
  sep();
  item(t("Insert column left"), (tb) => insertTableColumnAt(view, tb, colIndex));
  item(t("Insert column right"), (tb) => insertTableColumnAt(view, tb, colIndex + 1));
  sep();
  item(t("Column settings…"), (tb) => openColModal(view, tb, colIndex));
  sep();
  item(t("Delete row"), (tb) => deleteTableRow(view, tb, rowLineIdx), true);
  item(t("Delete column"), (tb) => deleteTableColumn(view, tb, colIndex), true);
  // Client pixels in, CSS lengths out (the interface zoom — see uiZoom.ts).
  menu.style.left = `${toCssPx(x)}px`;
  menu.style.top = `${toCssPx(y)}px`;
  document.body.appendChild(menu);
  const r = menu.getBoundingClientRect();
  if (r.right > window.innerWidth - 8) menu.style.left = `${toCssPx(Math.max(8, window.innerWidth - r.width - 8))}px`;
  if (r.bottom > window.innerHeight - 8) menu.style.top = `${toCssPx(Math.max(8, y - r.height))}px`;
  document.addEventListener("mousedown", onOutside, true);
  document.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", dismiss);
}

/** Where text appended to a cell goes in the document: after its content (and the space
 *  that follows it), or just past the pipe of an empty one. */
function cellEndPos(view: EditorView, table: HTMLTableElement, rowLineIdx: number, colIndex: number): number | null {
  const { headerNo } = tableGeom(view, table);
  const line = view.state.doc.line(headerNo + rowLineIdx);
  const span = cellSpans(line.text)[colIndex];
  if (!span) return null;
  const inner = line.text.slice(span.from, span.to);
  return line.from + (inner.trim() ? span.to : span.from + Math.min(1, inner.length));
}

/** Drop one column from every row (no-op if it's the last remaining column). */
const deleteTableColumn = tableOp("deleteTableColumn", (view: EditorView, table: HTMLTableElement, colIndex: number) => {
  const { headerNo, totalLines } = tableGeom(view, table);
  if (parseTableRow(view.state.doc.line(headerNo).text).length <= 1) return;
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let r = 0; r < totalLines; r++) {
    const line = view.state.doc.line(headerNo + r);
    const dropCell = (d: string) => { const cells = parseTableRow(d); if (colIndex < cells.length) cells.splice(colIndex, 1); return serializeRow(cells); };
    const insert = r === 1 ? rewriteDelimiterRow(line.text, dropCell) : dropCell(line.text);
    changes.push({ from: line.from, to: line.to, insert: rowIndent(line.text) + insert });
  }
  view.dispatch({ changes, userEvent: "input" });
});

/** Move a column directly from fromCol to toCol (both after-removal indices), across
 *  every row. Used by drag-and-drop. */
const moveTableColumnTo = tableOp("moveTableColumnTo", (view: EditorView, table: HTMLTableElement, fromCol: number, toCol: number) => {
  if (fromCol === toCol) return;
  const { headerNo, totalLines } = tableGeom(view, table);
  const changes: { from: number; to: number; insert: string }[] = [];
  for (let r = 0; r < totalLines; r++) {
    const line = view.state.doc.line(headerNo + r);
    const insert = r === 1
      ? rewriteDelimiterRow(line.text, (d) => moveColumnInRow(d, fromCol, toCol, "---"))
      : moveColumnInRow(line.text, fromCol, toCol);
    changes.push({ from: line.from, to: line.to, insert: rowIndent(line.text) + insert });
  }
  view.dispatch({ changes, userEvent: "input" });
});


/** Delete one body row (rowLineIdx ≥ 2; header/delimiter are never removable). */
const deleteTableRow = tableOp("deleteTableRow", (view: EditorView, table: HTMLTableElement, rowLineIdx: number) => {
  if (rowLineIdx < 2) return;
  const { headerNo } = tableGeom(view, table);
  const line = view.state.doc.line(headerNo + rowLineIdx);
  view.dispatch({ changes: { from: line.from - 1, to: line.to }, userEvent: "input" });
});

/** Delete all body rows covered by a range selection. */
const deleteRowRange = tableOp("deleteRowRange", (view: EditorView, table: HTMLTableElement, range: CellRange) => {
  const minR = Math.max(Math.min(range.r1, range.r2), 2);
  const maxR = Math.max(range.r1, range.r2);
  if (maxR < 2) return;
  const { headerNo } = tableGeom(view, table);
  const firstLine = view.state.doc.line(headerNo + minR);
  const lastLine = view.state.doc.line(headerNo + maxR);
  view.dispatch({ changes: { from: firstLine.from - 1, to: lastLine.to }, userEvent: "input" });
});

/** Drop the whole table block — its config line, header, delimiter and every body
 *  row. The widget is atomic, so there is no caret inside it to delete it with;
 *  on Windows there was no way to get rid of a table at all. */
const deleteWholeTable = tableOp("deleteWholeTable", (view: EditorView, table: HTMLTableElement) => {
  const { headerNo, totalLines } = tableGeom(view, table);
  const home = configLineAbove(view.state.doc, headerNo);
  const first = view.state.doc.line(home > 0 ? home : headerNo);
  const lastNo = Math.min(headerNo + totalLines - 1, view.state.doc.lines);
  const last = view.state.doc.line(lastNo);
  // Its lines and a line break, so no empty line is left behind — and one of the blank
  // lines around it, which left two between the text before and after it (blockInsert.ts).
  const { from, to } = blockRemoval(view.state.doc.toString(), first.from, last.to);
  view.dispatch({ changes: { from, to, insert: "" }, userEvent: "delete" });
});

/** Build the doc change that rewrites one cell, or null if nothing would change. */
function cellChange(
  view: EditorView,
  headerLineNo: number,
  rowLineIdx: number,
  colIndex: number,
  rawValue: string,
  canonical = false,
): { from: number; to: number; insert: string }[] {
  const targetNo = headerLineNo + rowLineIdx;
  if (targetNo < 1 || targetNo > view.state.doc.lines) return [];
  const line = view.state.doc.line(targetNo);
  // Only the cell's own text is rewritten, and not at all when it reads the same (a cell
  // clicked and left, the same tag picked): the whole row used to come back re-spaced,
  // which took a table nested in a list item out of it and flattened a hand-aligned one.
  // `canonical` (setCellText): written as " value " anyway, a missing cell made even empty.
  const newLine = setCellText(line.text, colIndex, rawValue, canonical);
  if (newLine === line.text) return [];
  const oldName = unescapePipe(parseTableRow(line.text)[colIndex] ?? "").trim();
  const newName = rawValue.trim();
  const changes: { from: number; to: number; insert: string }[] = [{ from: line.from, to: line.to, insert: newLine }];
  // Renaming a header carries the column's select config to the new name (config is keyed
  // by column name) so its pre-set tags aren't orphaned/dropped.
  if (rowLineIdx === 0) carryTableLayout(view, line.text, newLine);
  if (rowLineIdx === 0 && oldName && newName && oldName !== newName) {
    const home = configLineAbove(view.state.doc, headerLineNo);
    if (home > 0) {
      const cfgLine = view.state.doc.line(home);
      const config = splitDelimiterConfig(cfgLine.text).config;
      if (config && columnOptions(config, oldName)) changes.push({ from: cfgLine.from, to: cfgLine.to, insert: serializeTableConfig(renameConfigKey(config, oldName, newName)) });
    } else {
      // Not moved home yet: still on the delimiter row.
      const delim = view.state.doc.line(headerLineNo + 1);
      const { delim: clean, config } = splitDelimiterConfig(delim.text);
      if (config && columnOptions(config, oldName)) {
        const newDelim = `${clean.trimEnd()} ${serializeTableConfig(renameConfigKey(config, oldName, newName))}`;
        changes.push({ from: delim.from, to: delim.to, insert: newDelim });
      }
    }
  }
  return changes;
}

/** Put the caret back into the text above or below a table — an arrow key off its edge
 *  from a cell. At the note's very start or end it goes to the table's edge, where
 *  typing starts a line of its own (see tableEdgeInsert). */
function leaveTable(view: EditorView, headerFrom: number, dir: "up" | "down", goal: number | null = null): void {
  const block = findTables(view.state).find((t) => t.from === headerFrom);
  if (!block) return;
  const doc = view.state.doc;
  const top = tableTop(doc, block); // above the hidden config line, not into it
  const pos = dir === "up"
    ? (top > 0 ? top - 1 : top)
    : (block.to < doc.length ? block.to + 1 : block.to);
  let selection = EditorSelection.cursor(pos);
  // An arrow lands at its goal column, as ↑/↓ between lines do — it went to the end of the
  // line above, the start of the one below, so ↓ then ↑ didn't come back to where it
  // started. CodeMirror's own vertical move from the table's edge finds the spot.
  if (goal !== null && pos !== top && pos !== block.to) {
    const edge = EditorSelection.cursor(dir === "up" ? top : block.to, dir === "up" ? 1 : -1, undefined, goal);
    const land = view.moveVertically(edge, dir === "down");
    if (dir === "up" ? land.head < top : land.head > block.to) selection = EditorSelection.cursor(land.head, land.assoc, undefined, goal);
  }
  view.focus();
  view.dispatch({ selection, scrollIntoView: true });
}

/** The column of `row` under the caret's x: the table's cells are laid out apart from
 *  the text, so the caret column is matched by position. A checkbox-only cell has no
 *  editor to open, so it's skipped for the nearest one that has. -1: none can open. */
function cellColumnAt(view: EditorView, table: HTMLTableElement, rowLineIdx: number, caret: number): number {
  const row = rowLineIdx === 0 ? table.querySelector("thead tr") : table.querySelector("tbody")?.children[rowLineIdx - 2];
  if (!row) return -1;
  const x = view.coordsAtPos(caret)?.left ?? null;
  let best = -1, bestDist = Infinity;
  Array.from(row.children).forEach((cell, i) => {
    if (cell.classList.contains("cm-table-ctrl") || cell.classList.contains("cm-cell-checkonly")) return;
    const r = cell.getBoundingClientRect();
    const dist = x === null ? i : x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    if (dist < bestDist) { bestDist = dist; best = i; }
  });
  return best;
}

/** ↑/↓ into a table. To CodeMirror the table is one block, so the arrows jumped over it
 *  and no cell could be reached from the keyboard. Moving into one opens the cell under
 *  the caret instead: the header from above, the last row from below. */
function enterTableVertically(view: EditorView, forward: boolean): boolean {
  const sel = view.state.selection.main;
  if (!sel.empty) return false;
  const head = sel.head;
  const move = view.moveVertically(sel, forward);
  const target = move.head;
  // Only a move that skips lines can be skipping a table.
  if (Math.abs(view.state.doc.lineAt(target).number - view.state.doc.lineAt(head).number) <= 1) return false;
  for (const block of findTables(view.state)) {
    const entering = forward ? head <= block.from && target >= block.from : head >= block.to && target <= block.to;
    if (!entering) continue;
    const table = tableAt(view, block.from);
    const bodyRows = table?.querySelector("tbody")?.children.length ?? 0;
    const rowLineIdx = forward || bodyRows === 0 ? 0 : bodyRows + 1;
    const col = table ? cellColumnAt(view, table, rowLineIdx, head) : -1;
    if (col < 0) return false;
    const content = view.contentDOM.getBoundingClientRect();
    const goal = move.goalColumn ?? (view.coordsAtPos(head)?.left ?? content.left) - content.left;
    _tableEntry.set(view, { headerFrom: block.from, col, goal });
    reopenCell(view, block.from, rowLineIdx, col);
    return true;
  }
  return false;
}

/** Where ↑/↓ last came into a table from the text: the column it opened and the caret's
 *  goal column (CodeMirror's, relative to the content's left edge). ↑/↓ back out of that
 *  column lands at it again (leaveTable); a move across or a click forgets it. */
const _tableEntry = new WeakMap<EditorView, { headerFrom: number; col: number; goal: number }>();

/** The goal column ↑/↓ out of a cell takes into the text: the one it came in by while the
 *  caret stayed in its column, else the left of this cell's text — its editor's left, which
 *  sits at the text (no padding of its own). Client pixels only, like CodeMirror's goal:
 *  the cell's computed padding is a CSS length, not scaled by the interface zoom, so
 *  under one it landed a character off. */
function tableExitGoal(view: EditorView, headerFrom: number, col: number, field: HTMLElement): number {
  const entry = _tableEntry.get(view);
  if (entry && entry.headerFrom === headerFrom && entry.col === col) return entry.goal;
  return field.getBoundingClientRect().left - view.contentDOM.getBoundingClientRect().left;
}

const tableArrowKeys = Prec.high(keymap.of([
  { key: "ArrowDown", run: (view) => enterTableVertically(view, true) },
  { key: "ArrowUp", run: (view) => enterTableVertically(view, false) },
]));

/** Open the cell editor of the table whose header line starts at `headerFrom` — row 0
 *  is the header, row 2 the first body row (row 1 is the `| --- |` line). For a table
 *  just inserted: the caret sitting in its source is drawn beside the widget and the
 *  first keystroke would go to the line below. */
export function openTableCell(view: EditorView, headerFrom: number, rowLineIdx: number, colIndex: number): void {
  _tableEntry.delete(view);
  reopenCell(view, headerFrom, rowLineIdx, colIndex);
}

// The mousedowns reopenCell sends to open a cell where it is, not scrolled to (`reveal`).
const _opensInPlace = new WeakSet<Event>();

/** After a doc edit rebuilds the widget, find the table whose header sits at
 *  `headerFrom` and open the editor for (rowLineIdx, colIndex) — scrolled into view
 *  unless `reveal` is false. */
function reopenCell(view: EditorView, headerFrom: number, rowLineIdx: number, colIndex: number, reveal = true): void {
  const attempt = (): boolean => {
    const table = tableAt(view, headerFrom);
    let cell = rowLineIdx === 0
      ? (table?.querySelector("thead tr")?.children[colIndex] as HTMLElement | undefined)
      : (table?.querySelector("tbody")?.children[rowLineIdx - 2]?.children[colIndex] as HTMLElement | undefined);
    if (!cell) return false;
    // A checkbox cell opens no editor (a new row's first cell in a column of boxes): the
    // nearest one in its row that does — after it, else before it. A row of nothing but
    // boxes hands the keys back to the note rather than to nothing.
    if (cell.classList.contains("cm-cell-checkonly")) {
      const row = Array.from(cell.parentElement?.children ?? []) as HTMLElement[];
      const at = row.indexOf(cell);
      const opens = (c: HTMLElement) => !c.classList.contains("cm-cell-checkonly") && !c.classList.contains("cm-table-ctrl");
      const other = row.slice(at + 1).find(opens) ?? row.slice(0, at).reverse().find(opens);
      if (!other) { keepNoteFocus(view); return true; }
      cell = other;
    }
    const open = new MouseEvent("mousedown", { bubbles: true });
    if (!reveal) _opensInPlace.add(open);
    cell.dispatchEvent(open);
    return true;
  };
  // Synchronously first: CodeMirror has already rebuilt the widget by the time the
  // dispatch returns, and waiting a frame left the editor focused with the caret in
  // the doc — the next keystroke then landed in the row below instead of the cell.
  if (attempt()) return;
  requestAnimationFrame(() => { attempt(); });
}

// Quick inserts offered by "/" at the start of a line inside a cell editor.
interface CellSlashItem { label: string; insert: string; pageLink?: boolean }
// No checkbox here on purpose: a cell holding only boxes is a control, not text —
// it stops opening this editor at all, so inserting one would be a one-way door.
// Boxes are put on a whole column from the column window instead.
const CELL_SLASH_ITEMS: CellSlashItem[] = [
  { label: tk("List item"), insert: "- " },
  { label: tk("Numbered item"), insert: "1. " },
  { label: tk("Link to page"), insert: "", pageLink: true },
];

// The controls a cell holds besides its text (startCellEdit keeps them through an edit).
const CELL_STRUCTURAL = ".cm-table-resizer, .cm-table-delcol, .cm-table-drag-grip, .cm-table-col-drag-grip";

/** Map the click point to a caret offset in the cell's plain text, so opening the
 *  editor lands the caret where the user clicked. Falls back to the end for
 *  formatted cells (rendered text ≠ raw markdown) or when the point isn't a cell. */
function caretOffsetInCell(cell: HTMLElement, value: string, ev: MouseEvent): number {
  const doc = cell.ownerDocument;
  const range = doc.caretRangeFromPoint?.(ev.clientX, ev.clientY);
  if (!range || !cell.contains(range.startContainer)) return value.length;
  // The cell's own text only: a first-column cell also holds the row grip ("⠿"), a header
  // the "×" of its column, and with them counted the text never equalled the value —
  // a click there always put the caret at the end.
  const texts: Node[] = [];
  const walker = doc.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement?.closest(CELL_STRUCTURAL)) texts.push(node);
  }
  if (texts.map((n) => n.textContent ?? "").join("") !== value) return value.length;
  let offset = 0;
  for (const node of texts) {
    if (node === range.startContainer) return Math.min(offset + range.startOffset, value.length);
    offset += node.textContent?.length ?? 0;
  }
  return value.length;
}

/** Whether a cell field's caret is on its first (or last) line as drawn. Not just by "\n":
 *  a long cell wraps without one, and ↑ on its second line left the cell. A textarea
 *  doesn't tell where its caret is, so a hidden copy of the text, laid out alike, is
 *  measured: the letter at the caret against the first (or last) letter, by the tops of
 *  their boxes — letters, not empty markers, which WebKit may give no box at all. */
function caretOnEdgeLine(input: HTMLTextAreaElement, edge: "first" | "last"): boolean {
  const value = input.value;
  const at = edge === "first" ? input.selectionStart ?? 0 : input.selectionEnd ?? value.length;
  if (edge === "first" ? value.slice(0, at).includes("\n") : value.slice(at).includes("\n")) return false;
  if (edge === "first" ? at === 0 : at >= value.length) return true;
  // The caret is drawn on the line of the letter after it; at the end, or before a line
  // break (which has no box of its own), on the line of the one before.
  const i = at >= value.length || value[at] === "\n" ? at - 1 : at;
  const cs = getComputedStyle(input);
  const copy = document.createElement("div");
  for (const p of ["box-sizing", "width", "padding-left", "padding-right", "border-left-width", "border-right-width", "border-left-style", "border-right-style",
    "font-family", "font-size", "font-weight", "font-style", "font-variant", "font-stretch", "line-height", "letter-spacing", "word-spacing", "tab-size", "text-indent", "text-transform", "word-break"]) {
    copy.style.setProperty(p, cs.getPropertyValue(p));
  }
  Object.assign(copy.style, { position: "fixed", left: "0", top: "0", visibility: "hidden", pointerEvents: "none", whiteSpace: "pre-wrap", overflowWrap: "break-word" });
  const text = document.createTextNode(value);
  copy.appendChild(text);
  (input.parentElement ?? document.body).appendChild(copy);
  const top = (k: number) => {
    const range = document.createRange();
    range.setStart(text, k);
    range.setEnd(text, k + 1);
    return range.getBoundingClientRect().top;
  };
  // Letters on one line share a top; the next line is a whole line height down.
  const onEdge = edge === "first" ? top(i) - top(0) < 2 : top(value.length - 1) - top(i) < 2;
  copy.remove();
  return onEdge;
}

/** Show a floating dropdown for columns that have configured options. `pointerY` is
 *  where the click landed (client px), null when the cell was reached by keyboard. */
function showSelectDropdown(
  view: EditorView,
  _table: HTMLTableElement,
  cell: HTMLElement,
  options: ColOption[],
  currentValue: string,
  _rowLineIdx: number,
  _colIndex: number,
  pointerY: number | null,
  onSelect: (value: string) => void,
  /** Keyboard: Enter picks and moves down, Tab / Shift+Tab pick and move right / left. */
  onKeys: (value: string, dir: CellDir) => void,
): void {
  const existing = document.getElementById("cm-table-select-dropdown");
  if (existing) existing.remove();

  // Anchored to the line the tag sits on (or the pointer, when the click landed lower
  // in the cell), not to the cell's bottom edge — see tagMenuAnchorY.
  const rect = cell.getBoundingClientRect();
  const chip = cell.querySelector(".cm-table-chip")?.getBoundingClientRect();
  const cs = getComputedStyle(cell);
  const lineTop = chip ? chip.top : rect.top + parseFloat(cs.borderTopWidth) + parseFloat(cs.paddingTop);
  const lineBottom = chip ? chip.bottom : lineTop + (parseFloat(cs.lineHeight) || rect.height);
  const below = tagMenuAnchorY(lineBottom, pointerY);
  const above = below === lineBottom ? lineTop : below; // flipped up when there's no room below
  // Measured in client pixels, written as CSS lengths inside the zoomed page (uiZoom.ts).
  const px = (clientPx: number) => `${toCssPx(clientPx)}px`;
  const dropdown = document.createElement("div");
  dropdown.id = "cm-table-select-dropdown";
  dropdown.className = "cm-table-select-dropdown";
  dropdown.style.top = px(below + 2);
  dropdown.style.left = px(rect.left);
  dropdown.style.minWidth = `${Math.max(toCssPx(rect.width), 120)}px`;

  options.forEach((opt) => {
    const row = document.createElement("div");
    row.className = "cm-table-select-option" + (opt.value === currentValue ? " selected" : "");
    const chip = document.createElement("span");
    chip.className = "cm-table-chip";
    chip.textContent = opt.value;
    applyChipStyle(chip, opt.color);
    row.appendChild(chip);
    row.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      dropdown.remove();
      onSelect(opt.value);
    });
    dropdown.appendChild(row);
  });

  // Empty option to clear
  const clearRow = document.createElement("div");
  clearRow.className = "cm-table-select-option cm-table-select-clear";
  clearRow.textContent = t("— clear");
  clearRow.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    dropdown.remove();
    onSelect("");
  });
  dropdown.appendChild(clearRow);

  // The keyboard's place in the list: ↑/↓ move it, Enter/Tab take it. It starts on the
  // cell's own value, so Tab straight through keeps it.
  const values = [...options.map((o) => o.value), ""];
  const rows = Array.from(dropdown.children) as HTMLElement[];
  let active = Math.max(0, values.indexOf(currentValue));
  const highlight = () => rows.forEach((r, i) => r.classList.toggle("active", i === active));
  highlight();

  document.body.appendChild(dropdown);

  // Clamp so the dropdown never overflows the viewport
  const margin = 8;
  const dr = dropdown.getBoundingClientRect();
  if (dr.bottom > window.innerHeight - margin) {
    dropdown.style.top = px(Math.max(margin, above - dr.height - 2));
  }
  if (dr.right > window.innerWidth - margin) {
    dropdown.style.left = px(Math.max(margin, window.innerWidth - dr.width - margin));
  }

  // Outside click or Esc closes it. Both listeners go with the dropdown, however it
  // closes (a picked option removes it too).
  const dismiss = () => {
    dropdown.remove();
    document.removeEventListener("mousedown", close, true);
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("focusin", onFocusIn, true);
  };
  const close = (e: MouseEvent) => {
    if (!dropdown.isConnected) { dismiss(); return; }
    if (!dropdown.contains(e.target as Node)) dismiss();
  };
  // The list has no focus of its own — the note keeps it (the cell's press is prevented),
  // so every key it doesn't take goes into the note at the caret, often off screen. A
  // field of its own elsewhere (⌘F's find bar, Quick open) keeps its keys: the list
  // closes, as on a click there — it went on taking Enter and the arrows from them.
  const ownField = (target: EventTarget | null) => {
    const el = target instanceof HTMLElement ? target : null;
    return !keyBelongsToCellRange(el, el === view.contentDOM ? "editor" : "elsewhere");
  };
  const onFocusIn = (e: FocusEvent) => { if (ownField(e.target)) dismiss(); };
  // Clicked open while such a field had the focus (the find bar): the cell's press is
  // prevented, so the field kept it, and the first ↓ or Enter closed the list. The click
  // hands the focus to the note, as a click in its text does, and the list has the keys.
  if (ownField(document.activeElement)) view.focus();
  let typed = "", typedAt = 0;
  const onKey = (e: KeyboardEvent) => {
    if (!dropdown.isConnected) { dismiss(); return; }
    if (ownField(e.target)) { dismiss(); return; }
    if (e.isComposing || e.keyCode === 229) return;
    const take = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === "Escape") { take(); dismiss(); }
    else if (e.key === "ArrowDown") { take(); active = (active + 1) % values.length; highlight(); }
    else if (e.key === "ArrowUp") { take(); active = (active - 1 + values.length) % values.length; highlight(); }
    else if (e.key === "Enter" || e.key === "Tab") {
      take();
      dismiss();
      onKeys(values[active], e.key === "Enter" ? "down" : e.shiftKey ? "left" : "right");
    }
    // Backspace and Delete clear the tag, as "— clear" does.
    else if (e.key === "Backspace" || e.key === "Delete") { take(); dismiss(); onSelect(""); }
    else if (e.key.length === 1 && !e.metaKey && !(e.ctrlKey && !e.altKey)) {
      // Letters find an option by its start, as in a native list (typed within a second
      // of each other they make one prefix); nothing typed reaches the note.
      take();
      typed = (Date.now() - typedAt < 1000 ? typed : "") + e.key.toLowerCase();
      typedAt = Date.now();
      const hit = values.findIndex((v) => v !== "" && v.toLowerCase().startsWith(typed));
      if (hit >= 0) { active = hit; highlight(); }
    }
    // ⌘X / ⌘V would cut or paste the caret's line in the note behind the list.
    else if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.code === "KeyX" || e.code === "KeyV" || /^[xv]$/i.test(e.key))) take();
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("focusin", onFocusIn, true);
  setTimeout(() => document.addEventListener("mousedown", close, true), 0);
}

// ── Column options / sorting: opened as a modal by the app ────────────────────
// Everything about a column (its tag options, filling it, sorting by it) is edited
// in one window, the way an alarm is — see TableColModal. The editor only reports
// which column was right-clicked and where the table block sits; the modal produces
// the new block text and writes it back through the pane's replaceRange, so a stale
// <table> element can never be written through after the window has been open a while.

export interface TableColTarget {
  colName: string;
  colIndex: number;
  /** Char range of the whole table block, and its text as it was when opened. */
  from: number;
  to: number;
  raw: string;
}

const _tableColEditRegistry = new WeakMap<EditorView, (t: TableColTarget) => void>();

/** App hands the editor a callback that opens the column modal. */
export function registerTableColEdit(view: EditorView, fn: (t: TableColTarget) => void): void {
  _tableColEditRegistry.set(view, fn);
}

function openColModal(view: EditorView, table: HTMLTableElement, colIndex: number): void {
  const fn = _tableColEditRegistry.get(view);
  if (!fn) return;
  const { headerNo, totalLines } = tableGeom(view, table);
  const header = view.state.doc.line(headerNo);
  // The name as it stands now — the header may have been renamed a moment ago.
  const colName = parseTableRow(parseTableConfigPrefix(header.text)?.rest ?? header.text)[colIndex] ?? "";
  const to = view.state.doc.line(headerNo + totalLines - 1).to;
  // From the config line above, when there is one: the window rewrites it too.
  const home = configLineAbove(view.state.doc, headerNo);
  const from = home > 0 ? view.state.doc.line(home).from : header.from;
  fn({ colName, colIndex, from, to, raw: view.state.doc.sliceString(from, to) });
}

/** Put `text` over `from`–`to` of a cell's field as typing does: onto the field's own
 *  undo stack. Assigning `value` (⇧Enter, a "/" or "[[" pick) wiped that stack in both
 *  engines, so ⌘Z stopped at it. execCommand is the one undoable edit of a field (and
 *  it edits only the focused one); the plain edit stays as the fallback. */
function typeIntoField(field: HTMLTextAreaElement, from: number, to: number, text: string): void {
  field.setSelectionRange(from, to);
  const undoable = document.activeElement === field
    && (text ? document.execCommand("insertText", false, text) : from === to || document.execCommand("delete"));
  if (!undoable) field.setRangeText(text, from, to, "end");
}

/** Swap a rendered cell for an <input> of its raw markdown. Enter moves down (adding
 *  a row off the end), Tab/Shift-Tab move across cells, blur and Esc commit. */
function startCellEdit(
  view: EditorView,
  table: HTMLTableElement,
  cell: HTMLElement,
  align: string,
  value: string,
  rowLineIdx: number,
  colIndex: number,
  ev?: MouseEvent,
  options?: ColOption[],
  reveal = true,
): void {
  if (cell.querySelector("input, textarea")) return;
  // A range still selected in this table ends as one of its cells opens (↓ into the table
  // opens one without a click): its keys — Backspace, Esc, ⌘C — are the cell's now, and
  // Backspace in the cell used to empty every selected cell.
  if (_tableSelections.get(table)) _setRange(table, null, view);

  // Absolutely-positioned structural children (col resizer, delete-col button, row/col
  // drag grips) must survive replaceChildren — without a doc change there is no rebuild,
  // so anything dropped here is gone until the next edit (that was the "row grip vanishes
  // after clicking a cell" bug, most visible on empty rows).
  const STRUCTURAL = ["cm-table-resizer", "cm-table-delcol", "cm-table-drag-grip", "cm-table-col-drag-grip"];
  const structural = Array.from(cell.children).filter((c) =>
    STRUCTURAL.some((cls) => c.classList.contains(cls)),
  );

  // If this column has configured options — show a select dropdown instead of free input.
  // The cell keeps its content, so nothing is pinned: the table doesn't move at all.
  if (options && options.length > 0) {
    const cols = table.querySelectorAll("thead th:not(.cm-table-ctrl)").length;
    const lastLineIdx = table.querySelectorAll("tbody tr").length + 1;
    // Where the table is at the pick, not at the click: the note may have moved on
    // while the list was open, and a rebuilt table leaves this list with no cell. From
    // the keyboard the pick moves on, as Enter/Tab do in a text cell.
    const pick = (selected: string, dir: CellDir | null) => {
      if (!table.isConnected) return;
      const { headerNo, headerFrom } = tableGeom(view, table);
      const changes = cellChange(view, headerNo, rowLineIdx, colIndex, selected);
      const step = dir ? stepOpenCell(dir, rowLineIdx, colIndex, cols, lastLineIdx, true, (r, c) => isCheckOnlyCell(table, r, c)) : null;
      if (step?.insertRow) {
        const lastLine = view.state.doc.line(headerNo + lastLineIdx);
        const boxes = checkboxColumnsOf(view, headerNo, lastLineIdx + 1, cols);
        changes.push({ from: lastLine.to, to: lastLine.to, insert: "\n" + rowIndent(lastLine.text) + buildEmptyRow(cols, boxes) });
      }
      if (changes.length) view.dispatch({ changes, userEvent: "input" });
      else { cell.replaceChildren(...structural); renderCellInto(cell, selected, options.find((o) => o.value === selected), view); }
      if (step && (step.row !== rowLineIdx || step.col !== colIndex)) reopenCell(view, headerFrom, step.row, step.col);
    };
    showSelectDropdown(view, table, cell, options, value, rowLineIdx, colIndex, ev ? ev.clientY : null, (selected) => pick(selected, null), pick);
    return;
  }

  // Pin column widths before replacing cell content so table-layout: auto
  // doesn't reflow the columns when the <textarea> has a different intrinsic size.
  if (!table.style.tableLayout) pinColumnWidths(table, true);

  // <textarea>, not <input>: a cell can hold several lines — stored as `<br>` in
  // the markdown, edited as real newlines (Shift+Enter inserts one).
  const editValue = cellToEditText(value);
  const caret = Math.min(ev ? caretOffsetInCell(cell, value, ev) : editValue.length, editValue.length);
  const input = document.createElement("textarea");
  input.rows = 1;
  input.className = "cm-table-cell-input";
  input.value = editValue;
  if (align) input.style.textAlign = align;
  const autosize = () => { input.style.height = "auto"; input.style.height = `${input.scrollHeight}px`; };
  // The row keeps its height under the editor: a picture or a tag shows taller than its
  // markdown, and the row shrank on the way in, then sprang back open on the way out.
  const shownHeight = cell.getBoundingClientRect().height;
  cell.classList.add("cm-cell-editing");
  cell.replaceChildren(...structural, input);
  cell.style.height = `${toCssPx(shownHeight)}px`;
  input.focus({ preventScroll: true }); // revealCell below scrolls, by the least distance
  input.setSelectionRange(caret, caret); // caret at the click point, not select-all
  autosize();

  // The column widens with the text instead of wrapping it: a new column is only as
  // wide as its padding, so a name typed into it went down one letter per line. Body
  // text still wraps once the table fills the page, as it does when saved; a header
  // doesn't (a saved one never wraps either).
  const col = table.querySelector("colgroup")?.children[colIndex] as HTMLElement | undefined;
  const startWidth = col ? parseFloat(col.style.width) || 0 : 0;
  const outer = table.parentElement;
  const room = rowLineIdx === 0 || !outer ? null
    : startWidth + Math.max(0, renderedWidth(outer) - boxChromeWidth(outer) - renderedWidth(table) - 1);
  const cellChrome = boxChromeWidth(cell);
  const fitColumn = () => {
    if (!col) return;
    const probe = document.createElement("span");
    probe.className = "cm-table-measure";
    probe.textContent = input.value;
    cell.appendChild(probe);
    const textWidth = renderedWidth(probe) + 1; // +1: the caret after the last letter
    probe.remove();
    col.style.width = `${editedColumnWidth(startWidth, textWidth + cellChrome, room)}px`;
    // A page-wide table squeezed the grown column right back; a header holds its
    // width against that, and the other columns give way — as they do once saved.
    if (rowLineIdx === 0) input.style.minWidth = `${Math.max(2, textWidth)}px`;
  };
  const refit = () => { fitColumn(); autosize(); };
  // Markdown wider than what the cell showed ([[name]] behind a page button, a link's
  // address) wrapped onto a second line, and the row grew under the editor. The column
  // widens for it instead, as it does for typing, while the page has room.
  if (cell.getBoundingClientRect().height > shownHeight + 0.5) refit();
  if (reveal) revealCell(view, cell);
  // The editor can pull the focus back to its content while it settles the update
  // (clicking a cell in a non-active split, or reopening the next cell after Enter);
  // keystrokes then went into the document instead of the cell.
  requestAnimationFrame(() => {
    if (input.isConnected && document.activeElement !== input) {
      input.focus({ preventScroll: true });
      input.setSelectionRange(caret, caret);
    }
  });

  // The table's shape is fixed while this cell is open (anything that changes it lands
  // the cell first). Its place in the note is not — see liveTarget.
  const cols = table.querySelectorAll("thead th:not(.cm-table-ctrl)").length;
  const dataRows = table.querySelectorAll("tbody tr").length;
  const lastLineIdx = dataRows + 1; // header(0) + delimiter(1) + dataRows
  const openHeader = view.state.doc.lineAt(view.posAtDOM(table));
  const rowTextAtOpen = view.state.doc.line(openHeader.number + rowLineIdx).text;
  // The header's place, carried through every edit while the cell is open (OpenCell.map).
  let headerPos = openHeader.from;

  let done = false;

  // Where the row is NOW. A change elsewhere in the note while the cell is open — a
  // sync pull above the table, an AI answer inserted — moves the table, and line
  // numbers taken at the start then point at another row, or at `| --- |`. The row
  // must still read as it did when the cell opened, or there is no safe place to write.
  const liveTarget = (): { headerNo: number; headerFrom: number } | null => {
    // The table's top went in an edit (mapOpenCellPlace): another note took this one's
    // place, and CM may have kept the field in its own equal table — no table is the one.
    if (headerPos < 0) return null;
    let header;
    if (table.isConnected) {
      try { header = view.state.doc.lineAt(view.posAtDOM(table)); } catch { return null; }
    } else {
      // CM drops a block widget scrolled far out of view, the open field with it. That's
      // no change to the table: it's still in the note, where its header went — the text
      // typed used to go to the clipboard with a toast. Only a table gone from there
      // (rewritten from outside) leaves the text no place.
      if (headerPos > view.state.doc.length) return null;
      header = view.state.doc.lineAt(headerPos);
      if (header.from !== headerPos || !findTables(view.state).some((b) => b.from === headerPos)) return null;
    }
    const rowNo = header.number + rowLineIdx;
    if (rowNo > view.state.doc.lines || view.state.doc.line(rowNo).text !== rowTextAtOpen) return null;
    return { headerNo: header.number, headerFrom: header.from };
  };

  // ── Wiki-link autocomplete state ──────────────────────────────────────────
  let wikiDropdown: HTMLDivElement | null = null;
  let wikiActiveIdx = 0;
  let wikiMatches: CellLinkChoice[] = [];

  const closeWikiDropdown = () => { wikiDropdown?.remove(); wikiDropdown = null; wikiMatches = []; };

  // ── Slash menu ("/" at the start of a cell line → quick list inserts) ─────
  let slashDropdown: HTMLDivElement | null = null;
  let slashActiveIdx = 0;
  let slashMatches: CellSlashItem[] = [];

  const closeSlashDropdown = () => { slashDropdown?.remove(); slashDropdown = null; slashMatches = []; };

  const updateSlashHighlight = () => {
    if (!slashDropdown) return;
    Array.from(slashDropdown.children).forEach((el, i) => el.classList.toggle("active", i === slashActiveIdx));
  };

  // Replace the "/query" on the current line with the picked prefix.
  const selectSlashItem = (item: CellSlashItem) => {
    const caretPos = input.selectionStart ?? input.value.length;
    const lineStart = input.value.slice(0, caretPos).lastIndexOf("\n") + 1;
    typeIntoField(input, lineStart, caretPos, item.insert);
    closeSlashDropdown();
    if (item.pageLink) {
      // The "/…" is gone; the cell lands, and the page picked next goes where it stood.
      const pos = caretPoint();
      if (pos !== null) _pageLinkEditRegistry.get(view)?.(pos, pos);
      return;
    }
    refit();
    input.focus({ preventScroll: true });
  };

  // Clamp a floating dropdown under the input, shifted back inside the viewport.
  const positionDropdown = (dd: HTMLDivElement) => {
    const rect = input.getBoundingClientRect();
    // Measured in client pixels, written as CSS lengths — the interface zoom scales
    // the second, so every value crosses through toCssPx (see uiZoom.ts).
    const px = (clientPx: number) => toCssPx(clientPx) + "px";
    dd.style.left = px(rect.left);
    dd.style.top = px(rect.bottom + 2);
    dd.style.minWidth = px(rect.width);
    document.body.appendChild(dd);
    const dr = dd.getBoundingClientRect();
    if (dr.right > window.innerWidth - 8) dd.style.left = px(Math.max(0, window.innerWidth - dr.width - 8));
    if (dr.bottom > window.innerHeight - 8) dd.style.top = px(Math.max(0, rect.top - dr.height - 2));
  };

  const updateWikiHighlight = () => {
    if (!wikiDropdown) return;
    Array.from(wikiDropdown.children).forEach((el, i) => el.classList.toggle("active", i === wikiActiveIdx));
  };

  const selectWikiMatch = (name: string) => {
    const val = input.value;
    const caret = input.selectionStart ?? val.length;
    const openBracket = val.slice(0, caret).lastIndexOf("[[");
    // Inside a link already ("[[Pl|]]"): its "]]" is taken over, not dropped as it was —
    // the pick left "[[Plan" behind, a link with no end.
    const end = val.startsWith("]]", caret) ? caret + 2 : caret;
    typeIntoField(input, openBracket, end, `[[${name}]]`);
    closeWikiDropdown();
    refit();
  };

  // Always restore the cell's rendered content so a stray <input> can never get
  // stuck in it (that was the "cell stays blocked / orange border lingers" bug).
  const restore = (raw: string) => { cell.classList.remove("cm-cell-editing"); cell.style.height = ""; cell.replaceChildren(...structural); renderCellInto(cell, raw, undefined, view); };

  const finish = () => {
    done = true;
    closeWikiDropdown();
    closeSlashDropdown();
    if (_openCells.get(view) === openCell) _openCells.delete(view);
    _openCellByTable.delete(table);
  };

  // The row is gone or rewritten under the cell: writing by the old coordinates would
  // land in some other row. What was typed goes to the clipboard, not into the void.
  const strand = (next: string) => {
    if (input.isConnected) restore(value);
    if (next === editTextToCell(editValue)) return; // nothing was typed
    void navigator.clipboard.writeText(cellToEditText(next)).catch(() => {});
    showToast(t("The table changed while the cell was open — your text is in the clipboard"), "error");
  };

  const commit = (canonical = false): ChangeSet | null => {
    closeWikiDropdown();
    closeSlashDropdown();
    if (done) return null;
    finish();
    const next = editTextToCell(input.value);
    const at = liveTarget();
    if (!at) { strand(next); return null; }
    const change = cellChange(view, at.headerNo, rowLineIdx, colIndex, next, canonical);
    if (!change.length) { restore(next); return null; } // no doc change ⇒ no rebuild ⇒ clear the input ourselves
    const tr = view.state.update({ changes: change, userEvent: "input" });
    view.dispatch(tr); // rebuild yields fresh DOM
    return tr.changes;
  };

  // The cell's caret as a document position, after the cell is written: the text before
  // the caret mapped over the cell as the note stores it (caretInStoredCell). A cell that
  // reads the same isn't rewritten — a picker or a save dialog cancelled next left its
  // `<br/>` or hand-aligned padding rewritten, a change nobody made and an undo step that
  // showed nothing. Only a short row's missing cell is made, for the caret to go into.
  const caretPoint = (): number | null => {
    if (done) return null;
    const text = input.value;
    const caretAt = input.selectionStart ?? text.length;
    const at = liveTarget();
    if (!at) return null;
    commit(!cellSpans(view.state.doc.line(at.headerNo + rowLineIdx).text)[colIndex]);
    const line = view.state.doc.line(at.headerNo + rowLineIdx);
    const span = cellSpans(line.text)[colIndex];
    if (!span) return null;
    return line.from + span.from + caretInStoredCell(line.text.slice(span.from, span.to), text.slice(0, caretAt));
  };

  const openCell: OpenCell = {
    commit,
    map: (changes) => { headerPos = mapOpenCellPlace(changes, headerPos); },
    discard: () => {
      if (done) return;
      finish();
      if (input.isConnected) restore(value);
    },
    caretPoint,
  };
  _openCells.set(view, openCell);
  _openCellByTable.set(table, openCell);

  // `allowInsert`: Enter/Tab off the last cell appends a row; arrow keys don't.
  const navigate = (dir: CellDir, allowInsert = true) => {
    if (done) return;
    finish();
    const next = editTextToCell(input.value);
    const at = liveTarget();
    if (!at) { strand(next); return; }
    const change = cellChange(view, at.headerNo, rowLineIdx, colIndex, next);

    // An arrow off the table's top or bottom edge leaves it (`exit`), back into the text.
    // A checkbox cell on the way is stepped over: it has no editor to open.
    const { row: targetRow, col: targetCol, insertRow, exit } = stepOpenCell(dir, rowLineIdx, colIndex, cols, lastLineIdx, allowInsert, (r, c) => isCheckOnlyCell(table, r, c));

    const changes: { from: number; to?: number; insert: string }[] = [];
    changes.push(...change);
    if (insertRow) {
      const lastLine = view.state.doc.line(at.headerNo + lastLineIdx);
      const boxes = checkboxColumnsOf(view, at.headerNo, lastLineIdx + 1, cols);
      changes.push({ from: lastLine.to, insert: "\n" + rowIndent(lastLine.text) + buildEmptyRow(cols, boxes) });
    }
    // Where ↑/↓ out of the table lands, measured before the write rebuilds it under this cell.
    const exitGoal = exit ? tableExitGoal(view, at.headerFrom, colIndex, input) : null;
    if (changes.length) view.dispatch({ changes, userEvent: "input" });
    else restore(next);

    const moved = targetRow !== rowLineIdx || targetCol !== colIndex;
    if (targetCol !== colIndex) _tableEntry.delete(view); // a move across forgets the way in
    if (moved) reopenCell(view, at.headerFrom, targetRow, targetCol);
    else if (exit) leaveTable(view, at.headerFrom, exit, exitGoal);
    // Nowhere to go (⇧Tab in the first cell): the cell stays open — closed, the focus
    // went nowhere and the next keystroke was lost.
    else reopenCell(view, at.headerFrom, rowLineIdx, colIndex);
  };

  // Chromium (so WebView2) also fires blur on a field taken out of the page, and CM takes
  // it out inside its own DOM update — the table scrolled far out of view, or rebuilt —
  // where the table can't be found and a dispatch throws. The commit waits for the update
  // to end (and does nothing if something landed the cell meanwhile).
  input.addEventListener("blur", () => {
    if (document.hasFocus()) { queueMicrotask(() => commit()); return; }
    // The window itself went (⌘Tab / Alt+Tab to copy something): both engines blur the
    // field then. The text lands all the same — left in the field it was in no save for as
    // long as the app was away: a crash lost it, and a sync rewriting the row handed it to
    // a clipboard an unfocused page can't write. The cell opens again as the window comes
    // back, the caret where it was, so to the user it stayed open (reopenAwayCell).
    queueMicrotask(() => {
      if (done) return;
      const text = input.value;
      const anchor = landedEditOffset(text, input.selectionDirection === "backward" ? input.selectionEnd : input.selectionStart);
      const head = landedEditOffset(text, input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd);
      const at = liveTarget();
      const written = commit();
      if (!at) return; // stranded: there's no cell to come back to
      const place = awayCellPlace(view.state, at.headerFrom, rowLineIdx, colIndex, written);
      if (!place) return;
      _awayCells.set(view, { ...place, anchor, head });
      window.addEventListener("focus", () => reopenAwayCell(view), { once: true });
    });
  });

  // A spreadsheet range (or a table copied as markdown) pastes across the cells from this
  // one on, growing the table to fit — not into this one cell as tabs and line breaks.
  // The pasted range stays selected, as in a spreadsheet: ⌘C and Delete work on it.
  input.addEventListener("paste", (e) => {
    // A screenshot: saved like one pasted in the text, its embed put where the caret was
    // (the cell lands first — the save dialog takes the focus).
    const image = Array.from(e.clipboardData?.items ?? []).find((it) => it.type.startsWith("image/"));
    const saveImage = _cellImageSavers.get(view);
    if (image && saveImage) {
      const blob = image.getAsFile();
      if (!blob) return;
      e.preventDefault();
      const pos = caretPoint();
      if (pos === null) return;
      void saveImage(blob, image.type).then((embed) => {
        if (embed && pos <= view.state.doc.length) view.dispatch({ changes: { from: pos, insert: embed }, userEvent: "input" });
      });
      return;
    }
    const pasted = e.clipboardData?.getData("text/plain") ?? "";
    const htmlRows = clipboardTableRows(e.clipboardData);
    const grid = parseClipboardGrid(pasted, htmlRows)
      // One column from a spreadsheet: no tab in its text, the range is in its HTML.
      ?? parseClipboardColumn(pasted, htmlRows);
    if (!grid || (grid.length === 1 && grid[0].length === 1)) return;
    e.preventDefault();
    if (done) return;
    finish();
    const at = liveTarget();
    if (!at) { strand(editTextToCell(input.value)); return; }
    pasteGridAt(view, at.headerNo, lastLineIdx, rowLineIdx, colIndex, grid);
  });
  input.addEventListener("keydown", (e) => {
    // An input method (Chinese, Japanese…) owns Enter, arrows and Esc while it composes:
    // Enter picks a candidate there, it must not close the cell. WebKit reports the
    // committing Enter with isComposing already false, hence keyCode 229 too.
    if (e.isComposing || e.keyCode === 229) return;
    if (wikiDropdown) {
      if (e.key === "ArrowDown") { e.preventDefault(); wikiActiveIdx = Math.min(wikiActiveIdx + 1, wikiMatches.length - 1); updateWikiHighlight(); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); wikiActiveIdx = Math.max(wikiActiveIdx - 1, 0); updateWikiHighlight(); return; }
      // Tab takes the pick too, as in the "/" list below: it wrote the half-typed "[[Pla".
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); selectWikiMatch(wikiMatches[wikiActiveIdx].target); return; }
      if (e.key === "Escape") { e.preventDefault(); closeWikiDropdown(); return; }
    }
    if (slashDropdown) {
      if (e.key === "ArrowDown") { e.preventDefault(); slashActiveIdx = Math.min(slashActiveIdx + 1, slashMatches.length - 1); updateSlashHighlight(); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); slashActiveIdx = Math.max(slashActiveIdx - 1, 0); updateSlashHighlight(); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); selectSlashItem(slashMatches[slashActiveIdx]); return; }
      if (e.key === "Escape") { e.preventDefault(); closeSlashDropdown(); return; }
    }
    // ⌘Z / Ctrl+Z with nothing typed in the cell is the note's undo: the row or column
    // the cell was opened in, a paste, a sort. The field's own history is empty then,
    // and the key did nothing. Once something is typed, the field undoes that first.
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    const isUndoKey = mod && (e.code === "KeyZ" || e.key.toLowerCase() === "z");
    const isRedoKey = mod && (e.code === "KeyY" || e.key.toLowerCase() === "y");
    if ((isUndoKey || isRedoKey) && input.value === editValue) {
      e.preventDefault();
      if (!done) { finish(); if (input.isConnected) restore(value); }
      view.focus();
      if (isRedoKey || e.shiftKey) redo(view);
      else undo(view);
      return;
    }
    // ⌘B / ⌘I / ⌘⇧X as in the note (toggleInlineMark): a cell holds markdown and draws it
    // bold, but the keys did nothing here. ⌘ on a Mac, Ctrl elsewhere, as the note's own
    // Mod-b: a Mac's Ctrl+B moves the caret back a letter in a text field.
    const markMod = !e.altKey && (/Mac/.test(navigator.platform) ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey);
    const mark = !markMod ? null : !e.shiftKey && isLetterKey(e, "b") ? "**" : !e.shiftKey && isLetterKey(e, "i") ? "*" : e.shiftKey && isLetterKey(e, "x") ? "~~" : null;
    if (mark) {
      e.preventDefault();
      const r = toggleInlineMark(input.value, input.selectionStart ?? 0, input.selectionEnd ?? 0, mark);
      const one = r.changes.length === 1 ? r.changes[0] : null;
      if (one) {
        if (one.from !== one.to || one.insert) {
          input.setSelectionRange(one.from, one.to);
          // As typing, so the field's own ⌘Z takes it back; set directly where that's refused.
          const typed = one.insert ? document.execCommand("insertText", false, one.insert) : document.execCommand("delete");
          if (!typed) input.setRangeText(one.insert, one.from, one.to);
        }
      } else {
        // Marks on several of the cell's lines at once: set directly, the last first so
        // the offsets of the others still hold.
        for (const c of [...r.changes].sort((x, y) => y.from - x.from)) input.setRangeText(c.insert, c.from, c.to);
      }
      input.setSelectionRange(Math.min(r.anchor, r.head), Math.max(r.anchor, r.head));
      refit();
      return;
    }
    const caretAtStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const caretAtEnd = input.selectionStart === input.value.length && input.selectionEnd === input.value.length;
    // An arrow steps to the next cell only bare, off the field's edge: ⇧ selects, ⌘ and ⌥
    // move within the text, as in any text field — ⇧↑ used to close the cell and open the
    // one above. ↑/↓ leave only from the edge line as drawn (caretOnEdgeLine).
    const bare = !e.shiftKey && !e.metaKey && !e.altKey && !e.ctrlKey;
    if (e.key === "Enter" && e.shiftKey) {
      // Shift+Enter: newline inside the cell; list/checkbox items self-continue,
      // and an empty item ends the list (its dangling prefix is stripped).
      e.preventDefault();
      const s = input.selectionStart ?? input.value.length;
      const epos = input.selectionEnd ?? s;
      const before = input.value.slice(0, s);
      const lineStart = before.lastIndexOf("\n") + 1;
      const curLine = before.slice(lineStart);
      const cont = listContinuation(curLine);
      if (cont && curLine.trim() === cont.trim()) typeIntoField(input, lineStart, epos, "");
      else typeIntoField(input, s, epos, "\n" + cont);
      refit();
    }
    else if (e.key === "Enter") { e.preventDefault(); navigate("down"); }
    else if (e.key === "Tab") { e.preventDefault(); navigate(e.shiftKey ? "left" : "right"); }
    // Esc leaves the cell keeping what was typed — it used to throw the text away — for
    // the line below the table, as ↓ off its last row does: the focus went nowhere, and
    // the next keystroke was lost.
    else if (e.key === "Escape") {
      e.preventDefault();
      const at = liveTarget();
      commit();
      if (at) leaveTable(view, at.headerFrom, "down");
    }
    else if (bare && e.key === "ArrowUp" && caretOnEdgeLine(input, "first")) { e.preventDefault(); navigate("up", false); }
    else if (bare && e.key === "ArrowDown" && caretOnEdgeLine(input, "last")) { e.preventDefault(); navigate("down", false); }
    else if (bare && e.key === "ArrowLeft" && caretAtStart) { e.preventDefault(); navigate("left", false); }
    else if (bare && e.key === "ArrowRight" && caretAtEnd) { e.preventDefault(); navigate("right", false); }
  });

  input.addEventListener("input", () => {
    refit();
    const val = input.value;
    const caret = input.selectionStart ?? val.length;
    const m = val.slice(0, caret).match(/\[\[([^\]]*)$/);
    if (!m) {
      closeWikiDropdown();
      // No wiki context → maybe a slash menu: "/" at the start of the current line.
      const lineBefore = val.slice(0, caret).split("\n").pop() ?? "";
      const sm = /^\/(.*)$/.exec(lineBefore);
      closeSlashDropdown();
      if (!sm) return;
      const typed = sm[1].toLowerCase();
      slashMatches = CELL_SLASH_ITEMS.filter((it) => t(it.label).toLowerCase().includes(typed));
      if (!slashMatches.length) return;
      slashActiveIdx = 0;
      const sd = document.createElement("div");
      sd.className = "cm-table-wiki-dropdown";
      slashDropdown = sd;
      slashMatches.forEach((it, i) => {
        const item = document.createElement("div");
        item.className = "cm-table-wiki-item";
        item.textContent = t(it.label);
        item.addEventListener("mousedown", (e) => { e.preventDefault(); selectSlashItem(it); });
        item.addEventListener("mouseover", () => { slashActiveIdx = i; updateSlashHighlight(); });
        sd.appendChild(item);
      });
      positionDropdown(sd);
      updateSlashHighlight();
      return;
    }
    closeSlashDropdown();

    const getFiles = _tableFilesProvider;
    if (!getFiles) { closeWikiDropdown(); return; }
    const newMatches = cellLinkChoices(getFiles(), _vaultRootRegistry.get(view)?.() ?? null, m[1]);

    closeWikiDropdown();
    if (!newMatches.length) return;
    wikiMatches = newMatches;

    wikiActiveIdx = 0;
    const dd = document.createElement("div");
    dd.className = "cm-table-wiki-dropdown";
    wikiDropdown = dd;

    wikiMatches.forEach((choice, i) => {
      const item = document.createElement("div");
      item.className = "cm-table-wiki-item";
      item.textContent = choice.name;
      if (choice.folder) {
        const folder = document.createElement("span");
        folder.className = "cm-table-wiki-folder";
        folder.textContent = choice.folder;
        item.appendChild(folder);
      }
      item.addEventListener("mousedown", (e) => { e.preventDefault(); selectWikiMatch(choice.target); });
      item.addEventListener("mouseover", () => { wikiActiveIdx = i; updateWikiHighlight(); });
      dd.appendChild(item);
    });

    positionDropdown(dd);
    updateWikiHighlight();
  });
}

/** Thin bar at the top of a header cell — lets the user drag columns to reorder. */
function makeColDragGrip(view: EditorView, tableEl: HTMLTableElement, thEl: HTMLTableCellElement, colIndex: number): HTMLElement {
  const grip = document.createElement("div");
  grip.className = "cm-table-col-drag-grip";
  grip.title = t("Drag to reorder column");
  grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isSecondaryPress(e)) return; // the menu's press, not a drag
    // A cell being typed in lands first; if that rebuilt the table, drag in the new one.
    const table = afterOpenCell(view, tableEl);
    if (!table) return;
    const th = table === tableEl ? thEl : table.querySelectorAll<HTMLTableCellElement>("thead th:not(.cm-table-ctrl)")[colIndex];
    if (!th) return;
    const htr = table.querySelector("thead tr");
    if (!htr) return;
    const ths = Array.from(htr.querySelectorAll("th:not(.cm-table-ctrl)")) as HTMLTableCellElement[];
    const colCount = ths.length;
    th.classList.add("cm-col-dragging");
    let targetColIdx = -1;
    let insertAfter = false;
    const clearTargets = () => {
      ths.forEach((t) => t.classList.remove("cm-col-drag-left", "cm-col-drag-right"));
    };
    const onMove = (me: MouseEvent) => {
      clearTargets();
      for (const el of document.elementsFromPoint(me.clientX, me.clientY)) {
        const tgt = (el as HTMLElement).closest<HTMLTableCellElement>("thead th");
        if (!tgt || tgt.closest("table") !== table || tgt === th || tgt.classList.contains("cm-table-ctrl")) continue;
        const rect = tgt.getBoundingClientRect();
        insertAfter = me.clientX >= rect.left + rect.width / 2;
        targetColIdx = ths.indexOf(tgt);
        tgt.classList.add(insertAfter ? "cm-col-drag-right" : "cm-col-drag-left");
        return;
      }
      targetColIdx = -1;
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      th.classList.remove("cm-col-dragging");
      clearTargets();
      if (targetColIdx < 0) return;
      const destination = insertAfter ? targetColIdx + 1 : targetColIdx;
      const to = Math.min(Math.max(0, colIndex < destination ? destination - 1 : destination), colCount - 1);
      if (to !== colIndex) moveTableColumnTo(view, table, colIndex, to);
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  return grip;
}

/** Drag grip on the left edge of the first body cell — lets the user reorder rows. */
function makeRowDragGrip(view: EditorView, tableEl: HTMLTableElement, trEl: HTMLTableRowElement, rowLineIdx: number): HTMLElement {
  const grip = document.createElement("div");
  grip.className = "cm-table-drag-grip";
  grip.textContent = "⠿";
  grip.title = t("Drag to reorder");
  grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isSecondaryPress(e)) return; // the menu's press, not a drag
    // A cell being typed in lands first; if that rebuilt the table, drag in the new one.
    const table = afterOpenCell(view, tableEl);
    if (!table) return;
    const tbody = table.querySelector("tbody");
    if (!tbody) return;
    const tr = table === tableEl ? trEl : tbody.rows[rowLineIdx - 2];
    if (!tr) return;
    const fromBodyIdx = rowLineIdx - 2;
    tr.classList.add("cm-row-dragging");
    let targetBodyIdx = -1;
    let insertAfter = false;
    const clearTargets = () => {
      tbody.querySelectorAll(".cm-row-drag-above, .cm-row-drag-below").forEach((r) =>
        r.classList.remove("cm-row-drag-above", "cm-row-drag-below"),
      );
    };
    const SCROLL_ZONE = 80;
    const SCROLL_SPEED = 10;
    let scrollRaf: number | null = null;
    const scroller = table.closest<HTMLElement>(".cm-scroller");
    const doScroll = (dir: 1 | -1) => {
      if (scroller) scroller.scrollTop += dir * SCROLL_SPEED;
      scrollRaf = requestAnimationFrame(() => doScroll(dir));
    };
    const stopScroll = () => {
      if (scrollRaf !== null) { cancelAnimationFrame(scrollRaf); scrollRaf = null; }
    };
    const onMove = (me: MouseEvent) => {
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        if (me.clientY < sr.top + SCROLL_ZONE) {
          if (scrollRaf === null) doScroll(-1);
        } else if (me.clientY > sr.bottom - SCROLL_ZONE) {
          if (scrollRaf === null) doScroll(1);
        } else {
          stopScroll();
        }
      }
      clearTargets();
      for (const el of document.elementsFromPoint(me.clientX, me.clientY)) {
        const row = (el as HTMLElement).closest<HTMLTableRowElement>("tbody tr");
        if (!row || row.closest("table") !== table || row === tr) continue;
        const rect = row.getBoundingClientRect();
        insertAfter = me.clientY >= rect.top + rect.height / 2;
        targetBodyIdx = Array.from(tbody.rows).indexOf(row);
        row.classList.add(insertAfter ? "cm-row-drag-below" : "cm-row-drag-above");
        return;
      }
      targetBodyIdx = -1;
    };
    const onUp = () => {
      stopScroll();
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      tr.classList.remove("cm-row-dragging");
      clearTargets();
      if (targetBodyIdx < 0) return;
      const destination = insertAfter ? targetBodyIdx + 1 : targetBodyIdx;
      if (destination !== fromBodyIdx && destination !== fromBodyIdx + 1) {
        moveTableRow(view, table, fromBodyIdx, destination);
      }
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  return grip;
}

/** Move body row fromBodyIdx to position toBodyIdx (both 0-based). */
const moveTableRow = tableOp("moveTableRow", (view: EditorView, table: HTMLTableElement, fromBodyIdx: number, toBodyIdx: number) => {
  const { headerNo } = tableGeom(view, table);
  const numRows = table.querySelectorAll("tbody tr").length;
  // Clamp to numRows (not numRows-1): toBodyIdx === numRows means "append after the last
  // row". After removing the dragged row the splice index becomes numRows-1 = end of the
  // reordered array, so the row lands at the very bottom. Clamping to numRows-1 dropped it
  // one short of the bottom.
  const to = Math.max(0, Math.min(numRows, toBodyIdx));
  const texts: string[] = [];
  for (let i = 0; i < numRows; i++) texts.push(view.state.doc.line(headerNo + 2 + i).text);
  const moved = texts[fromBodyIdx];
  const reordered = texts.filter((_, i) => i !== fromBodyIdx);
  reordered.splice(to > fromBodyIdx ? to - 1 : to, 0, moved);
  const changes = reordered.map((text, i) => {
    const line = view.state.doc.line(headerNo + 2 + i);
    return { from: line.from, to: line.to, insert: text };
  });
  view.dispatch({ changes, userEvent: "input" });
});

/** A drag handle on a header cell's right edge that resizes that column. Visual only —
 * GFM has no column-width syntax: `onResized` keeps the widths for the session (see
 * _colWidths), a restart forgets them. */
function makeColResizer(table: HTMLTableElement, colgroup: HTMLElement, index: number, onResized: () => void): HTMLElement {
  const grip = document.createElement("div");
  grip.className = "cm-table-resizer";
  grip.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isSecondaryPress(e)) return;
    const cols = Array.from(colgroup.children) as HTMLElement[];
    // Freeze every column at its current rendered width so adjusting one column
    // doesn't reflow the rest.
    const startW = pinColumnWidths(table, false)[index];
    const startX = e.clientX;
    const onMove = (ev: MouseEvent) => {
      // The pointer moves in client pixels, the width is a CSS length the interface zoom
      // scales again: unconverted, the edge ran ahead of the pointer at 150%.
      cols[index].style.width = Math.max(40, startW + toCssPx(ev.clientX - startX)) + "px";
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      onResized();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  });
  return grip;
}

// One scan per text: the table field, its guards, the inline pass and the search all ask
// for the tables of the same document, and on a 20k-line note each scan took 6–20 ms —
// several of them for every keystroke and caret move. Nothing changes the blocks.
const _tablesByDoc = new WeakMap<Text, TableBlock[]>();

/** Find every pipe-table block in the document (header + delimiter + body rows). */
function findTables(state: EditorState): TableBlock[] {
  const known = _tablesByDoc.get(state.doc);
  if (known) return known;
  const blocks: TableBlock[] = [];
  const total = state.doc.lines;
  const fmEnd = getFmBlockEnd(state);
  let inFence = false;
  let i = 1;
  while (i <= total) {
    const line = state.doc.line(i);
    if (/^\s*(```|~~~)/.test(line.text)) { inFence = !inFence; i++; continue; }
    if (inFence || line.from < fmEnd) { i++; continue; }
    if (i + 1 <= total && line.text.includes("|") && isTableDelimiter(state.doc.line(i + 1).text)) {
      let j = i + 2;
      while (j <= total) {
        const t = state.doc.line(j).text;
        if (t.trim() === "" || !t.includes("|") || /^\s*(```|~~~)/.test(t)) break;
        j++;
      }
      const lastLine = j - 1;
      const lines: string[] = [];
      for (let k = i; k <= lastLine; k++) lines.push(state.doc.line(k).text);
      // Its own line above the header (hidden with the table); the older homes are
      // read too, and rendered right until tableConfigMoves rewrites them.
      const configLineNo = configLineAbove(state.doc, i);
      let config: TableColConfig | null = configLineNo > 0 ? splitDelimiterConfig(state.doc.line(configLineNo).text).config : null;
      const delimSplit = splitDelimiterConfig(lines[1]);
      if (delimSplit.config !== null) { lines[1] = delimSplit.delim; config = { ...config, ...delimSplit.config }; }
      if (config === null && i > 1) {
        // Stuck to the end of real content (a checklist): left visible until moved.
        const ps = splitDelimiterConfig(state.doc.line(i - 1).text);
        if (ps.config) config = ps.config;
      }
      const glued = parseTableConfigPrefix(lines[0]);
      if (glued) { config = { ...glued.config, ...config }; lines[0] = glued.rest; }
      blocks.push({ from: line.from, to: state.doc.line(lastLine).to, fromLine: i, toLine: lastLine, lines, config, configLineNo });
      i = lastLine + 1;
      continue;
    }
    i++;
  }
  _tablesByDoc.set(state.doc, blocks);
  return blocks;
}

/** ⌘F found `pos` inside a table: the cell holding it lights up (the caret can't go in
 *  there — caretOutOfTables), and the table's range comes back so the search can scroll
 *  to it and step on from it. null — not in a table; any light from before goes out. */
export function markTableSearchHit(view: EditorView, pos: number | null): { from: number; to: number } | null {
  for (const el of Array.from(view.dom.querySelectorAll(".cm-cell-search-hit"))) el.classList.remove("cm-cell-search-hit");
  if (pos === null) return null;
  const b = findTables(view.state).find((t) => pos >= t.from && pos < t.to);
  if (!b) return null;
  const line = view.state.doc.lineAt(pos);
  const rowLineIdx = line.number - b.fromLine;
  if (rowLineIdx !== 1) {
    // The column: the unescaped pipes before it, less the row's leading one.
    const before = line.text.slice(0, pos - line.from);
    const pipes = (before.match(/(?<!\\)\|/g) ?? []).length;
    const col = Math.max(0, pipes - (line.text.trimStart().startsWith("|") ? 1 : 0));
    const light = (): boolean => {
      const table = tableAt(view, b.from);
      const row = rowLineIdx === 0 ? table?.querySelector("thead tr") : table?.querySelector("tbody")?.children[rowLineIdx - 2];
      const cell = row?.children[col];
      if (!cell) return false;
      cell.classList.add("cm-cell-search-hit");
      return true;
    };
    if (!light()) requestAnimationFrame(() => { light(); });
  }
  return { from: b.from, to: b.to };
}

/** Every table of the note, as it's rendered — for the replace guards (guardedReplace),
 *  which keep a table's delimiter row and the pipes between its cells. */
export function tablesIn(state: EditorState): readonly TableBlock[] {
  return findTables(state);
}

/** Where a table starts in the document: its config line, or its header. */
function tableTop(doc: Text, table: TableBlock): number {
  return table.configLineNo > 0 ? doc.line(table.configLineNo).from : table.from;
}

/** Char ranges of all tables (always rendered) — the inline plugin skips them. */
function renderedTableRanges(state: EditorState): { from: number; to: number }[] {
  return findTables(state).map((b) => ({ from: b.from, to: b.to }));
}

// Tables stay rendered even with the caret inside (no raw pipes); editing happens
// inline in the cells (see TableWidget). So every table block becomes a widget.
function makeTableDeco(state: EditorState): DecorationSet {
  const decos: Range<Decoration>[] = [];
  for (const b of findTables(state)) {
    // Hide the config line above the table
    if (b.configLineNo > 0) {
      const cfgLine = state.doc.line(b.configLineNo);
      // Replace the line + its trailing newline so it vanishes completely
      const hideEnd = Math.min(cfgLine.to + 1, b.from);
      decos.push(Decoration.replace({ widget: hiddenWidget, tableConfig: true }).range(cfgLine.from, hideEnd));
      // …and its row folded to nothing: an empty line stood above every configured table.
      decos.push(Decoration.line({ class: "cm-table-config-line" }).range(cfgLine.from));
    }
    decos.push(Decoration.replace({ block: true, widget: new TableWidget(b.lines, b.config) }).range(b.from, b.to));
  }
  return Decoration.set(decos, true);
}

// The open cell's table carried through each edit (OpenCell.map): the widget can leave
// the page while the cell is open — CM drops it scrolled far out of view — and the cell
// then finds its row by that place. Runs before the cell lands: a dropped widget's
// destroy() commits it in a microtask.
const openCellTracker = EditorView.updateListener.of((u) => {
  if (!u.docChanged) return;
  _openCells.get(u.view)?.map(u.changes);
  const away = _awayCells.get(u.view); // a cell landed while the window is away
  if (away) _awayCells.set(u.view, mapAwayCell(away, u.changes));
});

const tableField = StateField.define<DecorationSet>({
  create(state) { return makeTableDeco(state); },
  // The tables are drawn from the text alone (the caret never shows their markdown), so
  // a caret move keeps them: it rescanned the whole note on every arrow key.
  update(deco, tr) {
    if (tr.docChanged) return makeTableDeco(tr.state);
    return deco;
  },
  // A table is one block on screen, config line and all: ⌥↑/↓ beside it steps over it
  // whole. Line by line, a paragraph under it swapped with the last row (which then
  // showed as raw pipes), and one above it with the hidden config line.
  provide: (f) => [EditorView.decorations.from(f), openCellTracker, atomicLineBlocks.of((state) =>
    findTables(state).map((t) => ({ from: tableTop(state.doc, t), to: t.to, keepOnDelete: true })))],
});

// Decide whether a user deletion would corrupt a rendered table (block widget):
//  • eating into the table interior from its edge (caret sitting right at the edge),
//    unless the deletion fully covers the table (an intentional whole-table delete);
//  • merging text below into the last cell: the deletion takes the trailing newline and
//    leaves text after it on its line;
//  • merging text above into the header: it takes the leading newline and leaves text
//    before it on its line. A whole line taken with its break (a triple click, ⌘⇧K,
//    Home ⇧↓) leaves none — that one goes, nothing is glued.
// `lineAt(pos)` returns the doc line containing pos.
export function isTableBoundaryDelete(
  tables: { from: number; to: number }[],
  fromA: number,
  toA: number,
  lineAt: (pos: number) => { from: number; to: number },
): boolean {
  for (const t of tables) {
    // The whole table goes (the "×" takes the newline next to it too): nothing is left
    // to merge into. Checking the edges here blocked every table with text right above
    // it — only a freshly inserted one, with a blank line on top, could be deleted.
    if (fromA <= t.from && toA >= t.to) continue;
    if (fromA < t.to && toA > t.from) return true;
    if (fromA <= t.to && toA > t.to && toA < lineAt(toA).to) return true;
    if (fromA < t.from && toA >= t.from && fromA > lineAt(fromA).from) return true;
  }
  return false;
}

// Typing where a table ends used to go into it: below a table that closes the note the
// caret sits at the end of its last row, and the text was appended to that row — out of
// sight, as a cell past the last column. The same at a table's start (the note's first
// line). An insertion at a table's edge goes on a line of its own instead. The table's
// own ops never trip this: their insertions there start with a newline, and cell edits
// replace whole lines.
const tableEdgeInsert = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("input") || tr.isUserEvent("input.type.compose")) return tr;
  const inserts: { at: number; text: string }[] = [];
  let pureInsert = true;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (fromA !== toA) pureInsert = false;
    inserts.push({ at: fromA, text: inserted.toString() });
  });
  if (!pureInsert || inserts.length !== 1 || inserts[0].text === "") return tr;
  const { at, text } = inserts[0];
  // Cheap bail-out first: only the edge of a line holding a pipe (or a table's config
  // line) can be a table's.
  const doc = tr.startState.doc;
  const line = doc.lineAt(at);
  if ((at !== line.to && at !== line.from) || (!line.text.includes("|") && !splitDelimiterConfig(line.text).config)) return tr;
  for (const table of findTables(tr.startState)) {
    // Above a table with a config line, anything typed at its top — Enter too — goes
    // above that line: between it and the header it would cut the config off.
    const top = tableTop(doc, table);
    const configured = top !== table.from;
    const atTop = at === table.from || (configured && (at === top || at === doc.line(table.configLineNo).to));
    const edit = at === table.to && !text.startsWith("\n") ? { from: at, insert: "\n" + text, caret: at + 1 + text.length }
      : atTop && configured ? { from: top, insert: text.endsWith("\n") ? text : text + "\n", caret: top + text.length }
      : atTop && !text.endsWith("\n") ? { from: at, insert: text + "\n", caret: at + text.length }
      : null;
    if (edit) {
      return {
        changes: { from: edit.from, insert: edit.insert },
        selection: { anchor: edit.caret },
        scrollIntoView: true,
        userEvent: tr.annotation(Transaction.userEvent),
      };
    }
  }
  return tr;
});

// The caret never rests inside a table's text. The table is one rendered block, and a
// caret code put in there (App leaves it after a page link it just wrote into a cell)
// sent the next keystroke into the row's markdown, out of sight. It goes to the table's
// end instead — where typing starts a line of its own (tableEdgeInsert).
const caretOutOfTables = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection) return tr;
  const head = tr.selection.main.head;
  let end = -1;
  tr.state.field(tableField).between(head, head, (from, to, deco) => {
    if (from < head && head < to && deco.spec.block) { end = to; return false; }
    // Inside the hidden config line: back to its start, above the table.
    if (from < head && head < to && deco.spec.tableConfig) { end = from; return false; }
  });
  return end < 0 ? tr : [tr, { selection: { anchor: end }, sequential: true }];
});

// Guard: block the deletions classified above. Cell edits and the table's own
// row/col ops use userEvent "input", so they pass through untouched.
const tableBoundaryGuard = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged || !tr.isUserEvent("delete")) return tr;
  const doc = tr.startState.doc;
  // The config line above counts as the table's first line: nothing may glue onto it.
  const tables = findTables(tr.startState).map((t) => ({ from: tableTop(doc, t), to: t.to }));
  if (tables.length === 0) return tr;
  const lineAt = (pos: number) => doc.lineAt(pos);
  let blocked = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    if (inserted.length > 0) return; // pure deletions only
    if (isTableBoundaryDelete(tables, fromA, toA, lineAt)) blocked = true;
  });
  return blocked ? [] : tr;
});

// Migration: every table's column config to its home on its own line above the header
// (tableConfigMoves) — off the delimiter row, where it broke the table for every other
// app, and out of the broken spots edits around a table used to leave it in. findTables
// renders all of them right until then. Deferred to a microtask (can't dispatch
// mid-update); once moved there is nothing left to move, so it can't loop. Not undone
// with ⌘Z: it isn't an edit of the user's.
const tableConfigMigratePlugin = ViewPlugin.fromClass(class {
  scheduled = false;
  constructor(view: EditorView) { this.schedule(view); }
  update(u: ViewUpdate) { if (u.docChanged) this.schedule(u.view); }
  schedule(view: EditorView) {
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const changes = tableConfigMoves(view.state.doc);
      if (changes.length) view.dispatch({ changes, annotations: Transaction.addToHistory.of(false) });
    });
  }
});

// Tabs drawn by column — "\t" four columns from the line's start, "  \t" two — not by
// the browser's tab stops: a list line's hanging indent (negative text-indent) shifts
// those stops, so a tab-indented item drew a tab of some other width, and its wrapped
// rows started off its text.
const tabsByColumn = highlightSpecialChars({ addSpecialChars: /\t/ });

export const livePreviewExtensions: Extension[] = [tabsByColumn, plainDoubleBracket, emDashOnSpace, highlightAutoClose, imageContextField, frontmatterField, tableField, tableBoundaryGuard, tableEdgeInsert, caretOutOfTables, caretIntoTaskText, tableArrowKeys, tableConfigMigratePlugin, revealHold, inlinePlugin, alarmPlugin, pageLinkPlugin, blockAnchorPlugin, anchorTypeBefore, anchorEnter, anchorDelete, anchorBackspace, flashSpotField, webLinkPlugin, checkboxPlugin, taskProgressPlugin, numberedListPlugin, listIndentGuidePlugin, hangingIndentPlugin, caseInsensitiveSelectionHighlight];
