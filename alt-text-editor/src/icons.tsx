// The app's icons: Lucide outlines, a 24-unit grid drawn at 16px with a 2-unit stroke —
// one size and one line everywhere. Copied as paths, not the package, so no new
// dependency: most sit in lucideIcons.ts, the sidebar header's own below. Lucide is ISC,
// its Feather-derived icons MIT; both notices are in scripts/extra-licenses.txt, which
// goes into THIRD_PARTY_LICENSES.txt.
import { createElement } from "react";
import { LUCIDE, type LucideName } from "./lucideIcons";
import { parseLineIcon } from "./itemIcon";

const L = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

export function Lucide({ name, color }: { name: LucideName; color?: string }) {
  return (
    <svg {...L} aria-hidden="true" style={color ? { color } : undefined}>
      {LUCIDE[name].map(([tag, attrs], i) => createElement(tag, { key: i, ...attrs }))}
    </svg>
  );
}

/** An item's own icon from the sidebar: an emoji, or a Lucide icon in its colour (null for
 *  one this version doesn't know). */
export function ItemIcon({ value }: { value: string }) {
  const line = parseLineIcon(value);
  if (line === "unknown") return null;
  return line ? <Lucide {...line} /> : <>{value}</>;
}

// ── File types: the tree, the foot of the sidebar, the AI's cards ──
export const IconFolderOpen = () => <Lucide name="folder-open" />;
export const IconFolder = () => <Lucide name="folder" />;
export const IconFile = () => <Lucide name="file-text" />;
export const IconKanban = () => <Lucide name="square-kanban" />;
export const IconHabits = () => <Lucide name="calendar-check" />;
export const IconNodes = () => <Lucide name="workflow" />;
export const IconImage = () => <Lucide name="image" />;
/** Wide where a note's is tall, so the two differ at a glance. */
export const IconPdf = () => <Lucide name="book-open" />;

/** Sidebar twisty: points right when the folder is collapsed, the row rotates it
 *  90° down when it opens (CSS, so the turn animates). Lucide's chevron-right with the
 *  empty sides of its box cut off, to fit the twisty's narrow slot. */
export function IconChevronRight() {
  return (
    <svg {...L} width={8} height={16} viewBox="6 0 12 24"><path d="m9 18 6-6-6-6" /></svg>
  );
}

// ── Sidebar header ──
export const LucideFolderOpen = IconFolderOpen;
export const LucideFilePlus = () => <Lucide name="file-plus" />;
export const LucideFolderPlus = () => <Lucide name="folder-plus" />;
export const LucideClock = () => <Lucide name="clock" />;
export const LucideSettings = () => <Lucide name="settings" />;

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
