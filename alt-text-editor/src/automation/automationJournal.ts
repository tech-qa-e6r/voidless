// What the automations remember between runs, kept in the vault (`_automations.json`,
// next to `_vault-dates.json`) so it travels with it: a second computer syncing the
// same vault sees that today's scheduled run is done, and an action that should happen
// to a note once (rename it, add a line, set a reminder) isn't done again there.
//   { "Auto/Review.node": { "ran": { "n2": "2026-10-19" }, "done": { "n5": ["Inbox/a.md"] } } }
// Keyed by the graph's and the notes' vault-relative paths. A deleted note is kept as a
// time in `gone` (a new note under its name is a new note), and an action done to that
// new note as a time in `back` — merges take the later of the two, so the other
// computer's older copy can't bring the deleted one's "done" back. Pure — the I/O is in
// useAutomations.ts. See tests.

export const AUTOMATION_JOURNAL = "_automations.json";

export interface GraphJournal {
  /** Schedule node → the day it last ran ("YYYY-MM-DD", always just the day: every build
   *  reads it so — one from before the time was kept took "2026-11-11 09:00" for "not
   *  today" and ran the schedule again). */
  ran?: Record<string, string>;
  /** Schedule node → the minute it ran ("HH:MM") on its `ran` day: moved to a later time
   *  that day, it runs again then. None: it ran that day, and that's all (an older build
   *  writes the journal without it). */
  ranTime?: Record<string, string>;
  /** Once-per-note action node → the notes it did. */
  done?: Record<string, string[]>;
  /** Note or folder → when it was deleted (ms). */
  gone?: Record<string, number>;
  /** Once-per-note action node → note → when the node did a note under a name that had
   *  been deleted (ms): that's the new note, done. */
  back?: Record<string, Record<string, number>>;
}

export type AutomationJournal = Record<string, GraphJournal>;

/** A deletion is remembered this long — the other computer syncs in well before. */
const KEEP_GONE_MS = 90 * 24 * 60 * 60 * 1000;

const TIME_RE = /^\d{2}:\d{2}$/;
const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === "string");
const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const times = (v: unknown): Record<string, number> | undefined =>
  isMap(v) ? Object.fromEntries(Object.entries(v).filter(([, t]) => typeof t === "number" && Number.isFinite(t))) as Record<string, number> : undefined;

