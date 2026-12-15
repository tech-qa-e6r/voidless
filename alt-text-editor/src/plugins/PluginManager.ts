import { readDir, readTextFile } from "@tauri-apps/plugin-fs";
import { Command, PluginAPI, PluginInstance, PluginManifest } from "./types";
import { EditorView } from "codemirror";

import { renderExcalidraw } from "./excalidraw";
import { renderUniver } from "./univer";
import { rebuildBlocksEffect } from "./markdownBlocks";
import { t } from "../i18n";
import { isHidden, oneLine } from "../oneLine";
import { planBlockInsert } from "../blockInsert";

type BlockRenderer = (source: string, el: HTMLElement, onSave?: (s: string) => void) => void;

/** The block kinds the app draws itself — back when a plugin that took one over is off. */
const BUILTIN_RENDERERS: Record<string, BlockRenderer> = { excalidraw: renderExcalidraw, univer: renderUniver };

/** Which plugin code runs. A plugin runs arbitrary JS with full app/Tauri access, so it
 *  runs only once turned on here (Settings → Plugins) — for its folder, with its exact
 *  code: the vault syncs, so main.js can change under a plugin turned on long ago.
 *  The fingerprint is pluginFingerprint (SHA-256 of manifest + code). */
export interface PluginTrust {
  /** The fingerprint the plugin in `folder` was turned on with here, or null. */
  enabledWith(folder: string): Promise<string | null>;
  /** Turn it on — after asking, outside the page, about `name` (pluginTrust.ts). True
   *  when it's on; false for Cancel. */
  enable(folder: string, fingerprint: string, name: string): Promise<boolean>;
  disable(folder: string): Promise<void>;
}

/** Nothing is on — where no trust is given (tests that don't load plugins). */
const nothingOn: PluginTrust = { enabledWith: async () => null, enable: async () => false, disable: async () => {} };

/** on: running. off: never turned on here. changed: turned on here, but its code changed
 *  since. failed: turned on, but it threw while starting. invalid: can't be loaded. */
export type FoundPluginState = "on" | "off" | "changed" | "failed" | "invalid";
/** Why a plugin can't be loaded: its manifest.json, its `main` (outside its folder), its code file. */
export type PluginProblem = "manifest" | "main" | "code";

/** A plugin folder in the vault, as Settings → Plugins lists it. */
export interface FoundPlugin {
  /** Its folder, absolute — what it's turned on by. */
  folder: string;
  /** The folder inside the vault (".plugins/x"), shown under the name. */
  where: string;
  /** From its manifest, one line and cut short: the plugin writes these about itself. */
  name: string;
  id: string;
  version: string;
  /** Of its manifest and code as read; null when they can't be read. */
  fingerprint: string | null;
  state: FoundPluginState;
  problem?: PluginProblem;
}

/** Text a plugin wrote about itself (its name, its id) is shown through oneLine — one
 *  line, nothing invisible, cut short. Kept here too for those who import it from here. */
export { oneLine };

/** manifest.main as a path inside the plugin's folder, or null: no "..", no absolute
 *  path (/…, \…, C:…, ~…), no control or invisible characters. */
export function safeMainPath(main: unknown): string | null {
  if (typeof main !== "string" || main.includes("..") || [...main].some(isHidden)) return null;
  if (/^[\\/~]/.test(main) || /^[a-zA-Z]:/.test(main)) return null;
  const path = main.split(/[\\/]/).filter((p) => p && p !== ".").join("/");
  return path || null;
}

/** What a running plugin put into the app — taken out again when it's turned off. */
interface Registered { commands: string[]; langs: string[]; callbacks: ((files: string[]) => void)[] }

