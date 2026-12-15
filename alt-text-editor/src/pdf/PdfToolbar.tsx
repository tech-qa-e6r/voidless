// The PDF reader's toolbar — a thin strip like the pane's tab bar: sidebar, the page
// field, zoom, bookmark, dark pages, find — and the find bar under it while it's open.

import React from "react";
import { t } from "../i18n";
import { LucidePanelLeft, LucideSearch } from "../icons";
import { menuStep } from "../menuKeys";
import { pageLabel, parsePageInput } from "./pdfNav";
import { ZOOM_MENU, type PdfZoomMode } from "./pdfZoom";
import { PdfIconBookmark, PdfIconChevron, PdfIconClose, PdfIconDock, PdfIconMinus, PdfIconMoon, PdfIconPlus, PdfIconUndock } from "./pdfIcons";

const isMac = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
/** A shortcut as this system writes it: ⌘D on a Mac, Ctrl+D elsewhere. */
export const keyHint = (key: string) => (isMac ? `⌘${key}` : `Ctrl+${key}`);

interface PdfToolbarProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  page: number;
  numPages: number;
  labels: string[] | null;
  onGoToPage: (page: number) => void;
  scale: number;
  zoomMode: PdfZoomMode;
  onZoom: (to: PdfZoomMode | "in" | "out") => void;
  /** The file is in the vault: it can have marks. */
  canMark: boolean;
  bookmarked: boolean;
  onToggleBookmark: () => void;
  dark: boolean;
  onToggleDark: () => void;
  findOpen: boolean;
  onFind: () => void;
  /** The keyboard back to the pages (after Enter or Esc in the page field). */
  onDone: () => void;
  /** Beside the notes (App's dock) or over the whole area: the button moves it across. */
  docked?: boolean;
  onToggleDock?: () => void;
  /** The docked reader's ✕, and the file's name for its title. */
  onClose?: () => void;
  fileName: string;
}

export function PdfToolbar(props: PdfToolbarProps) {
  const { page, numPages, labels } = props;
  // What's typed in the page field; null while it isn't being edited.
  const [draft, setDraft] = React.useState<string | null>(null);
  const [zoomOpen, setZoomOpen] = React.useState(false);
  const widest = React.useMemo(
    () => Math.max(String(numPages).length, ...(labels ?? []).map((l) => l.length)),
    [labels, numPages],
  );

  const shown = pageLabel(labels, page);
  const leaveField = (input: HTMLInputElement) => { setDraft(null); input.blur(); props.onDone(); };

  return (
    <div className="pdfv-toolbar">
      <div className="pdfv-toolbar-start">
        <button
          className={`pdfv-tool${props.sidebarOpen ? " pdfv-tool--on" : ""}`}
          title={props.sidebarOpen ? t("Hide sidebar") : t("Show sidebar")}
          aria-pressed={props.sidebarOpen}
          onClick={props.onToggleSidebar}
        >
          <LucidePanelLeft open={props.sidebarOpen} />
        </button>

        <div className="pdfv-pagebox">
          <input
            className="pdfv-page-field"
            style={{ width: `${Math.min(12, widest) + 1.5}ch` }}
            value={draft ?? shown}
            aria-label={t("Page")}
            title={t("Go to page")}
            spellCheck={false}
            onFocus={(e) => { setDraft(shown); const el = e.currentTarget; requestAnimationFrame(() => el.select()); }}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                const to = parsePageInput(draft ?? "", labels, numPages);
                if (to) props.onGoToPage(to);
                leaveField(e.currentTarget);
              } else if (e.key === "Escape") {
                e.preventDefault();
                leaveField(e.currentTarget);
              }
            }}
          />
          <span className="pdfv-page-count">{labels ? `(${page} / ${numPages})` : `/ ${numPages}`}</span>
        </div>
      </div>

      <div className="pdfv-toolbar-mid">
        <button className="pdfv-tool pdfv-zoom-step" title={`${t("Zoom out")} (${keyHint("−")})`} onClick={() => props.onZoom("out")}>
          <PdfIconMinus />
        </button>
        <ZoomMenu open={zoomOpen} setOpen={setZoomOpen} scale={props.scale} mode={props.zoomMode} onZoom={props.onZoom} />
        <button className="pdfv-tool pdfv-zoom-step" title={`${t("Zoom in")} (${keyHint("+")})`} onClick={() => props.onZoom("in")}>
          <PdfIconPlus />
        </button>
      </div>

      <div className="pdfv-toolbar-end">
        <button
          className={`pdfv-tool pdfv-tool--fold${props.bookmarked ? " pdfv-tool--on" : ""}`}
          title={`${props.bookmarked ? t("Remove the bookmark") : t("Bookmark this page")} (${keyHint("D")})`}
          aria-pressed={props.bookmarked}
          disabled={!props.canMark}
          onClick={props.onToggleBookmark}
        >
          <PdfIconBookmark filled={props.bookmarked} />
        </button>
        <button
          className={`pdfv-tool pdfv-tool--fold${props.dark ? " pdfv-tool--on" : ""}`}
          title={t("Dark pages")}
          aria-pressed={props.dark}
          onClick={props.onToggleDark}
        >
          <PdfIconMoon filled={props.dark} />
        </button>
        <button
          className={`pdfv-tool${props.findOpen ? " pdfv-tool--on" : ""}`}
          title={`${t("Find")} (${keyHint("F")})`}
          onClick={props.onFind}
        >
          <LucideSearch size={15} />
        </button>
        <PdfDockButtons docked={!!props.docked} name={props.fileName} onToggleDock={props.onToggleDock} onClose={props.onClose} />
      </div>
    </div>
  );
}

