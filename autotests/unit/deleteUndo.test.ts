import { describe, it, expect } from "vitest";
import { backupUnder, collectForUndo, restoreBackup, type ReadFs, type WriteFs } from "../../alt-text-editor/src/deleteUndo";

// A vault in a Map: text and bytes by path; folders are the paths' parents.
function vault(files: Record<string, string | Uint8Array>) {
  const map = new Map(Object.entries(files));
  const dirs = new Set<string>();
  for (const p of map.keys()) for (let d = p.slice(0, p.lastIndexOf("/")); d.includes("/"); d = d.slice(0, d.lastIndexOf("/"))) dirs.add(d);
  const read: ReadFs = {
    stat: async (p) => {
      if (dirs.has(p)) return { isDirectory: true, size: 0 };
      const v = map.get(p); if (v === undefined) throw new Error("ENOENT");
      return { isDirectory: false, size: typeof v === "string" ? v.length : v.byteLength };
    },
    readDir: async (p) => [...new Set([...map.keys(), ...dirs].filter((x) => x.startsWith(p + "/")).map((x) => x.slice(p.length + 1).split("/")[0]))]
      .map((name) => ({ name, isDirectory: dirs.has(`${p}/${name}`) })),
    readFile: async (p) => { const v = map.get(p); return typeof v === "string" ? new TextEncoder().encode(v) : v as Uint8Array; },
  };
  const write: WriteFs = {
    exists: async (p) => map.has(p) || dirs.has(p),
    mkdir: async (p) => { dirs.add(p); },
    writeTextFile: async (p, d) => { map.set(p, d); },
    writeFile: async (p, d) => { map.set(p, d); },
  };
  return { map, dirs, read, write };
}

