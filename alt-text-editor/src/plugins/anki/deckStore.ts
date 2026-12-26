// Storage layer for SR-format decks: each deck is one `.md` note in a folder
// inside the vault (e.g. `Languages/Anki Cards/`). Reads/lists/appends/updates
// those notes via Tauri FS. The pure format logic lives in srFormat.ts.

import { readTextFile, readDir } from "@tauri-apps/plugin-fs";
import { writeTextFile } from "../../vaultFs";
import { parseDeck, writeCardSchedule, removeCardFromText, SrDeck, SrCard, Schedule } from "./srFormat";
import {
  loadScheduleStore, saveScheduleStore, loadRoteStore, getStored, setStored, dropStored,
  roteKeysFor, roteToSchedules, ScheduleStore,
} from "./scheduleStore";
import { Deck } from "./review";
import { queuedByFolder } from "./writeQueue";

export interface DeckFile {
  path: string; // absolute path to the .md
  name: string; // display name (file name without .md)
}

/** The containing folder of a file path (handles both `/` and `\`). */
export function folderOf(filePath: string): string {
  const i = Math.max(filePath.lastIndexOf("/"), filePath.lastIndexOf("\\"));
  return i === -1 ? filePath : filePath.slice(0, i);
}

/** Load every deck `.md` in `folderPath` (parsed cards included). */
export async function loadDecksFromFolder(folderPath: string): Promise<Deck[]> {
  const files = await listDeckFiles(folderPath);
  const store = await loadScheduleStore(folderPath); // one read for the whole folder
  const decks: Deck[] = [];
  for (const f of files) {
    const deck = parseDeck(await readTextFile(f.path));
    await hydratePlainSchedules(f.path, deck.cards, store);
    decks.push({ path: f.path, name: f.name, cards: deck.cards });
  }
  return decks;
}

/** List the `.md` deck files directly inside `folderPath`, sorted by name. */
export async function listDeckFiles(folderPath: string): Promise<DeckFile[]> {
  const entries = await readDir(folderPath);
  return entries
    .filter((e) => e.isFile && e.name.toLowerCase().endsWith(".md"))
    .map((e) => ({ path: `${folderPath}/${e.name}`, name: e.name.replace(/\.md$/i, "") }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadDeck(path: string): Promise<SrDeck> {
  const deck = parseDeck(await readTextFile(path));
  await hydratePlainSchedules(path, deck.cards);
  return deck;
}

/**
 * By Rote-format cards carry no schedule in the markdown — fill it in from our sidecar,
 * falling back to By Rote's own progress file so a card already learned on mobile isn't
 * shown as new here. Mutates the cards in place; a no-op when the deck has none.
 */
async function hydratePlainSchedules(
  path: string,
  cards: SrCard[],
  store?: ScheduleStore,
): Promise<void> {
  const plain = cards.filter((c) => c.format === "plain");
  if (plain.length === 0) return;
  const own = store ?? (await loadScheduleStore(folderOf(path)));
  const missing = plain.filter((c) => !getStored(own, path, c));
  const rote = missing.length > 0 ? await loadRoteStore(path) : {};
  // By Rote's keys depend on the order cards appear in the file, so key the whole deck.
  const roteKeys = roteKeysFor(cards);
  cards.forEach((card, i) => {
    if (card.format !== "plain") return;
    const stored = getStored(own, path, card);
    card.schedules = stored ?? roteToSchedules(rote[roteKeys[i]]);
  });
}

/**
 * Append a new card (no schedule → starts as "new") to the end of a deck note, in
 * whichever layout the deck already uses: a bare two-line block for a By Rote deck
 * (so the card also shows up there), else `front / ?? / back`. A deck with no cards
 * yet gets the two-line form. Only appends; existing content is left byte-for-byte
 * intact apart from normalizing trailing blank lines.
 */
export async function appendCard(
  path: string,
  front: string,
  back: string,
  reversed = true,
): Promise<void> {
  return queuedByFolder(folderOf(path), async () => {
    const text = await readTextFile(path);
    const usesSrFormat = parseDeck(text).cards.some((c) => c.format === "sr");
    const block = usesSrFormat
      ? `${front.trim()}\n${reversed ? "??" : "?"}\n${back.trim()}`
      : `${front.trim()}\n${back.trim()}`;
    const body = text.replace(/\n+$/, "");
    await writeTextFile(path, `${body}\n\n${block}\n`);
  });
}

/**
 * Persist a reviewed card's new schedule back into its deck note. Re-reads and
 * re-parses the file first so line indices are fresh, then matches the card by
 * its content (front/back/direction) — safe against edits since the card was loaded.
 */
export async function saveCardSchedule(
  path: string,
  card: { front: string; back: string; reversed: boolean },
  schedules: Schedule[],
): Promise<void> {
  return queuedByFolder(folderOf(path), async () => {
    const text = await readTextFile(path);
    const deck = parseDeck(text);
    const target = deck.cards.find(
      (c) => c.front === card.front && c.back === card.back && c.reversed === card.reversed,
    );
    if (!target) throw new Error("Card not found in deck (it may have been edited or removed)");
    // By Rote cards keep their markdown at exactly two lines — schedule goes to the sidecar.
    if (target.format === "plain") {
      const folder = folderOf(path);
      const store = await loadScheduleStore(folder);
      await saveScheduleStore(folder, setStored(store, path, target, schedules));
      return;
    }
    await writeTextFile(path, writeCardSchedule(text, target, schedules));
  });
}

/** Remove a card from its deck note (matched by content; re-parsed for fresh indices). */
export async function deleteCard(
  path: string,
  card: { front: string; back: string; reversed: boolean },
): Promise<void> {
  return queuedByFolder(folderOf(path), async () => {
    const text = await readTextFile(path);
    const deck = parseDeck(text);
    const target = deck.cards.find(
      (c) => c.front === card.front && c.back === card.back && c.reversed === card.reversed,
    );
    if (!target) return;
    await writeTextFile(path, removeCardFromText(text, target));
    if (target.format === "plain") {
      const folder = folderOf(path);
      const store = await loadScheduleStore(folder);
      await saveScheduleStore(folder, dropStored(store, path, target));
    }
  });
}
