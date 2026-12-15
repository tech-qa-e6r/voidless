import { describe, it, expect } from "vitest";
import {
  boardColumns, fieldOptions, sortCards, sortRecords, compareFieldValues, reorderCards, updateBaseKeys, resolveVaultPath, movedPath,
  remapBaseAfterMove, recordMatches, withoutForeignFields, EMPTY_GROUP, boardField,
} from "../../alt-text-editor/src/base/boardState";
import { valueChoiceColor } from "../../alt-text-editor/src/templateFields";
import { TAG_PALETTE } from "../../alt-text-editor/src/tableOps";
import { parseBase } from "../../alt-text-editor/src/base/parseBase";
import type { BaseRecord } from "../../alt-text-editor/src/base/types";

const rec = (name: string, fm: Record<string, string> = {}): BaseRecord =>
  ({ _path: `/v/b/${name}.md`, _name: name, _folder: "", ...fm });

describe("boardColumns", () => {
  it("shows every template option even without cards, in option order", () => {
    expect(boardColumns([rec("a", { Status: "done" })], "Status", ["todo", "doing", "done"]))
      .toEqual(["todo", "doing", "done"]);
  });
  it("keeps the note's spelling, appends values the template lacks, then the no-value column", () => {
    const recs = [rec("a", { Status: "In Progress" }), rec("b", { Status: "blocked" }), rec("c")];
    expect(boardColumns(recs, "Status", ["todo", "in progress"]))
      .toEqual(["todo", "In Progress", "blocked", EMPTY_GROUP]);
  });
  it("no options and no cards → a single no-value column", () => {
    expect(boardColumns([], "Status", null)).toEqual([EMPTY_GROUP]);
  });
});

describe("sortCards", () => {
  const recs = [rec("b", { P: "low" }), rec("a", { P: "high" }), rec("c"), rec("d", { P: "high" })];
  it("by a field with options: in option order, blanks last, title breaks ties", () => {
    expect(sortCards(recs, "P", ["high", "low"], []).map((r) => r._name)).toEqual(["a", "d", "b", "c"]);
  });
  it("by a free field: natural order", () => {
    const n = [rec("x", { n: "10" }), rec("y", { n: "2" })];
    expect(sortCards(n, "n", null, []).map((r) => r._name)).toEqual(["y", "x"]);
  });
  it("manual: saved positions first, the rest by title", () => {
    const order = ["/v/b/d.md", "/v/b/b.md"];
    expect(sortCards(recs, "", null, order).map((r) => r._name)).toEqual(["d", "b", "a", "c"]);
  });
  it("reversed: the last option on top — a template listing Low…ASAP puts blockers first; blanks still last, ties A→Z", () => {
    const sev = ["Low", "Medium", "High", "A$AP"];
    const cards = [
      rec("Заказ балоклавы", { S: "Low" }), rec("Написать ванклик аппу", { S: "A$AP" }), rec("ресерч", { S: "Medium" }),
      rec("Начать автотесты", { S: "Medium" }), rec("Задать интерфейс", { S: "High" }), rec("без оценки"),
    ];
    const names = (dir: "asc" | "desc") => sortCards(cards, "S", sev, [], dir).map((r) => r._name);
    expect(names("asc")).toEqual(["Заказ балоклавы", "Начать автотесты", "ресерч", "Задать интерфейс", "Написать ванклик аппу", "без оценки"]);
    expect(names("desc")).toEqual(["Написать ванклик аппу", "Задать интерфейс", "Начать автотесты", "ресерч", "Заказ балоклавы", "без оценки"]);
  });
  it("manual has no direction", () => {
    const order = ["/v/b/d.md", "/v/b/b.md"];
    expect(sortCards(recs, "", null, order, "desc").map((r) => r._name)).toEqual(["d", "b", "a", "c"]);
  });
});

describe("reorderCards", () => {
  const shown = ["A", "B", "C", "D"];
  it("drops before a card", () => {
    expect(reorderCards([], shown, "D", "B", ["A", "B"])).toEqual(["A", "D", "B", "C"]);
  });
  it("drops at the end of a column", () => {
    expect(reorderCards([], shown, "A", null, ["C", "D"])).toEqual(["B", "C", "D", "A"]);
    expect(reorderCards([], shown, "D", null, ["A", "B"])).toEqual(["A", "B", "D", "C"]);
  });
  it("into an empty column → the end", () => {
    expect(reorderCards([], shown, "A", null, [])).toEqual(["B", "C", "D", "A"]);
  });
  it("keeps hidden (filtered-out) cards of the old order", () => {
    expect(reorderCards(["X", "A"], ["A", "B"], "B", "A", ["A", "B"])).toEqual(["B", "A", "X"]);
  });
});

