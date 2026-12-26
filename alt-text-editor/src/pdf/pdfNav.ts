// Getting around a PDF: where a link or a contents entry points (page and how far down),
// which links may leave the app, page labels ("xii", "A-3") and the contents entry a page
// falls under. Pure — see tests.

import { applyMatrix } from "./pdfGeometry";
import type { PdfMatrix, PdfOutlineNode, PdfRef } from "./pdfjs-types";

const isRef = (v: unknown): v is PdfRef =>
  !!v && typeof v === "object" && Number.isInteger((v as PdfRef).num) && Number.isInteger((v as PdfRef).gen);

/** The page an explicit destination names: a reference to look up (doc.getPageIndex) or
 *  a 0-based index (pdf.js web/pdf_link_service.js goToDestination). */
export function destPage(dest: unknown): { ref: PdfRef } | { index: number } | null {
  if (!Array.isArray(dest) || !dest.length) return null;
  const [target] = dest;
  if (isRef(target)) return { ref: target };
  return Number.isInteger(target) && (target as number) >= 0 ? { index: target as number } : null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * How far down its page an explicit destination points, as a fraction of the page as
 * shown; null for its top (pdf.js web/pdf_viewer.js scrollPageIntoView, without its zoom:
 * the reader keeps the zoom the user chose). `vp`: the page's viewport at any scale.
 */
export function destTop(
  dest: unknown,
  vp: { transform: PdfMatrix; height: number; rawDims: { pageY: number; pageHeight: number } },
): number | null {
  if (!Array.isArray(dest) || !(vp.height > 0)) return null;
  const kind = (dest[1] as { name?: unknown } | null)?.name;
  const pageTop = vp.rawDims.pageY + vp.rawDims.pageHeight;
  let x = 0, y: number, w = 0, h = 0;
  switch (kind) {
    case "XYZ":
      x = num(dest[2]) ?? 0;
      y = num(dest[3]) ?? pageTop;
      break;
    case "FitH":
    case "FitBH": {
      // The top is required, but some writers leave it out or write junk (pdf.js bug 1663390).
      const top = num(dest[2]);
      y = top === null || top < 0 ? pageTop : top;
      break;
    }
    case "FitR": {
      const x1 = num(dest[2]), y1 = num(dest[3]), x2 = num(dest[4]), y2 = num(dest[5]);
      if (x1 === null || y1 === null || x2 === null || y2 === null) return null;
      x = x1; y = y1; w = x2 - x1; h = y2 - y1;
      break;
    }
    default:
      return null; // Fit, FitB, FitV, FitBV: the page itself
  }
  const top = Math.min(applyMatrix(vp.transform, x, y)[1], applyMatrix(vp.transform, x + w, y + h)[1]);
  const frac = top / vp.height;
  return frac > 0.001 ? Math.min(1, frac) : null;
}

/** A link's address when it may open in the browser: http(s) or mail, its user:password@
 *  part dropped. Anything else (file:, javascript:, a custom scheme) — null. */
export function safeLinkUrl(url: unknown): string | null {
  if (typeof url !== "string" || !url) return null;
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:" && u.protocol !== "mailto:") return null;
  u.username = "";
  u.password = "";
  return u.href;
}

/** The page's label as the PDF names it, else its number. */
export function pageLabel(labels: string[] | null, page: number): string {
  const label = labels?.[page - 1];
  return label && label.trim() ? label : String(page);
}

/** What the page field's text means: a page label first ("iv", "A-3"), then a page number;
 *  null when it's neither. */
export function parsePageInput(input: string, labels: string[] | null, numPages: number): number | null {
  const s = input.trim();
  if (!s) return null;
  if (labels) {
    const i = labels.findIndex((l) => l === s);
    if (i >= 0) return i + 1;
    const lower = s.toLowerCase();
    const j = labels.findIndex((l) => l.toLowerCase() === lower);
    if (j >= 0) return j + 1;
  }
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= numPages ? n : null;
}

/** A contents entry with the page it leads to (1-based; null until known or when it
 *  leads nowhere in the file). */
export interface OutlineEntry { title: string; page: number | null; depth: number }

/** The outline in reading order, depth-first, its titles cleaned of control characters. */
export function flattenOutline(nodes: PdfOutlineNode[] | null, depth = 0, out: { node: PdfOutlineNode; entry: OutlineEntry }[] = []) {
  for (const node of nodes ?? []) {
    out.push({ node, entry: { title: cleanTitle(node.title), page: null, depth } });
    flattenOutline(node.items, depth + 1, out);
  }
  return out;
}

/** A title as one line of text (pdf.js web/ui_utils.js removeNullCharacters, and more:
 *  tabs and line breaks become spaces). */
export function cleanTitle(title: unknown): string {
  // eslint-disable-next-line no-control-regex
  return typeof title === "string" ? title.replace(/\x00/g, "").replace(/[\x01-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim() : "";
}

/** The contents entry a page falls under: the last one at or before it — of entries on
 *  the same page, the later (deeper) one. -1 when none comes before it. */
export function outlineIndexFor(entries: OutlineEntry[], page: number): number {
  let best = -1;
  entries.forEach((e, i) => {
    if (e.page === null || e.page > page || !e.title) return;
    if (best < 0 || e.page >= (entries[best].page ?? 0)) best = i;
  });
  return best;
}

/** …its title (null for none): a new bookmark's label. */
export function outlineTitleFor(entries: OutlineEntry[], page: number): string | null {
  const i = outlineIndexFor(entries, page);
  return i < 0 ? null : entries[i].title;
}
