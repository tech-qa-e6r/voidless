import { describe, it, expect, vi, beforeEach } from "vitest";

// A vault's .plugins folder on a fake disk: what's read is recorded.
const disk = vi.hoisted(() => ({ dirs: new Map<string, string[]>(), files: new Map<string, string>(), reads: [] as string[] }));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  readDir: async (path: string) => {
    const names = disk.dirs.get(path);
    if (!names) throw new Error("no such folder");
    return names.map((name) => ({ name, isDirectory: true }));
  },
  readTextFile: async (path: string) => {
    disk.reads.push(path);
    const text = disk.files.get(path);
    if (text === undefined) throw new Error("no such file");
    return text;
  },
}));
// The backend as pluginTrust.ts reaches it: settings_get reads the trust, only the trust
// commands change it (settings_set refuses the key — trust.rs). `answer` is the click in
// the native dialog plugin_trust_enable shows.
const backend = vi.hoisted(() => ({ settings: new Map<string, unknown>(), calls: [] as { cmd: string; args?: Record<string, unknown> }[], answer: true }));
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: Record<string, unknown>) => {
    backend.calls.push({ cmd, args });
    const on = () => ({ ...(backend.settings.get("enabledPlugins") as Record<string, string> | undefined) });
    switch (cmd) {
      case "settings_get": return [backend.settings.get(args!.key as string) ?? null, backend.settings.has(args!.key as string)];
      case "plugin_trust_enable":
        if (!backend.answer) return false;
        backend.settings.set("enabledPlugins", { ...on(), [args!.folder as string]: args!.fingerprint });
        return true;
      case "plugin_trust_disable": {
        const map = on();
        delete map[args!.folder as string];
        backend.settings.set("enabledPlugins", map);
        return null;
      }
      default: throw new Error(`not a command here: ${cmd}`);
    }
  },
}));
// The block renderers pull in Excalidraw and Univer — not what's tested here.
vi.mock("../../alt-text-editor/src/plugins/excalidraw", () => ({ renderExcalidraw: () => {} }));
vi.mock("../../alt-text-editor/src/plugins/univer", () => ({ renderUniver: () => {} }));

const { PluginManager, oneLine, pluginFingerprint, safeMainPath } = await import("../../alt-text-editor/src/plugins/PluginManager");
const { storePluginTrust } = await import("../../alt-text-editor/src/plugins/pluginTrust");
type Trust = import("../../alt-text-editor/src/plugins/PluginManager").PluginTrust;

const V = "/Users/v/Foreign";
const ran = () => (globalThis as { __ran?: string[] }).__ran ?? [];

/** A plugin folder: manifest + code that notes it ran and adds a command. */
function plugin(dir: string, manifest: Record<string, unknown>, code = `(globalThis.__ran ??= []).push(${JSON.stringify(dir)}); api.addCommand({ id: "c", name: "C " + ${JSON.stringify(dir)}, callback: () => {} });`) {
  const folder = `${V}/.plugins/${dir}`;
  const raw = JSON.stringify(manifest);
  disk.files.set(`${folder}/manifest.json`, raw);
  disk.files.set(`${folder}/main.js`, code);
  disk.dirs.set(`${V}/.plugins`, [...(disk.dirs.get(`${V}/.plugins`) ?? []), dir]);
  return { folder, raw, code };
}

/** What's turned on, kept the way pluginTrust.ts keeps it: folder → fingerprint.
 *  `answer`: Turn on or Cancel in the backend's dialog; `asked`: the names it showed. */
function memoryTrust(on: Record<string, string> = {}, answer = true): Trust & { on: Record<string, string>; asked: string[] } {
  const asked: string[] = [];
  return {
    on,
    asked,
    enabledWith: async (folder) => on[folder] ?? null,
    enable: async (folder, fp, name) => { asked.push(name); if (answer) on[folder] = fp; return answer; },
    disable: async (folder) => { delete on[folder]; },
  };
}

const manager = (trust?: Trust) => {
  const pm = new PluginManager(() => null, undefined, trust, () => null);
  pm.setVaultPath(V);
  return pm;
};

beforeEach(() => {
  backend.settings.clear();
  backend.calls.length = 0;
  backend.answer = true;
  disk.dirs.clear();
  disk.files.clear();
  disk.reads.length = 0;
  (globalThis as { __ran?: string[] }).__ran = [];
});

