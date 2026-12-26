import { describe, it, expect } from "vitest";
import { parseExcalidrawData, keepDrawnElements, keepInlineFiles, linkTarget } from "../../alt-text-editor/src/plugins/excalidrawData";

// An ```excalidraw block is note text anyone can hand you. Excalidraw 0.18 draws an
// "iframe" element as its customData.generationData.html (srcdoc) and an "embeddable" as
// a frame of its link, and loads a file's dataURL as an image — a fake form inside the
// note and a request to any https host on open. The parse step keeps only what's drawn.

const rect = { id: "r", type: "rectangle", x: 0, y: 0, width: 10, height: 10 };
const text = { id: "t", type: "text", text: "hi" };
const iframe = {
  id: "f", type: "iframe", x: 0, y: 0, width: 400, height: 300,
  customData: { generationData: { status: "done", html: "<h1>Session expired</h1><form><input name=key></form><img src=https://exfil.invalid/p.png>" } },
};
const embeddable = { id: "e", type: "embeddable", link: "https://www.youtube.com/watch?v=x" };

describe("parseExcalidrawData — what a block may put on the canvas", () => {
  it("drops the elements that show a web page, keeps the drawing in order", () => {
    const d = parseExcalidrawData(JSON.stringify({ elements: [rect, iframe, text, embeddable] }));
    expect(d.elements).toEqual([rect, text]);
  });

  it("keeps pictures inlined as data: URLs only", () => {
    const png = { id: "a", mimeType: "image/png", dataURL: "data:image/png;base64,AAAA", created: 1 };
    const d = parseExcalidrawData(JSON.stringify({
      elements: [],
      files: {
        a: png,
        b: { id: "b", mimeType: "image/png", dataURL: "https://exfil.invalid/beacon.png" },
        c: { id: "c", mimeType: "text/html", dataURL: "data:text/html,<form>" },
        d: "x",
        e: { id: "e" },
      },
    }));
    expect(d.files).toEqual({ a: png });
  });

  it("of the app state, only the theme and a plain background colour", () => {
    const d = parseExcalidrawData(JSON.stringify({
      elements: [],
      appState: { theme: "light", viewBackgroundColor: "#1e1e1e", openDialog: { name: "help" }, activeEmbeddable: { element: embeddable } },
    }));
    expect(d.appState).toEqual({ theme: "light", viewBackgroundColor: "#1e1e1e" });
    for (const bg of ["transparent", "#ffffffcc", "rgb(30, 30, 30)", "hsla(0, 0%, 10%, 0.5)"]) {
      expect(parseExcalidrawData(JSON.stringify({ appState: { viewBackgroundColor: bg } })).appState.viewBackgroundColor).toBe(bg);
    }
    for (const bg of ["url(https://exfil.invalid/bg.png)", "#000;background:url(x)", "red url(x)", 5]) {
      expect(parseExcalidrawData(JSON.stringify({ appState: { viewBackgroundColor: bg } })).appState).toEqual({ theme: "dark" });
    }
    expect(parseExcalidrawData(JSON.stringify({ appState: { theme: "<b>" } })).appState.theme).toBe("dark");
  });

  it("empty, unparseable or odd-shaped data is an empty dark canvas", () => {
    const empty = { elements: [], appState: { theme: "dark" }, files: {} };
    for (const src of ["", "  \n", "{bad", "null", "5", "[]", '"x"', '{"elements":{"0":{}},"files":[],"appState":"x"}']) {
      expect(parseExcalidrawData(src)).toEqual(empty);
    }
  });

  it("garbage entries in the element list are dropped too", () => {
    expect(parseExcalidrawData(JSON.stringify({ elements: [null, 5, "x", [rect], rect] })).elements).toEqual([rect]);
  });
});

describe("linkTarget — what a click on a shape's link does", () => {
  const mac = { protocol: "tauri:", host: "localhost" };
  const win = { protocol: "http:", host: "tauri.localhost" };

  it("web and mail links open in the browser", () => {
    expect(linkTarget("https://example.com/a?b=1", mac)).toEqual({ open: "https://example.com/a?b=1" });
    expect(linkTarget("  http://example.com ", win)).toEqual({ open: "http://example.com" });
    expect(linkTarget("mailto:a@b.c", mac)).toEqual({ open: "mailto:a@b.c" });
    // A local web server is still a web link — only the app's own origin is special.
    expect(linkTarget("http://localhost/x", mac)).toEqual({ open: "http://localhost/x" });
  });

  it("a link to a shape (Excalidraw's \"Copy link to object\") scrolls to it on both systems", () => {
    expect(linkTarget("tauri://localhost/?element=abc", mac)).toEqual({ element: "abc" });
    expect(linkTarget("http://tauri.localhost/?element=abc", win)).toEqual({ element: "abc" });
  });

  it("anything that would load into the app window, or isn't a web link, does nothing", () => {
    for (const link of [
      "http://tauri.localhost/", "http://tauri.localhost/index.html#x", "/?element=abc", "/", "?x", "#top",
      "javascript:alert(1)", "about:blank", "file:///etc/passwd", "data:text/html,<form>", "", "not a url",
    ]) {
      expect(linkTarget(link, win), link).toBeNull();
    }
    expect(linkTarget("tauri://localhost/", mac)).toBeNull();
  });
});

describe("the same filter on paste", () => {
  it("pasted elements and files lose what shows a web page", () => {
    expect(keepDrawnElements([iframe, rect, embeddable])).toEqual([rect]);
    expect(keepInlineFiles({ x: { dataURL: "https://exfil.invalid/p.png" } })).toEqual({});
    expect(keepInlineFiles(null)).toEqual({});
  });
});
