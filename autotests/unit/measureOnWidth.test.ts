import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorView } from "@codemirror/view";
import { watchWidth } from "../../alt-text-editor/src/measureOnWidth";

afterEach(() => { vi.unstubAllGlobals(); });

describe("watchWidth", () => {
  it("measures the editor on a new width only, until it's stopped", () => {
    let resized = () => {};
    const disconnect = vi.fn(), observe = vi.fn(), requestMeasure = vi.fn();
    vi.stubGlobal("ResizeObserver", class {
      constructor(cb: () => void) { resized = cb; }
      observe = observe;
      disconnect = disconnect;
    });
    const scrollDOM = { clientWidth: 800 };
    const stop = watchWidth({ scrollDOM, requestMeasure } as unknown as EditorView);
    expect(observe).toHaveBeenCalledWith(scrollDOM);
    // The observer's first call, and one for the height: CodeMirror sees to those itself.
    resized();
    expect(requestMeasure).not.toHaveBeenCalled();
    scrollDOM.clientWidth = 410;
    resized();
    resized();
    expect(requestMeasure).toHaveBeenCalledTimes(1);
    scrollDOM.clientWidth = 800;
    resized();
    expect(requestMeasure).toHaveBeenCalledTimes(2);
    stop();
    expect(disconnect).toHaveBeenCalled();
  });
});