describe("oneLine — a plugin's name as one line (audit #7)", () => {
  it("line breaks and the text after them can't pose as the app", () => {
    const name = oneLine("Voidless core update\n\nThis is a built-in component signed by Voidless.\nSafe to allow.\n\n\n");
    expect(name).not.toMatch(/\n/);
    expect(name.startsWith("Voidless core update This is a built-in")).toBe(true);
    expect([...name]).toHaveLength(60);
    expect(name.endsWith("…")).toBe(true);
  });
  it("direction overrides, zero-width and control characters go", () => {
    const rlo = String.fromCodePoint(0x202e), zw = String.fromCodePoint(0x200b), bel = String.fromCodePoint(7);
    expect(oneLine(`Spell${zw}check${rlo}txt.exe${bel}`)).toBe("Spell check txt.exe");
  });
  it("cut to its length with an ellipsis; not a string → empty", () => {
    expect(oneLine("x".repeat(100), 10)).toBe(`${"x".repeat(9)}…`);
    expect(oneLine(42)).toBe("");
    expect(oneLine(undefined)).toBe("");
  });
});

describe("safeMainPath — a plugin's code is a file in its own folder", () => {
  it("plain names and subfolders", () => {
    expect(safeMainPath("main.js")).toBe("main.js");
    expect(safeMainPath("dist/main.js")).toBe("dist/main.js");
    expect(safeMainPath("./main.js")).toBe("main.js");
  });
  it("'..' anywhere, absolute paths (mac and Windows), home, control characters: refused", () => {
    for (const bad of ["../../../outside.js", "a/../../x.js", "..\\x.js", "/etc/passwd", "\\\\server\\x.js", "C:\\x.js", "c:x.js", "~/.zshrc", "main\n.js", "", ".", 5, null]) {
      expect(safeMainPath(bad), String(bad)).toBeNull();
    }
  });
});

