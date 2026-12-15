import { describe, it, expect } from "vitest";
import { EditorState } from "@codemirror/state";
import { computeListLabels, fenceStep, itemTextColumn, type OpenFence } from "../../alt-text-editor/src/livePreview";

/** The label drawn over each numbered line, by line number. */
const labels = (doc: string) => Object.fromEntries(computeListLabels(EditorState.create({ doc })));

describe("numbered-list labels", () => {
  it("a bullet item ends the numbered list: the next one starts at 1", () => {
    expect(labels("1. A\n2. B\n\n- x\n\n1. C")).toEqual({ 1: "1", 2: "2", 6: "1" });
  });

  it("a bullet nested under an item doesn't", () => {
    expect(labels("1. A\n  - sub\n2. B")).toEqual({ 1: "1", 3: "2" });
  });

  it("a bullet at a nested list's level ends only that one", () => {
    expect(labels("1. A\n  1. x\n  - y\n  1. z\n2. B")).toEqual({ 1: "1", 2: "1.1", 4: "1.1", 5: "2" });
  });

  // An install guide's "3. third step" in a ``` block was drawn as "1.".
  it("lines inside a code fence get no label and count for no list", () => {
    expect(labels("```bash\n3. third step\n7. seventh\n```\n1. real")).toEqual({ 5: "1" });
    expect(labels("~~~\n  10. x\n~~~")).toEqual({});
    expect(labels("1. a\n   ```\n   5. x\n   ```\n   1. real")).toEqual({ 1: "1", 5: "1.1" });
  });

  it("a list after a root-level fence starts again at 1", () => {
    expect(labels("1. a\n2. b\n```\ncode\n```\n1. c")).toEqual({ 1: "1", 2: "2", 6: "1" });
  });

  // Taken for a fence, each of these hid every label below it.
  it("a fence left open in an item ends with the item", () => {
    expect(labels("1. a\n   ```\n   code\n2. b\n   1. c\n3. d")).toEqual({ 1: "1", 4: "2", 5: "2.1", 6: "3" });
  });

  it("a line starting with inline code is no fence", () => {
    expect(labels("1. a\n```npm i``` installs\n1. b\n2. c\n   1. d")).toEqual({ 1: "1", 3: "1", 4: "2", 5: "2.1" });
  });

  it("a fence closes only with its own marker, at least as long", () => {
    expect(labels("````\n```\n1. x\n````\n1. a")).toEqual({ 5: "1" });
    expect(labels("```\n~~~\n1. x\n```\n1. a")).toEqual({ 5: "1" });
  });

  it("a root-level fence right after one closed by an item's end restarts the list", () => {
    expect(labels("1. a\n   ```\n```\n1. x\n```\n1. b")).toEqual({ 1: "1", 6: "1" });
  });

  // Measured from the fence's own indent, the fence ended at its first less indented
  // line of code, the numbers in it fed the list, and its closing fence opened another.
  it("a fence ends at a line less indented than its item's text, not than itself", () => {
    expect(labels("  ```\n1. x\n2. y\n  ```\n\n1. a\n2. b")).toEqual({ 6: "1", 7: "2" });
    expect(labels(" ```\n10. x\n ```\n1. a\n   1. b")).toEqual({ 4: "1", 5: "1.1" });
    expect(labels("1. a\n     ```\n   1. x\n   2. y\n     ```\n   1. c\n2. b")).toEqual({ 1: "1", 6: "1.1", 7: "2" });
    expect(labels("- a\n  - b\n  ```\n  1. x\n- c\n  1. d")).toEqual({ 6: "1" }); // in a, not b
  });

  it("an indented fence at the root runs to its closing marker", () => {
    expect(labels("1. a\n  ```\n  x\n2. b")).toEqual({ 1: "1" }); // two spaces: outside the item
    expect(labels("```\n    ```\n1. x\n```\n1. a")).toEqual({ 5: "1" }); // four spaces don't close it
    expect(labels("    ```\n1. a\n2. b")).toEqual({ 2: "1", 3: "2" }); // four spaces: indented code, no fence
  });

  it("a line carrying on an item's paragraph keeps a fence below it in the item", () => {
    expect(labels("1. a\nlazy\n   ```\n   code\n2. b")).toEqual({ 1: "1", 5: "1" });
  });

  // Asked for on every caret move by two plugins, it walked the whole note each time.
  it("is worked out once per text: a caret move asks again for free", () => {
    const state = EditorState.create({ doc: "1. a\n2. b" });
    const first = computeListLabels(state);
    expect(computeListLabels(state.update({ selection: { anchor: 3 } }).state)).toBe(first);
    expect(computeListLabels(state.update({ changes: { from: 0, insert: "x\n" } }).state)).not.toBe(first);
  });
});

describe("fenceStep — one line of a fenced-code scan", () => {
  const scan = (lines: string[], container = 0) => {
    let fence: OpenFence | null = null;
    return lines.map((l) => { const st = fenceStep(fence, l, container); fence = st.fence; return st.code; });
  };
  it("opens on ``` or ~~~ (3+), closes on the same marker at least as long", () => {
    expect(scan(["a", "```js", "x", "```", "b"])).toEqual([false, true, true, true, false]);
    expect(scan(["~~~~", "~~~", "x", "~~~~", "b"])).toEqual([true, true, true, true, false]);
    expect(scan(["```", "``` js", "```", "b"])).toEqual([true, true, true, false]); // a closing has no info string
  });
  it("a backtick fence's info string has no backtick", () => {
    expect(scan(["```npm i``` installs", "b"])).toEqual([false, false]);
    expect(scan(["~~~ a`b", "x", "~~~"])).toEqual([true, true, true]);
  });
  it("a fence in an item ends at a line less indented than the item's text; blank lines stay in", () => {
    expect(scan(["   ```", "   x", "", "   y", "b", "c"], 3)).toEqual([true, true, true, true, false, false]);
    expect(scan(["     ```", "   x", "  y"], 3)).toEqual([true, true, false]);
    expect(scan(["```", "x", "  ```"])).toEqual([true, true, true]);
  });
  it("one at the root ends only at its closing marker, however it's indented", () => {
    expect(scan(["  ```", "1. x", "  ```", "b"])).toEqual([true, true, true, false]);
  });
  it("a marker four columns past the container is no fence and closes none", () => {
    expect(scan(["    ```", "b"])).toEqual([false, false]);
    expect(scan(["       ```", "b"], 3)).toEqual([false, false]);
    expect(scan(["```", "    ```", "x", "```", "b"])).toEqual([true, true, true, true, false]);
  });
});

describe("itemTextColumn — where a list item's text starts", () => {
  it("past the marker and its spaces", () => {
    expect(itemTextColumn("- a")).toBe(2);
    expect(itemTextColumn("1. a")).toBe(3);
    expect(itemTextColumn("  10.  a")).toBe(7);
    expect(itemTextColumn("1.2. a")).toBe(5);
    expect(itemTextColumn("1) a")).toBe(3);
    expect(itemTextColumn("-\ta")).toBe(4);
    expect(itemTextColumn("\t- a")).toBe(6);
  });
  it("one past the marker for an empty item or five spaces and more", () => {
    expect(itemTextColumn("-")).toBe(2);
    expect(itemTextColumn("1. ")).toBe(3);
    expect(itemTextColumn("-      code")).toBe(2);
  });
  it("null for any other line", () => {
    expect(itemTextColumn("text")).toBeNull();
    expect(itemTextColumn("---")).toBeNull();
    expect(itemTextColumn("**bold**")).toBeNull();
    expect(itemTextColumn("-1 point")).toBeNull();
  });
});
