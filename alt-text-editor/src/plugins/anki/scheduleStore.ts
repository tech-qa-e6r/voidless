// Schedules for By Rote-format cards (bare two-line blocks). Their markdown must stay
// exactly two lines — an inline `<!--SR:-->` would hide the card from By Rote — so the
// FSRS state lives in `.anki-schedules.json` next to the decks (a dotfile Obsidian
// ignores), keyed by deck file name and card text.
//
// A card we have never reviewed here is seeded from By Rote's own `<deck>_rote.json`,
// read-only: its due date and interval become an FSRS schedule, so a card already
// learned on mobile doesn't come back as new. We never write to that file — By Rote
// keeps owning its own progress.

import { readTextFile } from "@tauri-apps/plugin-fs";
import { writeTextFile } from "../../vaultFs";
import { State } from "ts-fsrs";
import { Schedule, SrCard, DUMMY_NEW } from "./srFormat";

/** deck file name → card key → one schedule per direction. */
export type ScheduleStore = Record<string, Record<string, Schedule[]>>;

const STORE_NAME = ".anki-schedules.json";

/** Card identity inside a deck: both sides, so two cards sharing a front stay apart. */
export function pairKey(front: string, back: string): string {
  return `${front}\n${back}`;
}

/** File name part of a path (deck files live directly in the decks folder). */
export function deckFileName(deckPath: string): string {
  const i = Math.max(deckPath.lastIndexOf("/"), deckPath.lastIndexOf("\\"));
  return i === -1 ? deckPath : deckPath.slice(i + 1);
}

export function getStored(store: ScheduleStore, deckPath: string, card: SrCard): Schedule[] | null {
  return store[deckFileName(deckPath)]?.[pairKey(card.front, card.back)] ?? null;
}

/** New store with this card's schedules replaced (input is not mutated). */
export function setStored(
  store: ScheduleStore,
  deckPath: string,
  card: SrCard,
  schedules: Schedule[],
): ScheduleStore {
  const file = deckFileName(deckPath);
  return { ...store, [file]: { ...store[file], [pairKey(card.front, card.back)]: schedules } };
}

/** New store without this card (used when a card is deleted). */
export function dropStored(store: ScheduleStore, deckPath: string, card: SrCard): ScheduleStore {
  const file = deckFileName(deckPath);
  const deck = store[file];
  if (!deck) return store;
  const next = { ...deck };
  delete next[pairKey(card.front, card.back)];
  return { ...store, [file]: next };
}

const storePath = (folder: string) => `${folder}/${STORE_NAME}`;

export async function loadScheduleStore(folder: string): Promise<ScheduleStore> {
  try {
    const parsed = JSON.parse(await readTextFile(storePath(folder)));
    return parsed && typeof parsed === "object" ? (parsed as ScheduleStore) : {};
  } catch {
    return {}; // missing or corrupt → start empty
  }
}

export async function saveScheduleStore(folder: string, store: ScheduleStore): Promise<void> {
  await writeTextFile(storePath(folder), JSON.stringify(store));
}

// ─── By Rote progress (read-only seed) ───

/** One direction of a By Rote card: dates are plain `YYYY-MM-DD`. */
export interface RoteState {
  due?: string;
  interval?: number;
  last?: string | null;
}
export interface RoteEntry {
  fwd?: RoteState;
  rev?: RoteState;
}
export type RoteStore = Record<string, RoteEntry>;

/** `…/Words.md` → `…/Words_rote.json`. */
export function rotePathFor(deckPath: string): string {
  return deckPath.replace(/\.md$/i, "") + "_rote.json";
}

/**
 * Card keys the way By Rote assigns them: the first card with a given front line keeps
 * the bare front as its key, later ones are keyed by both sides. Returned aligned with
 * `cards`, so index i is the key of card i.
 */
export function roteKeysFor(cards: { front: string; back: string }[]): string[] {
  const seenFronts = new Set<string>();
  return cards.map((c) => {
    const key = seenFronts.has(c.front) ? pairKey(c.front, c.back) : c.front;
    seenFronts.add(c.front);
    return key;
  });
}

const midnightIso = (day: string): string => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toISOString();
};

/**
 * Turn one By Rote direction into an FSRS schedule. A direction that was never
 * reviewed stays new (the SR dummy). Stability is seeded from the interval and
 * difficulty from the middle of the scale — By Rote tracks neither, and FSRS
 * re-fits both after the first review here.
 */
export function roteStateToSchedule(state: RoteState | undefined): Schedule {
  if (!state?.last || !state.due) return DUMMY_NEW;
  const interval = Math.max(0, state.interval ?? 0);
  return {
    kind: "fsrs",
    due: midnightIso(state.due),
    interval,
    stability: Math.max(interval, 0.5),
    difficulty: 5,
    state: State.Review,
    reps: 1,
    lapses: 0,
    learningSteps: 0,
    lastReview: midnightIso(state.last),
  };
}

/** Both directions of a By Rote entry, in our forward/reverse slot order. */
export function roteToSchedules(entry: RoteEntry | undefined): Schedule[] {
  return [roteStateToSchedule(entry?.fwd), roteStateToSchedule(entry?.rev)];
}

export async function loadRoteStore(deckPath: string): Promise<RoteStore> {
  try {
    const parsed = JSON.parse(await readTextFile(rotePathFor(deckPath)));
    const cards = parsed?.cards;
    return cards && typeof cards === "object" ? (cards as RoteStore) : {};
  } catch {
    return {}; // no By Rote progress for this deck
  }
}
