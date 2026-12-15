import { describe, it, expect } from "vitest";
import {
  DOCK_DEFAULT, DOCK_DIVIDER, DOCK_MIN, DOCK_PANES_MIN,
  clampDockWidth, dockAfterDelete, dockRestorable, dockWidthCss, opensInDock, pdfFileName, pdfOnScreen, storedDockWidth,
} from "../../alt-text-editor/src/pdf/pdfDock";

// The PDF beside the notes ("Open to the side"): its width on the divider, where a PDF
// opens while one is docked, and what a delete leaves of it.

const isPdf = (p: string) => p.toLowerCase().endsWith(".pdf");

describe("clampDockWidth", () => {
  it("keeps a width that leaves both sides their minimum", () => {
    expect(clampDockWidth(500, 1200)).toBe(500);
    expect(clampDockWidth(500.6, 1200)).toBe(501);
  });

  it("never narrower than the reader's minimum", () => {
    expect(clampDockWidth(100, 1200)).toBe(DOCK_MIN);
    expect(clampDockWidth(-50, 1200)).toBe(DOCK_MIN);
  });

  it("leaves the notes their minimum and the divider its room", () => {
    expect(clampDockWidth(5000, 1200)).toBe(1200 - DOCK_PANES_MIN - DOCK_DIVIDER);
  });

  it("an area too narrow for both is split in half — the notes aren't squeezed to a sliver", () => {
    // (500 − 6) / 2: reader 247, divider 6, notes 247.
    expect(clampDockWidth(500, 500)).toBe(247);
    expect(clampDockWidth(100, 500)).toBe(247);
    // An area just too narrow for both minimums (680 < 320 + 6 + 360): the half wins over
    // the notes' minimum, never more than the reader's own minimum.
    expect(clampDockWidth(400, 680)).toBe(DOCK_MIN);
    expect(clampDockWidth(400, 600)).toBe(297);
  });

  it("a width that isn't a number is the default", () => {
    expect(clampDockWidth(NaN, 2000)).toBe(DOCK_DEFAULT);
  });
});

describe("dockWidthCss", () => {
  it("clamps in CSS against the area as it is (clamp's minimum — the reader's, or half the area — wins over its maximum)", () => {
    expect(dockWidthCss(480.4)).toBe(`clamp(min(${DOCK_MIN}px, calc(50% - ${DOCK_DIVIDER / 2}px)), 480px, calc(100% - ${DOCK_PANES_MIN + DOCK_DIVIDER}px))`);
  });
});

describe("dockRestorable", () => {
  it("a dock brought back takes only a free place", () => {
    expect(dockRestorable(null, null, isPdf)).toBe(true);
    // A picture over the area: the dock waits hidden behind it.
    expect(dockRestorable(null, "/v/shot.png", isPdf)).toBe(true);
  });

  it("not over another dock, nor over a PDF opened over the area meanwhile", () => {
    expect(dockRestorable("/v/b.pdf", null, isPdf)).toBe(false);
    expect(dockRestorable(null, "/v/b.pdf", isPdf)).toBe(false);
  });
});

describe("pdfFileName", () => {
  it("names the file of a tree path, a Windows vault root's too", () => {
    expect(pdfFileName("/v/Books/a b.pdf")).toBe("a b.pdf");
    expect(pdfFileName("C:\\Users\\me\\Vault/Books/x.pdf")).toBe("x.pdf");
    expect(pdfFileName("C:\\Users\\me\\Vault\\y.pdf")).toBe("y.pdf");
  });
});

describe("storedDockWidth", () => {
  it("takes a sane stored number, rounded", () => {
    expect(storedDockWidth(640)).toBe(640);
    expect(storedDockWidth(640.7)).toBe(641);
  });

  it("anything else is the default", () => {
    for (const v of [null, undefined, "640", NaN, Infinity, 10, 1e9, {}]) expect(storedDockWidth(v)).toBe(DOCK_DEFAULT);
  });
});

describe("pdfOnScreen", () => {
  it("the docked PDF is the reader's whenever there is one", () => {
    expect(pdfOnScreen("/v/a.pdf", null, isPdf)).toEqual({ path: "/v/a.pdf", docked: true });
    // A picture over the area: the dock stays (hidden behind it).
    expect(pdfOnScreen("/v/a.pdf", "/v/shot.png", isPdf)).toEqual({ path: "/v/a.pdf", docked: true });
  });

  it("else a PDF over the whole area; a picture there is no reader", () => {
    expect(pdfOnScreen(null, "/v/b.PDF", isPdf)).toEqual({ path: "/v/b.PDF", docked: false });
    expect(pdfOnScreen(null, "/v/shot.png", isPdf)).toBeNull();
    expect(pdfOnScreen(null, null, isPdf)).toBeNull();
  });
});

describe("opensInDock", () => {
  it("a PDF goes into the dock while one is docked — never a second reader", () => {
    expect(opensInDock("/v/b.pdf", "/v/a.pdf", isPdf)).toBe(true);
    expect(opensInDock("/v/a.pdf", "/v/a.pdf", isPdf)).toBe(true);
  });

  it("a picture, or any PDF with no dock, opens over the whole area", () => {
    expect(opensInDock("/v/shot.png", "/v/a.pdf", isPdf)).toBe(false);
    expect(opensInDock("/v/b.pdf", null, isPdf)).toBe(false);
  });
});

describe("dockAfterDelete", () => {
  it("closes when the PDF or a folder above it went", () => {
    expect(dockAfterDelete("/v/Books/a.pdf", ["/v/Books/a.pdf"])).toBeNull();
    expect(dockAfterDelete("/v/Books/a.pdf", ["/v/Notes/x.md", "/v/Books"])).toBeNull();
  });

  it("stays when something else went (a name that only starts the same too)", () => {
    expect(dockAfterDelete("/v/Books/a.pdf", ["/v/Book"])).toBe("/v/Books/a.pdf");
    expect(dockAfterDelete("/v/Books/a.pdf", ["/v/Books/a.pdf.bak", "/v/Other"])).toBe("/v/Books/a.pdf");
    expect(dockAfterDelete(null, ["/v/Books"])).toBeNull();
  });
});
