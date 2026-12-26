import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { editorSearchEffect, searchAnnotation } from "../../alt-text-editor/src/livePreview";

/** Where the find bar's marks are now. */
const lit = (state: EditorState) => {
  const out: number[] = [];
  state.field(editorSearchEffect).deco.between(0, state.doc.length, (from) => { out.push(from); });
  return out;
};

describe("find-bar highlights follow edits", () => {
  const open = (doc: string, q: string) => {
    const s = EditorState.create({ doc, extensions: [editorSearchEffect] });
    return s.update({ annotations: searchAnnotation.of(q) }).state;
  };

  it("a match typed in lights up, one broken by a letter goes dark", () => {
    let s = open("foo bar foo", "foo");
    expect(lit(s)).toEqual([0, 8]);
    s = s.update({ changes: { from: 11, insert: " foo" } }).state;
    expect(lit(s)).toEqual([0, 8, 12]);
    s = s.update({ changes: { from: 1, insert: "x" } }).state; // "fxoo"
    expect(lit(s)).toEqual([9, 13]);
  });

  it("everything deleted and brought back is lit again", () => {
    let s = open("foo foo", "foo");
    s = s.update({ changes: { from: 0, to: 7, insert: "" } }).state;
    expect(lit(s)).toEqual([]);
    s = s.update({ changes: { from: 0, insert: "foo foo" } }).state;
    expect(lit(s)).toEqual([0, 4]);
  });

  it("closed (empty query), edits light nothing", () => {
    let s = open("foo", "foo").update({ annotations: searchAnnotation.of("") }).state;
    s = s.update({ changes: { from: 3, insert: " foo" } }).state;
    expect(lit(s)).toEqual([]);
  });
});

describe("the current match", () => {
  /** [from, class] of the current-match mark, or null. */
  const current = (state: EditorState) => {
    let out: [number, string] | null = null;
    state.field(editorSearchEffect).curDeco.between(0, state.doc.length, (from, _to, d) => { out = [from, d.spec.class]; });
    return out;
  };
  const open = (doc: string, q: string, anchor: number, head: number) =>
    EditorState.create({ doc, extensions: [editorSearchEffect], selection: { anchor, head } }).update({ annotations: searchAnnotation.of(q) }).state;

  it("is the selection sitting on a match, in any case; its pop class flips per move only", () => {
    let s = open("Foo bar foo", "foo", 0, 3);
    expect(current(s)).toEqual([0, "cm-search-current cm-search-pop1"]);
    s = s.update({ selection: { anchor: 8, head: 11 } }).state;
    expect(current(s)).toEqual([8, "cm-search-current cm-search-pop0"]);
    s = s.update({ changes: { from: 0, insert: "x" } }).state; // moved along, not another match
    expect(current(s)).toEqual([9, "cm-search-current cm-search-pop0"]);
    s = s.update({ selection: { anchor: 5 } }).state;
    expect(current(s)).toBeNull();
  });

  it("goes when the bar closes", () => {
    const s = open("foo", "foo", 0, 3).update({ annotations: searchAnnotation.of("") }).state;
    expect(current(s)).toBeNull();
  });
});
