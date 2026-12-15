import { describe, it, expect } from "vitest";
import { returnTarget } from "../../alt-text-editor/src/focusReturn";

const el = (name: string, isConnected: boolean) => ({ name, isConnected });

describe("returnTarget — where the focus goes back when a window closes", () => {
  it("the latest element that is still in the page", () => {
    const note = el("note", true);
    expect(returnTarget([note, el("palette field", false)])).toBe(note);
    expect(returnTarget([el("sidebar search", true), note, el("settings button", false), el("settings field", false)])).toBe(note);
  });
  it("nothing when everything that had the focus is gone", () => {
    expect(returnTarget([el("a", false)])).toBeNull();
    expect(returnTarget([])).toBeNull();
  });
});
