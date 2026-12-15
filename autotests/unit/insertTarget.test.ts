import { describe, it, expect } from "vitest";
import type { EditorView } from "@codemirror/view";
import { insertableView, insertTargetId, layoutPaneFor, pinCommands, typesIn } from "../../alt-text-editor/src/insertTarget";

// A pane as App sees it: its open file, and an editor whose DOM is laid out (rects) or
// not (display: none under a board, a canvas, habits or a picture).
const pane = (file: string | null, shown: boolean, view = true) => {
  const v = { dom: { getClientRects: () => (shown ? [{}] : []) } } as unknown as EditorView;
  return { getActiveFile: () => file, getEditorView: () => (view ? v : null) };
};

describe("insertableView — where ⌘P's and \"/\"'s inserts go", () => {
  it("the note on screen takes it", () => {
    const p = pane("/v/a.md", true);
    expect(insertableView(p)).toBe(p.getEditorView());
  });
  it("a pane hidden under a board or a canvas does not (it was saved there, unseen)", () => {
    expect(insertableView(pane("/v/a.md", false))).toBeNull();
  });
  it("no note open: the empty editor under the start screen does not", () => {
    expect(insertableView(pane(null, true))).toBeNull();
  });
  it("no pane, or a pane without its editor yet", () => {
    expect(insertableView(null)).toBeNull();
    expect(insertableView(undefined)).toBeNull();
    expect(insertableView(pane("/v/a.md", true, false))).toBeNull();
  });
});

describe("insertTargetId — which pane: keys, last keys, active, the kanban card", () => {
  // App's order: [the editor with the keys, the one that had them last, active, card].
  const order = (focused: string | null, last: string | null, active: string) => [focused, last, active, "pane-card"];

  it("a board with a card beside it: the card takes it, though a layout pane stays active", () => {
    const panes = new Map([["pane-0", pane("/v/hidden.md", false)], ["pane-card", pane("/v/card.md", true)]]);
    // Clicked on the board (the card's editor got the keys, no press in it).
    expect(insertTargetId(panes, order("pane-card", "pane-card", "pane-0"))).toBe("pane-card");
    // Opened with Space or walked to with the arrows: the keys stayed on the board.
    expect(insertTargetId(panes, order(null, null, "pane-0"))).toBe("pane-card");
    // The keys went back to the board (a click on it): the card is still on screen.
    expect(insertTargetId(panes, order(null, "pane-card", "pane-0"))).toBe("pane-card");
  });
  it("a board with no card: nothing on screen takes it", () => {
    const panes = new Map([["pane-0", pane("/v/hidden.md", false)]]);
    expect(insertTargetId(panes, order(null, "pane-card", "pane-0"))).toBeNull();
  });
  it("a split: the editor with the keys first, then the one that had them, then the active one", () => {
    const panes = new Map([["pane-0", pane("/v/a.md", true)], ["pane-1", pane("/v/b.md", true)]]);
    expect(insertTargetId(panes, order("pane-1", "pane-0", "pane-0"))).toBe("pane-1");
    expect(insertTargetId(panes, order(null, "pane-1", "pane-0"))).toBe("pane-1");
    expect(insertTargetId(panes, order(null, null, "pane-0"))).toBe("pane-0");
  });
  it("a pane gone since (a closed card, a removed split) is passed over", () => {
    const panes = new Map([["pane-0", pane("/v/a.md", true)]]);
    expect(insertTargetId(panes, order(null, "pane-card", "pane-0"))).toBe("pane-0");
    expect(insertTargetId(panes, order(null, "pane-3", "pane-0"))).toBe("pane-0");
  });
  it("the start screen (no note open): none", () => {
    const panes = new Map([["pane-0", pane(null, true)]]);
    expect(insertTargetId(panes, order("pane-0", "pane-0", "pane-0"))).toBeNull();
  });
});

