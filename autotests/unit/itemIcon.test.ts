import { describe, it, expect } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ICON_CHOICES, ICON_COLORS, clampEmoji, formatLineIcon, parseLineIcon } from "../../alt-text-editor/src/itemIcon";
import { ItemIcon } from "../../alt-text-editor/src/icons";

// A sidebar item's own icon as saved: an emoji (every icon set before the outlines came)
// or "lucide:name#colour".

describe("parseLineIcon / formatLineIcon", () => {
  it("an emoji is not a line icon and is drawn as it was", () => {
    for (const e of ["📓", "🏋️", "✅", "A"]) {
      expect(parseLineIcon(e)).toBeNull();
      expect(renderToStaticMarkup(createElement(ItemIcon, { value: e }))).toBe(e);
    }
  });

  it("every icon and colour of the window comes back as saved", () => {
    for (const name of ICON_CHOICES) {
      expect(parseLineIcon(formatLineIcon({ name }))).toEqual({ name });
      for (const color of ICON_COLORS) expect(parseLineIcon(formatLineIcon({ name, color }))).toEqual({ name, color });
    }
  });

  it("an emoji made of several joined ones stays whole in the field", () => {
    for (const e of ["👩‍💻", "👨‍👩‍👧‍👦", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "🏋🏽‍♀️", "📓", "AB", ""]) expect(clampEmoji(e)).toBe(e);
    expect(clampEmoji("👩‍💻👩‍💻👩‍💻")).toBe("👩‍💻👩‍💻");
  });

  it("no icon or colour is offered twice", () => {
    expect(new Set(ICON_CHOICES).size).toBe(ICON_CHOICES.length);
    expect(new Set(ICON_COLORS).size).toBe(ICON_COLORS.length);
  });

  it("an icon this version doesn't have, or a broken value, draws nothing", () => {
    for (const v of ["lucide:not-yet", "lucide:", "lucide:constructor", "lucide:star#red", "lucide:star;x"]) {
      expect(parseLineIcon(v)).toBe("unknown");
      expect(renderToStaticMarkup(createElement(ItemIcon, { value: v }))).toBe("");
    }
  });

  it("the colour goes on the icon alone", () => {
    expect(renderToStaticMarkup(createElement(ItemIcon, { value: "lucide:star#c47e71" }))).toMatch(/^<svg [^>]*style="color:#c47e71">/);
    expect(renderToStaticMarkup(createElement(ItemIcon, { value: "lucide:star" }))).not.toContain("style=");
  });
});