/** Beside the notes ↔ the whole area, and a docked reader's ✕ naming its file (no tab
 *  shows which PDF is docked) — in the toolbar, over a stand-in (PdfViewer), above the
 *  webview's own viewer. */
export function PdfDockButtons({ docked, name, onToggleDock, onClose }: {
  docked: boolean;
  name: string;
  onToggleDock?: () => void;
  onClose?: () => void;
}) {
  const dockLabel = docked ? t("Fill the whole area") : t("Open to the side");
  const closeLabel = t("Close {name}", { name });
  return (
    <>
      {onToggleDock && (
        <button className="pdfv-tool pdfv-tool--dock" title={dockLabel} aria-label={dockLabel} onClick={onToggleDock}>
          {docked ? <PdfIconUndock /> : <PdfIconDock />}
        </button>
      )}
      {docked && onClose && (
        <button className="pdfv-tool" title={`${closeLabel} (${keyHint("W")})`} aria-label={closeLabel} onClick={onClose}>
          <PdfIconClose />
        </button>
      )}
    </>
  );
}

function ZoomMenu({ open, setOpen, scale, mode, onZoom }: {
  open: boolean;
  setOpen: (open: boolean) => void;
  scale: number;
  mode: PdfZoomMode;
  onZoom: (to: PdfZoomMode) => void;
}) {
  const wrapRef = React.useRef<HTMLDivElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  // Closes on a click anywhere else, like any menu.
  React.useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!(e.target instanceof Node && wrapRef.current?.contains(e.target))) setOpen(false);
    };
    document.addEventListener("pointerdown", close, true);
    // Opened from the keyboard, the chosen item has the focus at once.
    menuRef.current?.querySelector<HTMLElement>(".pdfv-menu-item--on, .pdfv-menu-item")?.focus({ preventScroll: true });
    return () => document.removeEventListener("pointerdown", close, true);
  }, [open, setOpen]);

  const pick = (to: PdfZoomMode) => { setOpen(false); onZoom(to); };
  const items: { mode: PdfZoomMode; label: string; keys?: string }[] = [
    { mode: "width", label: t("Fit width"), keys: keyHint("0") },
    { mode: "page", label: t("Fit page") },
    ...ZOOM_MENU.map((p) => ({ mode: p, label: `${p} %` })),
  ];

  return (
    <div className="pdfv-menu-wrap" ref={wrapRef}>
      <button
        className="pdfv-tool pdfv-zoom"
        title={t("Zoom")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {Math.round(scale * 100)} %
        <PdfIconChevron dir="down" />
      </button>
      {open && (
        <div
          className="pdfv-menu pdfv-zoom-popover"
          role="menu"
          ref={menuRef}
          onKeyDown={(e) => {
            const list = [...(menuRef.current?.querySelectorAll<HTMLElement>(".pdfv-menu-item") ?? [])];
            if (e.key === "Escape") {
              e.preventDefault();
              setOpen(false);
              wrapRef.current?.querySelector<HTMLElement>(".pdfv-zoom")?.focus();
              return;
            }
            const next = menuStep(e.key, list.length, list.indexOf(document.activeElement as HTMLElement));
            if (next === null) return;
            e.preventDefault();
            list[next].focus();
          }}
        >
          {items.map((it, i) => (
            <React.Fragment key={String(it.mode)}>
              {i === 2 && <div className="pdfv-menu-sep" />}
              <button
                className={`pdfv-menu-item${it.mode === mode ? " pdfv-menu-item--on" : ""}`}
                role="menuitemradio"
                aria-checked={it.mode === mode}
                onClick={() => pick(it.mode)}
              >
                <span>{it.label}</span>
                {it.keys && <span className="pdfv-menu-keys">{it.keys}</span>}
              </button>
            </React.Fragment>
          ))}
        </div>
      )}
    </div>
  );
}

interface PdfFindBarProps {
  query: string;
  onQuery: (q: string) => void;
  /** "3 / 27", "27" while nothing is current, "" for no query. */
  status: string;
  notFound: boolean;
  onStep: (dir: 1 | -1) => void;
  onClose: () => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
}

/** Under the toolbar while find is open. Esc closes it (data-esc: App's Esc counts it as
 *  something open). */
export function PdfFindBar({ query, onQuery, status, notFound, onStep, onClose, inputRef }: PdfFindBarProps) {
  return (
    <div className="pdfv-findbar" data-esc="">
      <LucideSearch size={13} />
      <input
        ref={inputRef}
        className={`pdfv-find-field${notFound ? " pdfv-field--wrong" : ""}`}
        value={query}
        placeholder={t("Find in the PDF")}
        aria-label={t("Find in the PDF")}
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); onStep(e.shiftKey ? -1 : 1); }
          else if (e.key === "Escape") { e.preventDefault(); onClose(); }
        }}
      />
      <span className={`pdfv-find-status${notFound ? " pdfv-find-status--none" : ""}`}>{status}</span>
      <button className="pdfv-tool" title={`${t("Previous match")} (⇧Enter)`} disabled={!query} onClick={() => onStep(-1)}>
        <PdfIconChevron dir="up" />
      </button>
      <button className="pdfv-tool" title={`${t("Next match")} (Enter)`} disabled={!query} onClick={() => onStep(1)}>
        <PdfIconChevron dir="down" />
      </button>
      <button className="pdfv-tool" title={`${t("Close")} (Esc)`} onClick={onClose}>
        <PdfIconClose />
      </button>
    </div>
  );
}
