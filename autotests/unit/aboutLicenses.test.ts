import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { LICENSE_TEXTS } from "../../alt-text-editor/src/ThirdPartyLicensesModal";
import viteConfig from "../../alt-text-editor/vite.config";

// Settings → About carries what GPL-3.0 asks of a shipped binary: the licence text,
// the no-warranty notice and a pointer to the source.
const appDir = resolve(__dirname, "../../alt-text-editor");

describe("About → licence texts", () => {
  it("bundles the app's own GPL-3.0 text, the repo-root LICENSE", async () => {
    const { default: gpl } = await LICENSE_TEXTS.app.load();
    expect(gpl).toContain("GNU GENERAL PUBLIC LICENSE");
    expect(gpl).toContain("Version 3, 29 June 2007");
    expect(gpl).toContain("15. Disclaimer of Warranty.");
  });

  it("still shows THIRD_PARTY_LICENSES.txt", async () => {
    const { default: text } = await LICENSE_TEXTS.thirdParty.load();
    expect(text.startsWith("Voidless includes the following third-party software.")).toBe(true);
  });

  it("the dev server may serve that LICENSE (a ?raw import outside fs.allow gets a 403)", async () => {
    const config = await (viteConfig as unknown as () => Promise<{ server: { fs: { allow: string[] } } }>)();
    const allow = config.server.fs.allow.map((p) => resolve(appDir, p));
    expect(allow).toContain(appDir);
    expect(allow).toContain(resolve(appDir, "../LICENSE"));
    expect(existsSync(resolve(appDir, "../LICENSE"))).toBe(true);
  });

  it("links the source code from one constant, shown only once the repo is public", () => {
    const src = readFileSync(resolve(appDir, "src/SettingsPanel.tsx"), "utf-8");
    // Either a public GitHub repo, or null while it is private (a link would 404).
    expect(src).toMatch(/const SOURCE_CODE_URL = (?:"https:\/\/github\.com\/[\w.-]+\/[\w.-]+"|null as string \| null);/);
    expect(src).toContain("{SOURCE_CODE_URL && <div");
    expect(src).toContain("openUrl(SOURCE_CODE_URL)");
  });
});
