import { describe, it, expect } from "vitest";
import { EditorState, Text } from "@codemirror/state";
import { EditorView, type WidgetType } from "@codemirror/view";
import { fenceOpenLen, isFenceCloser, langBlocks, markdownBlocksExtension, ownBlockSave, pickBlock } from "../../alt-text-editor/src/plugins/markdownBlocks";
import { outsideChanges } from "../../alt-text-editor/src/descartesBlock";

describe("fenceOpenLen", () => {
  it("counts the leading backticks of a fence", () => {
    expect(fenceOpenLen("```excalidraw")).toBe(3);
    expect(fenceOpenLen("````excalidraw")).toBe(4);
    expect(fenceOpenLen("`````")).toBe(5);
  });

  it("allows leading indentation", () => {
    expect(fenceOpenLen("   ```js")).toBe(3);
  });

  it("returns 0 for non-fence lines", () => {
    expect(fenceOpenLen("not a fence")).toBe(0);
    expect(fenceOpenLen("`` inline")).toBe(0); // fewer than 3
    expect(fenceOpenLen("")).toBe(0);
  });
});

describe("isFenceCloser", () => {
  it("closes on a bare fence of at least the opener's length", () => {
    expect(isFenceCloser("```", 3)).toBe(true);
    expect(isFenceCloser("````", 3)).toBe(true); // longer bare fence still closes
    expect(isFenceCloser("```   ", 3)).toBe(true); // trailing whitespace ok
  });

  it("does NOT close on a shorter fence (nested ``` inside a ```` block)", () => {
    expect(isFenceCloser("```", 4)).toBe(false);
  });

  it("does NOT close on a fence carrying an info string", () => {
    expect(isFenceCloser("```js", 3)).toBe(false);
    expect(isFenceCloser("```excalidraw", 3)).toBe(false);
  });

  it("does NOT close on a non-fence line", () => {
    expect(isFenceCloser("some text", 3)).toBe(false);
    expect(isFenceCloser("`` ", 3)).toBe(false);
  });
});

describe("langBlocks / pickBlock (which block a drawing saves into)", () => {
  const doc = Text.of("# A\n\n```excalidraw\n\n```\n\n# B\n\n```excalidraw\n\n```\n".split("\n"));
  const blocks = langBlocks(doc, "excalidraw");

  it("finds every block of the language, with its range and body", () => {
    expect(blocks.map((b) => b.body)).toEqual(["", ""]);
    expect(doc.sliceString(blocks[1].from, blocks[1].to)).toBe("```excalidraw\n\n```");
    expect(langBlocks(doc, "univer")).toEqual([]);
  });

  // Two fresh drawings have the same (empty) text: told apart by it, the second's save
  // went into the first block, and its ✕ removed the first.
  it("takes the block at the widget's own position over a text match", () => {
    expect(pickBlock(blocks, "", blocks[1].from)).toBe(blocks[1]);
    expect(pickBlock(blocks, "", blocks[0].from)).toBe(blocks[0]);
  });

  it("off screen (no position), falls back to the text", () => {
    const two = Text.of("```excalidraw\nA\n```\n\n```excalidraw\nB\n```".split("\n"));
    const bs = langBlocks(two, "excalidraw");
    expect(pickBlock(bs, "B", null)).toBe(bs[1]);
    expect(pickBlock(bs, "A", 9999)).toBe(bs[0]);
    expect(pickBlock([], "", 0)).toBeNull();
  });
});

