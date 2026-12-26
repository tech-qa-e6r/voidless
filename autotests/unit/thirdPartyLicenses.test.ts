import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

// THIRD_PARTY_LICENSES.txt is generated (scripts/third-party-licenses.mjs) and shown in
// Settings → About. A dependency added or updated without regenerating it fails here.
const appDir = resolve(__dirname, "../../alt-text-editor");
// A Windows checkout (core.autocrlf) has CRLF line endings; the line regexes below expect LF.
const text = readFileSync(resolve(appDir, "THIRD_PARTY_LICENSES.txt"), "utf-8").replace(/\r\n/g, "\n");
const pkg = JSON.parse(readFileSync(resolve(appDir, "package.json"), "utf-8"));

describe("THIRD_PARTY_LICENSES.txt", () => {
  it("lists every production dependency at its installed version", () => {
    for (const dep of Object.keys(pkg.dependencies ?? {})) {
      const { version } = JSON.parse(readFileSync(resolve(appDir, "node_modules", dep, "package.json"), "utf-8"));
      expect(text, `${dep}@${version} missing — run: node scripts/third-party-licenses.mjs`).toContain(`\n${dep} ${version} (`);
    }
  });

  it("carries the notices for code that ships without a package", () => {
    expect(text).toContain("Lucide icons (ISC)");
    expect(text).toContain("Copyright (c) 2013-present Cole Bemis"); // Feather, MIT
    expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1");
    // Excalidraw's npm package has no license file, so its copyright line comes from extra-licenses.txt.
    expect(text).toContain("Copyright (c) 2020 Excalidraw");
    // Compiled into Excalidraw's font subsetter (WebAssembly), not npm packages of their own.
    expect(text).toContain("Bundled inside @excalidraw/excalidraw (font subsetting)");
    expect(text).toContain("Copyright (c) 2012, Andreas Lind Petersen");
    expect(text).toContain("Copyright (c) 2014 ecomfe");
    expect(text).toContain('HarfBuzz is licensed under the so-called "Old MIT" license.');
    expect(text).toContain("google/woff2 (MIT)");
    // Statically linked into the Windows exe by webview2-com-sys.
    expect(text).toContain("Microsoft WebView2 loader");
  });

  it("carries pdf.js (vendored in public/pdfjs, no package) and what its build bundles and ships", () => {
    expect(text).toMatch(/\npdf\.js \d+\.\d+\.\d+ \(Apache-2\.0\)/);
    expect(text).toContain("Copyright (c) 2013–2025 Denis Pushkarev (zloirock.ru)"); // core-js, in the legacy build
    expect(text).toContain("by the Brotli Authors");
    expect(text).toContain("Universite catholique de Louvain (UCL), Belgium"); // OpenJPEG
    expect(text).toContain("Copyright 2014 The PDFium Authors"); // JBIG2
    expect(text).toContain("Copyright (C) 1998-2007 Marti Maria"); // qcms
    expect(text).toContain("Copyright 2014 PDFium Authors. All rights reserved."); // Foxit fonts
    expect(text).toContain("with Reserved Font Name Liberation.");
    expect(text).toContain("%%Copyright: Copyright 1990-2009 Adobe Systems Incorporated."); // CMaps
    expect(text).toContain("CGATS001Compat-v2-micro.icc (CC0-1.0)");
  });

  it("labels a package with a licence file but no license field by its text, not UNKNOWN", () => {
    expect(text).toMatch(/\nkhroma \S+ \(see licence text\)\n/);
    expect(text).toMatch(/\n@univerjs\/telemetry \S+ \(see licence text\)\n/);
    expect(text).not.toContain("(UNKNOWN)");
  });

  it("includes the Rust side (Tauri itself)", () => {
    expect(text).toMatch(/\ntauri \d+\.\d+\.\d+ \(/);
  });

  it("links the source of every MPL-2.0 crate", () => {
    const mpl = text.match(/^\S+ \S+ \(MPL-2\.0\).*$/gm) ?? [];
    expect(mpl.length).toBeGreaterThan(0);
    for (const line of mpl) {
      const [name, version] = line.split(" ");
      expect(line).toContain(`source: https://static.crates.io/crates/${name}/${name}-${version}.crate`);
    }
  });
});
