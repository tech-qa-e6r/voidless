// The PDF reader: opens the file with pdf.js (pdfjs.ts) and shows it in PdfReader — pages,
// thumbnails, contents, highlights, bookmarks, find. Here: the file's way in — loading,
// asking for a password, "couldn't open", and the webview's own viewer when pdf.js can't
// run in this webview at all (PdfNativeView). A change of the file on disk (`reloadKey`)
// opens it again where the reader was; a move or rename of it in the app keeps it open.

import React from "react";
import { readFile, stat, type FileInfo } from "@tauri-apps/plugin-fs";
import { t } from "../i18n";
import { getPdfDocument, pdfjsReady } from "./pdfjs";
import { pdfHasKeys } from "./pdfKeys";
import type { PdfDocumentProxy, PdfjsLib, PdfLoadingTask } from "./pdfjs-types";
import type { PdfSpot } from "./pdfGeometry";
import { vaultRel } from "./pdfMarks";
import { pdfMovedInApp } from "./pdfMarksStore";
import { loadPdfSettings } from "./pdfSettings";
import PdfNativeView from "./PdfNativeView";
import PdfReader from "./PdfReader";
import { PdfDockButtons } from "./PdfToolbar";
import { pdfFileName } from "./pdfDock";
import "./pdfViewer.css";

interface PdfViewerProps {
  /** The PDF as the file tree holds it (absolute). */
  path: string;
  /** The vault as the app holds it. */
  vaultRoot: string;
  /** Bumps when the file changed on disk: open it again, keep the place. */
  reloadKey?: number;
  /** Docked beside the notes (App, pdfDock.ts) rather than over the whole area. */
  docked?: boolean;
  /** Beside the notes ↔ the whole area; the toolbar shows the button when given. */
  onToggleDock?: () => void;
  /** Closes the docked reader (its ✕, as ⌘W in it). */
  onClose?: () => void;
}

type Stage =
  | { kind: "loading" }
  | { kind: "password"; wrong: boolean; submit: (password: string) => void; cancel: () => void }
  | { kind: "locked" }
  | { kind: "failed" }
  | { kind: "native" }
  | { kind: "ready"; lib: PdfjsLib; doc: PdfDocumentProxy };

/** More pages than any real book: the reader lays every page out, and a crafted file of a
 *  few KB can claim a billion. */
const MAX_PAGES = 50_000;

/** A file's bytes as of when it was read, by size and modification time. */
const stampOf = (info: FileInfo | null) => (info ? `${info.size}:${info.mtime?.getTime() ?? ""}` : null);

