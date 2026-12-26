import { describe, it, expect } from "vitest";
import { rewriteLinksForMove, pathAfterMove } from "../../alt-text-editor/src/linkRewrite";

const V = "/vault";
const VAULT = ["/vault/Welcome.md", "/vault/Ideas.md", "/vault/Projects/Plan.md", "/vault/Projects/Sub/Deep.md", "/vault/Archive/Plan.md", "/vault/_files/shot.png"];
const rw = (text: string, note: string, from: string, to: string, paths = VAULT) => rewriteLinksForMove(text, note, { from, to }, paths, V);

describe("pathAfterMove", () => {
  it("moves the file itself and everything under a folder", () => {
    expect(pathAfterMove("/vault/a.md", { from: "/vault/a.md", to: "/vault/b.md" })).toBe("/vault/b.md");
    expect(pathAfterMove("/vault/P/x.md", { from: "/vault/P", to: "/vault/Q/P" })).toBe("/vault/Q/P/x.md");
    expect(pathAfterMove("/vault/Pa/x.md", { from: "/vault/P", to: "/vault/Q" })).toBe("/vault/Pa/x.md");
  });
});

describe("rewriteLinksForMove — a renamed note", () => {
  const move = (text: string) => rw(text, "/vault/Welcome.md", "/vault/Ideas.md", "/vault/Weekend plans.md");

  it("renames plain links, keeping alias, heading, block anchor and the block-link phrase", () => {
    expect(move("See [[Ideas]], [[Ideas|my ideas]], [[Ideas#Books]] and [[Ideas#^hike|weekend]]%%weekend%%."))
      .toBe("See [[Weekend plans]], [[Weekend plans|my ideas]], [[Weekend plans#Books]] and [[Weekend plans#^hike|weekend]]%%weekend%%.");
  });

  it("keeps a table cell's escaped bar and a .md written out", () => {
    expect(move("| [[Ideas\\|x]] | [[Ideas.md]] |")).toBe("| [[Weekend plans\\|x]] | [[Weekend plans.md]] |");
  });

  it("rewrites embeds, YAML values and links to other notes not at all", () => {
    expect(move("---\nrel: \"[[Ideas]]\"\n---\n![[Ideas]] [[Welcome]] [[Nowhere]]"))
      .toBe("---\nrel: \"[[Weekend plans]]\"\n---\n![[Weekend plans]] [[Welcome]] [[Nowhere]]");
  });

  it("leaves code alone", () => {
    expect(move("`[[Ideas]]`\n```\n[[Ideas]]\n```\n[[Ideas]]")).toBe("`[[Ideas]]`\n```\n[[Ideas]]\n```\n[[Weekend plans]]");
  });

  it("a link spelled in another case follows too", () => {
    expect(move("[[ideas]] and [[IDEAS|x]]")).toBe("[[Weekend plans]] and [[Weekend plans|x]]");
  });

  it("typed links follow a note Finder named, its й kept as two characters", () => {
    const tea = "/vault/Чай.md".normalize("NFD");
    expect(rw("[[Чай]] and [[чай|x]]", "/vault/Welcome.md", tea, "/vault/Кофе.md", [...VAULT, tea])).toBe("[[Кофе]] and [[Кофе|x]]");
  });

  it("a case-only rename leaves the links alone — they still lead there", () => {
    expect(rw("[[Ideas]]", "/vault/Welcome.md", "/vault/Ideas.md", "/vault/ideas.md")).toBe("[[Ideas]]");
  });

  it("a note's links to itself follow it too", () => {
    expect(rw("[[Ideas#^hike]]", "/vault/Ideas.md", "/vault/Ideas.md", "/vault/Plans.md")).toBe("[[Plans#^hike]]");
  });
});

