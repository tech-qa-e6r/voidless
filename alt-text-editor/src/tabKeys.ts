// Tabs from the keyboard, as in browsers, VS Code and Obsidian: ⌃Tab / ⌃⇧Tab, on a Mac
// ⇧⌘] / ⇧⌘[, elsewhere Ctrl+PgDn / Ctrl+PgUp step to the next / previous tab (round the
// ends); ⌘1…⌘8 jump to that tab, ⌘9 to the last. By the physical key (`code`), so a
// Cyrillic layout works the same. Off a Mac, Ctrl+Shift+[ / ] stay the editor's: they're
// fold / unfold there (CodeMirror's foldKeymap, as in VS Code) — taken for tabs, the app
// switched away from the note whose heading was to fold.

type Keys = Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/** The tab to go to (0-based) for `e` with `count` tabs and the active one at `index`,
 *  or null when `e` isn't a tab key. `mac`: ⌘ is the modifier, else Ctrl. Pure — see tests. */
export function tabKeyTarget(e: Keys, count: number, index: number, mac: boolean): number | null {
  if (count === 0 || e.altKey) return null;
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const step = (d: number) => ((index < 0 ? 0 : index) + d + count) % count;
  if (e.code === "Tab" && e.ctrlKey && !e.metaKey) return step(e.shiftKey ? -1 : 1);
  if (mac && mod && e.shiftKey && (e.code === "BracketRight" || e.code === "BracketLeft")) return step(e.code === "BracketRight" ? 1 : -1);
  if (!mac && mod && !e.shiftKey && (e.code === "PageDown" || e.code === "PageUp")) return step(e.code === "PageDown" ? 1 : -1);
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (mod && !e.shiftKey && digit) {
    const n = Number(digit[1]);
    if (n === 9) return count - 1;
    return n <= count ? n - 1 : null;
  }
  return null;
}
