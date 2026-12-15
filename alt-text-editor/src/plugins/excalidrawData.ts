// What an ```excalidraw block's JSON may put on the canvas. The block is note text anyone
// can hand you (a shared vault, a sync, an imported .md), and Excalidraw 0.18 draws two
// element types as live web pages: an "iframe" shows its customData.generationData.html
// as the frame's own page (srcdoc: a fake "session expired, enter your API key" form
// inside the note), an "embeddable" frames its link (YouTube, Figma…). A drawing in a
// note needs neither, so they're dropped on load and on paste — the next save leaves
// them out, ⌘Z in the note brings the text back. Pictures only as data: URLs: Excalidraw
// loads a file's dataURL as an image, and an https one told its host who opened the note.
// Pure — see tests (the component is in excalidraw.tsx).

type Theme = "dark" | "light";

export interface ExcalidrawBlockData {
  elements: object[];
  appState: { theme: Theme; viewBackgroundColor?: string };
  files: Record<string, object>;
}

const EXTERNAL_TYPES = new Set(["iframe", "embeddable"]);

/** A canvas background as Excalidraw's own picker writes it: hex, a colour name or
 *  rgb()/hsl() — not a url(), which its frame-name field would load as a background. */
const BG_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]+|(?:rgb|hsl)a?\([\d\s.,%/+-]+\))$/;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The elements without the ones that show a web page. */
export function keepDrawnElements<T>(elements: readonly T[]): T[] {
  return elements.filter((el) => isObject(el) && !EXTERNAL_TYPES.has(el.type as string));
}

/** The files that are pictures inlined as data: URLs. */
export function keepInlineFiles(files: unknown): Record<string, object> {
  const out: Record<string, object> = {};
  if (!isObject(files)) return out;
  for (const [id, f] of Object.entries(files)) {
    if (id !== "__proto__" && isObject(f) && typeof f.dataURL === "string" && /^data:image\//i.test(f.dataURL)) out[id] = f;
  }
  return out;
}

/** What a click on a shape's link does. Left to itself Excalidraw loads a link to the app
 *  (its "Copy link to object" writes `<app origin>/?element=id`, or any `/path`) into the
 *  app's own window, and any other in a new one. Here a link to a shape in the drawing
 *  scrolls to it, a web or mail link opens in the browser (as note links do), the rest
 *  does nothing. `app` is the page's `location`. Pure — see tests. */
export function linkTarget(link: string, app: { protocol: string; host: string }): { element: string } | { open: string } | null {
  const url = link.trim();
  let parsed: URL | null = null;
  try { parsed = new URL(url); } catch { /* not absolute — a path, nothing to open */ }
  if (!parsed) return null;
  if (parsed.protocol === app.protocol && parsed.host === app.host) {
    const id = parsed.searchParams.get("element");
    return id ? { element: id } : null;
  }
  return /^(https?:\/\/|mailto:)/i.test(url) ? { open: url } : null;
}

const EMPTY = (): ExcalidrawBlockData => ({ elements: [], appState: { theme: "dark" }, files: {} });

/** The block's JSON as the canvas opens it. Of the app state only what the block itself
 *  saves (theme, background). Unparseable text gives an empty canvas — excalidraw.tsx
 *  checks for that first and shows the text instead, so nothing is overwritten. */
export function parseExcalidrawData(source: string): ExcalidrawBlockData {
  if (!source.trim()) return EMPTY();
  let data: unknown;
  try { data = JSON.parse(source); } catch { return EMPTY(); }
  if (!isObject(data)) return EMPTY();
  const app = isObject(data.appState) ? data.appState : {};
  const appState: ExcalidrawBlockData["appState"] = { theme: app.theme === "light" ? "light" : "dark" };
  if (typeof app.viewBackgroundColor === "string" && BG_COLOR_RE.test(app.viewBackgroundColor)) {
    appState.viewBackgroundColor = app.viewBackgroundColor;
  }
  return {
    elements: Array.isArray(data.elements) ? keepDrawnElements(data.elements) : [],
    appState,
    files: keepInlineFiles(data.files),
  };
}
