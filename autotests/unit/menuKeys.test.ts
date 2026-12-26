import { describe, it, expect } from "vitest";
import { menuStep } from "../../alt-text-editor/src/menuKeys";

describe("menuStep — ↑ ↓ Home End in a right-click menu", () => {
  it("↓ / ↑ start at the first / last item, then go round the ends", () => {
    expect(menuStep("ArrowDown", 4, -1)).toBe(0);
    expect(menuStep("ArrowUp", 4, -1)).toBe(3);
    expect(menuStep("ArrowDown", 4, 3)).toBe(0);
    expect(menuStep("ArrowUp", 4, 0)).toBe(3);
  });
  it("Home / End, other keys, no items", () => {
    expect(menuStep("Home", 4, 2)).toBe(0);
    expect(menuStep("End", 4, 0)).toBe(3);
    expect(menuStep("a", 4, 0)).toBeNull();
    expect(menuStep("ArrowDown", 0, -1)).toBeNull();
  });
});
