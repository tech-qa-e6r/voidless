import { describe, it, expect } from "vitest";
import {
  setFmField,
  removeFmField,
  getFmFieldRaw,
  fmFieldHasLines,
  addMissingFields,
  emptyBodyPad,
  resolveWikiLink,
} from "../../alt-text-editor/src/editorUtils";
import { parseFrontmatter } from "../../alt-text-editor/src/base/frontmatter";

// These helpers exist specifically to NOT flatten YAML the way parseFmFields does.
// The headline guarantee: editing one key must never destroy a list/multiline value
// of another key (the bulk-fill / template-sync data-loss bug from the 17.06 review).

const withList = `---
title: Note
tags:
  - work
  - idea
status: open
---
Body text here
`;

describe("setFmField", () => {
  it("preserves a list value of another key when updating a scalar", () => {
    const out = setFmField(withList, "status", "done");
    expect(out).toContain("  - work");
    expect(out).toContain("  - idea");
    expect(getFmFieldRaw(out, "status")).toBe("done");
    expect(out.endsWith("Body text here\n")).toBe(true);
  });

  it("updates an existing scalar in place (no duplicate key)", () => {
    const out = setFmField("---\nstatus: open\n---\nx", "status", "done");
    expect(out).toBe("---\nstatus: done\n---\nx");
  });

  it("appends a missing key, keeping existing fields", () => {
    const out = setFmField("---\ntitle: A\n---\nx", "status", "new");
    expect(out).toBe("---\ntitle: A\nstatus: new\n---\nx");
  });

  it("replaces a list-valued key with a scalar (drops only its own children)", () => {
    const out = setFmField(withList, "tags", "single");
    expect(out).toContain("tags: single");
    expect(out).not.toContain("- work");
    expect(out).toContain("title: Note");
    expect(out).toContain("status: open");
  });

  it("creates frontmatter when the file has none, preserving the body", () => {
    const out = setFmField("Just a body", "status", "open");
    expect(out).toBe("---\nstatus: open\n---\nJust a body");
  });
});

describe("removeFmField", () => {
  it("removes a key and its list children, preserving the rest", () => {
    const out = removeFmField(withList, "tags");
    expect(out).not.toContain("- work");
    expect(out).toContain("title: Note");
    expect(out).toContain("status: open");
  });

  it("strips the whole block when the last field is removed", () => {
    const out = removeFmField("---\nstatus: open\n---\nBody", "status");
    expect(out).toBe("Body");
  });

  it("is a no-op when the key is absent", () => {
    const src = "---\ntitle: A\n---\nB";
    expect(removeFmField(src, "missing")).toBe(src);
  });
});