function PdfViewer({ path, vaultRoot, reloadKey = 0, docked = false, onToggleDock, onClose }: PdfViewerProps) {
  // The file shown: another one opened gets a new id; this one moved or renamed in the
  // app keeps it — the document stays open as it was (App moved its marks already).
  const [file, setFile] = React.useState({ path, id: 0 });
  let fileId = file.id;
  if (file.path !== path) {
    fileId = pdfMovedInApp(file.path, path) ? file.id : file.id + 1;
    setFile({ path, id: fileId });
  }
  // Opened again: the file changed on disk, or after Cancel on the password.
  const [version, setVersion] = React.useState(0);
  const [retry, setRetry] = React.useState(0);
  const key = `${fileId}\n${version}\n${retry}`;
  const [stage, setStage] = React.useState<Stage & { key: string }>({ kind: "loading", key });
  /** Where the reader was in this file: a reload opens it there. */
  const spotRef = React.useRef<{ fileId: number; spot: PdfSpot } | null>(null);
  /** The bytes shown (stampOf): the watcher also reports a file that didn't change — the
   *  new path of a rename, a cloud client touching it. */
  const shownRef = React.useRef<string | null>(null);
  /** The reader had the keyboard when it left for a reload (or a password was typed):
   *  the stand-in shown meanwhile keeps it for the reader. */
  const keysRef = React.useRef(false);
  const standInRef = React.useRef<HTMLDivElement>(null);

  // reloadKey is the app's one counter: only a change of it while this viewer is up counts.
  const reloadRef = React.useRef(reloadKey);
  React.useEffect(() => {
    if (reloadKey === reloadRef.current) return;
    reloadRef.current = reloadKey;
    let live = true;
    const reload = () => { keysRef.current = pdfHasKeys(); setVersion((v) => v + 1); };
    stat(path).then(
      (info) => { if (live && stampOf(info) !== shownRef.current) reload(); },
      () => { if (live) reload(); },
    );
    return () => { live = false; };
    // path: as it is when the watcher speaks.
  }, [reloadKey]);

  React.useEffect(() => {
    let live = true;
    let task: PdfLoadingTask | null = null;
    const show = (s: Stage) => { if (live) setStage({ ...s, key }); };
    show({ kind: "loading" });
    (async () => {
      let pdfjs: Awaited<ReturnType<typeof pdfjsReady>>;
      try {
        pdfjs = await pdfjsReady();
      } catch (e) {
        console.warn("PDF: pdf.js can't run here, the webview's own viewer instead:", e);
        show({ kind: "native" });
        return;
      }
      let data: Uint8Array;
      let info: FileInfo | null;
      try {
        [data, info] = await Promise.all([readFile(path), stat(path).catch(() => null), loadPdfSettings()]);
      } catch {
        show({ kind: "failed" });
        return;
      }
      if (!live) return;
      shownRef.current = stampOf(info);
      const opening = getPdfDocument(pdfjs.lib, pdfjs.worker, data);
      task = opening;
      opening.onPassword = (update, reason) => show({
        kind: "password",
        wrong: reason === 2,
        submit: (password) => { keysRef.current = pdfHasKeys(); show({ kind: "loading" }); update(password); },
        cancel: () => { void opening.destroy(); show({ kind: "locked" }); },
      });
      try {
        const doc = await opening.promise;
        if (doc.numPages > MAX_PAGES) {
          console.warn("PDF: too many pages to open", path, doc.numPages);
          void opening.destroy();
          show({ kind: "failed" });
          return;
        }
        show({ kind: "ready", lib: pdfjs.lib, doc });
      } catch (e) {
        if (!live || opening.destroyed) return;
        console.warn("PDF: couldn't open", path, e);
        show({ kind: "failed" });
      }
    })();
    // The reader (a child) has let go of the document by now: React runs a removed
    // subtree's cleanups before its parent's.
    return () => { live = false; void task?.destroy(); };
    // Not on `path` alone: a move keeps the document (fileId stays).
  }, [key]);

  const rel = React.useMemo(() => vaultRel(vaultRoot, path), [vaultRoot, path]);
  const onSpot = React.useCallback((spot: PdfSpot) => { spotRef.current = { fileId, spot }; }, [fileId]);

  // A stage of another load (the file just changed) is never shown, not even for a frame.
  const s: Stage = stage.key === key ? stage : { kind: "loading" };
  // The reader (or the password field) left the page with the focus, which is on <body>
  // now: the stand-in takes it, or focusReturn would hand it to the tree or a field used
  // before, and the reader back wouldn't take it (PdfReader).
  React.useLayoutEffect(() => {
    const a = document.activeElement;
    if (keysRef.current && (!a || a === document.body)) standInRef.current?.focus({ preventScroll: true });
    keysRef.current = false;
  }, [key, s.kind]);
  const dockButtons = <PdfDockButtons docked={docked} name={pdfFileName(path)} onToggleDock={onToggleDock} onClose={onClose} />;
  if (s.kind === "native") {
    // Beside the notes, a strip above the webview's own viewer (not over it: Edge's has its
    // own toolbar in that corner) with the reader's way out. No .pdfv: App would leave keys
    // to a reader that isn't there (pdfKeys.ts).
    if (!docked) return <PdfNativeView path={path} />;
    return (
      <div className="pdfv-native-docked">
        <div className="pdfv-dockstrip">{dockButtons}</div>
        <PdfNativeView path={path} />
      </div>
    );
  }
  if (s.kind === "ready") {
    return (
      <PdfReader
        key={key}
        lib={s.lib}
        doc={s.doc}
        path={path}
        rel={rel}
        vaultRoot={vaultRoot}
        startSpot={spotRef.current?.fileId === fileId ? spotRef.current.spot : null}
        onSpot={onSpot}
        docked={docked}
        onToggleDock={onToggleDock}
        onClose={onClose}
      />
    );
  }
  return (
    <div ref={standInRef} className="pdfv" tabIndex={-1}>
      {/* Beside the notes, a file still loading, locked or broken can be closed here too. */}
      {docked && <div className="pdfv-dock-corner">{dockButtons}</div>}
      <div className="pdfv-state">
        {s.kind === "loading" && <span className="pdfv-state-text">{t("loading…")}</span>}
        {s.kind === "failed" && <span className="pdfv-state-text">{t("Couldn't open this file")}</span>}
        {s.kind === "password" && <PasswordForm wrong={s.wrong} docked={docked} onSubmit={s.submit} onCancel={s.cancel} />}
        {s.kind === "locked" && (
          <div className="pdfv-password">
            <div className="pdfv-password-title">{t("This PDF is protected with a password.")}</div>
            <div className="pdfv-password-actions">
              <button className="pdfv-btn pdfv-btn--accent" onClick={() => setRetry((n) => n + 1)}>{t("Enter password")}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// Its props are plain values and App's steady callbacks: App's renders for anything else (a
// rescan of the tree, a menu, the zoom) don't reach the reader, its sidebar and toolbar.
export default React.memo(PdfViewer);

function PasswordForm({ wrong, docked, onSubmit, onCancel }: { wrong: boolean; docked: boolean; onSubmit: (password: string) => void; onCancel: () => void }) {
  const [value, setValue] = React.useState("");
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    // Beside the notes, only where the reader would take the keys itself (PdfReader): a
    // reload asking again mid-typing took the note's caret, and Enter sent the note's
    // words as the password.
    const a = document.activeElement;
    if (docked && a && a !== document.body && !a.closest(".pdfv") && !a.classList.contains("file-list")) return;
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [wrong]);
  // Not a <form>: the CSP allows no form submission (form-action 'none').
  return (
    <div className="pdfv-password">
      <div className="pdfv-password-title">{t("This PDF is protected with a password.")}</div>
      <input
        ref={inputRef}
        className={`pdfv-field${wrong ? " pdfv-field--wrong" : ""}`}
        type="password"
        autoComplete="off"
        spellCheck={false}
        placeholder={t("Password")}
        aria-label={t("Password")}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); onCancel(); }
          else if (e.key === "Enter" && value) { e.preventDefault(); onSubmit(value); }
        }}
      />
      {wrong && <div className="pdfv-password-wrong">{t("Wrong password — try again.")}</div>}
      <div className="pdfv-password-actions">
        <button type="button" className="pdfv-btn" onClick={onCancel}>{t("Cancel")}</button>
        <button type="button" className="pdfv-btn pdfv-btn--accent" disabled={!value} onClick={() => onSubmit(value)}>{t("Open")}</button>
      </div>
    </div>
  );
}
