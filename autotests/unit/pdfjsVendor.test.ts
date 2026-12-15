import { describe, it, expect } from "vitest";
import { createHash } from "crypto";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, resolve } from "path";

// The PDF reader's engine is pdf.js's official release, vendored in public/pdfjs (served at
// /pdfjs/ by the app itself): what ships is exactly the list in scripts/pdfjs-files.sha256,
// byte for byte. An update copies a new release's same set and regenerates the list
// (CLAUDE.md → "PDF reader").
const appDir = resolve(__dirname, "../../alt-text-editor");
const vendorDir = join(appDir, "public/pdfjs");
const listText = readFileSync(join(appDir, "scripts/pdfjs-files.sha256"), "utf-8").replace(/\r\n/g, "\n");

/** Every file under `dir`, relative with "/" — Finder's .DS_Store aside (git doesn't carry it). */
function filesIn(dir: string, prefix = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    if (name === ".DS_Store") return [];
    const rel = prefix + name;
    return statSync(join(dir, name)).isDirectory() ? filesIn(join(dir, name), `${rel}/`) : [rel];
  });
}

/** Path → sha256, as `shasum -a 256` prints it; "#" lines are comments. */
const listed = new Map(
  listText.split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((line) => {
    const m = /^([0-9a-f]{64}) {2}(\S.*)$/.exec(line);
    if (!m) throw new Error(`not a "<sha256>  <path>" line in pdfjs-files.sha256: ${line}`);
    return [m[2], m[1]] as const;
  }),
);
const shipped = filesIn(vendorDir).sort();

describe("vendored pdf.js (public/pdfjs)", () => {
  it("is exactly the files scripts/pdfjs-files.sha256 lists", () => {
    expect(shipped).toEqual([...listed.keys()].sort());
  });

  it("every file is the release's own, unmodified", () => {
    const changed = shipped.filter((rel) => createHash("sha256").update(readFileSync(join(vendorDir, rel))).digest("hex") !== listed.get(rel));
    expect(changed).toEqual([]);
  });

  it("leaves out PDF JavaScript, the stock viewer, its locales and source maps", () => {
    // pdf.sandbox / QuickJS would run a PDF's own scripts; the reader is ours (src/pdf).
    const unwanted = shipped.filter((rel) => /pdf\.sandbox|quickjs|(^|\/)viewer\.|^web\/|locale|\.map$/i.test(rel));
    expect(unwanted).toEqual([]);
    expect(shipped).toContain("build/pdf.mjs");
    expect(shipped).toContain("build/pdf.worker.mjs");
  });

  it("the build, the list and the licence notice name one version", () => {
    const version = /pdf\.js v(\d+\.\d+\.\d+)/.exec(listText)?.[1];
    expect(version, "the list's first line names the release").toBeTruthy();
    expect(readFileSync(join(vendorDir, "build/pdf.mjs"), "utf-8")).toContain(`pdfjsVersion = ${version}`);
    expect(readFileSync(join(appDir, "scripts/extra-licenses.txt"), "utf-8")).toContain(`pdf.js ${version} (Apache-2.0)`);
  });
});
