// Reopening the last session at start (its tabs and its board), with a way out of a loop:
// a note that froze the app as it was drawn froze every start after it once it was among
// the tabs, and the app never got far enough to let it be closed. A flag in the store is
// set before the reopen and goes once the reopened window has been drawn. Still set at a
// start, that reopen never got so far: nothing reopens on its own then, at this start or
// any after it, until a session of its own has been saved and drawn, or the reopen App
// offers on a button has been (tests: autotests/unit/sessionRestoreGuard.test.ts).

import type { SettingsStore } from "./settingsStore";

/** Store key: the last session is being reopened (set before, gone once it's drawn). */
export const RESTORING_KEY = "sessionRestoring";
/** How long the reopened notes stay on screen, the page not frozen, before the flag goes. */
export const RESTORE_SETTLE_MS = 3000;

type FlagStore = Pick<SettingsStore, "get" | "set" | "delete" | "save">;

/** The guard of one start of the app. `frame` runs its callback once a frame is drawn. */
export function createRestoreGuard(frame: (cb: () => void) => void = (cb) => requestAnimationFrame(cb)) {
  /** This start found the flag and reopened nothing on its own. */
  let skipped = false;
  /** Bumped by each reopen and each drop a save starts: only the latest one drops the flag. */
  let turn = 0;
  /** The turn whose reopen has resolved (its settle timers may still be running). */
  let settledTurn = -1;

  const setFlag = async (store: FlagStore) => {
    turn++;
    try {
      await store.set(RESTORING_KEY, true);
      await store.save();
    } catch (e) { console.warn("[session] restore flag", e); }
  };

  /** Drops the flag once `settled`, the window has stayed unfrozen for RESTORE_SETTLE_MS (a
   *  timer fires only then — the notes' text lands after the reopen resolves) and a frame
   *  has been drawn; a hidden window draws none, so RESTORE_SETTLE_MS more at most. */
  const settle = async (store: FlagStore, settled: Promise<unknown>, mine: number): Promise<void> => {
    await settled.catch(() => {});
    if (mine === turn) settledTurn = mine;
    await new Promise((resolve) => setTimeout(resolve, RESTORE_SETTLE_MS));
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, RESTORE_SETTLE_MS);
      frame(() => { clearTimeout(timer); resolve(); });
    });
    if (mine !== turn) return; // a later reopen holds the flag now
    try {
      await store.delete(RESTORING_KEY);
      await store.save();
    } catch (e) { console.warn("[session] restore flag", e); }
  };

  return {
    /** Before reopening at start: true — go ahead (the flag is set and on disk); false — the
     *  last reopen never finished, so don't. The flag stays then: a start after this one
     *  that saved nothing new doesn't reopen the same session either. A store that fails
     *  reopens as before. */
    async begin(store: FlagStore): Promise<boolean> {
      try {
        if ((await store.get<boolean>(RESTORING_KEY)) === true) {
          skipped = true;
          return false;
        }
      } catch (e) {
        console.warn("[session] restore flag", e);
        return true;
      }
      await setFlag(store);
      return true;
    },

    /** The reopen asked for by hand after `begin` said no: the flag stays (set again, if a
     *  save dropped it meanwhile) until this reopen has been drawn — `end` it. */
    async beginByHand(store: FlagStore): Promise<void> {
      skipped = false;
      await setFlag(store);
    },

    /** After a reopen `begin` or `beginByHand` let go ahead: drops the flag once `settled`
     *  (the reopen's promise) and the window is drawn. */
    end(store: FlagStore, settled: Promise<unknown>): Promise<void> {
      return settle(store, settled, turn);
    },

    /** A session was saved (a tab opened, closed or moved, a board opened). After a start
     *  that reopened nothing, the flag goes once the window has stayed drawn with it: what
     *  is open now is what the next start reopens. Otherwise nothing: an ordinary reopen
     *  saves its tabs as they come back, and its own `end` drops the flag. */
    saved(store: FlagStore): Promise<void> {
      if (!skipped) return Promise.resolve();
      skipped = false;
      return settle(store, Promise.resolve(), ++turn);
    },

    /** The app is quitting or reloading, its page still answering after everything it held
     *  was written (App calls this last): a reopen that has resolved didn't freeze it, so
     *  the flag goes now — its settle timers die with the page, and the next start said the
     *  app had frozen. A reopen still under way keeps the flag, as does a start that skipped. */
    async leaving(store: FlagStore): Promise<void> {
      if (settledTurn !== turn) return;
      turn++; // the settle timers still running leave the store alone
      try {
        if (await store.delete(RESTORING_KEY)) await store.save();
      } catch (e) { console.warn("[session] restore flag", e); }
    },

    /** A start with nothing to reopen: a flag left from an earlier one goes — the session it
     *  kept from reopening is gone. */
    async forget(store: FlagStore): Promise<void> {
      try {
        if (await store.delete(RESTORING_KEY)) await store.save();
      } catch (e) { console.warn("[session] restore flag", e); }
    },
  };
}