describe("layoutPaneFor — where ⌘O, ⇧⌘T, back/forward go from a kanban card", () => {
  it("a layout pane stands for itself", () => {
    expect(layoutPaneFor("pane-1", "pane-card", "pane-0", ["pane-0", "pane-1"])).toBe("pane-1");
  });
  it("the card's pane: the pane it was opened over, not the card (a note there went with the board)", () => {
    expect(layoutPaneFor("pane-card", "pane-card", "pane-1", ["pane-0", "pane-1"])).toBe("pane-1");
  });
  it("that pane gone since (or none known): the first", () => {
    expect(layoutPaneFor("pane-card", "pane-card", "pane-3", ["pane-0", "pane-1"])).toBe("pane-0");
    expect(layoutPaneFor("pane-card", "pane-card", null, ["pane-2"])).toBe("pane-2");
  });
});

describe("typesIn — the editor typed in has the keys again", () => {
  it("a key or text put in counts; a ⌘/Ctrl shortcut doesn't", () => {
    expect(typesIn({ type: "keydown" })).toBe(true);
    expect(typesIn({ type: "keydown", metaKey: false, ctrlKey: false })).toBe(true);
    expect(typesIn({ type: "beforeinput" })).toBe(true);
    expect(typesIn({ type: "beforeinput", ctrlKey: true })).toBe(true); // AltGr's "[" (Ctrl+Alt)
    expect(typesIn({ type: "keydown", metaKey: true })).toBe(false); // ⌘P
    expect(typesIn({ type: "keydown", ctrlKey: true })).toBe(false);
    expect(typesIn({ type: "mousedown" })).toBe(false);
  });
  it("split: typing left after a press on the right note's checkbox — \"/\" → a picker inserts left", () => {
    const panes = new Map([["pane-0", pane("/v/left.md", true)], ["pane-1", pane("/v/right.md", true)]]);
    // App's bookkeeping: a press in a pane takes the keys and makes it active (the focus
    // may stay elsewhere); typing gives them to the editor typed in (typesIn).
    let keys: string | null = "pane-0", active = "pane-0";
    const press = (id: string) => { keys = id; active = id; };
    const event = (e: { type: string; metaKey?: boolean; ctrlKey?: boolean }, at: string | undefined) => {
      if (typesIn(e) && at) keys = at;
    };
    press("pane-1"); // the checkbox: preventDefault on mousedown, the caret stays left
    event({ type: "keydown" }, "pane-0"); // "/"
    event({ type: "beforeinput" }, "pane-0");
    event({ type: "keydown" }, "pane-0"); // Enter on "Insert template"
    // The picker has the focus now — no editor with the keys.
    expect(insertTargetId(panes, [undefined, keys, active, "pane-card"])).toBe("pane-0");
    // ⌘P after the press alone still means the pressed pane; the picker's keys aren't an editor's.
    press("pane-1");
    event({ type: "keydown", metaKey: true }, "pane-0");
    event({ type: "keydown" }, undefined);
    expect(insertTargetId(panes, [undefined, keys, active, "pane-card"])).toBe("pane-1");
  });
});

describe("pinCommands — \"/\" inserts into the editor it was typed in", () => {
  it("split: \"/\" typed left, the right note's checkbox pressed with the menu open, the item clicked — the picker's insert goes left", () => {
    const panes = new Map([["pane-0", pane("/v/left.md", true)], ["pane-1", pane("/v/right.md", true)]]);
    // App's bookkeeping: a press takes the keys and makes the pane active, the focus stays.
    let keys: string | null = "pane-0", active = "pane-0";
    const press = (id: string) => { keys = id; active = id; };
    // "Insert template": opens the picker; its insert, later, asks where (insertPaneId).
    let pickerOpen = false;
    const [insertTemplate] = pinCommands([{ id: "insert-template", name: "Insert Template", callback: () => { pickerOpen = true; } }], () => { keys = "pane-0"; });
    press("pane-1"); // the checkbox: preventDefault on mousedown, the caret and the menu stay left
    insertTemplate.callback(); // a click on the "/" menu (in document.body): no key, no press in a pane
    expect(pickerOpen).toBe(true);
    // The picker has the focus — no editor holds it.
    expect(insertTargetId(panes, [undefined, keys, active, "pane-card"])).toBe("pane-0");
  });
  it("keeps the rest of the command as it was", () => {
    const cmd = { id: "x", name: "X", callback: () => {}, hotkeys: ["⌘B"], paletteOnly: false };
    const [pinned] = pinCommands([cmd], () => {});
    expect({ ...pinned, callback: cmd.callback }).toEqual(cmd);
    expect(pinCommands([], () => {})).toEqual([]);
  });
});
