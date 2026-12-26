// ── Carrying out a card ──
// The person pressed Apply on what the assistant proposed (proposals.ts). Time has passed
// since it was written — notes were typed in, files moved — so everything is checked again
// against the vault as it is now: a file that turned up at the path is never written over,
// and a change of a note goes in around what was typed there meanwhile, or not at all.
// Every card can be taken back. The disk and the app are behind `ApplyHost` — see tests.

import { newTemplateId, type FileTemplate } from "../fileTemplates";
import { t } from "../i18n";
import { parseBase } from "../base/parseBase";
import { pathAfterMove, type PathMove } from "../linkRewrite";
import { mergeLines } from "./lineDiff";
import { mergeChange, withFields, withFolderFields, type AiChange } from "./proposals";

/** Paths are absolute, with "/". */
export interface ApplyHost {
  root: string;
  exists(path: string): Promise<boolean>;
  /** The names in a folder; none when it isn't there. */
  list(folder: string): Promise<string[]>;
  mkdir(folder: string): Promise<void>;
  /** A file's newest text — what's typed and not saved yet goes in first. */
  read(path: string): Promise<string>;
  /** Writes a file; an editor or a view that shows it, automations and dates hear of it. */
  write(path: string, text: string): Promise<void>;
  /** To the Trash. */
  trash(paths: string[]): Promise<void>;
  /** The app's own move and rename: links, tabs and boards follow. */
  move(paths: string[], folder: string): Promise<{ from: string; to: string }[]>;
  rename(path: string, name: string): Promise<string | null | false>;
  templates(): FileTemplate[];
  saveTemplates(next: FileTemplate[]): Promise<void>;
  /** The tree reads the vault again: files or folders came or went. */
  rescan(): Promise<void>;
}

export interface Applied {
  /** What there is to open now. */
  path?: string;
  /** Takes it back; an ApplyError when it can't be any more. `moves`: what was renamed or
   *  moved since it was applied, oldest first — it's undone where the files are now. */
  undo: (moves?: readonly PathMove[]) => Promise<void>;
}

/** Why a card can't be applied or taken back, in words for the person. */
export class ApplyError extends Error {}

const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const parentOf = (path: string) => path.slice(0, path.lastIndexOf("/"));
const lf = (s: string) => s.replace(/\r\n?/g, "\n");
const after = (moves: readonly PathMove[]) => (path: string) => moves.reduce((p, m) => pathAfterMove(p, m), path);
/** `text` with the line breaks the file has. */
const asIn = (file: string, text: string) => (file.includes("\r\n") ? text.replace(/\n/g, "\r\n") : text);

/** A card still open, after a file or a folder it names was renamed or moved. Pure — see tests. */
export function changeAfterMove(change: AiChange, root: string, move: PathMove): AiChange {
  const at = (rel: string) => (rel ? pathAfterMove(`${root}/${rel}`, move).slice(root.length + 1) : rel);
  const inFolder = (rel: string) => [at(rel.split("/").slice(0, -1).join("/")), nameOf(rel)].filter(Boolean).join("/");
  switch (change.kind) {
    case "create": return { ...change, path: inFolder(change.path) };
    case "edit": return { ...change, path: at(change.path) };
    case "rename": return { ...change, path: at(change.path), to: inFolder(change.to) };
    case "fields": return { ...change, paths: change.paths.map(at) };
    case "move": return { ...change, paths: change.paths.map(at), folder: at(change.folder) };
    case "folderFields": return { ...change, folder: at(change.folder) };
    case "text": return change;
  }
}

