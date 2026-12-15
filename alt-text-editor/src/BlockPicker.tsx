import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n";
import { listBlocks, type Block } from "./blockLinks";

// "Link to block": search every heading and paragraph in the vault, the current note
// first. The picked one becomes a link — App puts the mark on it if it has none yet.

/** `source`: the note's text the block was read from — App finds it again in the text as
 *  it is when marking it (refindBlock). */
export interface BlockPick { path: string; block: Block; source: string }

interface Props {
  open: boolean;
  /** The note the link goes into — its blocks come first. */
  currentPath: string | null;
  /** Every note with its text: open notes as they are in the editor, the rest from disk. */
  notes: () => { path: string; content: string }[];
  onPick: (pick: BlockPick) => void;
  onClose: () => void;
}

const noteName = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");
const LIMIT = 60;

// Each note's blocks, kept between openings while its text stays the same: parsing every
// note of a 3,000-note vault took a second, and the window froze on each opening.
const parsed = new Map<string, { content: string; blocks: Block[] }>();
function blocksOf(path: string, content: string): Block[] {
  const hit = parsed.get(path);
  if (hit && hit.content === content) return hit.blocks;
  const blocks = listBlocks(content);
  parsed.set(path, { content, blocks });
  return blocks;
}

export function BlockPicker({ open, currentPath, notes, onPick, onClose }: Props) {
  const [search, setSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Read once per opening: the vault doesn't change while the window is up. The other
  // notes' blocks only once something is typed — till then the list is this note's.
  const list = useMemo(() => (open ? notes() : []), [open]);
  const searching = search.trim() !== "";
  const all = useMemo<BlockPick[]>(() => {
    const picks = (n: { path: string; content: string }) => blocksOf(n.path, n.content).map((block) => ({ path: n.path, block, source: n.content }));
    const own = list.filter((n) => n.path === currentPath).flatMap(picks);
    if (!searching) return own;
    // A note gone from the vault isn't kept.
    const present = new Set(list.map((n) => n.path));
    for (const path of parsed.keys()) if (!present.has(path)) parsed.delete(path);
    return [...own, ...list.filter((n) => n.path !== currentPath).flatMap(picks)];
  }, [list, searching]);

  // Emptied on closing as well: the next opening's first render would read the vault for
  // the query left from the last one.
  useEffect(() => {
    setSearch("");
    setSelectedIndex(0);
    if (open) setTimeout(() => inputRef.current?.focus(), 10);
  }, [open]);

  useEffect(() => { setSelectedIndex(0); }, [search]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return all.filter((p) => p.path === currentPath).slice(0, LIMIT);
    const words = q.split(/\s+/);
    const hit = (p: BlockPick) => {
      const hay = `${p.block.text} ${noteName(p.path)}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    };
    return all.filter(hit).slice(0, LIMIT);
  }, [all, search, currentPath]);

  useEffect(() => {
    listRef.current?.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  if (!open) return null;

  const pick = (p: BlockPick | undefined) => {
    if (!p) return;
    onPick(p);
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // The Enter that picks an IME candidate is the IME's, not a pick (QuickOpen.tsx).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Tab stays in the box: on the list (a Tab stop in WebView2) the keys did nothing.
    if (e.key === "Tab") { e.preventDefault(); return; }
    if (e.key === "ArrowDown") {
      setSelectedIndex((p) => (p + 1) % Math.max(1, filtered.length));
      e.preventDefault();
    } else if (e.key === "ArrowUp") {
      setSelectedIndex((p) => (p - 1 + filtered.length) % Math.max(1, filtered.length));
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(filtered[selectedIndex]);
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <div className="command-palette-overlay" onClick={onClose}>
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <div className="command-palette-header" style={{ padding: "8px 12px 4px", fontSize: "11px", opacity: 0.5 }}>
          {t("Link to block — pick the spot the link scrolls to")}
        </div>
        <input
          ref={inputRef}
          type="text"
          placeholder={t("Search this note, or type to search every note…")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleKeyDown}
          className="command-palette-input"
        />
        <div className="command-palette-list" ref={listRef}>
          {filtered.map((p, i) => (
            <div
              key={`${p.path}:${p.block.from}`}
              className={`command-palette-item block-picker-item ${i === selectedIndex ? "selected" : ""}`}
              onClick={() => pick(p)}
              onMouseMove={() => { if (i !== selectedIndex) setSelectedIndex(i); }}
            >
              <span className={`block-picker-text ${p.block.kind === "heading" ? "block-picker-heading" : ""}`}>
                {p.block.kind === "heading" ? "# " : ""}{p.block.text}
              </span>
              {p.path !== currentPath && <span className="block-picker-note">{noteName(p.path)}</span>}
            </div>
          ))}
          {filtered.length === 0 && <div className="command-palette-no-results">{t("Nothing found")}</div>}
        </div>
      </div>
    </div>
  );
}
