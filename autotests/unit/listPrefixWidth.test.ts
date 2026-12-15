import { describe, it, expect } from "vitest";
import { listPrefixWidth, hangingIndentPx } from "../../alt-text-editor/src/livePreview";

// Widths feed the hanging indent of wrapped list lines: `ch` for real text,
// `px` for the widgets that replace it (checkbox 20px, number label margin 4px).
describe("listPrefixWidth", () => {
  it("returns null for non-list lines", () => {
    expect(listPrefixWidth("just text", undefined, false)).toBeNull();
    expect(listPrefixWidth("", undefined, false)).toBeNull();
    expect(listPrefixWidth("# heading", undefined, false)).toBeNull();
  });

  it("measures bullet items by marker + spacing", () => {
    expect(listPrefixWidth("- text", undefined, false)).toEqual({ ch: 2, px: 0 });
    expect(listPrefixWidth("    * text", undefined, false)).toEqual({ ch: 6, px: 0 });
  });

  it("drops the concealed bullet on task lines and counts the checkbox", () => {
    expect(listPrefixWidth("- [ ] text", undefined, false)).toEqual({ ch: 1, px: 20 });
    expect(listPrefixWidth("  - [x] text", undefined, false)).toEqual({ ch: 3, px: 20 });
  });

  it("counts a leading tab as the four columns it's drawn", () => {
    expect(listPrefixWidth("\t- [ ] text", undefined, false)).toEqual({ ch: 5, px: 20 });
    expect(listPrefixWidth("\t\t- text", undefined, false)).toEqual({ ch: 10, px: 0 });
    expect(listPrefixWidth("\t  - text", undefined, false)).toEqual({ ch: 8, px: 0 });
  });

  it("uses the hierarchical label width for numbered items", () => {
    // "1." on disk renders as "1.2.3." — six chars plus the trailing space.
    expect(listPrefixWidth("1. text", "1.2.3", false)).toEqual({ ch: 7, px: 4 });
    // Caret inside the prefix reveals the raw number, so measure that instead.
    expect(listPrefixWidth("1. text", "1.2.3", true)).toEqual({ ch: 3, px: 4 });
  });

  it("keeps the number visible on numbered task lines", () => {
    expect(listPrefixWidth("1. [ ] text", "2", false)).toEqual({ ch: 4, px: 24 });
  });
});

describe("hangingIndentPx", () => {
  it("converts the prefix to px using the editor's character width", () => {
    expect(hangingIndentPx({ ch: 4, px: 20 }, 10, 1000)).toBe(60);
  });

  it("caps at a third of the line so a narrow pane keeps room for text", () => {
    expect(hangingIndentPx({ ch: 40, px: 20 }, 10, 300)).toBe(100);
  });

  it("is uncapped before the editor has been measured", () => {
    expect(hangingIndentPx({ ch: 2, px: 0 }, 10, 0)).toBe(20);
  });
});
