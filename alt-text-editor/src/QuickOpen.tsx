import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n";
import { matchScore } from "./fuzzyMatch";

// "link" is "open" with another purpose: the picked note becomes a page link. "move" lists
// folders instead of notes: the picked one is where the files go.
export type QuickOpenMode = "open" | "new" | "link" | "move";

interface Props {
  mode: QuickOpenMode | null;
  /** Every note in the vault — in "move", the folders to pick from — absolute paths. */
  paths: string[];
  /** Vault root, stripped from the labels so the list stays readable. */
  vaultPath: string;
  onOpen: (path: string) => void;
  onCreate: (name: string) => void;
  onClose: () => void;
  /** Notes opened last, newest first: on top when nothing is typed, and first among equals. */
  recent?: string[];
  /** "move": the line over the field, saying what is moved. */
  title?: string;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");

export function QuickOpen({ mode, paths, vaultPath, onOpen, onCreate, onClose, recent = [], title }: Props) {
  const [search, setSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!mode) return;
    setSearch("");
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 10);
  }, [mode]);

  useEffect(() => { setSelectedIndex(0); }, [search]);

  // The highlight stays in sight, as in ⌘P (CommandPalette.tsx): ↑ from the first row
  // wraps to the last, far below the box, and Enter opened a note no one could see.
  // offsetTop/scrollTop are CSS pixels, right under the interface zoom too.
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[selectedIndex] as HTMLElement | undefined;
    if (!list || !item) return;
    if (item.offsetTop < list.scrollTop) list.scrollTop = item.offsetTop;
    else if (item.offsetTop + item.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = item.offsetTop + item.offsetHeight - list.clientHeight;
  }, [selectedIndex]);

  // A note's name counts over its folders: typing a name puts that note first even when a
  // parent folder happens to match too. Names match by word starts and letters in order
  // as well (fuzzyMatch.ts); the notes opened last go first among equals — and on top
  // while nothing is typed.
  const filtered = useMemo(() => {
    if (mode === "new") return [];
    const rel = (p: string) => (p.startsWith(vaultPath) ? p.slice(vaultPath.length + 1) : p);
    const folder = (p: string) => { const r = rel(p); return r.includes("/") ? r.slice(0, r.lastIndexOf("/")) : ""; };
    const rank = new Map(recent.map((p, i) => [p, i]));
    const recency = (p: string) => rank.get(p) ?? recent.length;
    return paths
      .map((p) => {
        // A folder's name is all name; the vault root goes by the vault's own.
        const label = mode !== "move" ? baseName(p) : p === vaultPath ? p.split(/[\\/]/).pop() || p : p.slice(p.lastIndexOf("/") + 1);
        const name = matchScore(label, search);
        const where = name >= 0 ? 10 + name : matchScore(rel(p).replace(/\.md$/i, ""), search);
        return { path: p, name: label, folder: folder(p), score: where };
      })
      .filter((e) => e.score >= 0)
      .sort((a, b) => b.score - a.score || recency(a.path) - recency(b.path) || (mode === "move" ? a.path.localeCompare(b.path) : 0) || a.name.localeCompare(b.name))
      .slice(0, 50);
  }, [mode, search, paths, vaultPath, recent]);

  if (!mode) return null;

  const submit = (create = false) => {
    const name = search.trim();
    // A name no note has makes the note (⇧Enter makes it even when some match), as in Obsidian.
    if (mode === "new" || (mode === "open" && name && (create || filtered.length === 0))) {
      if (name) onCreate(name);
      onClose();
      return;
    }
    const hit = filtered[selectedIndex];
    if (hit) { onOpen(hit.path); onClose(); }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // The Enter that picks an IME candidate (にほん → 日本) is the IME's: WebKit sends it
    // with isComposing already false, hence keyCode 229 too.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Tab stays in the box: Chromium (WebView2) makes the scrolling list a Tab stop, and
    // with the focus there the arrows, Enter and Esc did nothing while the box stayed up.
    if (e.key === "Tab") { e.preventDefault(); return; }
    if (e.key === "ArrowDown" && mode !== "new") {
      setSelectedIndex((p) => (p + 1) % Math.max(1, filtered.length));
      e.preventDefault();
    } else if (e.key === "ArrowUp" && mode !== "new") {
      setSelectedIndex((p) => (p - 1 + filtered.length) % Math.max(1, filtered.length));
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      submit(e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="command-palette-overlay" onClick={onClose}>
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-header" style={{ padding: "8px 12px 4px", fontSize: "11px", opacity: 0.5 }}>
          {mode === "move" ? title : mode === "open" ? t("Open file") : mode === "link" ? t("Link to page — pick the note the button opens") : t("New file")}
        </div>
        <input
          ref={inputRef}
          type="text"
          placeholder={mode === "new" ? t("New file name...") : mode === "move" ? t("Folder name...") : t("File name...")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleKeyDown}
          className="command-palette-input"
        />
        {mode !== "new" && (
          <div className="command-palette-list" ref={listRef}>
            {filtered.map((f, i) => (
              <div
                key={f.path}
                className={`command-palette-item ${i === selectedIndex ? "selected" : ""}`}
                onClick={() => { onOpen(f.path); onClose(); }}
              >
                <span className="command-palette-name">{f.name}</span>
                {f.folder && <span className="command-palette-folder">{f.folder}</span>}
              </div>
            ))}
            {filtered.length === 0 && (
              <div className="command-palette-no-results">
                {mode === "open" && search.trim() ? t("Enter — create a note “{name}”", { name: search.trim() }) : t("Nothing found")}
              </div>
            )}
          </div>
        )}
        {mode === "new" && (
          <div className="command-palette-no-results" style={{ fontSize: "11px" }}>
            {t("Created in the vault root. Enter to create, Esc to cancel.")}
          </div>
        )}
      </div>
    </div>
  );
}
