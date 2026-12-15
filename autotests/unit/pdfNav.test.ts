import { describe, it, expect } from "vitest";
import {
  cleanTitle, destPage, destTop, flattenOutline, outlineIndexFor, outlineTitleFor, pageLabel, parsePageInput, safeLinkUrl,
} from "../../alt-text-editor/src/pdf/pdfNav";
import type { PdfOutlineNode } from "../../alt-text-editor/src/pdf/pdfjs-types";

// Getting around a PDF: destinations, links that may leave the app, page labels, contents.

// A 612×792 pt page as pdf.js's PageViewport makes it at scale 1, upright and turned 90°.
const upright = { transform: [1, 0, 0, -1, 0, 792], height: 792, rawDims: { pageY: 0, pageHeight: 792 } };
const turned = { transform: [0, 1, 1, 0, 0, 0], height: 612, rawDims: { pageY: 0, pageHeight: 792 } };
const name = (n: string) => ({ name: n });

describe("destPage", () => {
  it("names a page by reference or by index", () => {
    expect(destPage([{ num: 12, gen: 0 }, name("XYZ"), 0, 700, null])).toEqual({ ref: { num: 12, gen: 0 } });
    expect(destPage([3, name("Fit")])).toEqual({ index: 3 });
  });

  it("is null for anything else", () => {
    expect(destPage(null)).toBeNull();
    expect(destPage([])).toBeNull();
    expect(destPage([-1, name("Fit")])).toBeNull();
    expect(destPage(["x", name("Fit")])).toBeNull();
    expect(destPage("chapter1")).toBeNull();
  });
});

describe("destTop", () => {
  it("XYZ: its top, from the page's top", () => {
    expect(destTop([0, name("XYZ"), 72, 594, 0], upright)).toBeCloseTo(0.25, 6);
  });

  it("XYZ without a top, Fit and FitV: the page's top (null)", () => {
    expect(destTop([0, name("XYZ"), null, null, null], upright)).toBeNull();
    expect(destTop([0, name("Fit")], upright)).toBeNull();
    expect(destTop([0, name("FitV"), 100], upright)).toBeNull();
  });

  it("FitH: its top; a missing or negative one is the page's top", () => {
    expect(destTop([0, name("FitH"), 396], upright)).toBeCloseTo(0.5, 6);
    expect(destTop([0, name("FitBH"), null], upright)).toBeNull();
    expect(destTop([0, name("FitH"), -5], upright)).toBeNull();
  });

  it("FitR: the rectangle's upper edge", () => {
    expect(destTop([0, name("FitR"), 0, 396, 100, 594], upright)).toBeCloseTo(0.25, 6);
    expect(destTop([0, name("FitR"), 0, null, 100, 594], upright)).toBeNull();
  });

  it("follows the page's rotation", () => {
    // Turned 90°: what's down the shown page is across the PDF's x.
    expect(destTop([0, name("XYZ"), 306, 700, 0], turned)).toBeCloseTo(0.5, 6);
  });

  it("past the bottom is the bottom; junk is null", () => {
    expect(destTop([0, name("XYZ"), 0, -100, 0], upright)).toBe(1);
    expect(destTop([0, name("Nope"), 1, 2], upright)).toBeNull();
    expect(destTop("x", upright)).toBeNull();
  });
});

describe("safeLinkUrl", () => {
  it("lets web and mail links out", () => {
    expect(safeLinkUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
    expect(safeLinkUrl("http://example.com")).toBe("http://example.com/");
    expect(safeLinkUrl("mailto:me@example.com")).toBe("mailto:me@example.com");
  });

  it("drops a user and password from the address", () => {
    expect(safeLinkUrl("https://user:secret@example.com/x")).toBe("https://example.com/x");
  });

  it("keeps everything else in", () => {
    for (const bad of ["file:///etc/passwd", "javascript:alert(1)", "smb://host/share", "tel:123", "ftp://x/y", "data:text/html,x", "vscode://x", "", "/relative", 42, null]) {
      expect(safeLinkUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe("page labels", () => {
  const labels = ["i", "ii", "iii", "1", "2", "A-1"];

  it("pageLabel: the PDF's label, else the number", () => {
    expect(pageLabel(labels, 2)).toBe("ii");
    expect(pageLabel(null, 7)).toBe("7");
    expect(pageLabel(["", " "], 2)).toBe("2");
  });

  it("parsePageInput: a label first, then a number in range", () => {
    expect(parsePageInput("iii", labels, 6)).toBe(3);
    expect(parsePageInput("1", labels, 6)).toBe(4); // the label "1" is page 4
    expect(parsePageInput("a-1", labels, 6)).toBe(6);
    expect(parsePageInput(" 5 ", null, 6)).toBe(5);
    expect(parsePageInput("7", null, 6)).toBeNull();
    expect(parsePageInput("0", null, 6)).toBeNull();
    expect(parsePageInput("x", labels, 6)).toBeNull();
    expect(parsePageInput("", labels, 6)).toBeNull();
  });
});

describe("outline", () => {
  const node = (title: string, items: PdfOutlineNode[] = []): PdfOutlineNode =>
    ({ title, bold: false, italic: false, dest: null, url: null, items });

  it("flattens depth-first with depths, titles on one line", () => {
    const flat = flattenOutline([node("Part 1", [node("Ch\u00001\n one"), node("Ch 2")]), node("Part 2")]);
    expect(flat.map((f) => [f.entry.title, f.entry.depth])).toEqual([["Part 1", 0], ["Ch1 one", 1], ["Ch 2", 1], ["Part 2", 0]]);
    expect(flattenOutline(null)).toEqual([]);
  });

  it("cleanTitle tolerates junk", () => {
    expect(cleanTitle(undefined)).toBe("");
    expect(cleanTitle("  a\t\tb  ")).toBe("a b");
  });

  it("outlineTitleFor: the last entry at or before the page, the deeper on a tie", () => {
    const entries = [
      { title: "Part 1", page: 3, depth: 0 },
      { title: "Chapter 1", page: 3, depth: 1 },
      { title: "Chapter 2", page: 10, depth: 1 },
      { title: "Lost", page: null, depth: 1 },
      { title: "Part 2", page: 20, depth: 0 },
    ];
    expect(outlineTitleFor(entries, 2)).toBeNull();
    expect(outlineTitleFor(entries, 3)).toBe("Chapter 1");
    expect(outlineTitleFor(entries, 15)).toBe("Chapter 2");
    expect(outlineTitleFor(entries, 99)).toBe("Part 2");
    expect(outlineTitleFor([], 5)).toBeNull();
    // The contents tab marks the same entry.
    expect(outlineIndexFor(entries, 15)).toBe(2);
    expect(outlineIndexFor(entries, 1)).toBe(-1);
  });
});