export class PluginManager {
  /** Running plugins, by folder. */
  private plugins: Map<string, PluginInstance & { registered: Registered }> = new Map();
  private commands: Map<string, Command> = new Map();
  private blockRenderers: Map<string, BlockRenderer> = new Map();
  private vaultPath: string | null = null;
  private onCommandsChange: (commands: Command[]) => void = () => {};
  private getEditorView: () => EditorView | null;
  // Where an insert goes: the note on screen (App's insert target, which says why when
  // there's none, unless `quiet`) — the active pane's note may be hidden under a board, or
  // no note open. A plugin's getValue reads that note too (quietly — it's a read), so
  // insertText(f(getValue())) doesn't write one note's text into another.
  private getInsertView: (quiet?: boolean) => EditorView | null;
  private vaultChangeCallbacks: ((files: string[]) => void)[] = [];
  private trust: PluginTrust = nothingOn;
  /** The vault's plugin folders, as last looked at. */
  private found: Map<string, FoundPlugin> = new Map();
  private listeners = new Set<(plugins: FoundPlugin[]) => void>();
  /** Looks and turnings on/off, one after another — two at once started a plugin twice. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    getEditorView: () => EditorView | null,
    onCommandsChange?: (commands: Command[]) => void,
    trust?: PluginTrust,
    getInsertView: (quiet?: boolean) => EditorView | null = getEditorView,
  ) {
    this.getEditorView = getEditorView;
    this.getInsertView = getInsertView;
    if (onCommandsChange) {
      this.onCommandsChange = onCommandsChange;
    }
    if (trust) {
      this.trust = trust;
    }

    this.registerBuiltins();
    this.onCommandsChange(this.getCommands());
  }

  // Builtin block renderers + commands, on construction.
  private registerBuiltins() {
    for (const [lang, render] of Object.entries(BUILTIN_RENDERERS)) this.blockRenderers.set(lang, render);

    const insertSample = (sample: string) => {
      const view = this.getInsertView();
      if (!view) return;
      const { from, to } = view.state.selection.main;
      // On lines of its own, one blank line from the text around it (blockInsert.ts) — a
      // fixed "\n…\n" left two on each side of an empty line between paragraphs.
      const plan = planBlockInsert(view.state.doc.toString(), from, to, sample);
      view.dispatch({
        changes: { from: plan.from, to: plan.to, insert: plan.insert },
        selection: { anchor: plan.after },
      });
    };

    this.commands.set("builtin:insert-excalidraw", {
      id: "insert-excalidraw",
      name: t("Insert Excalidraw Drawing"),
      callback: () => insertSample("```excalidraw\n\n```"),
    });
    this.commands.set("builtin:insert-univer", {
      id: "insert-univer",
      name: t("Insert Univer Sheet"),
      callback: () => insertSample("```univer\n\n```"),
    });
  }

  notifyVaultChange(files: string[]) {
    this.vaultChangeCallbacks.forEach(cb => cb(files));
  }

  /** Another vault: the plugins of the one before stop (what they put into the app goes). */
  setVaultPath(path: string) {
    if (path === this.vaultPath) return;
    this.vaultPath = path;
    for (const folder of [...this.plugins.keys()]) this.unload(folder);
    this.found.clear();
    this.emit();
  }

  getCommands(): Command[] {
    return Array.from(this.commands.values());
  }

  getBlockRenderers() {
    return this.blockRenderers;
  }

  getPlugins(): PluginManifest[] {
    return Array.from(this.plugins.values()).map((p) => p.manifest);
  }

  getBlockRendererLangs(): string[] {
    return Array.from(this.blockRenderers.keys());
  }

  /** The vault's plugin folders, in the order they were found. */
  getFoundPlugins(): FoundPlugin[] {
    return [...this.found.values()];
  }

  /** Told the list now and on every change; the returned function stops it. */
  subscribe(listener: (plugins: FoundPlugin[]) => void): () => void {
    this.listeners.add(listener);
    listener(this.getFoundPlugins());
    return () => { this.listeners.delete(listener); };
  }