describe("updateBaseKeys", () => {
  const base = "folder: Tasks\n# comment\ngroupBy: Status\ncardOrder:\n  - \"a.md\"\n";
  it("replaces in place, appends new keys, round-trips through parseBase", () => {
    const out = updateBaseKeys(base, { groupBy: "Priority", sortBy: "Status", cardOrder: ["b.md", "a.md"] });
    expect(out).toBe("folder: Tasks\n# comment\ngroupBy: Priority\ncardOrder:\n  - \"b.md\"\n  - \"a.md\"\nsortBy: Status\n");
    const cfg = parseBase(out);
    expect(cfg.groupBy).toBe("Priority");
    expect(cfg.cardOrder).toEqual(["b.md", "a.md"]);
    expect(cfg.sortBy).toBe("Status");
  });
  it("the sort's direction: written as sortDir, read back, removed when ascending", () => {
    const out = updateBaseKeys(base, { sortBy: "Severity", sortDir: "desc" });
    expect(parseBase(out).sortDir).toBe("desc");
    expect(parseBase(updateBaseKeys(out, { sortDir: null })).sortDir).toBeUndefined();
  });
  it("null removes a key with its list", () => {
    expect(updateBaseKeys(base, { cardOrder: null, groupBy: null })).toBe("folder: Tasks\n# comment\n");
  });
  it("works inside --- fences", () => {
    expect(updateBaseKeys("---\nfolder: x\n---\n", { defaultView: "cards" })).toBe("---\nfolder: x\ndefaultView: cards\n---\n");
  });
});

describe("resolveVaultPath", () => {
  it("the vault root: '.', '', './' and a trailing slash on the vault", () => {
    for (const f of [".", "", "./", " . "]) expect(resolveVaultPath("/v", f)).toBe("/v");
    expect(resolveVaultPath("/v/", ".")).toBe("/v");
  });
  it("relative paths join without '/./' or '//'", () => {
    expect(resolveVaultPath("/v", "Work/Board/")).toBe("/v/Work/Board");
    expect(resolveVaultPath("/v", "./note.md")).toBe("/v/note.md");
    expect(resolveVaultPath("/v", "Work//./x.md")).toBe("/v/Work/x.md");
  });
  it("absolute paths (old boards) stay as they are", () => {
    expect(resolveVaultPath("/v", "/elsewhere/Board/")).toBe("/elsewhere/Board");
    expect(resolveVaultPath("C:\\v", "C:\\v\\Work")).toBe("C:\\v\\Work");
  });
  // As it read before: trailing slashes off by a regex, tried from every slash of a long run.
  const oldResolve = (vaultPath: string, p: string) => {
    const trimmed = p.trim().replace(/[\\/]+$/, "");
    if (/^(\/|[A-Za-z]:[\\/])/.test(trimmed.trim())) return trimmed;
    const rel = trimmed.split(/[\\/]+/).filter((s) => s && s !== ".").join("/");
    const vault = vaultPath.replace(/[\\/]+$/, "");
    return rel ? `${vault}/${rel}` : vault;
  };
  it("any path resolves as before", () => {
    const parts = ["/", "\\", "a", "b", ".", "..", " ", "C:", "x.md", "//"];
    let seed = 9;
    const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
    const pick = (n: number) => Array.from({ length: n }, () => parts[Math.floor(next() * parts.length)]).join("");
    for (let n = 0; n < 4000; n++) {
      const vault = ["/v", "/v/", "C:\\v", "C:\\v\\\\", "/"][n % 5];
      const p = pick(Math.floor(next() * 8));
      expect(resolveVaultPath(vault, p), JSON.stringify([vault, p])).toBe(oldResolve(vault, p));
    }
  });
  it("a folder of a long run of slashes resolves at once", () => {
    const t0 = performance.now();
    expect(resolveVaultPath("/v", "/".repeat(80_000) + "x")).toBe("/".repeat(80_000) + "x");
    expect(resolveVaultPath("/v", "a" + "\\".repeat(80_000) + "b" + "/".repeat(80_000))).toBe("/v/a/b");
    expect(performance.now() - t0).toBeLessThan(200);
  });
});

describe("movedPath", () => {
  it("follows a moved file or folder, not a same-prefix sibling", () => {
    expect(movedPath("/v/a.md", "/v/a.md", "/v/b.md")).toBe("/v/b.md");
    expect(movedPath("/v/Work/x.md", "/v/Work", "/v/Job")).toBe("/v/Job/x.md");
    expect(movedPath("/v/Workshop/x.md", "/v/Work", "/v/Job")).toBe("/v/Workshop/x.md");
  });
});

