// The pure part of the pickers (pickers.tsx): what two typed boxes HH and MM make, the
// times the time list offers, the day counts a count field offers, where a list's
// highlight opens.

/** "09:30" → 09 and 30; "" (no time) → two empty boxes; "9" (half typed) → 9 and nothing. */
export function splitTime(value: string): { h: string; m: string } {
  const [h = "", m = ""] = value.split(":");
  return { h, m };
}

/** One box clamped and zero-padded: "3" → "03", "75" minutes → "59", nothing → "00". */
export function padTimePart(part: "h" | "m", raw: string): string {
  const max = part === "h" ? 23 : 59;
  return String(Math.min(max, Math.max(0, parseInt(raw || "0", 10) || 0))).padStart(2, "0");
}

/**
 * The time two boxes make once `left` (the box just left) is done with. An empty box is
 * 00, as in the alarm window — but where no time is a value too (`optional`: a schedule
 * without one runs as soon as the app is open), no hours is no time: the hours box left
 * empty clears it (wiping the hours of 09:30 made 00:30), and so do both boxes empty.
 * The minutes emptied are :00 — wiping only them cleared 09:30 to no time at all, and the
 * schedule quietly ran as soon as the app was open. Minutes typed before any hours are
 * 00:MM, the hours come next.
 */
export function joinTime(h: string, m: string, left: "h" | "m", optional = false): string {
  if (optional && !h.trim() && (left === "h" || !m.trim())) return "";
  return `${padTimePart("h", h)}:${padTimePart("m", m)}`;
}

/** Every 15 minutes, 00:00 … 23:45: what the time list offers. */
export const TIME_SLOTS: readonly string[] = Array.from({ length: 96 }, (_, i) =>
  `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`);

/** The slot at or before a time, so 18:40 lands next to 18:30 — the one the list opens
 *  at. None for no time (the list opens at its top). */
export function nearestSlot(value: string): string | null {
  if (!value.trim()) return null;
  const [h, m] = value.split(":").map(Number);
  return TIME_SLOTS[Math.min(95, h * 4 + Math.floor((m || 0) / 15))] ?? null;
}

/** The day counts a field's list offers (any other number can still be typed). */
export const DAY_PRESETS: readonly number[] = [1, 2, 3, 7, 14, 30, 60, 90, 180, 365];

/** The day counts as list entries, each with the unit its row writes after the box. */
export function dayOptions(unit: (n: number) => string): [number, string][] {
  return DAY_PRESETS.map((n) => [n, `${n} ${unit(n)}`]);
}

/** The count at or below a typed one, so 45 days lands next to 30 — as the time list's
 *  nearest slot. None below the first. */
export function nearestDays(n: number): number | null {
  let at: number | null = null;
  for (const p of DAY_PRESETS) if (p <= n) at = p;
  return at;
}

/** The entry a list's highlight opens at: the value, else the one nearest it, else the top. */
export function listStart<T>(options: readonly (readonly [T, string])[], value: T, near?: T | null): number {
  const at = options.findIndex(([v]) => v === value);
  if (at >= 0 || near == null) return Math.max(0, at);
  return Math.max(0, options.findIndex(([v]) => v === near));
}
