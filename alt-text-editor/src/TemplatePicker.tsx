import { useEffect, useState, useRef } from "react";
import { readDir, readTextFile } from "@tauri-apps/plugin-fs";
import { applyTemplateVars, extractFileName } from "./templateFields";
import { matchScore } from "./fuzzyMatch";
import { showToast } from "./toast";
import { t } from "./i18n";

interface Props {
  isOpen: boolean;
  templatesFolder: string;
  onInsert: (content: string) => void;
  onClose: () => void;
}

type Template = { name: string; path: string };

/** The templates in `dir`, those in its folders too ("Work/Weekly", as the automation's
 *  template list names them), ".md" in any case — Daily.MD wasn't listed. A dot-folder
 *  (".obsidian") holds none, and one that can't be read is left out. */
async function listTemplates(dir: string, sub = "", depth = 0): Promise<Template[]> {
  const out: Template[] = [];
  for (const e of await readDir(sub ? `${dir}/${sub}` : dir)) {
    if (!e.name || e.name.startsWith(".")) continue;
    const rel = sub ? `${sub}/${e.name}` : e.name;
    if (e.isDirectory) {
      if (depth < 4) out.push(...(await listTemplates(dir, rel, depth + 1).catch(() => [])));
    } else if (/\.md$/i.test(e.name)) {
      out.push({ name: rel.replace(/\.md$/i, ""), path: `${dir}/${rel}` });
    }
  }
  return out;
}

export function TemplatePicker({ isOpen, templatesFolder, onInsert, onClose }: Props) {
  const [templates, setTemplates] = useState<Template[]>([]);
  const [search, setSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSearch("");
    setSelectedIndex(0);
    setError(null);
    if (!templatesFolder.trim()) {
      setTemplates([]);
      setError(t("Templates folder not set in Settings."));
      return;
    }
    listTemplates(templatesFolder)
      .then((files) => {
        files.sort((a, b) => a.name.localeCompare(b.name));
        setTemplates(files);
        if (files.length === 0) setError(t("No templates in folder."));
      })
      .catch(() => setError(t("Could not read templates folder.")));
    setTimeout(() => inputRef.current?.focus(), 10);
  }, [isOpen, templatesFolder]);

  // By word starts and letters in order too, as ⌘P and ⌘O match ("mtg" → Meeting); the
  // order stays A–Z among equals, and while nothing is typed.
  const filtered = templates
    .map((tpl) => ({ tpl, score: matchScore(tpl.name, search) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.tpl);

  useEffect(() => {
    setSelectedIndex(0);
  }, [search]);

  // The highlight stays in sight, as in ⌘P (CommandPalette.tsx): ↑ from the first row
  // wraps to the last, below the box, and Enter inserted a template no one could see.
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[selectedIndex] as HTMLElement | undefined;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [selectedIndex]);

  const pick = async (tpl: Template) => {
    let raw: string;
    try {
      raw = await readTextFile(tpl.path);
    } catch {
      // Renamed or deleted since the list was read, or an iCloud placeholder: Enter did
      // nothing at all.
      showToast(t("Couldn't read the template “{name}”", { name: tpl.name }), "error");
      return;
    }
    // The `_fileName:` line names a note made from the template; inserted, it was text.
    onInsert(applyTemplateVars(extractFileName(raw).content));
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // The Enter that picks an IME candidate (にほん → 日本) is the IME's: WebKit sends it
    // with isComposing already false, hence keyCode 229 too.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Tab stays in the box: Chromium (WebView2) makes the scrolling list a Tab stop, and
    // with the focus there the arrows, Enter and Esc did nothing while the box stayed up.
    if (e.key === "Tab") { e.preventDefault(); return; }
    if (e.key === "ArrowDown") {
      setSelectedIndex((p) => (p + 1) % Math.max(1, filtered.length));
      e.preventDefault();
    } else if (e.key === "ArrowUp") {
      setSelectedIndex((p) => (p - 1 + filtered.length) % Math.max(1, filtered.length));
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const tpl = filtered[selectedIndex];
      if (tpl) void pick(tpl);
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="command-palette-overlay" onClick={onClose}>
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-header" style={{ padding: "8px 12px 4px", fontSize: "11px", opacity: 0.5 }}>
          {t("Templates")}
        </div>
        <input
          ref={inputRef}
          type="text"
          placeholder={t("Search template...")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleKeyDown}
          className="command-palette-input"
        />
        <div className="command-palette-list" ref={listRef}>
          {error && <div className="command-palette-no-results">{error}</div>}
          {!error && filtered.map((tpl, i) => (
            <div
              key={tpl.path}
              className={`command-palette-item ${i === selectedIndex ? "selected" : ""}`}
              onClick={() => void pick(tpl)}
            >
              {tpl.name}
            </div>
          ))}
          {!error && filtered.length === 0 && templates.length > 0 && (
            <div className="command-palette-no-results">{t("Nothing found")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