// Obsidian and other tools write lists at column 0 ("tags:\n- a"), and a list may have a
// blank line in it: those lines are the key's too, or a new value left them behind as
// stray "- …" lines and broke the note's properties.
describe("lists without indentation, blank lines inside", () => {
  const flat = "---\ntitle: Note\ntags:\n- work\n- idea\nstatus: open\n---\nBody\n";

  it("setFmField replaces an unindented list whole", () => {
    expect(setFmField(flat, "tags", "[a, b]")).toBe("---\ntitle: Note\ntags: [a, b]\nstatus: open\n---\nBody\n");
  });

  it("removeFmField removes an unindented list whole", () => {
    expect(removeFmField(flat, "tags")).toBe("---\ntitle: Note\nstatus: open\n---\nBody\n");
  });

  it("a blank line inside a list belongs to it", () => {
    const doc = "---\ntags:\n  - a\n\n  - b\nstatus: open\n---\nx";
    expect(setFmField(doc, "tags", "c")).toBe("---\ntags: c\nstatus: open\n---\nx");
    expect(removeFmField("---\ntags:\n- a\n\n- b\nstatus: open\n---\nx", "tags")).toBe("---\nstatus: open\n---\nx");
  });

  it("a blank line before the next key, or ending the YAML, stays", () => {
    expect(setFmField("---\ntags:\n- a\n\nstatus: open\n---\nx", "tags", "c")).toBe("---\ntags: c\n\nstatus: open\n---\nx");
    expect(setFmField("---\ntitle: A\ntags:\n- a\n- b\n\n---\nx", "tags", "c")).toBe("---\ntitle: A\ntags: c\n\n---\nx");
  });

  it("a list as the last key", () => {
    const doc = "---\ntitle: A\ntags:\n- a\n- b\n---\nx";
    expect(setFmField(doc, "tags", "[c]")).toBe("---\ntitle: A\ntags: [c]\n---\nx");
    expect(removeFmField(doc, "tags")).toBe("---\ntitle: A\n---\nx");
    expect(removeFmField("---\ntags:\n- a\n- b\n---\nx", "tags")).toBe("x");
  });

  it("an inline value followed by a key: only its own line", () => {
    const doc = "---\ntags: [a]\nstatus: open\n---\nx";
    expect(setFmField(doc, "tags", "[b]")).toBe("---\ntags: [b]\nstatus: open\n---\nx");
    expect(removeFmField(doc, "tags")).toBe("---\nstatus: open\n---\nx");
  });

  it("the next key's own list isn't taken", () => {
    const doc = "---\ntags:\n- a\naliases:\n- Plan\n---\nx";
    expect(setFmField(doc, "tags", "b")).toBe("---\ntags: b\naliases:\n- Plan\n---\nx");
    expect(removeFmField(doc, "aliases")).toBe("---\ntags:\n- a\n---\nx");
  });

  it("CRLF line ends", () => {
    const doc = "---\r\ntitle: A\r\ntags:\r\n- a\r\n\r\n- b\r\nstatus: open\r\n---\r\nBody\r\n";
    const out = setFmField(doc, "tags", "c");
    expect(out).not.toMatch(/- [ab]/);
    expect(out).toContain("tags: c");
    expect(out).toContain("status: open");
    expect(removeFmField(doc, "tags")).not.toMatch(/- [ab]|tags/);
  });

  // "- …" lines at column 0 under a key WITH a value aren't its list (invalid YAML the
  // panel hides): editing the key left them be, they went with it silently.
  it("column-0 \"- …\" lines under a key with a value aren't its own", () => {
    const doc = "---\nDate: 28/10/2026\n- bought milk\n- called mom\n---\nx";
    expect(setFmField(doc, "Date", "29/10/2026")).toBe("---\nDate: 29/10/2026\n- bought milk\n- called mom\n---\nx");
    expect(removeFmField(doc, "Date")).toBe("---\n- bought milk\n- called mom\n---\nx");
  });

  // Left under a list key above, they'd be its items: "tags:\n  - a" read [a, bought milk].
  it("removing the key, its stray \"- …\" lines go too when a list key above would take them", () => {
    const doc = "---\ntags:\n  - a\nDate: 28/10\n- bought milk\n---\nx";
    expect(removeFmField(doc, "Date")).toBe("---\ntags:\n  - a\n---\nx");
    expect(parseFrontmatter(removeFmField(doc, "Date"))).toEqual({ tags: ["a"] });
    expect(removeFmField("---\ntags:\n- a\n# old\nDate: 1\n- x\n\n- y\nstatus: o\n---\n", "Date")).toBe("---\ntags:\n- a\n# old\nstatus: o\n---\n");
    expect(removeFmField("---\nstatus:\nDate: 1\n- x\n---\n", "Date")).toBe("---\nstatus:\n---\n");
  });

  it("…and stay when nothing above would take them", () => {
    expect(removeFmField("---\nstatus: open\nDate: 1\n- x\n---\n", "Date")).toBe("---\nstatus: open\n- x\n---\n");
    expect(removeFmField("---\ntags:\n- a\nnote\nDate: 1\n- x\n---\n", "Date")).toBe("---\ntags:\n- a\nnote\n- x\n---\n");
  });

  it("indented lines stay a key's own, value or not; a comment for a value takes a list", () => {
    expect(setFmField("---\nnote: a\n  b\nstatus: x\n---\n", "note", "c")).toBe("---\nnote: c\nstatus: x\n---\n");
    expect(setFmField("---\ntags: # mine\n- a\n- b\nstatus: x\n---\n", "tags", "c")).toBe("---\ntags: c\nstatus: x\n---\n");
  });

  it("a list item is never a key, \":\" in it or not", () => {
    const doc = "---\nlinks:\n- https://x.com\n- b\n- c\nstatus: o\n---\n";
    expect(getFmFieldRaw(doc, "- https")).toBeUndefined();
    expect(setFmField(doc, "links", "[d]")).toBe("---\nlinks: [d]\nstatus: o\n---\n");
    expect(setFmField(doc, "status", "p")).toBe("---\nlinks:\n- https://x.com\n- b\n- c\nstatus: p\n---\n");
  });

  // Blank and comment lines are the key's only between its children; ones after the
  // last child sit before the next key and stay.
  it("a comment after a blank line isn't bridged into a scalar's block", () => {
    const doc = "---\nstatus: open\n\n  # status: open | doing | done\npriority: high\n---\nx";
    expect(setFmField(doc, "status", "done")).toBe("---\nstatus: done\n\n  # status: open | doing | done\npriority: high\n---\nx");
    expect(setFmField("---\nstatus: open\n  # one of: a, b\npriority: high\n---\n", "status", "a")).toBe("---\nstatus: a\n  # one of: a, b\npriority: high\n---\n");
  });

  it("a comment inside a column-0 list is the list's; one after it stays", () => {
    expect(setFmField("---\ntags:\n- a\n# old\n- b\nstatus: x\n---\n", "tags", "c")).toBe("---\ntags: c\nstatus: x\n---\n");
    expect(setFmField("---\ntags:\n- a\n\n# next\nstatus: x\n---\n", "tags", "c")).toBe("---\ntags: c\n\n# next\nstatus: x\n---\n");
  });

  it("a \"|\" text keeps its \"#\" lines, the last one too", () => {
    const doc = "---\nnotes: |\n  a\n\n  # b\nstatus: x\n---\n";
    expect(setFmField(doc, "notes", "c")).toBe("---\nnotes: c\nstatus: x\n---\n");
  });
});

