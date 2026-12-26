// Settings → Plugins: the plugin folders of the vault (.plugins). Each stays off until
// it's turned on here — a plugin runs its own code with full access to the app and the
// vault, so turning one on is a step of its own: a warning, with Cancel in focus (Enter
// doesn't turn it on) and in the spot "Turn on" was in, and "Run its code" deaf for a
// moment (confirmGuard.ts) — a double-click on "Turn on" doesn't run anything; then the
// system's own dialog shown by the backend (trust.rs) — these buttons are page code,
// which a plugin already on could press itself. The name and id are the plugin's own
// words, so they're shown as one line next to the folder the code is in.

import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { showToast } from "../toast";
import { tooSoonToConfirm } from "./confirmGuard";
import type { FoundPlugin, PluginManager } from "./PluginManager";

function stateText(p: FoundPlugin): string {
  switch (p.state) {
    case "on": return t("On");
    case "off": return t("Off — found in this vault, never turned on on this computer");
    case "changed": return t("Off — its code changed since you turned it on");
    case "failed": return t("On, but it failed to start");
    default:
      return p.problem === "main" ? t("Can't be loaded: its manifest.json points outside the plugin folder")
        : p.problem === "code" ? t("Can't be loaded: its code file can't be read")
        : t("Can't be loaded: its manifest.json can't be read");
  }
}

export function VaultPluginsSection({ pluginManager }: { pluginManager: PluginManager | null }) {
  const [plugins, setPlugins] = useState<FoundPlugin[]>(() => pluginManager?.getFoundPlugins() ?? []);
  /** The folder whose "Turn on" waits for the second press. */
  const [confirming, setConfirming] = useState<string | null>(null);
  /** When that second press was offered (performance.now()). */
  const confirmShownAtRef = useRef(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!pluginManager) return;
    const stop = pluginManager.subscribe(setPlugins);
    // A folder put into .plugins since the vault opened is listed too (off, like any new one).
    void pluginManager.discoverAndLoadPlugins();
    return stop;
  }, [pluginManager]);

  if (!pluginManager || !plugins.length) return null;

  const turnOn = async (p: FoundPlugin) => {
    if (!p.fingerprint) return;
    setBusy(true);
    try {
      if (!(await pluginManager.enablePlugin(p.folder, p.fingerprint))) {
        const now = pluginManager.getFoundPlugins().find((x) => x.folder === p.folder);
        // Still the code listed and not failed: Cancel in the system's dialog — nothing to say.
        if (now?.state === "failed") showToast(t("“{name}” failed to start", { name: p.name }), "error");
        else if (now?.fingerprint !== p.fingerprint) {
          showToast(t("“{name}” changed since the list was shown — look at it again before turning it on", { name: p.name }), "error");
        }
      }
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  };

  const turnOff = async (p: FoundPlugin) => {
    setBusy(true);
    try { await pluginManager.disablePlugin(p.folder); } finally { setBusy(false); }
  };

  return (
    <>
      <h2 className="settings-section-title">{t("Plugins in this vault")}</h2>
      <div className="settings-row-desc">
        {t("A plugin runs its own code with full access to the app and to your vault. One found in a vault stays off until you turn it on here; turned off, it stops fully after a restart.")}
      </div>
      {plugins.map((p) => (
        <div key={p.folder} className="settings-row">
          <div className="settings-row-label">
            <div className="settings-row-name">{p.name}</div>
            <div className="settings-row-desc">
              <code>{p.where}</code>{p.id !== p.name && ` · ${p.id}`}{p.version && ` · ${p.version}`}
            </div>
            <div className={`settings-row-desc${confirming === p.folder ? " settings-warn" : ""}`}>
              {confirming === p.folder
                ? t("Its code will run with full access to the app and to your vault. Turn it on only if you trust where it came from.")
                : stateText(p)}
            </div>
          </div>
          <div className="settings-row-control">
            {confirming === p.folder ? (
              <>
                {/* Cancel last, at the row's edge where "Turn on" was: the pointer that
                    pressed it is over Cancel, not over the code. */}
                <button className="settings-reset settings-reset--danger" disabled={busy}
                  onClick={() => { if (!tooSoonToConfirm(confirmShownAtRef.current, performance.now())) void turnOn(p); }}>
                  {t("Run its code")}
                </button>
                <button className="settings-reset" autoFocus onClick={() => setConfirming(null)}>{t("Cancel")}</button>
              </>
            ) : p.state === "on" || p.state === "failed" ? (
              <button className="settings-reset" disabled={busy} onClick={() => void turnOff(p)}>{t("Turn off")}</button>
            ) : p.state !== "invalid" && p.fingerprint ? (
              <button className="settings-reset" disabled={busy}
                onClick={() => { confirmShownAtRef.current = performance.now(); setConfirming(p.folder); }}>
                {t("Turn on")}
              </button>
            ) : null}
          </div>
        </div>
      ))}
    </>
  );
}
