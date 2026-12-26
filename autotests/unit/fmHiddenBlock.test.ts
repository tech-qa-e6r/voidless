import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { makeFmDeco } from "../../alt-text-editor/src/livePreview";

/** Where the hidden YAML block ends, with the caret at the end of the note. */
function hiddenTo(doc: string): number | null {
  const state = EditorState.create({ doc, selection: { anchor: doc.length } });
  let to: number | null = null;
  makeFmDeco(state).between(0, doc.length, (_f, t) => { to = t; });
  return to;
}

describe("hidden YAML block", () => {
  it("a heading right under it keeps its own line (and its fold)", () => {
    const doc = "---\nstatus: todo\n---\n## Heading\ntext";
    expect(hiddenTo(doc)).toBe(doc.indexOf("\n## Heading"));
  });

  it("a blank line under it is hidden with it", () => {
    const doc = "---\nstatus: todo\n---\n\n## Heading\ntext";
    expect(hiddenTo(doc)).toBe(doc.indexOf("\n## Heading"));
  });
});
