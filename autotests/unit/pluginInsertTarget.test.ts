import { describe, it, expect, vi } from "vitest";
import type { EditorView } from "codemirror";

// A plugin's main.js comes off disk: readTextFile hands out its manifest and code.
const files = new Map<string, string>();
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  readDir: async () => [{ name: "p", isDirectory: true }],
  readTextFile: async (path: string) => files.get(path) ?? "",
}));
// The block renderers pull in Excalidraw and Univer — not what's tested here.
vi.mock("../../alt-text-editor/src/plugins/excalidraw", () => ({ renderExcalidraw: () => {} }));
vi.mock("../../alt-text-editor/src/plugins/univer", () => ({ renderUniver: () => {} }));

const { PluginManager, pluginFingerprint } = await import("../../alt-text-editor/src/plugins/PluginManager");

/** Every plugin turned on, with the code it has now (nothing runs unless it's on). */
const trustAll = {
  enabledWith: async (folder: string) => pluginFingerprint(files.get(`${folder}/manifest.json`) ?? "", files.get(`${folder}/main.js`) ?? ""),
  enable: async () => {},
  disable: async () => {},
};

/** An editor that records what was dispatched into it. */
const fakeView = (text = "hidden note") => {
  const dispatched: unknown[] = [];
  const view = {
    state: { selection: { main: { from: 0, to: 0 } }, doc: { toString: () => text } },
    dispatch: (tr: unknown) => dispatched.push(tr),
  } as unknown as EditorView;
  return { view, dispatched };
};

describe("PluginManager — inserts go into the note on screen", () => {
  it("Insert Excalidraw / Univer: not into the active pane's note hidden under a board", () => {
    const hidden = fakeView();
    const pm = new PluginManager(() => hidden.view, undefined, undefined, () => null);
    for (const c of pm.getCommands()) c.callback();
    expect(hidden.dispatched).toEqual([]);
  });
  it("…but into the one the insert target names (a kanban card's)", () => {
    const hidden = fakeView();
    const card = fakeView();
    const pm = new PluginManager(() => hidden.view, undefined, undefined, () => card.view);
    pm.getCommands().find((c) => c.id === "insert-excalidraw")!.callback();
    expect(hidden.dispatched).toEqual([]);
    expect(card.dispatched).toHaveLength(1);
    // On lines of its own above the card's text, a blank line between (blockInsert.ts).
    expect(card.dispatched[0]).toEqual({ changes: { from: 0, to: 0, insert: "```excalidraw\n\n```\n\n" }, selection: { anchor: 19 } });
  });
  it("a plugin's api.editor.insertText: the same", async () => {
    files.set("/v/.plugins/p/manifest.json", JSON.stringify({ id: "p", name: "P", main: "main.js" }));
    files.set("/v/.plugins/p/main.js", `api.addCommand({ id: "hi", name: "Hi", callback: () => api.editor.insertText("hi") });`);
    const hidden = fakeView();
    const pm = new PluginManager(() => hidden.view, undefined, trustAll, () => null);
    pm.setVaultPath("/v");
    await pm.discoverAndLoadPlugins();
    pm.getCommands().find((c) => c.id === "hi")!.callback();
    expect(hidden.dispatched).toEqual([]);
  });
  it("api.editor.getValue reads the note insertText writes — insertText(f(getValue())) stays in one note", async () => {
    files.set("/v/.plugins/p/manifest.json", JSON.stringify({ id: "p", name: "P", main: "main.js" }));
    files.set("/v/.plugins/p/main.js", `api.addCommand({ id: "up", name: "Up", callback: () => api.editor.insertText(api.editor.getValue().toUpperCase()) });`);
    const hidden = fakeView("hidden note");
    const card = fakeView("card note");
    // The lookup that only reads says nothing (no "Open a note first" for a read).
    const asked: (boolean | undefined)[] = [];
    const pm = new PluginManager(() => hidden.view, undefined, trustAll, (quiet) => { asked.push(quiet); return card.view; });
    pm.setVaultPath("/v");
    await pm.discoverAndLoadPlugins();
    pm.getCommands().find((c) => c.id === "up")!.callback();
    expect(hidden.dispatched).toEqual([]);
    expect(card.dispatched).toEqual([{ changes: { from: 0, to: 0, insert: "CARD NOTE" }, selection: { anchor: 9 } }]);
    expect(asked).toEqual([true, undefined]);
  });
  it("…and nothing on screen: getValue is empty, not the hidden note's text", async () => {
    files.set("/v/.plugins/p/main.js", `api.addCommand({ id: "get", name: "Get", callback: () => { globalThis.__got = api.editor.getValue(); } });`);
    const hidden = fakeView("hidden note");
    const pm = new PluginManager(() => hidden.view, undefined, trustAll, () => null);
    pm.setVaultPath("/v");
    await pm.discoverAndLoadPlugins();
    pm.getCommands().find((c) => c.id === "get")!.callback();
    expect((globalThis as { __got?: string }).__got).toBe("");
  });
});
