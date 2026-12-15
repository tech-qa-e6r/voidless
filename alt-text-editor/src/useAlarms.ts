// ── Alarms (@⏰ tokens in the vault's .md files) ──
// The firing loop, the in-app banner state and the alarm editor's plumbing,
// lifted out of App.tsx. One pass over the vault per tick feeds both the
// firing check and the calendar mirror — see the loop's own comment.
//
// Anything that needs to know about editor panes arrives as a callback: this
// hook decides *when* an alarm rings and *what* text a save produces, never
// which pane is where.

import { useEffect, useRef, useState } from "react";
import {
  collectVaultAlarms, isDue, pruneFired, formatAlarmToken, takeDueSnoozes,
  type Alarm, type AlarmSpec,
} from "./alarms";
import { STORE_FILE, load } from "./settingsStore";
import { showToast } from "./toast";
import { t } from "./i18n";
import type { CalendarPushHandle } from "./useCalendarPush";
import { vaultFileContents, vaultContentsReady } from "./vaultFiles";

// Two-tone chime via Web Audio — no OS notification, works in dev too. Focus rings it too
// when a session is over.
export function playAlarmChime() {
  try {
    const ctx = new AudioContext();
    const t0 = ctx.currentTime;
    [880, 1175].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = freq;
      const start = t0 + i * 0.18;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.5);
    });
    setTimeout(() => ctx.close(), 1500);
  } catch (e) { console.error("Alarm chime failed:", e); }
}

export interface AlarmsOptions {
  vaultPath: string | null;
  /** The calendar mirror rides along on this hook's timer. */
  calendar: CalendarPushHandle;
  /** Rewrite the alarm token in a pane's document; false if the note moved on. */
  replaceRange(paneId: string, from: number, to: number, text: string, raw: string): boolean;
  /** Insert a freshly built token at the caret of the active pane. */
  insertToken(token: string): void;
  /** Jump to the alarm's line and flash it. */
  reveal(path: string, line: number): void;
  /** Focus asked for quiet: alarms wait — the ones due meanwhile ring once it's over
   *  (within the hour an alarm is caught up anyway). */
  silenced?: boolean;
}

