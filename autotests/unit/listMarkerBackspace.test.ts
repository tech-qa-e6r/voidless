import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { EditorView } from "@codemirror/view";
import { listMarkerBackspace } from "../../alt-text-editor/src/livePreview";

function run(doc: string, caret: number): { doc: string; caret: number } | null {
  const made = EditorState.create({ doc, selection: { anchor: caret }, extensions: [markdown({ base: markdownLanguage })] });
  ensureSyntaxTree(made, made.doc.length, 5000);
  // syntaxTree() reads the tree the state was made with: a no-op step takes the full parse.
  const state = made.update({}).state;
  let spec: Parameters<EditorView["dispatch"]>[0] | null = null;
  const view = { state, dispatch: (s: Parameters<EditorView["dispatch"]>[0]) => { spec = s; } } as unknown as EditorView;
  if (!listMarkerBackspace(view)) return null;
  // Handled with no change: the key was taken and nothing happened.
  const next = spec ? state.update(spec).state : state;
  return { doc: next.doc.toString(), caret: next.selection.main.head };
}

describe("Backspace right after a list item's marker", () => {
  it("an emptied task below others goes in one press: no spaces left, caret at the line's start", () => {
    const doc = "- [ ] 1\n- [ ] 1\n- [ ] ";
    expect(run(doc, doc.length)).toEqual({ doc: "- [ ] 1\n- [ ] 1\n", caret: 16 });
  });
  it("every item loses its marker the way the first one does, words kept", () => {
    expect(run("- a\n- b\n- c", 6)).toEqual({ doc: "- a\nb\n- c", caret: 4 });
    expect(run("1. a\n2. b", 8)).toEqual({ doc: "1. a\nb", caret: 5 });
    expect(run("* a\n+ b", 6)).toEqual({ doc: "* a\nb", caret: 4 });
  });
  it("a task with words keeps its box and its space: the words join the list line above", () => {
    expect(run("- [ ] a\n- [ ] текст", 14)).toEqual({ doc: "- [ ] aтекст", caret: 7 });
    expect(run("- [x] done\n- [ ] next", 17)).toEqual({ doc: "- [x] donenext", caret: 10 });
    expect(run("- a\n  - [ ] b", 12)).toEqual({ doc: "- ab", caret: 3 });
    // The line above is the item's own wrapped text: still the list.
    expect(run("- [ ] a\n  more\n- [ ] b", 21)).toEqual({ doc: "- [ ] a\n  moreb", caret: 14 });
    // A tab is the box's space too.
    expect(run("- [ ] a\n- [ ]\tb", 14)).toEqual({ doc: "- [ ] ab", caret: 7 });
  });
  it("nothing to join onto: the key does nothing, the box stays", () => {
    expect(run("- [ ] only", 6)).toEqual({ doc: "- [ ] only", caret: 6 });
    expect(run("Title\n\n- [ ] x", 13)).toEqual({ doc: "Title\n\n- [ ] x", caret: 13 });
    expect(run("Title\n- [ ] x", 12)).toEqual({ doc: "Title\n- [ ] x", caret: 12 });
    expect(run("1. [ ] x", 7)).toEqual({ doc: "1. [ ] x", caret: 7 });
    expect(run("```\ncode\n```\n- [ ] x", 19)).toEqual({ doc: "```\ncode\n```\n- [ ] x", caret: 19 });
  });
  it("a box with no space after it (typed or synced that way) goes, the words stay", () => {
    expect(run("- [ ] a\n- [ ]текст", 13)).toEqual({ doc: "- [ ] a\nтекст", caret: 8 });
  });
  it("spare spaces before the words: one goes, the caret stays where the words start", () => {
    expect(run("- [ ] a\n- [ ]  текст", 15)).toEqual({ doc: "- [ ] a\n- [ ] текст", caret: 14 });
    // Between the two: CodeMirror's own Backspace made the line a continuation ("       текст").
    expect(run("- [ ] a\n- [ ]  текст", 14)).toEqual({ doc: "- [ ] a\n- [ ] текст", caret: 14 });
    expect(run("- [ ] a\n- [ ]   текст", 16)).toEqual({ doc: "- [ ] a\n- [ ]  текст", caret: 15 });
    expect(run("- a\n-  b", 7)).toEqual({ doc: "- a\n- b", caret: 6 });
    expect(run("- a\n-  b", 6)).toEqual({ doc: "- a\n- b", caret: 6 });
  });
  it("an empty item: spare spaces go one at a time, then the marker with its own space", () => {
    expect(run("- [ ] a\n- [ ]", 13)).toEqual({ doc: "- [ ] a\n", caret: 8 });
    expect(run("- [ ] a\n- [ ]  ", 15)).toEqual({ doc: "- [ ] a\n- [ ] ", caret: 14 });
    expect(run("- a\n-  ", 7)).toEqual({ doc: "- a\n- ", caret: 6 });
    // "2. " and a space typed after it: the space goes, not the whole "2." (user report, 07.12).
    expect(run("1. a\n2.  ", 9)).toEqual({ doc: "1. a\n2. ", caret: 8 });
    expect(run("1. a\n2.  ", 8)).toEqual({ doc: "1. a\n2. ", caret: 8 });
    expect(run("1. a\n2.    ", 11)).toEqual({ doc: "1. a\n2.   ", caret: 10 });
    // Down to the marker's own space: the next press takes the marker.
    expect(run("1. a\n2. ", 8)).toEqual({ doc: "1. a\n", caret: 5 });
  });
  it("a nested item keeps its own indent", () => {
    expect(run("- a\n  - [ ] ", 12)).toEqual({ doc: "- a\n  ", caret: 6 });
    expect(run("- a\n\t- b", 7)).toEqual({ doc: "- a\n\tb", caret: 5 });
  });
  it("inside a quote or a callout: the same rules, the \"> \" kept", () => {
    expect(run("> - [ ] a\n> - [ ] текст", 18)).toEqual({ doc: "> - [ ] aтекст", caret: 9 });
    expect(run("> [!note]\n> - [ ] a\n> - [ ] текст", 28)).toEqual({ doc: "> [!note]\n> - [ ] aтекст", caret: 19 });
    expect(run("> - a\n> - b", 10)).toEqual({ doc: "> - a\n> b", caret: 8 });
    expect(run("> - [ ] a\n> - [ ]  текст", 19)).toEqual({ doc: "> - [ ] a\n> - [ ] текст", caret: 18 });
    expect(run("> - [ ] a\n> - [ ] ", 18)).toEqual({ doc: "> - [ ] a\n> ", caret: 12 });
    // The first item under the callout's title: nothing to join onto.
    expect(run("> [!note]\n> - [ ] x", 18)).toEqual({ doc: "> [!note]\n> - [ ] x", caret: 18 });
  });
  it("a numbered task, caret between the number and the box: the number goes, the box stays", () => {
    // CodeMirror made it a continuation ("1. [ ] a\n   [ ] текст") and the box was gone.
    expect(run("1. [ ] a\n2. [ ] текст", 12)).toEqual({ doc: "1. [ ] a\n- [ ] текст", caret: 15 });
    expect(run("1. [ ] a\n2.  [ ] x", 13)).toEqual({ doc: "1. [ ] a\n2. [ ] x", caret: 12 });
  });
  it("a number with nothing after it yet: its \".\" goes, as a lone \"-\" does", () => {
    // CodeMirror put two spaces in its place.
    expect(run("1. a\n2.", 7)).toEqual({ doc: "1. a\n2", caret: 6 });
  });
  it("anywhere else Backspace is its usual self", () => {
    expect(run("- abc", 4)).toBeNull(); // inside the words
    expect(run("- [ ] abc", 4)).toBeNull(); // inside the task marker
    expect(run("- abc", 1)).toBeNull(); // right after the bullet, before its space
    expect(run("-abc", 1)).toBeNull(); // no list
    expect(run("```\n- not a list\n```", 6)).toBeNull(); // code
    expect(run("    - indented code", 10)).toBeNull(); // indented code block
  });
});
