import { describe, expect, it } from "vitest";
import { ApplyError, applyChange, changeAfterMove, type ApplyHost } from "../../alt-text-editor/src/ai/applyChange";
import type { AiChange } from "../../alt-text-editor/src/ai/proposals";
import { serializeGraph } from "../../alt-text-editor/src/automation/nodeGraph";
import { conformFrontmatter } from "../../alt-text-editor/src/folderYaml";
import type { FileTemplate } from "../../alt-text-editor/src/fileTemplates";

// The person's click on a card, against a vault in memory: what's written, what is never
// written over, and that every card can be taken back.

type Doable = Exclude<AiChange, { kind: "text" }>;

function vault(files: Record<string, string>, folders: string[] = [], templates: FileTemplate[] = []) {
  const disk = new Map(Object.entries(files).map(([p, s]) => [`/v/${p}`, s]));
  const dirs = new Set(["/v", ...folders.map((f) => `/v/${f}`)]);
  const parents = (p: string) => { for (let at = p.slice(0, p.lastIndexOf("/")); at.length > 1; at = at.slice(0, at.lastIndexOf("/"))) dirs.add(at); };
  for (const p of disk.keys()) parents(p);
  const log: string[] = [];
  let tpl = templates;
  let failWrites = Infinity;
  const host: ApplyHost = {
    root: "/v",
    exists: async (p) => disk.has(p) || dirs.has(p),
    list: async (f) => [...disk.keys(), ...dirs].filter((p) => p.startsWith(`${f}/`) && !p.slice(f.length + 1).includes("/")).map((p) => p.slice(f.length + 1)),
    mkdir: async (f) => { dirs.add(f); parents(`${f}/x`); },
    read: async (p) => { if (!disk.has(p)) throw new Error(`no ${p}`); return disk.get(p)!; },
    write: async (p, s) => { if (failWrites-- <= 0) throw new Error("disk full"); log.push(`write ${p}`); disk.set(p, s); parents(p); },
    trash: async (paths) => { for (const p of paths) { log.push(`trash ${p}`); disk.delete(p); dirs.delete(p); } },
    move: async (paths, folder) => paths.flatMap((from) => {
      if (!disk.has(from)) return [];
      let to = `${folder}/${from.slice(from.lastIndexOf("/") + 1)}`;
      if (to === from) return [];
      if (disk.has(to)) to = to.replace(/(\.\w+)$/, " 1$1");
      disk.set(to, disk.get(from)!); disk.delete(from); parents(to);
      return [{ from, to }];
    }),
    rename: async (p, name) => {
      const to = `${p.slice(0, p.lastIndexOf("/"))}/${name}`;
      if (!disk.has(p) || disk.has(to)) return false;
      disk.set(to, disk.get(p)!); disk.delete(p);
      return to;
    },
    templates: () => tpl,
    saveTemplates: async (next) => { tpl = next; },
    rescan: async () => { log.push("rescan"); },
  };
  return {
    host, log,
    disk: () => Object.fromEntries([...disk].map(([p, s]) => [p.slice(3), s]).sort(([a], [b]) => (a < b ? -1 : 1))),
    has: (p: string) => disk.has(`/v/${p}`) || dirs.has(`/v/${p}`),
    put: (p: string, s: string) => { disk.set(`/v/${p}`, s); parents(`/v/${p}`); },
    remove: (p: string) => { disk.delete(`/v/${p}`); },
    templates: () => tpl,
    failAfter: (n: number) => { failWrites = n; },
  };
}
type Vault = ReturnType<typeof vault>;
const apply = (v: Vault, change: Doable) => applyChange(change, v.host);