describe("fmFieldHasLines", () => {
  it("true for a value on lines of its own: a list, a \"|\" text, a map", () => {
    expect(fmFieldHasLines("---\ntags:\n- a\n---\n", "tags")).toBe(true);
    expect(fmFieldHasLines("---\ntags:\n  - a\n---\n", "tags")).toBe(true);
    expect(fmFieldHasLines("---\nnotes: |\n  a\n---\n", "notes")).toBe(true);
    expect(fmFieldHasLines("---\nmeta:\n  a: 1\n---\n", "meta")).toBe(true);
  });
  it("false for a one-line value, an empty one, a missing key, no YAML", () => {
    expect(fmFieldHasLines("---\ntags: [a]\nstatus:\n\n# c\nx: 1\n---\n", "tags")).toBe(false);
    expect(fmFieldHasLines("---\nstatus:\n\n# c\nx: 1\n---\n", "status")).toBe(false);
    expect(fmFieldHasLines("---\nDate: 1\n- a\n---\n", "Date")).toBe(false);
    expect(fmFieldHasLines("---\nx: 1\n---\n", "y")).toBe(false);
    expect(fmFieldHasLines("tags:\n- a\n", "tags")).toBe(false);
  });
});

describe("getFmFieldRaw", () => {
  it("returns the inline scalar value", () => {
    expect(getFmFieldRaw(withList, "title")).toBe("Note");
  });
  it("returns undefined for absent keys and when there is no frontmatter", () => {
    expect(getFmFieldRaw(withList, "missing")).toBeUndefined();
    expect(getFmFieldRaw("no fm here", "title")).toBeUndefined();
  });
});

