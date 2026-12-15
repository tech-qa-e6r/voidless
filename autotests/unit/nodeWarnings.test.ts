import { describe, it, expect } from "vitest";
import { addNode, emptyGraph, setParam, type NodeGraph, type NodeKind, type ParamValue } from "../../alt-text-editor/src/automation/nodeGraph";
import { allCardWarnings, cardWarnings, linkMarks, refusalReason, saveFedNodes } from "../../alt-text-editor/src/automation/nodeWarnings";

// What a card says at its foot from how the graph is built (no notes read).

/** Blocks by name → [kind, params]; links as "a>b", "f.yes>m", "f.no>m". */
function build(blocks: Record<string, [NodeKind, Record<string, ParamValue>?]>, links: string[]): { g: NodeGraph; id: Record<string, string> } {
  let g = emptyGraph();
  const id: Record<string, string> = {};
  for (const [name, [kind, params]] of Object.entries(blocks)) {
    const made = addNode(g, kind, 0, 0); g = made.graph;
    id[name] = made.id;
    for (const [k, v] of Object.entries(params ?? {})) g = setParam(g, made.id, k, v);
  }
  for (const l of links) {
    const [a, b] = l.split(">");
    const [from, port] = a.split(".");
    g = { ...g, links: [...g.links, { from: id[from], port: (port ?? "out") as "out" | "yes" | "no", to: id[b] }] };
  }
  return { g, id };
}

describe("Create note one per note, made where its source looks (SA-1)", () => {
  it("says its notes reach the source's other blocks, and which folder to leave out", () => {
    const { g, id } = build({
      s: ["saved"], mk: ["newNote", { folder: "Notes", name: "{{name}} summary" }], m: ["move", { folder: "Archive" }],
    }, ["s>mk", "s>m"]);
    expect(cardWarnings(g, id.mk)).toEqual([
      "The notes it makes are among those “On save” passes on, so its other blocks get them too — to keep them out, add “Notes” to its Except",
    ]);
  });

  it("not when the folder is left out, the source watches elsewhere, the name is one a run, or nothing else gets them", () => {
    const blocks = (src: Record<string, ParamValue>, name = "{{name}} summary") => ({
      s: ["saved", src] as [NodeKind, Record<string, ParamValue>], mk: ["newNote", { folder: "Notes", name }] as [NodeKind, Record<string, ParamValue>], m: ["move", { folder: "Archive" }] as [NodeKind, Record<string, ParamValue>],
    });
    for (const g of [
      build(blocks({ except: ["notes/"] }), ["s>mk", "s>m"]),
      build(blocks({ folder: "Inbox" }), ["s>mk", "s>m"]),
      build(blocks({}, "{{date}}"), ["s>mk", "s>m"]),
      // What it hands on gets them anyway: no other block of the source's does.
      build({ s: ["saved"], mk: ["newNote", { folder: "Notes", name: "{{name}} summary" }], a: ["appendText", { text: "x" }] }, ["s>mk", "mk>a"]),
    ]) expect(allCardWarnings(g.g).size).toBe(0);
  });
});

