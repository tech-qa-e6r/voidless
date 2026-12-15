import { describe, it, expect, vi } from "vitest";

// A tiny in-memory vault: folder → entries, file → text. Paths are exact strings, so a
// read through "/v/./a.md" or "/v//a.md" misses — the same way the app's path
// comparisons (rename, delete, external changes) would.
const tree: Record<string, { name: string; isDirectory: boolean }[]> = {
  "/v": [
    { name: "a.md", isDirectory: false }, { name: "Work", isDirectory: true }, { name: ".hidden", isDirectory: true },
    { name: "node_modules", isDirectory: true }, { name: "🔴 logs", isDirectory: true }, { name: "pic.png", isDirectory: false },
  ],
  "/v/node_modules": [{ name: "readme.md", isDirectory: false }],
  "/v/🔴 logs": [{ name: "log.md", isDirectory: false }],
  "/v/Work": [{ name: "b.md", isDirectory: false }],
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

const { aggregateRecords } = await import("../../alt-text-editor/src/base/aggregator");
const fs = await import("../../alt-text-editor/node_modules/@tauri-apps/plugin-fs");

describe("aggregateRecords", () => {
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
      expect(await aggregateRecords("/v", folder)).toEqual([]);
      expect(fs.readDir).not.toHaveBeenCalled();
      expect(fs.readTextFile).not.toHaveBeenCalled();
    },
  );
  it("an absolute folder inside the vault (old boards) is read as before", async () => {
    const recs = await aggregateRecords("/v", "/v/Work");
    expect(recs.map((r) => r._path)).toEqual(["/v/Work/b.md"]);
  });
});
