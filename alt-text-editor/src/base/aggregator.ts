import { readDir, readTextFile } from "@tauri-apps/plugin-fs";
import { BaseRecord } from "./types";
import { parseFrontmatter } from "./frontmatter";
import { resolveVaultPath } from "./boardState";
import { LOG_DIR_NAME } from "../vaultFiles";
import { insideVault } from "../vaultPath";

/** What a board reads from its folder: the notes, and every folder under it (relative to
 *  the board's folder, the folder itself left out) — an empty one, or one holding only a
 *  board or pictures, too: the folder filter offers those, and built from the notes alone
 *  it couldn't offer a fresh folder before its first note. */
export interface BoardScan {
  records: BaseRecord[];
  folders: string[];
}

export async function aggregateBoard(
  vaultPath: string,
  folder: string
): Promise<BoardScan> {
  const folderPath = resolveVaultPath(vaultPath, folder);
  // `folder` is the board file's text: a folder outside the vault isn't even looked at —
  // on Windows a look at //host/share is a connection to that host (vaultPath.ts).
  if (!insideVault(vaultPath, folderPath)) return { records: [], folders: [] };

  // Folder of a file relative to the aggregation root ("" = root level).
  const relFolder = (dirPath: string): string =>
    dirPath.slice(folderPath.length).replace(/^\/+|\/+$/g, "");
  const folders: string[] = [];

  // Every file of a folder is read at once (the reads overlap instead of queueing one
  // IPC round trip after another); Promise.all keeps the walk's order. Skips what the
  // vault scans skip: dot-folders, node_modules, target, the diagnostics log folder.
  const scanDir = async (dirPath: string): Promise<BaseRecord[]> => {
    let entries;
    try {
      entries = await readDir(dirPath);
    } catch {
      return [];
    }
    const parts = await Promise.all(entries.map(async (entry): Promise<BaseRecord[]> => {
      if (entry.name.startsWith(".") || ["node_modules", "target", LOG_DIR_NAME].includes(entry.name)) return [];
      const fullPath = `${dirPath}/${entry.name}`;
      if (entry.isDirectory) {
        folders.push(relFolder(fullPath));
        return scanDir(fullPath);
      }
      if (!entry.name.endsWith(".md")) return [];
      try {
        const fm = parseFrontmatter(await readTextFile(fullPath));
        // Reserved keys come AFTER the spread so a note's frontmatter can't clobber
        // its identity (a `_path:`/`_name:` field would otherwise break navigation
        // and make bulk-fill / open target the wrong file).
        return [{
          ...fm,
          _path: fullPath,
          _name: entry.name.replace(/\.md$/, ""),
          _folder: relFolder(dirPath),
        }];
      } catch {
        return []; // skip unreadable
      }
    }));
    return parts.flat();
  };

  const records = await scanDir(folderPath);
  return { records, folders };
}
