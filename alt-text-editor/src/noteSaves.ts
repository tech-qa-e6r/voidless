// The bookkeeping of note saves, one for every pane (EditorPane writes through it). Each
// pane kept its own, and three things went wrong between them:
//
// - Writes of one note overlapped. On Windows a write held by a lock (Defender, OneDrive,
//   the indexer) is retried in Rust for about a second (rename_over in vault.rs), longer
//   than the autosave delay: the next save started meanwhile, and the older text could land
//   last. Now the writes of a note go one after another, whichever pane makes them.
// - A save that failed was written again later over newer text: typed on meanwhile, in that
//   pane or another, saved — and the retry moved it into a .conflict copy. Every snapshot of
//   a note's text is numbered now (`typed`), and a later one holds the earlier (a pane shows
//   the text of the note the other panes have — mirrorEdit, onBeforeRead): a write whose
//   text something newer replaced isn't made, and if it failed it isn't kept.
// - A failed save lived in the pane: closed in a split, the pane took it along, no other
//   pane saw that text, and its retry wrote it later over what was typed since. Kept here,
//   every pane opening the note shows it, and typing there supersedes it.
//
// Pure apart from the retry timer — see tests.

/** A save that failed, kept to be written again. */
export interface KeptSave {
  content: string;
  /** The disk text it is to replace: another one found there is kept as a .conflict copy first. */
  base: string | undefined;
  /** Its snapshot's number (`typed`). */
  gen: number;
}

/** The waits before the retries of saves that failed, then every 30 s. */
export const RETRY_MS = [1000, 2000, 5000, 10000, 30000];

/** A flush tries a kept save again only once this long has gone since its last try: tried a
 *  moment ago, it met the lock (which rename_over in vault.rs already waits out for ~1.3 s on
 *  Windows), and the timer tries it again anyway. */
export const FLUSH_RETRY_GAP_MS = 1000;

const under = (p: string, pathOrDir: string) => p === pathOrDir || p.startsWith(pathOrDir + "/");

export class NoteSaves {
  private seq = 0;
  private readonly newest = new Map<string, number>();
  private readonly tails = new Map<string, Promise<void>>();
  private readonly keptSaves = new Map<string, KeptSave>();
  /** When each kept save's last try failed. */
  private readonly triedAt = new Map<string, number>();
  /** The disk text a write kept as a .conflict copy, while ours isn't on disk yet. */
  private readonly copiedTexts = new Map<string, string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  private retry: (() => unknown) | null = null;

  /** Typed into `path` (in any pane): the new snapshot's number. A save of it kept after a
   *  failure goes — the new text holds it, and its save writes it. */
  typed(path: string): number {
    const gen = ++this.seq;
    this.newest.set(path, gen);
    this.keptSaves.delete(path);
    this.triedAt.delete(path);
    return gen;
  }

  /** The number of the newest snapshot of `path`: a pane that took that text (another pane's
   *  edit, mirrored) writes it as that one. */
  current(path: string): number {
    return this.newest.get(path) ?? 0;
  }

  isNewest(path: string, gen: number): boolean {
    return gen >= this.current(path);
  }

  /** Runs `write` once the writes of `path` before it are done, whichever pane made them —
   *  unless a newer snapshot came meanwhile: then it resolves false, unwritten (the newer
   *  one holds this text and is written in its own turn). */
  inTurn(path: string, gen: number, write: () => Promise<void>): Promise<boolean> {
    const run = (this.tails.get(path) ?? Promise.resolve()).then(async () => {
      if (!this.isNewest(path, gen)) return false;
      await write();
      return true;
    });
    const tail = run.then(() => undefined, () => undefined);
    this.tails.set(path, tail);
    void tail.then(() => { if (this.tails.get(path) === tail) this.tails.delete(path); });
    return run;
  }

  /** A write of `path` is under way or waiting for its turn. */
  busy(path: string): boolean {
    return this.tails.has(path);
  }

  /** The notes with a write under way or waiting for its turn: not on disk yet. */
  busyPaths(): string[] {
    return [...this.tails.keys()];
  }

  /** Resolves once the writes of `path` started so far are done. */
  settled(path: string): Promise<void> {
    return this.tails.get(path) ?? Promise.resolve();
  }

