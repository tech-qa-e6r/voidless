import { useEffect, useMemo, useRef, useState } from "react";
import "./templateEditor.css";
import { choiceColor, keepChoiceColors, templateChoices, templateDefaultValue, type TemplateField } from "./templateFields";
import { getChipStyle } from "./tableOps";
import { newTemplateId, rankFolderMatches, toggleFolderOn, type FileTemplate } from "./fileTemplates";
import { t, tn } from "./i18n";
export type { TemplateField } from "./templateFields";

interface Props {
  templates: FileTemplate[];
  onChange: (next: FileTemplate[]) => void;
  onClose: () => void;
  /** "Update Metadata" for one template. */
  onSync?: (templateId: string) => void;
  /** Every folder in the vault, vault-relative. */
  folders?: string[];
}

const ROOT_LABEL = "/";
const showFolder = (rel: string) => (rel === "" ? ROOT_LABEL : rel);

export function TemplateEditor({ templates, onChange, onClose, onSync, folders = [] }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(templates[0]?.id ?? null);
  const [folderQuery, setFolderQuery] = useState("");
  // The suggestion ↑/↓ moved to, which Enter takes.
  const [folderPick, setFolderPick] = useState(0);
  const folderListRef = useRef<HTMLDivElement>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const focusNameRef = useRef(false);

  const selected = templates.find((t) => t.id === selectedId) ?? templates[0] ?? null;

  // A fresh template lands with its name selected, ready to be typed over.
  useEffect(() => {
    if (!focusNameRef.current) return;
    focusNameRef.current = false;
    nameRef.current?.focus();
    nameRef.current?.select();
  }, [selected?.id]);
  useEffect(() => setConfirmDelete(false), [selected?.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  // Which template owns each marked folder — shown next to suggestions.
  const ownerOf = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of templates) for (const f of t.folders) m.set(showFolder(f), t.name);
    return m;
  }, [templates]);

  // "/" is offered as a first-class entry so "apply to the whole vault" is typeable.
  const folderMatches = useMemo(() => {
    if (!selected) return [];
    const pool = [ROOT_LABEL, ...folders].filter((f) => !selected.folders.some((s) => showFolder(s) === f));
    return rankFolderMatches(pool, folderQuery).slice(0, 30);
  }, [folderQuery, folders, selected]);
  useEffect(() => setFolderPick(0), [folderQuery]);
  // The list can get shorter under the pick with the same query (another template picked
  // on the left, a folder gone from the tree): the last row then, not none — Enter did nothing.
  const pick = Math.min(folderPick, Math.max(0, folderMatches.length - 1));
  // The highlight stays in sight (CSS pixels both, right under the interface zoom).
  useEffect(() => {
    const list = folderListRef.current;
    const item = list?.children[pick] as HTMLElement | undefined;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [pick]);

  const update = (patch: Partial<FileTemplate>) => {
    if (!selected) return;
    onChange(templates.map((t) => (t.id === selected.id ? { ...t, ...patch } : t)));
  };
  const setFields = (fields: TemplateField[]) => update({ fields });

  const addTemplate = () => {
    const tpl: FileTemplate = {
      id: newTemplateId(),
      name: t("Template {n}", { n: templates.length + 1 }),
      folders: [],
      fields: [{ key: "", value: "" }],
    };
    focusNameRef.current = true;
    onChange([...templates, tpl]);
    setSelectedId(tpl.id);
  };

  const deleteTemplate = () => {
    if (!selected) return;
    if (!confirmDelete) { setConfirmDelete(true); return; }
    const idx = templates.findIndex((t) => t.id === selected.id);
    const rest = templates.filter((t) => t.id !== selected.id);
    onChange(rest);
    setSelectedId(rest[Math.max(0, idx - 1)]?.id ?? null);
  };

  const toggleFolder = (label: string) => {
    if (!selected) return;
    onChange(toggleFolderOn(templates, selected.id, label === ROOT_LABEL ? "" : label));
    setFolderQuery("");
  };

  return (
    <div className="te-overlay" onClick={onClose}>
      <div className="te-panel" onClick={(e) => e.stopPropagation()}>
        <div className="te-header">
          <span>YAML</span>
          <button className="te-close" onClick={onClose} title={t("Close (Esc)")}>×</button>
        </div>

        <div className="te-body">
          {/* ── Template list ── */}
          <aside className="te-list">
            <div className="te-list-items">
              {templates.map((tpl) => (
                <button
                  key={tpl.id}
                  className={`te-list-item${tpl.id === selected?.id ? " te-list-item--active" : ""}`}
                  onClick={() => setSelectedId(tpl.id)}
                >
                  <span className="te-list-name">{tpl.name.trim() || t("Untitled")}</span>
                  <span className="te-list-meta">
                    {tpl.folders.length === 0
                      ? t("no folders — off")
                      : tpl.folders.map(showFolder).join(", ")}
                  </span>
                </button>
              ))}
              {templates.length === 0 && <div className="te-list-empty">{t("No templates yet")}</div>}
            </div>
            <button className="te-add te-list-add" onClick={addTemplate}>{t("+ New template")}</button>
          </aside>

          {/* ── Selected template ── */}
          {selected ? (
            <section className="te-detail">
              <label className="te-section">
                <span className="te-section-title">{t("Name")}</span>
                <input
                  ref={nameRef}
                  className="te-input te-name"
                  placeholder={t("e.g. Tasks, Reading list")}
                  value={selected.name}
                  onChange={(e) => update({ name: e.target.value })}
                />
              </label>

              <div className="te-section">
                <span className="te-section-title">
                  {t("Folders")}
                  {selected.folders.length === 0 && <span className="te-scope-warn"> {t("— none yet, template is off")}</span>}
                </span>
                {selected.folders.length > 0 && (
                  <div className="te-scope-chips">
                    {selected.folders.map((f) => (
                      <span key={f} className="te-chip" title={t("Remove")} onClick={() => toggleFolder(showFolder(f))}>
                        {showFolder(f)} <span className="te-chip-x">×</span>
                      </span>
                    ))}
                  </div>
                )}
                <div className="te-folder-pick">
                  <input
                    className="te-input"
                    placeholder={t("Add a folder — type its name, \"/\" for the whole vault")}
                    value={folderQuery}
                    onChange={(e) => setFolderQuery(e.target.value)}
                    onKeyDown={(e) => {
                      // The Enter that picks an IME candidate is the IME's (QuickOpen.tsx).
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      const n = folderQuery.trim() ? folderMatches.length : 0;
                      if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) {
                        e.preventDefault();
                        const step = e.key === "ArrowDown" ? 1 : n - 1;
                        setFolderPick((pick + step) % n);
                      } else if (e.key === "Enter" && n && folderMatches[pick]) {
                        e.preventDefault();
                        toggleFolder(folderMatches[pick]);
                      }
                    }}
                  />
                  {folderQuery.trim() !== "" && (
                    <div className="te-scope-list" ref={folderListRef}>
                      {folderMatches.map((f, i) => {
                        const owner = ownerOf.get(f);
                        return (
                          <div
                            key={f}
                            className={`te-scope-item${i === pick ? " te-scope-item--active" : ""}`}
                            onClick={() => toggleFolder(f)}
                            onMouseMove={() => { if (i !== pick) setFolderPick(i); }}
                          >
                            <span>{f}</span>
                            {owner && <span className="te-scope-owner">{t("moves from “{owner}”", { owner })}</span>}
                          </div>
                        );
                      })}
                      {folderMatches.length === 0 && <div className="te-scope-item te-scope-empty">{t("Nothing found")}</div>}
                    </div>
                  )}
                </div>
                <span className="te-note">
                  {t("Subfolders are included. A folder belongs to one template; a subfolder with its own template uses that one.")}
                </span>
              </div>

              <div className="te-section te-section--grow">
                <span className="te-section-title">{t("Fields")}</span>
                <div className="te-fields">
                  {selected.fields.map((f, i) => {
                    const choices = templateChoices(f.value);
                    return (
                      <div key={i} className="te-field">
                        <div className="te-row">
                          <input
                            className="te-input te-key"
                            placeholder={t("field")}
                            value={f.key}
                            onChange={(e) => setFields(selected.fields.map((x, idx) => (idx === i ? { ...x, key: e.target.value } : x)))}
                            onBlur={() => { if (f.key !== f.key.trim()) setFields(selected.fields.map((x, idx) => (idx === i ? { ...x, key: x.key.trim() } : x))); }}
                          />
                          <input
                            className="te-input te-val"
                            placeholder={t("default value")}
                            value={f.value}
                            onChange={(e) => setFields(selected.fields.map((x, idx) => (idx === i ? { ...x, value: e.target.value } : x)))}
                            // A choice renamed or removed takes its colour with it — once the
                            // value is typed, not on each key ("doing" → "doin" lost it).
                            onBlur={() => { const kept = keepChoiceColors(f); if (kept !== f) setFields(selected.fields.map((x, idx) => (idx === i ? kept : x))); }}
                          />
                          <button className="te-remove" title={t("Remove field")} onClick={() => setFields(selected.fields.filter((_, idx) => idx !== i))}>−</button>
                        </div>
                        {choices.length > 0 && (
                          // A choice's chip is its colour: a click opens the colour picker.
                          <div className="te-choices">
                            {choices.map((c, k) => {
                              const color = choiceColor(f.colors, c, k);
                              return (
                                <label key={`${k}:${c}`} className="te-choice" style={getChipStyle(color)} title={t("Pick a colour")}>
                                  <input
                                    type="color"
                                    className="te-choice-color"
                                    value={color.length === 4 ? `#${[...color.slice(1)].map((h) => h + h).join("")}` : color}
                                    onChange={(e) => setFields(selected.fields.map((x, idx) => (idx === i ? { ...x, colors: { ...x.colors, [c]: e.target.value } } : x)))}
                                  />
                                  {c}
                                </label>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  {selected.fields.length === 0 && <div className="te-empty">{t("No fields yet.")}</div>}
                  <button className="te-add te-add-field" onClick={() => setFields([...selected.fields, { key: "", value: "" }])}>{t("+ Add field")}</button>
                </div>
                <span className="te-note">
                  {tn("{choice} — a choice, the first one is the default · {date} today · {time} now", {
                    choice: <code>[todo, doing, done]</code>,
                    date: <code>{"{{date}}"}</code>,
                    time: <code>{"{{time}}"}</code>,
                  })}
                </span>
              </div>

              {selected.fields.some((f) => f.key.trim()) && (
                <div className="te-preview">
                  <div className="te-preview-label">{t("A new note here starts with")}</div>
                  <pre className="te-preview-code">{buildPreview(selected.fields)}</pre>
                </div>
              )}
            </section>
          ) : (
            <section className="te-detail te-detail--empty">
              <p>{t("A template is a set of YAML fields that new notes in its folders start with.")}</p>
              <p>{t("Different folders can have different templates — e.g. a status list for tasks and another for reading notes.")}</p>
              <button className="te-done" onClick={addTemplate}>{t("+ Create the first template")}</button>
            </section>
          )}
        </div>

        <div className="te-footer">
          <div>
            {selected && (
              <button className={`te-delete${confirmDelete ? " te-delete--confirm" : ""}`} onClick={deleteTemplate}>
                {confirmDelete ? t("Click again to delete") : t("Delete template")}
              </button>
            )}
          </div>
          <div className="te-footer-right">
            {onSync && selected && (
              <button className="te-sync" onClick={() => onSync(selected.id)} title={t("Add this template's fields to the notes already in its folders")}>
                {t("Update Metadata")}
              </button>
            )}
            <button className="te-done" onClick={onClose}>{t("Done")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function buildPreview(fields: TemplateField[]): string {
  const lines = fields
    .filter((f) => f.key.trim())
    .map((f) => `${f.key.trim()}: ${templateDefaultValue(f.value)}`);
  return `---\n${lines.join("\n")}\n---`;
}

export function buildFrontmatter(fields: TemplateField[]): string {
  if (!fields.length) return "";
  const lines = fields
    .filter((f) => f.key.trim())
    .map((f) => `${f.key.trim()}: ${templateDefaultValue(f.value)}`);
  // Return with double newline so there is a "body" to show even in a new file
  return `---\n${lines.join("\n")}\n---\n\n`;
}