describe("[crit] a new file", () => {
  it("is written with its folders, and taken back with the ones it made", async () => {
    const v = vault({ "Work/Plan.md": "x" });
    const done = await apply(v, { kind: "create", path: "Work/Trips/Lisbon/Tram.md", content: "Early\n" });
    expect(done.path).toBe("/v/Work/Trips/Lisbon/Tram.md");
    expect(v.disk()).toEqual({ "Work/Plan.md": "x", "Work/Trips/Lisbon/Tram.md": "Early\n" });
    await done.undo();
    expect(v.disk()).toEqual({ "Work/Plan.md": "x" });
    expect([v.has("Work"), v.has("Work/Trips")]).toEqual([true, false]);
  });

  it("never goes over a file that is there", async () => {
    const v = vault({ "Plan.md": "mine" });
    await expect(apply(v, { kind: "create", path: "Plan.md", content: "theirs" })).rejects.toThrow(ApplyError);
    expect(v.disk()).toEqual({ "Plan.md": "mine" });
  });

  it("isn't taken back once it was written in", async () => {
    const v = vault({});
    const done = await apply(v, { kind: "create", path: "New.md", content: "a\n" });
    v.put("New.md", "a\nmy words\n");
    await expect(done.undo()).rejects.toThrow(ApplyError);
    expect(v.disk()).toEqual({ "New.md": "a\nmy words\n" });
  });

  it("leaves a folder that something else was put in since", async () => {
    const v = vault({});
    const done = await apply(v, { kind: "create", path: "Trips/A.md", content: "a" });
    v.put("Trips/Mine.md", "b");
    await done.undo();
    expect(v.disk()).toEqual({ "Trips/Mine.md": "b" });
    expect(v.has("Trips")).toBe(true);
  });

  it("of a board makes the folder its cards are in", async () => {
    const v = vault({});
    const done = await apply(v, { kind: "create", path: "Boards/Trip.base", content: "folder: Trips/Lisbon\ngroupBy: status\ndefaultView: cards\n" });
    expect([v.has("Trips/Lisbon"), v.has("Boards")]).toEqual([true, true]);
    await done.undo();
    expect([v.has("Trips"), v.has("Boards")]).toEqual([false, false]);
  });
});

describe("[crit] a change of a file", () => {
  const change: Doable = { kind: "edit", path: "Plan.md", before: "a\nb\nc\nd\n", after: "a\nB\nc\nd\n" };

  it("goes in and comes back", async () => {
    const v = vault({ "Plan.md": "a\nb\nc\nd\n" });
    const done = await apply(v, change);
    expect(v.disk()).toEqual({ "Plan.md": "a\nB\nc\nd\n" });
    await done.undo();
    expect(v.disk()).toEqual({ "Plan.md": "a\nb\nc\nd\n" });
  });

  it("goes in around what was typed meanwhile, and comes back around it", async () => {
    const v = vault({ "Plan.md": "a\nb\nc\nd\ntyped\n" });
    const done = await apply(v, change);
    expect(v.disk()).toEqual({ "Plan.md": "a\nB\nc\nd\ntyped\n" });
    v.put("Plan.md", "first\na\nB\nc\nd\ntyped\n");
    await done.undo();
    expect(v.disk()).toEqual({ "Plan.md": "first\na\nb\nc\nd\ntyped\n" });
  });

  it("writes nothing when the same place was changed, or the file is gone", async () => {
    const v = vault({ "Plan.md": "a\nmy b\nc\nd\n" });
    await expect(apply(v, change)).rejects.toThrow(ApplyError);
    v.remove("Plan.md");
    await expect(apply(v, change)).rejects.toThrow(ApplyError);
    expect(v.log).toEqual([]);
  });

  it("leaves an automation off that was turned on while its card was open, and gives it back on", async () => {
    const graph = (enabled: boolean, folder: string) => serializeGraph({
      version: 1, enabled,
      nodes: [{ id: "n1", kind: "saved", x: 0, y: 0, params: { folder: "Tasks", except: [] } }, { id: "n2", kind: "move", x: 300, y: 0, params: { folder } }],
      links: [{ from: "n1", port: "out", to: "n2" }], seq: 2,
    });
    const v = vault({ "Tidy.node": graph(true, "Archive") });
    const done = await apply(v, { kind: "edit", path: "Tidy.node", before: graph(false, "Archive"), after: graph(false, "Done") });
    expect(v.disk()).toEqual({ "Tidy.node": graph(false, "Done") });
    await done.undo();
    expect(v.disk()).toEqual({ "Tidy.node": graph(true, "Archive") });
  });

  it("keeps the file's own line breaks", async () => {
    const v = vault({ "Plan.md": "a\r\nb\r\nc\r\nd\r\n" });
    await apply(v, change);
    expect(v.disk()).toEqual({ "Plan.md": "a\r\nB\r\nc\r\nd\r\n" });
  });
});

