// ── Google Calendar push (@⏰ alarms → phone notifications) ──
// The whole feature in one place: its own Google grant, the per-vault calendar
// id, the pushed-event bookkeeping and the two settings toggles. Lifted out of
// App.tsx, which had grown to 4k lines with this threaded through it.
//
// The vault stays the source of truth; the calendar is a mirror.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { collectVaultAlarms, type Alarm } from "./alarms";
import { pushAlarmsToCalendar } from "./calendarPush";
import { type PushedEvent } from "./calendarSync";
import * as gcal from "./googleCalendar";
import * as gauth from "./googleAuth";
import { STORE_FILE, load, persistSetting } from "./settingsStore";
import { showToast } from "./toast";
import { t } from "./i18n";
import { inUnreadFolder, vaultFileContents } from "./vaultFiles";

/** What App needs back: the settings-panel bindings, and the two refs the alarm
 *  loop reads on its timer (gates and the latest push function). */
export type CalendarPushHandle = ReturnType<typeof useCalendarPush>;

export function useCalendarPush(vaultPath: string | null) {
  // Calendar push: mirror future @⏰ alarms into a Google calendar so the phone
  // rings with the app closed. Off until the user grants the calendar scope.
  const [calendarPush, setCalendarPush] = useState(false);
  const [calendarNeutral, setCalendarNeutral] = useState(false);
  // The push reads the setting from a ref, not from state: the re-push that the
  // toggle kicks off runs in the closure of the render that still saw the old
  // value, so it rebuilt every event with the raw alarm text — and recorded the
  // keys as pushed, which kept the diff from ever correcting them.
  const calendarNeutralRef = useRef(false);
  const calendarIdRef = useRef<{ vault: string; id: string } | null>(null);
  const calendarSyncingRef = useRef(false);
  // The run that currently holds calendarSyncingRef, so the next caller can wait
  // it out instead of racing it.
  const calendarRunRef = useRef<Promise<void>>(Promise.resolve());

  /** Run `fn` holding the calendar lock — one push or one cleanup at a time. */
  const holdCalendar = (fn: () => Promise<void>) => {
    calendarSyncingRef.current = true;
    const run = (async () => {
      try { await fn(); } finally { calendarSyncingRef.current = false; }
    })();
    calendarRunRef.current = run;
    return run;
  };
  // The Google grant for the calendar: its refresh token and the account's email.
  const [calendarAuth, setCalendarAuth] = useState<{ refreshToken: string | null; email: string | null }>(
    { refreshToken: null, email: null }
  );
  const calendarTokenRef = useRef<string | null>(null);
  const calendarTokenExpiryRef = useRef(0);
  // The refresh token also lives in a ref: the push kicked off right after a
  // successful connect runs in a closure that still sees the pre-connect state.
  const calendarRefreshRef = useRef<string | null>(null);
  // ─── Google Calendar push (@⏰ alarms → phone notifications) ───
  // The vault stays the source of truth; the calendar is a mirror. Event ids are
  // derived from the alarm key, so two devices pushing the same vault converge on
  // the same event instead of doubling it.
  const persistCalendarAuth = async (next: { refreshToken: string | null; email: string | null }) => {
    calendarRefreshRef.current = next.refreshToken;
    setCalendarAuth(next);
    const store = await load(STORE_FILE);
    await store.set("calendarAuth", next);
    await store.save();
  };

  const ensureCalendarToken = async () => {
    const refreshToken = calendarRefreshRef.current ?? calendarAuth.refreshToken;
    if (!refreshToken) throw new gcal.CalendarAuthError(t("Calendar account not connected"));
    if (calendarTokenRef.current && Date.now() < calendarTokenExpiryRef.current) return calendarTokenRef.current;
    try {
      const tokens = await gauth.refreshAccessToken(refreshToken);
      calendarTokenRef.current = tokens.access_token;
      calendarTokenExpiryRef.current = Date.now() + ((tokens.expires_in ?? 3600) * 1000) - 60_000;
      return tokens.access_token as string;
    } catch (e) {
      // invalid_grant = the user revoked access or the token expired for good;
      // anything else (offline, 5xx at Google) must not clear the account.
      const msg = String(e);
      if (/invalid_grant|invalid_client|unauthorized_client/i.test(msg)) {
        throw new gcal.CalendarAuthError(t("Calendar access was revoked: {error}", { error: msg }), { cause: e });
      }
      throw new Error(t("Failed to refresh the calendar token: {error}", { error: msg }), { cause: e });
    }
  };

  /**
   * Our calendar's id, remembered per vault — it cannot be looked up by name.
   * The memo carries the vault it belongs to: a resolve that lands after the user
   * has opened another vault used to write the old vault's id into a ref that had
   * just been cleared for the new one, and every later push short-circuited on it
   * — mirroring the new vault's alarms into the previous vault's calendar.
   */
  const resolveCalendarId = async (token: string) => {
    const vaultKey = vaultPath ?? "";
    const memo = calendarIdRef.current;
    if (memo && memo.vault === vaultKey) return memo.id;
    const store = await load(STORE_FILE);
    const ids = (await store.get<Record<string, string>>("calendarIds")) ?? {};
    const cached = ids[vaultKey];
    const id = await gcal.ensureCalendar(token, cached, gcal.calendarNameFor(vaultPath));
    calendarIdRef.current = { vault: vaultKey, id };
    if (id !== cached) {
      ids[vaultKey] = id;
      await store.set("calendarIds", ids);
      await store.save();
    }
    return id;
  };

  /**
   * Sent events, keyed by vault then by alarm. A single flat map made another
   * vault's entries look deleted, so they were removed from the wrong calendar
   * (404, treated as success) and forgotten — leaving orphans behind.
   */
  const loadPushedEvents = async (store: Awaited<ReturnType<typeof load>>) => {
    const raw = (await store.get<Record<string, unknown>>("calendarEvents")) ?? {};
    const byVault: Record<string, Record<string, PushedEvent>> = {};
    const legacy: Record<string, PushedEvent> = {};
    for (const [key, value] of Object.entries(raw)) {
      // Pre-per-vault format: alarm key → event at the top level.
      if (value && typeof value === "object" && "eventId" in (value as object)) {
        legacy[key] = value as PushedEvent;
      } else {
        byVault[key] = (value ?? {}) as Record<string, PushedEvent>;
      }
    }
    const vaultKey = vaultPath ?? "";
    if (Object.keys(legacy).length > 0) {
      byVault[vaultKey] = { ...legacy, ...(byVault[vaultKey] ?? {}) };
    }
    return { byVault, mine: byVault[vaultKey] ?? {} };
  };

  const savePushedEvents = async (
    store: Awaited<ReturnType<typeof load>>,
    byVault: Record<string, Record<string, PushedEvent>>,
    mine: Record<string, PushedEvent>,
  ) => {
    byVault[vaultPath ?? ""] = mine;
    await store.set("calendarEvents", byVault);
    await store.save();
  };

  // `known` is the list the caller already walked the vault for — the periodic
  // loop passes its own. The ad-hoc callers (connect, toggle, neutral-titles)
  // have none and pay for a pass of their own.
  const syncAlarmsToCalendar = async (known?: Alarm[]) => {
    if (calendarSyncingRef.current) return;
    return holdCalendar(async () => {
      // One store handle for the whole run: reading and writing the pushed map
      // through two separate load() calls only widened the window a cleanup
      // could slip into.
      const store = await load(STORE_FILE);
      await pushAlarmsToCalendar({
        alarms: known ?? collectVaultAlarms(vaultFileContents),
        neutralTitles: calendarNeutralRef.current,
        now: Date.now(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        unread: inUnreadFolder,
        onAuthLost: () => {
          // Consent revoked (or never granted) — switch off instead of hammering the API.
          setCalendarPush(false);
          void persistSetting("calendarPush", false);
          // Drop the dead grant too, so the settings row offers Connect rather than
          // claiming to be connected to an account that no longer works.
          void persistCalendarAuth({ refreshToken: null, email: null });
          showToast(t("Google Calendar access was lost — reconnect the account in Settings"), "error");
        },
        io: {
          token: ensureCalendarToken,
          calendarId: resolveCalendarId,
          eventIdFor: gcal.eventIdFor,
          pushEvent: gcal.pushEvent,
          deleteEvent: gcal.deleteEvent,
          liveEventIds: gcal.liveEventIds,
          loadPushed: () => loadPushedEvents(store),
          savePushed: (byVault, mine) => savePushedEvents(store, byVault, mine),
        },
      });
    });
  };

  // The alarm loop lives on [vaultPath] alone so it can walk the vault once for
  // both consumers; the calendar gates therefore reach it through refs rather
  // than remounting it. Refreshed after every render, so a flipped toggle or a
  // changed neutral-titles setting is picked up by the next tick.
  const calendarGateRef = useRef({ push: false, token: null as string | null });
  const syncCalendarRef = useRef(syncAlarmsToCalendar);
  useEffect(() => {
    calendarGateRef.current = {
      push: calendarPush,
      token: calendarRefreshRef.current ?? calendarAuth.refreshToken,
    };
    calendarNeutralRef.current = calendarNeutral;
    syncCalendarRef.current = syncAlarmsToCalendar;
  });

  // Turning the feature off pulls the future events back out: a stale mirror that
  // no longer follows the vault is worse than no mirror.
  const clearCalendarEvents = async () => {
    // Takes the same lock the push does. Racing one meant the push wrote its full
    // map over the cleared one — the store then claiming events the calendar no
    // longer had, which stops the diff from ever recreating them — while events
    // it created after the delete pass stayed put with the feature switched off.
    while (calendarSyncingRef.current) await calendarRunRef.current.catch(() => {});
    return holdCalendar(async () => {
      try {
        const store = await load(STORE_FILE);
        const { byVault, mine: pushed } = await loadPushedEvents(store);
        const ids = Object.values(pushed).map((e) => e.eventId);
        if (ids.length > 0 && (calendarRefreshRef.current ?? calendarAuth.refreshToken)) {
          const token = await ensureCalendarToken();
          const calendarId = await resolveCalendarId(token);
          for (const id of ids) await gcal.deleteEvent(token, calendarId, id);
        }
        await savePushedEvents(store, byVault, {});
      } catch (e) {
        console.error("[calendar] cleanup failed", e);
      }
    });
  };

  const handleCalendarConnect = () => {
    void (async () => {
      // Each step is logged: this flow spans a browser round-trip and a loopback
      // server, so "it failed" without a stage is unactionable.
      const stage = (msg: string) => console.log(`[calendar-auth] ${msg}`);
      try {
        const { verifier, challenge } = await gauth.generatePKCE();
        const authUrl = gauth.getAuthUrl(challenge, gcal.CALENDAR_SCOPE);
        stage("waiting for the loopback server and the browser consent");
        // The backend binds the port, adds a random `state` to the URL, opens the
        // browser and takes only the redirect that carries that state (oauth.rs).
        const code = await invoke<string>("start_oauth_server", { authUrl });
        stage(`got an authorization code (${code.length} chars), exchanging it`);
        const tokens = await gauth.exchangeCode(code, verifier);
        stage(`token response: scopes=[${tokens.scope ?? "none"}] refresh_token=${tokens.refresh_token ? "yes" : "NO"}`);
        // Google's consent screen has a separate tick for the calendar permission,
        // and approving without it still returns a (useless) token — catch that here
        // rather than as a 403 five minutes later.
        const granted: string = tokens.scope ?? "";
        if (!granted.includes(gcal.CALENDAR_SCOPE_ID)) {
          throw new Error(t("calendar access was not ticked on the Google consent screen"));
        }
        if (!tokens.refresh_token) {
          throw new Error(t("Google returned no refresh token — remove Voidless at myaccount.google.com/permissions and connect again"));
        }
        calendarTokenRef.current = tokens.access_token;
        calendarTokenExpiryRef.current = Date.now() + ((tokens.expires_in ?? 3600) * 1000) - 60_000;
        calendarIdRef.current = null;
        {
          // The remembered calendars belong to whichever account was connected before.
          const store = await load(STORE_FILE);
          await store.delete("calendarIds");
          await store.save();
        }
        const info = await gauth.getUserInfo(tokens.access_token).catch(() => ({ email: null }));
        await persistCalendarAuth({ refreshToken: tokens.refresh_token, email: info.email ?? null });
        setCalendarPush(true);
        await persistSetting("calendarPush", true);
        showToast(t("Reminders will appear in your \"{name}\" calendar", { name: gcal.calendarNameFor(vaultPath) }), "success");
        void syncAlarmsToCalendar();
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        console.error("[calendar-auth] connect failed", e);
        showToast(t("Could not connect the calendar account: {error}", { error: msg }), "error");
      }
    })();
  };

  const handleCalendarDisconnect = () => {
    void (async () => {
      await clearCalendarEvents();
      calendarTokenRef.current = null;
      calendarTokenExpiryRef.current = 0;
      calendarIdRef.current = null;
      const store = await load(STORE_FILE);
      await store.delete("calendarIds");
      await store.save();
      setCalendarPush(false);
      await persistSetting("calendarPush", false);
      await persistCalendarAuth({ refreshToken: null, email: null });
    })();
  };

  const handleCalendarPushChange = (on: boolean) => {
    if (!on) {
      setCalendarPush(false);
      void persistSetting("calendarPush", false);
      void clearCalendarEvents();
      return;
    }
    if (!(calendarRefreshRef.current ?? calendarAuth.refreshToken)) { handleCalendarConnect(); return; }
    setCalendarPush(true);
    void persistSetting("calendarPush", true);
    void syncAlarmsToCalendar();
  };

  const handleCalendarNeutralChange = (v: boolean) => {
    // Ahead of the re-push below rather than on the next render: the events it
    // recreates carry whichever title mode the ref holds when it runs.
    calendarNeutralRef.current = v;
    setCalendarNeutral(v);
    void persistSetting("calendarNeutralTitles", v);
    // Titles are baked into the events, so already-pushed ones have to be redone.
    if (calendarPush) void clearCalendarEvents().then(() => syncAlarmsToCalendar());
  };

  // Persisted settings. Read here rather than in App's big settings pass, so the
  // feature's state, grant and toggles all live in this file.
  useEffect(() => {
    void (async () => {
      const store = await load(STORE_FILE);
      const savedPush = await store.get<boolean>("calendarPush");
      if (typeof savedPush === "boolean") setCalendarPush(savedPush);
      const savedNeutral = await store.get<boolean>("calendarNeutralTitles");
      if (typeof savedNeutral === "boolean") {
        calendarNeutralRef.current = savedNeutral;
        setCalendarNeutral(savedNeutral);
      }
      const savedAuth = await store.get<{ refreshToken: string | null; email: string | null }>("calendarAuth");
      if (savedAuth) {
        calendarRefreshRef.current = savedAuth.refreshToken;
        setCalendarAuth(savedAuth);
      }
    })();
  }, []);

  return {
    push: calendarPush,
    neutral: calendarNeutral,
    email: calendarAuth.email,
    setPushEnabled: handleCalendarPushChange,
    setNeutralTitles: handleCalendarNeutralChange,
    disconnect: handleCalendarDisconnect,
    /** Read by the alarm loop each tick: is the mirror on, and is there a grant. */
    gateRef: calendarGateRef,
    /** A push already in flight — the loop must not bank its signature on it. */
    busyRef: calendarSyncingRef,
    /** Latest syncAlarmsToCalendar, so the loop never calls a stale closure. */
    syncRef: syncCalendarRef,
  };
}
