// Dev-only stand: the real editor extensions in a plain browser page, so CM6 DOM
// can be inspected with browser tools (the Tauri window can't be). Not shipped.
import { EditorView, basicSetup } from "codemirror";
import { EditorState, Prec, type Extension } from "@codemirror/state";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { foldService, foldEffect, foldable } from "@codemirror/language";
import { livePreviewExtensions, listIndentKeymap, registerVaultImages, imageContextEffect } from "./livePreview";
import { listFoldEndLine } from "./editorUtils";
import { withColumnSelection } from "./selectionLayer";
import { clickSelection } from "./clickSelect";
import "./App.css";

const doc = [
  "1. текст",
  "  1.1. текст",
  "    1.1.1. текст ываыаы",
  "  1.2. 123",
  "",
  "- [ ] текст",
  "  - [ ] текст текст текст текст текст текст текст текст",
  "    - [ ] текст текст текст текст текст текст текст текст",
  "  - [ ] текст текст текст текст текст текст текст текст",
  "- [ ] текст текст текст текст текст текст текст текст",
  "- [ ] asdsa",
  "",
  "embed: ![[shot.png]] и с шириной ![[shot.png|200]]",
  "clash: ![[dup.png]]",
  "missing: ![[nope.png]]",
  "wiki рядом: [[заметка]] — не должна съесться эмбедом",
].join("\n");

const view = new EditorView({
  state: EditorState.create({
    doc,
    extensions: [
      withColumnSelection(basicSetup as unknown as Extension[]),
      clickSelection,
      // Enter/Tab/Backspace list behaviour, before markdown() as in EditorPane: both are
      // Prec.high, so the one listed first wins — list continuation bugs are only
      // reproducible with this keymap in place.
      Prec.high(listIndentKeymap),
      markdown({ base: markdownLanguage }),
      EditorView.lineWrapping,
      foldService.of((state, lineStart) => {
        const start = state.doc.lineAt(lineStart);
        const endIdx = listFoldEndLine(
          (n) => (n >= 0 && n < state.doc.lines ? state.doc.line(n + 1).text : undefined),
          state.doc.lines,
          start.number - 1,
        );
        if (endIdx < 0) return null;
        return { from: start.to, to: state.doc.line(endIdx + 1).to };
      }),
      livePreviewExtensions,
      // Mirrors the parts of EditorPane's theme that affect layout/selection, so the
      // stand reproduces the real editor rather than CM's defaults.
      Prec.highest(EditorView.theme({
        "&": { height: "100%", fontSize: "18px", backgroundColor: "#1b1916", color: "#bcbcbc" },
        ".cm-scroller": { fontFamily: 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, monospace' },
        ".cm-content": { padding: "18px 20px", lineHeight: "1.55" },
        ".cm-gutters": { backgroundColor: "#171512", color: "#2b2b2b", border: "none", fontSize: "8px" },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
          backgroundColor: "rgba(216, 164, 74, 0.34) !important",
        },
        ".cm-activeLine": { backgroundColor: "rgba(255,255,255,0.005)" },
        ".cm-selectionMatch": { backgroundColor: "transparent" },
        ".cm-textMatch": {
          backgroundColor: "rgba(216, 164, 74, 0.12)",
          outline: "1px solid rgba(216, 164, 74, 0.8)",
          outlineOffset: "-1px",
          borderRadius: "2px",
        },
      }, { dark: true })),
    ],
  }),
  parent: document.getElementById("stand")!,
});

// A fake vault index so ![[…]] embeds resolve here. The image bytes still can't be
// read outside Tauri, so the widget renders with its "not found" alt — enough to
// check decoration ranges, concealment and that wiki-links aren't swallowed.
registerVaultImages(view, () => [
  "/vault/_files/shot.png",
  "/vault/a/dup.png",
  "/vault/b/dup.png",
]);
view.dispatch({ effects: imageContextEffect.of({ filePath: "/vault/a/note.md" }) });

// Handles for browser-tool driving: fold line N the way the gutter click does.
(window as unknown as Record<string, unknown>).view = view;
(window as unknown as Record<string, unknown>).foldLine = (n: number) => {
  const line = view.state.doc.line(n);
  const range = foldable(view.state, line.from, line.to);
  if (range) view.dispatch({ effects: foldEffect.of(range) });
  return !!range;
};