export async function applyChange(change: Exclude<AiChange, { kind: "text" }>, host: ApplyHost): Promise<Applied> {
  const abs = (rel: string) => (rel ? `${host.root}/${rel}` : host.root);

  /** Makes a folder that isn't there; what removes it again while nothing is in it. */
  const needFolder = async (folder: string): Promise<(moves?: readonly PathMove[]) => Promise<void>> => {
    if (await host.exists(folder)) return async () => {};
    let top = folder;
    while (parentOf(top).length > host.root.length && !(await host.exists(parentOf(top)))) top = parentOf(top);
    await host.mkdir(folder);
    return async (moves = []) => {
      for (let at = folder; at.length >= top.length; at = parentOf(at)) {
        const now = after(moves)(at);
        if (!(await host.exists(now)) || (await host.list(now)).length) return;
        await host.trash([now]);
      }
    };
  };

  /** `before` → `after` in a file that may have moved on since `before`. What the file held
   *  and what it holds now. */
  const rewrite = async (path: string, before: string, after: string): Promise<{ was: string; now: string }> => {
    if (!(await host.exists(path))) throw new ApplyError(t("“{name}” isn't there", { name: nameOf(path) }));
    const file = await host.read(path);
    const was = lf(file), now = mergeChange(path, before, after, was);
    if (now === null) throw new ApplyError(t("“{name}” was changed in the same place since — nothing was written", { name: nameOf(path) }));
    if (now !== was) await host.write(path, asIn(file, now));
    return { was, now };
  };

  switch (change.kind) {
    case "create": {
      const path = abs(change.path);
      if (await host.exists(path)) throw new ApplyError(t("“{name}” is there already", { name: nameOf(path) }));
      const dropFolder = await needFolder(parentOf(path));
      // A board over a folder that isn't there yet shows nothing and can't take a card.
      const cards = /\.base$/i.test(path) ? parseBase(change.content).folder : ".";
      const dropCards = cards && cards !== "." ? await needFolder(abs(cards)) : async () => {};
      await host.write(path, change.content);
      await host.rescan();
      return {
        path,
        undo: async (moves = []) => {
          const now = after(moves)(path);
          if (await host.exists(now)) {
            if (lf(await host.read(now)) !== change.content) {
              throw new ApplyError(t("“{name}” was changed since — delete it by hand if you don't need it", { name: nameOf(now) }));
            }
            await host.trash([now]);
          }
          await dropCards(moves);
          await dropFolder(moves);
          await host.rescan();
        },
      };
    }

    case "edit": {
      const path = abs(change.path);
      // Taken back, it holds what it held — not the card's `before`: an automation turned on
      // while the card was open is on again.
      const { was, now } = await rewrite(path, change.before, change.after);
      return { path, undo: async (moves = []) => { await rewrite(after(moves)(path), now, was); } };
    }

    case "fields": {
      const paths = change.paths.map(abs);
      const done: { path: string; before: string; after: string }[] = [];
      const back = async (moves: readonly PathMove[] = []) => { for (const d of [...done].reverse()) await rewrite(after(moves)(d.path), d.after, d.before); };
      for (const path of paths) if (!(await host.exists(path))) throw new ApplyError(t("“{name}” isn't there", { name: nameOf(path) }));
      try {
        for (const path of paths) {
          const file = await host.read(path);
          const next = withFields(file, change.fields);
          if (next === file) continue;
          await host.write(path, next);
          done.push({ path, before: lf(file), after: lf(next) });
        }
      } catch (e) {
        // Half of the notes moved to the new column would be neither: all or none.
        await back().catch(() => {});
        throw e;
      }
      return { path: paths.length === 1 ? paths[0] : undefined, undo: back };
    }

    case "move": {
      const folder = abs(change.folder);
      const dropFolder = await needFolder(folder);
      // A note takes on its new folder's fields and loses those of the old one (folderYaml.ts):
      // taken back, it gets its own text again, not the old folder's defaults.
      const texts = new Map<string, string>();
      for (const p of change.paths.map(abs)) if (/\.md$/i.test(p) && await host.exists(p)) texts.set(p, lf(await host.read(p)));
      const landed: { from: string; to: string; before?: string; after?: string }[] = await host.move(change.paths.map(abs), folder);
      if (!landed.length) {
        await dropFolder();
        throw new ApplyError(t("Nothing was moved"));
      }
      for (const m of landed) if (texts.has(m.from)) { m.before = texts.get(m.from); m.after = lf(await host.read(m.to)); }
      return {
        path: landed.length === 1 ? landed[0].to : undefined,
        undo: async (moves = []) => {
          const now = after(moves);
          for (const m of landed) {
            const at = now(m.to);
            const had = m.before === undefined || m.after === undefined || !(await host.exists(at)) ? null
              : mergeLines(m.after, m.before, lf(await host.read(at)));
            const [was] = await host.move([at], now(parentOf(m.from)));
            if (!was) throw new ApplyError(t("“{name}” isn't there", { name: nameOf(at) }));
            let back = was.to;
            // It got " 1" for a namesake there: its own name again. One given since stays.
            if (nameOf(at) === nameOf(m.to) && nameOf(back) !== nameOf(m.from)) back = (await host.rename(back, nameOf(m.from))) || back;
            if (had === null) continue;
            const file = await host.read(back);
            if (lf(file) !== had) await host.write(back, asIn(file, had));
          }
          await dropFolder(moves);
          await host.rescan();
        },
      };
    }

    case "rename": {
      const path = abs(change.path);
      if (!(await host.exists(path))) throw new ApplyError(t("“{name}” isn't there", { name: nameOf(path) }));
      const to = await host.rename(path, nameOf(change.to));
      if (!to) throw new ApplyError(t("Couldn't rename “{name}”", { name: nameOf(path) }));
      return {
        path: to,
        undo: async (moves = []) => {
          const now = after(moves)(to);
          if (!(await host.rename(now, nameOf(path)))) throw new ApplyError(t("Couldn't rename “{name}”", { name: nameOf(now) }));
        },
      };
    }

    case "folderFields": {
      const before = host.templates();
      const next = withFolderFields(before, change.folder, change.fields, newTemplateId());
      const dropFolder = change.folder ? await needFolder(abs(change.folder)) : async () => {};
      await host.saveTemplates(next);
      await host.rescan();
      return {
        undo: async (moves = []) => {
          if (JSON.stringify(host.templates()) !== JSON.stringify(next)) {
            throw new ApplyError(t("The folders' fields were changed since — change them back in YAML at the foot of the sidebar"));
          }
          await host.saveTemplates(before);
          await dropFolder(moves);
          await host.rescan();
        },
      };
    }
  }
}
