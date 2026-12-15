// Review model: turns parsed decks into a flat list of review items.
// A two-way (`??`) card yields TWO items — forward (front→back) and reverse
// (back→front) — each tracked by its own schedule segment. A one-way (`?`) card
// yields one. A direction with no FSRS segment (new card, or the SM-2 dummy
// placeholder) is treated as "new" and is always due.

import { SrCard, FsrsSchedule } from "./srFormat";

export interface Deck {
  path: string; // absolute path to the deck .md
  name: string; // display name (file name without .md)
  cards: SrCard[];
}

export interface ReviewItem {
  deckPath: string;
  deckName: string;
  card: SrCard;
  dir: 0 | 1; // 0 = front→back, 1 = back→front
  prompt: string;
  answer: string;
  /** The FSRS schedule for this direction, or null when the card is new. */
  schedule: FsrsSchedule | null;
}

/** The FSRS schedule for direction `dir`, or null if that side is new/dummy. */
function scheduleFor(card: SrCard, dir: 0 | 1): FsrsSchedule | null {
  const s = card.schedules[dir];
  return s && s.kind === "fsrs" ? s : null;
}

/** Flatten decks into review items (one per studied direction). */
export function buildItems(decks: Deck[]): ReviewItem[] {
  const items: ReviewItem[] = [];
  for (const deck of decks) {
    for (const card of deck.cards) {
      const dirs: (0 | 1)[] = card.reversed ? [0, 1] : [0];
      for (const dir of dirs) {
        items.push({
          deckPath: deck.path,
          deckName: deck.name,
          card,
          dir,
          prompt: dir === 0 ? card.front : card.back,
          answer: dir === 0 ? card.back : card.front,
          schedule: scheduleFor(card, dir),
        });
      }
    }
  }
  return items;
}

/** New (no schedule) items are always due; otherwise due when the date has passed. */
export function isItemDue(item: ReviewItem, now: Date = new Date()): boolean {
  if (!item.schedule) return true;
  return new Date(item.schedule.due).getTime() <= now.getTime();
}

export function dueItems(items: ReviewItem[], now: Date = new Date()): ReviewItem[] {
  return items.filter((i) => isItemDue(i, now));
}