  private emit() {
    const list = this.getFoundPlugins();
    for (const l of this.listeners) l(list);
  }

  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job);
    this.queue = run.catch(() => {});
    return run;
  }

  /** Looks into the vault's .plugins: every folder is listed for Settings → Plugins, and
   *  one turned on here with this exact code starts (if it isn't running yet). Nothing
   *  asks — a plugin found in a vault stays off until it's turned on in Settings. */
  discoverAndLoadPlugins(): Promise<void> {
    return this.enqueue(async () => {
      const vault = this.vaultPath;
      if (!vault) return;
      const pluginsDir = `${vault}/.plugins`;
      let entries: { name: string; isDirectory: boolean }[] = [];
      try { entries = await readDir(pluginsDir); } catch { /* no .plugins folder */ }
      const next = new Map<string, FoundPlugin>();
      for (const entry of entries) {
        if (this.vaultPath !== vault) return; // switched meanwhile: that vault's look is its own
        if (!entry.isDirectory) continue;
        const folder = `${pluginsDir}/${entry.name}`;
        const listed = this.found.get(folder);
        // Running: left as it is (its code is in memory already).
        if (this.plugins.has(folder) && listed) { next.set(folder, listed); continue; }
        const read = await this.readPlugin(folder, entry.name);
        let info = read.info;
        if (read.code && info.fingerprint) {
          const enabledWith = await this.trust.enabledWith(folder);
          if (this.vaultPath !== vault) return;
          if (enabledWith === info.fingerprint) info = { ...info, state: this.start(folder, read.code.manifest, read.code.main) ? "on" : "failed" };
          else if (enabledWith) info = { ...info, state: "changed" };
        }
        next.set(folder, info);
      }
      if (this.vaultPath !== vault) return;
      // One running whose folder went stays listed — it can still be turned off.
      for (const [folder, listed] of this.found) if (this.plugins.has(folder) && !next.has(folder)) next.set(folder, listed);
      this.found = next;
      this.emit();
    });
  }

  /** Settings → Plugins → Turn on: the plugin in `folder` runs from now on — if its code
   *  is still the code that was listed (`fingerprint`) and the trust's own question is
   *  answered yes (a Cancel leaves it listed as it was). True when it runs. */
  enablePlugin(folder: string, fingerprint: string): Promise<boolean> {
    return this.enqueue(async () => {
      const listed = this.found.get(folder);
      if (!listed) return false;
      if (this.plugins.has(folder)) return true;
      const read = await this.readPlugin(folder, folder.slice(folder.lastIndexOf("/") + 1));
      // Another vault opened meanwhile (the list was cleared): not this one's to start.
      if (!this.found.has(folder)) return false;
      // Changed since it was listed: listed again as it is now — not run unseen.
      if (!read.code || read.info.fingerprint !== fingerprint) {
        this.found.set(folder, read.info);
        this.emit();
        return false;
      }
      if (!(await this.trust.enable(folder, fingerprint, read.info.name))) return false;
      const ok = this.start(folder, read.code.manifest, read.code.main);
      this.found.set(folder, { ...read.info, state: ok ? "on" : "failed" });
      this.emit();
      return ok;
    });
  }

  /** Settings → Plugins → Turn off: no longer run here; its commands and blocks go now
   *  (what its code did besides stays until the app restarts). */
  disablePlugin(folder: string): Promise<void> {
    return this.enqueue(async () => {
      await this.trust.disable(folder);
      this.unload(folder);
      const listed = this.found.get(folder);
      if (listed && listed.state !== "invalid") this.found.set(folder, { ...listed, state: "off" });
      this.emit();
    });
  }

  /** The plugin's manifest and code, read and checked; how it's listed when not running. */
  private async readPlugin(folder: string, dirName: string): Promise<{ info: FoundPlugin; code?: { manifest: PluginManifest; main: string } }> {
    const where = `.plugins/${oneLine(dirName, 60)}`;
    const info = (manifest: Partial<PluginManifest> | null, fingerprint: string | null, problem?: PluginProblem): FoundPlugin => {
      const id = oneLine(manifest?.id) || oneLine(dirName);
      return {
        folder, where, id, name: oneLine(manifest?.name) || id, version: oneLine(manifest?.version, 20),
        fingerprint, state: problem ? "invalid" : "off", ...(problem ? { problem } : {}),
      };
    };
    let manifestRaw: string;
    let manifest: PluginManifest;
    try {
      manifestRaw = await readTextFile(`${folder}/manifest.json`);
      const parsed: unknown = JSON.parse(manifestRaw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      manifest = parsed as PluginManifest;
    } catch {
      return { info: info(null, null, "manifest") };
    }
    // Its code is a file in its own folder: "../" or an absolute path read anything.
    const mainPath = safeMainPath(manifest.main);
    if (!mainPath) return { info: info(manifest, null, "main") };
    let main: string;
    try { main = await readTextFile(`${folder}/${mainPath}`); }
    catch { return { info: info(manifest, null, "code") }; }
    return { info: info(manifest, await pluginFingerprint(manifestRaw, main)), code: { manifest, main } };
  }

  /** Runs a plugin's code; false when it threw. */
  private start(folder: string, manifest: PluginManifest, mainCode: string): boolean {
    const registered: Registered = { commands: [], langs: [], callbacks: [] };
    const api: PluginAPI = {
      addCommand: (command: Command) => {
        const key = `${folder}\0${command.id}`;
        this.commands.set(key, command);
        registered.commands.push(key);
        this.onCommandsChange(this.getCommands());
      },
      onVaultChange: (callback) => {
        this.vaultChangeCallbacks.push(callback);
        registered.callbacks.push(callback);
      },
      registerMarkdownBlock: (lang: string, renderer: BlockRenderer) => {
        this.blockRenderers.set(lang, renderer);
        registered.langs.push(lang);
        // Re-scan the doc so the new renderer takes effect now — via a no-op effect,
        // not a full-document replace (which fired autosave, dirtied undo history and
        // could jump the cursor).
        this.getEditorView()?.dispatch({ effects: rebuildBlocksEffect.of(null) });
      },
      editor: {
        insertText: (text: string) => {
          const view = this.getInsertView();
          if (view) {
            const { from, to } = view.state.selection.main;
            view.dispatch({
              changes: { from, to, insert: text },
              selection: { anchor: from + text.length }
            });
          }
        },
        getValue: () => {
          const view = this.getInsertView(true);
          return view ? view.state.doc.toString() : "";
        }
      }
    };

    // Kept before it runs: what it registers before throwing is taken out with it.
    const module = { exports: {} };
    this.plugins.set(folder, { manifest, module, exports: module.exports, registered });
    try {
      const func = new Function("module", "exports", "api", mainCode);
      func(module, module.exports, api);
      return true;
    } catch (e) {
      console.error(`Failed to start plugin at ${folder}:`, e);
      this.unload(folder);
      return false;
    }
  }

  /** Takes out what a plugin put into the app: its commands, blocks, vault listeners. */
  private unload(folder: string) {
    const plugin = this.plugins.get(folder);
    if (!plugin) return;
    this.plugins.delete(folder);
    const { commands, langs, callbacks } = plugin.registered;
    for (const key of commands) this.commands.delete(key);
    for (const lang of langs) {
      const builtin = BUILTIN_RENDERERS[lang];
      if (builtin) this.blockRenderers.set(lang, builtin);
      else this.blockRenderers.delete(lang);
    }
    this.vaultChangeCallbacks = this.vaultChangeCallbacks.filter((cb) => !callbacks.includes(cb));
    this.onCommandsChange(this.getCommands());
    if (langs.length) this.getEditorView()?.dispatch({ effects: rebuildBlocksEffect.of(null) });
  }
}

/** SHA-256 (hex) over the manifest and the code it runs — what an approval is bound to. */
export async function pluginFingerprint(manifestRaw: string, mainCode: string): Promise<string> {
  const data = new TextEncoder().encode(`${manifestRaw}\0${mainCode}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