describe("remapBaseAfterMove", () => {
  const board = 'folder: "Work/Board"\ngroupBy: status\ncardOrder:\n  - "Work/Board/b.md"\n  - "Work/Board/a.md"\n';
  it("renaming the board's folder re-points folder and card order", () => {
    expect(remapBaseAfterMove(board, "/v", "/v/Work", "/v/Job")).toBe(
      'folder: "Job/Board"\ngroupBy: status\ncardOrder:\n  - "Job/Board/b.md"\n  - "Job/Board/a.md"\n',
    );
  });
  it("a renamed card keeps its place in the manual order", () => {
    expect(remapBaseAfterMove(board, "/v", "/v/Work/Board/a.md", "/v/Work/Board/c.md")).toBe(
      'folder: "Work/Board"\ngroupBy: status\ncardOrder:\n  - "Work/Board/b.md"\n  - "Work/Board/c.md"\n',
    );
  });
  it("unrelated moves and the vault-root board leave the text alone", () => {
    expect(remapBaseAfterMove(board, "/v", "/v/Other", "/v/Else")).toBe(board);
    const root = "folder: .\ncolumns:\n  - status\n";
    expect(remapBaseAfterMove(root, "/v", "/v/Work", "/v/Job")).toBe(root);
  });
  it("an absolute folder (old boards) stays absolute; ./ entries (old root boards) resolve", () => {
    expect(remapBaseAfterMove("folder: /v/Work\n", "/v", "/v/Work", "/v/Job")).toBe("folder: /v/Job\n");
    expect(remapBaseAfterMove('folder: .\ncardOrder:\n  - "./a.md"\n', "/v", "/v/a.md", "/v/z.md"))
      .toBe('folder: .\ncardOrder:\n  - "z.md"\n');
  });
});

describe("recordMatches", () => {
  const r: BaseRecord = { _path: "/Users/me/Documents/vault/Work/Plan.md", _name: "Plan", _folder: "Work", status: "In Progress", tags: ["urgent", "q3"] };
  it("matches the title, the folder and field values, case-insensitively", () => {
    for (const q of ["plan", "work", "progress", "URGENT", " q3 "]) expect(recordMatches(r, q)).toBe(true);
  });
  it("not the file's full path — the vault's location would match every card", () => {
    for (const q of ["users", "documents", "vault", ".md"]) expect(recordMatches(r, q)).toBe(false);
  });
  it("an empty filter matches everything", () => {
    expect(recordMatches(r, "  ")).toBe(true);
  });
});

describe("sortRecords / compareFieldValues", () => {
  const names = (rs: BaseRecord[]) => rs.map((r) => r._name);
  it("dates in the Insert-date order sort by the day, not as text", () => {
    // 10 Jan, 9 Sep, 2 Feb — as text it came out 02/02, 09/09, 10/01.
    const rs = [rec("a", { due: "10/01/2026" }), rec("b", { due: "09/09/2026" }), rec("c", { due: "02/02/2026" })];
    expect(names(sortRecords(rs, "due", "asc"))).toEqual(["a", "c", "b"]);
    expect(names(sortCards(rs, "due", null, []))).toEqual(["a", "c", "b"]);
  });
  it("US dates when some only read month-first; ISO dates too", () => {
    const us = [rec("a", { d: "12/25/2026" }), rec("b", { d: "02/01/2026" })];
    expect(names(sortRecords(us, "d", "asc"))).toEqual(["b", "a"]);
    expect(compareFieldValues("2026-10-01", "2026-09-30")).toBeGreaterThan(0);
  });
  it("numbers with spaces by value; blanks last in both directions", () => {
    const rs = [rec("a", { n: "1 234" }), rec("b", { n: "999" }), rec("c"), rec("d", { n: "-5" })];
    expect(names(sortRecords(rs, "n", "asc"))).toEqual(["d", "b", "a", "c"]);
    expect(names(sortRecords(rs, "n", "desc"))).toEqual(["a", "b", "d", "c"]);
  });
  it("English thousands: $1,200 after $950 (it was read as 1.2)", () => {
    const rs = [rec("a", { p: "$1,200" }), rec("b", { p: "$950" }), rec("c", { p: "$15,000" }), rec("d", { p: "$80" })];
    expect(names(sortRecords(rs, "p", "asc"))).toEqual(["d", "b", "a", "c"]);
  });
  it("a field with template options sorts in option order", () => {
    const rs = [rec("a", { s: "done" }), rec("b", { s: "todo" }), rec("c", { s: "Doing" })];
    expect(names(sortRecords(rs, "s", "asc", ["todo", "doing", "done"]))).toEqual(["b", "c", "a"]);
    expect(names(sortRecords(rs, "s", "desc", ["todo", "doing", "done"]))).toEqual(["a", "c", "b"]);
  });
  it("ties go by title A→Z in both directions", () => {
    const rs = [rec("b", { s: "done" }), rec("a", { s: "done" }), rec("c", { s: "todo" })];
    expect(names(sortRecords(rs, "s", "asc", ["todo", "done"]))).toEqual(["c", "a", "b"]);
    expect(names(sortRecords(rs, "s", "desc", ["todo", "done"]))).toEqual(["a", "b", "c"]);
    expect(names(sortRecords([rec("y", { n: "5" }), rec("x", { n: "5" }), rec("z", { n: "1" })], "n", "desc"))).toEqual(["x", "y", "z"]);
  });
});

