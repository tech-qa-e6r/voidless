import { describe, it, expect } from "vitest";
import { listGuideLevel, listGuideStyle, listGuideStep } from "../../alt-text-editor/src/livePreview";

describe("listGuideLevel", () => {
  it("counts two spaces per level", () => {
    expect(listGuideLevel("- [ ] текст")).toBe(0);
    expect(listGuideLevel("  - текст")).toBe(1);
    expect(listGuideLevel("    1. текст")).toBe(2);
  });

  it("ignores non-list lines", () => {
    expect(listGuideLevel("  просто текст")).toBeNull();
    expect(listGuideLevel("")).toBeNull();
  });

  it("counts a tab a level — lists indented with tabs get their guides", () => {
    expect(listGuideLevel("\t- текст")).toBe(1);
    expect(listGuideLevel("\t\t- [ ] текст")).toBe(2);
    expect(listGuideStep("\t\t- текст")).toBe(4);
    expect(listGuideStep("    - текст")).toBe(2);
  });

  it("caps at the deepest drawn level", () => {
    expect(listGuideLevel(" ".repeat(40) + "- текст")).toBe(5);
  });
});

describe("listGuideStyle", () => {
  it("draws nothing for a top-level item without children", () => {
    expect(listGuideStyle(0, 0)).toBeNull();
    expect(listGuideStyle(0, null)).toBeNull();
  });

  it("draws one full-height rule per level", () => {
    const style = listGuideStyle(2, 2)!;
    expect(style.match(/linear-gradient/g)).toHaveLength(2);
    expect(style).toContain("background-size: 100% 100%, 100% 100%");
  });

  it("adds a half-height stub when the next line is deeper", () => {
    // A parent connects down to its children instead of leaving them floating.
    const style = listGuideStyle(0, 1)!;
    expect(style.match(/linear-gradient/g)).toHaveLength(1);
    expect(style).toContain("background-size: 100% 50%");
    expect(style).toContain("background-position: 0 100%");
  });

  it("spaces its rules a tab apart in a list indented with tabs", () => {
    expect(listGuideStyle(2, 2, 4)).toContain("calc(20px + 4ch)");
    expect(listGuideStyle(2, 2)).toContain("calc(20px + 2ch)");
  });

  it("has no stub when the next line is shallower or ends the list", () => {
    expect(listGuideStyle(2, 1)).not.toContain("100% 50%");
    expect(listGuideStyle(2, null)).not.toContain("100% 50%");
  });
});
