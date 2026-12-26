// Generates THIRD_PARTY_LICENSES.txt: license texts of everything shipped inside the app —
// production npm packages (walked from package.json "dependencies") and Rust crates linked
// into the binary (normal deps for the mac + Windows release targets), plus the hand-kept
// scripts/extra-licenses.txt for what ships without a package or a license file of its own
// (copied icons, Excalidraw's notice, fonts and font-subsetting WebAssembly, the Windows
// WebView2 loader). Shown in Settings → About → Third-party licenses.
// Run: node scripts/third-party-licenses.mjs  (needs crate sources: any cargo build/fetch)
// Over-inclusion is harmless; a missing notice is not.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = path.join(appDir, "src-tauri");
const OUT = path.join(appDir, "THIRD_PARTY_LICENSES.txt");
const EXTRA = path.join(appDir, "scripts", "extra-licenses.txt");
const RUST_TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin", "x86_64-pc-windows-msvc"];
// @univerjs/presets lists the commercial Univer Pro packages as dependencies, but only
// preset-sheets-core is imported, so none of their code ends up in the bundle.
const SKIP_NPM = /^@univerjs-pro\//;
const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright)([-._].*)?$/i;

/** @type {{name: string, version: string, license: string, texts: string[]}[]} */
const entries = [];

function licenseTexts(dir, license) {
  const files = fs.readdirSync(dir).filter((f) => LICENSE_FILE.test(f) && fs.statSync(path.join(dir, f)).isFile());
  // Dual "MIT OR Apache-2.0": we take MIT, so ship its text (plus any NOTICE), not both.
  const mit = files.find((f) => /mit/i.test(f));
  const picked = /\bMIT\b/.test(license) && / OR |\//.test(license) && mit
    ? [mit, ...files.filter((f) => /notice/i.test(f))]
    : files;
  return picked.map((f) => fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n").trim());
}

// ── npm ──
function resolveDep(fromDir, name) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    const p = path.join(dir, "node_modules", name);
    if (fs.existsSync(path.join(p, "package.json"))) return fs.realpathSync(p);
    if (path.dirname(dir) === dir) return null;
  }
}
const seenNpm = new Set();
function visitNpm(real, name) {
  if (SKIP_NPM.test(name)) return;
  const pj = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
  const key = `${pj.name}@${pj.version}`;
  if (seenNpm.has(key)) return;
  seenNpm.add(key);
  let license = pj.license ?? pj.licenses;
  if (Array.isArray(license)) license = license.map((l) => l.type ?? l).join(" OR ");
  if (typeof license === "object") license = license.type;
  const texts = licenseTexts(real, license ?? "");
  // No license field but a licence file (khroma, @univerjs/telemetry): the text says it all.
  license ??= texts.length ? "see licence text" : "UNKNOWN";
  entries.push({ name: pj.name, version: pj.version, license, texts });
  // pnpm: siblings of .pnpm/<id>/node_modules/<name> are this package's own deps
  const pnpmDir = path.resolve(real, ...name.split("/").map(() => ".."), "..");
  for (const dep of Object.keys({ ...pj.dependencies, ...pj.optionalDependencies })) {
    const r = resolveDep(pnpmDir, dep) ?? resolveDep(real, dep);
    if (r) visitNpm(r, dep);
  }
}
const app = JSON.parse(fs.readFileSync(path.join(appDir, "package.json"), "utf8"));
for (const dep of Object.keys(app.dependencies ?? {})) {
  const r = resolveDep(appDir, dep);
  if (!r) throw new Error(`not installed: ${dep} (run pnpm install)`);
  visitNpm(r, dep);
}

// ── Rust ──
const cargo = (args) => execFileSync("cargo", args, { cwd: tauriDir, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "inherit"] });
const shipped = new Set();
for (const target of RUST_TARGETS) {
  for (const line of cargo(["tree", "-e", "normal", "--prefix", "none", "-f", "{p}", "--locked", "--target", target]).split("\n")) {
    const m = line.match(/^(\S+) v(\S+)/);
    if (m) shipped.add(`${m[1]}@${m[2]}`);
  }
}
// Only the release targets' packages: crates of other platforms (Android, Linux) aren't
// needed, so it also runs from the local crate cache with no download.
const meta = JSON.parse(cargo(["metadata", "--format-version", "1", "--locked", ...RUST_TARGETS.flatMap((t) => ["--filter-platform", t])]));
for (const pkg of meta.packages) {
  if (!shipped.has(`${pkg.name}@${pkg.version}`) || !pkg.source) continue; // no source = our own crate
  const license = pkg.license ?? (pkg.license_file ? "SEE LICENSE FILE" : "UNKNOWN");
  entries.push({ name: pkg.name, version: pkg.version, license, crate: true, texts: licenseTexts(path.dirname(pkg.manifest_path), license) });
}

// ── Output: crates/packages sharing an identical license text are listed together ──
const byText = new Map();
const noText = [];
for (const e of entries) {
  if (e.texts.length === 0) { noText.push(e); continue; }
  const key = e.texts.join("\n\n");
  if (!byText.has(key)) byText.set(key, []);
  byText.get(key).push(e);
}
const rule = "-".repeat(80);
// MPL-2.0 §3.2: whoever gets the binary is told where the source is (the crates are unmodified).
const source = (e) => e.crate && e.license === "MPL-2.0"
  ? ` — source: https://static.crates.io/crates/${e.name}/${e.name}-${e.version}.crate` : "";
const label = (e) => `${e.name} ${e.version} (${e.license})${source(e)}`;
let out = `Voidless includes the following third-party software.\n` +
  `Generated by scripts/third-party-licenses.mjs — do not edit by hand.\n\n`;
for (const [text, group] of [...byText].sort((a, b) => a[1][0].name.localeCompare(b[1][0].name))) {
  out += `${rule}\n${group.map(label).sort().join("\n")}\n${rule}\n\n${text}\n\n`;
}
if (noText.length) {
  out += `${rule}\nPackages that ship no license file; their license is the standard text of the\n` +
    `SPDX license named next to each one (https://spdx.org/licenses/).\n${rule}\n\n` +
    noText.map(label).sort().join("\n") + "\n";
}
out += "\n" + fs.readFileSync(EXTRA, "utf8");
fs.writeFileSync(OUT, out);
const unknown = entries.filter((e) => /UNKNOWN/.test(e.license) && e.texts.length === 0);
console.log(`${entries.length} packages (${byText.size} distinct texts, ${noText.length} without a file) → ${path.relative(appDir, OUT)}`);
if (unknown.length) console.warn("No license info:", unknown.map(label).join(", "));