export function useAlarms({ vaultPath, calendar, replaceRange, insertToken, reveal, silenced = false }: AlarmsOptions) {
  const silencedRef = useRef(silenced);
  silencedRef.current = silenced;
  // The check of the 30-second timer, for the end of the quiet: what came due rings now.
  const tickRef = useRef<(() => void) | null>(null);
  const wasSilencedRef = useRef(silenced);
  useEffect(() => {
    if (wasSilencedRef.current && !silenced) tickRef.current?.();
    wasSilencedRef.current = silenced;
  }, [silenced]);
  const [dueAlarms, setDueAlarms] = useState<Alarm[]>([]);
  // Alarm editor. `target` null → creating one at the caret; otherwise the token range
  // in that pane's document gets rewritten (or removed) on save.
  const [alarmEditor, setAlarmEditor] = useState<
    { open: boolean; spec: AlarmSpec | null; target: { paneId: string; from: number; to: number; raw: string } | null }
  >({ open: false, spec: null, target: null });
  const snoozedAlarmsRef = useRef<Map<string, { alarm: Alarm; fireAt: number }>>(new Map());
  // What the banner already shows, readable synchronously: the chime used to be
  // rung outside the setState that deduped the alarms, so two passes that both
  // got through the fired registry produced one banner and two sounds.
  const ringingKeysRef = useRef<Set<string>>(new Set());

  // ─── Alarms (@⏰ in .md files): one vault pass, two consumers, every 30s ───
  // The firing check and the calendar mirror used to run a 30s timer each, both
  // walking every .md themselves (and the push a third pass of its own), so a
  // 500-note vault was split into lines and regex-scanned four times a minute for
  // the handful of notes that hold an alarm. The walk happens once here now.
  useEffect(() => {
    if (!vaultPath) return;
    let active = true;
    // The vault map fills in asynchronously after open. A calendar diff computed
    // from a half-loaded map reads live alarms as deleted and pulls their events
    // off the phone, so the mirror waits for the scan itself to report in
    // (vaultContentsReady) — a fixed warm-up delay is outrun by a big vault, an
    // iCloud folder or a cold disk. Firing has no such risk.
    let lastSignature = "";
    let lastFullSync = 0;

    // In-app red banner + chime, once per occurrence.
    const fireDue = async (alarms: Alarm[], now: number) => {
      // Snoozed alarms re-fire when their time comes (in-memory, bypasses the registry).
      const ringing: Alarm[] = takeDueSnoozes(snoozedAlarmsRef.current, alarms, now);
      const due = alarms.filter((a) => isDue(a, now));
      if (due.length > 0) {
        // Fired-registry in the store so an alarm fires once (incl. across restarts).
        const store = await load(STORE_FILE);
        const fired = pruneFired((await store.get<Record<string, number>>("firedAlarms")) ?? {}, now);
        let dirty = false;
        for (const a of due) {
          if (!active) return;
          if (fired[a.key] !== undefined) continue;
          fired[a.key] = now;
          dirty = true;
          ringing.push(a);
        }
        if (dirty) { await store.set("firedAlarms", fired); await store.save(); }
      }
      if (!active || ringing.length === 0) return;
      const fresh = ringing.filter((a) => !ringingKeysRef.current.has(a.key));
      if (fresh.length === 0) return;
      for (const a of fresh) ringingKeysRef.current.add(a.key);
      setDueAlarms((prev) => [...prev, ...fresh]);
      playAlarmChime();
    };

    // Acted on only when the set of alarms actually changed, so an edited or
    // deleted alarm reaches the phone in well under a minute without a network
    // call per tick. The 5-minute pass repairs whatever a failed sync left behind.
    const mirrorToCalendar = (alarms: Alarm[], now: number) => {
      const gate = calendar.gateRef.current;
      if (!vaultContentsReady() || !gate.push || !gate.token) return;
      // A sync already in flight would swallow this tick's change: leave the
      // signature uncommitted so the next tick retries, instead of letting the
      // edit sit until the 5-minute repair pass notices it.
      if (calendar.busyRef.current) return;
      const sig = alarms.map((a) => `${a.seriesKey}@${a.time}`).sort().join("\n");
      if (sig === lastSignature && now - lastFullSync <= 5 * 60_000) return;
      lastSignature = sig;
      lastFullSync = now;
      void calendar.syncRef.current(alarms);
    };

    const tick = () => {
      if (!active) return;
      const now = Date.now();
      const alarms = collectVaultAlarms(vaultFileContents);
      // Not marked fired while quiet: it rings when the quiet is over.
      if (!silencedRef.current) void fireDue(alarms, now);
      mirrorToCalendar(alarms, now);
    };

    tick();
    tickRef.current = tick;
    // The first mirror pass shouldn't have to wait for the next 30s tick. It only
    // mirrors, deliberately: fireDue is a read-modify-write of the fired registry,
    // and a second pass overlapping the first gets past it to the chime.
    const warmUp = setInterval(() => {
      if (!active || !vaultContentsReady()) return;
      clearInterval(warmUp);
      mirrorToCalendar(collectVaultAlarms(vaultFileContents), Date.now());
    }, 1_000);
    const id = setInterval(tick, 30_000);
    return () => { active = false; tickRef.current = null; clearInterval(warmUp); clearInterval(id); };
  }, [vaultPath]);
  const openAlarmEditor = (paneId: string, from: number, to: number, spec: AlarmSpec, raw: string) =>
    setAlarmEditor({ open: true, spec, target: { paneId, from, to, raw } });
  const closeAlarmEditor = () => setAlarmEditor({ open: false, spec: null, target: null });

  const saveAlarm = (spec: AlarmSpec) => {
    const token = formatAlarmToken(spec);
    const target = alarmEditor.target;
    if (target) {
      const ok = replaceRange(target.paneId, target.from, target.to, token, target.raw);
      if (!ok) showToast(t("The note changed while the alarm window was open — alarm not updated"), "error");
    } else {
      insertToken(token);
    }
    closeAlarmEditor();
  };

  const deleteAlarm = () => {
    const target = alarmEditor.target;
    if (target) {
      const ok = replaceRange(target.paneId, target.from, target.to, "", target.raw);
      if (!ok) showToast(t("The note changed while the alarm window was open — alarm not deleted"), "error");
    }
    closeAlarmEditor();
  };

  const dismissAlarm = (key: string) => {
    ringingKeysRef.current.delete(key);
    setDueAlarms((prev) => prev.filter((a) => a.key !== key));
  };
  const openAlarm = (a: Alarm) => {
    dismissAlarm(a.key);
    // revealLine: the pane centers + flashes the line once the content dispatch lands
    reveal(a.path, a.line);
  };
  const snoozeAlarm = (a: Alarm) => {
    snoozedAlarmsRef.current.set(a.key, { alarm: a, fireAt: Date.now() + 10 * 60_000 });
    dismissAlarm(a.key);
  };

  return {
    /** Alarms that have fired and still show a banner. */
    due: dueAlarms,
    editor: alarmEditor,
    openEditor: openAlarmEditor,
    closeEditor: closeAlarmEditor,
    /** Command palette: compose a new alarm at the caret. */
    newAlarm: () => setAlarmEditor({ open: true, spec: null, target: null }),
    save: saveAlarm,
    remove: deleteAlarm,
    dismiss: dismissAlarm,
    open: openAlarm,
    snooze: snoozeAlarm,
  };
}
