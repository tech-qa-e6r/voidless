import { getVersion } from "@tauri-apps/api/app";

// Single source of truth for the app version is tauri.conf.json (the bundler reads it).
// getVersion() returns that bundled value at runtime, so the UI never hardcodes it.
//
// Versioning convention (date style): YY.MM.DD.BUILD, e.g. 26.6.19.3. Stored as semver
// `26.6.19+3` (build number is build metadata, mapped to the 4th MSI field). The date core (no
// leading zeros, 2-digit year) is MSI/updater-safe. Stamped by scripts/stamp-version.mjs.
// See CLAUDE.md → "Versioning".

/** Format the bundled semver for display: render the build-metadata "+N" as ".N" → 26.6.19.3. */
export function formatDisplayVersion(v: string): string {
  return v.replace("+", ".");
}

/** Read the bundled app version at runtime and format it for display. */
export async function getDisplayVersion(): Promise<string> {
  try {
    return formatDisplayVersion(await getVersion());
  } catch {
    return "";
  }
}
