import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

// Guards for a public repo: what a fresh clone must never commit, and how pnpm is
// allowed to install.
const repo = resolve(__dirname, "../..");
// A Windows checkout (core.autocrlf) has CRLF line endings; the line regexes below expect LF.
const read = (p: string) => readFileSync(resolve(repo, p), "utf-8").replace(/\r\n/g, "\n");

describe("root .gitignore", () => {
  const rules = read(".gitignore").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));

  it("keeps secrets, keys and local tool folders out", () => {
    for (const rule of [
      ".env", ".env.*", "!.env.example", "client_secret*.json",
      "*.key", "*.pem", "*.p12", "*.pfx", "*.p8",
      "zz-*", ".claude/", "/.vscode/", "/.idea/",
    ]) expect(rules, rule).toContain(rule);
  });

  it("anchors the editor folders, so alt-text-editor/.vscode/extensions.json stays tracked", () => {
    // An unanchored `.vscode/` would exclude the whole alt-text-editor/.vscode folder, and
    // git can't re-include a file inside an excluded folder.
    expect(rules).not.toContain(".vscode/");
    expect(rules).not.toContain(".idea/");
    // The example env file comes back after `.env.*`: the negation must follow it.
    expect(rules.indexOf("!.env.example")).toBeGreaterThan(rules.indexOf(".env.*"));
  });
});

describe("pnpm settings", () => {
  const workspace = read("alt-text-editor/pnpm-workspace.yaml");
  const pkg = JSON.parse(read("alt-text-editor/package.json"));

  it("resolves only versions at least 7 days old", () => {
    const m = workspace.match(/^minimumReleaseAge:\s*(\d+)\s*$/m);
    expect(m).not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(7 * 24 * 60);
  });

  it("runs no dependency's install script", () => {
    const block = workspace.match(/^allowBuilds:\n((?:[ \t]+.*\n?)+)/m)?.[1] ?? "";
    const entries = [...block.matchAll(/^[ \t]+([^#\s][^:]*):\s*(\S+)/gm)].map((m) => [m[1], m[2]]);
    expect(entries.length).toBeGreaterThan(0);
    for (const [name, value] of entries) expect(value, name).toBe("false");
  });

  it("asks for pnpm 11+ without pinning a version pnpm would download", () => {
    // pnpm switches to (and downloads from the registry) the version named in
    // "packageManager" or devEngines.packageManager; engines.pnpm only checks.
    expect(pkg.packageManager).toBeUndefined();
    expect(pkg.devEngines?.packageManager).toBeUndefined();
    expect(pkg.engines?.pnpm).toBe(">=11");
  });
});
