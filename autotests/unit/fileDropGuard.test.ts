import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { carriesFiles, createDragGuard, ignoreFileDrop } from "../../alt-text-editor/src/fileDropGuard";

// With the window's native drop off (tauri.conf.json), a drag from Finder/Explorer or a web
// page reaches the page as DOM events: CodeMirror's default inserted a file's text into the
// note, and a drawing added the elements a web page put in the drag.
const drop = (files: number, types: string[]) => ({
  dataTransfer: { files: { length: files }, types } as unknown as DataTransfer,
  preventDefault: vi.fn(),
});

describe("file drops on the editor", () => {
  it("a file from outside is swallowed, not inserted", () => {
    const e = drop(1, ["Files"]);
    expect(ignoreFileDrop(e)).toBe(true);
    expect(e.preventDefault).toHaveBeenCalled();
    // Several files, or a drag whose list isn't filled in yet: the same.
    expect(ignoreFileDrop(drop(3, ["Files", "text/uri-list"]))).toBe(true);
    expect(ignoreFileDrop(drop(0, ["Files"]))).toBe(true);
  });

  it("a text drag is left to CodeMirror (one from outside has stopped at the window)", () => {
    for (const types of [["text/plain"], ["text/plain", "text/html"], ["text/uri-list", "text/plain"], []]) {
      const e = drop(0, types);
      expect(ignoreFileDrop(e), types.join()).toBe(false);
      expect(e.preventDefault).not.toHaveBeenCalled();
    }
    expect(ignoreFileDrop({ dataTransfer: null, preventDefault: vi.fn() })).toBe(false);
    expect(carriesFiles(undefined)).toBe(false);
  });

  it("the editor's drop handler goes through it", () => {
    const pane = readFileSync(resolve(__dirname, "../../alt-text-editor/src/EditorPane.tsx"), "utf-8");
    expect(pane).toMatch(/drop: \(event\) => ignoreFileDrop\(event\)/);
  });
});

describe("drags at the window", () => {
  const drag = (files: number, types: string[]) => ({ ...drop(files, types), stopPropagation: vi.fn() });
  const stopped = (e: ReturnType<typeof drag>) => {
    const p = e.preventDefault.mock.calls.length > 0;
    expect(e.stopPropagation.mock.calls.length > 0).toBe(p);
    return p;
  };
  const start = (isConnected = true, defaultPrevented = false) => ({ target: { isConnected } as unknown as EventTarget, defaultPrevented });
  // What a web page's dragstart can put in: Excalidraw adds those elements, an embedded page among them.
  const fromPage = ["text/plain", "application/vnd.excalidrawlib+json"];

  it("one from outside the app reaches nothing: a web page's drawing elements, its text, a file", () => {
    const g = createDragGuard();
    for (const types of [fromPage, ["text/plain"], ["text/uri-list", "text/html"], []]) {
      const over = drag(0, types);
      g.dragover(over);
      expect(stopped(over), types.join()).toBe(true);
      const e = drag(0, types);
      g.drop(e);
      expect(stopped(e), types.join()).toBe(true);
    }
    for (const e of [drag(1, ["Files"]), drag(0, ["Files"])]) {
      g.drop(e);
      expect(stopped(e)).toBe(true);
    }
  });

  it("one that started in the page goes on to its target, until it ends", () => {
    const g = createDragGuard();
    g.dragstart(start());
    const over = drag(0, fromPage);
    g.dragover(over);
    expect(stopped(over)).toBe(false);
    const e = drag(0, fromPage);
    g.drop(e);
    expect(stopped(e)).toBe(false);
    // The drop ended it: the next drag is from outside again.
    const next = drag(0, fromPage);
    g.drop(next);
    expect(stopped(next)).toBe(true);
    // Ended by dragend (Esc, dropped outside the window): the same.
    g.dragstart(start());
    g.dragend();
    const after = drag(0, ["text/plain"]);
    g.dragover(after);
    expect(stopped(after)).toBe(true);
  });

  it("a file drag stops even when it started in the page", () => {
    const g = createDragGuard();
    g.dragstart(start());
    const e = drag(1, ["Files", "text/uri-list"]);
    g.drop(e);
    expect(stopped(e)).toBe(true);
  });

  it("a cancelled dragstart, or a source gone from the page, doesn't let one from outside through", () => {
    const g = createDragGuard();
    g.dragstart(start(true, true));
    const e = drag(0, fromPage);
    g.drop(e);
    expect(stopped(e)).toBe(true);
    // Its node was removed mid-drag, so its dragend never reached the window.
    g.dragstart(start(false));
    const late = drag(0, fromPage);
    g.dragover(late);
    expect(stopped(late)).toBe(true);
  });

  it("files from outside are handed to the app (copied into the vault): over the window, then dropped", () => {
    const over = vi.fn(), dropped = vi.fn();
    const g = createDragGuard({ over, drop: dropped });
    const e = drag(1, ["Files"]);
    g.dragover(e);
    // Still no target in the page gets them.
    expect(stopped(e)).toBe(true);
    expect((e.dataTransfer as { dropEffect?: string }).dropEffect).toBe("copy");
    expect(over).toHaveBeenLastCalledWith(e);
    g.dragleave();
    expect(over).toHaveBeenLastCalledWith(null);
    const d = drag(2, ["Files"]);
    g.drop(d);
    expect(stopped(d)).toBe(true);
    expect(dropped).toHaveBeenCalledWith(d);
    expect(over).toHaveBeenLastCalledWith(null);
  });

  it("a picture dragged out of a note (it carries Files too) isn't one from outside, nor is a web page's text", () => {
    const over = vi.fn(), dropped = vi.fn();
    const g = createDragGuard({ over, drop: dropped });
    g.dragstart(start());
    const pic = drag(1, ["Files"]);
    g.dragover(pic);
    g.drop(pic);
    expect(stopped(pic)).toBe(true);
    const text = drag(0, ["text/plain", "text/html"]);
    g.dragover(text);
    g.drop(text);
    expect(stopped(text)).toBe(true);
    expect(dropped).not.toHaveBeenCalled();
    expect(over.mock.calls.every((c) => c[0] === null)).toBe(true);
  });

  it("are caught before any target, with the start seen after the targets", () => {
    const app = readFileSync(resolve(__dirname, "../../alt-text-editor/src/App.tsx"), "utf-8");
    expect(app).toContain(`window.addEventListener("dragstart", guard.dragstart)`);
    expect(app).toContain(`window.addEventListener("dragend", guard.dragend, true)`);
    expect(app).toContain(`window.addEventListener("dragover", guard.dragover, true)`);
    expect(app).toContain(`window.addEventListener("dragleave", guard.dragleave, true)`);
    expect(app).toContain(`window.addEventListener("drop", guard.drop, true)`);
  });
});
