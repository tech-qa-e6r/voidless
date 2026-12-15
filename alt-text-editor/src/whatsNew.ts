// What's new: the tour of the editor, and the only place an update is offered.
//
// It used to be written into the vault as demo_file.md and opened as a note, which
// meant every update dropped a file into someone's notes and overwrote it — a guide
// living where the user's own writing lives. It is a screen now: the same text, in
// a modal, touching nothing on disk.
//
// The screen appears once per release, BEFORE the update is installed: the update
// check finds a newer build, the tour opens with the changelog link on top, and the
// footer offers to read the release notes, install now, or skip. Whatever the answer,
// that version counts as announced — so the relaunch into it stays silent, and nobody
// sees the same screen twice for one release. ⌘P → "What's inside right now" reopens it (with the
// install button still there, if the release was skipped).
//
// The text is hand-written in src/demo/whats_new.md, and in Russian in whats_new.ru.md
// — edit BOTH before every release: add the new feature at the top of the tour (see
// CLAUDE.md → "What's new screen"). They are bundled into the build at compile time, so
// nothing is fetched at runtime and it works offline.

import template from "./demo/whats_new.md?raw";
import templateRu from "./demo/whats_new.ru.md?raw";
import { getLang } from "./i18n";

/** Where the "Release notes" button goes: the releases on GitHub, each with its notes and
 *  files (the site, voidless.app, is closed). */
export const CHANGELOG_URL = "https://github.com/tech-qa-e6r/voidless/releases";

/**
 * Store key: the newest version the user has already been told about. Still the name
 * it had when this was a file, and when the record was kept per vault — renaming it
 * would show the screen again to everyone who has already seen this version.
 */
export const WHATS_NEW_SEEN_KEY = "demoFileVersion";

/** Current shape is one version string; the record used to be one per vault path. */
export type WhatsNewSeen = string | Record<string, string>;

/** Sortable parts of our YY.MM.DD+BUILD version (26.9.5+1 → [26, 9, 5, 1]). */
function versionParts(v: string): number[] {
  const [core, build] = v.split("+");
  const n = core.split(".").map((x) => parseInt(x, 10) || 0);
  return [n[0] ?? 0, n[1] ?? 0, n[2] ?? 0, parseInt(build ?? "0", 10) || 0];
}

/** Strictly newer, build number included — 26.9.5+2 is newer than 26.9.5+1. */
export function isNewerVersion(a: string, b: string): boolean {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The newest version the user has been told about, or null on a fresh install. */
export function readAnnounced(raw: WhatsNewSeen | undefined | null): string | null {
  if (typeof raw === "string") return raw || null;
  if (!raw || typeof raw !== "object") return null;
  // Legacy per-vault record: the newest version any vault was shown is what they know.
  return Object.values(raw).reduce<string | null>(
    (best, v) => (typeof v === "string" && v && (!best || isNewerVersion(v, best)) ? v : best),
    null,
  );
}

/**
 * True when this version is worth putting on the screen: a fresh install, or a build
 * newer than the one already announced. A version that is older or equal says nothing
 * new — that covers the relaunch after an update, and a dev build, which reports the
 * unstamped version from tauri.conf.json into the very same store.
 */
export function shouldAnnounce(announced: string | null, version: string): boolean {
  if (!version) return false; // getVersion() failed → don't show a screen we can't stamp
  if (!announced) return true;
  return isNewerVersion(version, announced);
}

/** The one placeholder src/demo/whats_new.md may use: {{version}} — the running
 *  build. The text itself names no version; what's new lives on the changelog. */
export function renderTemplate(raw: string, version: string): string {
  return raw.replaceAll("{{version}}", version);
}

/** The text the screen shows, in the interface language. */
export function buildWhatsNewContent(version: string): string {
  return renderTemplate(getLang() === "ru" ? templateRu : template, version);
}
