// Parser/serializer for the Spaced Repetition (st3v3nmw/obsidian-spaced-repetition)
// on-disk format, so our cards are byte-compatible with that plugin and shared
// 1:1 through the iCloud vault (study on desktop here, on mobile in Obsidian).
//
// A deck = one `.md` note. The deck name comes from a `#tag` near the top.
// A card = a blank-line-separated block:
//
//     <front lines>
//     ??               ← separator: `??` = two-way (2 schedules), `?` = one-way
//     <back lines>
//     <!--SR:…-->       ← optional schedule line (last line of the block)
//
// A second, separator-less layout is also read and written: the By Rote plugin's
// bare two-line block (`front` / `back`, blank lines around it, no `??`, no SR
// comment). Those cards are always two-way, and their schedules can't live in the
// markdown — one extra line would hide the card from By Rote — so they are kept in
// a sidecar next to the decks (see scheduleStore.ts).
//
// The `<!--SR:…-->` comment holds one segment per direction, joined by `!`.
// FSRS segment:  !fsrs,<dueISO>,<interval>,<stability>,<difficulty>,<state>,<reps>,<lapses>,<learningSteps>,<lastReviewISO|->
// A still-new direction is written by SR as an SM-2 dummy `!2000-01-01,1,250`
// — we read it and preserve it verbatim rather than dropping the slot.

import { State } from "ts-fsrs";

export const MULTILINE_SEP = "?";
export const MULTILINE_REVERSED_SEP = "??";
const SR_PREFIX = "<!--SR:";
const SR_SUFFIX = "-->";

/** One FSRS schedule segment (mirrors SR's serialized FSRS data + inline order). */
export interface FsrsSchedule {
  kind: "fsrs";
  due: string; // ISO timestamp
  interval: number; // = ts-fsrs scheduled_days
  stability: number;
  difficulty: number;
  state: State;
  reps: number;
  lapses: number;
  learningSteps: number;
  lastReview: string | null; // ISO timestamp, or null (serialized as "-")
}

/** SR's SM-2 "dummy due date for new card" placeholder (`2000-01-01,1,250`). Kept as-is. */
export interface DummySchedule {
  kind: "dummy";
  raw: string; // the segment text without the leading "!", e.g. "2000-01-01,1,250"
}

export type Schedule = FsrsSchedule | DummySchedule;

/** `sr` = `?`/`??` block (schedule inline), `plain` = By Rote's bare two-line block. */
export type CardFormat = "sr" | "plain";

export interface SrCard {
  front: string;
  back: string;
  format: CardFormat;
  reversed: boolean; // `??`
  schedules: Schedule[]; // index 0 = forward, 1 = reverse (when reversed)
  /** Line index of the `<!--SR:…-->` line, or null if the card has none yet. */
  scheduleLine: number | null;
  /** Line index of the first line of the block. */
  firstLine: number;
  /** Line index of the last content line of the block (answer, or the SR line). */
  lastLine: number;
}

/** SR's SM-2 placeholder for a direction that hasn't been reviewed yet. */
export const DUMMY_NEW: DummySchedule = { kind: "dummy", raw: "2000-01-01,1,250" };

export interface SrDeck {
  tag: string | null;
  cards: SrCard[];
}

const isTagLine = (s: string) => /^#[^\s#]+$/.test(s.trim());

// ─── Schedule comment ───

export function parseScheduleComment(comment: string): Schedule[] {
  // `comment` is the inside of <!--SR:…-->; segments are separated by "!".
  return comment
    .split("!")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map(parseSegment);
}

function parseSegment(segment: string): Schedule {
  if (segment.startsWith("fsrs,")) {
    const f = segment.split(",");
    return {
      kind: "fsrs",
      due: f[1],
      interval: parseFloat(f[2]),
      stability: parseFloat(f[3]),
      difficulty: parseFloat(f[4]),
      state: parseInt(f[5], 10) as State,
      reps: parseInt(f[6], 10),
      lapses: parseInt(f[7], 10),
      learningSteps: parseInt(f[8], 10),
      lastReview: f[9] === "-" ? null : f[9],
    };
  }
  return { kind: "dummy", raw: segment };
}

export function formatSegment(s: Schedule): string {
  if (s.kind === "dummy") return `!${s.raw}`;
  const last = s.lastReview ?? "-";
  return `!fsrs,${s.due},${s.interval},${s.stability},${s.difficulty},${s.state},${s.reps},${s.lapses},${s.learningSteps},${last}`;
}

export function formatScheduleComment(schedules: Schedule[]): string {
  return `${SR_PREFIX}${schedules.map(formatSegment).join("")}${SR_SUFFIX}`;
}

// ─── Deck parsing ───

