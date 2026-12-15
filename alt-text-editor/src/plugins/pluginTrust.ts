// Which vault plugins this computer runs: one turned on in Settings → Plugins, kept by
// its folder (so the vault it's in counts — the same id in another vault is another
// plugin) with the fingerprint of the code it was turned on with (PluginManager's
// pluginFingerprint: a main.js changed since — an update, a file swapped through sync —
// is off again until it's turned on again). Nothing turns a plugin on by itself.
//
// Read from the settings like any key; changed only by the backend's own commands
// (src-tauri/src/trust.rs): settings_set refuses the key, and turning one on asks in a
// native dialog first — Settings' two steps are page code, which a plugin already on
// could click through to turn on another.
// (The older id-keyed "approvedPluginCode" is dropped on load — settings.rs DEAD_KEYS.)

import { invoke } from "@tauri-apps/api/core";
import { getLang } from "../i18n";
import { load, STORE_FILE } from "../settingsStore";
import type { PluginTrust } from "./PluginManager";

const KEY = "enabledPlugins";

async function read(): Promise<Record<string, string>> {
  const raw = await (await load(STORE_FILE)).get<unknown>(KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, string] => typeof e[1] === "string"));
}

export const storePluginTrust: PluginTrust = {
  async enabledWith(folder) {
    try { return (await read())[folder] ?? null; }
    catch (e) { console.error("Plugins: couldn't read which are on:", e); return null; }
  },
  async enable(folder, fingerprint, name) {
    try { return await invoke<boolean>("plugin_trust_enable", { folder, fingerprint, name, lang: getLang() }); }
    catch (e) { console.error("Plugins: couldn't turn it on:", e); return false; }
  },
  async disable(folder) {
    await invoke("plugin_trust_disable", { folder });
  },
};