describe("[crit] a field on several notes", () => {
  const change: Doable = { kind: "fields", paths: ["A.md", "B.md"], fields: [{ key: "status", value: "done" }] };
  const files = { "A.md": "---\nstatus: todo\n---\n\nA\n", "B.md": "B\n" };

  it("is set on each, and taken back", async () => {
    const v = vault(files);
    const done = await apply(v, change);
    expect(v.disk()["A.md"]).toBe("---\nstatus: done\n---\n\nA\n");
    expect(v.disk()["B.md"]).toMatch(/^---\nstatus: done\n---\n/);
    await done.undo();
    expect(v.disk()).toEqual(files);
  });

  it("is on all of them or on none", async () => {
    const v = vault(files);
    v.failAfter(1);
    // The one written before the disk filled up is put back — that write must work.
    const write = v.host.write;
    v.host.write = async (p, s) => { try { await write(p, s); } catch (e) { v.host.write = write; v.failAfter(9); throw e; } };
    await expect(apply(v, change)).rejects.toThrow("disk full");
    expect(v.disk()).toEqual(files);
    v.remove("B.md");
    await expect(apply(v, change)).rejects.toThrow(ApplyError);
    expect(v.disk()).toEqual({ "A.md": files["A.md"] });
  });

  it("isn't written where it is already so", async () => {
    const v = vault({ "A.md": "---\nstatus: done\n---\n" });
    await apply(v, { ...change, paths: ["A.md"] });
    expect(v.log).toEqual([]);
  });
});

describe("moves and names", () => {
  it("[crit] gives a note taken back the fields it had, not its folder's defaults", async () => {
    const note = "---\nstatus: done\ndue: 2026-10-08\n---\n\n# Call the bank\n";
    const v = vault({ "Tasks/A.md": note }, ["Archive"]);
    // The app's own rule for a moved note (folderYaml.ts): Tasks has fields, Archive none.
    const tasks = [{ key: "status", value: "[todo, done]" }, { key: "due", value: "" }];
    const move = v.host.move;
    v.host.move = async (paths, folder) => {
      const landed = await move(paths, folder);
      for (const m of landed) v.put(m.to.slice(3), conformFrontmatter(v.disk()[m.to.slice(3)], m.from.startsWith("/v/Tasks/") ? tasks : [], folder === "/v/Tasks" ? tasks : []));
      return landed;
    };
    const done = await apply(v, { kind: "move", paths: ["Tasks/A.md"], folder: "Archive" });
    expect(v.disk()["Archive/A.md"]).not.toContain("status");
    v.put("Archive/A.md", `${v.disk()["Archive/A.md"]}Typed in the archive\n`);
    await done.undo();
    expect(v.disk()).toEqual({ "Tasks/A.md": `${note}Typed in the archive\n` });
  });

  it("moves into a folder that wasn't there, and back out of it", async () => {
    const v = vault({ "Tasks/A.md": "a", "B.md": "b" });
    const done = await apply(v, { kind: "move", paths: ["Tasks/A.md", "B.md"], folder: "Archive" });
    expect(v.disk()).toEqual({ "Archive/A.md": "a", "Archive/B.md": "b" });
    await done.undo();
    expect(v.disk()).toEqual({ "Tasks/A.md": "a", "B.md": "b" });
    expect(v.has("Archive")).toBe(false);
  });

  it("gives a note its own name back when a namesake made it \"A 1\"", async () => {
    const v = vault({ "Tasks/A.md": "mine", "Archive/A.md": "old" });
    const done = await apply(v, { kind: "move", paths: ["Tasks/A.md"], folder: "Archive" });
    expect(done.path).toBe("/v/Archive/A 1.md");
    await done.undo();
    expect(v.disk()).toEqual({ "Archive/A.md": "old", "Tasks/A.md": "mine" });
  });

  it("says so when nothing was moved, and leaves no empty folder", async () => {
    const v = vault({});
    await expect(apply(v, { kind: "move", paths: ["Gone.md"], folder: "Archive" })).rejects.toThrow(ApplyError);
    expect(v.has("Archive")).toBe(false);
  });

  it("renames and renames back", async () => {
    const v = vault({ "Work/A.md": "a" });
    const done = await apply(v, { kind: "rename", path: "Work/A.md", to: "Work/Plan.md" });
    expect(v.disk()).toEqual({ "Work/Plan.md": "a" });
    await done.undo();
    expect(v.disk()).toEqual({ "Work/A.md": "a" });
    await expect(apply(v, { kind: "rename", path: "Nope.md", to: "B.md" })).rejects.toThrow(ApplyError);
  });
});

