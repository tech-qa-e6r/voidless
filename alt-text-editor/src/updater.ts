import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";

// Auto-update: checks the GitHub releases manifest (latest.json), and if a newer
// signed build exists, downloads + installs it and relaunches. The plugin verifies
// the artifact signature against the pubkey in tauri.conf.json, so a build that
// wasn't signed with our private key is rejected — no manual reinstall needed.

/** Returns an available update, or null. Never throws (offline / no release yet). */
export async function checkForUpdate(): Promise<Update | null> {
  try {
    return await check();
  } catch (e) {
    console.warn("Update check failed:", e);
    return null;
  }
}

/** Downloads + installs the update, then relaunches into the new version. */
export async function installAndRestart(update: Update): Promise<void> {
  await update.downloadAndInstall();
  await relaunch();
}
