import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, resolve } from "path";

// Pictures nobody references still ship: whatsNewShots.ts bundles every file in
// src/demo/guide, and a public repo carries all of them.
const repo = resolve(__dirname, "../..");
const src = join(repo, "alt-text-editor/src");

function textFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return textFiles(p);
    return /\.(tsx?|css|md|html)$/.test(name) ? [p] : [];
  });
}

describe("unused assets", () => {
  it("every guide screenshot is shown by What's new or the README", () => {
    const users = [
      join(src, "demo/whats_new.md"),
      join(src, "demo/whats_new.ru.md"),
      join(repo, "README.md"),
    ].map((p) => readFileSync(p, "utf-8")).join("\n");
    const orphans = readdirSync(join(src, "demo/guide"))
      .filter((name) => name.endsWith(".webp") && !users.includes(name));
    expect(orphans).toEqual([]);
  });

  it("every file in src/assets is used by the app", () => {
    const code = textFiles(src).map((p) => readFileSync(p, "utf-8")).join("\n");
    const unused = readdirSync(join(src, "assets"))
      .filter((name) => !name.startsWith(".") && !code.includes(name)); // not .DS_Store
    expect(unused).toEqual([]);
  });
});
