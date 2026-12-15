// Voidless-only review log, kept next to the decks as `.anki-reviews.json` (a
// dotfile Obsidian ignores). Powers the history stats the SR `.md` format can't:
// streak, retention, ratings, activity heatmap. Reviews done on mobile in
// Obsidian are NOT recorded here — those stats reflect desktop study only.

import { readTextFile } from "@tauri-apps/plugin-fs";
import { writeTextFile } from "../../vaultFs";
import { LogEntry } from "./deckStats";
import { queuedByFolder } from "./writeQueue";

const logPath = (folder: string) => `${folder}/.anki-reviews.json`;

export async function loadReviewLog(folder: string): Promise<LogEntry[]> {
  try {
    const parsed = JSON.parse(await readTextFile(logPath(folder)));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return []; // missing or corrupt → start empty
  }
}

export async function saveReviewLog(folder: string, log: LogEntry[]): Promise<void> {
  // Queued with the deck saves: two writes issued a rating apart can otherwise land out of
  // order, and the older log — one entry short — would be the one left on disk.
  return queuedByFolder(folder, async () => {
    await writeTextFile(logPath(folder), JSON.stringify(log));
  });
}
