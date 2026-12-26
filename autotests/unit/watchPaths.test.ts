import { describe, it, expect } from "vitest";
import {
  appPathOf, samePath, scanSees, slashPath, needsRescan, burstUnchanged, BURST_CHECK_MAX, type BurstLookup,
  isDriveSystemFolder, isInside,
} from "../../alt-text-editor/src/watchPaths";

// Windows: the vault as picked, the tree's paths under it with "/", the watcher's with "\".
const WIN = "C:\\Users\\me\\Vault";

describe("samePath", () => {
  it("matches the watcher's Windows path with the app's mixed one", () => {
    expect(samePath("C:\\Users\\me\\Vault\\Work\\Plan.md", `${WIN}/Work/Plan.md`)).toBe(true);
  });

  it("matches a note in a vault at a drive's root", () => {
    // The tree builds `${root}/${name}` on "E:\": "E:\/Notes/a.md".
    expect(samePath("E:\\Notes\\a.md", "E:\\/Notes/a.md")).toBe(true);
  });

  it("tells different files apart", () => {
    expect(samePath("C:\\Vault\\a.md", "C:\\Vault/b.md")).toBe(false);
    expect(samePath("/vault/Work/a.md", "/vault/a.md")).toBe(false);
  });

  it("leaves macOS paths as they are", () => {
    expect(slashPath("/Users/me/Vault/a.md")).toBe("/Users/me/Vault/a.md");
    expect(samePath("/Users/me/Vault/a.md", "/Users/me/Vault/a.md")).toBe(true);
  });
});

describe("appPathOf", () => {
  it("gives a Windows watcher path in the form the tree and the vault map key it", () => {
    expect(appPathOf(WIN, "C:\\Users\\me\\Vault\\Work\\Plan.md")).toBe(`${WIN}/Work/Plan.md`);
  });

  it("keeps a macOS path as it is", () => {
    expect(appPathOf("/Users/me/Vault", "/Users/me/Vault/Work/Plan.md")).toBe("/Users/me/Vault/Work/Plan.md");
  });

  it("matches the tree's form for a vault at a drive's root", () => {
    expect(appPathOf("E:\\", "E:\\Notes\\a.md")).toBe("E:\\/Notes/a.md");
  });

  it("is null for the vault itself and for paths outside it", () => {
    expect(appPathOf("/vault", "/vault")).toBeNull();
    expect(appPathOf("/vault", "/vault/")).toBeNull();
    expect(appPathOf("/vault", "/vault2/a.md")).toBeNull();
    expect(appPathOf("/vault", "/elsewhere/a.md")).toBeNull();
  });
});

describe("scanSees", () => {
  it("sees notes, folders, pictures and boards", () => {
    expect(scanSees("/vault", "/vault/Ideas.md")).toBe(true);
    expect(scanSees("/vault", "/vault/Work")).toBe(true);
    expect(scanSees("/vault", "/vault/_files/shot.png")).toBe(true);
    expect(scanSees(WIN, "C:\\Users\\me\\Vault\\Work\\Plan.md")).toBe(true);
  });

  it("doesn't see inside dot-folders (Obsidian's workspace, git)", () => {
    expect(scanSees("/vault", "/vault/.obsidian/workspace.json")).toBe(false);
    expect(scanSees("/vault", "/vault/.git/index")).toBe(false);
    expect(scanSees("/vault", "/vault/.git")).toBe(false);
    expect(scanSees(WIN, "C:\\Users\\me\\Vault\\.obsidian\\workspace.json")).toBe(false);
  });

  it("doesn't see our own atomic write's temp", () => {
    expect(scanSees("/vault", "/vault/Work/.Plan.md.tmp-1730000000000-3")).toBe(false);
  });

  it("sees an iCloud stub (a note evicted from this disk)", () => {
    expect(scanSees("/vault", "/vault/Work/.Plan.md.icloud")).toBe(true);
    // ...but not one inside a dot-folder, which the scan never enters.
    expect(scanSees("/vault", "/vault/.hidden/.Plan.md.icloud")).toBe(false);
  });

  it("doesn't see node_modules or target", () => {
    expect(scanSees("/vault", "/vault/code/node_modules/x/index.js")).toBe(false);
    expect(scanSees("/vault", "/vault/code/target/debug/app")).toBe(false);
  });

  it("doesn't see the app's own journals in the root", () => {
    for (const f of ["_vault-meta.json", "_pdf-marks.json", "_vault-dates.json", "_automations.json"]) {
      expect(scanSees("/vault", `/vault/${f}`)).toBe(false);
      expect(scanSees(WIN, `C:\\Users\\me\\Vault\\${f}`)).toBe(false);
    }
    // A file of that name deeper in is the user's.
    expect(scanSees("/vault", "/vault/Work/_vault-meta.json")).toBe(true);
  });

  it("sees what it can't place (the vault itself, a path outside)", () => {
    expect(scanSees("/vault", "/vault")).toBe(true);
    expect(scanSees("/vault", "/private/vault/a.md")).toBe(true);
  });

  it("doesn't see a drive's system folders in a vault at its root", () => {
    expect(scanSees("D:\\", "D:\\System Volume Information\\WPSettings.dat")).toBe(false);
    expect(scanSees("D:\\", "D:\\$RECYCLE.BIN\\S-1-5-21-1\\$RAB12CD.md")).toBe(false);
    expect(scanSees("D:\\", "D:\\$Recycle.Bin")).toBe(false);
    // A USB drive used on Windows, on a Mac.
    expect(scanSees("/Volumes/USB", "/Volumes/USB/$RECYCLE.BIN/$R1.md")).toBe(false);
    // A folder of that name deeper in is the user's.
    expect(scanSees("D:\\", "D:\\Work\\$RECYCLE.BIN\\a.md")).toBe(true);
  });
});

