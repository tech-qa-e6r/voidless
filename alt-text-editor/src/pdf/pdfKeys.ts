import { isModLetter } from "../letterKey";
import type { PdfZoomMode } from "./pdfZoom";

/** A docked reader hidden while a picture, a board… takes the area (App, pdfDock.ts): it
 *  keeps its place there but never the keys. */
export const PDF_AWAY = "pdf-dock--away";

/** The PDF viewer (PdfViewer.tsx) has the keyboard: the focus in it, or on <body> after a
 *  click in it (WebKit doesn't focus a clicked button) — the viewer marks its root data-keys.
 *  Beside the notes, a click in a note takes data-keys off (PdfReader), so the note keeps
 *  its keys with the reader still on screen. */
export const pdfHasKeys = (): boolean => {
  const a = document.activeElement;
  const reader = a?.closest(".pdfv") ?? ((!a || a === document.body) ? document.querySelector(".pdfv[data-keys]") : null);
  return !!reader && !reader.closest(`.${PDF_AWAY}`);
};

/** ⌘/Ctrl + / − / 0, by the key's place (Equal/Minus/Digit0) or its character. */
export function isZoomKey(e: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): "in" | "out" | "reset" | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null;
  if (e.code === "Equal" || e.code === "NumpadAdd" || e.key === "+" || e.key === "=") return "in";
  if (e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-") return "out";
  if (e.code === "Digit0" || e.code === "Numpad0" || e.key === "0") return "reset";
  return null;
}

/** Esc is the reader's only while something in it wants one: a popover, the find bar, a
 *  selection in its pages. Otherwise App's Esc runs (Focus's two presses, the sidebar's
 *  selection) and the reader skips it (defaultPrevented). */
const readerWantsEsc = (): boolean => {
  if (document.querySelector('.pdfv [class*="-popover"], .pdfv [data-esc]')) return true;
  const sel = document.getSelection();
  return !!sel && !sel.isCollapsed && !!sel.anchorNode?.parentElement?.closest(".pdfv");
};

/** A system's chord for scrolling a document, as the plain key it stands for: a Mac's ⌘↑/⌘↓
 *  (the top, the end) and ⌥↑/⌥↓ (a view up, down), Windows' Ctrl+Home/End. The reader's
 *  focus isn't in its scroller, so the webview's own handling of them finds nothing to
 *  scroll. */
export function scrollChord(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">): "Home" | "End" | "PageUp" | "PageDown" | null {
  if (e.shiftKey) return null;
  const up = e.key === "ArrowUp", down = e.key === "ArrowDown";
  if ((up || down) && e.metaKey && !e.ctrlKey && !e.altKey) return up ? "Home" : "End";
  if ((up || down) && e.altKey && !e.metaKey && !e.ctrlKey) return up ? "PageUp" : "PageDown";
  if ((e.key === "Home" || e.key === "End") && e.ctrlKey && !e.metaKey && !e.altKey) return e.key;
  return null;
}

/** Whether ← / → move across the pages rather than turn them: the pages are wider than the
 *  view (scroll widths, CSS px), and the zoom isn't fit page, where they always turn — as
 *  in pdf.js's viewer (a landscape page among portrait ones overflows a fit page). */
export const arrowsGoAcross = (zoom: PdfZoomMode, scrollWidth: number, clientWidth: number): boolean =>
  zoom !== "page" && scrollWidth > clientWidth + 1;

/** Keys the viewer handles itself while it has the keyboard (pdfHasKeys); App's global
 *  handler leaves them alone — it listens in capture on window, so it would see them first.
 *  Everything else (⌘P, ⌘O, ⌘N, ⌘W, ⌘⌥←/→, ⌘R…) stays global. Its letters are ⌘'s on a
 *  Mac and Ctrl's elsewhere (letterKey.ts); `mac` names the platform, for tests. */
export function pdfOwnsKey(e: KeyboardEvent, mac?: boolean): boolean {
  if (e.key === "Escape") return readerWantsEsc();
  if (isZoomKey(e) || scrollChord(e)) return true;
  if (["f", "g", "a", "c", "d"].some((l) => isModLetter(e, l, mac))) return true;
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
  return plain && ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " ", "Enter"].includes(e.key);
}
