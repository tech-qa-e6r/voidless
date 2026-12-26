// Copies Excalidraw fonts from node_modules into public/ so they are served
// same-origin. The CSP (font-src 'self') blocks Excalidraw's CDN fallback
// (esm.sh), which made font switching appear broken — glyphs stayed in the
// system fallback font. public/excalidraw/ is gitignored; this runs before
// dev/build so the copy always matches the installed package version.
import { cpSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = join(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const dest = join(root, "public/excalidraw/fonts");

rmSync(dest, { recursive: true, force: true });
cpSync(src, dest, { recursive: true });
console.log("[copy-excalidraw-assets] fonts → public/excalidraw/fonts");
