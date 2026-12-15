import { describe, it, expect } from "vitest";
import { toggleListLines } from "../../alt-text-editor/src/editorUtils";

describe("toggleListLines", () => {
  it("adds, swaps and takes off bullets and numbers", () => {
    expect(toggleListLines(["a", "b"], true)).toEqual(["1. a", "2. b"]);
    expect(toggleListLines(["1. a", "2. b"], false)).toEqual(["- a", "- b"]);
    expect(toggleListLines(["- a", "- b"], false)).toEqual(["a", "b"]);
    expect(toggleListLines(["1. a", "2. b"], true)).toEqual(["a", "b"]);
  });

  it("a checklist loses its numbers, not its boxes", () => {
    // Was "[ ] 12": the box turned to text and the checklist was gone.
    expect(toggleListLines(["1. [ ] 12", "2. [x] 12", "3. [ ]"], true)).toEqual(["- [ ] 12", "- [x] 12", "- [ ]"]);
    expect(toggleListLines(["\t1. [ ] nested"], true)).toEqual(["\t- [ ] nested"]);
  });

  it("numbers a checklist and swaps its numbers for bullets with the boxes kept", () => {
    expect(toggleListLines(["- [ ] a", "- [x] b"], true)).toEqual(["1. [ ] a", "2. [x] b"]);
    expect(toggleListLines(["1. [ ] a", "2. [x] b"], false)).toEqual(["- [ ] a", "- [x] b"]);
  });

  it("leaves a bulleted checklist as it is when bullets go — only plain items lose theirs", () => {
    expect(toggleListLines(["- [ ] a", "- [x] b"], false)).toEqual(["- [ ] a", "- [x] b"]);
    expect(toggleListLines(["- a", "- [ ] b"], false)).toEqual(["a", "- [ ] b"]);
  });

  it("knows outline numbers for numbers", () => {
    // Read as plain text, "1.2. a" got a second number in front of its own.
    expect(toggleListLines(["1. a", "\t1.1. b"], true)).toEqual(["a", "\tb"]);
    expect(toggleListLines(["1.2. a"], false)).toEqual(["- a"]);
  });

  it("keeps the indent; a box typed as text becomes a task", () => {
    expect(toggleListLines(["\t- a", "\t\t- b"], true)).toEqual(["\t1. a", "\t\t2. b"]);
    expect(toggleListLines(["[ ] 12"], false)).toEqual(["- [ ] 12"]);
  });
});
