// Phosphor-style SVG icons, 16×16, stroke-width 1.75, rounded caps

const S = { fill: "none", stroke: "currentColor", strokeWidth: 1.75, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function IconFolderOpen({ filled = false }: { filled?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S} fill={filled ? "currentColor" : "none"}>
      <path d="M1.5 5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1v1H1.5V5z" />
      <path d="M1.5 7.5H14l-1.4 5a1 1 0 0 1-.97.75H3.87a1 1 0 0 1-.97-.75L1.5 7.5z" />
    </svg>
  );
}

/** Sidebar twisty: points right when the folder is collapsed, the row rotates it
 *  90° down when it opens (CSS, so the turn animates). */
export function IconChevronRight() {
  return (
    <svg width="9" height="9" viewBox="0 0 16 16" {...S} strokeWidth={2.25}>
      <polyline points="5.5,2.5 11,8 5.5,13.5" />
    </svg>
  );
}

export function IconFile({ filled = false }: { filled?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S} fill={filled ? "currentColor" : "none"}>
      <path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V6L9.5 1.5z" />
      <polyline points="9.5,1.5 9.5,6 13,6" />
    </svg>
  );
}

export function IconFolder({ filled = false }: { filled?: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S} fill={filled ? "currentColor" : "none"}>
      <path d="M1.5 4a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4z" />
    </svg>
  );
}

export function IconDatabase() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S}>
      <ellipse cx="8" cy="4" rx="5.5" ry="2" />
      <path d="M2.5 4v3c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V4" />
      <path d="M2.5 7v3c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2V7" />
    </svg>
  );
}

// Habit tracker (.habits): grid of day-cells with one checked
export function IconHabits() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S}>
      <rect x="2" y="2" width="5" height="5" rx="1" />
      <rect x="9" y="2" width="5" height="5" rx="1" />
      <rect x="2" y="9" width="5" height="5" rx="1" />
      <path d="M9.5 11.5l1.5 1.5 3-3.5" />
    </svg>
  );
}

// Automation (.node): two nodes joined by a link
export function IconNodes() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S}>
      <rect x="1.5" y="2.5" width="5" height="4" rx="1" />
      <rect x="9.5" y="9.5" width="5" height="4" rx="1" />
      <path d="M6.5 4.5c3 0 0 7 3 7" />
    </svg>
  );
}

export function IconImage() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S}>
      <rect x="1.5" y="2.5" width="13" height="11" rx="1.5" />
      <circle cx="5.5" cy="6" r="1" />
      <polyline points="1.5 11 5 7.5 7.5 10 10 8 14.5 13" />
    </svg>
  );
}

// PDF: a page with lines of text
export function IconPdf() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" {...S}>
      <path d="M9.5 1.5H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V5L9.5 1.5z" />
      <path d="M5.5 8h5M5.5 10.5h5M5.5 5.5h2" />
    </svg>
  );
}


// ── Sidebar header: Lucide outlines, 24-unit grid drawn at 16px ──
// Thinner and cleaner than the 1.75-stroke set above; copied as paths, not the
// package, so no new dependency. Their license travels with them (and is listed in
// scripts/extra-licenses.txt, which goes into THIRD_PARTY_LICENSES.txt):
//
// ISC License — https://github.com/lucide-icons/lucide
// Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of
// Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
// Permission to use, copy, modify, and/or distribute this software for any purpose
// with or without fee is hereby granted, provided that the above copyright notice and
// this permission notice appear in all copies.
// THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD
// TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN
// NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR
// CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR
// PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION,
// ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

const L = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function LucideFolderOpen() {
  return (
    <svg {...L}>
      <path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

export function LucideFilePlus() {
  return (
    <svg {...L}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M9 15h6" />
      <path d="M12 18v-6" />
    </svg>
  );
}

export function LucideFolderPlus() {
  return (
    <svg {...L}>
      <path d="M12 10v6" />
      <path d="M9 13h6" />
      <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </svg>
  );
}

/** Collapse all folders. */
export function LucideChevronsDownUp() {
  return (
    <svg {...L}>
      <path d="m7 20 5-5 5 5" />
      <path d="m7 4 5 5 5-5" />
    </svg>
  );
}

/** Expand all folders. */
export function LucideChevronsUpDown() {
  return (
    <svg {...L}>
      <path d="m7 15 5 5 5-5" />
      <path d="m7 9 5-5 5 5" />
    </svg>
  );
}

export function LucideArrowDownAZ() {
  return (
    <svg {...L}>
      <path d="m3 16 4 4 4-4" />
      <path d="M7 20V4" />
      <path d="M20 8h-5" />
      <path d="M15 10V6.5a2.5 2.5 0 0 1 5 0V10" />
      <path d="M15 14h5l-5 6h5" />
    </svg>
  );
}

export function LucideClock() {
  return (
    <svg {...L}>
      <circle cx="12" cy="12" r="10" />
      <polyline points="12 6 12 12 16 14" />
    </svg>
  );
}

export function LucideSettings() {
  return (
    <svg {...L}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

export function LucideSearch({ size = 13 }: { size?: number }) {
  return (
    <svg {...L} width={size} height={size}>
      <circle cx="11" cy="11" r="8" />
      <path d="m21 21-4.3-4.3" />
    </svg>
  );
}

/** Sidebar / tools-panel toggles: Lucide's panel outline; the panel's column is
 *  tinted while it's open. */
export function LucidePanelLeft({ open = true }: { open?: boolean }) {
  return (
    <svg {...L}>
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M9 3v18" />
      {open && <rect x="4" y="4" width="5" height="16" rx="1" fill="currentColor" stroke="none" opacity="0.35" />}
    </svg>
  );
}

export function LucideArrowLeft() {
  return (
    <svg {...L}>
      <path d="m12 19-7-7 7-7" />
      <path d="M19 12H5" />
    </svg>
  );
}

export function LucideArrowRight() {
  return (
    <svg {...L}>
      <path d="M5 12h14" />
      <path d="m12 5 7 7-7 7" />
    </svg>
  );
}