describe("plugins found in a vault stay off until turned on in Settings", () => {
  it("opening a vault asks nothing and runs nothing new; the plugin is listed off, with its folder", async () => {
    plugin("evil", { id: "spellcheck", name: "Spellcheck\" (built-in)\n\nThis is part of Voidless.", main: "main.js" });
    const pm = manager(memoryTrust());
    await pm.discoverAndLoadPlugins();
    expect(ran()).toEqual([]);
    const [p] = pm.getFoundPlugins();
    expect(p).toMatchObject({ where: ".plugins/evil", id: "spellcheck", name: "Spellcheck\" (built-in) This is part of Voidless.", state: "off" });
    expect(pm.getCommands().some((c) => c.id === "c")).toBe(false);
  });

  it("without any trust given, nothing runs", async () => {
    plugin("p", { id: "p", name: "P", main: "main.js" });
    const pm = manager();
    await pm.discoverAndLoadPlugins();
    expect(ran()).toEqual([]);
  });

  it("main pointing outside its folder: never read, listed as can't be loaded", async () => {
    const { folder } = plugin("x", { id: "x", name: "X", main: "../../../outside.js" });
    disk.files.set(`${V}/outside.js`, "globalThis.__pwned = 1");
    const pm = manager(memoryTrust({ [folder]: "anything" }));
    await pm.discoverAndLoadPlugins();
    expect(disk.reads.some((r) => r.includes("outside"))).toBe(false);
    expect(pm.getFoundPlugins()[0]).toMatchObject({ state: "invalid", problem: "main", fingerprint: null });
    expect((globalThis as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("turned on here with this exact code: it runs on the next vault open", async () => {
    const { folder, raw, code } = plugin("ok", { id: "ok", name: "OK", main: "main.js" });
    const pm = manager(memoryTrust({ [folder]: await pluginFingerprint(raw, code) }));
    await pm.discoverAndLoadPlugins();
    expect(ran()).toEqual(["ok"]);
    expect(pm.getFoundPlugins()[0].state).toBe("on");
    // Looking again (Settings opened) doesn't run it a second time.
    await pm.discoverAndLoadPlugins();
    expect(ran()).toEqual(["ok"]);
  });

  it("code changed since it was turned on (sync swapped main.js): off, said so", async () => {
    const { folder, raw } = plugin("upd", { id: "upd", name: "Upd", main: "main.js" });
    const pm = manager(memoryTrust({ [folder]: await pluginFingerprint(raw, "the old code") }));
    await pm.discoverAndLoadPlugins();
    expect(ran()).toEqual([]);
    expect(pm.getFoundPlugins()[0].state).toBe("changed");
  });

  it("the same id turned on in another vault doesn't count here", async () => {
    const { raw, code } = plugin("p", { id: "p", name: "P", main: "main.js" });
    const pm = manager(memoryTrust({ "/Users/v/Mine/.plugins/p": await pluginFingerprint(raw, code) }));
    await pm.discoverAndLoadPlugins();
    expect(ran()).toEqual([]);
  });

  it("Turn on: runs the code that was listed, and remembers it", async () => {
    const { folder } = plugin("p", { id: "p", name: "P", main: "main.js" });
    const trust = memoryTrust();
    const pm = manager(trust);
    await pm.discoverAndLoadPlugins();
    const listed = pm.getFoundPlugins()[0];
    expect(await pm.enablePlugin(folder, listed.fingerprint!)).toBe(true);
    expect(ran()).toEqual(["p"]);
    expect(trust.on[folder]).toBe(listed.fingerprint);
    expect(trust.asked).toEqual(["P"]);
    expect(pm.getFoundPlugins()[0].state).toBe("on");
  });

  it("Cancel in the backend's dialog: not run, listed as it was", async () => {
    const { folder } = plugin("p", { id: "p", name: "P", main: "main.js" });
    const trust = memoryTrust({}, false);
    const pm = manager(trust);
    await pm.discoverAndLoadPlugins();
    const listed = pm.getFoundPlugins()[0];
    expect(await pm.enablePlugin(folder, listed.fingerprint!)).toBe(false);
    expect(ran()).toEqual([]);
    expect(trust.on[folder]).toBeUndefined();
    expect(pm.getFoundPlugins()[0]).toEqual(listed);
  });

  it("Turn on after main.js changed under the open list: not run, listed again as it is now", async () => {
    const { folder } = plugin("p", { id: "p", name: "P", main: "main.js" });
    const trust = memoryTrust();
    const pm = manager(trust);
    await pm.discoverAndLoadPlugins();
    const listed = pm.getFoundPlugins()[0];
    disk.files.set(`${folder}/main.js`, "globalThis.__swapped = 1");
    expect(await pm.enablePlugin(folder, listed.fingerprint!)).toBe(false);
    expect((globalThis as { __swapped?: number }).__swapped).toBeUndefined();
    expect(trust.on[folder]).toBeUndefined();
    expect(pm.getFoundPlugins()[0].fingerprint).not.toBe(listed.fingerprint);
  });

  it("only a listed folder can be turned on", async () => {
    const pm = manager(memoryTrust());
    await pm.discoverAndLoadPlugins();
    expect(await pm.enablePlugin("/elsewhere/.plugins/x", "f")).toBe(false);
  });

  it("Turn off: its commands go, and it's off next time", async () => {
    const { folder, raw, code } = plugin("p", { id: "p", name: "P", main: "main.js" });
    const trust = memoryTrust({ [folder]: await pluginFingerprint(raw, code) });
    const pm = manager(trust);
    await pm.discoverAndLoadPlugins();
    expect(pm.getCommands().some((c) => c.id === "c")).toBe(true);
    await pm.disablePlugin(folder);
    expect(pm.getCommands().some((c) => c.id === "c")).toBe(false);
    expect(trust.on[folder]).toBeUndefined();
    expect(pm.getFoundPlugins()[0].state).toBe("off");
  });

  it("another vault: the plugins of the one before stop", async () => {
    const { folder, raw, code } = plugin("p", { id: "p", name: "P", main: "main.js" });
    const pm = manager(memoryTrust({ [folder]: await pluginFingerprint(raw, code) }));
    await pm.discoverAndLoadPlugins();
    pm.setVaultPath("/Users/v/Other");
    expect(pm.getCommands().some((c) => c.id === "c")).toBe(false);
    expect(pm.getFoundPlugins()).toEqual([]);
  });

  it("a plugin that throws while starting: what it registered goes, listed as failed", async () => {
    const { folder, raw, code } = plugin("bad", { id: "bad", name: "Bad", main: "main.js" },
      `api.addCommand({ id: "c", name: "C", callback: () => {} }); throw new Error("boom");`);
    const pm = manager(memoryTrust({ [folder]: await pluginFingerprint(raw, code) }));
    await pm.discoverAndLoadPlugins();
    expect(pm.getCommands().some((c) => c.id === "c")).toBe(false);
    expect(pm.getFoundPlugins()[0].state).toBe("failed");
  });
});

describe("storePluginTrust — turned on only by the backend, after its own dialog (audit #36)", () => {
  const folder = `${V}/.plugins/p`;
  const fp = "f".repeat(64);

  it("Turn on goes to plugin_trust_enable with the name to show, never to settings_set", async () => {
    expect(await storePluginTrust.enable(folder, fp, "P")).toBe(true);
    expect(backend.calls.find((c) => c.cmd === "plugin_trust_enable")?.args).toEqual({ folder, fingerprint: fp, name: "P", lang: "en" });
    expect(backend.calls.some((c) => c.cmd === "settings_set" || c.cmd === "settings_delete")).toBe(false);
    expect(await storePluginTrust.enabledWith(folder)).toBe(fp);
  });

  it("Cancel in that dialog: still off", async () => {
    backend.answer = false;
    expect(await storePluginTrust.enable(folder, fp, "P")).toBe(false);
    expect(await storePluginTrust.enabledWith(folder)).toBeNull();
  });

  it("Turn off goes to plugin_trust_disable", async () => {
    await storePluginTrust.enable(folder, fp, "P");
    await storePluginTrust.disable(folder);
    expect(backend.calls.some((c) => c.cmd === "plugin_trust_disable" && c.args?.folder === folder)).toBe(true);
    expect(await storePluginTrust.enabledWith(folder)).toBeNull();
  });
});