describe("resolveWikiLink", () => {
  const paths = ["/v/a/note.md", "/v/b/note.md", "/v/c/unique.md"];

  it("returns the only match for a unique basename", () => {
    expect(resolveWikiLink(paths, "unique", null)).toBe("/v/c/unique.md");
  });

  it("prefers the note in the same folder as the link source on a collision", () => {
    expect(resolveWikiLink(paths, "note", "/v/b/other.md")).toBe("/v/b/note.md");
  });

  it("honours a path inside the link", () => {
    expect(resolveWikiLink(paths, "a/note", null)).toBe("/v/a/note.md");
  });

  it("falls back to the first match deterministically when nothing disambiguates", () => {
    expect(resolveWikiLink(paths, "note", "/v/x/zzz.md")).toBe("/v/a/note.md");
  });

  it("returns undefined when there is no match", () => {
    expect(resolveWikiLink(paths, "missing", null)).toBeUndefined();
  });

  it("a link in another case finds the note, as in Obsidian", () => {
    expect(resolveWikiLink(paths, "UNIQUE", null)).toBe("/v/c/unique.md");
    expect(resolveWikiLink(paths, "A/Note", null)).toBe("/v/a/note.md");
  });

  it("the exact spelling wins over another case", () => {
    expect(resolveWikiLink(["/v/x/Note.md", "/v/y/note.md"], "note", "/v/x/a.md")).toBe("/v/y/note.md");
  });

  it("a typed link finds the note Finder named, its й kept as two characters", () => {
    const finder = ["/v/Чай.md", "/v/Йога/План.md"].map((p) => p.normalize("NFD"));
    expect(finder[0]).not.toBe("/v/Чай.md");
    expect(resolveWikiLink(finder, "Чай", null)).toBe(finder[0]);
    expect(resolveWikiLink(finder, "Йога/План", null)).toBe(finder[1]);
    // Both are there (a disk that tells them apart): the one spelled as the link.
    expect(resolveWikiLink([finder[0], "/v/Чай.md"], "Чай", null)).toBe("/v/Чай.md");
  });

  it("a relative link ([[../Work/Note]], [[./Note]]) is read from the folder of the note it is in", () => {
    const vault = ["/v/Work/Note.md", "/v/Other/Note2.md", "/v/Other/Deep/Note.md"];
    expect(resolveWikiLink(vault, "../Work/Note", "/v/Other/Note2.md")).toBe("/v/Work/Note.md");
    expect(resolveWikiLink(vault, "./Note2", "/v/Other/Note2.md")).toBe("/v/Other/Note2.md");
    expect(resolveWikiLink(vault, "./Deep/Note", "/v/Other/Note2.md")).toBe("/v/Other/Deep/Note.md");
    expect(resolveWikiLink(vault, "../work/note.md", "/v/Other/Note2.md")).toBe("/v/Work/Note.md");
    expect(resolveWikiLink(vault, "../Nowhere/Note", "/v/Other/Note2.md")).toBeUndefined();
    // Windows: the root comes with backslashes, the rest with "/".
    const win = ["C:\\Users\\me\\Vault/Work/Note.md", "C:\\Users\\me\\Vault/Other/Note2.md"];
    expect(resolveWikiLink(win, "../Work/Note", "C:\\Users\\me\\Vault/Other/Note2.md")).toBe(win[0]);
  });
});

