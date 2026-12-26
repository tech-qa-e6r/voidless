// The PDF reader's app settings — the same for every file, as a reader's preferences are:
// zoom (`pdfZoom`), dark pages (`pdfDarkPages`), the sidebar (`pdfSidebar`; beside the notes
// its own, `pdfDockSidebar`, closed at first — the dock is narrow). Read once and kept here,
// so the next PDF opens as the last one was left, without a flash of defaults.

import { load, STORE_FILE } from "../settingsStore";
import { parseZoomMode, type PdfZoomMode } from "./pdfZoom";

export type PdfSidebarTab = "pages" | "contents" | "marks";
export interface PdfSidebarState { open: boolean; tab: PdfSidebarTab }
export interface PdfSettings { zoom: PdfZoomMode; dark: boolean; sidebar: PdfSidebarState; dockSidebar: PdfSidebarState }

const KEYS: Record<keyof PdfSettings, string> = { zoom: "pdfZoom", dark: "pdfDarkPages", sidebar: "pdfSidebar", dockSidebar: "pdfDockSidebar" };
/** A pinch writes a zoom per frame: the store hears the last one. */
const SAVE_MS = 400;

const TABS: readonly PdfSidebarTab[] = ["pages", "contents", "marks"];

export function parseSidebar(v: unknown, open = true): PdfSidebarState {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return {
    open: typeof o.open === "boolean" ? o.open : open,
    tab: TABS.includes(o.tab as PdfSidebarTab) ? (o.tab as PdfSidebarTab) : "pages",
  };
}

let current: PdfSettings | null = null;
let loading: Promise<PdfSettings> | null = null;
const timers = new Map<string, ReturnType<typeof setTimeout>>();

/** The settings as last read or set; null before the first read. */
export const cachedPdfSettings = (): PdfSettings | null => current;

export function loadPdfSettings(): Promise<PdfSettings> {
  if (current) return Promise.resolve(current);
  loading ??= (async () => {
    let raw: unknown[] = [];
    try {
      const store = await load(STORE_FILE);
      raw = await Promise.all([store.get(KEYS.zoom), store.get(KEYS.dark), store.get(KEYS.sidebar), store.get(KEYS.dockSidebar)]);
    } catch { /* the defaults */ }
    current ??= { zoom: parseZoomMode(raw[0]), dark: raw[1] === true, sidebar: parseSidebar(raw[2]), dockSidebar: parseSidebar(raw[3], false) };
    return current;
  })();
  return loading;
}

export function savePdfSetting<K extends keyof PdfSettings>(key: K, value: PdfSettings[K]): void {
  current = { ...(current ?? { zoom: "width", dark: false, sidebar: parseSidebar(null), dockSidebar: parseSidebar(null, false) }), [key]: value };
  const name = KEYS[key];
  clearTimeout(timers.get(name));
  timers.set(name, setTimeout(() => {
    timers.delete(name);
    void load(STORE_FILE).then((store) => store.set(name, value)).catch((e) => console.warn("[pdf] couldn't save a setting", e));
  }, SAVE_MS));
}