describe("isDriveSystemFolder", () => {
  it("is Windows's own folders at a drive's root, in any case", () => {
    expect(isDriveSystemFolder("System Volume Information")).toBe(true);
    expect(isDriveSystemFolder("system volume information")).toBe(true);
    expect(isDriveSystemFolder("$RECYCLE.BIN")).toBe(true);
    expect(isDriveSystemFolder("$Recycle.Bin")).toBe(true);
  });

  it("isn't a folder of the user's", () => {
    expect(isDriveSystemFolder("System")).toBe(false);
    expect(isDriveSystemFolder("$RECYCLE.BIN old")).toBe(false);
    expect(isDriveSystemFolder("Recycle")).toBe(false);
  });
});

describe("isInside", () => {
  it("is a path below a folder, whatever separators each came with", () => {
    expect(isInside("/vault/Work", "/vault/Work/Plan.md")).toBe(true);
    expect(isInside("/vault/Work", "/vault/Work/Sub/a.md")).toBe(true);
    // The watcher's "\" folder against the pane's mixed path.
    expect(isInside("C:\\Users\\me\\Vault\\Work", `${WIN}/Work/Plan.md`)).toBe(true);
    expect(isInside("/vault", "/vault/a.md")).toBe(true);
  });

  it("isn't the folder itself, a neighbour with a longer name, or a path outside", () => {
    expect(isInside("/vault/Work", "/vault/Work")).toBe(false);
    expect(isInside("/vault/Work", "/vault/Workshop/a.md")).toBe(false);
    expect(isInside("/vault/Work", "/vault/a.md")).toBe(false);
  });
});

describe("needsRescan", () => {
  it("is the event macOS sends when it dropped events under a folder", () => {
    // notify's MustScanSubDirs, as the debouncer passes it on: plugin-fs builds notify with
    // serialization-compat-6, where the kind is a bare "other" and the flag keeps its Rust
    // name (notify-types' Flag has no rename_all then).
    expect(needsRescan({ type: "other", attrs: { flag: "Rescan", info: "rescan: kernel dropped" } })).toBe(true);
    expect(needsRescan({ type: "other", attrs: { flag: "Rescan" } })).toBe(true);
    expect(needsRescan({ type: "other", attrs: {} })).toBe(true);
    // The flag counts on its own too, in either spelling (should notify's serde names change).
    expect(needsRescan({ type: "any", attrs: { flag: "Rescan" } })).toBe(true);
    expect(needsRescan({ type: "any", attrs: { flag: "rescan" } })).toBe(true);
  });

  it("isn't an ordinary change", () => {
    expect(needsRescan({ type: { modify: { kind: "data", mode: "content" } }, attrs: {} })).toBe(false);
    expect(needsRescan({ type: { create: { kind: "file" } }, attrs: null })).toBe(false);
    expect(needsRescan({ type: "any", attrs: undefined })).toBe(false);
  });
});

