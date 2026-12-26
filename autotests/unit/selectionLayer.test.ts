import { describe, it, expect } from "vitest";
import { basicSetup } from "codemirror";
import type { Extension } from "@codemirror/state";
import { clipToColumn, withColumnSelection } from "../../alt-text-editor/src/selectionLayer";

describe("clipToColumn", () => {
  it("cuts a whole row to the text column", () => {
    // CodeMirror starts it at the content box plus a line's padding: 20px left of the text.
    expect(clipToColumn(10, 900, 30, 800)).toEqual({ left: 30, width: 770 });
  });

  it("leaves a rectangle inside the column as it is", () => {
    expect(clipToColumn(40, 100, 30, 800)).toEqual({ left: 40, width: 100 });
  });

  it("drops the stub a selection ending at a line's start leaves in the margin", () => {
    expect(clipToColumn(10, 20, 30, 800)).toBeNull();
    expect(clipToColumn(10, 20.4, 30, 800)).toBeNull();
  });
});

describe("withColumnSelection", () => {
  it("swaps one layer of basicSetup's drawSelection() for ours, and nothing else", () => {
    // Fails when a CodeMirror update moves what the layer is found by.
    const setup = basicSetup as unknown as Extension[];
    const out = withColumnSelection(setup);
    expect(out).toHaveLength(setup.length);
    const changed = out.flatMap((e, i) => (e === setup[i] ? [] : [i]));
    expect(changed).toHaveLength(1);
    const before = setup[changed[0]] as readonly Extension[];
    const after = out[changed[0]] as readonly Extension[];
    expect(after).toHaveLength(before.length);
    expect(after.filter((x, i) => x !== before[i])).toHaveLength(1);
  });
});
