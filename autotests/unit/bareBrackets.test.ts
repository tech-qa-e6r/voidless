import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";

// What the live preview goes by (livePreview.ts, buildInlineDecorations): the grammar
// takes any "[words]" for a link, and only a Link with a URL child is drawn as one —
// "[" closes itself, so words typed between brackets turned into a blue link to nowhere.
const links = (doc: string) => {
  const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
  const tree = ensureSyntaxTree(state, doc.length, 5000)!;
  const out: string[] = [];
  tree.iterate({ enter: (n) => { if (n.name === "Link") out.push(`${doc.slice(n.from, n.to)}${n.node.getChild("URL") ? " +url" : ""}`); } });
  return out;
};

describe("words in brackets aren't links", () => {
  it("the grammar marks them as a Link, but one without an address", () => {
    expect(links("see [abc] here")).toEqual(["[abc]"]);
  });

  it("a link with an address has its URL", () => {
    expect(links("see [docs](https://x.dev)")).toEqual(["[docs](https://x.dev) +url"]);
  });
});