describe("undo a delete", () => {
  it("a note and a folder come back whole, pictures as bytes", async () => {
    const v = vault({ "/v/A.md": "alpha", "/v/F/B.md": "beta", "/v/F/sub/p.png": new Uint8Array([1, 2, 3]) });
    const backup = await collectForUndo(["/v/A.md", "/v/F"], v.read);
    expect(backup?.files.map((f) => f.path).sort()).toEqual(["/v/A.md", "/v/F/B.md", "/v/F/sub/p.png"]);
    for (const p of ["/v/A.md", "/v/F/B.md", "/v/F/sub/p.png"]) v.map.delete(p);
    v.dirs.clear();
    expect(await restoreBackup(backup!, v.write)).toBe(3);
    expect(v.map.get("/v/F/B.md")).toBe("beta");
    expect(v.map.get("/v/F/sub/p.png")).toEqual(new Uint8Array([1, 2, 3]));
    expect(v.dirs.has("/v/F/sub")).toBe(true);
  });

  it("a file made at the same path meanwhile is left alone", async () => {
    const v = vault({ "/v/A.md": "old" });
    const backup = await collectForUndo(["/v/A.md"], v.read);
    v.map.set("/v/A.md", "new one");
    expect(await restoreBackup(backup!, v.write)).toBe(0);
    expect(v.map.get("/v/A.md")).toBe("new one");
  });

  it("past the limits, or unreadable — no undo", async () => {
    const v = vault({ "/v/big.png": new Uint8Array(100), "/v/a.md": "x" });
    expect(await collectForUndo(["/v/big.png"], v.read, { bytes: 50, files: 10 })).toBeNull();
    expect(await collectForUndo(["/v/a.md", "/v/big.png"], v.read, { bytes: 1000, files: 1 })).toBeNull();
    expect(await collectForUndo(["/v/missing.md"], v.read)).toBeNull();
  });

  it("text comes back byte for byte: a BOM stays, a cp1251 file isn't decoded", async () => {
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0x3b, 0x62, 0x0d, 0x0a]); // "﻿a;b\r\n"
    const cp1251 = new Uint8Array([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]); // "Привет" in cp1251
    const v = vault({ "/v/F/excel.csv": bom, "/v/F/old.txt": cp1251, "/v/F/n.md": "plain" });
    const backup = await collectForUndo(["/v/F"], v.read);
    const got = new Map(backup!.files.map((f) => [f.path, f.data]));
    expect(got.get("/v/F/excel.csv")).toBe("﻿a;b\r\n");
    expect(got.get("/v/F/old.txt")).toEqual(cp1251);
    expect(got.get("/v/F/n.md")).toBe("plain");
    for (const p of [...v.map.keys()]) v.map.delete(p);
    v.dirs.clear();
    await restoreBackup(backup!, v.write);
    expect(new TextEncoder().encode(v.map.get("/v/F/excel.csv") as string)).toEqual(bom);
    expect(v.map.get("/v/F/old.txt")).toEqual(cp1251);
  });

  it("a folder Finder has shown (.DS_Store) still has Undo; one with a hidden note or a .git hasn't", async () => {
    const v = vault({
      "/v/F/.DS_Store": new Uint8Array([0]), "/v/F/._n.md": new Uint8Array([0]), "/v/F/.n.md.tmp-18f3a-1a2b": "x", "/v/F/.N.MD.TMP-AB-CD": "x", "/v/F/n.md": "note",
      "/v/G/.Evicted.md.icloud": new Uint8Array([0]), "/v/G/n.md": "note",
      "/v/H/.git/config": "[core]", "/v/H/n.md": "note",
    });
    // As on macOS: the app may not read a dot entry at all.
    const read: ReadFs = { ...v.read, stat: (p) => (p.split("/").pop()!.startsWith(".") ? Promise.reject(new Error("forbidden path")) : v.read.stat(p)) };
    expect((await collectForUndo(["/v/F"], read))?.files.map((f) => f.path)).toEqual(["/v/F/n.md"]);
    expect(await collectForUndo(["/v/G"], read)).toBeNull();
    expect(await collectForUndo(["/v/H"], v.read)).toBeNull();
  });

  it("other hidden files come back where the app can read them (Windows), not where it can't (macOS)", async () => {
    const v = vault({ "/v/W/.gitkeep": "", "/v/W/.trash/old.md": "old", "/v/W/n.md": "note", "/v/C/.VSCode/settings.json": "{}", "/v/C/n.md": "note" });
    // Windows: a dot entry reads and writes like any other.
    expect((await collectForUndo(["/v/W"], v.read))?.files.map((f) => f.path).sort()).toEqual(["/v/W/.gitkeep", "/v/W/.trash/old.md", "/v/W/n.md"]);
    // A code folder never: the backend writes nothing into it, whatever its case.
    expect(await collectForUndo(["/v/C"], v.read)).toBeNull();
    // macOS: the read of a dot entry fails, so no Undo rather than half a folder.
    const mac: ReadFs = { ...v.read, stat: (p) => (p.split("/").pop()!.startsWith(".") ? Promise.reject(new Error("forbidden path")) : v.read.stat(p)) };
    expect(await collectForUndo(["/v/W"], mac)).toBeNull();
  });

  it("a Trash that took only some of them: Undo brings back only what went", async () => {
    const v = vault({ "/v/A.md": "a", "/v/F/B.md": "b", "/v/F/sub/c.md": "c", "/v/F2/d.md": "d", "/v/E.md": "e" });
    const backup = (await collectForUndo(["/v/A.md", "/v/F", "/v/F2", "/v/E.md"], v.read))!;
    const part = backupUnder(backup, ["/v/F", "/v/E.md"]);
    expect(part.dirs).toEqual(["/v/F", "/v/F/sub"]);
    expect(part.files.map((f) => f.path).sort()).toEqual(["/v/E.md", "/v/F/B.md", "/v/F/sub/c.md"]);
    // A.md stayed, then was deleted on its own: the first delete's Undo leaves it gone.
    for (const p of ["/v/F/B.md", "/v/F/sub/c.md", "/v/E.md", "/v/A.md"]) v.map.delete(p);
    v.dirs.delete("/v/F"); v.dirs.delete("/v/F/sub");
    expect(await restoreBackup(part, v.write)).toBe(3);
    expect(v.map.has("/v/A.md")).toBe(false);
    expect(v.map.get("/v/F/sub/c.md")).toBe("c");
  });
});