  /** Resolves once every write started so far is done. */
  idle(): Promise<void> {
    return Promise.all([...this.tails.values()]).then(() => undefined);
  }

  /** The write of `save` failed: kept for a retry while it's still the newest text of
   *  `path`. Returns whether it was kept. */
  failed(path: string, save: KeptSave, now = Date.now()): boolean {
    if (!this.isNewest(path, save.gen)) return false;
    this.keptSaves.set(path, save);
    this.triedAt.set(path, now);
    return true;
  }

  /** A write of `path` found the disk changed elsewhere and kept that text as a .conflict
   *  copy: until one of ours lands, it's what the note's writes replace, in any pane. Kept
   *  only with the save that failed, every later snapshot (the typing on, an overlapping
   *  save, another pane's) still compared with the text from before and made one more copy. */
  copied(path: string, text: string): void {
    this.copiedTexts.set(path, text);
  }

  /** The disk text a write of `path` replaces: the one kept as a copy, else `known` (the
   *  writing pane's last write or read of it). */
  baseOf(path: string, known: string | undefined): string | undefined {
    return this.copiedTexts.get(path) ?? known;
  }

  /** Snapshot `gen` of `path` is on disk. A kept save not newer than it goes; a newer one
   *  stays, standing on this text now — it's ours, not a change from elsewhere to keep. */
  written(path: string, gen: number, content: string): void {
    this.retries = 0;
    this.copiedTexts.delete(path);
    const kept = this.keptSaves.get(path);
    if (!kept) return;
    if (kept.gen <= gen) this.keptSaves.delete(path);
    else kept.base = content;
  }

  kept(path: string): KeptSave | undefined {
    return this.keptSaves.get(path);
  }

  keptPaths(): string[] {
    return [...this.keptSaves.keys()];
  }

  /** Takes the kept save of `path` out to write it again (failing again, it's kept again). */
  take(path: string): KeptSave | undefined {
    const kept = this.keptSaves.get(path);
    this.keptSaves.delete(path);
    return kept;
  }

  takeAll(): [string, KeptSave][] {
    const all = [...this.keptSaves];
    this.keptSaves.clear();
    return all;
  }

  /** A flush's retry (a rename, a move, a quit): the kept saves whose last try is more than
   *  FLUSH_RETRY_GAP_MS ago. App flushes every pane in turn, and each took them all — with
   *  three panes a note held by a lock on Windows was tried three times in a row, ~1.3 s
   *  each, past the quit's 3 s fallback, which then quit without asking about it. */
  takeStale(now = Date.now()): [string, KeptSave][] {
    const stale = [...this.keptSaves].filter(([p]) => now - (this.triedAt.get(p) ?? -Infinity) >= FLUSH_RETRY_GAP_MS);
    for (const [p] of stale) this.keptSaves.delete(p);
    return stale;
  }

  /** A note or folder deleted: its kept saves would bring it back. */
  forget(pathOrDir: string): void {
    for (const m of [this.keptSaves, this.triedAt, this.copiedTexts] as Map<string, unknown>[]) {
      for (const p of [...m.keys()]) if (under(p, pathOrDir)) m.delete(p);
    }
  }

  /** Renamed or moved: the numbers and the kept saves follow. Every pane calls it; once
   *  moved, a path maps to itself. */
  retarget(remap: (p: string) => string): void {
    for (const m of [this.newest, this.keptSaves, this.triedAt, this.copiedTexts] as Map<string, unknown>[]) {
      for (const [k, v] of [...m]) { const nk = remap(k); if (nk !== k) { m.delete(k); m.set(nk, v); } }
    }
  }

  /** Runs `retry` after the next wait of RETRY_MS (one timer for the app; the newest
   *  `retry` asked for runs). A write that goes through starts the waits over. */
  retryLater(retry: () => unknown): void {
    this.retry = retry;
    if (this.timer) return;
    const ms = RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)];
    this.timer = setTimeout(() => { this.timer = null; void this.retry?.(); }, ms);
  }

  /** A retry of them all made now instead (a pane closing): the timer's goes. A flush's
   *  leaves it be — the saves it skips (takeStale) wait for it. */
  cancelRetry(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }
}

/** The app's one. */
export const noteSaves = new NoteSaves();
