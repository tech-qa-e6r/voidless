// A drag from outside the app (a file from Finder/Explorer, a picture or text from a web
// page or another app) reaches no target in the page, as when the window's native drop
// handler took every drag. That handler is off (tauri.conf.json `dragDropEnabled: false`:
// it added a dropped folder to page code's read scope), so such a drag reaches the page as
// DOM events: CodeMirror inserted a dropped file's text or a page's text, a drawing loaded
// a file or added the elements a web page put in the drag (`application/vnd.excalidrawlib+json`,
// past the cleanup in excalidrawData.ts — an embedded page among them).
// The window stops every drag that didn't start in this page, and every file drag
// (`createDragGuard`); the editor ignores a file drop that gets through (`ignoreFileDrop`).
// Files dragged in from outside are handed to the app (`FileDropHandlers`), which copies
// them into the vault (fileImport.ts) — read from the drop's own bytes, nothing more.
// Drags inside the app (file tree, tabs, kanban, drawings) run on mouse events; a drag
// that starts in the page (text in a note) goes on to its target.

/** Does this drag carry files? */
export function carriesFiles(data: Pick<DataTransfer, "files" | "types"> | null | undefined): boolean {
  if (!data) return false;
  return (data.files?.length ?? 0) > 0 || Array.from(data.types ?? []).includes("Files");
}

/** A CodeMirror `drop` handler: a file drop is swallowed (true — CodeMirror skips its own). */
export function ignoreFileDrop(event: Pick<DragEvent, "dataTransfer" | "preventDefault">): boolean {
  if (!carriesFiles(event.dataTransfer)) return false;
  event.preventDefault();
  return true;
}

type DragOver = Pick<DragEvent, "dataTransfer" | "preventDefault" | "stopPropagation">;

/** The window's drag listeners (App.tsx). `dragstart` (bubble phase, so a cancelled one,
 *  which starts no drag, isn't counted) remembers where a drag of this page began, and
 *  `dragend` (capture) forgets it. `dragover`/`drop` (capture, before any target) stop a
 *  drag from anywhere else, or one with files — cancelled too, so the webview doesn't open
 *  what was dropped. A drag whose source has left the page counts as from elsewhere: its
 *  `dragend` may never reach the window. */
/** What the app does with files dragged in from outside (none started in this page). */
export interface FileDropHandlers {
  /** They're over the window — `event.target` is what's under the pointer; null: the drag
   *  left the window, or ended. */
  over?: (event: DragEvent | null) => void;
  /** They were dropped. Read `event.dataTransfer` before any await: it empties after. */
  drop?: (event: DragEvent) => void;
}

export function createDragGuard(handlers: FileDropHandlers = {}) {
  let source: { isConnected?: boolean } | null = null;
  const stop = (event: DragOver): void => {
    if (source?.isConnected && !carriesFiles(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
  };
  /** Files from outside: a picture dragged out of a note carries "Files" too, and isn't one. */
  const filesIn = (event: DragOver): boolean => !source?.isConnected && carriesFiles(event.dataTransfer);
  return {
    dragstart(event: Pick<DragEvent, "target" | "defaultPrevented">): void {
      source = event.defaultPrevented ? null : (event.target as unknown as { isConnected?: boolean } | null);
    },
    dragend(): void {
      source = null;
    },
    dragover(event: DragOver): void {
      const files = filesIn(event);
      stop(event);
      if (!files) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      handlers.over?.(event as DragEvent);
    },
    /** Every element the drag leaves fires it: the app hides its hint only when no
     *  dragover follows (WebKit gives no relatedTarget to tell leaving the window). */
    dragleave(): void {
      handlers.over?.(null);
    },
    drop(event: DragOver): void {
      const files = filesIn(event);
      stop(event);
      source = null;
      handlers.over?.(null);
      if (files) handlers.drop?.(event as DragEvent);
    },
  };
}
