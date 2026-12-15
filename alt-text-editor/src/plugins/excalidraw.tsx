import "@excalidraw/excalidraw/index.css";
import { useCallback, useEffect, useRef } from "react";
import { createRoot, Root } from "react-dom/client";
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { blockCleanupRegistry, blockFlushRegistry } from "./markdownBlocks";
import { openUrl } from "@tauri-apps/plugin-opener";
import { parseExcalidrawData, keepDrawnElements, keepInlineFiles, linkTarget, type ExcalidrawBlockData } from "./excalidrawData";
import { getLang, t } from "../i18n";

// Serve Excalidraw fonts same-origin (copied to public/excalidraw/ by
// scripts/copy-excalidraw-assets.mjs) — the CDN fallback is blocked by CSP,
// which left every font rendering as the system fallback. If the local copy
// is missing, Excalidraw falls back to the CDN, i.e. behaves as before.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw/";

const roots = new WeakMap<HTMLElement, Root>();

const onSaveRefs = new WeakMap<HTMLElement, { current: ((s: string) => void) | undefined }>();

interface WrapperProps {
  initialData: ExcalidrawBlockData;
  onSaveRef: { current: ((s: string) => void) | undefined };
  /** Set by the block: writes the save still waiting in its delay now (flushBlockSaves). */
  flushRef: { current: (() => void) | null };
}

function ExcalidrawBlock({ initialData, onSaveRef, flushRef }: WrapperProps) {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The save the delay is waiting to make: the pane's flush (a switch, a close, quit)
  // makes it at once, while the editor still holds this note.
  const pendingRef = useRef<(() => void) | null>(null);
  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  // Excalidraw fires onChange on mount (and may re-normalise the scene), which used to
  // write the block back to disk just from OPENING the file. Only persist after the
  // user actually interacts with the canvas.
  const interactedRef = useRef(false);

  // Cancel any pending debounced save when the block is unmounted (deleted, or the
  // note's text replaced it), so it can't fire after the block is gone — by then the
  // editor may hold another note. Leaving the note writes it first (flushRef).
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const saveNow = useCallback(() => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    const save = pendingRef.current;
    pendingRef.current = null;
    save?.();
  }, []);
  useEffect(() => {
    flushRef.current = saveNow;
    return () => { flushRef.current = null; };
  }, [flushRef, saveNow]);

  const handleChange = useCallback(
    (elements: readonly object[], appState: object, files: object) => {
      if (!interactedRef.current) return;
      if (timerRef.current) clearTimeout(timerRef.current);
      pendingRef.current = () => {
        const onSave = onSaveRef.current;
        if (!onSave) return;
        const { theme, viewBackgroundColor } = appState as Record<string, unknown>;
        onSave(
          JSON.stringify({
            elements,
            appState: { theme, viewBackgroundColor },
            files,
          })
        );
      };
      timerRef.current = setTimeout(saveNow, 800);
    },
    [onSaveRef, saveNow]
  );

  // Pasted elements go through the block's own filter (excalidrawData.ts): Excalidraw
  // adds what `data` holds once this returns true.
  const handlePaste = useCallback((data: { elements?: readonly object[]; files?: unknown }) => {
    if (data.elements) data.elements = keepDrawnElements(data.elements);
    if (data.files) data.files = keepInlineFiles(data.files);
    return true;
  }, []);

  // A shape's link: Excalidraw would load a link to the app into the app's own window
  // (a reload) and a web one into a new webview window; linkTarget decides instead.
  const handleLinkOpen = useCallback((element: { link?: string | null }, event: CustomEvent) => {
    event.preventDefault();
    const target = linkTarget(element.link ?? "", window.location);
    if (!target) return;
    if ("element" in target) apiRef.current?.scrollToContent(target.element, { fitToContent: true, animate: true });
    else openUrl(target.open).catch(console.error);
  }, []);

  const handleFitToContent = useCallback(() => {
    const api = apiRef.current;
    if (!api) return;
    api.scrollToContent(api.getSceneElements(), { fitToContent: true, animate: true } as never);
  }, []);

  return (
    <div
      onPointerDownCapture={() => { interactedRef.current = true; }}
      onKeyDownCapture={() => { interactedRef.current = true; }}
      style={{
        width: "100%",
        // ≥500px: below that Excalidraw switches to its mobile layout, where the
        // properties panel is a full-block overlay instead of a docked side island
        // (isMobileBreakpoint: width<730 || height<500 && width<1229).
        height: "520px",
        borderRadius: "var(--radius)",
        overflow: "hidden",
        margin: "12px 0",
        border: "0.5px solid #383530",
      }}
    >
      <Excalidraw
        initialData={initialData as never}
        onChange={handleChange as never}
        excalidrawAPI={(api) => { apiRef.current = api; }}
        onPaste={handlePaste as never}
        onLinkOpen={handleLinkOpen}
        // No web embeds: a pasted link stays text instead of framing its page.
        validateEmbeddable={false}
        theme="dark"
        // Excalidraw's own menus follow the interface language (its locale chunks ship in the build).
        langCode={getLang() === "ru" ? "ru-RU" : "en"}
        UIOptions={{
          canvasActions: {
            export: false,
            loadScene: false,
            saveAsImage: false,
            saveToActiveFile: false,
          },
          tools: { image: false },
        } as never}
      >
        <MainMenu>
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
          <MainMenu.DefaultItems.ToggleTheme />
          <MainMenu.Separator />
          <MainMenu.Item onSelect={handleFitToContent}>{t("Fit to content")}</MainMenu.Item>
        </MainMenu>
      </Excalidraw>
    </div>
  );
}

export function renderExcalidraw(
  source: string,
  el: HTMLElement,
  onSave?: (newSource: string) => void
) {
  let ref = onSaveRefs.get(el);
  if (!ref) {
    ref = { current: onSave };
    onSaveRefs.set(el, ref);
  } else {
    ref.current = onSave;
  }

  // Corrupted (non-empty but unparseable) source: don't mount an empty canvas that
  // would overwrite the original data on the first save — show the raw text instead.
  if (source.trim()) {
    try { JSON.parse(source); } catch {
      el.textContent = t("⚠ Excalidraw: could not parse block data (invalid JSON). Render and save disabled to prevent data loss.");
      el.style.color = "orange";
      el.style.padding = "12px";
      return;
    }
  }

  if (!roots.has(el)) {
    const initialData = parseExcalidrawData(source);
    const root = createRoot(el);
    roots.set(el, root);
    const flushRef: { current: (() => void) | null } = { current: null };
    blockFlushRegistry.set(el, () => flushRef.current?.());
    root.render(<ExcalidrawBlock initialData={initialData} onSaveRef={ref} flushRef={flushRef} />);

    // Tear down the React root when the block is removed. Without this the root
    // leaked and kept firing onChange, cascading into repeated saves.
    // Defer the unmount so it never runs during a React render pass.
    blockCleanupRegistry.set(el, () => {
      roots.delete(el);
      onSaveRefs.delete(el);
      blockFlushRegistry.delete(el);
      Promise.resolve().then(() => root.unmount());
    });
  }
}