describe("links a file already has that the canvas no longer draws", () => {
  it("Create note → Move / Rename, straight or through a filter: made again every run (F2)", () => {
    const { g, id } = build({
      v: ["saved"], mk: ["newNote", { folder: "Inbox", name: "{{date}}" }], m: ["move", { folder: "Archive" }],
      f: ["tasks"], r: ["rename"], t: ["trash"],
    }, ["v>mk", "mk>m", "mk>f", "f.yes>r", "mk>t"]);
    expect(cardWarnings(g, id.m)).toEqual(["After Create note it makes the note again on every run — set the folder and the name in Create note itself"]);
    expect(cardWarnings(g, id.r)).toEqual(["After Create note it makes the note again on every run — set the folder and the name in Create note itself"]);
    expect(cardWarnings(g, id.t)[0]).toMatch(/^After Create note it puts the note made — or yours of that name — in the (Trash|Recycle Bin)$/);
  });

  it("Create note on a save → Set field “set” / Edit tags / Template fields: runs on that note every time (F1)", () => {
    const blocks = (source: "saved" | "notes") => build({
      s: [source], mk: ["newNote", { folder: "Journal", name: "{{date}}" }], set: ["setField", { field: "status", value: "open" }],
      tag: ["tagEdit", { tag: "daily" }], tpl: ["template", { file: "Day" }], ok: ["setField", { field: "mood", op: "ifEmpty" }],
    }, ["s>mk", "mk>set", "mk>tag", "mk>tpl", "mk>ok"]);
    const { g, id } = blocks("saved");
    expect(cardWarnings(g, id.set)).toEqual(["After Create note it runs on that note on every run, even one that's there already — pick “set if empty”"]);
    expect(cardWarnings(g, id.tag)).toEqual(["After Create note it runs on that note on every run, even one that's there already — what you take off comes back"]);
    expect(cardWarnings(g, id.tpl)).toHaveLength(1);
    expect(cardWarnings(g, id.ok)).toEqual([]);
    // Once a day on a schedule: the note is set up when it's made.
    expect(allCardWarnings(blocks("notes").g).size).toBe(0);
  });

  it("a filter's “yes” and “no” into one block: it changes nothing (MI-6, SF8)", () => {
    const { g, id } = build({ s: ["notes"], f: ["field", { field: "status", value: "done" }], t: ["trash"] }, ["s>f", "f.yes>t", "f.no>t"]);
    expect(cardWarnings(g, id.f)).toEqual([expect.stringMatching(/^“yes” and “no” both lead to “To (Trash|Recycle Bin)” — the filter changes nothing$/)]);
  });

  it("Ticked links in any note → No links to it: “yes” never gets one (SF5)", () => {
    const anywhere = build({ c: ["checked", { anywhere: true }], o: ["orphan"] }, ["c>o"]);
    expect(cardWarnings(anywhere.g, anywhere.id.o)).toEqual(["Every note from Ticked links in any note is linked from its tick — none goes to “yes”"]);
    const one = build({ c: ["checked", { file: "Todo" }], o: ["orphan"] }, ["c>o"]);
    expect(cardWarnings(one.g, one.id.o)).toEqual([]); // that note's own ticks don't count (nodeRun)
  });
});

describe("blocks that say the same thing on every save (SF3)", () => {
  const one = (source: NodeKind, kind: NodeKind, params: Record<string, ParamValue> = {}) => {
    const { g, id } = build({ s: [source], d: [kind, params] }, ["s>d"]);
    return cardWarnings(g, id.d);
  };
  it("On save → Date by change, or Untouched: a note just saved was changed today", () => {
    const said = ["A note just saved was changed today — on a save this always says the same; use On schedule"];
    expect(one("saved", "date", { which: "changed" })).toEqual(said);
    expect(one("saved", "stale")).toEqual(said);
  });
  it("Made today → Date: made and changed today", () => {
    expect(one("created", "date", { which: "created" })).toEqual(["Notes from Made today were made and changed today — on a save this always says the same; use On schedule"]);
  });
  it("not On save → Date by the day it was made, nor a schedule", () => {
    expect(one("saved", "date", { which: "created" })).toEqual([]);
    expect(one("notes", "date", { which: "changed" })).toEqual([]);
  });
});

describe("a list a save adds to and only a save takes from (SF4, MI-7)", () => {
  const LEAVES = "A note leaves this list only when it's saved itself — link On schedule into the same filter";
  const MIXED = "A save adds to this list, the schedule writes it anew from its own folder — they watch different notes";
  it("On save → Date → List warns; through a Tag it doesn't; a schedule into the same Date neither", () => {
    const dated = build({ s: ["saved"], d: ["date"], l: ["list", { file: "L" }] }, ["s>d", "d.yes>l"]);
    expect(cardWarnings(dated.g, dated.id.l)).toEqual([LEAVES]);
    const tagged = build({ s: ["saved"], f: ["tag", { tag: "x" }], l: ["list", { file: "L" }] }, ["s>f", "f.yes>l"]);
    expect(cardWarnings(tagged.g, tagged.id.l)).toEqual([]);
    const both = build({ s: ["saved", { folder: "P" }], n: ["notes", { folder: "P" }], d: ["date"], l: ["list", { file: "L" }] }, ["s>d", "n>d", "d.yes>l"]);
    expect(cardWarnings(both.g, both.id.l)).toEqual([]);
  });
  it("a schedule and a save over different folders into one list", () => {
    const apart = build({ n: ["notes", { folder: "Projects" }], s: ["saved"], l: ["list", { file: "L" }] }, ["n>l", "s>l"]);
    expect(cardWarnings(apart.g, apart.id.l)).toEqual([MIXED]);
    const same = build({ n: ["notes", { folder: "Projects" }], s: ["saved", { folder: "projects/" }], l: ["list", { file: "L" }] }, ["n>l", "s>l"]);
    expect(cardWarnings(same.g, same.id.l)).toEqual([]);
  });
});