describe("[crit] a card taken back after its files were renamed or moved", () => {
  const moves = (...pairs: [string, string][]) => pairs.map(([from, to]) => ({ from: `/v/${from}`, to: `/v/${to}` }));
  /** The person moves a file in the app: the window hears of it. */
  const shift = (v: Vault, from: string, to: string) => { v.put(to, v.disk()[from]); v.remove(from); };

  it("undoes a change where the note is now", async () => {
    const v = vault({ "A.md": "a\nb\n" });
    const done = await apply(v, { kind: "edit", path: "A.md", before: "a\nb\n", after: "a\nB\n" });
    shift(v, "A.md", "Work/Plan.md");
    await done.undo(moves(["A.md", "Work/A.md"], ["Work/A.md", "Work/Plan.md"]));
    expect(v.disk()).toEqual({ "Work/Plan.md": "a\nb\n" });
  });

  it("undoes fields set before the same notes were moved by another card", async () => {
    const v = vault({ "A.md": "A\n", "B.md": "B\n" });
    const fields = await apply(v, { kind: "fields", paths: ["A.md", "B.md"], fields: [{ key: "status", value: "done" }] });
    await apply(v, { kind: "move", paths: ["A.md", "B.md"], folder: "Archive" });
    await fields.undo(moves(["A.md", "Archive/A.md"], ["B.md", "Archive/B.md"]));
    expect(v.disk()).toEqual({ "Archive/A.md": "A\n", "Archive/B.md": "B\n" });
  });

  it("trashes the new file, and only it, under its new name", async () => {
    const v = vault({});
    const done = await apply(v, { kind: "create", path: "Trips/A.md", content: "a\n" });
    shift(v, "Trips/A.md", "Trips/B.md");
    v.put("Trips/A.md", "someone else's");
    await done.undo(moves(["Trips/A.md", "Trips/B.md"]));
    expect(v.disk()).toEqual({ "Trips/A.md": "someone else's" });
  });

  it("takes a move back with the name given since", async () => {
    const v = vault({ "Tasks/A.md": "a", "Archive/A.md": "old" });
    const done = await apply(v, { kind: "move", paths: ["Tasks/A.md"], folder: "Archive" });
    shift(v, "Archive/A 1.md", "Archive/Mine.md");
    await done.undo(moves(["Archive/A 1.md", "Archive/Mine.md"]));
    expect(v.disk()).toEqual({ "Archive/A.md": "old", "Tasks/Mine.md": "a" });
  });
});

describe("a folder's fields", () => {
  const change: Doable = { kind: "folderFields", folder: "Trips", fields: [{ key: "status", value: "[idea, booked, done]" }] };

  it("are set for new notes there, and taken back", async () => {
    const v = vault({});
    const done = await apply(v, change);
    expect(v.templates()).toMatchObject([{ folders: ["Trips"], fields: [{ key: "status", value: "[idea, booked, done]" }] }]);
    expect(v.has("Trips")).toBe(true);
    await done.undo();
    expect([v.templates(), v.has("Trips")]).toEqual([[], false]);
  });

  it("aren't taken back over a change made since", async () => {
    const v = vault({});
    const done = await apply(v, change);
    await v.host.saveTemplates([]);
    await expect(done.undo()).rejects.toThrow(ApplyError);
  });
});

describe("a card still open after a rename or a move", () => {
  const moved = { from: "/v/Work", to: "/v/Old/Work" };
  const at = (change: AiChange) => changeAfterMove(change, "/v", moved);

  it("follows the files and folders it names", () => {
    expect(at({ kind: "edit", path: "Work/A.md", before: "", after: "x" })).toMatchObject({ path: "Old/Work/A.md" });
    expect(at({ kind: "create", path: "Work/New.md", content: "" })).toMatchObject({ path: "Old/Work/New.md" });
    expect(at({ kind: "rename", path: "Work/A.md", to: "Work/B.md" })).toMatchObject({ path: "Old/Work/A.md", to: "Old/Work/B.md" });
    expect(at({ kind: "move", paths: ["Work/A.md", "B.md"], folder: "Work/Done" })).toMatchObject({ paths: ["Old/Work/A.md", "B.md"], folder: "Old/Work/Done" });
    expect(at({ kind: "fields", paths: ["Work/A.md"], fields: [] })).toMatchObject({ paths: ["Old/Work/A.md"] });
    expect(at({ kind: "folderFields", folder: "Work", fields: [] })).toMatchObject({ folder: "Old/Work" });
  });

  it("leaves the rest as it was", () => {
    expect(at({ kind: "create", path: "New.md", content: "" })).toMatchObject({ path: "New.md" });
    expect(at({ kind: "folderFields", folder: "", fields: [] })).toMatchObject({ folder: "" });
    expect(at({ kind: "edit", path: "Workshop/A.md", before: "", after: "" })).toMatchObject({ path: "Workshop/A.md" });
  });
});
