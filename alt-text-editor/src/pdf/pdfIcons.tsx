// The PDF reader's toolbar icons, Lucide outlines like the app's own (icons.tsx).

const L = { width: 15, height: 15, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function PdfIconMinus() {
  return <svg {...L}><path d="M5 12h14" /></svg>;
}

export function PdfIconPlus() {
  return <svg {...L}><path d="M5 12h14" /><path d="M12 5v14" /></svg>;
}

/** Filled while the page has a bookmark. */
export function PdfIconBookmark({ filled = false }: { filled?: boolean }) {
  return <svg {...L} fill={filled ? "currentColor" : "none"}><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z" /></svg>;
}

/** Dark pages: a moon, filled while they're on. */
export function PdfIconMoon({ filled = false }: { filled?: boolean }) {
  return <svg {...L} fill={filled ? "currentColor" : "none"}><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" /></svg>;
}

export function PdfIconChevron({ dir }: { dir: "up" | "down" }) {
  return <svg {...L} width={13} height={13}>{dir === "up" ? <path d="m18 15-6-6-6 6" /> : <path d="m6 9 6 6 6-6" />}</svg>;
}

export function PdfIconClose() {
  return <svg {...L} width={12} height={12}><path d="M18 6 6 18" /><path d="m6 6 12 12" /></svg>;
}

/** Beside the notes: two columns (Lucide columns-2). */
export function PdfIconDock() {
  return <svg {...L} width={14} height={14}><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M12 3v18" /></svg>;
}

/** Over the whole area again (Lucide maximize-2). */
export function PdfIconUndock() {
  return <svg {...L} width={13} height={13}><path d="M15 3h6v6" /><path d="M9 21H3v-6" /><path d="m21 3-7 7" /><path d="m3 21 7-7" /></svg>;
}

export function PdfIconCopy() {
  return <svg {...L} width={13} height={13}><rect width="14" height="14" x="8" y="8" rx="2" /><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" /></svg>;
}

export function PdfIconTrash() {
  return <svg {...L} width={13} height={13}><path d="M3 6h18" /><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" /><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" /></svg>;
}
