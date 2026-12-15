// ── Focus: what a session shuts out, and for how long ──
// Opened from the sidebar's "Focus" button; Start hands the choices to useFocus. Built
// like the alarm editor (its card, rows and quick buttons) with the table column window's
// switches.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { showToast } from "./toast";
import "./alarmModal.css";
import "./tableColModal.css";
import { t } from "./i18n";
import { FOCUS_MAX_MIN, FOCUS_STEP_MIN, type FocusPrefs } from "./useFocus";

const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");

interface Props {
  initial: FocusPrefs;
  /** macOS: are the "Voidless Focus On/Off" shortcuts there? null while it's being looked up. */
  shortcutsReady: boolean | null;
  onStart: (prefs: FocusPrefs) => void;
  onClose: () => void;
}

function Toggle({ on, label, hint, disabled, onChange, children }: { on: boolean; label: string; hint?: string; disabled?: boolean; onChange: (on: boolean) => void; children?: React.ReactNode }) {
  return (
    <div className="alarm-field">
      <button className={`tcm-toggle ${on ? "tcm-toggle--on" : ""}`} role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
        <span className="tcm-toggle-track"><span className="tcm-toggle-knob" /></span>
        <span className="tcm-toggle-text">{label}</span>
      </button>
      {hint && <div className="tcm-hint">{hint}</div>}
      {children}
    </div>
  );
}

export function FocusModal({ initial, shortcutsReady: readyAtOpen, onStart, onClose }: Props) {
  const [prefs, setPrefs] = useState(initial);
  // The shortcuts can be added from here, one after the other: once Shortcuts is open,
  // the window looks every second what's there — opens the second when the first came,
  // and switches Do Not Disturb on when both are in.
  const [shortcutsReady, setShortcutsReady] = useState(readyAtOpen);
  useEffect(() => setShortcutsReady(readyAtOpen), [readyAtOpen]);
  const [adding, setAdding] = useState<string | null>(null);
  const install = (name: string) => {
    setAdding(name);
    invoke("focus_install_shortcut", { name }).catch((e) => { setAdding(null); showToast(t("Couldn't open Shortcuts: {error}", { error: String(e) }), "error"); });
  };
  useEffect(() => {
    if (!adding) return;
    // One look at a time: a slow one overlapping the next opened the same shortcut twice.
    let looking = false;
    const id = setInterval(() => {
      if (looking) return;
      looking = true;
      invoke<string[]>("focus_shortcuts_missing").then((missing) => {
        if (missing.length === 0) {
          setAdding(null);
          setShortcutsReady(true);
          setPrefs((p) => ({ ...p, systemFocus: true }));
        } else if (missing[0] !== adding) install(missing[0]);
      }).catch(() => {}).finally(() => { looking = false; });
    }, 1000);
    return () => clearInterval(id);
  }, [adding]);
  const addShortcut = () => {
    invoke<string[]>("focus_shortcuts_missing").then((missing) => { if (missing[0]) install(missing[0]); }).catch(() => {});
  };
  const set = <K extends keyof FocusPrefs>(key: K, value: FocusPrefs[K]) => setPrefs((p) => ({ ...p, [key]: value }));
  const startRef = useRef<HTMLButtonElement>(null);
  // The keys are the window's at once: Enter starts, Escape closes (focusReturn puts the
  // caret back in the note after).
  useEffect(() => { startRef.current?.focus(); }, []);

  const step = (delta: number) => set("minutes", Math.min(FOCUS_MAX_MIN, Math.max(FOCUS_STEP_MIN, (prefs.minutes || 0) + delta)));
  // Without the shortcuts the Mac's Focus can't be turned on — the switch waits for them.
  const canSystemFocus = isMac && shortcutsReady === true;

  const onKeyDown = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === "Escape") onClose();
    const onButton = (e.target as HTMLElement).tagName === "BUTTON";
    if (e.key === "Enter" && !e.nativeEvent.isComposing && (!onButton || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onStart({ ...prefs, systemFocus: prefs.systemFocus && canSystemFocus });
    }
  };

  return (
    <div className="alarm-overlay" onMouseDown={onClose}>
      {/* tabIndex: a click on a blank part keeps the focus in here (as in AlarmModal). */}
      <div className="alarm-modal" tabIndex={-1} role="dialog" aria-label={t("Focus")} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="alarm-modal-head">
          <span className="alarm-modal-title">{t("Focus")}</span>
          <button className="alarm-modal-close" onClick={onClose} title={t("Close")}>✕</button>
        </div>

        <div className="alarm-modal-body">
          <div className="alarm-hint">{t("The editor fills the whole screen until you press Esc twice.")}</div>

          <div className="alarm-field">
            <label className="alarm-label">{t("Timer")}</label>
            <div className="alarm-row">
              <button className="alarm-quick" disabled={!prefs.minutes || prefs.minutes <= FOCUS_STEP_MIN} onClick={() => step(-FOCUS_STEP_MIN)} title={t("{m} min less", { m: FOCUS_STEP_MIN })}>−</button>
              <span className={`alarm-quick focus-minutes ${prefs.minutes ? "alarm-mode--on" : ""}`}>
                {prefs.minutes ? t("{m} min", { m: prefs.minutes }) : "—"}
              </span>
              <button className="alarm-quick" disabled={prefs.minutes >= FOCUS_MAX_MIN} onClick={() => step(FOCUS_STEP_MIN)} title={t("{m} min more", { m: FOCUS_STEP_MIN })}>+</button>
              <button className={`alarm-quick ${prefs.minutes ? "" : "alarm-mode--on"}`} onClick={() => set("minutes", prefs.minutes ? 0 : 30)}>
                {t("No timer")}
              </button>
            </div>
          </div>

          <Toggle on={prefs.mute} label={t("Turn the sound off")} hint={t("Mail and chat sounds too. It comes back when Focus ends.")} onChange={(v) => set("mute", v)} />
          <Toggle on={prefs.silenceAlarms} label={t("Hold the editor's alarms")} hint={t("Alarms due meanwhile ring when Focus ends.")} onChange={(v) => set("silenceAlarms", v)} />
          {isMac && (
            <Toggle
              on={prefs.systemFocus && canSystemFocus}
              disabled={!canSystemFocus}
              label={t("Do Not Disturb on the Mac and iPhone")}
              hint={shortcutsReady === false
                ? t("Needs two shortcuts, “Voidless Focus On” and “Off”: click “Add Shortcut” in each Shortcuts window that opens. The iPhone follows with “Share Across Devices” on.")
                : t("The iPhone follows with “Share Across Devices” on in Focus settings.")}
              onChange={(v) => set("systemFocus", v)}
            >
              {shortcutsReady === false && (
                <div className="alarm-row">
                  {/* Stays pressable while waiting: Shortcuts closed without adding, it opens it again. */}
                  <button className="alarm-quick" onClick={addShortcut}>
                    {adding ? t("Waiting for Shortcuts…") : t("Add the shortcuts")}
                  </button>
                </div>
              )}
            </Toggle>
          )}
        </div>

        <div className="alarm-modal-foot">
          <span className="alarm-foot-spacer" />
          <button className="alarm-btn" onClick={onClose}>{t("Cancel")}</button>
          <button ref={startRef} className="alarm-btn alarm-btn--primary" onClick={() => onStart({ ...prefs, systemFocus: prefs.systemFocus && canSystemFocus })}>{t("Start")}</button>
        </div>
      </div>
    </div>
  );
}
