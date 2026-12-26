import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "fs";
import { resolve } from "path";
import { LICENSE_TEXTS } from "../../alt-text-editor/src/ThirdPartyLicensesModal";
import viteConfig from "../../alt-text-editor/vite.config";

// Settings → About carries the app's own licence text (SUL-1.0: whoever gets a copy gets the
// terms too), the no-warranty notice and a pointer to the source.
const appDir = resolve(__dirname, "../../alt-text-editor");

describe("About → licence texts", () => {
  it("bundles the app's own SUL-1.0 text, the repo-root LICENSE", async () => {
    const { default: text } = await LICENSE_TEXTS.app.load();
    expect(text.startsWith("Sustainable Use License")).toBe(true);
    expect(text).toContain("Version 1.0");
    expect(text).toContain("only if you do so free of charge");
    expect(text).toContain("No Liability");
  });

  it("names the same licence in both manifests", () => {
    expect(JSON.parse(readFileSync(resolve(appDir, "package.json"), "utf-8")).license).toBe("SUL-1.0");
    expect(readFileSync(resolve(appDir, "src-tauri/Cargo.toml"), "utf-8")).toMatch(/^license = "SUL-1\.0"\r?$/m);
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