export function parseDeck(text: string): SrDeck {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let tag: string | null = null;
  const cards: SrCard[] = [];

  let block: number[] = []; // line indices of the current non-empty run
  const flush = () => {
    if (block.length) {
      const card = blockToCard(lines, block);
      if (card) cards.push(card);
      else if (tag === null) {
        const t = block.map((i) => lines[i].trim()).find(isTagLine);
        if (t) tag = t;
      }
    }
    block = [];
  };

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().length === 0) flush();
    else block.push(i);
  }
  flush();

  return { tag, cards };
}

/** Markdown that can never be one side of a card (mirrors By Rote's own guard). */
const STRUCTURAL = /^(#{1,6}\s|[-*+]\s|>\s?|\||\d+[.)]\s|!\[|\[\[|```|---$)/;

/**
 * By Rote's layout: exactly two plain lines, nothing else. Anything longer, or a
 * line that is really markdown structure (heading, list item, table row…), is not a
 * card — that's what keeps prose and tags in the same note out of the deck.
 */
function plainBlockToCard(lines: string[], block: number[]): SrCard | null {
  if (block.length !== 2) return null;
  const [front, back] = block.map((i) => lines[i].trim());
  if (!front || !back) return null;
  if (STRUCTURAL.test(front) || STRUCTURAL.test(back)) return null;
  if (front.startsWith(SR_PREFIX) || back.startsWith(SR_PREFIX)) return null;
  return {
    front,
    back,
    format: "plain",
    reversed: true, // By Rote reviews every card in both directions
    schedules: [], // filled from the sidecar by deckStore
    scheduleLine: null,
    firstLine: block[0],
    lastLine: block[1],
  };
}

function blockToCard(lines: string[], block: number[]): SrCard | null {
  const sepPos = block.findIndex((i) => {
    const t = lines[i].trim();
    return t === MULTILINE_REVERSED_SEP || t === MULTILINE_SEP;
  });
  if (sepPos === -1) return plainBlockToCard(lines, block);

  const reversed = lines[block[sepPos]].trim() === MULTILINE_REVERSED_SEP;
  const schedIdxInBlock = block.findIndex((i) => lines[i].trim().startsWith(SR_PREFIX));
  const scheduleLine = schedIdxInBlock === -1 ? null : block[schedIdxInBlock];

  const front = block
    .slice(0, sepPos)
    .map((i) => lines[i].trimEnd())
    .join("\n")
    .trim();
  const back = block
    .slice(sepPos + 1)
    .filter((i) => i !== scheduleLine)
    .map((i) => lines[i].trimEnd())
    .join("\n")
    .trim();

  let schedules: Schedule[] = [];
  if (scheduleLine !== null) {
    const inner = lines[scheduleLine].trim().slice(SR_PREFIX.length, -SR_SUFFIX.length);
    schedules = parseScheduleComment(inner);
  }

  return {
    front,
    back,
    format: "sr",
    reversed,
    schedules,
    scheduleLine,
    firstLine: block[0],
    lastLine: block[block.length - 1],
  };
}

/**
 * Build the schedule array to persist after reviewing direction `dir` of `card`.
 * One-way card → just the new segment. Two-way card → both slots, filling the
 * other (unreviewed) direction with its existing segment or the SM-2 dummy, so
 * the `<!--SR:-->` keeps one segment per direction exactly like SR writes it.
 */
export function setDirectionSchedule(card: SrCard, dir: 0 | 1, next: FsrsSchedule): Schedule[] {
  if (!card.reversed) return [next];
  const out: Schedule[] = [card.schedules[0] ?? DUMMY_NEW, card.schedules[1] ?? DUMMY_NEW];
  out[dir] = next;
  return out;
}

/** Remove a card's whole block (and one adjacent blank line) from `text`. */
export function removeCardFromText(text: string, card: SrCard): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let from = card.firstLine;
  let to = card.lastLine;
  if (to + 1 < lines.length && lines[to + 1].trim() === "") to += 1;
  else if (from - 1 >= 0 && lines[from - 1].trim() === "") from -= 1;
  lines.splice(from, to - from + 1);
  return lines.join("\n");
}

// ─── In-place write ───

/**
 * Return `text` with `card`'s schedule line set to `schedules`. Replaces the
 * existing `<!--SR:…-->` line, or inserts one right after the card's last line.
 * `card` must come from parsing this exact `text` (line indices must be fresh).
 */
export function writeCardSchedule(text: string, card: SrCard, schedules: Schedule[]): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const comment = formatScheduleComment(schedules);
  if (card.scheduleLine !== null) lines[card.scheduleLine] = comment;
  else lines.splice(card.lastLine + 1, 0, comment);
  return lines.join("\n");
}
