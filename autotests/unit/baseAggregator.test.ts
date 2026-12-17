import { describe, it, expect, vi } from "vitest";

// A tiny in-memory vault: folder → entries, file → text. Paths are exact strings, so a
// read through "/v/./a.md" or "/v//a.md" misses — the same way the app's path
// comparisons (rename, delete, external changes) would.
const tree: Record<string, { name: string; isDirectory: boolean }[]> = {
  "/v": [
    { name: "a.md", isDirectory: false }, { name: "Work", isDirectory: true }, { name: ".hidden", isDirectory: true },
    { name: "node_modules", isDirectory: true }, { name: "🔴 logs", isDirectory: true }, { name: "pic.png", isDirectory: false },
    { name: "YouTube", isDirectory: true }, { name: "Empty", isDirectory: true },
  ],
  "/v/node_modules": [{ name: "readme.md", isDirectory: false }],
  "/v/🔴 logs": [{ name: "log.md", isDirectory: false }],
  "/v/Work": [{ name: "b.md", isDirectory: false }, { name: "Sub", isDirectory: true }],
  "/v/Work/Sub": [],
  "/v/YouTube": [{ name: "YOUTUBE.base", isDirectory: false }],
  "/v/Empty": [],
};
const files: Record<string, string> = {
  "/v/a.md": "---\nstatus: todo\n---\n", "/v/Work/b.md": "body", "/v/node_modules/readme.md": "", "/v/🔴 logs/log.md": "",
};

// Mocked by the app's own node_modules path: a bare "@tauri-apps/plugin-fs" resolves
// differently from this folder, and the aggregator would keep the real module.
vi.mock("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs", () => ({
  readDir: vi.fn(async (p: string) => {
    if (!tree[p]) throw new Error(`no dir ${p}`);
    return tree[p];
  }),
  readTextFile: vi.fn(async (p: string) => {
    if (!(p in files)) throw new Error(`no file ${p}`);
    return files[p];
  }),
}));

const { aggregateBoard } = await import("../../alt-text-editor/src/base/aggregator");
const aggregateRecords = async (vault: string, folder: string) => (await aggregateBoard(vault, folder)).records;
const fs = await import("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs");

describe("aggregateBoard", () => {
  it.each([".", "", "./", "/v/"])("a vault-root board (folder %j) reads plain card paths", async (folder) => {
    const recs = await aggregateRecords("/v", folder);
    expect(recs.map((r) => [r._path, r._folder])).toEqual([["/v/a.md", ""], ["/v/Work/b.md", "Work"]]);
    expect(recs[0].status).toBe("todo");
  });
  it("a folder board: paths inside it, folders relative to it", async () => {
    const recs = await aggregateRecords("/v", "Work/");
    expect(recs.map((r) => [r._path, r._folder])).toEqual([["/v/Work/b.md", ""]]);
  });
  // `folder:` is the board file's text: a folder outside the vault isn't even looked at —
  // on Windows a look at //host/share is a connection to that host.
  it.each(["//attacker/share", "//attacker/share/Notes", "../..", "/etc", "Work/../../.."])(
    "a board whose folder leaves the vault (%j) reads nothing",
    async (folder) => {
      vi.mocked(fs.readDir).mockClear();
      vi.mocked(fs.readTextFile).mockClear();
      expect(await aggregateBoard("/v", folder)).toEqual({ records: [], folders: [] });
      expect(fs.readDir).not.toHaveBeenCalled();
      expect(fs.readTextFile).not.toHaveBeenCalled();
    },
  );
  // The folder filter lists these: built from the notes alone, a folder holding only a
  // board (YouTube) or nothing at all wasn't offered until its first note.
  it("lists every folder under the board, notes or not, skipping what the scan skips", async () => {
    expect((await aggregateBoard("/v", ".")).folders.sort()).toEqual(["Empty", "Work", "Work/Sub", "YouTube"]);
    expect((await aggregateBoard("/v", "Work")).folders).toEqual(["Sub"]);
  });
  it("an absolute folder inside the vault (old boards) is read as before", async () => {
    const recs = await aggregateRecords("/v", "/v/Work");
    expect(recs.map((r) => r._path)).toEqual(["/v/Work/b.md"]);
  });
});
