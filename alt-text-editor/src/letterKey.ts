// Letter shortcuts (⌘W, ⌘P…) by the letter the layout types, as the native menus read
// them. By the physical key (`code`), AZERTY's ⌘Z — on QWERTY's W key — closed a tab or the
// square's window, and its ⌘W got past the window to the menu's Close Window (the app);
// Dvorak's ⌘Q, on QWERTY's X, cut the open note instead of quitting. A key that types a
// Latin letter of its own is that, not a letter by its place: Turkish-F's ⌘ı (on its R)
// reloaded. Punctuation is the layout's own on a Latin layout — Dvorak's ⌘, (on QWERTY's W)
// closed the tab — but on a non-Latin one it stands on a letter's key: Hebrew's W key types
// "'", and its Ctrl+W must close. Only that "'" and its "/" on Q, each on its own key: the
// layout last typed may not be the one in use — after Russian, Dvorak's ⌘, closed the tab,
// Colemak's ⌘; (its P) opened the palette — and Dvorak's "'" is on Q, Bépo's on N (⌘N). By
// the key when nothing Latin comes: a Cyrillic layout (⌘Ц is ⌘W), an IME holding the key
// ("Process"), a dead key — and under ⌥, where a Mac's keys type symbols (ß, ∑, a German
// "@"). On Windows the system itself says which letter a key is for its Ctrl shortcuts (the
// virtual-key code, keyCode — Azerbaijani's "ü" on the W key is Ctrl+W there); WebKit's
// keyCode on a Mac is the key's place for these, so not.

type Keys = Pick<KeyboardEvent, "key" | "code"> & Partial<Pick<KeyboardEvent, "altKey" | "keyCode">>;

/** What plain typing has shown of the layout in use: Latin letters (true), others — Hebrew,
 *  Cyrillic, Greek… (false) — or nothing yet (null). Kept by noteTyping. */
let latinLayout: boolean | null = null;

/** Every keydown goes by here (App): a letter typed with no ⌘, Ctrl or ⌥ tells the layout. */
export function noteTyping(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey">): void {
  if (e.metaKey || e.ctrlKey || e.altKey || !/^\p{L}$/u.test(e.key)) return;
  latinLayout = /^\p{Script=Latin}$/u.test(e.key);
}

const IS_WINDOWS = typeof navigator !== "undefined" && /^win/i.test(navigator.platform);
const IS_MAC = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");

/** Punctuation a non-Latin layout types on a letter's key, and that letter: Hebrew's. */
const NON_LATIN_PUNCT: Record<string, string> = { "/": "q", "'": "w" };

/** What Windows' AltGr (Ctrl+Alt there) types on a letter's key: a Latin letter of the
 *  layout's own, a symbol, a dead key. That's text, not the key's shortcut: Romanian's
 *  AltGr+I "î" and Hungarian's "Í" opened the devtools (Ctrl+Alt+I) and weren't typed. A
 *  Cyrillic or Greek letter there is the plain key (Ctrl+Alt+Ш is Ctrl+Alt+I). */
const altGrTypes = (key: string) => key === "Dead" || /^(?:\p{Script=Latin}|[^\p{L}\s])$/u.test(key);

/** `e` is the key for `letter` (lowercase a–z). Pure but for the layout noteTyping saw —
 *  see tests. */
export function isLetterKey(e: Keys, letter: string, windows = IS_WINDOWS): boolean {
  if (/^[a-z]$/i.test(e.key)) return e.key.toLowerCase() === letter;
  const byCode = e.code === `Key${letter.toUpperCase()}`;
  if (e.altKey) return byCode && !(windows && altGrTypes(e.key));
  if (windows && e.keyCode && e.keyCode !== 229) return e.keyCode === letter.toUpperCase().charCodeAt(0);
  if (/^\p{Script=Latin}$/u.test(e.key)) return false;
  if (/^[\x21-\x7e]$/.test(e.key)) return latinLayout === false && byCode && NON_LATIN_PUNCT[e.key] === letter;
  return byCode;
}

/** ⌘ + `letter` on a Mac, Ctrl + `letter` elsewhere, without ⌥: Windows sends AltGr as
 *  Ctrl+Alt, and AltGr+O typing a Polish "ó" opened Quick open, AltGr+F's Hungarian "[" the
 *  find bar ([[links]] couldn't be typed), AltGr+W's "|" closed the tab. Shortcuts meant
 *  with ⌥ (⌘⌥I) ask for it. A Mac's ⌃ letters are the text's own, in every Cocoa text view
 *  and CodeMirror's emacs keys (⌃F a character on, ⌃P / ⌃N a line up / down, ⌃O opens a
 *  line): ⌃N opened New note, ⌃P the palette, ⌃F the find bar, ⌃R reloaded the window.
 *  `mac` names the platform, for tests. */
export function isModLetter(e: Keys & Pick<KeyboardEvent, "metaKey" | "ctrlKey">, letter: string, mac = IS_MAC): boolean {
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  return mod && !e.altKey && isLetterKey(e, letter);
}