describe("rewriteLinksForMove — moves and ambiguous names", () => {
  it("a bare name still resolving after a folder move is left as it is", () => {
    expect(rw("[[Deep]]", "/vault/Welcome.md", "/vault/Projects", "/vault/Archive/Projects")).toBe("[[Deep]]");
  });

  it("a path link follows its folder, as a full path; a shorter one still matching stays", () => {
    expect(rw("[[Projects/Sub/Deep]] [[Sub/Deep|d]]", "/vault/Welcome.md", "/vault/Projects", "/vault/Old"))
      .toBe("[[Old/Sub/Deep]] [[Sub/Deep|d]]");
  });

  it("a rename onto a name another note has gets the shortest path that is still unique", () => {
    // Projects/Plan → Projects/Deep: "Deep" alone means Projects/Sub/Deep from Welcome.
    const r = rw("[[Plan]]", "/vault/Welcome.md", "/vault/Projects/Plan.md", "/vault/Projects/Deep.md");
    expect(r).toBe("[[Projects/Deep]]");
  });

  it("a note leaving the folder of the namesake its link meant keeps pointing at that one", () => {
    // In Projects, [[Plan]] meant Projects/Plan (same folder). Moved into Archive, the
    // same words would mean Archive/Plan.
    const r = rw("[[Plan]]", "/vault/Projects/Note.md", "/vault/Projects/Note.md", "/vault/Archive/Note.md", [...VAULT, "/vault/Projects/Note.md"]);
    expect(r).toBe("[[Projects/Plan]]");
  });

  it("a bare name a same-folder note wins is fine even with a namesake elsewhere", () => {
    // Archive/Old → Archive/Deep: from Archive/Plan, "Deep" goes to the same-folder one.
    expect(rw("[[Old]]", "/vault/Archive/Plan.md", "/vault/Archive/Old.md", "/vault/Archive/Deep.md", [...VAULT, "/vault/Archive/Old.md"]))
      .toBe("[[Deep]]");
  });

  it("renames a picture's embeds, keeping its width", () => {
    expect(rw("![[shot.png|200]] ![[shot.png]]", "/vault/Welcome.md", "/vault/_files/shot.png", "/vault/_files/window.png"))
      .toBe("![[window.png|200]] ![[window.png]]");
  });

  it("returns text without links untouched", () => {
    expect(rw("no links", "/vault/Welcome.md", "/vault/Ideas.md", "/vault/X.md")).toBe("no links");
  });

  it("a relative link (Obsidian's \"Relative path to file\") follows a rename, and stays as it is otherwise", () => {
    expect(rw("[[../Ideas]] and [[./Sub/Deep]]", "/vault/Projects/Plan.md", "/vault/Ideas.md", "/vault/Weekend.md"))
      .toBe("[[Weekend]] and [[./Sub/Deep]]");
    expect(rw("[[./Sub/Deep|deep]]", "/vault/Projects/Plan.md", "/vault/Projects/Sub/Deep.md", "/vault/Projects/Sub/Deeper.md"))
      .toBe("[[Projects/Sub/Deeper|deep]]");
  });

  it("[[C# tips]] to a note named so (made outside the app, no note \"C\") follows it, as a click opens it", () => {
    const paths = [...VAULT, "/vault/C# tips.md"];
    expect(rw("see [[C# tips]], [[C# tips|my words]] and | [[C# tips\\|x]] |", "/vault/Welcome.md", "/vault/C# tips.md", "/vault/C- tips.md", paths))
      .toBe("see [[C- tips]], [[C- tips|my words]] and | [[C- tips\\|x]] |");
    // The linking note moved, the note itself didn't: the link still reaches it.
    expect(rw("see [[C# tips]]", "/vault/Welcome.md", "/vault/Welcome.md", "/vault/Projects/Welcome.md", paths)).toBe("see [[C# tips]]");
    // A note "C" is there: the link is its heading "tips", and the rename isn't its business.
    expect(rw("see [[C# tips]]", "/vault/Welcome.md", "/vault/C# tips.md", "/vault/C- tips.md", [...paths, "/vault/C.md"])).toBe("see [[C# tips]]");
    // A link to a heading of a note that isn't there stays dead.
    expect(rw("see [[Gone#Books]]", "/vault/Welcome.md", "/vault/Ideas.md", "/vault/X.md")).toBe("see [[Gone#Books]]");
  });

  it("a picture named with # (a drop writes ![[Issue #42.png]]; [[pic#1.png]] opens it) follows its rename", () => {
    const paths = [...VAULT, "/vault/_files/Issue #42.png", "/vault/_files/pic#1.png"];
    expect(rw("![[Issue #42.png]] ![[Issue #42.png|300]]", "/vault/Welcome.md", "/vault/_files/Issue #42.png", "/vault/_files/Issue 42.png", paths))
      .toBe("![[Issue 42.png]] ![[Issue 42.png|300]]");
    expect(rw("see [[pic#1.png]]", "/vault/Welcome.md", "/vault/_files/pic#1.png", "/vault/_files/pic 1.png", paths)).toBe("see [[pic 1.png]]");
  });
});
