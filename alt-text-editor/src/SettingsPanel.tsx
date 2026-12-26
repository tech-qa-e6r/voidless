import { Fragment, useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { readDir } from "@tauri-apps/plugin-fs";
import "./settingsPanel.css";
import { TRANSLATE_LANGS } from "./plugins/anki/translateCore";
import { CLAUDE_MODELS } from "./plugins/anki/translate";
import { AiModelOptions } from "./AiModelOptions";
import type { AiService } from "./ai/models";
import { ANKI_ENABLED } from "./featureFlags";
import { LicenseTextModal, type LICENSE_TEXTS } from "./ThirdPartyLicensesModal";
import { VaultPluginsSection } from "./plugins/VaultPluginsSection";
import type { PluginManager } from "./plugins/PluginManager";
import { getDisplayVersion } from "./version";
import { DEFAULT_TEMPLATE_SHORTCUT, type KeyCombo, comboFromEvent, isRecordableCombo, formatCombo, typesCharacter } from "./shortcutKeys";
import { getLangSetting, t, tk, tn, type LangSetting } from "./i18n";
import { showToast } from "./toast";

export type SettingsPage = "editor" | "plugins" | "shortcuts" | "about";

// Single source of truth for the shortcuts reference. `mod` is rendered as ⌘ (mac)
// or Ctrl. Keep in sync with the keymaps in App.tsx (global) and EditorPane.tsx.
// Questions and bug reports: the public repo's issues (the site and its mail are closed).
const SUPPORT_URL = "https://github.com/tech-qa-e6r/voidless/issues";
const AUTHOR_URL = "https://www.linkedin.com/in/tech-qa-e6r/";
// The code is open in the same public repo as the releases and the issues. Set it to
// null as string | null to hide the "Source code" row (a private repo's link would 404).
const SOURCE_CODE_URL = "https://github.com/tech-qa-e6r/voidless";

const TEMPLATE_GROUP = tk("Notes and tabs");

/** Readable line length, in characters of the editor's font. */
export const READABLE_DEFAULT = 78;
export const READABLE_MIN = 40;
export const READABLE_MAX = 400;

/** A combo for both platforms, or one per platform where they differ (tabKeys.ts). */
type ShortcutKeys = string | { mac: string; win: string };

const SHORTCUT_GROUPS: { title: string; items: [ShortcutKeys, string][] }[] = [
  // What every editor and file manager has — the editing keys, a plain click to
  // open, Shift-click for a range — is left out.
  {
    title: TEMPLATE_GROUP,
    items: [
      ["mod+P", tk("Command palette")],
      ["mod+O", tk("Open a note by name")],
      ["mod+N", tk("New note in the vault root")],
      ["mod+J", tk("AI: ask, write or make")],
      ["mod+W", tk("Close the tab")],
      ["mod+Shift+T", tk("Reopen the last closed tab")],
      ["mod+Alt+← / mod+Alt+→", tk("Back / forward through opened notes")],
      ["Ctrl+Tab / Ctrl+Shift+Tab", tk("Next / previous tab")],
      // Off a Mac, Ctrl+Shift+[ / ] fold the heading at the caret instead.
      [{ mac: "mod+Shift+] / mod+Shift+[", win: "Ctrl+PgDn / Ctrl+PgUp" }, tk("Next / previous tab")],
      ["mod+1…8 / mod+9", tk("Go to tab 1…8 / the last tab")],
      ["Esc", tk("Close the kanban card / clear the sidebar search")],
    ],
  },
  {
    // Same chords in the sidebar and on page-link buttons.
    title: tk("Opening notes and links"),
    items: [
      ["mod+Click", tk("Open in a new tab")],
      ["Middle click", tk("Open in a new tab (on a tab: close it)")],
      ["mod+Shift+Click", tk("Open in a split to the right")],
    ],
  },
  {
    title: tk("Kanban board"),
    items: [
      ["↑ ↓ ← →", tk("Move between cards")],
      ["Enter", tk("Open the card and write in it")],
      ["Space", tk("Show or hide the card beside the board")],
      ["Alt+← / Alt+→", tk("Move the card to the next column")],
      ["Alt+↑ / Alt+↓", tk("Move the card up or down (Sort by → Manual)")],
      ["Esc", tk("Close the card; while dragging, cancel the drag")],
    ],
  },
  {
    title: tk("Text"),
    items: [
      ["mod+B", tk("Bold")],
      ["mod+I", tk("Italic")],
      ["mod+Shift+X", tk("Strikethrough")],
      ["mod+K", tk("Link the selected words — in a link, change its address")],
      ["mod+L", tk("Tick the task on the line, or make the line a task")],
    ],
  },
  {
    title: tk("Search"),
    items: [
      ["mod+F", tk("Find in the note")],
      ["mod+Shift+F", tk("Find and replace in the note")],
      ["mod+G / mod+Shift+G", tk("Next / previous match")],
    ],
  },
  {
    title: tk("Appearance"),
    items: [
      ["mod+plus / mod+minus", tk("Editor font size")],
      ["mod+Shift+plus / mod+Shift+minus", tk("Interface zoom")],
      ["mod+Shift+0", tk("Reset the interface to 100%")],
    ],
  },
  {
    title: tk("Window"),
    items: [
      ["mod+R", tk("Reload the window")],
      ["mod+Alt+I", tk("Open the console (devtools)")],
    ],
  },
];

/** Records one combo from the keyboard. F1 is awkward on laptops that put it behind
 *  Fn, and on boards with no function row at all, so this one is the user's to pick. */
function ShortcutRecorder({ combo, onChange }: { combo: KeyCombo; onChange: (c: KeyCombo) => void }) {
  const [recording, setRecording] = useState(false);
  // Why the last combo was refused: no ⌘/Ctrl/Alt with it, or it types a character here.
  const [rejected, setRejected] = useState<false | "bare" | "types">(false);
  // The setting is this computer's: its combo in this system's spelling only (a Mac's ⌘T
  // read "⌘T / Win+T", the Windows key).
  const platform = /mac/i.test(navigator.platform) ? "mac" : "win";
  const btnRef = useRef<HTMLButtonElement>(null);

  const start = () => {
    setRecording(true);
    setRejected(false);
    // WebKit does not focus a button on click, and without focus the key never
    // reaches onKeyDown — nor does the blur that ends the recording.
    btnRef.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") { setRecording(false); setRejected(false); return; }
    const next = comboFromEvent(e.nativeEvent);
    if (!isRecordableCombo(next)) { setRejected("bare"); return; }
    if (typesCharacter(next, platform)) { setRejected("types"); return; }
    setRejected(false);
    setRecording(false);
    onChange(next);
  };

  return (
    <div className="settings-recorder">
      <button
        ref={btnRef}
        type="button"
        className={`settings-recorder-btn${recording ? " recording" : ""}`}
        /* App's global keymap is on window in the capture phase, so it sees the key
           first; this attribute is how it knows to keep its hands off. */
        data-recording-shortcut={recording ? "" : undefined}
        onClick={start}
        onBlur={() => { setRecording(false); setRejected(false); }}
        onKeyDown={recording ? onKeyDown : undefined}
      >
        {recording
          ? t("Press the keys…")
          : formatCombo(combo, platform)}
      </button>
      <button
        type="button"
        className="settings-recorder-reset"
        onClick={() => onChange(DEFAULT_TEMPLATE_SHORTCUT)}
      >
        {t("Reset")}
      </button>
      <div className="settings-recorder-hint">
        {rejected === "types"
          ? platform === "mac"
            ? t("⌥ with this key types a character. Add ⌘ or ⌃.")
            : t("Ctrl+Alt with this key is AltGr and types a character. Use Ctrl or Ctrl+Shift.")
          : rejected
          ? t("Hold ⌘/Ctrl/Alt with the key, or use a function key.")
          : t("Click, then press the combination you want.")}
      </div>
    </div>
  );
}

type Platform = "mac" | "win";

/** A key as printed on the keyboard; `mod` is ⌘ on a Mac and Ctrl on Windows. */
function keyName(key: string, platform: Platform): string {
  const mac = platform === "mac";
  switch (key) {
    case "mod": return mac ? "⌘" : "Ctrl";
    case "Alt": return mac ? "⌥" : "Alt";
    case "Shift": return mac ? "⇧" : "Shift";
    case "plus": return "+";
    case "minus": return "−";
    case "Click": return t("Click");
    case "Middle click": return t("Middle click");
    case "Space": return t("Space");
    default: return key;
  }
}

/** A cap per key: spelled as text, "⌘+⇧++" lost the plus key among the joins. */
function Keys({ combo, platform }: { combo: string; platform: Platform }) {
  return (
    <span className="settings-keys">
      {combo.split(" / ").map((chord, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="settings-keys-or">/</span>}
          <span className="settings-chord">
            {chord.split("+").map((key, j) => <kbd key={j}>{keyName(key, platform)}</kbd>)}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

function ShortcutsSection({ templateShortcut, onTemplateShortcutChange }: { templateShortcut: KeyCombo; onTemplateShortcutChange: (c: KeyCombo) => void }) {
  // Show both platforms side by side so the reference is complete everywhere.
  return (
    <div className="settings-section">
      <h2 className="settings-section-title">{t("Shortcuts")}</h2>
      {SHORTCUT_GROUPS.map((group) => (
        <div key={group.title} className="settings-row settings-row--block">
          <div className="settings-row-label">
            <div className="settings-row-name">{t(group.title)}</div>
          </div>
          <div className="settings-template-vars" style={{ width: "100%" }}>
            <table className="settings-template-vars-table settings-shortcuts-table" style={{ width: "100%" }}>
              <thead>
                <tr>
                  <th style={{ textAlign: "left" }}>{t("Action")}</th>
                  <th style={{ textAlign: "left" }}>macOS</th>
                  <th style={{ textAlign: "left" }}>Windows</th>
                </tr>
              </thead>
              <tbody>
                {group.items.map(([keys, desc]) => {
                  const { mac, win } = typeof keys === "string" ? { mac: keys, win: keys } : keys;
                  return (
                    <tr key={mac}>
                      <td>{t(desc)}</td>
                      <td><Keys combo={mac} platform="mac" /></td>
                      <td><Keys combo={win} platform="win" /></td>
                    </tr>
                  );
                })}
                {group.title === TEMPLATE_GROUP && (
                  <tr>
                    <td>{t("Insert a template into the note")}</td>
                    <td colSpan={2}>
                      <ShortcutRecorder combo={templateShortcut} onChange={onTemplateShortcutChange} />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}

interface Props {
  /** The vault's plugins, listed under Plugins — each off until it's turned on there. */
  pluginManager: PluginManager | null;
  editorFontSize: number;
  uiZoom: number;
  showLineNumbers: boolean;
  spellcheck: boolean;
  templateShortcut: KeyCombo;
  onTemplateShortcutChange: (c: KeyCombo) => void;
  hideTabLabels: boolean;
  readableWidth: boolean;
  /** Characters per line when readableWidth is on. */
  readableChars: number;
  onReadableCharsChange: (n: number) => void;
  calendarPush: boolean;
  calendarNeutral: boolean;
  calendarEmail: string | null;
  vaultPath: string | null;
  claudeKey: string;
  openaiKey: string;
  /** The AI services there's a key for. */
  aiReady: readonly AiService[];
  claudeModel: string;
  aiModel: string;
  ankiFrontLang: string;
  ankiBackLang: string;
  ankiDefaultDeck: string;
  templatesFolder: string;
  /** The folder the templates are read from (the setting resolved, or the vault's own Templates). */
  templatesDir: string;
  folderTemplateMap: Record<string, string>;
  onFolderTemplateMapChange: (map: Record<string, string>) => void;
  vaultFolders: string[];
  onEditorFontSizeChange: (px: number) => void;
  onUiZoomChange: (zoom: number) => void;
  onShowLineNumbersChange: (v: boolean) => void;
  onSpellcheckChange: (v: boolean) => void;
  onHideTabLabelsChange: (v: boolean) => void;
  onReadableWidthChange: (v: boolean) => void;
  onCalendarPushChange: (v: boolean) => void;
  onCalendarNeutralChange: (v: boolean) => void;
  onCalendarDisconnect: () => void;
  onClaudeKeyChange: (key: string) => void;
  onOpenaiKeyChange: (key: string) => void;
  onClaudeModelChange: (model: string) => void;
  onAiModelChange: (model: string) => void;
  onAnkiFrontLangChange: (code: string) => void;
  onAnkiBackLangChange: (code: string) => void;
  onAnkiDefaultDeckChange: (path: string) => void;
  onTemplatesFolderChange: (path: string, picked?: boolean) => void;
  onUiLanguageChange: (v: LangSetting) => void;
  /** The page it opens on. */
  page: SettingsPage;
  onClose: () => void;
}

export const EDITOR_FONT_MIN = 10;
export const EDITOR_FONT_MAX = 32;
export const ZOOM_MIN = 0.7;
export const ZOOM_MAX = 1.6;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** A number box that is applied on Enter / blur, not per keystroke: clamping each
 *  keystroke turned "1" of "120" into the minimum, so nothing could be typed or pasted. */
function NumField({ value, min, max, onCommit }: { value: number; min: number; max: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    const v = Number(draft.replace(",", "."));
    if (draft.trim() !== "" && !Number.isNaN(v)) onCommit(clamp(Math.round(v), min, max));
    setDraft(null);
  };
  return (
    <input
      type="text"
      inputMode="numeric"
      className="settings-num"
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        else if (e.key === "Escape") { e.stopPropagation(); setDraft(null); }
      }}
    />
  );
}

/** A slider whose value is applied when the mouse lets go. For a setting that resizes
 *  the slider itself (the interface zoom) — applied live, the track moved under the
 *  pointer, the value jumped back and forth and the drag lost the handle. */
function ReleaseSlider({ value, min, max, step, onCommit, onDraft }: {
  value: number; min: number; max: number; step: number;
  onCommit: (v: number) => void; onDraft: (v: number | null) => void;
}) {
  const [draft, setDraft] = useState<number | null>(null);
  const dragging = useRef(false);
  const draftRef = useRef<number | null>(null);
  const setBoth = (v: number | null) => { draftRef.current = v; setDraft(v); onDraft(v); };
  const finish = () => {
    if (!dragging.current) return;
    dragging.current = false;
    const v = draftRef.current;
    setBoth(null);
    if (v !== null) onCommit(v);
  };
  useEffect(() => {
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  });
  return (
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={draft ?? value}
      onPointerDown={() => { dragging.current = true; }}
      onChange={(e) => {
        const v = Number(e.target.value);
        // Arrow keys move one step at a time — nothing to lose, apply at once.
        if (dragging.current) setBoth(v);
        else onCommit(v);
      }}
    />
  );
}

function ZoomControl({ zoom, onChange }: { zoom: number; onChange: (z: number) => void }) {
  const [draft, setDraft] = useState<number | null>(null);
  return (
    <>
      <ReleaseSlider value={zoom} min={ZOOM_MIN} max={ZOOM_MAX} step={0.05} onCommit={onChange} onDraft={setDraft} />
      {draft !== null ? (
        <span className="settings-num settings-num--readonly">{Math.round(draft * 100)}</span>
      ) : (
        <NumField value={Math.round(zoom * 100)} min={Math.round(ZOOM_MIN * 100)} max={Math.round(ZOOM_MAX * 100)} onCommit={(pct) => onChange(pct / 100)} />
      )}
    </>
  );
}

function AboutSection() {
  const [shownText, setShownText] = useState<keyof typeof LICENSE_TEXTS | null>(null);
  const [version, setVersion] = useState("");
  useEffect(() => { getDisplayVersion().then(setVersion); }, []);
  return (
    <div className="settings-section">
      <h2 className="settings-section-title">{t("About")}</h2>

      <div className="settings-row settings-row--block">
        <div className="settings-row-label">
          <div className="settings-row-name">{t("Support")}</div>
          {/* Plain selectable text, not a link: the webview's "Copy Link" would hand over the
              href ("#" → the app's own URL), while what anyone copying this wants is the bare
              address. Click still opens it in the browser. */}
          <div
            className="settings-row-desc"
            style={{ cursor: "pointer", userSelect: "text", width: "fit-content" }}
            title={t("Write to support")}
            onClick={() => openUrl(SUPPORT_URL)}
          >
            {SUPPORT_URL.replace(/^https:\/\//, "")}
          </div>
        </div>
      </div>

      <div className="settings-row settings-row--block">
        <div className="settings-row-label">
          <div className="settings-row-name">Voidless</div>
          <div className="settings-row-desc">{t("© 2026 Dmitrii M. License: Sustainable Use License 1.0 — free for yourself and for your own work, companies included; selling it is not allowed.")}</div>
          <div className="settings-row-desc">{t("No warranty: provided as is (see “No Liability” in the license).")}</div>
        </div>
        {version && <span className="settings-row-desc" style={{ flexShrink: 0, color: "#666", fontSize: 12 }}>v{version}</span>}
      </div>

      {SOURCE_CODE_URL && <div className="settings-row settings-row--block">
        <div className="settings-row-label">
          <div className="settings-row-name">{t("Source code")}</div>
          {/* Selectable text, not a link — same reason as the support address above. */}
          <div
            className="settings-row-desc"
            style={{ cursor: "pointer", userSelect: "text", width: "fit-content" }}
            title={t("Open on GitHub")}
            onClick={() => openUrl(SOURCE_CODE_URL)}
          >
            {SOURCE_CODE_URL.replace(/^https:\/\//, "")}
          </div>
        </div>
      </div>}

      <div className="settings-row settings-row--block">
        <div className="settings-row-label">
          <div className="settings-row-name">{t("Author")}</div>
          {/* Selectable text, not a link — same reason as the support address above. */}
          <div
            className="settings-row-desc"
            style={{ cursor: "pointer", userSelect: "text", width: "fit-content" }}
            title="LinkedIn"
            onClick={() => openUrl(AUTHOR_URL)}
          >
            Dmitrii M. · linkedin.com/in/tech-qa-e6r
          </div>
          <div className="settings-row-desc">{t("Concept, product design, UI/UX and testing by Dmitrii M. Code written by Claude Code.")}</div>
        </div>
      </div>

      <div className="settings-row">
        <div className="settings-row-label">
          <div className="settings-row-name">{t("License")}</div>
        </div>
        <button className="settings-btn-secondary" onClick={() => setShownText("app")}>
          {t("License text")}
        </button>
      </div>

      <div className="settings-row">
        <div className="settings-row-label">
          <div className="settings-row-name">{t("Open-source libraries")}</div>
        </div>
        <button className="settings-btn-secondary" onClick={() => setShownText("thirdParty")}>
          {t("Third-party licenses")}
        </button>
      </div>

      {shownText && <LicenseTextModal which={shownText} onClose={() => setShownText(null)} />}
    </div>
  );
}

export function SettingsPanel({
  pluginManager,
  editorFontSize,
  uiZoom,
  showLineNumbers,
  spellcheck,
  templateShortcut,
  onTemplateShortcutChange,
  hideTabLabels,
  readableWidth,
  readableChars,
  onReadableCharsChange,
  calendarPush,
  calendarNeutral,
  calendarEmail,
  claudeKey,
  openaiKey,
  aiReady,
  claudeModel,
  aiModel,
  ankiFrontLang,
  ankiBackLang,
  ankiDefaultDeck,
  templatesFolder,
  templatesDir,
  folderTemplateMap,
  onFolderTemplateMapChange,
  vaultFolders,
  onEditorFontSizeChange,
  onUiZoomChange,
  onShowLineNumbersChange,
  onSpellcheckChange,
  onHideTabLabelsChange,
  onReadableWidthChange,
  onCalendarPushChange,
  onCalendarNeutralChange,
  onCalendarDisconnect,
  onClaudeKeyChange,
  onOpenaiKeyChange,
  onClaudeModelChange,
  onAiModelChange,
  onAnkiFrontLangChange,
  onAnkiBackLangChange,
  onAnkiDefaultDeckChange,
  onTemplatesFolderChange,
  onUiLanguageChange,
  page,
  onClose,
}: Props) {
  const [category, setCategory] = useState<SettingsPage>(page);
  const [langSetting, setLangSetting] = useState<LangSetting>(getLangSetting);
  const [availableTemplates, setAvailableTemplates] = useState<string[]>([]);

  // Esc closes the window, as it does every other one. A shortcut being recorded keeps
  // its Esc to itself (it stops it there), so that cancels the recording instead.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (category !== "editor" || !templatesDir) { setAvailableTemplates([]); return; }
    readDir(templatesDir)
      .then((entries) => setAvailableTemplates(
        entries.filter((e) => !e.isDirectory && e.name?.endsWith(".md"))
          .map((e) => e.name!.replace(/\.md$/, ""))
          .sort()
      ))
      .catch(() => setAvailableTemplates([]));
  }, [category, templatesDir]);

  type MapRow = { id: number; folder: string; template: string };
  const nextId = useRef(0);
  const [rows, setRows] = useState<MapRow[]>(() =>
    Object.entries(folderTemplateMap).map(([folder, template]) => ({
      id: nextId.current++,
      folder,
      template,
    }))
  );

  const commitRows = (newRows: MapRow[]) => {
    const map: Record<string, string> = {};
    for (const r of newRows) { if (r.folder.trim()) map[r.folder.trim()] = r.template; }
    onFolderTemplateMapChange(map);
  };

  const updateRow = (id: number, patch: Partial<MapRow>) => {
    const newRows = rows.map((r) => r.id === id ? { ...r, ...patch } : r);
    setRows(newRows);
    return newRows;
  };

  const removeRow = (id: number) => {
    const newRows = rows.filter((r) => r.id !== id);
    setRows(newRows);
    commitRows(newRows);
  };

  const addRow = () => {
    const newRow = { id: nextId.current++, folder: "", template: availableTemplates[0] ?? "" };
    const newRows = [...rows, newRow];
    setRows(newRows);
  };

  return (
    <div className="settings-overlay" onClick={onClose}>
      <div className="settings-panel" onClick={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <div className="settings-nav-title">{t("Settings")}</div>
          <button className={`settings-nav-item ${category === "editor" ? "active" : ""}`} onClick={() => setCategory("editor")}>{t("Editor")}</button>
          <button className={`settings-nav-item ${category === "plugins" ? "active" : ""}`} onClick={() => setCategory("plugins")}>{t("Plugins")}</button>
          <button className={`settings-nav-item ${category === "shortcuts" ? "active" : ""}`} onClick={() => setCategory("shortcuts")}>{t("Shortcuts")}</button>
          <button className={`settings-nav-item ${category === "about" ? "active" : ""}`} onClick={() => setCategory("about")}>{t("About")}</button>
        </nav>

        <div className="settings-content">
          <button className="settings-close" onClick={onClose}>✕</button>

          {category === "editor" && (
            <div className="settings-section">
              <h2 className="settings-section-title">{t("Editor")}</h2>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Language")}</div>
                  <div className="settings-row-desc">{t("Interface language. Switching reloads the window.")}</div>
                </div>
                <div className="settings-row-control">
                  <select
                    className="settings-select"
                    value={langSetting}
                    onChange={(e) => {
                      const v = e.target.value as LangSetting;
                      setLangSetting(v);
                      onUiLanguageChange(v);
                    }}
                  >
                    <option value="auto">{t("Auto (system)")}</option>
                    {/* Each language under its own name — findable from any UI language. */}
                    <option value="en">English</option>
                    <option value="ru">Русский</option>
                  </select>
                </div>
              </div>

              <div className="settings-subtitle">{t("Appearance")}</div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Font size")}</div>
                  <div className="settings-row-desc">{t("Text size inside the Markdown editor.")}</div>
                </div>
                <div className="settings-row-control">
                  <input type="range" min={EDITOR_FONT_MIN} max={EDITOR_FONT_MAX} step={1} value={editorFontSize} onChange={(e) => onEditorFontSizeChange(Number(e.target.value))} />
                  <NumField value={editorFontSize} min={EDITOR_FONT_MIN} max={EDITOR_FONT_MAX} onCommit={onEditorFontSizeChange} />
                  <span className="settings-unit">px</span>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("UI zoom")}</div>
                  <div className="settings-row-desc">{t("Scales the entire interface (⌘/Ctrl+Shift +/−, reset ⌘/Ctrl+Shift+0).")}</div>
                </div>
                <div className="settings-row-control">
                  <ZoomControl zoom={uiZoom} onChange={onUiZoomChange} />
                  <span className="settings-unit">%</span>
                  <button className="settings-reset" onClick={() => onUiZoomChange(1)}>{t("Reset")}</button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Line numbers")}</div>
                  <div className="settings-row-desc">{t("Left column with line numbers.")}</div>
                </div>
                <div className="settings-row-control">
                  <label className="settings-switch">
                    <input type="checkbox" checked={showLineNumbers} onChange={(e) => onShowLineNumbersChange(e.target.checked)} />
                    <span>{showLineNumbers ? t("On") : t("Off")}</span>
                  </label>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Readable line length")}</div>
                  <div className="settings-row-desc">{t("Lines no longer than reads well, the text in the middle of a wide window. Set how many characters fit a line.")}</div>
                </div>
                <div className="settings-row-control">
                  {readableWidth && (
                    <>
                      <input type="range" min={READABLE_MIN} max={READABLE_MAX} step={1} value={readableChars} onChange={(e) => onReadableCharsChange(Number(e.target.value))} />
                      <NumField value={readableChars} min={READABLE_MIN} max={READABLE_MAX} onCommit={onReadableCharsChange} />
                      <span className="settings-unit">{t("chars")}</span>
                    </>
                  )}
                  <label className="settings-switch">
                    <input type="checkbox" checked={readableWidth} onChange={(e) => onReadableWidthChange(e.target.checked)} />
                    <span>{readableWidth ? t("On") : t("Off")}</span>
                  </label>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Hide tab names")}</div>
                  <div className="settings-row-desc">{t("Tabs show no file name — the active tab is tinted orange with its underline.")}</div>
                </div>
                <div className="settings-row-control">
                  <label className="settings-switch">
                    <input type="checkbox" checked={hideTabLabels} onChange={(e) => onHideTabLabelsChange(e.target.checked)} />
                    <span>{hideTabLabels ? t("On") : t("Off")}</span>
                  </label>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Check spelling")}</div>
                  <div className="settings-row-desc">{t("Misspelled words are underlined, with the system's dictionaries — not in code or web addresses.")}</div>
                </div>
                <div className="settings-row-control">
                  <label className="settings-switch">
                    <input type="checkbox" checked={spellcheck} onChange={(e) => onSpellcheckChange(e.target.checked)} />
                    <span>{spellcheck ? t("On") : t("Off")}</span>
                  </label>
                </div>
              </div>

              <div className="settings-subtitle">{t("Reminders")}</div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Reminders on your phone")}</div>
                  <div className="settings-row-desc">
                    {t("Mirrors @⏰ alarms into a Google calendar of their own (one per vault), so they ring on every device signed into that account — even with Voidless closed.")}
                    {calendarEmail && <>{" "}{tn("Connected as {email}.", { email: <code>{calendarEmail}</code> })}</>}
                  </div>
                </div>
                <div className="settings-row-control" style={{ gap: 8 }}>
                  <button
                    className={`settings-reset ${calendarPush ? "settings-reset--on" : ""}`}
                    onClick={() => onCalendarPushChange(!calendarPush)}
                  >
                    {calendarPush ? t("Turn off") : calendarEmail ? t("Turn on") : t("Connect")}
                  </button>
                  {calendarEmail && (
                    <button className="settings-reset" onClick={onCalendarDisconnect}>{t("Disconnect")}</button>
                  )}
                </div>
              </div>

              {calendarPush && (
                <div className="settings-row">
                  <div className="settings-row-label">
                    <div className="settings-row-name">{t("Hide reminder text")}</div>
                    <div className="settings-row-desc">
                      {t("Sends \"Voidless reminder\" instead of the note line. The alarm text otherwise leaves your vault and is stored by Google.")}
                    </div>
                  </div>
                  <div className="settings-row-control">
                    <label className="settings-switch">
                      <input type="checkbox" checked={calendarNeutral} onChange={(e) => onCalendarNeutralChange(e.target.checked)} />
                      <span>{calendarNeutral ? t("On") : t("Off")}</span>
                    </label>
                  </div>
                </div>
              )}

              <div className="settings-subtitle">{t("Templates")}</div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Templates folder")}</div>
                  <div className="settings-row-desc">{t("A folder in the vault with .md templates — one called Templates is used when none is set. The key that opens them is in Settings → Shortcuts.")}</div>
                </div>
                <div className="settings-row-control" style={{ gap: 6 }}>
                  <input
                    type="text"
                    className="settings-num"
                    style={{ width: 240, fontFamily: "monospace" }}
                    list="vault-folders-list"
                    placeholder={templatesDir ? "Templates" : t("folder in the vault")}
                    value={templatesFolder}
                    onChange={(e) => onTemplatesFolderChange(e.target.value)}
                  />
                  <button className="settings-action" style={{ margin: 0 }} onClick={async () => {
                    // The backend's own dialog: a folder outside the vault picked there
                    // stays readable to the app (a typed one outside it doesn't).
                    let dir: string | null;
                    try { dir = await invoke<string | null>("pick_templates_folder"); }
                    catch (e) { showToast(t("Could not open the folder: {error}", { error: String(e) }), "error"); return; }
                    if (typeof dir === "string") onTemplatesFolderChange(dir, true);
                  }}>{t("Browse")}</button>
                </div>
              </div>

              <div className="settings-row settings-row--block">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Folder templates")}</div>
                  <div className="settings-row-desc">{t("When creating a file in a folder, a template is applied automatically. Folder path is relative to vault.")}</div>
                </div>
                <div className="settings-folder-map">
                  <datalist id="vault-folders-list">
                    {vaultFolders.map((f) => <option key={f} value={f} />)}
                  </datalist>
                  {rows.map((row) => (
                    <div key={row.id} className="settings-folder-map-row">
                      <input
                        type="text"
                        list="vault-folders-list"
                        className="settings-num"
                        style={{ flex: 1, fontFamily: "monospace" }}
                        placeholder="projects/work"
                        value={row.folder}
                        onChange={(e) => updateRow(row.id, { folder: e.target.value })}
                        onBlur={() => commitRows(rows)}
                      />
                      <span className="settings-folder-map-arrow">→</span>
                      <select
                        className="settings-folder-map-select"
                        value={row.template}
                        onChange={(e) => { const nr = updateRow(row.id, { template: e.target.value }); commitRows(nr); }}
                      >
                        {availableTemplates.map((t) => <option key={t} value={t}>{t}</option>)}
                        {!availableTemplates.includes(row.template) && row.template && (
                          <option value={row.template}>{row.template}</option>
                        )}
                        {availableTemplates.length === 0 && <option value="">{t("— no templates —")}</option>}
                      </select>
                      <button className="settings-folder-map-del" onClick={() => removeRow(row.id)} title={t("Remove")}>×</button>
                    </div>
                  ))}
                  <button className="settings-action" style={{ margin: 0, marginTop: 6 }} onClick={addRow}>{t("+ Add")}</button>
                </div>
              </div>

              <div className="settings-row settings-row--block">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Template variables")}</div>
                  <div className="settings-row-desc">{t("Insert anywhere in a .md template.")}</div>
                </div>
                <div className="settings-template-vars">
                  <table className="settings-template-vars-table">
                    <tbody>
                      <tr><td><code>{"{{date}}"}</code></td><td>{t("Date DD/MM/YYYY")}</td></tr>
                      <tr><td><code>{"{{dateRU}}"}</code></td><td>{t("Date DD MM YYYY")}</td></tr>
                      <tr><td><code>{"{{time}}"}</code></td><td>{t("Time HH:MM")}</td></tr>
                      <tr><td><code>{"{{week}}"}</code></td><td>{t("Mon–Fri list for current week")}</td></tr>
                    </tbody>
                  </table>
                  <div className="settings-template-vars-hint">{tn("In frontmatter: {code} — sets the filename.", { code: <code>_fileName: "{"{{dateRU}}"}"</code> })}</div>
                </div>
              </div>

            </div>
          )}

          {category === "plugins" && (
            <div className="settings-section">
              <h2 className="settings-section-title">{t("AI")}</h2>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("Claude API key")}</div>
                  <div className="settings-row-desc">
                    {tn("The AI works on your own key — this one or OpenAI's. You pay Anthropic for what you use. Create one at {site}. Stays on this computer.", { site: <code>console.anthropic.com</code> })}
                  </div>
                </div>
                <div className="settings-row-control">
                  <input
                    type="password"
                    className="settings-num"
                    style={{ width: 260, fontFamily: "monospace" }}
                    placeholder="sk-ant-..."
                    value={claudeKey}
                    onChange={(e) => onClaudeKeyChange(e.target.value)}
                  />
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("OpenAI API key")}</div>
                  <div className="settings-row-desc">
                    {tn("For the GPT models. You pay OpenAI for what you use: a ChatGPT subscription doesn't cover it. Create one at {site}. Stays on this computer.", { site: <code>platform.openai.com</code> })}
                  </div>
                </div>
                <div className="settings-row-control">
                  <input
                    type="password"
                    className="settings-num"
                    style={{ width: 260, fontFamily: "monospace" }}
                    placeholder="sk-proj-..."
                    value={openaiKey}
                    onChange={(e) => onOpenaiKeyChange(e.target.value)}
                  />
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-label">
                  <div className="settings-row-name">{t("AI model")}</div>
                  <div className="settings-row-desc">
                    {t("Answers in the AI window — {keys} opens it from anywhere — and in the AI block of automations.", { keys: /mac/i.test(navigator.platform) ? "⌘J" : "Ctrl+J" })}
                  </div>
                </div>
                <div className="settings-row-control">
                  <select className="settings-select" value={aiModel} onChange={(e) => onAiModelChange(e.target.value)}>
                    <AiModelOptions ready={aiReady} />
                  </select>
                </div>
              </div>

              {ANKI_ENABLED && (
                <>
                  <h2 className="settings-section-title">Anki — card translation</h2>

                  <div className="settings-row">
                    <div className="settings-row-label">
                      <div className="settings-row-name">Flashcard deck</div>
                      <div className="settings-row-desc">
                        Words added via RMB are appended to this <code>.md</code> note (Spaced-Repetition format).
                      </div>
                    </div>
                    <div className="settings-row-control">
                      <input
                        type="text"
                        className="settings-num"
                        style={{ width: 260 }}
                        placeholder="…/Anki Cards/Phrases.md"
                        value={ankiDefaultDeck}
                        onChange={(e) => onAnkiDefaultDeckChange(e.target.value)}
                      />
                      <button
                        className="settings-action"
                        style={{ marginLeft: 8 }}
                        onClick={async () => {
                          // Not allowed any more (capabilities: no dialog open/save — a
                          // picked path became readable). Re-enabling Anki needs a Rust
                          // picker here, like pick_templates_folder.
                          const file = await open({
                            multiple: false,
                            filters: [{ name: "Markdown", extensions: ["md"] }],
                          });
                          if (typeof file === "string") onAnkiDefaultDeckChange(file);
                        }}
                      >
                        Choose…
                      </button>
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-label">
                      <div className="settings-row-name">Translation model</div>
                      <div className="settings-row-desc">Anki cards only. Haiku is the cheapest, Opus the strongest.</div>
                    </div>
                    <div className="settings-row-control">
                      <select className="settings-select" value={claudeModel} onChange={(e) => onClaudeModelChange(e.target.value)}>
                        {CLAUDE_MODELS.map((m) => <option key={m.id} value={m.id}>{t(m.label)}</option>)}
                      </select>
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-label">
                      <div className="settings-row-name">Front language</div>
                    </div>
                    <div className="settings-row-control">
                      <select className="settings-select" value={ankiFrontLang} onChange={(e) => onAnkiFrontLangChange(e.target.value)}>
                        {TRANSLATE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                      </select>
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-label">
                      <div className="settings-row-name">Back language</div>
                    </div>
                    <div className="settings-row-control">
                      <select className="settings-select" value={ankiBackLang} onChange={(e) => onAnkiBackLangChange(e.target.value)}>
                        {TRANSLATE_LANGS.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                      </select>
                    </div>
                  </div>

                  <div className="settings-row settings-row--block">
                    <div className="settings-empty">
                      If a translation fails, the word is added untranslated so nothing is lost.
                    </div>
                  </div>
                </>
              )}

              <VaultPluginsSection pluginManager={pluginManager} />
            </div>
          )}

{category === "shortcuts" && (
            <ShortcutsSection templateShortcut={templateShortcut} onTemplateShortcutChange={onTemplateShortcutChange} />
          )}

{category === "about" && <AboutSection />}
        </div>
      </div>
    </div>
  );
}
