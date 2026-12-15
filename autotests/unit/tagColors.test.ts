import { describe, it, expect } from "vitest";
import { nextTagColor, TAG_PALETTE } from "../../alt-text-editor/src/tableOps";

describe("nextTagColor — new column options get colours of their own", () => {
  it("goes through the palette, skipping colours the column already uses", () => {
    expect(nextTagColor([])).toBe(TAG_PALETTE[0]);
    expect(nextTagColor([TAG_PALETTE[0]])).toBe(TAG_PALETTE[1]);
    expect(nextTagColor([TAG_PALETTE[1].toUpperCase()])).toBe(TAG_PALETTE[0]);
    expect(nextTagColor(["#a46500", TAG_PALETTE[0]])).toBe(TAG_PALETTE[1]);
  });

  it("goes round again once every colour is taken", () => {
    expect(nextTagColor([...TAG_PALETTE])).toBe(TAG_PALETTE[0]);
    expect(nextTagColor([...TAG_PALETTE, TAG_PALETTE[0]])).toBe(TAG_PALETTE[1]);
  });

  it("every colour is distinct", () => {
    expect(new Set(TAG_PALETTE).size).toBe(TAG_PALETTE.length);
  });
});
