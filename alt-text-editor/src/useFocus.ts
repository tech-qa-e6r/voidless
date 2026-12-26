// ── Focus mode: a session of writing with the world shut out ──
// The window goes edge to edge (on Windows over the taskbar), the system sound off and,
// on macOS, a system Focus on through the user's two shortcuts — all of that is the Rust
// side (src-tauri/src/focus.rs), which also puts it back on leaving or on quit. Here:
// the session, its timer (10-minute steps, or none) and the choices, remembered for next
// time. Leaving is two presses of Esc (App's global key handler) or the timer running out.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { STORE_FILE, load } from "./settingsStore";
import { showToast } from "./toast";
import { t } from "./i18n";
import { playAlarmChime } from "./useAlarms";

export interface FocusPrefs {
  /** Session length; 0 — no timer, until Esc twice. */
  minutes: number;
  /** The system sound off for the session. */
  mute: boolean;
  /** The editor's own alarms (@⏰) wait until the session is over. */
  silenceAlarms: boolean;
  /** macOS: a system Focus on through the shortcuts (the iPhone follows when shared). */
  systemFocus: boolean;
}

export const FOCUS_STEP_MIN = 10;
export const FOCUS_MAX_MIN = 240;
export const DEFAULT_FOCUS_PREFS: FocusPrefs = { minutes: 30, mute: true, silenceAlarms: false, systemFocus: false };
const PREFS_KEY = "focusPrefs";

/** A stored choice, kept to what the modal can show: minutes on the 10-minute grid. */
export function cleanFocusPrefs(raw: unknown): FocusPrefs {
  const p = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof FocusPrefs, unknown>>;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const m = typeof p.minutes === "number" && Number.isFinite(p.minutes) ? p.minutes : DEFAULT_FOCUS_PREFS.minutes;
  return {
    minutes: Math.min(FOCUS_MAX_MIN, Math.max(0, Math.round(m / FOCUS_STEP_MIN) * FOCUS_STEP_MIN)),
    mute: bool(p.mute, DEFAULT_FOCUS_PREFS.mute),
    silenceAlarms: bool(p.silenceAlarms, DEFAULT_FOCUS_PREFS.silenceAlarms),
    systemFocus: bool(p.systemFocus, DEFAULT_FOCUS_PREFS.systemFocus),
  };
}

/** Minutes left, rounded up: "1" until the last second is gone. */
export const minutesLeft = (endsAt: number, now: number) => Math.max(0, Math.ceil((endsAt - now) / 60_000));

export interface FocusSession { prefs: FocusPrefs; endsAt: number | null }

export function useFocus() {
  const [session, setSession] = useState<FocusSession | null>(null);
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const [prefs, setPrefs] = useState<FocusPrefs>(DEFAULT_FOCUS_PREFS);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void load(STORE_FILE).then((s) => s.get(PREFS_KEY)).then((v) => setPrefs(cleanFocusPrefs(v))).catch(() => {});
    // A session the page lost on a reload (the language changed in Settings): the window,
    // the sound and Do Not Disturb are put back. With none, the call does nothing.
    void invoke("focus_leave").catch(() => {});
  }, []);

  // Entering takes a moment (the sound, the shortcut): a second start meanwhile is the
  // same one — run twice, the second saw the sound already off and the leave kept it so.
  const enteringRef = useRef(false);
  const enter = useCallback(async (next: FocusPrefs) => {
    if (sessionRef.current || enteringRef.current) return;
    enteringRef.current = true;
    setPrefs(next);
    void load(STORE_FILE).then(async (s) => { await s.set(PREFS_KEY, next); await s.save(); }).catch(() => {});
    let entered: { muted: boolean; dnd: boolean };
    try {
      entered = await invoke("focus_enter", { mute: next.mute, dnd: next.systemFocus });
    } catch (e) {
      showToast(t("Couldn't start Focus: {error}", { error: String(e) }), "error");
      return;
    } finally {
      enteringRef.current = false;
    }
    setNow(Date.now());
    setSession({ prefs: next, endsAt: next.minutes ? Date.now() + next.minutes * 60_000 : null });
    if (next.systemFocus && !entered.dnd) showToast(t("The “Voidless Focus On” shortcut didn't run — Do Not Disturb is off"), "error");
  }, []);

  const leave = useCallback(async (timeUp = false) => {
    if (!sessionRef.current) return;
    setSession(null);
    try { await invoke("focus_leave"); } catch (e) { console.error("Focus: couldn't leave cleanly:", e); }
    // After the sound is back on, or the chime would play into a muted system.
    if (timeUp) {
      playAlarmChime();
      showToast(t("Focus session is over"), "success", 6000);
    }
  }, []);

  // The clock: once a second while a timed session runs — the minutes on the sidebar
  // button, and the end.
  useEffect(() => {
    if (!session?.endsAt) return;
    const id = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= (sessionRef.current?.endsAt ?? Infinity)) void leave(true);
    }, 1000);
    return () => clearInterval(id);
  }, [session, leave]);

  return {
    session,
    /** The last choices — what the modal opens with. */
    prefs,
    /** Minutes left, or null with no timer / no session. */
    left: session?.endsAt ? minutesLeft(session.endsAt, now) : null,
    enter,
    leave,
  };
}