describe("burstUnchanged", () => {
  // A vault as the app holds it: the tree's paths, the notes' texts, and the disk.
  const vault = (root: string, opts: { tree: string[]; held: Record<string, string>; disk: Record<string, string | "dir"> }) => {
    const asked: string[] = [];
    const at: BurstLookup = {
      held: (p) => opts.held[p],
      listed: (p) => opts.tree.includes(p),
      read: async (p) => { asked.push(p); const d = opts.disk[p]; if (d === undefined || d === "dir") throw new Error("not found"); return d; },
      isFolder: async (p) => { asked.push(p); if (opts.disk[p] === undefined) throw new Error("not found"); return opts.disk[p] === "dir"; },
    };
    return { at, asked, root };
  };
  const mac = () => vault("/vault", {
    tree: ["/vault/Ideas.md", "/vault/Work", "/vault/Work/Plan.md", "/vault/_files", "/vault/_files/shot.png"],
    held: { "/vault/Ideas.md": "# Ideas\n", "/vault/Work/Plan.md": "# Plan\n" },
    disk: { "/vault/Ideas.md": "# Ideas\n", "/vault/Work": "dir", "/vault/Work/Plan.md": "# Plan\n", "/vault/_files": "dir", "/vault/_files/shot.png": "png" },
  });

  it("skips our own save's echo: the disk holds the text the app holds", async () => {
    const v = mac();
    expect(await burstUnchanged(v.root, ["/vault/Ideas.md"], v.at)).toBe(true);
    expect(await burstUnchanged(v.root, ["/vault/Ideas.md", "/vault/Work/Plan.md"], v.at)).toBe(true);
  });

  it("skips the echo as Windows reports it: the note and its folder, with \\ paths", async () => {
    const root = "C:\\vault";
    const v = vault(root, {
      tree: [`${root}/Work`, `${root}/Work/Plan.md`],
      held: { [`${root}/Work/Plan.md`]: "# Plan\n" },
      disk: { [`${root}/Work`]: "dir", [`${root}/Work/Plan.md`]: "# Plan\n" },
    });
    expect(await burstUnchanged(root, ["C:\\vault\\Work\\Plan.md", "C:\\vault\\Work"], v.at)).toBe(true);
  });

  it("rescans when a note changed, went away or is new", async () => {
    const v = mac();
    v.at.read = async () => "# Ideas, edited elsewhere\n";
    expect(await burstUnchanged(v.root, ["/vault/Ideas.md"], v.at)).toBe(false);
    const gone = mac();
    gone.at.read = async () => { throw new Error("not found"); };
    expect(await burstUnchanged(gone.root, ["/vault/Ideas.md"], gone.at)).toBe(false);
    expect(await burstUnchanged(mac().root, ["/vault/Fresh from sync.md"], mac().at)).toBe(false);
  });

  it("rescans a note the map holds but the tree doesn't list (written back after a delete elsewhere)", async () => {
    const v = vault("/vault", {
      tree: ["/vault/Ideas.md"],
      held: { "/vault/Ideas.md": "# Ideas\n", "/vault/Gone.md": "typed on\n" },
      disk: { "/vault/Ideas.md": "# Ideas\n", "/vault/Gone.md": "typed on\n" },
    });
    expect(await burstUnchanged(v.root, ["/vault/Gone.md"], v.at)).toBe(false);
  });

  it("rescans a folder heard alone (replaced in one move, or macOS's rescan of it)", async () => {
    const v = mac();
    expect(await burstUnchanged(v.root, ["/vault/Work"], v.at)).toBe(false);
    // ...or with a path beside it rather than inside.
    expect(await burstUnchanged(v.root, ["/vault/Work", "/vault/Ideas.md"], v.at)).toBe(false);
  });

  it("rescans a folder heard with a path inside when the folder itself is gone", async () => {
    const v = mac();
    v.at.isFolder = async () => false;
    expect(await burstUnchanged(v.root, ["/vault/Work/Plan.md", "/vault/Work"], v.at)).toBe(false);
  });

  it("rescans a picture, the vault itself, a path outside it, a big burst", async () => {
    const v = mac();
    expect(await burstUnchanged(v.root, ["/vault/_files/shot.png"], v.at)).toBe(false);
    expect(await burstUnchanged(v.root, ["/vault"], v.at)).toBe(false);
    expect(await burstUnchanged(v.root, ["/elsewhere/Ideas.md"], v.at)).toBe(false);
    expect(await burstUnchanged(v.root, Array(BURST_CHECK_MAX + 1).fill("/vault/Ideas.md"), v.at)).toBe(false);
    expect(await burstUnchanged(v.root, Array(BURST_CHECK_MAX).fill("/vault/Ideas.md"), v.at)).toBe(true);
  });

  it("reads nothing once a path is outside what it can check", async () => {
    const v = mac();
    expect(await burstUnchanged(v.root, ["/vault/Ideas.md", "/vault/New.md"], v.at)).toBe(false);
    expect(v.asked).toEqual([]);
  });
});
