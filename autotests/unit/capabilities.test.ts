import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "fs";
import { resolve } from "path";

// What page code (an approved plugin, a bug) may touch is fixed in capabilities/default.json
// and the CSP. These pin the hardening so a convenience grant doesn't quietly undo it.
const tauriDir = resolve(__dirname, "../../alt-text-editor/src-tauri");
const caps = JSON.parse(readFileSync(resolve(tauriDir, "capabilities/default.json"), "utf-8"));
const conf = JSON.parse(readFileSync(resolve(tauriDir, "tauri.conf.json"), "utf-8"));
type Entry = string | { identifier: string; allow?: { path?: string; url?: string }[] };
const perms: Entry[] = caps.permissions;
const id = (p: Entry) => (typeof p === "string" ? p : p.identifier);

describe("webview capabilities", () => {
  it("has no store plugin: settings.json only through the settings_* commands", () => {
    expect(perms.filter((p) => id(p).startsWith("store:"))).toEqual([]);
  });

  it("reads no static path: the vault is granted at runtime (vault.rs)", () => {
    expect(perms.map(id)).not.toContain("fs:default");
    const scoped = perms.filter((p) => typeof p !== "string" && id(p).startsWith("fs:allow-") && p.allow?.length);
    expect(scoped).toEqual([]);
  });

  it("can't write, remove, rename or create anything through plugin-fs", () => {
    const writes = perms.map(id).filter((p) => /^fs:(allow-)?(write|remove|rename|mkdir|create|copy|truncate)/.test(p) || /^fs:(write|create)-/.test(p));
    expect(writes).toEqual([]);
  });

  it("opens no file or folder picker: plugin-dialog makes a picked folder readable", () => {
    // dialog:default includes allow-open and allow-save. A folder picked in open() is added
    // to the fs read scope by the plugin itself (commands.rs allow_directory), so page code
    // could title one "Choose your vault again" on the home folder. The pickers the app
    // needs are Rust's (pick_vault, pick_templates_folder); ask() is a message.
    expect(perms.map(id).filter((p) => p.startsWith("dialog:"))).toEqual(["dialog:allow-message"]);
  });

  it("keeps the secrets deny list", () => {
    const scope = perms.find((p) => id(p) === "fs:scope") as { deny: { path: string }[] };
    expect(scope.deny.map((d) => d.path)).toEqual(expect.arrayContaining(["$HOME/.ssh/**", "$HOME/**/.env"]));
  });

  it("opens links only: no opener:default, whose reveal takes any path", () => {
    // opener:default carries allow-reveal-item-in-dir with no scope: page code could ask
    // whether ~/.ssh/id_ed25519 exists, or make Explorer reach an SMB host. Show in
    // Finder/Explorer is vault.rs vault_reveal, which checks the path.
    const opener = perms.filter((p) => id(p).startsWith("opener:"));
    expect(opener.map(id)).toEqual(["opener:allow-open-url"]);
    const urls = (opener[0] as { allow: { url: string }[] }).allow.map((a) => a.url);
    expect(urls.sort()).toEqual(["http://*", "https://*", "mailto:*"]);
  });

  it("page code reveals through vault_reveal, not the opener plugin", () => {
    const srcDir = resolve(tauriDir, "../src");
    const files = (readdirSync(srcDir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
    const users = files.filter((f) => /revealItemInDir/.test(readFileSync(resolve(srcDir, f), "utf-8")));
    expect(users).toEqual([]);
  });
});

describe("window", () => {
  it("takes no file drop from the OS: plugin-fs made a dropped folder readable to page code", () => {
    expect(conf.app.windows.length).toBeGreaterThan(0);
    for (const w of conf.app.windows) expect(w.dragDropEnabled, w.title).toBe(false);
  });
});

describe("plugin-fs config", () => {
  // tauri-plugin-fs 2.5.1 builds the runtime scope the vault is granted in with the OS
  // default (dot-entries matched on Windows) and applies requireLiteralLeadingDot only to the
  // static capability scope and the deny check. Set to true it wouldn't hide the vault's
  // .git on Windows, it would only stop "$HOME/**/.env" matching inside dot-folders there.
  it("leaves requireLiteralLeadingDot to the OS default (see alt-text-editor/CLAUDE.md, Reads)", () => {
    expect(conf.plugins?.fs?.requireLiteralLeadingDot).toBeUndefined();
  });
});

describe("bundle", () => {
  it("carries the copyright, but no licenseFile (the Windows installers would show an accept page)", () => {
    expect(conf.bundle.copyright).toBe("© 2026 Dmitrii M.");
    expect(conf.bundle).not.toHaveProperty("licenseFile");
  });
});

describe("CSP", () => {
  const csp: string = conf.app.security.csp;
  const directive = (name: string) => csp.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? "";

  it("shows no remote images (a beacon would carry data out)", () => {
    expect(directive("img-src").split(/\s+/)).not.toContain("https:");
  });

  it("lists exact hosts to connect to, no wildcards", () => {
    expect(directive("connect-src")).not.toMatch(/\*/);
  });

  it("lets no form submit anywhere", () => {
    expect(directive("form-action")).toBe("form-action 'none'");
  });
});