const covers = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`);
/** The latest deletion of `p` or a folder it's in; 0 for none. */
const goneAt = (g: GraphJournal, p: string) =>
  Math.max(0, ...Object.entries(g.gone ?? {}).filter(([d]) => covers(d, p)).map(([, t]) => t));
/** Was `p` deleted after `node` last did a note of that name? */
const isGone = (g: GraphJournal, node: string, p: string) => {
  const t = goneAt(g, p);
  return t > 0 && t > (g.back?.[node]?.[p] ?? 0);
};

/** `done` without the deleted notes; deletions and returns older than KEEP_GONE_MS
 *  dropped (on a write — `now` given). */
function settle(g: GraphJournal, now?: number): GraphJournal {
  const fresh = (t: number) => now === undefined || now - t < KEEP_GONE_MS;
  const out: GraphJournal = {};
  if (g.ran) out.ran = g.ran;
  // A time belongs to a day: one without its node's day means nothing.
  const ranTime = Object.entries(g.ranTime ?? {}).filter(([n]) => g.ran?.[n] !== undefined);
  if (ranTime.length) out.ranTime = Object.fromEntries(ranTime);
  if (g.done) out.done = Object.fromEntries(Object.entries(g.done).map(([n, l]) => [n, l.filter((p) => !isGone(g, n, p))]));
  const gone = Object.entries(g.gone ?? {}).filter(([, t]) => fresh(t));
  if (gone.length) out.gone = Object.fromEntries(gone);
  const back = Object.entries(g.back ?? {})
    .map(([n, m]) => [n, Object.fromEntries(Object.entries(m).filter(([, t]) => fresh(t)))] as const)
    .filter(([, m]) => Object.keys(m).length);
  if (back.length) out.back = Object.fromEntries(back);
  return out;
}

export function parseAutomationJournal(text: string): AutomationJournal {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return {}; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: AutomationJournal = {};
  for (const [graph, g] of Object.entries(raw as Record<string, unknown>)) {
    if (!g || typeof g !== "object") continue;
    const entry: GraphJournal = {};
    const { ran, ranTime, done, gone, back } = g as Record<string, unknown>;
    if (ran && typeof ran === "object") {
      const days: Record<string, string> = {}, at: Record<string, string> = {};
      for (const [n, d] of Object.entries(ran)) {
        if (typeof d !== "string") continue;
        // "2026-11-11 09:00", as builds of 10.11 wrote it: the day here, the time apart.
        days[n] = d.slice(0, 10);
        if (TIME_RE.test(d.slice(11))) at[n] = d.slice(11);
      }
      for (const [n, time] of Object.entries(isMap(ranTime) ? ranTime : {})) if (typeof time === "string" && TIME_RE.test(time)) at[n] = time;
      entry.ran = days;
      if (Object.keys(at).length) entry.ranTime = at;
    }
    if (done && typeof done === "object") {
      entry.done = Object.fromEntries(Object.entries(done).filter(([, l]) => isStrings(l))) as Record<string, string[]>;
    }
    const goneTimes = times(gone);
    if (goneTimes) entry.gone = goneTimes;
    if (isMap(back)) entry.back = Object.fromEntries(Object.entries(back).map(([n, m]) => [n, times(m) ?? {}]));
    out[graph] = entry;
  }
  return out;
}

export const serializeAutomationJournal = (j: AutomationJournal) => JSON.stringify(j, null, 2);

const later = (a?: Record<string, number>, b?: Record<string, number>) => {
  const out: Record<string, number> = { ...a };
  for (const [k, t] of Object.entries(b ?? {})) if (!(out[k] >= t)) out[k] = t;
  return out;
};

/** Both sides' memory: the later day of each schedule, every note either side did —
 *  less the notes either side saw deleted since. */
export function mergeAutomationJournals(a: AutomationJournal, b: AutomationJournal): AutomationJournal {
  const out: AutomationJournal = {};
  for (const graph of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[graph] ?? {}, y = b[graph] ?? {};
    // The later day of each schedule, with the time it ran that day — the later one when
    // both ran that day (an older build's write, without times, takes none away).
    const ran: Record<string, string> = { ...x.ran };
    const ranTime: Record<string, string> = { ...x.ranTime };
    for (const [node, day] of Object.entries(y.ran ?? {})) {
      const time = y.ranTime?.[node];
      if (!ran[node] || day > ran[node]) {
        ran[node] = day;
        if (time) ranTime[node] = time; else delete ranTime[node];
      } else if (day === ran[node] && time && !(ranTime[node] >= time)) ranTime[node] = time;
    }
    const done: Record<string, string[]> = {};
    for (const node of new Set([...Object.keys(x.done ?? {}), ...Object.keys(y.done ?? {})])) {
      done[node] = [...new Set([...(x.done?.[node] ?? []), ...(y.done?.[node] ?? [])])];
    }
    const back: Record<string, Record<string, number>> = {};
    for (const node of new Set([...Object.keys(x.back ?? {}), ...Object.keys(y.back ?? {})])) {
      back[node] = later(x.back?.[node], y.back?.[node]);
    }
    out[graph] = settle({ ran, ranTime, done, gone: later(x.gone, y.gone), back });
  }
  return out;
}

/** Schedule `node` ran on `day` ("YYYY-MM-DD"), at `time` ("HH:MM") — none for one set to
 *  no time in particular. */
export function markRan(j: AutomationJournal, graph: string, node: string, day: string, time?: string): AutomationJournal {
  const g = j[graph] ?? {};
  const ranTime = { ...g.ranTime };
  if (time) ranTime[node] = time; else delete ranTime[node];
  const next: GraphJournal = { ...g, ran: { ...g.ran, [node]: day } };
  if (Object.keys(ranTime).length) next.ranTime = ranTime; else delete next.ranTime;
  return { ...j, [graph]: next };
}

/** `notes` done by `node` at `now`; a note under a deleted name is back from then on. */
export function markDone(j: AutomationJournal, graph: string, node: string, notes: string[], now = Date.now()): AutomationJournal {
  if (!notes.length) return j;
  const g = j[graph] ?? {};
  const had = g.done?.[node] ?? [];
  const returned = notes.filter((p) => goneAt(g, p) > 0);
  const back = returned.length
    ? { ...g.back, [node]: { ...g.back?.[node], ...Object.fromEntries(returned.map((p) => [p, now])) } }
    : g.back;
  return { ...j, [graph]: settle({ ...g, done: { ...g.done, [node]: [...new Set([...had, ...notes])] }, ...(back ? { back } : {}) }, now) };
}

/** A note or folder moved (`from` → `to`, vault-relative) at `now`: what was done to it
 *  stays done — also under a name a deleted note had (it's back from now on). The old
 *  name is left like a deleted one: the other computer's older copy still has it. */
export function remapAutomationJournal(j: AutomationJournal, from: string, to: string, now = Date.now()): AutomationJournal {
  const move = (p: string) => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : p);
  const out: AutomationJournal = {};
  for (const [graph, g] of Object.entries(j)) {
    const done = g.done && Object.fromEntries(Object.entries(g.done).map(([n, l]) => [n, l.map(move)]));
    let back = g.back;
    for (const [n, l] of Object.entries(g.done ?? {})) {
      const landed = l.filter((p) => move(p) !== p && goneAt(g, move(p)) > 0).map(move);
      if (landed.length) back = { ...back, [n]: { ...back?.[n], ...Object.fromEntries(landed.map((p) => [p, now])) } };
    }
    const left = Object.values(g.done ?? {}).some((l) => l.some((p) => move(p) !== p));
    const gone = left ? { ...g.gone, [from]: now } : g.gone;
    out[move(graph)] = settle({ ...g, ...(done ? { done } : {}), ...(back ? { back } : {}), ...(gone ? { gone } : {}) });
  }
  return out;
}

/** Notes or folders deleted at `now` (vault-relative): a note made later under the same
 *  name is a new note — the once-per-note actions do it too, on either computer. */
export function forgetInAutomationJournal(j: AutomationJournal, gone: string[], now = Date.now()): AutomationJournal {
  const out: AutomationJournal = {};
  for (const [graph, g] of Object.entries(j)) {
    const hit = gone.filter((d) => Object.values(g.done ?? {}).some((l) => l.some((p) => covers(d, p))));
    out[graph] = hit.length ? settle({ ...g, gone: { ...g.gone, ...Object.fromEntries(hit.map((d) => [d, now])) } }, now) : g;
  }
  return out;
}

/** "Do these again": `node` may do `notes` once more (the user asked — say a reminder
 *  they removed by hand). Kept like a deletion so the other computer's copy doesn't
 *  bring the old "done" back; the graph's other nodes keep theirs. */
export function redoInAutomationJournal(j: AutomationJournal, graph: string, node: string, notes: string[], now = Date.now()): AutomationJournal {
  const g = j[graph];
  if (!g || !notes.length) return j;
  let back = g.back;
  for (const [n, l] of Object.entries(g.done ?? {})) {
    if (n === node) continue;
    const kept = l.filter((p) => notes.includes(p));
    if (kept.length) back = { ...back, [n]: { ...back?.[n], ...Object.fromEntries(kept.map((p) => [p, now])) } };
  }
  const gone = { ...g.gone, ...Object.fromEntries(notes.map((p) => [p, now])) };
  return { ...j, [graph]: settle({ ...g, gone, ...(back ? { back } : {}) }, now) };
}
