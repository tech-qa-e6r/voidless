// Stamps the app version automatically before a release build.
//
// Scheme: YY.MM.DD.BUILD, e.g. 26.6.19.3 (3rd build on 2026-06-19).
//
// Why this shape:
//   - YY.MM.DD is the semver core. Year is 2 digits because MSI/NSIS require major <= 255
//     ("app version major number cannot be greater than 255" otherwise). No leading zeros —
//     semver forbids them (26.06.19 is invalid → 26.6.19).
//   - The build number is semver BUILD METADATA: the stored string is `YY.MM.DD+N`, and Tauri
//     maps `+N` to the 4th MSI version field (major.minor.patch.revision), so the installer
//     version reads YY.MM.DD.N. MSI requires that field to be numeric and <= 65535, hence a
//     small per-day counter (not a git hash, which is hex and too large).
//   - The counter resets to 1 each new day and increments on every build, so multiple builds
//     in one day stay distinct and ordered. State lives in scripts/.build-number.json (gitignored,
//     i.e. per-machine local build state).
//
// Single source of truth is src-tauri/tauri.conf.json; package.json is kept in sync.
// Run via `pnpm build:app` (see package.json) — never hand-edit the version.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = join(scriptDir, "..");

const now = new Date();
const yy = String(now.getFullYear() % 100);
const mm = String(now.getMonth() + 1);
const dd = String(now.getDate());
const core = `${yy}.${mm}.${dd}`;

// Per-day build number (resets to 1 on a new day). CI runners are stateless, so the
// release workflow injects the number via BUILD_NUMBER (derived from how many releases
// already exist for today). Locally it auto-increments from a per-machine state file
// (scripts/.build-number.json, gitignored).
const statePath = join(scriptDir, ".build-number.json");
let build = Number.parseInt(process.env.BUILD_NUMBER ?? "", 10);
if (!Number.isInteger(build) || build < 1) {
  build = 1;
  try {
    if (existsSync(statePath)) {
      const state = JSON.parse(readFileSync(statePath, "utf8"));
      if (state.date === core) build = (state.build ?? 0) + 1;
    }
  } catch {
    // Corrupt/missing state — start the day over at 1.
  }
  writeFileSync(statePath, JSON.stringify({ date: core, build }) + "\n");
}
if (build > 65535) build = 65535; // MSI revision field hard cap.

const version = `${core}+${build}`;

const files = [join(root, "src-tauri", "tauri.conf.json"), join(root, "package.json")];
for (const file of files) {
  const text = readFileSync(file, "utf8");
  // Replace only the first "version": "..." (the top-level app/package version).
  const next = text.replace(/("version":\s*")[^"]*(")/, `$1${version}$2`);
  if (next === text) {
    console.warn(`stamp-version: no "version" field replaced in ${file}`);
  } else {
    writeFileSync(file, next);
  }
}

console.log(`stamp-version: ${version}  (installer: ${core}.${build})`);