describe("resolveWikiLink answers as before, from an index built once per list", () => {
  // The resolver as it was: two passes over every path per link.
  const oldResolveBy = (paths: string[], link: string, fromPath: string | null, fold: (p: string) => string) => {
    const norm = (p: string) => fold(p.replace(/\\/g, "/"));
    const wanted = norm(link);
    const wantedMd = wanted.endsWith(".md") ? wanted : `${wanted}.md`;
    if (wanted.includes("/")) {
      const bySuffix = paths.find((p) => { const n = norm(p); return n === wanted || n === wantedMd || n.endsWith(`/${wanted}`) || n.endsWith(`/${wantedMd}`); });
      if (bySuffix) return bySuffix;
    }
    const base = (p: string) => norm(p).split("/").pop() ?? "";
    const matches = paths.filter((p) => base(p) === wanted || base(p) === wantedMd);
    if (matches.length <= 1) return matches[0];
    if (fromPath) {
      const fn = norm(fromPath);
      const dir = fn.slice(0, fn.lastIndexOf("/"));
      const sameDir = matches.find((p) => { const n = norm(p); return n.slice(0, n.lastIndexOf("/")) === dir; });
      if (sameDir) return sameDir;
    }
    return matches[0];
  };
  const oldResolve = (paths: string[], link: string, fromPath: string | null) =>
    oldResolveBy(paths, link, fromPath, (p) => p) ?? oldResolveBy(paths, link, fromPath, (p) => p.toLowerCase());

  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x80000000; };
  const pick = <T,>(xs: T[]) => xs[Math.floor(next() * xs.length)];

  it("the same file for every link, name, path and case, over random vaults", () => {
    const dirs = ["/v", "/v/A", "/v/a", "/v/B/C", "C:\\V\\W/X", "/v/A/b"];
    const names = ["Note", "note", "Plan", "Plan.md", "b", "C", "x.png", "Note.MD", "a b"];
    for (let round = 0; round < 60; round++) {
      const paths = Array.from({ length: 1 + Math.floor(next() * 14) }, () => `${pick(dirs)}/${pick(names)}${pick([".md", "", ".png", ".md"])}`);
      for (let k = 0; k < 40; k++) {
        const link = pick(["Note", "note", "NOTE", "A/Note", "a/note", "B/C/Plan", "C/Plan.md", "Plan.md", "x.png", "b", "A/b", "X/Note", "W/X/Note", "/Note", "Note.MD", "a b", "zzz", ""]);
        const from = pick([null, "/v/A/z.md", "/v/a/z.md", "/v/B/C/z.md", "C:\\V\\W/X/z.md", "/v/z.md"]);
        expect(resolveWikiLink([...paths], link, from)).toBe(oldResolve(paths, link, from));
      }
    }
  });

  it("a list changed in place, or another list, is never answered from an old index", () => {
    const paths = ["/v/a/Note.md"];
    expect(resolveWikiLink(paths, "Note", null)).toBe("/v/a/Note.md");
    paths[0] = "/v/b/Note.md";
    expect(resolveWikiLink(paths, "Note", null)).toBe("/v/b/Note.md");
    paths.push("/v/c/Other.md");
    expect(resolveWikiLink(paths, "Other", null)).toBe("/v/c/Other.md");
    for (let i = 0; i < 6; i++) expect(resolveWikiLink([`/v/${i}/Note.md`], "Note", null)).toBe(`/v/${i}/Note.md`);
    expect(resolveWikiLink(paths, "Note", null)).toBe("/v/b/Note.md");
  });

  it("thirty links over 10,000 notes, asked with a fresh copy of the list each time, take milliseconds, not seconds", () => {
    const paths = Array.from({ length: 10_000 }, (_, i) => `/Users/me/Vault/Folder ${i % 50}/Note number ${i}.md`);
    resolveWikiLink([...paths], "Note number 1", null);
    const t0 = performance.now();
    for (let key = 0; key < 10; key++) {
      for (let i = 0; i < 30; i++) {
        expect(resolveWikiLink([...paths], `Note number ${i * 97}`, "/Users/me/Vault/Folder 3/x.md")).toBe(paths[i * 97]);
        expect(resolveWikiLink([...paths], `Missing ${i}`, null)).toBeUndefined();
      }
    }
    // Before: ~2 and ~4 ms a lookup at this size, so 600 of them took seconds.
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});

describe("keys with stray spaces", () => {
  it("set/get/remove match the trimmed key instead of appending a duplicate", () => {
    const doc = "---\nPriority: 1\n---\nbody\n";
    expect(setFmField(doc, "Priority ", "2")).toBe("---\nPriority: 2\n---\nbody\n");
    expect(getFmFieldRaw(doc, "Priority ")).toBe("1");
    expect(removeFmField(doc, " Priority")).toBe("body\n");
  });
});

describe("emptyBodyPad", () => {
  it("nothing to add while the note has a body line or no frontmatter", () => {
    expect(emptyBodyPad("---\na: 1\n---\n\n")).toBe("");
    expect(emptyBodyPad("---\na: 1\n---\ntext")).toBe("");
    expect(emptyBodyPad("plain")).toBe("");
    expect(emptyBodyPad("")).toBe("");
  });
  it("puts an empty line back under the closing fence", () => {
    expect(emptyBodyPad("---\na: 1\n---\n")).toBe("\n");
    expect(emptyBodyPad("---\na: 1\n---")).toBe("\n\n");
  });
});

describe("addMissingFields", () => {
  const fields = [{ key: "STATUS", value: "[Backlog, Done]" }, { key: "PRIORITY", value: "[Low, High]" }];
  it("adds the folder's fields to a note template's text, keeping its own values", () => {
    const out = addMissingFields("---\nPRIORITY: High\n---\n# Body\n", fields);
    expect(getFmFieldRaw(out, "PRIORITY")).toBe("High");
    expect(getFmFieldRaw(out, "STATUS")).toBe("Backlog");
    expect(out).toContain("# Body");
  });
  it("gives a template with no frontmatter one", () => {
    const out = addMissingFields("# Body\n", fields);
    expect(out.startsWith("---\nSTATUS: Backlog\nPRIORITY: Low\n---\n")).toBe(true);
    expect(out).toContain("# Body");
  });
});
