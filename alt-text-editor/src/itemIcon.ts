// A sidebar item's own icon, as `itemIcons` and `_vault-meta.json` keep it: an emoji as it
// is, or a Lucide icon as "lucide:star", with its colour "lucide:star#c47e71".
import { LUCIDE, type LucideName } from "./lucideIcons";

export interface LineIcon { name: LucideName; color?: string }

export const formatLineIcon = ({ name, color }: LineIcon): string => `lucide:${name}${color ?? ""}`;

/** The Lucide icon in a saved value, "unknown" for one this version doesn't have (saved by a
 *  newer one: the item keeps its standard icon), null for an emoji. */
export function parseLineIcon(value: string): LineIcon | "unknown" | null {
  if (!value.startsWith("lucide:")) return null;
  const m = /^lucide:([a-z0-9-]+)(#[0-9a-f]{6})?$/i.exec(value);
  if (!m || !Object.hasOwn(LUCIDE, m[1])) return "unknown";
  return { name: m[1] as LucideName, ...(m[2] && { color: m[2] }) };
}

/** What fits an icon's place: two characters as the eye counts them — "👩‍💻" is one, five
 *  UTF-16 units long, so a maxLength cut it apart. */
export const clampEmoji = (text: string): string =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].slice(0, 2).map((s) => s.segment).join("");

/** Muted, for the warm dark theme. */
export const ICON_COLORS = [
  "#c47e71", "#c18c9e", "#ce9873", "#c5ad78", "#a3ad79",
  "#83a78c", "#75a9a4", "#819fc0", "#a393bf", "#a09c96",
] as const;

/** What the icon window offers. */
export const ICON_CHOICES: readonly LucideName[] = [
  "folder", "file-text", "book", "book-open", "notebook-pen", "bookmark", "archive", "inbox", "box", "layers",
  "star", "heart", "flag", "tag", "target", "rocket", "zap", "flame", "sparkles", "lightbulb",
  "brain", "graduation-cap", "briefcase", "chart-line", "wallet", "shopping-cart", "calendar", "clock", "bell", "list-checks",
  "circle-check", "square-kanban", "workflow", "code", "terminal", "database", "settings", "wrench", "key", "lock",
  "shield", "user", "users", "message-circle", "mail", "phone", "globe", "cloud", "house", "map-pin",
  "plane", "car", "dumbbell", "utensils", "coffee", "gift", "music", "camera", "film", "gamepad-2",
  "image", "palette", "sun", "moon", "leaf", "paw-print", "smile", "link",
];