describe("AI on its source's own trigger (SA-5)", () => {
  it("On save → AI: says it runs only on Run now — and how to run it on one note", () => {
    const saved = build({ s: ["saved"], a: ["ai"] }, ["s>a"]);
    expect(cardWarnings(saved.g, saved.id.a)[0]).toMatch(/^Doesn't run on a save or a schedule — only on Run now; add a From (⌘P|Ctrl\+P) block to run it on one note$/);
    const withCommand = build({ s: ["saved"], k: ["command"], a: ["ai"] }, ["s>a", "k>a"]);
    expect(cardWarnings(withCommand.g, withCommand.id.a)[0]).toMatch(/^Doesn't run on a save or a schedule — only on Run now and (⌘P|Ctrl\+P)$/);
    const command = build({ k: ["command"], a: ["ai"] }, ["k>a"]);
    expect(cardWarnings(command.g, command.id.a)).toEqual([]);
  });
});

describe("a Folder filter that can't split what its source watches (SF7)", () => {
  const card = (src: Record<string, ParamValue>, folder: string) => {
    const { g, id } = build({ s: ["saved", src], f: ["folder", { folder }] }, ["s>f"]);
    return cardWarnings(g, id.f);
  };
  it("the source's folder inside the filter's: “no” never gets a note", () => {
    expect(card({ folder: "Projects" }, "Projects")).toEqual(["Every note here is in “Projects” — “no” never gets one"]);
    expect(card({ folder: "Projects/A" }, "projects")).toEqual(["Every note here is in “projects” — “no” never gets one"]);
  });
  it("the filter's folder outside the source's, or in its Except: “yes” never gets one", () => {
    expect(card({ folder: "Projects", except: ["Projects/Archive"] }, "Projects/Archive")).toEqual(["No note here is in “Projects/Archive” — “yes” never gets one"]);
    expect(card({ folder: "Projects" }, "Other")).toEqual(["No note here is in “Other” — “yes” never gets one"]);
  });
  it("a folder inside the one watched splits it: nothing said", () => {
    expect(card({ folder: "" }, "Projects")).toEqual([]);
    expect(card({ folder: "Projects" }, "Projects/A")).toEqual([]);
  });
});

describe("saveFedNodes — the cards whose counts are Run now's, not a save's (MI-9)", () => {
  it("Ticked links in any note feeds them too; of one note it doesn't", () => {
    const anywhere = build({ c: ["checked", { anywhere: true }], m: ["move"] }, ["c>m"]);
    expect(saveFedNodes(anywhere.g).get(anywhere.id.m)).toBe("ticks");
    const file = build({ c: ["checked", { file: "Todo" }], m: ["move"] }, ["c>m"]);
    expect(saveFedNodes(file.g).has(file.id.m)).toBe(false);
    const saved = build({ s: ["saved"], c: ["checked", { anywhere: true }], m: ["move"] }, ["s>m", "c>m"]);
    expect(saveFedNodes(saved.g).get(saved.id.m)).toBe("saved");
  });
});

describe("linkMarks — the block search for a link let go", () => {
  it("after Create note: Move, Rename, To Trash are off, with why; Add text is fine", () => {
    const { g, id } = build({ s: ["notes"], mk: ["newNote", { folder: "J", name: "{{date}}" }] }, ["s>mk"]);
    const marks = linkMarks(g, id.mk, "out", ["move", "rename", "trash", "appendText"]);
    expect(marks.get("move")).toEqual({ refused: "Not after Create note — it sets the folder and the name itself" });
    expect(marks.has("trash") && marks.has("rename")).toBe(true);
    expect(marks.has("appendText")).toBe(false);
  });
  it("after On save: Date (by change) is dimmed with what its card would say, Tag isn't", () => {
    const { g, id } = build({ s: ["saved"] }, []);
    const marks = linkMarks(g, id.s, "out", ["date", "tag"]);
    expect(marks.get("date")).toEqual({ warn: "A note just saved was changed today — on a save this always says the same; use On schedule" });
    expect(marks.has("tag")).toBe(false);
  });
});

// ── Review of the node fixes, 11.11.2026 ──

describe("refusalReason — why a link wasn't made where it was asked for (ui-1)", () => {
  it("Create note into Move; a filter's other side into the block its one side feeds; nothing for a link that's fine", () => {
    const { g, id } = build({ mk: ["newNote"], m: ["move"], f: ["tag", { tag: "x" }], t: ["trash"], a: ["appendText"] }, ["f.yes>t"]);
    expect(refusalReason(g, id.mk, "out", id.m)).toBe("Not after Create note — it sets the folder and the name itself");
    expect(refusalReason(g, id.f, "no", id.t)).toBe("The filter's other side leads here already — with both, it would split nothing");
    expect(refusalReason(g, id.mk, "out", id.a)).toBeNull();
    // Refused for a reason that shows (a loop, the same link twice): nothing to say.
    expect(refusalReason(g, id.f, "yes", id.t)).toBeNull();
  });
});

describe("AI: the ⌘P it names is one that reaches it (ui-3)", () => {
  it("From ⌘P elsewhere in the graph: says to link it into the AI", () => {
    const { g, id } = build({ s: ["saved", { folder: "Inbox" }], a: ["ai"], k: ["command"], te: ["tagEdit", { tag: "x" }] }, ["s>a", "k>te"]);
    expect(cardWarnings(g, id.a)[0]).toMatch(/^Doesn't run on a save or a schedule — only on Run now; link From (⌘P|Ctrl\+P) into it to run it on one note$/);
  });
});

describe("a schedule and a save into one list: only a save it doesn't cover warns (ui-4)", () => {
  const MIXED = "A save adds to this list, the schedule writes it anew from its own folder — they watch different notes";
  const card = (sched: Record<string, ParamValue>, save: Record<string, ParamValue>) => {
    const { g, id } = build({ n: ["notes", sched], s: ["saved", save], f: ["tag", { tag: "todo" }], l: ["list", { file: "Todo" }] }, ["n>f", "s>f", "f.yes>l"]);
    return cardWarnings(g, id.l);
  };
  it("the whole vault on schedule, Inbox on save: fine", () => expect(card({ folder: "" }, { folder: "Inbox" })).toEqual([]));
  it("Inbox on schedule, the whole vault on save: warns", () => expect(card({ folder: "Inbox" }, { folder: "" })).toEqual([MIXED]));
  it("the vault but Inbox on schedule, Inbox on save: warns", () => expect(card({ folder: "", except: ["Inbox"] }, { folder: "Inbox" })).toEqual([MIXED]));
});

describe("Create note behind the same gate as the source's other action (ui-5)", () => {
  it("Folder(Meetings) before both: its notes never get there — nothing said", () => {
    const { g, id } = build({
      s: ["saved"], f: ["folder", { folder: "Meetings" }], mk: ["newNote", { folder: "Summaries", name: "{{name}} summary" }], set: ["setField", { field: "status", value: "processed" }],
    }, ["s>f", "f.yes>mk", "f.yes>set"]);
    expect(cardWarnings(g, id.mk)).toEqual([]);
  });
  it("an action straight from the source beside the gate: said", () => {
    const { g, id } = build({
      s: ["saved"], f: ["tag", { tag: "meeting" }], mk: ["newNote", { folder: "Summaries", name: "{{name}} summary" }], set: ["setField", { field: "status", value: "seen" }],
    }, ["s>f", "f.yes>mk", "s>set"]);
    expect(cardWarnings(g, id.mk)).toHaveLength(1);
  });
});

describe("a list after From ⌘P → Date: it names ⌘P, not a save (ui-9)", () => {
  it("says the note leaves when ⌘P is run on it", () => {
    const { g, id } = build({ k: ["command"], d: ["date", { which: "changed", op: "older", days: 30 }], l: ["list", { file: "Old" }] }, ["k>d", "d.yes>l"]);
    expect(cardWarnings(g, id.l)).toEqual([expect.stringMatching(/^A note leaves this list only when you run (⌘P|Ctrl\+P) on it — link On schedule into the same filter$/)]);
  });
});
