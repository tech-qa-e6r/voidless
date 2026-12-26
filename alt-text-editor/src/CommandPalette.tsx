import { useEffect, useState, useRef, useMemo } from "react";
import { Command } from "./plugins/types";
import { t } from "./i18n";
import { matchScore } from "./fuzzyMatch";
// The commands run last (shared with the "/" menu) open the list and break ties when typing.
import { loadRecent, recentCommandIds, rememberRun } from "./recentCommands";

interface CommandPaletteProps {
  commands: Command[];
  onClose: () => void;
  isOpen: boolean;
}

export function CommandPalette({ commands, onClose, isOpen }: CommandPaletteProps) {
  const [search, setSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const [recentTick, setRecentTick] = useState(0);
  const filteredCommands = useMemo(() => {
    const recent = recentCommandIds();
    const rank = (id: string) => { const i = recent.indexOf(id); return i < 0 ? recent.length : i; };
    return commands
      .map((cmd, order) => ({ cmd, order, score: matchScore(cmd.name, search) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || rank(a.cmd.id) - rank(b.cmd.id) || a.order - b.order)
      .map((x) => x.cmd);
  }, [commands, search, recentTick]); // recentTick: the list lives outside React
  const run = (cmd: Command) => { rememberRun(cmd.id); cmd.callback(); };

  useEffect(() => {
    setSelectedIndex(0);
  }, [search]);

  useEffect(() => {
    if (isOpen) {
      setSearch("");
      setSelectedIndex(0);
      setTimeout(() => inputRef.current?.focus(), 10);
      void loadRecent().then(() => setRecentTick((n) => n + 1));
    }
  }, [isOpen]);

  // Follow the selection with the scroll — the list is taller than its box, and
  // ↑ from the first row wraps to the last one, which is the row furthest out of
  // sight. offsetTop/scrollTop are both CSS pixels, so this holds under the
  // interface zoom, where measured coordinates would not (see uiZoom.ts).
  useEffect(() => {
    const list = listRef.current;
    const item = list?.children[selectedIndex] as HTMLElement | undefined;
    if (!list || !item) return;
    const top = item.offsetTop;
    const bottom = top + item.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [selectedIndex]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // The Enter that picks an IME candidate is the IME's, not a command run (QuickOpen.tsx).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    // Tab stays in the box: on the list (a Tab stop in WebView2) the keys did nothing.
    if (e.key === "Tab") { e.preventDefault(); return; }
    if (e.key === "ArrowDown") {
      setSelectedIndex((prev) => (prev + 1) % Math.max(1, filteredCommands.length));
      e.preventDefault();
    } else if (e.key === "ArrowUp") {
      setSelectedIndex((prev) => (prev - 1 + filteredCommands.length) % Math.max(1, filteredCommands.length));
      e.preventDefault();
    } else if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const cmd = filteredCommands[selectedIndex];
      if (cmd) {
        run(cmd);
        onClose();
      }
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  if (!isOpen) return null;

  return (
    <div className="command-palette-overlay" onClick={onClose}>
      <div className="command-palette" onClick={(e) => e.stopPropagation()}>
        <input
          ref={inputRef}
          type="text"
          placeholder={t("Type a command...")}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={handleKeyDown}
          className="command-palette-input"
        />
        <div className="command-palette-list" ref={listRef}>
          {filteredCommands.map((cmd, index) => (
            <div
              key={cmd.id}
              className={`command-palette-item ${index === selectedIndex ? "selected" : ""}`}
              onClick={() => {
                run(cmd);
                onClose();
              }}
            >
              <span className="command-palette-name">{cmd.name}</span>
              {cmd.hotkeys?.[0] && <kbd className="command-palette-kbd">{cmd.hotkeys[0]}</kbd>}
            </div>
          ))}
          {filteredCommands.length === 0 && (
            <div className="command-palette-no-results">{t("No commands found")}</div>
          )}
        </div>
      </div>
    </div>
  );
}
