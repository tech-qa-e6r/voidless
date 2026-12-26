import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { createCaretHold } from "../../alt-text-editor/src/caretHold";

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

function editor() {
  const caret = createCaretHold();
  let state = EditorState.create({ doc: "one two three", extensions: [caret.extension] });
  /** `event`: "select" is what CodeMirror read from the page, none — the app's own. */
  const select = (anchor: number, head: number, event?: string) => {
    state = state.update({ selection: { anchor, head }, ...(event ? { userEvent: event } : {}) }).state;
    return [state.selection.main.anchor, state.selection.main.head];
  };
  return { caret, select };
}

describe("the caret after a right-click", () => {
  it("stays where the click put it while WebKit's word is read back, and not a moment longer", () => {
    const { caret, select } = editor();
    expect(select(5, 5)).toEqual([5, 5]);
    caret.hold(5);
    expect(select(4, 7, "select")).toEqual([5, 5]);
    expect(select(4, 7, "select.pointer")).toEqual([5, 5]);
    vi.advanceTimersByTime(401);
    expect(select(4, 7, "select")).toEqual([4, 7]);
  });

  it("gives way to the app's own selection, which stays then", () => {
    const { caret, select } = editor();
    select(5, 5);
    caret.hold(5);
    expect(select(0, 13)).toEqual([0, 13]);
    expect(select(4, 7, "select")).toEqual([0, 13]);
  });
});