describe("withoutForeignFields", () => {
  // A board over _trash (template field "1") with subfolders that have templates of
  // their own: я → Priority, Я 1 → Status.
  const keysFor = (r: BaseRecord) => (r._folder === "я" ? ["Priority"] : r._folder === "Я 1" ? ["Status"] : ["1"]);
  const recs: BaseRecord[] = [
    { _path: "/v/_trash/a.md", _name: "a", _folder: "", "1": "2" },
    { _path: "/v/_trash/я/b.md", _name: "b", _folder: "я", Priority: "3", "1": "3", due: "01/10/2026" },
    { _path: "/v/_trash/Я 1/c.md", _name: "c", _folder: "Я 1", Status: "w" },
  ];
  it("drops the fields a subfolder's own template gives its notes, keeps the board's and hand-typed ones", () => {
    expect(withoutForeignFields(recs, ["1"], keysFor)).toEqual([
      recs[0],
      { _path: "/v/_trash/я/b.md", _name: "b", _folder: "я", "1": "3", due: "01/10/2026" },
      { _path: "/v/_trash/Я 1/c.md", _name: "c", _folder: "Я 1" },
    ]);
  });
  it("leaves untouched notes as they are, and a board without a template hides nothing", () => {
    expect(withoutForeignFields(recs, ["1"], keysFor)[0]).toBe(recs[0]);
    expect(withoutForeignFields(recs, [], keysFor)).toBe(recs);
  });
  it("a field both templates define is the board's too", () => {
    expect(withoutForeignFields([recs[2]], ["Status"], keysFor)).toEqual([recs[2]]);
  });
});

describe("fieldOptions", () => {
  const tpl = [{ key: "Status", value: "[Backlog, Prepare, In Progress, Done]" }];
  it("takes the notes' own template when the board's folder has none", () => {
    const recs = [rec("a", { Status: "Done" }), rec("b", { Status: "Backlog" })];
    const opts = fieldOptions("Status", [], recs, () => tpl);
    expect(opts).toEqual(["Backlog", "Prepare", "In Progress", "Done"]);
    expect(boardColumns(recs, "Status", opts)).toEqual(["Backlog", "Prepare", "In Progress", "Done"]);
  });
  it("prefers the board folder's template", () => {
    expect(fieldOptions("Status", [{ key: "Status", value: "[a, b]" }], [rec("x", {})], () => tpl)).toEqual(["a", "b"]);
  });
  it("is null when no template defines the field", () => {
    expect(fieldOptions("Status", [], [rec("x", {})], () => [])).toBeNull();
  });
});

describe("choice colours on the board — the YAML window's, as in the fields panel", () => {
  const status = { key: "status", value: "[todo, In Progress, done]", colors: { done: "#123456" } };
  const rec = (path: string): BaseRecord => ({ _path: path, _name: path, status: "x" });

  it("boardField finds the field as fieldOptions finds its options: the board's, else the notes' own", () => {
    expect(boardField("status", [status], [], () => [])).toBe(status);
    const own = { key: "status", value: "[a, b]" };
    expect(boardField("status", [], [rec("/v/T/n.md")], () => [own])).toBe(own);
    expect(boardField("status", [], [rec("/v/n.md")], () => [])).toBeNull();
    expect(fieldOptions("status", [], [rec("/v/T/n.md")], () => [own])).toEqual(["a", "b"]);
  });

  it("a column's or a card's value takes its choice's colour, case aside; others none", () => {
    expect(valueChoiceColor(status, "done")).toBe("#123456");
    expect(valueChoiceColor(status, "in progress")).toBe(TAG_PALETTE[1]);
    expect(valueChoiceColor(status, "TODO")).toBe(TAG_PALETTE[0]);
    expect(valueChoiceColor(status, "archived")).toBeNull();
    expect(valueChoiceColor(status, EMPTY_GROUP)).toBeNull();
    expect(valueChoiceColor({ key: "due", value: "{{date}}" }, "2026-10-03")).toBeNull();
    expect(valueChoiceColor(null, "done")).toBeNull();
  });

  it("a rating of symbols works as any choices do", () => {
    const rating = { key: "Rating", value: "[–, ★, ★★, ★★★, ★★★★, ★★★★★]" };
    expect(valueChoiceColor(rating, "★★★")).toBe(TAG_PALETTE[3]);
    expect(valueChoiceColor(rating, "–")).toBe(TAG_PALETTE[0]);
  });
});