describe("block widgets follow their text", () => {
  const renderer = () => {};
  const ext = markdownBlocksExtension(() => new Map([["excalidraw", renderer]]));
  const make = () => EditorState.create({ doc: "# A\n\n```excalidraw\n{\"a\":1}\n```\n\nEnd.", extensions: [ext] });
  const widgets = (s: EditorState) => {
    const out: { source: string }[] = [];
    for (const src of s.facet(EditorView.decorations)) {
      if (typeof src === "function") continue;
      src.between(0, s.doc.length, (_f, _t, v) => { out.push((v.spec as { widget: { source: string } }).widget); });
    }
    return out;
  };
  const inner = (s: EditorState) => s.doc.toString().indexOf("{\"a\":1}");

  it("an edit outside the block keeps the widget (the embed isn't remounted)", () => {
    const s = make();
    const [w] = widgets(s);
    expect(w.source).toBe("{\"a\":1}");
    const next = s.update({ changes: { from: s.doc.length, insert: "\nmore" } }).state;
    expect(widgets(next)[0]).toBe(w);
  });

  // ⌘Z in the note, a sync, the other pane: the canvas kept the old drawing and its next
  // stroke wrote it back over the change.
  it("a change inside the block from outside its embed gives a fresh widget with the new text", () => {
    const s = make();
    const [w] = widgets(s);
    const at = inner(s);
    const next = s.update({ changes: { from: at, to: at + 7, insert: "{\"b\":2}" } }).state;
    const [w2] = widgets(next);
    expect(w2).not.toBe(w);
    expect(w2.source).toBe("{\"b\":2}");
  });

  it("the embed's own save keeps its widget", () => {
    const s = make();
    const [w] = widgets(s);
    const from = s.doc.toString().indexOf("```excalidraw");
    const to = s.doc.toString().indexOf("```", from + 3) + 3;
    w.source = "{\"b\":2}"; // onSave sets it before dispatching
    const next = s.update({ changes: { from, to, insert: "```excalidraw\n{\"b\":2}\n```" }, annotations: ownBlockSave.of(true) }).state;
    expect(widgets(next)[0]).toBe(w);
    // ...and the rebuild an unrelated edit makes next keeps it too.
    expect(widgets(next.update({ changes: { from: 0, insert: "x" } }).state)[0]).toBe(w);
  });

  // CM hands a dropped widget's DOM to a new widget it finds equal, its save still bound to
  // the old one: a note opened after another with the same (empty) drawing saved into the
  // old widget, and the next keystroke remounted the canvas, losing a stroke.
  it("a widget equals only itself, not another block's with the same text", () => {
    const w = widgets(make())[0] as unknown as WidgetType;
    const w2 = widgets(make())[0] as unknown as WidgetType;
    expect(w2).not.toBe(w);
    expect(w.compare(w2)).toBe(false);
    expect(w.compare(w)).toBe(true);
  });

  // A block at the very start (or end) of the note outlives CM's mapping of the replace:
  // with the same text, the next note showed this one's canvas.
  it("another note opened in the pane (the whole text replaced) gets widgets of its own", () => {
    const s = EditorState.create({ doc: "```excalidraw\n\n```\n\nA.", extensions: [ext] });
    const [w] = widgets(s);
    const next = s.update({ changes: { from: 0, to: s.doc.length, insert: "```excalidraw\n\n```\n\nB, another note." } }).state;
    const [w2] = widgets(next);
    expect(w2).not.toBe(w);
    expect(w2.source).toBe("");
  });

  // A sync, or a rename rewriting [[links]] on both sides of a drawing: one slice from the
  // line above to the line below dropped the widget it covered, and the canvas remounted —
  // a stroke in its save delay, its ⌘Z steps and its zoom gone.
  it("text from outside changed above and below a block left as it was keeps its widget", () => {
    const s = make();
    const [w] = widgets(s);
    const next = s.doc.toString().replace("# A", "# A changed").replace("End.", "End changed.");
    const changes = outsideChanges(s, next);
    expect(changes.length).toBe(2);
    const after = s.update({ changes }).state;
    expect(after.doc.toString()).toBe(next);
    expect(widgets(after)[0]).toBe(w);
    // The block changed too: it's in the change, and renders the new text.
    const synced = next.replace("{\"a\":1}", "{\"b\":2}").replace("# A changed", "# A");
    const [w2] = widgets(after.update({ changes: outsideChanges(after, synced) }).state);
    expect(w2).not.toBe(w);
    expect(w2.source).toBe("{\"b\":2}");
  });

  it("a note that is only the block keeps its widget on the embed's own save", () => {
    const s = EditorState.create({ doc: "```excalidraw\n{\"a\":1}\n```", extensions: [ext] });
    const [w] = widgets(s);
    w.source = "{\"b\":2}"; // onSave sets it before dispatching
    const next = s.update({ changes: { from: 0, to: s.doc.length, insert: "```excalidraw\n{\"b\":2}\n```" }, annotations: ownBlockSave.of(true) }).state;
    expect(widgets(next)[0]).toBe(w);
  });
});
