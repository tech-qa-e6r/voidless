import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join, relative, resolve } from "path";

// @univerjs/presets depends on every Univer preset, including the closed-source
// @univerjs-pro packages (scripts/third-party-licenses.mjs skips them for that reason).
// Only the root and preset-sheets-core are open source and used; importing any other
// preset would put someone else's proprietary code into this app, and nothing else would notice.
const srcDir = resolve(__dirname, "../../alt-text-editor/src");

const ALLOWED = [
  /^@univerjs\/presets$/,
  /^@univerjs\/presets\/preset-sheets-core$/,
  /^@univerjs\/presets\/preset-sheets-core\/locales\/[A-Za-z]{2}-[A-Za-z]{2}$/,
  /^@univerjs\/presets\/lib\/styles\/preset-sheets-core\.css$/,
];

/** Module specifiers of static imports, re-exports, side-effect and dynamic imports. */
function importSpecifiers(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) out.push(m[1]);
  return out;
}

/** The imports a file must not have: another Univer preset, or a Univer Pro package. */
function forbiddenUniverImports(code: string): string[] {
  return importSpecifiers(code).filter((s) =>
    s.startsWith("@univerjs-pro/") ||
    ((s === "@univerjs/presets" || s.startsWith("@univerjs/presets/")) && !ALLOWED.some((re) => re.test(s))),
  );
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.(ts|tsx|js|jsx|mjs)$/.test(e.name) ? [p] : [];
  });
}

describe("Univer presets guard", () => {
  it("flags another preset or a Pro package, lets the sheets core through", () => {
    expect(forbiddenUniverImports(`
      import { createUniver } from "@univerjs/presets";
      import { UniverSheetsCorePreset } from '@univerjs/presets/preset-sheets-core';
      import en from "@univerjs/presets/preset-sheets-core/locales/en-US";
      import "@univerjs/presets/lib/styles/preset-sheets-core.css";
    `)).toEqual([]);
    expect(forbiddenUniverImports(`
      import { UniverSheetsAdvancedPreset } from "@univerjs/presets/preset-sheets-advanced";
      export { X } from "@univerjs/presets/preset-sheets-collaboration";
      const p = await import("@univerjs/presets/preset-sheets-pivot/locales/en-US");
      import "@univerjs/presets/lib/styles/preset-sheets-advanced.css";
      import { Pivot } from "@univerjs-pro/sheets-pivot";
    `)).toEqual([
      "@univerjs/presets/preset-sheets-advanced",
      "@univerjs/presets/preset-sheets-collaboration",
      "@univerjs/presets/preset-sheets-pivot/locales/en-US",
      "@univerjs/presets/lib/styles/preset-sheets-advanced.css",
      "@univerjs-pro/sheets-pivot",
    ]);
  });

  it("src imports only the root, preset-sheets-core and its locales/CSS", () => {
    const seen: string[] = [];
    const bad: string[] = [];
    for (const file of sourceFiles(srcDir)) {
      const code = readFileSync(file, "utf-8");
      seen.push(...importSpecifiers(code).filter((s) => s.startsWith("@univerjs/presets")));
      for (const s of forbiddenUniverImports(code)) bad.push(`${relative(srcDir, file)}: ${s}`);
    }
    // The scan itself works: the spreadsheet block's own imports are found.
    expect(seen).toContain("@univerjs/presets");
    expect(seen).toContain("@univerjs/presets/preset-sheets-core");
    expect(bad).toEqual([]);
  });
});
