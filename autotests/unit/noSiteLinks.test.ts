import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "fs";
import { join, relative, resolve } from "path";

// The site, voidless.app, is closed and its domain let go: whoever registers it next would
// get every click and mail an installed app sends there. So the app links nowhere on it —
// no URL, no address. Nor do the repo's own pages that took the site's place (README,
// privacy, security, the changelog, docs, workflows). (The bundle id com.voidless.app and
// mentions in comments are fine.)
const ROOT = resolve(__dirname, "../..");
const PLACES = [
  "alt-text-editor/src",
  "README.md", "PRIVACY.md", "SECURITY.md", "CONTRIBUTING.md", "CHANGELOG.md", "docs", ".github",
].map((p) => resolve(ROOT, p));
const LINK = /https?:\/\/(?:[\w-]+\.)*voidless\.app|[\w.+-]+@voidless\.app/;

function files(path: string): string[] {
  if (!statSync(path).isDirectory()) return /\.(tsx?|md|css|json|html|ya?ml)$/.test(path) ? [path] : [];
  return readdirSync(path).flatMap((name) => files(join(path, name)));
}

describe("no links to the closed site", () => {
  it("no source file or repo page has a voidless.app URL or address", () => {
    const hits = PLACES.flatMap(files).flatMap((path) =>
      readFileSync(path, "utf8").split(/\r?\n/).flatMap((line, i) =>
        LINK.test(line) ? [`${relative(ROOT, path)}:${i + 1}: ${line.trim()}`] : []));
    expect(hits).toEqual([]);
  });

  it("looks at the repo's pages too", () => {
    const seen = PLACES.flatMap(files).map((path) => relative(ROOT, path));
    expect(seen).toContain("README.md");
    expect(seen).toContain("PRIVACY.md");
    expect(seen).toContain(join(".github", "workflows", "release.yml"));
  });

  it("catches one", () => {
    expect(LINK.test("see https://voidless.app/guide")).toBe(true);
    expect(LINK.test("mailto:support@voidless.app")).toBe(true);
    expect(LINK.test("https://www.voidless.app")).toBe(true);
    expect(LINK.test('identifier: "com.voidless.app"')).toBe(false);
    expect(LINK.test("as on voidless.app/guide")).toBe(false);
  });
});
