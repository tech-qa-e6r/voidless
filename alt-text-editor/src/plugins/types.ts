export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  description?: string;
  author?: string;
  main: string; // Path to main.js relative to plugin folder
}

export interface Command {
  id: string;
  name: string;
  callback: () => void;
  hotkeys?: string[];
  /** Keep the command in ⌘P only — the "/" menu is for things you insert into the
   *  text, so app-level entries (What's new…) stay out of it. */
  paletteOnly?: boolean;
  /** What it does when picked from "/" — for a command that is about the text there. */
  fromText?: () => void;
}

export interface PluginAPI {
  addCommand(command: Command): void;
  /** Called with every file name in the vault after a scan of it: at start, after the
   *  app's own creates, moves and deletes, and when the watcher hears a change from
   *  elsewhere. Not after a save that leaves the vault as the app held it (the echo of
   *  its own write): the names are the same then. */
  onVaultChange(callback: (files: string[]) => void): void;
  registerMarkdownBlock(lang: string, renderer: (source: string, el: HTMLElement, onSave?: (s: string) => void) => void): void;
  editor: {
    insertText(text: string): void;
    getValue(): string;
  };
}

export interface PluginInstance {
  manifest: PluginManifest;
  module: any;
  exports: any;
}
