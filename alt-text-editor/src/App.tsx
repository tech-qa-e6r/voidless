import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { ask } from "./dialogs";
import { readDir, readTextFile, readFile, watch, stat } from "@tauri-apps/plugin-fs";
import { writeTextFile, writeFile, mkdir, rename, remove, vaultErrorText } from "./vaultFs";
import { backupUnder, collectForUndo, restoreBackup, type UndoBackup } from "./deleteUndo";
import { formatAlarmTime } from "./alarms";
import { AlarmModal } from "./AlarmModal";
import { TableColModal } from "./TableColModal";
import type { TableColTarget } from "./livePreview";
import { STORE_FILE, load, persistSetting } from "./settingsStore";
import {
  vaultMetaPath, isVaultMetaPath, serializeVaultMeta, parseVaultMeta, mergeVaultMeta,
  markVaultMetaKnown, isVaultMetaKnown, type PathMap,
} from "./vaultMeta";
import { DEFAULT_TEMPLATE_SHORTCUT, type KeyCombo, formatCombo, matchesCombo, serializeCombo, parseCombo } from "./shortcutKeys";
import { LOG_DIR_NAME, vaultFileContents, beginVaultScan, endVaultScan, vaultContentsReady } from "./vaultFiles";
import { movedOutside, moveVaultContents, settleUnlisted, unreadVaultFolders } from "./vaultFiles";
import { burstUnchanged, isDriveSystemFolder, isInside, needsRescan, samePath, scanSees, slashPath } from "./watchPaths";
import { Transaction } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { mentionsMark, markRemoval, markRestore, type BlockRef, type RemovedMark } from "./blockMarkCleanup";
import { useCalendarPush } from "./useCalendarPush";
import { useAlarms } from "./useAlarms";
import { useFocus } from "./useFocus";
import { FocusModal } from "./FocusModal";
import { checkForUpdate, installAndRestart } from "./updater";
import { getVersion } from "@tauri-apps/api/app";
import { formatDisplayVersion } from "./version";
import { WHATS_NEW_SEEN_KEY, type WhatsNewSeen, readAnnounced, shouldAnnounce, buildWhatsNewContent } from "./whatsNew";
import { WhatsNewModal } from "./WhatsNewModal";
import type { Update } from "@tauri-apps/plugin-updater";
import { type NavHistory, emptyNavHistory, recordNav, canNav, stepNav, retargetNav, dropNav, isAtOrUnder } from "./navHistory";
import { rewriteRelativeLinks } from "./linkPaths";
import { dropPathKeys, moveTargets, outermostPaths, remapPathKeys, sidebarPasteDir } from "./pathMeta";
import { loadTemplates, fieldsForFolder, templateForFolder, remapTemplateFolders, type FileTemplate } from "./fileTemplates";
import { folderYamlFields, sameYamlFields, conformFrontmatter, planDroppedKeys } from "./folderYaml";
import { QuickOpen, type QuickOpenMode } from "./QuickOpen";
import { BlockPicker, type BlockPick } from "./BlockPicker";
import { blockAt, refindBlock, headingLinkReaches, newBlockId, anchorInsert, cleanLabel, shortLabel, makeBlockLink, splitLinkTarget, findAnchor, type Block } from "./blockLinks";
import { revealSpot } from "./flashLine";
import { LinkModal } from "./LinkModal";
import { makeMdLink, parseWebLink, MD_LINK_RE } from "./webLinks";
import type { LinkBlockInfo } from "./livePreview";
import { AiPanel, type AiScreen, type AiSelection, type AiVault } from "./AiPanel";
import { editTokenBudget, modelInUse, offeredModel, serviceOf, servicesWithKey } from "./ai/models";
import { EDIT_SYSTEM, editPrompt } from "./ai/prompts";
import { AiError, isPartialReply } from "./ai/provider";
import { createAiProvider } from "./ai/services";
import { AiDiffView } from "./AiDiffView";
import { findAiBlocks, splitForAi, takeAiSuggestion } from "./automation/nodeAi";
import { insertAiText, insertPointAfter, selectionEndNow } from "./ai/aiApply";
import { ApplyError, applyChange, type Applied } from "./ai/applyChange";
import type { AiChange } from "./ai/proposals";
import { vaultImagesEffect, findPageLinks, openTableCell } from "./livePreview";
import { insertDescartes } from "./descartesBlock";
import { insertTargetId, layoutPaneFor, pinCommands, typesIn } from "./insertTarget";
import "./App.css";
import { PluginManager } from "./plugins/PluginManager";
import { storePluginTrust } from "./plugins/pluginTrust";
import { CommandPalette } from "./CommandPalette";
import { flushCaretStore, forgetCarets, recentlyVisited, retargetCaret } from "./caretPersist";
import { flushFoldStore, forgetFolds, retargetFolds } from "./foldPersist";
import { tabKeyTarget } from "./tabKeys";
import { createDragGuard } from "./fileDropGuard";
import { isLetterKey, isModLetter, noteTyping } from "./letterKey";
import { READABLE_DEFAULT, READABLE_MIN, READABLE_MAX } from "./SettingsPanel";
import { menuKeydown, installMenuPointerReset } from "./menuKeys";
import { Command } from "./plugins/types";
import { ANKI_ENABLED } from "./featureFlags";
import { BaseView, type CardAction } from "./base/BaseView";
import { HabitsView } from "./habits/HabitsView";
import { NodeView } from "./automation/NodeView";
import { TrashRefused, useAutomations, type AutomationsHandle, type MovedNote } from "./automation/useAutomations";
import {
  flushNoteDates, noteDatesBackup, noteDatesDiskChanged, noteDatesEdited, noteDatesFor, noteDatesRestore, openDatesJournal,
  reconcileDates, subscribeNoteDates, type NoteDatesBackup,
} from "./noteDatesStore";
import { dayStart } from "./noteDates";
import { PDF_AWAY, pdfHasKeys, pdfOwnsKey } from "./pdf/pdfKeys";
import { DOCK_DIVIDER, DOCK_WIDTH_KEY, clampDockWidth, dockAfterDelete, dockRestorable, dockWidthCss, opensInDock, pdfOnScreen, storedDockWidth } from "./pdf/pdfDock";
import { CARD_SHARE_DEFAULT, CARD_SHARE_KEY, cardWidthCss, clampCardShare, storedCardShare } from "./base/cardSplit";
import {
  setPdfMarksVault, flushPdfMarks, pdfMarksDo, pdfMarksMoved, pdfMarksCopied, pdfMarksDeleted, pdfMarksDiskChanged,
  isPdfMarksPath, isPdfMarksConflictPath, pdfMarksMergeFile, getPdfMarksFile,
} from "./pdf/pdfMarksStore";
import { vaultRel, type PdfMarksOp } from "./pdf/pdfMarks";
import PdfErrorBoundary from "./pdf/PdfErrorBoundary";
import { BaseConfig, BaseRecord } from "./base/types";
import { parseBase, updateBaseFolderFilter } from "./base/parseBase";
import { updateBaseKeys, EMPTY_GROUP, resolveVaultPath, movedPath, remapBaseAfterMove } from "./base/boardState";
import { foldPath, insideVault } from "./vaultPath";
import { IMAGE_EXTS, imageMime, unembeddableName } from "./vaultImages";
import { planImport } from "./fileImport";
import { aggregateBoard } from "./base/aggregator";
import { scalarText } from "./base/frontmatter";
import { TemplateEditor, TemplateField, buildFrontmatter } from "./TemplateEditor";
import { applyTemplateVars, extractFileName, parseFieldOptions, formatDate as formatDateText, formatTime as formatTimeText, templateNames, templatesDirFor, templatesSettingFor, mappedTemplateFor, remapFolderTemplateMap } from "./templateFields";
import { templateNotePath, skipFmGuard, folderSpelledAsTree } from "./editorUtils";
import { MergeView } from "./MergeView";
import { conflictOriginalName } from "./conflictCopies";
import { SettingsPanel, EDITOR_FONT_MIN, EDITOR_FONT_MAX, ZOOM_MIN, ZOOM_MAX, type SettingsPage } from "./SettingsPanel";
import { TemplatePicker } from "./TemplatePicker";
import { AnkiTrainer } from "./plugins/anki/AnkiTrainer";
import { appendCard, folderOf } from "./plugins/anki/deckStore";
import { translateForCard, DEFAULT_FRONT_LANG, DEFAULT_BACK_LANG, DEFAULT_CLAUDE_MODEL } from "./plugins/anki/translate";
import { LucideFolderOpen, LucideFilePlus, LucideFolderPlus, LucideChevronsDownUp, LucideChevronsUpDown, LucideArrowDownAZ, LucideClock, LucideSettings, LucideSearch, IconFolderOpen, IconFile, IconFolder, IconKanban, IconHabits, IconNodes, IconImage, IconPdf, IconChevronRight, LucidePanelLeft, LucideArrowLeft, LucideArrowRight, Lucide, ItemIcon } from "./icons";
import { IconPicker } from "./IconPicker";
import { parseLineIcon } from "./itemIcon";
import EditorPane, { EditorPaneHandle, type PaneStats } from "./EditorPane";
import type { KeptHistory } from "./noteHistory";
import { changedSlice, parseFmFields, sanitizeFileName, nameOnDisk, unlinkableName, relinkedPage, planTemplateInsert, ensureNoteExtension, setFmField, removeFmField, getFmFieldRaw, addMissingFields, resolveWikiLink, editBlockAt, uniquePath as uniquePathWith } from "./editorUtils";
import ToastHost from "./ToastHost";
import { planBlockInsert } from "./blockInsert";
import { clampPopupToViewport, toCssPx } from "./uiZoom";
import { dismissToast, showToast } from "./toast";
import { createRestoreGuard } from "./sessionRestoreGuard";
import { linkRewriter, pathAfterMove } from "./linkRewrite";
import { applyLangSetting, getLang, resolveLang, t, tp, type LangSetting } from "./i18n";
import { loadPinnedTabs } from "./pinnedTabs";
import { gapAtX } from "./tabOrder";
import { dlog } from "./debug";
import { FileSortMode, compareFileEntries, countFilesByFolder, foldersAfterSearch, noteCreatedTime } from "./fileSort";
import {
  LayoutLeaf, LayoutNode, SerializedLayoutNode, PaneRect, DividerSpec,
  getLeafIds, findNodeById, addLeafToTree, treeToString, otherPaneShowing,
  removeNodeByIdFromTree, cascadeResize, setSplitChildSizes, computePaneRects, computeDividerSpecs,
} from "./layoutTree";


interface VaultFile {
  name: string;
  path: string;
  isDirectory: boolean;
  children?: VaultFile[];
  matchSnippet?: string;
  created?: number; // epoch ms; only populated when sorting by creation date
}

// On macOS Ctrl+click is a native right-click, so the "new tab" modifier is ⌘ there
// and Ctrl on Windows/Linux.
const isMac = navigator.platform.toUpperCase().includes("MAC");

async function writeVaultMeta(vaultRoot: string, colors: PathMap, icons: PathMap): Promise<void> {
  const text = serializeVaultMeta(vaultRoot, colors, icons);
  try {
    await writeTextFile(vaultMetaPath(vaultRoot), text);
    markVaultMetaKnown(vaultRoot, text); // after it lands: the watcher skips its echo (vaultMeta.ts)
  } catch (e) { console.warn("writeVaultMeta failed:", e); }
}

// Path relative to the vault root — the vault's own name is already in the status
// bar, so it stays out of the breadcrumb.
function getBreadcrumb(vaultPath: string, filePath: string): string[] {
  const relative = filePath.startsWith(vaultPath + "/")
    ? filePath.slice(vaultPath.length + 1)
    : filePath;
  const parts = relative.split("/");
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\.(md|base|habits|node)$/, "");
  return parts;
}

function getFileTag(name: string): string | null {
  if (name.endsWith(".base")) return "base";
  if (name.endsWith(".habits")) return "habits";
  if (name.endsWith(".node")) return "node";
  return null;
}


const isImageFile = (name: string) => IMAGE_EXTS.has(name.slice(name.lastIndexOf(".")).toLowerCase());
const isPdfFile = (name: string) => name.toLowerCase().endsWith(".pdf");
/** Pictures and PDFs: shown read-only in the preview, never opened as a note. */
const isPreviewFile = (name: string) => isImageFile(name) || isPdfFile(name);


/** Conflict copy path → the file it was made of (conflictCopies.ts), when that file is still there. */
function findConflicts(files: VaultFile[]): Map<string, string> {
  const allPaths = new Set<string>();
  const flat: VaultFile[] = [];
  const scan = (items: VaultFile[]) => {
    for (const f of items) {
      // Text only: the merge window diffs text and keeping a side writes it back as text —
      // a picture's or a PDF's bytes came out mangled over the original.
      if (!f.isDirectory && !isPreviewFile(f.name)) { allPaths.add(f.path); flat.push(f); }
      if (f.children) scan(f.children);
    }
  };
  scan(files);
  const map = new Map<string, string>();
  for (const f of flat) {
    const original = conflictOriginalName(f.name);
    if (!original) continue;
    const origPath = `${f.path.substring(0, f.path.lastIndexOf("/"))}/${original}`;
    if (allPaths.has(origPath)) map.set(f.path, origPath);
  }
  return map;
}

function ImagePreview({ path }: { path: string }) {
  const [src, setSrc] = React.useState("");
  React.useEffect(() => {
    let cancelled = false;
    let objectUrl = "";
    readFile(path).then(data => {
      if (cancelled) return;
      const blob = new Blob([data], { type: imageMime(path) });
      objectUrl = URL.createObjectURL(blob);
      setSrc(objectUrl);
    }).catch(() => {});
    return () => { cancelled = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [path]);

  return (
    <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", backgroundColor: "#1b1916", overflow: "auto", padding: "24px" }}>
      {src
        ? <img src={src} alt={path.split("/").pop()} style={{ maxWidth: "100%", maxHeight: "100%", objectFit: "contain", borderRadius: "var(--radius)" }} />
        : <span style={{ color: "#555", fontFamily: "monospace", fontSize: "13px" }}>{t("loading…")}</span>
      }
    </div>
  );
}

/** The PDF reader (src/pdf/) is a chunk of its own: loaded with the first PDF opened, not
 *  at start. pdf.js itself comes later still, from public/pdfjs. */
const PdfViewer = React.lazy(() => import("./pdf/PdfViewer"));

/** The PDF marks under `paths` (files or folders) as the ops that put them back: a delete's
 *  Undo writes the PDFs back, and the delete marked their marks trashed — the same
 *  fingerprint, set last, takes that off. One trashed before belongs to an earlier file. */
function pdfMarksRestoreOps(root: string, paths: string[]): PdfMarksOp[] {
  const rels = paths.map((p) => vaultRel(root, p)).filter((r): r is string => !!r);
  const ops: PdfMarksOp[] = [];
  for (const [doc, m] of Object.entries(getPdfMarksFile().docs)) {
    if (m.trashed || !rels.some((r) => doc === r || doc.startsWith(`${r}/`))) continue;
    if (m.last) ops.push({ kind: "setLast", doc, last: m.last });
    for (const b of m.bookmarks) ops.push({ kind: "addBookmark", doc, b });
    for (const h of m.highlights) ops.push({ kind: "addHighlight", doc, h });
    // After the rest: a fingerprint alone isn't kept (pdfMarks.ts).
    if (m.fingerprint) ops.push({ kind: "setFingerprint", doc, fingerprint: m.fingerprint, pages: m.pages });
  }
  return ops;
}

/** `work` settled (failed or not), or `ms` gone by — whichever comes first. */
const settleWithin = (work: Promise<unknown>, ms: number): Promise<unknown> =>
  Promise.race([work.catch(() => {}), new Promise((r) => setTimeout(r, ms))]);

/** While the reader's chunk loads — the previews' own "loading…". */
function PdfLoading() {
  return (
    <div style={{ flex: 1, display: "flex", backgroundColor: "#1b1916" }}>
      <span style={{ margin: "auto", color: "#555", fontFamily: "monospace", fontSize: "13px" }}>{t("loading…")}</span>
    </div>
  );
}

/** The newest version the user has already been shown a screen about; null on a first install. */
async function readAnnouncedVersion(): Promise<string | null> {
  const store = await load(STORE_FILE);
  return readAnnounced(await store.get<WhatsNewSeen>(WHATS_NEW_SEEN_KEY));
}

/** Records a version as told-about, so no screen asks about it again. */
async function writeAnnouncedVersion(version: string): Promise<void> {
  const store = await load(STORE_FILE);
  await store.set(WHATS_NEW_SEEN_KEY, version);
  await store.save();
}

/** The kanban card pane — registered with the other pane handles but not in the layout tree. */
const CARD_PANE = "pane-card";

/** The sidebar's narrowest: its header buttons, Settings at the far end, just fit. */
const SIDEBAR_MIN_WIDTH = 190;

/** Two presses of Esc this close together leave Focus. */
const FOCUS_ESC_MS = 2500;

function App() {
  // ─── Pane state ───
  const paneHandlesRef = useRef<Map<string, EditorPaneHandle>>(new Map());
  const paneIdCounter = useRef(1);
  const splitIdCounter = useRef(0);
  const panesRootRef = useRef<HTMLDivElement>(null);

  const [layoutTree, setLayoutTree] = useState<LayoutNode>(() => ({
    type: "leaf" as const, id: "pane-0", paneId: "pane-0", size: 1,
  }));
  const layoutTreeRef = useRef<LayoutNode>({ type: "leaf", id: "pane-0", paneId: "pane-0", size: 1 });
  useEffect(() => { layoutTreeRef.current = layoutTree; }, [layoutTree]);

  const [activePaneId, setActivePaneId] = useState<string>("pane-0");
  const activePaneIdRef = useRef<string>("pane-0");
  useEffect(() => { activePaneIdRef.current = activePaneId; }, [activePaneId]);

  // Stack of recently closed tabs for "reopen closed tab" (Shift+Cmd+T). We remember
  // the originating pane so a tab closed in a split can be reopened into a split.
  const closedTabsRef = useRef<{ path: string; paneId: string }[]>([]);
  const recordClosedTab = (paneId: string, path: string) => {
    closedTabsRef.current = [...closedTabsRef.current.filter((e) => e.path !== path), { path, paneId }].slice(-20);
  };
  const reopenClosedTab = () => {
    const entry = closedTabsRef.current.pop();
    if (!entry) return;
    // Always reopen as a tab in the active pane — predictable, and avoids
    // resurrecting a split the user just collapsed.
    void paneHandlesRef.current.get(notePaneId())?.openFile(entry.path, true);
  };

  // Keep activePaneId pointing at a real leaf in the tree. After restore the
  // tree can deserialize with a different leaf id (e.g. pane-2) while
  // activePaneId is still the default pane-0 — that mismatch makes
  // handlePaneActiveFileChange skip setActiveFile, leaving the empty-state
  // overlay covering a pane that actually holds the loaded file.
  useEffect(() => {
    const leafIds = getLeafIds(layoutTree);
    dlog(`[layout] tree changed, leafIds=[${leafIds}] activePaneId=${activePaneIdRef.current}`);
    dlog(`[layout] tree structure: ${treeToString(layoutTree)}`);
    const rects = new Map<string, PaneRect>();
    computePaneRects(layoutTree, { left: 0, top: 0, width: 100, height: 100 }, rects);
    for (const id of leafIds) {
      const r = rects.get(id);
      dlog(`[layout] rect ${id}: l=${r?.left.toFixed(1)} t=${r?.top.toFixed(1)} w=${r?.width.toFixed(1)} h=${r?.height.toFixed(1)}`);
    }
    if (leafIds.length && !leafIds.includes(activePaneIdRef.current)) {
      dlog(`[layout] activePaneId ${activePaneIdRef.current} not in tree → reset to ${leafIds[0]}`);
      activePaneIdRef.current = leafIds[0];
      setActivePaneId(leafIds[0]);
    }
  }, [layoutTree]);

  // ─── Pane drag state ───
  // A single tab being dragged out of its pane.
  const [draggedTab, setDraggedTab] = useState<{ paneId: string; path: string } | null>(null);
  const draggedTabRef = useRef<{ paneId: string; path: string } | null>(null);
  // zone "tabbar" = over a pane's tab bar, `gap` = where the dragged tab would be inserted
  type PaneDropTarget = { paneId: string; zone: "left" | "right" | "top" | "bottom" | "center" | "tabbar"; gap?: number };
  const [dropTarget, setDropTarget] = useState<PaneDropTarget | null>(null);
  const dropTargetRef = useRef<PaneDropTarget | null>(null);

  const pendingPaneFileRef = useRef<Map<string, string[]>>(new Map());
  // ⌘Z histories of tabs dragged out into a new pane, taken by it when it mounts.
  const movedHistoriesRef = useRef<Map<string, KeptHistory>>(new Map());
  // Guard against StrictMode double-invoke of restoreVault (dev mode runs
  // useEffect twice — without this, panes get duplicated on every cold start).
  const restoredRef = useRef(false);

  // ─── Status state ───
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [charCount, setCharCount] = useState(0);
  const activeFileRef = useRef<string | null>(null);
  useEffect(() => { activeFileRef.current = activeFile; }, [activeFile]);
  // When the open note was made and last changed, for the status bar — from the
  // note-dates journal (noteDates.ts), not the disk, whose dates every sync rewrites.
  const [, setDatesTick] = useState(0);
  useEffect(() => subscribeNoteDates(() => setDatesTick((n) => n + 1)), []);

  // ─── File tree ───
  const fileListRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [files, setFiles] = React.useState<VaultFile[]>([]);
  // The tree as the last scan left it — a move run in several batches (automations)
  // must see the tree after the batch before, not the render it started from.
  const filesRef = useRef<VaultFile[]>([]);
  // Flat list of every image path in the vault — the lookup table for ![[name.png]].
  const vaultImagesRef = useRef<string[]>([]);
  // …and of every PDF: with the pictures, what a [[link]] to a file opens.
  const vaultPdfsRef = useRef<string[]>([]);
  // The index is built asynchronously, so tell every open editor to re-resolve its
  // embeds once it changes — otherwise an embed opened before the scan finished
  // stays raw text until the user types.
  const notifyVaultImages = () => {
    for (const h of paneHandlesRef.current.values()) {
      try { h.getEditorView()?.dispatch({ effects: vaultImagesEffect.of(null) }); }
      catch { /* view torn down mid-scan — nothing to refresh */ }
    }
  };
  const vaultFolders = React.useMemo(() => {
    const result: string[] = [];
    const collect = (items: VaultFile[], prefix: string) => {
      for (const f of items) {
        if (!f.isDirectory) continue;
        const rel = prefix ? `${prefix}/${f.name}` : f.name;
        result.push(rel);
        if (f.children) collect(f.children, rel);
      }
    };
    collect(files, "");
    return result;
  }, [files]);
  const [expandedFolders, setExpandedFolders] = React.useState<Record<string, boolean>>({});
  /** The open folders (and the active file) when the sidebar search started: clearing it
   *  puts them back (foldersAfterSearch). null while there's no search. */
  const preSearchFoldersRef = useRef<{ folders: Record<string, boolean>; active: string | null } | null>(null);
  const [fileSort, setFileSort] = React.useState<FileSortMode>("name");
  const fileSortRef = useRef<FileSortMode>("name");
  React.useEffect(() => { fileSortRef.current = fileSort; }, [fileSort]);
  const [vaultPath, setVaultPath] = React.useState<string | null>(null);

  // Which table column the column modal is editing (null → closed). The block's char
  // range travels with it, so the write is checked against the note it was read from.
  const [tableColEditor, setTableColEditor] = useState<{ paneId: string; target: TableColTarget } | null>(null);

  // Focus mode — full screen, the sound and alarms quiet (useFocus.ts, focus.rs).
  const focus = useFocus();
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const [focusModal, setFocusModal] = useState<{ shortcutsReady: boolean | null } | null>(null);
  const openFocusModal = () => {
    setFocusModal({ shortcutsReady: null });
    // macOS: Do Not Disturb needs the two shipped shortcuts added — the window offers to.
    invoke<string[]>("focus_shortcuts_missing").then((missing) => setFocusModal((m) => (m ? { shortcutsReady: missing.length === 0 } : m))).catch(() => {});
  };
  // When Esc was pressed in Focus: a second press soon after leaves it. Forgotten when a
  // session starts or ends any other way — an Esc from the last one didn't count for this.
  const focusEscRef = useRef<{ at: number; toast: number | null }>({ at: 0, toast: null });
  React.useEffect(() => {
    const esc = focusEscRef.current;
    if (esc.toast !== null) dismissToast(esc.toast);
    focusEscRef.current = { at: 0, toast: null };
  }, [focus.session]);

  const calendar = useCalendarPush(vaultPath);
  const alarms = useAlarms({
    silenced: !!focus.session?.prefs.silenceAlarms,
    vaultPath,
    calendar,
    replaceRange: (paneId, from, to, text, raw) =>
      paneHandlesRef.current.get(paneId)?.replaceRange(from, to, text, raw) ?? false,
    insertToken: (token) => {
      // New alarm goes where the caret is, a space before it unless one is already there
      // (or the line starts there): "Call mom " + /alarm made two. Into the note it was
      // asked for in — a kanban card's too (insertPane).
      const pane = insertPane();
      const view = pane?.getEditorView();
      const from = view?.state.selection.main.from ?? 0;
      const before = view && from > 0 ? view.state.sliceDoc(from - 1, from) : "\n";
      pane?.insertAtCursor(/\s/.test(before) ? token : ` ${token}`);
    },
    reveal: (path, line) => { paneHandlesRef.current.get(notePaneId())?.switchFile(path, line); },
  });
  const [update, setUpdate] = useState<Update | null>(null);
  const [updateFailed, setUpdateFailed] = useState(false);
  // The first-install effect reads the pending update; state would be stale in its closure.
  const updateRef = useRef<Update | null>(null);
  const [updating, setUpdating] = useState(false);
  const navHistoryRef = useRef<Map<string, NavHistory>>(new Map());
  // The status bar's words and characters, per pane (EditorPane reports them).
  const statsByPaneRef = useRef(new Map<string, PaneStats>());
  const [, setStatsTick] = React.useState(0);
  const navigatingRef = useRef(false);
  const [, setNavTick] = useState(0); // re-render for ←/→ disabled state
  const vaultPathRef = useRef<string | null>(null);
  React.useEffect(() => { vaultPathRef.current = vaultPath; }, [vaultPath]);
  const [newFileName, setNewFileName] = React.useState("");
  const [showNewInput, setShowNewInput] = React.useState<{ type: "file" | "folder" | "base" | "habits" | "node"; path: string } | null>(null);
  const [isReloading, setIsReloading] = React.useState(false);
  const [searchQuery, setSearchQuery] = React.useState("");
  const [searchResults, setSearchResults] = React.useState<VaultFile[] | null>(null);
  const [conflictMap, setConflictMap] = React.useState<Map<string, string>>(new Map());
  const [itemColors, setItemColors] = React.useState<Record<string, string>>({});
  const [itemIcons, setItemIcons] = React.useState<Record<string, string>>({});
  const originsWithConflict = React.useMemo(() => new Set(conflictMap.values()), [conflictMap]);
  const colorInputRef = useRef<HTMLInputElement>(null);
  const colorTargetRef = useRef<string | null>(null);
  const [iconInputTarget, setIconInputTarget] = React.useState<string | null>(null);

  // ─── Drag ───
  const draggedItemRef = useRef<string | null>(null);
  // All markdown files carried by the current drag (the whole multi-selection when the
  // grabbed file is part of it) — used when dropping onto the editor area.
  const draggedFilesRef = useRef<string[]>([]);
  const draggedItemIsDirRef = useRef<boolean>(false);
  const droppedJustNowRef = useRef<boolean>(false);
  const dragStartPos = React.useRef<{ x: number, y: number } | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);
  const [dragOverTarget, setDragOverTarget] = React.useState<string | null>(null);
  /** Files dragged in from Finder/Explorer are over the window: where a drop copies them
   *  (a folder row's path, null for the vault's root). null: no such drag. */
  const [fileDrop, setFileDrop] = React.useState<{ target: string | null } | null>(null);
  const fileDropTargetRef = useRef<string | null | undefined>(undefined);
  const fileDropHideRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [mousePos, setMousePos] = React.useState({ x: 0, y: 0 });

  // ─── Selection ───
  const [selectedPaths, setSelectedPaths] = React.useState<Set<string>>(new Set());
  const selectedPathsRef = useRef<Set<string>>(new Set());
  React.useEffect(() => { selectedPathsRef.current = selectedPaths; }, [selectedPaths]);
  // Files currently open in any pane/tab → marked white in the sidebar (active one stays orange)
  const [openPaths, setOpenPaths] = React.useState<Set<string>>(new Set());
  const openPathsRef = useRef<Set<string>>(new Set());
  const [lastSelectedPath, setLastSelectedPath] = React.useState<string | null>(null);
  // `initial`: what the field started with — left as it was, nothing is renamed.
  const [renameTarget, setRenameTarget] = React.useState<{ path: string; oldName: string; initial: string } | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [clipboard, setClipboard] = React.useState<{ path: string; isDirectory: boolean } | null>(null);
  // isRoot: right-click on the empty area of the file list = the vault root (create/paste only).
  // `runOpen`: a note's automations folded out under "Automations".
  const [contextMenu, setContextMenu] = React.useState<{ x: number; y: number; path: string; isDirectory?: boolean; isMulti?: boolean; isRoot?: boolean; runOpen?: boolean } | null>(null);

  // ─── Image preview ───
  const [activeImagePath, setActiveImagePath] = React.useState<string | null>(null);
  // For the keys and the watcher, set up once.
  const activeImagePathRef = useRef(activeImagePath);
  activeImagePathRef.current = activeImagePath;
  // Bumped when the PDF on screen changes on disk: the reader reloads it in place.
  const [pdfReloadKey, setPdfReloadKey] = React.useState(0);
  /** A canvas, tracker or picture/PDF kept on screen through a delete (deleteMultiple)
   *  while the active pane under it still loads the tab after the deleted one: that
   *  load's re-fire doesn't make its note the active file, which closed the view. An
   *  open asked for (the tree, ⌘O, back/forward, ⌘W) drops it: a load that never came
   *  (it failed) would swallow that one's. */
  const holdViewRef = useRef<{ view: string; until: number; note?: string } | null>(null);
  /** A picture, PDF, canvas or tracker opened while the active pane still reads a note
   *  in (a slow disk, iCloud fetching it): that note's load, landing later, re-fired it
   *  as the active file and closed the view clicked after it. Held off for that note only
   *  (`note`), so any other open still takes the screen. */
  const holdViewOverLoad = (view: string) => {
    const note = paneHandlesRef.current.get(activePaneIdRef.current)?.pendingLoad() ?? null;
    holdViewRef.current = note ? { view, note, until: Date.now() + 15000 } : null;
  };
  // The preview belongs to the file it was opened for: another file becoming active by any
  // way in (⌘O, back/forward, a search hit) closes it, or it stayed over the hidden note.
  useEffect(() => {
    if (activeImagePath && activeFile !== activeImagePath) setActiveImagePath(null);
  }, [activeFile]);
  /** The keys back to the notes' side once a view over or beside them goes: the active
   *  pane's note — never an emptied editor (EditorPane blurs that one: text typed into it
   *  went unseen and unsaved), the file list then. In a timeout: once the panes are shown
   *  again (display: none takes no focus), and after focusReturn's own pick. */
  const focusNotesLater = () => setTimeout(() => {
    const pane = paneHandlesRef.current.get(activePaneIdRef.current);
    if (pane?.getActiveFile()) pane.focus();
    else fileListRef.current?.focus({ preventScroll: true });
  }, 0);
  /** ⌘W on a picture or a PDF: back to the note under it. */
  const closePreview = () => {
    holdViewRef.current = null;
    setActiveImagePath(null);
    const pane = paneHandlesRef.current.get(activePaneIdRef.current);
    setActiveFile(pane?.getActiveFile() ?? null);
    focusNotesLater();
  };

  // ─── A PDF beside the notes ("Open to the side", pdfDock.ts) ───
  // Apart from the picture/PDF over the whole area (activeImagePath): the panes stay on
  // screen to its right, a click in a note or a tab keeps it, and it isn't the active file.
  // A PDF opened while it's up goes into it (openPreview); a picture, a board, a tracker or
  // a canvas over the area hides it in place until it closes.
  const [dockedPdf, setDockedPdf] = React.useState<string | null>(null);
  const dockedPdfRef = useRef(dockedPdf);
  dockedPdfRef.current = dockedPdf;
  // CSS px as last dragged (clamped to the area at render, dockWidthCss).
  const [dockWidth, setDockWidth] = React.useState(() => storedDockWidth(null));
  const dockRef = useRef<HTMLDivElement>(null);
  // The card opened beside a board: its share of the area as last dragged (cardSplit.ts).
  const [cardShare, setCardShare] = React.useState(CARD_SHARE_DEFAULT);
  const cardPaneRef = useRef<HTMLDivElement>(null);
  /** The reader already on screen (docked or over the area) takes the keys, as its row's
   *  click gives them to it: it isn't mounted anew, so it doesn't take them itself. */
  const focusReader = () => document.querySelector<HTMLElement>(".pdfv")?.focus({ preventScroll: true });
  /** "Open to the side": `path` beside the notes. A PDF over the whole area moves in (the
   *  same reader, its zoom and place kept); a picture, a board… over the area gives way. */
  const dockPdf = (path: string) => {
    holdViewRef.current = null;
    if (path === dockedPdfRef.current || path === activeImagePathRef.current) {
      // Hidden under a picture, a board…, it takes no focus until the render showing it.
      if (document.querySelector(`.${PDF_AWAY}`)) setTimeout(focusReader, 0);
      else focusReader();
    }
    dockedPdfRef.current = path;
    setDockedPdf(path);
    setActiveImagePath(null);
    leaveBase();
    setActiveHabits(null);
    setActiveNode(null);
    const pane = paneHandlesRef.current.get(activePaneIdRef.current);
    setActiveFile(pane?.getActiveFile() ?? null);
  };
  /** The docked PDF over the whole area again (its toolbar button, ⌘P): the same reader. */
  const undockPdf = () => {
    const path = dockedPdfRef.current;
    if (!path) return;
    holdViewRef.current = null;
    dockedPdfRef.current = null;
    setDockedPdf(null);
    setActiveImagePath(path);
    leaveBase();
    setActiveHabits(null);
    setActiveNode(null);
    setActiveFile(path);
    // A note still loading in the active pane, landing later, would take the screen back
    // and close the PDF (as a row click guards against).
    holdViewOverLoad(path);
  };
  /** ⌘W in the docked reader, its ✕, ⌘P: closed — its place goes to the marks as it
   *  unmounts (PdfReader). The keys it had go back to the notes' side. */
  const closeDock = () => {
    if (!dockedPdfRef.current) return;
    const hadKeys = pdfHasKeys();
    dockedPdfRef.current = null;
    setDockedPdf(null);
    if (hadKeys) focusNotesLater();
  };
  // The reader's buttons: steady callbacks, so App's renders don't reach the reader (memo).
  const dockActionsRef = useRef({ toggle: () => {}, close: () => {} });
  dockActionsRef.current = {
    toggle: () => {
      const full = activeImagePathRef.current;
      if (dockedPdfRef.current) undockPdf();
      else if (full && isPdfFile(full)) dockPdf(full);
    },
    close: closeDock,
  };
  const onDockToggle = React.useCallback(() => dockActionsRef.current.toggle(), []);
  const onDockClose = React.useCallback(() => dockActionsRef.current.close(), []);
  /** A picture or a PDF on screen, from its row, a [[link]], a drop, an Undo: over the
   *  whole area — a PDF into the dock while one is docked. `hold`: see holdViewOverLoad. */
  const openPreview = (path: string, hold = false) => {
    if (opensInDock(path, dockedPdfRef.current, isPdfFile)) { dockPdf(path); return; }
    holdViewRef.current = null;
    if (path === activeImagePathRef.current && isPdfFile(path)) focusReader();
    setActiveImagePath(path);
    leaveBase();
    setActiveHabits(null);
    setActiveNode(null);
    setActiveFile(path);
    if (hold) holdViewOverLoad(path);
  };
  // Saved with the session (a restart brings it back) — not for the restore itself, which
  // sets the ref first: a save then would catch the tabs not yet reopened.
  const dockSavedRef = useRef<string | null>(null);
  useEffect(() => {
    if (dockedPdf === dockSavedRef.current) return;
    dockSavedRef.current = dockedPdf;
    triggerSaveSession();
  }, [dockedPdf]);
  // The divider between the reader and the panes, as the sidebar's.
  const handleDockResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    const dock = dockRef.current, area = dock?.parentElement;
    if (!dock || !area) return;
    // offsetWidth/clientWidth are CSS px, as the width written; clientX is client px, which
    // the interface zoom multiplied (toCssPx).
    const start = { x: e.clientX, width: dock.offsetWidth, total: area.clientWidth };
    let width = start.width;
    const onMove = (ev: MouseEvent) => {
      // Released over a frame (the native PDF view) or outside the window: no mouseup came.
      if ((ev.buttons & 1) === 0) { onUp(); return; }
      width = clampDockWidth(start.width + toCssPx(ev.clientX - start.x), start.total);
      setDockWidth(width);
    };
    const onUp = () => {
      document.body.classList.remove("is-resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (width !== start.width) void load(STORE_FILE).then((s) => s.set(DOCK_WIDTH_KEY, width)).catch(() => {});
    };
    document.body.classList.add("is-resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // The divider between a board and the card opened beside it, as the reader's: the card's
  // share of the area, kept on this computer; a double click puts them back half and half.
  // The board keeps the open card's column in the middle meanwhile (BaseView).
  const handleCardResizeStart = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const pane = cardPaneRef.current, area = pane?.parentElement;
    if (!pane || !area) return;
    // offsetWidth/clientWidth are CSS px; clientX is client px, which the interface zoom
    // multiplied (toCssPx).
    const start = { x: e.clientX, width: pane.offsetWidth, total: area.clientWidth, share: cardShare };
    let share = start.share;
    const onMove = (ev: MouseEvent) => {
      // Released outside the window: no mouseup came.
      if ((ev.buttons & 1) === 0) { onUp(); return; }
      // The card is on the right: a drag to the left widens it.
      share = clampCardShare(start.width - toCssPx(ev.clientX - start.x), start.total);
      setCardShare(share);
    };
    const onUp = () => {
      document.body.classList.remove("is-resizing");
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      if (share !== start.share) void load(STORE_FILE).then((s) => s.set(CARD_SHARE_KEY, share)).catch(() => {});
    };
    document.body.classList.add("is-resizing");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };
  const resetCardShare = () => {
    setCardShare(CARD_SHARE_DEFAULT);
    void load(STORE_FILE).then((s) => s.set(CARD_SHARE_KEY, CARD_SHARE_DEFAULT)).catch(() => {});
  };

  // ─── Base view ───
  const [activeBaseConfig, setActiveBaseConfig] = React.useState<BaseConfig | null>(null);
  const activeBaseConfigRef = useRef<BaseConfig | null>(null);
  React.useEffect(() => { activeBaseConfigRef.current = activeBaseConfig; }, [activeBaseConfig]);
  const [baseRecords, setBaseRecords] = React.useState<BaseRecord[]>([]);
  const [baseFolders, setBaseFolders] = React.useState<string[]>([]);
  const [baseGroupBy, setBaseGroupBy] = React.useState<string>("");
  const [baseView, setBaseView] = React.useState<"table" | "cards">("table");
  const [baseFilter, setBaseFilter] = React.useState("");
  const [baseSortKey, setBaseSortKey] = React.useState("_name");
  // Kanban: card order inside columns ("" = manual) and the manual order (absolute paths).
  const [baseCardSort, setBaseCardSort] = React.useState("");
  const [baseCardSortDir, setBaseCardSortDir] = React.useState<"asc" | "desc">("asc");
  const [baseCardOrder, setBaseCardOrder] = React.useState<string[]>([]);
  // A board open at quit, reopened once the vault is back (see the effect below).
  const [pendingBaseRestore, setPendingBaseRestore] = React.useState<string | null>(null);
  const restoringTabsRef = useRef(false);
  const [baseSortDir, setBaseSortDir] = React.useState<"asc" | "desc">("asc");
  const lastBaseFileRef = useRef<string | null>(null);
  // Kanban card editor: a pane of its own beside the board, outside the layout tree —
  // opening a card never drags the regular tabs/splits in (they stay hidden in board mode).
  const [cardPath, setCardPath] = React.useState<string | null>(null);
  const cardPathRef = useRef<string | null>(null);
  // Layout pane that was active before the card pane took focus — gets it back on close.
  const preCardPaneRef = useRef<string | null>(null);
  // Last file each pane reported, to tell a real file switch from a re-fire.
  const lastPanePathRef = useRef(new Map<string, string | null>());

  // ─── Habits view ───
  // Content is read on open; HabitsView owns the state afterwards and writes straight
  // to disk on every change (keyed by path so switching files remounts). The content
  // follows those writes and what the watcher brings in from elsewhere.
  const [activeHabits, setActiveHabits] = React.useState<{ path: string; content: string } | null>(null);
  // For the file watcher, set up once per vault.
  const activeHabitsRef = useRef(activeHabits);
  activeHabitsRef.current = activeHabits;
  // The tracker's writes, one after another (Rust runs writes in parallel, and two
  // quick ticks landed out of order); the watcher skips their echo by the text and while
  // one is on its way.
  const habitsWritesRef = useRef<{ chain: Promise<void>; pending: number; last: string | null }>({ chain: Promise.resolve(), pending: 0, last: null });

  // ─── Automation view (.node) ───
  // Same shape as the habits view: read once on open, NodeView owns the graph after.
  const [activeNode, setActiveNode] = React.useState<{ path: string; content: string } | null>(null);
  // For the file watcher, set up once per vault.
  const activeNodeRef = useRef(activeNode);
  activeNodeRef.current = activeNode;
  // Moves since the canvas opened: a save still on its way when the file (or its folder)
  // was renamed lands under the new name, not as a ghost at the old one.
  const nodeMovesRef = useRef<{ from: string; to: string }[]>([]);
  // The automations, for callbacks set up before them (the command palette, followMove).
  const automationsRef = useRef<AutomationsHandle | null>(null);

  // ─── Commands / palette ───
  // ⌘P lists every command, inserts of objects (table, alarm, drawing…) included.
  const [commands, setCommands] = React.useState<Command[]>([]);
  // The "/" menu inserts into the note; palette-only entries don't belong there.
  const slashMenuCommands = commands.filter((c) => !c.paletteOnly).map((c) => (c.fromText ? { ...c, callback: c.fromText } : c));
  const [pluginCommands, setPluginCommands] = React.useState<Command[]>([]);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = React.useState(false);
  const [isTemplatePickerOpen, setIsTemplatePickerOpen] = React.useState(false);
  const [templatesFolder, setTemplatesFolder] = React.useState("");
  // The folder F1 reads: the setting (relative to the vault), or a top-level "Templates"
  // folder when nothing is set — templates work without a trip to the settings.
  const templatesDir = templatesDirFor(
    templatesFolder || (vaultFolders.find((f) => !f.includes("/") && f.toLowerCase() === "templates") ?? ""),
    vaultPath,
  );
  // Page code reads only the open vault; a templates folder outside it once the backend
  // allows it (picked with Browse, or kept from an earlier build — vault.rs). One it
  // refuses (typed outside the vault) is said — F1 showed nothing — once the setting
  // rests: it changes with every key typed in Settings.
  useEffect(() => {
    if (!templatesDir || !vaultPath) return;
    let live = true;
    let say: ReturnType<typeof setTimeout> | null = null;
    invoke("allow_templates_folder", { path: templatesDir }).catch((e) => {
      console.warn("[templates] folder not readable:", e);
      if (!live || !String(e).startsWith("forbidden:")) return;
      say = setTimeout(() => showToast(t("The app can't read templates in “{folder}”: pick that folder with Browse in Settings", { folder: templatesDir }), "error"), 1000);
    });
    return () => { live = false; if (say) clearTimeout(say); };
  }, [templatesDir, vaultPath]);
  const pluginManagerRef = useRef<PluginManager | null>(null);

  // ─── Merge (conflict copies) / file watcher ───
  const [mergeTarget, setMergeTarget] = React.useState<{
    originalPath: string; conflictPath: string; originalContent: string; conflictContent: string;
  } | null>(null);
  const unwatchRef = useRef<(() => void | Promise<void>) | null>(null);
  const watcherReloadTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Set during deleteMultiple to suppress onActiveFileChange auto-collapse;
  // collapsing is done explicitly after all clearIfActive calls complete.
  const isDeletingFileRef = useRef(false);
  // Generation counter: prevents stale concurrent loadFiles from overwriting a newer result
  const loadFilesGenRef = useRef(0);
  // The retries of a vault scan that couldn't list a folder (retryPartialScan), and the
  // folders left out once they were over (settleScanFailures; `told`: said in a toast).
  const scanRetryRef = useRef<{ root: string | null; timer: ReturnType<typeof setTimeout> | null; tries: number; unreadable: Set<string>; told: boolean }>({ root: null, timer: null, tries: 0, unreadable: new Set(), told: false });

  // ─── Sidebar ───
  // Opens at its narrowest, leaving the note the room; wider is a drag away.
  const [sidebarWidth, setSidebarWidth] = React.useState(SIDEBAR_MIN_WIDTH);
  const [sidebarVisible, setSidebarVisible] = React.useState(true);
  const sidebarResizing = React.useRef(false);
  const sidebarResizeStart = React.useRef({ x: 0, width: 0 });

  // ─── Template ───
  // File templates: named YAML field sets, each owning its folders (fileTemplates.ts).
  // No template on a folder → a new note there starts without YAML.
  const [fileTemplates, setFileTemplates] = React.useState<FileTemplate[]>([]);
  const [quickOpenMode, setQuickOpenMode] = React.useState<QuickOpenMode | null>(null);
  // Opened by their keys over the icon window, these take its place: under them it kept
  // Enter for itself.
  useEffect(() => {
    if (quickOpenMode || isCommandPaletteOpen || isTemplatePickerOpen) setIconInputTarget(null);
  }, [quickOpenMode, isCommandPaletteOpen, isTemplatePickerOpen]);
  /** What the "Move to" picker moves (quickOpenMode "move"). */
  const [movePicked, setMovePicked] = React.useState<string[]>([]);
  // Page-link picker target: the [[…]] range whose ✎ was pressed, or null = insert at the caret.
  const pageLinkTargetRef = useRef<{ paneId: string; from: number; to: number; raw: string } | null>(null);
  // "Link to block": where the link goes, what it replaces and what it says ("" = the
  // target's own text). A ref beside the state: the picker reports the pick, then closes.
  const blockLinkTargetRef = useRef<{ paneId: string; from: number; to: number; raw: string; label: string; inCell: boolean } | null>(null);
  const [blockPickerOpen, setBlockPickerOpen] = React.useState(false);
  // The 🔗 at a block's mark: the links pointing at it.
  const [backlinks, setBacklinks] = React.useState<{ x: number; y: number; paneId: string; id: string; items: { path: string; raw: string; label: string }[] } | null>(null);
  const [showTemplateEditor, setShowTemplateEditor] = React.useState(false);
  // Templates as they were when the editor opened — its close diffs against this.
  const fileTemplatesSnapshotRef = useRef<FileTemplate[]>([]);

  // ─── Appearance settings ───
  /** Settings, open on this page. */
  const [showSettings, setShowSettings] = React.useState<SettingsPage | null>(null);
  // ─── Anki flashcard trainer (full-view plugin) ───
  const [showAnki, setShowAnki] = React.useState(false);
  // Sidebar item to flash/highlight briefly (e.g. a just-created folder).
  const [flashedPath, setFlashedPath] = React.useState<string | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Red blink for the 🔴 logs folder when it appears (5 s).
  const [claudeKey, setClaudeKey] = React.useState("");
  const [openaiKey, setOpenaiKey] = React.useState("");
  const [claudeModel, setClaudeModel] = React.useState(DEFAULT_CLAUDE_MODEL);
  // ─── AI ───
  /** The model picked by hand; "" — none yet: the keys there are decide (modelInUse). */
  const [aiModel, setAiModel] = React.useState("");
  const aiKeys = { claude: claudeKey, openai: openaiKey };
  const aiReady = servicesWithKey(aiKeys);
  const aiModelNow = modelInUse(aiModel, aiReady);
  // The AI window; `called` counts the calls (0 — not mounted yet). Closed, it stays
  // mounted: the conversation and an answer on its way are there when it's called again.
  const [ai, setAi] = React.useState({ open: false, called: 0 });
  const aiOpenRef = useRef(false);
  aiOpenRef.current = ai.open;
  /** What had the keys when the window was called — they go back there as it closes. */
  const aiReturnRef = useRef<HTMLElement | null>(null);
  /** The window hears of a rename or a move here (AiPanel sets it). */
  const aiMovesRef = useRef<((move: { from: string; to: string }) => void) | null>(null);
  /** The canvas's write on its way (saveNodeFile). */
  const nodeWriteRef = useRef<Promise<unknown>>(Promise.resolve());
  const [whatsNew, setWhatsNew] = React.useState<string | null>(null);
  // Opened from ⌘P rather than shown on its own — only then does Esc close it.
  const [whatsNewByHand, setWhatsNewByHand] = React.useState(false);
  // Keys and model are read through refs: the provider is built once, and a request it
  // makes half an hour later must see what the user has now.
  const aiKeysRef = useRef(aiKeys);
  aiKeysRef.current = aiKeys;
  const aiProviderRef = useRef(createAiProvider((service) => aiKeysRef.current[service]));
  const aiModelRef = useRef(aiModelNow);
  aiModelRef.current = aiModelNow;
  // "Compare" on an ✨ AI block: the open note's text against the AI node's one below it.
  const [aiSuggestion, setAiSuggestion] = React.useState<{ paneId: string; doc: string; original: string; suggested: string } | null>(null);
  const [ankiFrontLang, setAnkiFrontLang] = React.useState(DEFAULT_FRONT_LANG);
  const [ankiBackLang, setAnkiBackLang] = React.useState(DEFAULT_BACK_LANG);
  const [ankiDefaultDeck, setAnkiDefaultDeck] = React.useState("");
  // Anki "add word" notifications now go through the shared toast bus (toast.ts / ToastHost).
  const showAnkiToast = (msg: string, type: "info" | "success" | "error") => showToast(msg, type);
  // Editor right-click → "Add to Anki" menu (text + source file + position).
  // The editor's right-click menu (it was the Anki menu first, hence the name).
  const [ankiCtxMenu, setAnkiCtxMenu] = React.useState<{ text: string; sourceFile: string | null; x: number; y: number; selection: AiSelection | null; paneId: string; caret: number; link?: LinkBlockInfo } | null>(null);
  // Web-link address window: a selected word to link, or an existing [word](url) to edit.
  const [linkEdit, setLinkEdit] = React.useState<{ paneId: string; from: number; to: number; raw: string; text: string; url: string } | null>(null);

  // RMB → add a word as a two-way card at the end of the default deck note.
  // Translate first, then append the finished card (appending a half-card and
  // editing it back is fragile across the SR comment format).
  const addWordToAnki = async (text: string, _sourceFileAbs: string | null) => {
    const word = text.trim();
    if (!word) return;
    if (!ankiDefaultDeck.trim()) {
      showAnkiToast("Pick a flashcard deck in Settings first", "error");
      return;
    }
    const truncate = (s: string, n = 24) => (s.length > n ? s.slice(0, n) + "…" : s);
    const append = (front: string, back: string) => appendCard(ankiDefaultDeck, front, back, true);

    if (!claudeKey.trim()) {
      try { await append(word, ""); }
      catch { showAnkiToast("Could not add card", "error"); return; }
      showAnkiToast("Added without translation (no Claude API key — set it in Settings)", "info");
      return;
    }
    showAnkiToast(`Translating ${truncate(word)}…`, "info");
    try {
      const sides = await translateForCard(word, ankiFrontLang, ankiBackLang, claudeKey.trim(), claudeModel);
      await append(sides.front, sides.back);
      showAnkiToast(`✓ ${truncate(sides.front)} → ${truncate(sides.back)}`, "success");
    } catch (e) {
      // Say WHY it failed (bad key, blocked host, malformed reply…) — a bare
      // "translation failed" leaves nothing to act on, and the card lands untranslated
      // either way, so the reason is the only useful part of the message.
      const reason = e instanceof Error ? e.message : String(e);
      console.error("[anki] translation failed", e);
      try { await append(word, ""); } catch { /* ignore — toast below */ }
      showAnkiToast(`Translation failed (${truncate(reason, 90)}) — added, translate manually`, "error");
    }
  };
  const [editorFontSize, setEditorFontSize] = React.useState(18);
  const [uiZoom, setUiZoom] = React.useState(1);
  const [showLineNumbers, setShowLineNumbers] = React.useState(true);
  const [spellcheck, setSpellcheck] = React.useState(true);
  const [templateShortcut, setTemplateShortcut] = React.useState<KeyCombo>(DEFAULT_TEMPLATE_SHORTCUT);
  const [hideTabLabels, setHideTabLabels] = React.useState(false);
  const [readableWidth, setReadableWidth] = React.useState(true);
  const [readableChars, setReadableChars] = React.useState(READABLE_DEFAULT);

  useEffect(() => { void loadPinnedTabs(); }, []);

  // Editor font size is read live by the CodeMirror theme via this CSS var.
  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-size", `${editorFontSize}px`);
  }, [editorFontSize]);

  // CSS zoom scales the whole interface; px-based layout scales proportionally.
  // Viewport units are the catch: WebKit leaves vh untouched under zoom (the layout
  // then overflows the window and cuts off the sidebar footer) while Chromium
  // rescales it — dividing by the zoom would be right on one engine and wrong on the
  // other. window.innerHeight is unaffected by zoom on both, so --app-height carries
  // the real height in the zoomed coordinate system and the CSS uses it instead of vh.
  useEffect(() => {
    const root = document.documentElement;
    (root.style as unknown as { zoom: string }).zoom = String(uiZoom);
    root.style.setProperty("--ui-zoom", String(uiZoom));
    // The interface zoom is chrome-only: the note itself is scaled back by exactly
    // as much, so ⌘⇧+ grows the sidebar, tabs and buttons while the text keeps the
    // size ⌘+ gave it. Computed here rather than as calc() in the stylesheet —
    // `zoom` takes a plain number everywhere, a calc() in it does not.
    root.style.setProperty("--editor-counter-zoom", String(1 / uiZoom));
    const applyViewport = () => {
      root.style.setProperty("--app-height", `${window.innerHeight / uiZoom}px`);
      root.style.setProperty("--app-width", `${window.innerWidth / uiZoom}px`);
    };
    applyViewport();
    window.addEventListener("resize", applyViewport);
    return () => window.removeEventListener("resize", applyViewport);
  }, [uiZoom]);

  // The page itself must never scroll — the whole layout lives inside .app. An
  // element.scrollIntoView (revealing a file in the tree after a new tab or a move,
  // a tooltip) scrolls every scrollable ancestor up to the document, and
  // `overflow: hidden` does not stop that, it only hides the scrollbars. Whenever
  // the document had any slack the interface slid up under the title bar and stayed
  // there. Non-capturing: element scrolls do not bubble, so this only fires for the
  // document's own scroll.
  useEffect(() => {
    const pin = () => {
      const root = document.documentElement;
      if (root.scrollTop || root.scrollLeft) { root.scrollTop = 0; root.scrollLeft = 0; }
      const body = document.body;
      if (body.scrollTop || body.scrollLeft) { body.scrollTop = 0; body.scrollLeft = 0; }
    };
    window.addEventListener("scroll", pin);
    return () => window.removeEventListener("scroll", pin);
  }, []);

  // Toggle the line-number gutter via a body class (CodeMirror theme can't be reconfigured live).
  useEffect(() => {
    document.body.classList.toggle("no-line-numbers", !showLineNumbers);
  }, [showLineNumbers]);

  // Hide file names in tabs (active tab tinted orange) via a body class.
  useEffect(() => {
    document.body.classList.toggle("hide-tab-labels", hideTabLabels);
  }, [hideTabLabels]);
  // The pointer onto a right-click menu item takes the keyboard's highlight off.
  useEffect(() => installMenuPointerReset(), []);

  // Lines no wider than reads well (Settings: characters per line), the text centred (App.css).
  useEffect(() => {
    document.body.classList.toggle("readable-width", readableWidth);
  }, [readableWidth]);
  useEffect(() => {
    document.body.style.setProperty("--readable-chars", String(readableChars));
  }, [readableChars]);

  const handleEditorFontSizeChange = (px: number) => {
    setEditorFontSize(px);
    void persistSetting("editorFontSize", px);
  };
  // Cmd/Ctrl +/- zoom; functional update so the hotkey handler needs no deps.
  const adjustEditorFontSize = (delta: number) => {
    setEditorFontSize((prev) => {
      const next = Math.min(EDITOR_FONT_MAX, Math.max(EDITOR_FONT_MIN, prev + delta));
      if (next !== prev) void persistSetting("editorFontSize", next);
      return next;
    });
  };
  const handleUiZoomChange = (z: number) => {
    setUiZoom(z);
    void persistSetting("uiZoom", z);
  };
  // Cmd/Ctrl+Shift +/- interface zoom, independent of the editor font size.
  // `reset` exists as an escape hatch: at a large zoom the settings gear can sit
  // off-screen, so the keyboard has to be able to bring the UI back.
  // From a ref, not inside setUiZoom's updater: React may run that during App's render
  // (twice under StrictMode), and the toast there set ToastHost's state mid-render.
  const uiZoomRef = useRef(uiZoom);
  uiZoomRef.current = uiZoom;
  const adjustUiZoom = (delta: number, reset = false) => {
    const prev = uiZoomRef.current;
    const next = reset ? 1 : Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round((prev + delta) * 100) / 100));
    if (next === prev) return;
    // Key repeat can come again before the render.
    uiZoomRef.current = next;
    setUiZoom(next);
    void persistSetting("uiZoom", next);
    showToast(t("Interface {pct}%", { pct: Math.round(next * 100) }), "info");
  };
  const handleShowLineNumbersChange = (v: boolean) => {
    setShowLineNumbers(v);
    void persistSetting("showLineNumbers", v);
  };
  const handleSpellcheckChange = (v: boolean) => {
    setSpellcheck(v);
    void persistSetting("spellcheck", v);
  };

  const handleTemplateShortcutChange = (combo: KeyCombo) => {
    setTemplateShortcut(combo);
    void persistSetting("templateShortcut", serializeCombo(combo));
  };
  const handleReadableCharsChange = (n: number) => {
    setReadableChars(n);
    void persistSetting("readableChars", n);
  };
  const handleReadableWidthChange = (v: boolean) => {
    setReadableWidth(v);
    void persistSetting("readableWidth", v);
  };
  const handleHideTabLabelsChange = (v: boolean) => {
    setHideTabLabels(v);
    void persistSetting("hideTabLabels", v);
  };
  /** With a second key the model would change by itself: what answers now goes on answering. */
  const keepAiModel = () => { if (!aiModel && aiReady.length) handleAiModelChange(aiModelNow); };
  const handleClaudeKeyChange = (k: string) => {
    keepAiModel();
    setClaudeKey(k);
    void persistSetting("claudeApiKey", k);
  };
  const handleOpenaiKeyChange = (k: string) => {
    keepAiModel();
    setOpenaiKey(k);
    void persistSetting("openaiApiKey", k);
  };
  const handleClaudeModelChange = (m: string) => {
    setClaudeModel(m);
    void persistSetting("claudeModel", m);
  };
  const handleAiModelChange = (m: string) => {
    setAiModel(m);
    void persistSetting("aiModel", m);
  };
  // Every string is read at render, so a new language takes a reload — after the
  // pending autosaves have landed (handleReload).
  const handleUiLanguageChange = async (v: LangSetting) => {
    await persistSetting("uiLanguage", v);
    if (resolveLang(v, navigator.language) === getLang()) {
      applyLangSetting(v, navigator.language); // same language, just remember the choice
      return;
    }
    void handleReload();
  };

  /**
   * The text the AI window is about, with the offsets an answer will be measured against:
   * the selection, or — with nothing selected — the block the caret is in. The fallback
   * is what makes it usable from "/", which erases a selection the moment it is typed.
   */
  const aiTargetOnScreen = (): AiSelection | null => {
    // The note an insert would go into (a kanban card's too). A note hidden under a board
    // or a canvas (or none open) isn't edited unseen.
    const paneId = insertPaneId(false);
    const pane = paneId ? paneHandlesRef.current.get(paneId) : null;
    const view = pane?.getEditorView();
    if (!paneId || !view) return null;
    const sel = view.state.selection.main;
    const range = sel.empty ? editBlockAt(view.state.doc.toString(), sel.head) : { from: sel.from, to: sel.to };
    if (!range) return null;
    const text = view.state.doc.sliceString(range.from, range.to);
    return text.trim() ? { paneId, from: range.from, to: range.to, text, path: pane?.getActiveFile() ?? undefined, picked: !sel.empty } : null;
  };
  /** What's in front of the person, for the AI window: asked as it opens, and again as
   *  something else is opened or selected (AiPanel). */
  const lookForAi = (): AiScreen => {
    const paneId = insertPaneId(false);
    // With a board's card open, activeFile is the card.
    const board = activeBaseConfig && !activeImagePath ? lastBaseFileRef.current : null;
    return {
      open: (board ? [board, cardPath] : [activeImagePath ?? activeFile]).filter((p) => p !== null),
      note: (paneId && paneHandlesRef.current.get(paneId)?.getActiveFile()) || null,
      selection: aiTargetOnScreen(),
    };
  };

  /** The one way to the AI, from anywhere: ⌘J, the sidebar, ⌘P, "/", a right-click. */
  const openAi = () => {
    if (!aiOpenRef.current) aiReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setAi((a) => ({ open: true, called: a.called + 1 }));
  };
  /** The AI window about the text at `pos` (the caret): with nothing selected, its paragraph
   *  gets selected — what the window attaches. On a blank line there's nothing to take: what's
   *  asked for goes in there. */
  const openAiOnText = (paneId: string | null, pos?: number) => {
    const view = paneId ? paneHandlesRef.current.get(paneId)?.getEditorView() : null;
    if (view?.state.selection.main.empty) {
      const { doc, selection } = view.state;
      const at = Math.min(pos ?? selection.main.head, doc.length);
      const block = doc.lineAt(at).text.trim() ? editBlockAt(doc.toString(), at) : null;
      view.dispatch({ selection: block ? { anchor: block.from, head: block.to } : { anchor: at } });
    }
    openAi();
  };
  const aiHasKeys = () => !!document.activeElement?.closest(".ai-panel");
  const closeAi = () => {
    const had = aiHasKeys() || document.activeElement === document.body;
    setAi((a) => ({ ...a, open: false }));
    if (!had) return;
    // Hidden, not removed: focusReturn doesn't see it go. What had the keys may be gone (⌘P's
    // field) or out of sight, or it was nothing (a button pressed on a Mac): then the note.
    const back = aiReturnRef.current;
    if (back?.isConnected) back.focus({ preventScroll: true });
    if (!back || back === document.body || document.activeElement !== back) paneHandlesRef.current.get(insertPaneId(false) ?? "")?.focus();
  };

  // "Compare" on the ✨ AI block an automation left in a note (callouts.ts): its text beside
  // the note's own, and the person picks what to take.
  useEffect(() => {
    const onCompare = (e: Event) => {
      const paneId = paneOfNode(e.target);
      const doc = paneId ? paneHandlesRef.current.get(paneId)?.getEditorView()?.state.doc.toString() : undefined;
      if (!paneId || doc === undefined) return;
      const block = findAiBlocks(doc).find((b) => b.head === (e as CustomEvent<number>).detail);
      if (block) setAiSuggestion({ paneId, doc, original: splitForAi(doc).body, suggested: block.suggestion });
    };
    document.addEventListener("voidless:compare-ai", onCompare);
    return () => document.removeEventListener("voidless:compare-ai", onCompare);
  }, []);

  /** Insert-only: the text lands below what it's about — with nothing attached, below the
   *  caret's line — and removes nothing. False: it didn't go in, and the person was told. */
  const handleAiInsert = (selection: AiSelection | null, text: string): boolean => {
    const paneId = selection?.paneId ?? insertPaneId();
    if (!paneId) return false;
    const pane = paneHandlesRef.current.get(paneId);
    const view = pane?.getEditorView();
    if (!pane || !view) { showToast(t("That pane is gone — copy the answer instead"), "error"); return false; }
    const doc = view.state.doc.toString();
    // Only into the note it was asked about, below the text it's about — found again if
    // typing above moved it. The old offset alone put it into another note the pane had
    // switched to, or mid-paragraph.
    const end = !selection ? view.state.selection.main.to
      : selection.path === undefined || pane.getActiveFile() === selection.path
        ? selectionEndNow(doc, selection.from, selection.to, selection.text)
        : null;
    if (end === null) { showToast(t("The note changed while the answer was open — nothing was inserted"), "error"); return false; }
    const written = insertAiText(
      { doc, replaceRange: (from, to, insert) => pane.replaceRange(from, to, insert) },
      insertPointAfter(doc, end),
      text,
    );
    if (!written.ok) showToast(written.reason, "error");
    return written.ok;
  };

  /** Hunks accepted in the diff — this replacement is the person's edit, not the model's. */
  const handleAiReplace = (selection: AiSelection, text: string): boolean => {
    const pane = paneHandlesRef.current.get(selection.paneId);
    // Not in another note the pane switched to that has the same text at that spot (a copy).
    const here = selection.path === undefined || pane?.getActiveFile() === selection.path;
    const doc = here ? pane?.getEditorView()?.state.doc.toString() : undefined;
    // Where the text is now: typing above it moved it.
    const end = doc === undefined ? null : selectionEndNow(doc, selection.from, selection.to, selection.text);
    const ok = end !== null && pane?.replaceRange(end - selection.text.length, end, text, selection.text);
    if (!ok) showToast(t("The note changed while the answer was open — nothing was replaced"), "error");
    return !!ok;
  };

  /** What still waits for its write — typing, a canvas, a tracker, a board's setting — lands. */
  const settleWrites = async () => {
    window.dispatchEvent(new Event("voidless:flush"));
    for (const h of paneHandlesRef.current.values()) await h.flushSave().catch(() => {});
    await Promise.all([nodeWriteRef.current, habitsWritesRef.current.chain, baseWriteChainRef.current].map((p) => Promise.resolve(p).catch(() => {})));
  };

  /** The vault as it is at this moment, for a question to the AI. */
  const readVaultForAi = async (): Promise<AiVault> => {
    await settleWrites();
    const files = new Map(vaultFileContents);
    // A board, a canvas or a tracker changed here is in its file before it's in the map.
    await Promise.all(filePathsIn(filesRef.current).filter((p) => /\.(base|node|habits)$/i.test(p)).map(async (p) => {
      try { files.set(p, await readTextFile(p)); } catch { /* gone since the last scan */ }
    }));
    return { files, folders: allFolderPaths, templates: folderYamlCfgRef.current.templates };
  };

  /** A file on screen, whatever its kind — as a click on its row in the tree opens it. */
  const openByPath = (path: string) => {
    const item: VaultFile = { name: path.slice(path.lastIndexOf("/") + 1), path, isDirectory: false };
    flashSidebarItem(path);
    if (path.endsWith(".base")) void openBase(item);
    else if (path.endsWith(".habits")) void openHabits(item);
    else if (path.endsWith(".node")) void openNodeFile(item);
    else if (isPreviewFile(path)) openPreview(path);
    else void openFile(item);
  };

  /** A card's button (applyChange.ts): the app's own ways to write, move and rename, so
   *  links, tabs, boards, automations and dates follow as after a person's edit. */
  const handleAiApply = async (change: Exclude<AiChange, { kind: "text" }>): Promise<Applied> => {
    const root = vaultPathRef.current;
    if (!root) throw new ApplyError(t("Open a vault first"));
    const boardAgain = async () => { if (activeBaseConfigRef.current) await loadBoardRecords(activeBaseConfigRef.current.folder); };
    const done = await applyChange(change, {
      root,
      exists: pathExists,
      list: async (dir) => (await readDir(dir).catch(() => [])).map((e) => e.name).filter((n) => n !== ".DS_Store"),
      mkdir: (dir) => mkdir(dir, { recursive: true }),
      read: async (path) => { await settleWrites(); return readTextFile(path); },
      write: async (path, text) => {
        await writeTextFile(path, text);
        vaultFileContents.set(path, text);
        if (/\.md$/i.test(path)) {
          for (const h of paneHandlesRef.current.values()) h.handleExternalChange(path, text);
          automationsRef.current?.noteChanged(path);
          noteDatesEdited(path, text);
        } else if (activeNodeRef.current?.path === path) setActiveNode({ path, content: text });
        else if (activeHabitsRef.current?.path === path) { habitsWritesRef.current.last = text; setActiveHabits({ path, content: text }); }
        else if (activeBaseConfigRef.current && lastBaseFileRef.current === path) {
          await openBase({ name: path.slice(path.lastIndexOf("/") + 1), path, isDirectory: false }, true);
        }
      },
      trash: async (paths) => { await deleteMultiple(paths, { confirmed: true, quiet: true }); },
      move: moveItems,
      rename: (path, name) => renamePath(path, name, true),
      templates: () => folderYamlCfgRef.current.templates,
      saveTemplates: saveFileTemplates,
      rescan: async () => { if (vaultPathRef.current) await loadFiles(vaultPathRef.current); },
    });
    await boardAgain();
    return { ...done, undo: async (moves) => { await done.undo(moves); await boardAgain(); } };
  };

  /** An answer becomes a new note — uniquePath means it can never land on top of one. */
  const handleAiSaveNote = async (title: string, body: string) => {
    const root = vaultPathRef.current;
    if (!root) return;
    const name = ensureNoteExtension(sanitizeFileName(title.slice(0, 60)) || t("AI answer"));
    try {
      const path = await uniquePath(`${root}/${name}`);
      await writeTextFile(path, body);
      vaultFileContents.set(path, body);
      await loadFiles(root);
      await paneHandlesRef.current.get(notePaneId())?.switchFile(path);
      showToast(t("Saved as {name}", { name: path.split("/").pop() ?? "" }), "success");
    } catch (e) {
      showToast(t("Could not save the answer: {error}", { error: e instanceof Error ? e.message : String(e) }), "error");
    }
  };

  const handleAiOpenNote = (target: string) => {
    const name = splitLinkTarget(target).note || target;
    const path = resolveWikiLink([...vaultFileContents.keys()], name, activeFileRef.current);
    if (!path) { showToast(t("No note called \"{name}\"", { name }), "error"); return; }
    openByPath(path);
  };
  const handleAnkiFrontLangChange = (code: string) => {
    setAnkiFrontLang(code);
    void persistSetting("ankiFrontLang", code);
  };
  const handleAnkiBackLangChange = (code: string) => {
    setAnkiBackLang(code);
    void persistSetting("ankiBackLang", code);
  };
  const handleAnkiDefaultDeckChange = (path: string) => {
    setAnkiDefaultDeck(path);
    void persistSetting("ankiDefaultDeck", path);
  };
  const handleTemplatesFolderChange = (path: string, picked = false) => {
    // A folder picked with Browse comes absolute: inside the vault it's kept relative to it.
    // Typed text is kept as typed — converting it mid-word turned "/vault/T" into "T".
    const setting = picked ? templatesSettingFor(path, vaultPath) : path;
    setTemplatesFolder(setting);
    void persistSetting("templatesFolder", setting);
  };
  const [folderTemplateMap, setFolderTemplateMap] = React.useState<Record<string, string>>({});
  const handleFolderTemplateMapChange = async (map: Record<string, string>) => {
    setFolderTemplateMap(map);
    const store = await load(STORE_FILE);
    await store.set("folderTemplateMap", map);
    await store.save();
  };

  /**
   * What still waits for its write lands before the page goes — quitting, a window reload,
   * an update's restart run no cleanups and no timers: typing inside the autosave delay, a
   * table cell or a Descartes window being edited (each pane's flushSave), a canvas's write
   * and the PDF reader's newest spot ("voidless:flush"), the PDF marks, the dates journal,
   * the remembered carets and folds, the settings. Then the reopen guard is told the page
   * didn't freeze. Returns the notes whose save failed (or is still under way a few seconds
   * on): going would lose their typing. `onUnsaved` runs as soon as one is known (a quit
   * holds off its 3 s fallback there).
   */
  const flushBeforeLeaving = async (onUnsaved?: () => Promise<unknown>): Promise<string[]> => {
    window.dispatchEvent(new Event("voidless:flush"));
    const panes = [...paneHandlesRef.current.values()];
    const unsavedNow = () => [...new Set(panes.flatMap((h) => h.unsavedPaths()))];
    const flushed = (async () => { for (const h of panes) await h.flushSave().catch(() => {}); return true; })();
    let held = false;
    const hold = async () => {
      if (held || !onUnsaved) return;
      held = true;
      try { await onUnsaved(); } catch { /* the fallback stays armed: the app goes as before */ }
    };
    // On a slow disk (a share gone away, a lock held on Windows) the notes' writes outlasted
    // the quit's 3 s fallback, and the app went without the question: a note still unwritten
    // 2 s on holds the quit off (on macOS that answers terminate: — a logout — with no, as
    // for any app with unsaved work). A write that never lands is asked about a few seconds
    // later (it goes on meanwhile), not waited for with nothing on screen.
    if ((await settleWithin(flushed, 2000)) !== true) {
      if (unsavedNow().length) await hold();
      await settleWithin(flushed, 4500);
    }
    const unsaved = unsavedNow();
    // Before the writes below: on a slow disk they outlasted the fallback too.
    if (unsaved.length) await hold();
    // The PDF marks are awaited, the reader's last spot (set on the event) with them — for
    // a moment at most: a read that hangs (an iCloud file downloading offline) held a
    // reload or an update's install forever.
    await settleWithin(Promise.all([flushPdfMarks(), flushNoteDates(), flushCaretStore(), flushFoldStore()]), 2000);
    // The canvas's write isn't awaited: a moment for it to reach the disk.
    await new Promise((r) => setTimeout(r, 100));
    try {
      const store = await load(STORE_FILE);
      await restoreGuard.leaving(store);
      await store.save();
    } catch { /* the backend saves the settings on exit too */ }
    return unsaved;
  };
  /** After flushBeforeLeaving: notes whose save failed are said by name, and the page goes
   *  only on `goLabel` (Esc is Cancel, as in the delete question). */
  const leaveDespiteUnsaved = (unsaved: string[], goLabel: string): Promise<boolean> => {
    if (!unsaved.length) return Promise.resolve(true);
    const names = unsaved.map((p) => p.split("/").pop() ?? p).join(", ");
    return ask(t("The latest changes will be lost."), {
      title: t("“{name}” couldn't be saved", { name: names }),
      kind: "warning",
      okLabel: goLabel,
      cancelLabel: t("Cancel"),
    }).catch(() => true); // no dialog: as before, it goes
  };

  const reloadingRef = useRef(false);
  const handleReload = async () => {
    if (reloadingRef.current) return; // a second ⌘R while the first one flushes
    reloadingRef.current = true;
    setIsReloading(true);
    // A reload runs no cleanups: what still waits for its write lands first, as on quit.
    const unsaved = await flushBeforeLeaving();
    if (await leaveDespiteUnsaved(unsaved, t("Reload Anyway"))) {
      window.location.reload();
      return;
    }
    reloadingRef.current = false;
    setIsReloading(false);
  };

  // Briefly flash a sidebar item (expand its ancestors, scroll it into view, pulse it).
  const flashSidebarItem = (path: string) => {
    setExpandedFolders((prev) => {
      const next = { ...prev };
      // Expand every ancestor folder so the target is visible.
      const rel = vaultPathRef.current ? path.slice(vaultPathRef.current.length + 1) : path;
      const parts = rel.split("/");
      let acc = vaultPathRef.current ?? "";
      for (let i = 0; i < parts.length - 1; i++) {
        acc = acc ? `${acc}/${parts[i]}` : parts[i];
        next[acc] = true;
      }
      next[path] = true; // expand the target itself too (reveal a folder's contents)
      return next;
    });
    setFlashedPath(path);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setFlashedPath(null), 1600);
    setTimeout(() => {
      const row = document.querySelector<HTMLElement>(`.file-item[data-path="${CSS.escape(path)}"]`);
      const list = fileListRef.current;
      if (!row || !list) return;
      // Scroll the file list itself, never scrollIntoView: that also scrolls every
      // scrollable ancestor, which slid the sidebar header and the editor out of view.
      const rowTop = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
      list.scrollTop = rowTop - (list.clientHeight - row.offsetHeight) / 2;
    }, 60);
  };

  // ─── Active pane helper ───
  const getActivePane = (): EditorPaneHandle | null => {
    return paneHandlesRef.current.get(activePaneIdRef.current)
      ?? Array.from(paneHandlesRef.current.values())[0]
      ?? null;
  };
  /** The pane whose editor holds `node` (the focus, say). */
  const paneOfNode = (node: EventTarget | null): string | undefined => {
    if (!(node instanceof Node)) return undefined;
    for (const [id, h] of paneHandlesRef.current) if (h.getEditorView()?.dom.contains(node)) return id;
    return undefined;
  };
  // The pane whose editor had the keys last — or was pressed last, or made active since,
  // until it's typed in again.
  // Not just the active pane: a kanban card's editor reached by a click on the board isn't
  // one (made one, it took the next note opened — ⌘O — beside the board), yet what's typed
  // goes there.
  const keysPaneRef = useRef<string | null>(null);
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const id = paneOfNode(e.target);
      if (id) keysPaneRef.current = id;
    };
    // Typed in, it has them again — a press on the other pane's checkbox or link ✎ left
    // the focus here (insertTarget.ts, typesIn).
    const onTyping = (e: Event) => {
      const id = typesIn(e as KeyboardEvent) ? paneOfNode(e.target) : undefined;
      if (id) keysPaneRef.current = id;
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onTyping, true);
    document.addEventListener("beforeinput", onTyping, true);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onTyping, true);
      document.removeEventListener("beforeinput", onTyping, true);
    };
  }, []);
  useEffect(() => { keysPaneRef.current = activePaneId; }, [activePaneId]);
  /** The pane ⌘P's and "/"'s inserts go into, while its note is on screen (insertTarget.ts):
   *  the editor with the keys, the one that had them last (⌘P's list has them now), the
   *  active pane, a kanban card beside its board (opened with Space, nothing has had the
   *  keys there) — else null, and a word why unless `say` is false. Through refs: the
   *  command list keeps the callbacks of an older render. */
  const insertPaneId = (say = true): string | null => {
    const id = insertTargetId(paneHandlesRef.current, [paneOfNode(document.activeElement), keysPaneRef.current, activePaneIdRef.current, CARD_PANE]);
    if (!id && say) showToast(t("Open a note first"), "info");
    return id;
  };
  const insertPane = (): EditorPaneHandle | null => {
    const id = insertPaneId();
    return id ? paneHandlesRef.current.get(id) ?? null : null;
  };

  // ─── Session persistence ───
  // Keeps a session that froze the app as it reopened from reopening at every start.
  const [restoreGuard] = useState(createRestoreGuard);
  const saveSessionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveSession = async () => {
    try {
      const store = await load(STORE_FILE);
      const leafIds = getLeafIds(layoutTreeRef.current);
      const panesData = leafIds.map((paneId) => {
        const h = paneHandlesRef.current.get(paneId);
        return { tabs: h?.getTabs() ?? [], activeTab: h?.getActiveFile() ?? null };
      });
      const hasContent = panesData.some((pd) => pd.tabs.length > 0);
      const serializeNode = (node: LayoutNode): object => {
        if (node.type === "leaf") return { type: "leaf", id: node.id, size: node.size };
        return { type: "split", id: node.id, dir: node.dir, size: node.size, children: node.children.map(serializeNode) };
      };
      // The open board (if any) comes back after a restart too.
      const base = activeBaseConfigRef.current ? lastBaseFileRef.current : null;
      // ...and so does a PDF beside the notes.
      const pdfDock = dockedPdfRef.current;
      await store.set("lastSession", hasContent
        ? { panes: panesData, treeLayout: serializeNode(layoutTreeRef.current), base, pdfDock }
        : { panes: [], treeLayout: null, base, pdfDock });
      await store.save();
      void restoreGuard.saved(store);
    } catch { /* non-critical */ }
  };
  const triggerSaveSession = () => {
    refreshOpenPaths();
    if (saveSessionTimerRef.current) clearTimeout(saveSessionTimerRef.current);
    saveSessionTimerRef.current = setTimeout(saveSession, 150);
  };

  // Recompute the set of files open across all panes (drives the white "open" marker)
  const refreshOpenPaths = () => {
    const all = new Set<string>();
    for (const h of paneHandlesRef.current.values()) {
      for (const p of h.getTabs()) all.add(p);
    }
    // Files that just got closed (were open, now not) also lose their sidebar selection
    const closed = [...openPathsRef.current].filter((p) => !all.has(p));
    if (closed.length) setSelectedPaths((sel) => {
      if (!closed.some((p) => sel.has(p))) return sel;
      const next = new Set(sel);
      for (const p of closed) next.delete(p);
      return next;
    });
    openPathsRef.current = all;
    setOpenPaths(all);
  };

  // ─── Pane callbacks ───
  const handlePaneActiveFileChange = (paneId: string, path: string | null) => {
    dlog(`[pane] activeFileChange paneId=${paneId} path=${path} activePane=${activePaneIdRef.current} leaves=${getLeafIds(layoutTreeRef.current).length}`);
    if (paneId === CARD_PANE) {
      if (path === null) { closeCard(); return; }
      cardPathRef.current = path; // a wikilink followed inside the card pane
      setCardPath(path);
      // The card on screen is the board's active file, whether or not its pane is the
      // active one (the focus alone doesn't make it so).
      if (activeBaseConfigRef.current) setActiveFile(path);
      refreshOpenPaths();
      return;
    }
    const prevPath = lastPanePathRef.current.get(paneId);
    lastPanePathRef.current.set(paneId, path);
    // A layout pane switched file under the board (alarm Open, back/forward…) —
    // that's leaving the board. A re-fire with the same file is not, nor is session
    // restore filling the tabs after the restored board already opened.
    if (activeBaseConfigRef.current && paneId === activePaneIdRef.current && path && path !== prevPath && !restoringTabsRef.current) leaveBase();
    if (path === null && !isDeletingFileRef.current && getLeafIds(layoutTreeRef.current).length > 1) {
      dlog(`[pane] removing pane ${paneId} (no file, multiple panes)`);
      removePaneFromLayout(paneId);
      return;
    }
    // In board mode the layout panes are hidden: the board (or its card) stays the active file.
    if (paneId === activePaneIdRef.current && !activeBaseConfigRef.current) {
      const hold = holdViewRef.current;
      holdViewRef.current = null;
      if (hold && hold.view === activeFileRef.current && Date.now() < hold.until && (!hold.note || hold.note === path)) {
        dlog(`[pane] ${path} loaded under ${hold.view}, which stays`);
      } else {
        dlog(`[pane] setActiveFile → ${path}`);
        setActiveFile(path);
      }
    }
    if (path && !navigatingRef.current) {
      const h = navHistoryRef.current.get(paneId) ?? emptyNavHistory();
      navHistoryRef.current.set(paneId, recordNav(h, path));
      setNavTick((t) => t + 1);
    }
    triggerSaveSession();
  };

  // ─── Back/forward navigation over per-pane file history (like Obsidian) ───
  const navigateHistory = async (delta: -1 | 1) => {
    // From a kanban card (no history of its own): the steps of the pane under the board.
    const paneId = activeLayoutPaneId();
    const pane = paneHandlesRef.current.get(paneId);
    let h = navHistoryRef.current.get(paneId);
    if (!h || !pane) return;
    // A note deleted or renamed outside the app is stepped over, not opened to an error.
    while (canNav(h, delta) && !(await pathExists(h.stack[h.idx + delta]))) {
      const gone = h.stack[h.idx + delta];
      h = dropNav(h, (p) => p === gone);
    }
    navHistoryRef.current.set(paneId, h);
    if (!canNav(h, delta)) { setNavTick((t) => t + 1); return; }
    holdViewRef.current = null;
    // ...and taking one leaves the board, as opening a note does (notePaneId).
    if (activePaneIdRef.current === CARD_PANE) leaveBase();
    const next = stepNav(h, delta);
    navHistoryRef.current.set(paneId, next);
    navigatingRef.current = true;
    try {
      await pane.switchFile(next.stack[next.idx]);
    } finally {
      navigatingRef.current = false;
      setNavTick((t) => t + 1);
    }
  };

  /** Back/forward follow a renamed or moved note (or folder) in every pane. */
  const retargetNavHistory = (from: string, to: string) => {
    for (const [id, h] of navHistoryRef.current) navHistoryRef.current.set(id, retargetNav(h, from, to));
    setNavTick((t) => t + 1);
  };
  /** Deleted notes (or folders) leave every pane's back/forward history. */
  const dropFromNavHistory = (paths: string[]) => {
    for (const [id, h] of navHistoryRef.current) navHistoryRef.current.set(id, dropNav(h, (p) => paths.some((d) => isAtOrUnder(p, d))));
    setNavTick((t) => t + 1);
  };

  const handlePaneStatusChange = (paneId: string, chars: number) => {
    if (paneId === activePaneIdRef.current) setCharCount(chars);
  };

  const handlePaneFmChange = (_paneId: string, path: string, key: string, value: string) => {
    if (activeBaseConfigRef.current) {
      // As the board reads the file: a quoted value ("#urgent" typed, a picked "a: b") as
      // the text it holds — with its quotes it was another column.
      const read = /^\s*\[/.test(value) ? value : scalarText(value);
      setBaseRecords((prev) =>
        prev.map((r) => (r._path === path ? { ...r, [key]: read } : r))
      );
    }
  };

  // ─── Open pending files when new panes mount ───
  useEffect(() => {
    const pending = Array.from(pendingPaneFileRef.current.entries());
    if (pending.length > 0) {
      dlog(`[pending] layoutTree changed, pending=[${pending.map(([id, ps]) => `${id}:${ps.map(p => p.split('/').pop()).join('+')}`).join(', ')}]`);
    }
    for (const [paneId, filePaths] of pending) {
      const handle = paneHandlesRef.current.get(paneId);
      dlog(`[pending] paneId=${paneId} handle=${!!handle} filePaths=${filePaths.map(p => p.split('/').pop()).join('+')}`);
      if (handle) {
        pendingPaneFileRef.current.delete(paneId);
        setTimeout(() => {
          dlog(`[pending] setTimeout fired paneId=${paneId} filePaths=${filePaths.map(p => p.split('/').pop()).join('+')}`);
          activePaneIdRef.current = paneId;
          setActivePaneId(paneId);
          for (const fp of filePaths) {
            const kept = movedHistoriesRef.current.get(fp);
            if (kept) { handle.adoptHistory(fp, kept); movedHistoriesRef.current.delete(fp); }
            handle.openFile(fp, true);
          }
          setActiveFile(filePaths[filePaths.length - 1]);
        }, 60);
      }
    }
  }, [layoutTree]);

  // ─── Add pane to layout tree ───
  const addPaneToLayout = (targetPaneId: string, filePath: string, direction: "vertical" | "horizontal", position: "before" | "after" = "after", restTabs: string[] = []) => {
    const newId = `pane-${paneIdCounter.current++}`;
    const newSplitId = `split-${splitIdCounter.current++}`;
    const newLeaf: LayoutLeaf = { type: "leaf", id: newId, paneId: newId, size: 1 };
    if (filePath) pendingPaneFileRef.current.set(newId, [filePath, ...restTabs]);
    const newTree = addLeafToTree(layoutTreeRef.current, targetPaneId, newLeaf, direction, newSplitId, position);
    layoutTreeRef.current = newTree;
    setLayoutTree(newTree);
  };

  // ─── Remove pane subtree from layout ───
  const removeSubtreeFromLayout = (nodeId: string) => {
    const current = layoutTreeRef.current;
    const node = findNodeById(current, nodeId);
    if (!node) return;
    const leafIds = getLeafIds(node);
    const allLeafIds = getLeafIds(current);
    if (allLeafIds.length <= leafIds.length) return;

    if (leafIds.includes(activePaneIdRef.current)) {
      const remaining = allLeafIds.filter(id => !leafIds.includes(id));
      if (remaining.length > 0) {
        const removedIdx = allLeafIds.findIndex(id => leafIds.includes(id));
        const newActiveId = remaining[Math.max(0, Math.min(removedIdx - 1, remaining.length - 1))];
        activePaneIdRef.current = newActiveId;
        setActivePaneId(newActiveId);
        const handle = paneHandlesRef.current.get(newActiveId);
        const newFile = handle?.getActiveFile() ?? null;
        dlog(`[remove] active pane removed, switching to ${newActiveId} file=${newFile}`);
        setActiveFile(newFile);
        setCharCount(handle?.getCharCount() ?? 0);
      }
    }

    for (const paneId of leafIds) paneHandlesRef.current.delete(paneId);

    const newTree = removeNodeByIdFromTree(current, nodeId);
    if (!newTree) return;
    layoutTreeRef.current = newTree;
    setLayoutTree(newTree);
    refreshOpenPaths();

    if (saveSessionTimerRef.current) {
      clearTimeout(saveSessionTimerRef.current);
      saveSessionTimerRef.current = null;
    }
    void saveSession();
  };

  const removePaneFromLayout = (paneId: string) => {
    if (paneId === CARD_PANE) return;
    if (getLeafIds(layoutTreeRef.current).length <= 1) return;
    removeSubtreeFromLayout(paneId);
  };

  // ─── Tab drag & drop (pull a single tab out of its pane) ───
  const startTabDrag = (paneId: string, path: string) => {
    draggedTabRef.current = { paneId, path };
    setDraggedTab({ paneId, path });
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";
  };

  useEffect(() => {
    if (!draggedTab) return;
    const onMove = (e: MouseEvent) => {
      // Use elementsFromPoint so dropTarget is always current even if the cursor was
      // already inside a zone when the drop-zone divs first appeared in the DOM
      // (onMouseEnter would not fire in that case).
      const els = document.elementsFromPoint(e.clientX, e.clientY);
      // The tab bar lies under the edge drop zones — it wins: drop there = reorder / move in.
      const bar = els.find(el => (el as HTMLElement).dataset?.tabBarPane) as HTMLElement | undefined;
      const el = els.find(el => (el as HTMLElement).dataset?.dropPane) as HTMLElement | undefined;
      const next: PaneDropTarget | null = bar
        ? {
            paneId: bar.dataset.tabBarPane!,
            zone: "tabbar",
            gap: gapAtX([...bar.querySelectorAll(".tab")].map(t => t.getBoundingClientRect()), e.clientX),
          }
        : el?.dataset.dropPane
          ? { paneId: el.dataset.dropPane, zone: el.dataset.dropZone as PaneDropTarget["zone"] }
          : null;
      const prev = dropTargetRef.current;
      if (prev?.paneId === next?.paneId && prev?.zone === next?.zone && prev?.gap === next?.gap) return;
      dropTargetRef.current = next;
      setDropTarget(next);
    };
    const onUp = () => {
      const tab = draggedTabRef.current;
      const target = dropTargetRef.current;
      const reset = () => {
        draggedTabRef.current = null;
        dropTargetRef.current = null;
        setDraggedTab(null);
        setDropTarget(null);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
      };
      if (!tab || !target) { reset(); return; }
      const sourceHandle = paneHandlesRef.current.get(tab.paneId);
      // Flush the source first so the destination reads current content from disk.
      void sourceHandle?.flushSave().then(async () => {
        // Its ⌘Z history goes along: each pane keeps its own, and the note came up in the
        // other one unable to undo anything typed before the move.
        const kept = target.paneId !== tab.paneId || (target.zone !== "tabbar" && target.zone !== "center") ? sourceHandle?.historyOf(tab.path) ?? null : null;
        if (target.zone === "tabbar") {
          const targetHandle = paneHandlesRef.current.get(target.paneId);
          if (target.paneId !== tab.paneId) {
            if (kept) targetHandle?.adoptHistory(tab.path, kept);
            await targetHandle?.openFile(tab.path, true);
            sourceHandle?.removeTab(tab.path);
          }
          targetHandle?.moveTab(tab.path, target.gap ?? Number.MAX_SAFE_INTEGER);
          triggerSaveSession();
        } else if (target.zone === "center") {
          // Move the tab into the target pane's tab bar (no split)
          if (target.paneId !== tab.paneId) {
            if (kept) paneHandlesRef.current.get(target.paneId)?.adoptHistory(tab.path, kept);
            paneHandlesRef.current.get(target.paneId)?.openFile(tab.path, true);
            sourceHandle?.removeTab(tab.path);
            triggerSaveSession();
          }
        } else {
          // Edge → split the tab out into a new pane at the drop position
          const dir: "vertical" | "horizontal" = (target.zone === "left" || target.zone === "right") ? "vertical" : "horizontal";
          const pos: "before" | "after" = (target.zone === "left" || target.zone === "top") ? "before" : "after";
          if (kept) movedHistoriesRef.current.set(tab.path, kept); // the new pane takes it on mount
          addPaneToLayout(target.paneId, tab.path, dir, pos);
          sourceHandle?.removeTab(tab.path);
          triggerSaveSession();
        }
        for (const handle of paneHandlesRef.current.values()) handle.blockClose(300);
      });
      reset();
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, [draggedTab]);

  // ─── Divider resize (cascading: bumping a neighbour's min keeps pushing the next) ───
  const handleDividerResizeStart = (e: React.MouseEvent, splitId: string, index: number, dir: "vertical" | "horizontal") => {
    e.preventDefault();
    const isHor = dir === "horizontal";
    const startPos = isHor ? e.clientY : e.clientX;
    const MIN_PX = 80;

    const rootEl = panesRootRef.current;
    if (!rootEl) return;
    const rootPx = isHor ? rootEl.clientHeight : rootEl.clientWidth;

    const split = findNodeById(layoutTreeRef.current, splitId);
    if (!split || split.type !== "split") return;

    // Per-child pixel sizes along the split axis (bounds derived from the tree, not DOM).
    const rects = new Map<string, PaneRect>();
    computePaneRects(layoutTreeRef.current, { left: 0, top: 0, width: 100, height: 100 }, rects);
    const childPx = split.children.map(child => {
      const leafRects = getLeafIds(child).map(id => rects.get(id)).filter((r): r is PaneRect => !!r);
      if (!leafRects.length) return 0;
      const span = isHor
        ? Math.max(...leafRects.map(r => r.top + r.height)) - Math.min(...leafRects.map(r => r.top))
        : Math.max(...leafRects.map(r => r.left + r.width)) - Math.min(...leafRects.map(r => r.left));
      return (span / 100) * rootPx;
    });
    if (childPx.some(px => px <= 0)) return;

    // Keep sizes in their original (≈1) flex scale instead of pixels, so panes added
    // later (which start at size 1 / sibling-average) stay proportional and visible.
    const origSum = split.children.reduce((s, c) => s + c.size, 0) || 1;
    const onMove = (ev: MouseEvent) => {
      // The sizes are CSS px (clientWidth), the pointer client px: under the interface
      // zoom the divider ran ahead of the cursor without the conversion.
      const delta = toCssPx((isHor ? ev.clientY : ev.clientX) - startPos);
      const px = cascadeResize(childPx, index, delta, MIN_PX);
      const pxSum = px.reduce((s, v) => s + v, 0) || 1;
      const newSizes = px.map(v => (v / pxSum) * origSum);
      setLayoutTree(prev => setSplitChildSizes(prev, splitId, newSizes));
    };

    const onUp = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  // ─── Plugins ───
  // A plugin runs arbitrary code with full app access. One found in a vault stays off
  // until it's turned on in Settings → Plugins (nothing asks on opening a vault), and
  // only with the exact code it was turned on with (pluginTrust.ts).
  useEffect(() => {
    if (!pluginManagerRef.current) {
      pluginManagerRef.current = new PluginManager(
        () => getActivePane()?.getEditorView() ?? null,
        (cmds) => setPluginCommands(cmds),
        storePluginTrust,
        // A drawing, a sheet, a plugin's text: into the note on screen, as "/" and ⌘P's own
        // (and a plugin's getValue reads that one, quietly).
        (quiet) => {
          const id = insertPaneId(!quiet);
          return id ? paneHandlesRef.current.get(id)?.getEditorView() ?? null : null;
        },
      );
    }
  }, []);

  useEffect(() => {
    if (!vaultPath || !pluginManagerRef.current) return;
    const pm = pluginManagerRef.current;
    void (async () => {
      // Tell the backend the vault root first so destructive ops (trash_paths) are
      // confined to it before any plugin/file action can run.
      try { await invoke("set_vault_root", { path: vaultPath }); }
      catch (e) { console.error("set_vault_root failed", e); return; } // no root → no writes, no plugins
      void sweepTempFiles(vaultPath); // clear orphaned atomic-write temps from a past crash
      pm.setVaultPath(vaultPath);
      await pm.discoverAndLoadPlugins();
    })();
  }, [vaultPath]);

  // The PDF reader's highlights, bookmarks and reading spots are the open vault's
  // `_pdf-marks.json` (pdfMarksStore.ts). The vault before had its pending ones written
  // before the backend switched (openVault): after that the old vault refuses writes.
  // Conflict copies of the file a sync left while the app was closed are taken in once it's
  // read; the watcher takes the later ones.
  useEffect(() => {
    let live = true;
    void setPdfMarksVault(vaultPath).then(async () => {
      if (!live || !vaultPath) return;
      let entries: { name: string; isFile: boolean }[];
      try { entries = await readDir(vaultPath); } catch { return; }
      for (const e of entries) {
        const path = `${vaultPath}/${e.name}`;
        if (live && e.isFile && isPdfMarksConflictPath(path)) await takePdfMarksConflict(path);
      }
    });
    return () => { live = false; };
  }, [vaultPath]);

  /** A sync's conflict copy of `_pdf-marks.json` (Dropbox's, Syncthing's: the other
   *  computer's marks, written while the two were apart): once they're merged into the
   *  vault's file on disk, the copy goes to the Trash. */
  const pdfMarksConflictsTaking = useRef(new Set<string>());
  const takePdfMarksConflict = async (path: string) => {
    const taking = pdfMarksConflictsTaking.current;
    if (taking.has(path)) return; // the watcher reports one file more than once
    taking.add(path);
    try {
      if (await pdfMarksMergeFile(path)) await invoke("trash_paths", { paths: [path] });
    } catch (e) {
      console.error("PDF marks: couldn't take in the conflict copy:", e);
    } finally {
      taking.delete(path);
    }
  };

  // Remove orphaned atomic-save temps (".<name>.tmp-<ts>-<rand>") left by a crash between
  // write-temp and rename. They're dot-prefixed (hidden from the file tree) so this is just
  // housekeeping; runs once per vault open.
  const sweepTempFiles = async (root: string) => {
    const scan = async (dir: string) => {
      let entries;
      try { entries = await readDir(dir); } catch { return; }
      for (const e of entries) {
        const full = `${dir}/${e.name}`;
        if (e.isDirectory) {
          if (e.name === "node_modules" || e.name === ".git") continue;
          await scan(full);
        } else if (e.name.startsWith(".") && /\.tmp-[a-z0-9]+-[a-z0-9]+$/i.test(e.name)) {
          try { await remove(full); } catch { /* already gone — ignore */ }
        }
      }
    };
    await scan(root);
  };

  // ─── Drag ───
  useEffect(() => {
    const handleGlobalMouseMove = (e: MouseEvent) => {
      if (dragStartPos.current) {
        // Released where the window couldn't hear it (over the PDF preview's frame, or
        // outside the window): the drag ends here, or the next click would still drop it.
        if ((e.buttons & 1) === 0) { handleGlobalMouseUp(); return; }
        if (!isDragging) {
          const dist = Math.sqrt(
            Math.pow(e.clientX - dragStartPos.current.x, 2) +
            Math.pow(e.clientY - dragStartPos.current.y, 2)
          );
          if (dist > 5) setIsDragging(true);
        }
        setMousePos({ x: e.clientX, y: e.clientY });
      }
    };
    const handleGlobalMouseUp = () => {
      dragStartPos.current = null;
      setTimeout(() => { draggedItemRef.current = null; draggedFilesRef.current = []; setDragOverTarget(null); setIsDragging(false); }, 50);
    };
    window.addEventListener("mousemove", handleGlobalMouseMove);
    window.addEventListener("mouseup", handleGlobalMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleGlobalMouseMove);
      window.removeEventListener("mouseup", handleGlobalMouseUp);
    };
  }, [isDragging]);

  // Track drop target during sidebar-file drags using elementsFromPoint (same fix as tab drag).
  useEffect(() => {
    if (!isDragging) { setDropTarget(null); return; }
    const onMove = (e: MouseEvent) => {
      if (!draggedItemRef.current || draggedItemIsDirRef.current) return;
      const els = document.elementsFromPoint(e.clientX, e.clientY);
      const el = els.find(el => (el as HTMLElement).dataset?.dropPane) as HTMLElement | undefined;
      const next = el?.dataset.dropPane
        ? { paneId: el.dataset.dropPane, zone: el.dataset.dropZone as PaneDropTarget["zone"] }
        : null;
      setDropTarget(next);
    };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, [isDragging]);

  // Auto-scroll the sidebar file list while dragging near its top/bottom edge, so
  // files/folders can be dragged out of a long list (e.g. to the trash) without
  // first scrolling manually. rAF loop → keeps scrolling even when held still.
  useEffect(() => {
    if (!isDragging) return;
    const EDGE = 48; // px from edge where auto-scroll kicks in
    let raf = 0;
    let speed = 0; // signed px/frame
    const onMove = (e: MouseEvent) => {
      const el = fileListRef.current;
      if (!el) { speed = 0; return; }
      const r = el.getBoundingClientRect();
      if (e.clientY < r.top + EDGE) speed = -Math.ceil((r.top + EDGE - e.clientY) / 4);
      else if (e.clientY > r.bottom - EDGE) speed = Math.ceil((e.clientY - (r.bottom - EDGE)) / 4);
      else speed = 0;
    };
    const tick = () => {
      if (speed !== 0 && fileListRef.current) fileListRef.current.scrollTop += speed;
      raf = requestAnimationFrame(tick);
    };
    window.addEventListener("mousemove", onMove);
    raf = requestAnimationFrame(tick);
    return () => { window.removeEventListener("mousemove", onMove); cancelAnimationFrame(raf); };
  }, [isDragging]);

  const handleCustomDragStart = (e: React.MouseEvent, path: string, isDirectory = false) => {
    if (e.button !== 0) return;
    e.preventDefault();
    draggedItemRef.current = path;
    draggedItemIsDirRef.current = isDirectory;
    // If the grabbed file is part of a multi-selection, carry the whole selection
    // (in sidebar order) so a folder drop moves all of them and an editor drop opens them.
    // Kept unfiltered here — each drop target narrows it down to what it accepts.
    const sel = selectedPathsRef.current;
    draggedFilesRef.current = (!isDirectory && sel.has(path) && sel.size > 1)
      ? getVisibleFiles(searchResults ?? files).filter((p) => sel.has(p))
      : [path];
    if (draggedFilesRef.current.length === 0) draggedFilesRef.current = [path];
    dragStartPos.current = { x: e.clientX, y: e.clientY };
    setMousePos({ x: e.clientX, y: e.clientY });
  };

  /** Links to `paths` put where `at` points in the pane's note; false when the pane has
   *  no note open (then the drop opens them, as it always did). */
  const linkDropped = (paneId: string, paths: string[], at: { x: number; y: number }): boolean => {
    const handle = paneHandlesRef.current.get(paneId);
    const view = handle?.getEditorView();
    const named = paths
      .filter((p) => /\.md$/i.test(p) || isImageFile(p))
      .map((p) => ({ image: isImageFile(p), name: isImageFile(p) ? p.split("/").pop()! : noteLinkTarget(p) }));
    if (!view || !handle?.getActiveFile() || named.length === 0) return false;
    // [[C# tips]] would be the heading "tips" of a note "C": refused, as Copy link does —
    // the drop is taken all the same (it doesn't open the note instead). A picture's
    // ![[Issue #42.png]] is found by its whole name, so only "[", "]" and "|" refuse one.
    const unfit = (n: { image: boolean; name: string }) => (n.image ? unembeddableName(n.name) : unlinkableName(n.name));
    const bad = named.find(unfit);
    if (bad) showToast(t("A link to “{name}” can't work — take # ^ [ ] out of its name", { name: bad.name }), "error");
    const links = named.filter((n) => !unfit(n)).map((n) => (n.image ? `![[${n.name}]]` : `[[${n.name}]]`));
    if (links.length === 0) return true;
    // The drop zones lie over the text: out of the way, so the point finds what's under them.
    for (const z of document.querySelectorAll<HTMLElement>(".pane-drop-zone")) z.style.pointerEvents = "none";
    let pos = view.posAtCoords(at) ?? view.state.selection.main.head;
    let insert = links.join(links.length > 1 ? "\n" : " ");
    // Not into a table's rows — under the table instead.
    const { doc } = view.state;
    let line = doc.lineAt(pos);
    if (/^\s*\|/.test(line.text)) {
      while (line.number < doc.lines && /^\s*\|/.test(doc.line(line.number + 1).text)) line = doc.line(line.number + 1);
      pos = line.to;
      insert = `\n${insert}`;
    }
    // Between two words it gets a space on either side, not glued to them.
    if (!insert.startsWith("\n")) {
      const before = pos > 0 ? doc.sliceString(pos - 1, pos) : "";
      const after = doc.sliceString(pos, pos + 1);
      if (before && !/\s/.test(before)) insert = ` ${insert}`;
      if (after && !/\s/.test(after)) insert = `${insert} `;
    }
    view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length }, userEvent: "input.drop", scrollIntoView: true });
    view.focus();
    activePaneIdRef.current = paneId; setActivePaneId(paneId);
    return true;
  };

  // Drop a sidebar-dragged file onto a pane drop zone: edge → split, center → open as a tab.
  const handleSidebarFileZoneDrop = (paneId: string, zone: "left" | "right" | "top" | "bottom" | "center", at?: { x: number; y: number }) => {
    if (!isDragging || !draggedItemRef.current || draggedItemIsDirRef.current) return;
    const carried = [...draggedFilesRef.current];
    // panes host markdown only — drop the whole carried selection, sans images/.base
    const paths = carried.filter((p) => p.endsWith(".md"));
    draggedItemRef.current = null; draggedFilesRef.current = []; dragStartPos.current = null;
    setDragOverTarget(null); setIsDragging(false); setDropTarget(null);
    // Into the text of an open note: a link where it was dropped, as in Obsidian — a
    // note becomes [[Name]], a picture ![[name.png]].
    if (zone === "center" && at && linkDropped(paneId, carried, at)) { triggerSaveSession(); return; }
    if (paths.length === 0) {
      // A PDF, picture, board, tracker or automation can't live in a pane: dropped on one
      // it opens in its own view, as a click on its row does ("Drop to open it here").
      const own = carried.find((p) => isPreviewFile(p) || /\.(base|habits|node)$/.test(p));
      if (!own) return;
      const item = { name: own.slice(own.lastIndexOf("/") + 1), path: own, isDirectory: false };
      if (own.endsWith(".base")) void openBase(item);
      else if (own.endsWith(".habits")) void openHabits(item);
      else if (own.endsWith(".node")) void openNodeFile(item);
      else openPreview(own);
      return;
    }
    if (zone === "center") {
      const handle = paneHandlesRef.current.get(paneId);
      for (const p of paths) handle?.openFile(p, true);
      activePaneIdRef.current = paneId; setActivePaneId(paneId);
      setActiveFile(paths[paths.length - 1]);
    } else {
      const dir: "vertical" | "horizontal" = (zone === "left" || zone === "right") ? "vertical" : "horizontal";
      const pos: "before" | "after" = (zone === "left" || zone === "top") ? "before" : "after";
      // First file seeds the new pane; the rest open as tabs in it once it mounts.
      addPaneToLayout(paneId, paths[0], dir, pos, paths.slice(1));
    }
    triggerSaveSession();
  };
  const handleCustomMouseEnter = (e: React.MouseEvent, path: string) => {
    if (!isDragging) return;
    e.stopPropagation();
    // A dragged folder's own rows don't light up: it can't go into itself (moveItems).
    const dragged = draggedItemRef.current;
    setDragOverTarget(dragged && draggedItemIsDirRef.current && isAtOrUnder(path, dragged) ? null : path);
  };
  const handleCustomDrop = (e: React.MouseEvent, targetPath: string, isDirectory: boolean) => {
    if (!isDragging || !draggedItemRef.current) return;
    e.stopPropagation();
    const sourcePath = draggedItemRef.current;
    // A multi-selection drag carries every picked file — move them all, not just the
    // one under the cursor.
    const carried = draggedFilesRef.current;
    const sources = carried.length > 1 ? [...carried] : [sourcePath];
    draggedItemRef.current = null; draggedFilesRef.current = []; dragStartPos.current = null;
    setDragOverTarget(null); setIsDragging(false);
    // The click event that follows this mouseup must not read as "clicked empty space"
    // and wipe the selection of what was just moved.
    droppedJustNowRef.current = true;
    const targetDir = isDirectory ? targetPath : targetPath.substring(0, targetPath.lastIndexOf("/"));
    // Dropping onto a member of the selection (or onto itself) must not move it into itself.
    moveItems(sources.filter((p) => p !== targetPath), targetDir);
  };

  // ─── Sidebar resize ───
  const handleSidebarResizeStart = (e: React.MouseEvent) => {
    e.preventDefault();
    sidebarResizing.current = true;
    sidebarResizeStart.current = { x: e.clientX, width: sidebarWidth };
    const onMove = (ev: MouseEvent) => {
      if (!sidebarResizing.current) return;
      // Released over the PDF preview's frame (or outside the window): no mouseup came.
      if ((ev.buttons & 1) === 0) { onUp(); return; }
      // clientX is in client pixels, the width a CSS length the interface zoom
      // multiplies again: without the conversion the edge outran the cursor.
      const delta = toCssPx(ev.clientX - sidebarResizeStart.current.x);
      setSidebarWidth(Math.max(SIDEBAR_MIN_WIDTH, Math.min(520, sidebarResizeStart.current.width + delta)));
    };
    const onUp = () => {
      sidebarResizing.current = false;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };


  // ─── Reveal the window after first paint (kills the white startup flash) ───
  // The window starts hidden (tauri.conf "visible": false). useEffect runs after
  // the browser has painted the dark shell, so showing now avoids the webview's
  // initial white frame. A Rust-side timer is the fallback if this never fires.
  useEffect(() => {
    void invoke("show_main_window").catch(() => {});
  }, []);

  // ─── Auto-update: check once on startup → the What's new screen offers the install ───
  // There is no banner: a newer build opens the same screen the tour lives on, with the
  // changelog link on top and "Install now" / "Skip this release" at the bottom. The
  // version is recorded the moment it is shown, so the relaunch into it stays silent and
  // one release asks once. ⌘P → "What's inside right now" brings a skipped offer back.
  useEffect(() => {
    const t = setTimeout(async () => {
      const found = await checkForUpdate();
      if (!found) return;
      setUpdate(found);
      updateRef.current = found;
      try {
        const announced = await readAnnouncedVersion();
        // This timer does not wait for a vault, so on a first install it gets here while
        // the user is still in the folder picker. It must NOT consume the "nothing
        // announced yet" state: that is what makes the first screen the tour — which
        // carries this same install offer in its footer, since `update` is already set.
        if (!announced || !shouldAnnounce(announced, found.version)) return;
        await writeAnnouncedVersion(found.version);
        // The tour may already be up — leave it, the footer is reactive.
        setWhatsNew((open) => open ?? buildWhatsNewContent(formatDisplayVersion(found.version)));
      } catch (e) { console.error("What's new failed:", e); }
    }, 3000);
    return () => clearTimeout(t);
  }, []);
  const runUpdate = async () => {
    if (!update) return;
    setUpdating(true);
    setUpdateFailed(false);
    try {
      // The restart doesn't go through quitting (Windows' installer exits the process
      // outright): what waits for its write lands first.
      const unsaved = await flushBeforeLeaving();
      if (!(await leaveDespiteUnsaved(unsaved, t("Install Anyway")))) { setUpdating(false); return; }
      await installAndRestart(update); // relaunches on success; never returns
    } catch (e) {
      console.error("Update failed:", e);
      setUpdateFailed(true);
      setUpdating(false);
    }
  };

  // ─── Mouse back/forward buttons → file history navigation ───
  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      void navigateHistory(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
    // navigateHistory only touches refs, the first closure stays valid
  }, []);

  // ─── Files dropped from Finder/Explorer: copied into the vault (fileImport.ts) ───
  // The folder row under the pointer takes them, else the vault's root. The hint shows
  // while they're over the window; every element the drag leaves fires dragleave, so it
  // hides only when no dragover follows.
  const fileDragOverRef = useRef<(e: DragEvent | null) => void>(() => {});
  fileDragOverRef.current = (e) => {
    if (fileDropHideRef.current) { clearTimeout(fileDropHideRef.current); fileDropHideRef.current = null; }
    if (!e || !vaultPathRef.current) {
      fileDropHideRef.current = setTimeout(() => { fileDropTargetRef.current = undefined; setFileDrop(null); }, e ? 0 : 120);
      return;
    }
    const row = (e.target as Element | null)?.closest?.(".file-item.directory[data-path]") as HTMLElement | null;
    const target = row?.dataset.path ?? null;
    if (fileDropTargetRef.current === target) return;
    fileDropTargetRef.current = target;
    setFileDrop({ target });
  };
  const importDroppedRef = useRef<(e: DragEvent) => Promise<void>>(async () => {});
  importDroppedRef.current = async (e) => {
    const target = fileDropTargetRef.current ?? null;
    if (fileDropHideRef.current) { clearTimeout(fileDropHideRef.current); fileDropHideRef.current = null; }
    fileDropTargetRef.current = undefined;
    setFileDrop(null);
    const root = vaultPathRef.current;
    const data = e.dataTransfer;
    if (!root || !data) return;
    // Read now: the drop's lists are empty once the event is over.
    const dropped: { file: File | null; folder: boolean; name: string }[] = [];
    const items = Array.from(data.items ?? []).filter((it) => it.kind === "file");
    if (items.length) {
      for (const it of items) {
        const entry = it.webkitGetAsEntry?.() ?? null;
        const file = it.getAsFile();
        dropped.push({ file, folder: !!entry?.isDirectory, name: file?.name ?? entry?.name ?? "" });
      }
    } else {
      for (const file of Array.from(data.files)) dropped.push({ file, folder: false, name: file.name });
    }
    if (!dropped.length) return;
    const dir = target ?? root;
    // Every name in the folder, listed in the sidebar or not.
    let taken = new Set<string>();
    try { taken = new Set((await readDir(dir)).map((entry) => foldPath(entry.name))); } catch { /* none known */ }
    const plan = planImport(dropped.map((d) => ({ name: d.name, size: d.file?.size ?? 0, folder: d.folder || !d.file })), taken);
    const copied: string[] = [];
    for (const { index, name } of plan.copy) {
      try {
        await writeFile(`${dir}/${name}`, new Uint8Array(await dropped[index].file!.arrayBuffer()));
        copied.push(name);
      } catch (err) {
        showToast(t("Couldn't copy {name}: {error}", { name, error: vaultErrorText(err) }), "error");
      }
    }
    if (copied.length) {
      await loadFiles(root);
      flashSidebarItem(`${dir}/${copied[0]}`);
    }
    const said: string[] = [];
    if (copied.length) {
      const names = copied.length > 3 ? `${copied.slice(0, 3).join(", ")} +${copied.length - 3}` : copied.join(", ");
      said.push(target
        ? t("Copied into “{folder}”: {names}", { folder: target.slice(target.lastIndexOf("/") + 1), names })
        : t("Copied into the vault: {names}", { names }));
    }
    for (const s of plan.skip) {
      said.push(s.why === "folder" ? t("{name} — folders aren't copied, drop the files in it", { name: s.name })
        : s.why === "size" ? t("{name} — over 100 MB", { name: s.name })
        : t("{name} — Voidless doesn't show files like this", { name: s.name }));
    }
    if (said.length) showToast(said.join(" · "), copied.length ? "success" : "error");
  };

  // ─── Prevent browser drag ───
  // The window takes no OS drop (tauri.conf.json dragDropEnabled: false), so a drag from
  // Finder/Explorer or a web page arrives as DOM events; it stops at the window unless it
  // started in this page (fileDropGuard.ts).
  useEffect(() => {
    const guard = createDragGuard({
      over: (e) => fileDragOverRef.current(e),
      drop: (e) => { void importDroppedRef.current(e); },
    });
    const preventDefault = (e: DragEvent) => e.preventDefault();
    window.addEventListener("dragstart", guard.dragstart);
    window.addEventListener("dragend", guard.dragend, true);
    window.addEventListener("dragover", guard.dragover, true);
    window.addEventListener("dragleave", guard.dragleave, true);
    window.addEventListener("drop", guard.drop, true);
    window.addEventListener("dragover", preventDefault);
    window.addEventListener("drop", preventDefault);
    return () => {
      window.removeEventListener("dragstart", guard.dragstart);
      window.removeEventListener("dragend", guard.dragend, true);
      window.removeEventListener("dragover", guard.dragover, true);
      window.removeEventListener("dragleave", guard.dragleave, true);
      window.removeEventListener("drop", guard.drop, true);
      window.removeEventListener("dragover", preventDefault);
      window.removeEventListener("drop", preventDefault);
    };
  }, []);

  // ─── What's new ───
  // A first install gets the tour straight away. A build that arrived some other way (a
  // download from the site) is only recorded — there is nothing to announce about the
  // version already running, and the screen for a new release is opened by the update
  // check above, before it is installed. It used to be written into the vault as
  // demo_file.md and opened as a note — a guide that overwrote itself inside someone's
  // own notes. See CLAUDE.md → "What's new screen".
  useEffect(() => {
    if (!vaultPath) return;
    let cancelled = false;
    void (async () => {
      try {
        const version = await getVersion();
        const announced = await readAnnouncedVersion();
        if (announced) {
          // Not a first install. A build that arrived some other way (a download from the
          // site) is only recorded — there is nothing to announce about the version already
          // running, and a new release is announced by the update check above.
          if (shouldAnnounce(announced, version)) await writeAnnouncedVersion(version);
          return;
        }
        // First install: this screen stands in for the release announcement too — its footer
        // offers a pending update — so record whichever version is newer and ask once.
        const pending = updateRef.current?.version;
        await writeAnnouncedVersion(pending && shouldAnnounce(version, pending) ? pending : version);
        if (cancelled) return;
        setWhatsNew(buildWhatsNewContent(formatDisplayVersion(version)));
      } catch (e) { console.error("What's new failed:", e); }
    })();
    return () => { cancelled = true; };
  }, [vaultPath]);

  /** Opens the same screen on demand — it is no longer a note anyone can reopen. */
  const openWhatsNew = () => {
    setWhatsNewByHand(true);
    void (async () => {
      try {
        setWhatsNew(buildWhatsNewContent(formatDisplayVersion(await getVersion())));
      } catch {
        setWhatsNew(buildWhatsNewContent(""));
      }
    })();
  };

  // ─── Diagnostics log (<vault>/.artifacts) ───
  useEffect(() => {
  }, [vaultPath]);

  /** Takes the vault's _vault-meta.json into the colours and icons, stored and shown: at
   *  start, on opening a vault, and when the watcher sees it change (the other computer's
   *  file, brought by the user's own cloud). Our own write's echo is skipped (vaultMeta.ts). */
  const takeVaultMeta = async (root: string) => {
    let text: string;
    try { text = await readTextFile(vaultMetaPath(root)); } catch { return; }
    if (isVaultMetaKnown(root, text)) return;
    markVaultMetaKnown(root, text);
    const file = parseVaultMeta(root, text);
    try {
      const store = await load(STORE_FILE);
      // Into the store too: a colour picked here next is written over the stored maps, so
      // without this it would write the other computer's colours out of the file again.
      const merged = mergeVaultMeta({
        colors: (await store.get<PathMap>("itemColors")) ?? {},
        icons: (await store.get<PathMap>("itemIcons")) ?? {},
      }, file);
      if (!merged) return;
      setItemColors((prev) => ({ ...prev, ...file.colors }));
      setItemIcons((prev) => ({ ...prev, ...file.icons }));
      await store.set("itemColors", merged.colors);
      await store.set("itemIcons", merged.icons);
      await store.save();
    } catch (e) { console.error("Failed to take vault meta:", e); }
  };

  // ─── File watcher ───
  useEffect(() => {
    if (!vaultPath) return;
    let active = true;
    // Open notes heard within 3 s of our own save, to be read again once that's over.
    const later = new Map<string, ReturnType<typeof setTimeout>>();
    // What the vault scan sees, heard since the last rescan.
    const heard = new Set<string>();
    let heardDropped = false;

    /** A change on disk to `path` comes into every pane that has it open. The watcher
     *  reports Windows paths with "\" only (watchPaths.ts): matched with samePath, read
     *  and handed over as the pane holds it. */
    const pullIntoPanes = (path: string) => {
      for (const handle of paneHandlesRef.current.values()) {
        const open = handle.getActiveFile();
        if (!open || !samePath(open, path)) continue;
        // Within 3 s of our own save it's most likely that save's echo — but a change
        // from the other computer can land then too, and nothing is heard after it: the
        // note is read again once the 3 s are over (the content guard knows the echo).
        const since = Date.now() - handle.getLastSaveTime(open);
        if (since < 3000) {
          const key = slashPath(open);
          if (!later.has(key)) later.set(key, setTimeout(() => { later.delete(key); if (active) pullIntoPanes(open); }, 3000 - since));
          continue;
        }
        const savedAt = handle.getLastSaveTime(open);
        readTextFile(open)
          .then((content) => {
            // A save of ours landed while this was read: what was read can be older.
            if (!active || handle.getLastSaveTime(open) !== savedAt) return;
            // Typing not yet saved in one pane wins for every pane on the note: the one
            // without it took the change, the panes split, and its next keystroke wrote its
            // text over the typing (the conflict copy held only the other computer's text).
            if ([...paneHandlesRef.current.values()].some((h) => h.hasUnsaved(open))) return;
            handle.handleExternalChange(open, content);
          })
          .catch(() => {});
      }
    };

    /** The rescan a burst of changes waits for — unless all it heard were notes whose
     *  text on disk is the text the app holds already (our own save's echo, mostly):
     *  those cost a read each, not a read of every note in the vault. The rules, a
     *  folder heard with a file in it on Windows among them, are burstUnchanged's.
     *  `all`: events were dropped (needsRescan) — nothing heard can be trusted. */
    const rescanUnlessKnown = async (paths: string[], all: boolean) => {
      const listed = new Set<string>();
      const walk = (list: VaultFile[]) => { for (const f of list) { listed.add(f.path); if (f.children) walk(f.children); } };
      walk(filesRef.current);
      const same = !all && await burstUnchanged(vaultPath, paths, {
        held: (p) => vaultFileContents.get(p),
        listed: (p) => listed.has(p),
        read: (p) => readTextFile(p),
        isFolder: (p) => stat(p).then((info) => info.isDirectory),
      });
      if (!active) return;
      if (!same) { void loadFiles(vaultPath); return; } // reloads the open board's cards too
      // The open board still reads its cards again: one edited here shows its new fields.
      if (activeBaseConfigRef.current) void loadBoardRecords(activeBaseConfigRef.current.folder);
    };

    watch(vaultPath, (event) => {
      if (!active) return;
      // Ignore writes inside our own log folder: they'd wake the watcher (and, after
      // HMR, orphaned watchers → "[TAURI] couldn't find callback" spam) on every log
      // write. The 🔴 logs tree is refreshed explicitly after Report instead.
      const paths = (event.paths ?? []).filter((p) => !slashPath(p).includes(`/${LOG_DIR_NAME}/`));
      if (paths.length === 0) return;

      if (paths.some((p) => isVaultMetaPath(vaultPath, p))) void takeVaultMeta(vaultPath);
      // The PDF marks from the other computer; the echo of our own write is skipped there.
      if (paths.some((p) => isPdfMarksPath(p))) void pdfMarksDiskChanged();
      // The dates journal that didn't read (half synced) is read again once it lands.
      noteDatesDiskChanged(paths);
      // ...and a sync's conflict copy of them, taken in (its removal is reported too, and
      // then there's nothing to read).
      for (const p of paths) if (isPdfMarksConflictPath(p)) void takePdfMarksConflict(p);
      // The PDF on screen was replaced on disk (synced, exported again): the reader reloads
      // it and keeps its place. The watcher reports Windows paths with "\" only. The docked
      // one is the reader's file whenever there is one (pdfOnScreen).
      const shown = dockedPdfRef.current ?? activeImagePathRef.current;
      if (shown && isPdfFile(shown) && paths.some((p) => p.replace(/\\/g, "/") === shown.replace(/\\/g, "/"))) {
        setPdfReloadKey((k) => k + 1);
      }

      // The open automation canvas: a graph changed on the other computer comes in, or
      // the canvas would write its old one over it.
      const node = activeNodeRef.current;
      if (node && paths.some((p) => samePath(p, node.path))) {
        readTextFile(node.path)
          .then((content) => {
            if (!active) return;
            setActiveNode((n) => (n && n.path === node.path && n.content !== content ? { ...n, content } : n));
          })
          .catch(() => {});
      }
      // The open habits tracker too: the other computer's ticks come in (HabitsView takes
      // the new text), or the next tick here wrote the old state over them. Not while a
      // write of ours is on its way — it lands over the disk anyway, as typing does — nor
      // the echo of the last one. The watcher reports Windows paths with "\" only.
      const habits = activeHabitsRef.current;
      if (habits && paths.some((p) => p.replace(/\\/g, "/") === habits.path.replace(/\\/g, "/"))) {
        readTextFile(habits.path)
          .then((content) => {
            const w = habitsWritesRef.current;
            if (!active || w.pending > 0 || content === w.last) return;
            setActiveHabits((h) => (h && h.path === habits.path && h.content !== content ? { ...h, content } : h));
          })
          .catch(() => {});
      }

      for (const p of paths) pullIntoPanes(p);
      // macOS dropped events under these folders (a big sync, a git checkout): a note open
      // in one may have changed unheard, and the next keystroke wrote the old text over it
      // — it's read again, under the same guards (our own text, typing not yet saved).
      if (needsRescan(event)) {
        const open = [...paneHandlesRef.current.values()].map((h) => h.getActiveFile());
        for (const f of new Set(open)) if (f && paths.some((p) => isInside(p, f))) pullIntoPanes(f);
      }

      // Nothing the scan finds (a dot-folder such as .git or .obsidian, our own write's
      // temp, the app's own journals): no rescan.
      const seen = paths.filter((p) => scanSees(vaultPath, p));
      if (seen.length === 0) return;
      for (const p of seen) heard.add(p);
      // macOS dropped events under these paths (a big sync): they're scanned whole.
      if (needsRescan(event)) heardDropped = true;
      if (watcherReloadTimerRef.current) clearTimeout(watcherReloadTimerRef.current);
      watcherReloadTimerRef.current = setTimeout(() => {
        if (!active) return;
        const burst = [...heard];
        const dropped = heardDropped;
        heard.clear();
        heardDropped = false;
        void rescanUnlessKnown(burst, dropped);
      }, 1000);
    }, { recursive: true, delayMs: 300 }).then((unwatch) => {
      if (!active) { unwatch(); return; }
      unwatchRef.current = unwatch;
    }).catch((e) => console.error("Watch failed:", e));

    return () => {
      active = false;
      for (const timer of later.values()) clearTimeout(timer);
      if (watcherReloadTimerRef.current) clearTimeout(watcherReloadTimerRef.current);
      unwatchRef.current?.();
      unwatchRef.current = null;
    };
  }, [vaultPath]);

  // Esc closes the kanban card unless something else owns it: a modal, a popover,
  // an autocomplete list, a card being dragged (Esc cancels the drag — this handler
  // runs first), or a text field outside the card's editor.
  /** Something matching `sel` is up and takes this Esc itself — in the PDF reader only while
   *  it has the keys: a docked reader's find bar or highlight popover stays up while the
   *  note beside it is typed in, or while the dock is hidden under a board. */
  const escTakenBy = (sel: string) => [...document.querySelectorAll(sel)].some((el) => !el.closest(".pdfv") || pdfHasKeys());
  /** No window, menu or popup open and no field (but the note) being typed in: an Esc
   *  nothing else takes, so Focus may count it. */
  const escFreeForFocus = () => {
    // …a table's tag list or its selected cells too (no field has focus there). A window by
    // windowOnTop's test: any class holding -overlay / -backdrop took a Descartes window left
    // in a hidden pane, or a Univer toast, and Esc Esc never left Focus while one was mounted.
    if (windowOnTop() || escTakenBy('[class*="-popover"], .cm-tooltip-autocomplete, .context-menu, .base-card--ghost, [data-esc], #cm-table-select-dropdown, .cm-cell-sel')) return false;
    // A sidebar selection is what this Esc clears — Focus waits for the next one.
    if (selectedPathsRef.current.size > 0) return false;
    const el = document.activeElement;
    if (!el) return true;
    // A drawing or a spreadsheet in the note has its own Esc (deselect, leave a tool).
    if (el.closest(".cm-custom-block")) return false;
    // Several carets in the note: this Esc keeps only the main one (CodeMirror).
    if (el.classList.contains("cm-content") && (EditorView.findFromDOM(el as HTMLElement)?.state.selection.ranges.length ?? 1) > 1) return false;
    return !(el.tagName === "INPUT" || el.tagName === "TEXTAREA");
  };
  const escClosesCard = () => {
    // A table's tag list or selected cells in the card take this Esc (their own handlers
    // run after this one): it closed the whole card. A window as windowOnTop sees it: a
    // Descartes window mounted in the pane hidden under the board kept the card open.
    if (windowOnTop() || escTakenBy('[class*="-popover"], .cm-tooltip-autocomplete, .context-menu, .base-card--ghost, #cm-table-select-dropdown, .cm-cell-sel')) return false;
    const el = document.activeElement;
    if (!el || el === document.body) return true;
    const inCardEditor = !!el.closest(".base-card-pane") && el.classList.contains("cm-content");
    return inCardEditor || !(el.tagName === "INPUT" || el.tagName === "TEXTAREA" || (el as HTMLElement).isContentEditable);
  };

  // Quitting (⌘Q, Quit in the Dock, the close button, Alt+F4) waits for this: what still
  // waits for its write lands (flushBeforeLeaving), then the app goes (lib.rs, which quits
  // anyway after 3 s). A note whose save failed (locked, disk full) keeps the app open
  // unless the user says to quit anyway — lib.rs holds off its 3 s meanwhile.
  useEffect(() => {
    const off = listen("flush-before-exit", async () => {
      let go = true;
      try {
        const unsaved = await flushBeforeLeaving(() => invoke("exit_cancelled"));
        if (unsaved.length) go = await leaveDespiteUnsaved(unsaved, isMac ? t("Quit Anyway") : t("Close Anyway"));
      } catch (e) {
        console.error("Flush before quitting failed:", e);
      } finally {
        if (go) void invoke("exit_after_flush");
      }
    });
    return () => { void off.then((f) => f()); };
  }, []);

  // The PDF marks waiting for their write (a reading spot waits up to 15 s) land when the
  // app is told to flush, as a canvas's write does.
  useEffect(() => {
    const flush = () => { void flushPdfMarks(); };
    window.addEventListener("voidless:flush", flush);
    return () => window.removeEventListener("voidless:flush", flush);
  }, []);

  /** An automation canvas has the keyboard: the focus in it, or on <body> after a click in
   *  it (WebKit doesn't focus a clicked button) — NodeView marks its root data-keys. */
  const canvasHasKeys = () => {
    const a = document.activeElement;
    return !!a?.closest(".nv-view") || ((!a || a === document.body) && !!document.querySelector(".nv-view[data-keys]"));
  };

  /** The windows and pickers up over the notes (Quick open, the palette, F1, a link or an
   *  alarm window, Settings…): Esc and ⌘W are theirs, not the note's under them. Only those
   *  on screen — a Descartes window stays mounted in a pane hidden under a picture or a
   *  board — and by a class that ends in -overlay / -backdrop, as ours do: Univer's utility
   *  classes only hold it ("…:univer-backdrop-blur-sm" on its toast list), and while one
   *  showed, every Esc and ⌘W stopped here. */
  const windowsOnTop = () => [...document.querySelectorAll('[class$="-overlay"], [class*="-overlay "], [class$="-backdrop"], [class*="-backdrop "]')]
    .filter((el) => el.getClientRects().length > 0);
  const windowOnTop = () => windowsOnTop().length > 0;

  /** A tree entry is a folder (the tree as the last scan left it). */
  const isFolderPath = (path: string): boolean => {
    const walk = (items: VaultFile[]): boolean => items.some((f) => (f.path === path ? f.isDirectory : !!f.children && walk(f.children)));
    return walk(filesRef.current);
  };

  // The layout in use, learnt from plain typing (letterKey.ts: Hebrew's ⌘W is on its "'").
  useEffect(() => {
    window.addEventListener("keydown", noteTyping, { capture: true });
    return () => window.removeEventListener("keydown", noteTyping, { capture: true });
  }, []);

  // ─── Global keyboard ───
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // A Descartes square's window has the keyboard (DescartesModal): ⌘P, ⌘W, ⌃Tab
      // reached the note under it and switched it away from the window's edit.
      if (document.querySelector(".descartes-overlay")?.getClientRects().length) return;
      // So does a table column's window (TableColModal): ⌘W closed the note under it.
      if (document.querySelector(".tcm-overlay")) return;
      // A shortcut being recorded in Settings IS the input: let it have every key.
      if (document.activeElement?.hasAttribute("data-recording-shortcut")) return;
      // The PDF reader has the keyboard: the keys it handles itself (pdfKeys.ts — arrows,
      // Space, Esc, ⌘F/⌘A/⌘C/⌘D, its zoom) are its own; ⌘P, ⌘O, ⌘W… stay here.
      if (pdfHasKeys() && pdfOwnsKey(e)) return;

      const isEditing =
        document.activeElement?.classList.contains("cm-content") ||
        document.activeElement?.tagName === "INPUT" ||
        document.activeElement?.tagName === "TEXTAREA";

      // The keys' note (⌘W, ⌘F, Esc): on a board, its open card — the only note on screen,
      // and not the active pane when only the focus took it there (a click on the board) —
      // never the note hidden under the board.
      const keysPaneId = activeBaseConfigRef.current && cardPathRef.current ? CARD_PANE : activePaneIdRef.current;
      const activePane = paneHandlesRef.current.get(keysPaneId) ?? getActivePane();

      // ↑ ↓ Home End Enter in an open right-click menu (menuKeys.ts) — before the note
      // gets them. The node canvas's menu is its own (NodeView closes it).
      const openMenu = document.querySelector(".context-menu:not(.nv-ctx)");
      if (openMenu && menuKeydown(e, openMenu, () => { setContextMenu(null); setAnkiCtxMenu(null); })) return;
      if (e.key === "Escape") {
        // An IME's Esc drops its candidate (keyCode 229: WebKit's comes with isComposing
        // already false) — it closed the find bar being typed in.
        if (e.isComposing || e.keyCode === 229) return;
        // An open right-click menu goes first, as anywhere else — the note's and the
        // sidebar's stayed open and caught the next click.
        if (document.querySelector(".context-menu")) {
          setContextMenu(null);
          setAnkiCtxMenu(null);
          return;
        }
        // A window or a picker on top takes its own Esc (the AI review's too): this one also
        // closed the find bar of the note under Quick open or the palette.
        if (windowOnTop()) return;
        // Pressed in the AI window, it's for the AI window.
        if (aiHasKeys()) { e.preventDefault(); closeAi(); return; }
        // Not the find bar of a note hidden under a picture, a PDF, a tracker, a canvas or a
        // board without its card (the panes are display:none): the Esc did nothing to be
        // seen, and Focus and the sidebar's selection didn't get it. Nor from the PDF beside
        // the note: the Esc was pressed in the reader.
        if (activePane?.getEditorView()?.dom.getClientRects().length && activePane.isSearchOpen() && !pdfHasKeys()) {
          activePane.closeSearch();
        } else if (cardPathRef.current && escClosesCard()) {
          closeCard();
        } else if (focusRef.current.session && escFreeForFocus()) {
          // Focus is left with two presses — one alone said how. Nothing else here wanted
          // this Esc: no window, menu or popup open, no field being typed in.
          e.preventDefault();
          const esc = focusEscRef.current;
          if (Date.now() - esc.at < FOCUS_ESC_MS) {
            if (esc.toast !== null) dismissToast(esc.toast);
            focusEscRef.current = { at: 0, toast: null };
            void focusRef.current.leave();
          } else {
            focusEscRef.current = { at: Date.now(), toast: showToast(t("Press Esc again to leave Focus"), "info", FOCUS_ESC_MS) };
          }
        } else {
          setSelectedPaths((prev) => (prev.size > 0 ? new Set() : prev));
        }
      } else if (isModLetter(e, "f")) {
        // ⌘/Ctrl + a letter, never with ⌥ (isModLetter): Windows' AltGr is Ctrl+Alt, and
        // AltGr+F typing a Hungarian "[" opened this, AltGr+O's Polish "ó" Quick open.
        e.preventDefault();
        // Over a window (Quick open, What's New, the AI review…) nothing: it opened the find bar
        // of the note under it, or put the focus in the sidebar's box behind it.
        if (windowOnTop()) return;
        // Shift is find-and-replace, and that one always means the note: the sidebar
        // box plain Cmd/Ctrl+F falls back to filters file names, and there is nothing
        // to replace in a list of names.
        if (e.shiftKey) {
          activePane?.openReplace();
        } else if (document.activeElement === searchInputRef.current) {
          // Already in the sidebar box: stay there and select the query instead of
          // jumping to the note's find bar — the text stays, ready to be overwritten.
          searchInputRef.current?.select();
        } else if (isEditing) {
          activePane?.openSearch();
        } else {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
      } else if (isModLetter(e, "j") && !e.shiftKey) {
        // ⌘J — the AI window, from anywhere: opens it, or goes back to it from the note with
        // what's selected there now; pressed in it, closes it.
        e.preventDefault(); e.stopPropagation();
        if (windowOnTop()) return;
        if (aiOpenRef.current && aiHasKeys()) closeAi();
        else openAi();
      } else if (matchesCombo(e, templateShortcut)) {
        e.preventDefault();
        e.stopPropagation();
        // Opens only over a note it can go into — it refused only after one was picked.
        if (isTemplatePickerOpen) setIsTemplatePickerOpen(false);
        else if (insertPane()) setIsTemplatePickerOpen(true);
      } else if (isModLetter(e, "p")) {
        e.preventDefault(); e.stopPropagation();
        setIsCommandPaletteOpen((prev) => !prev);
      } else if (isModLetter(e, "o") && !e.shiftKey) {
        // Cmd/Ctrl+O — open a note by name. preventDefault stops the native "Open file…"
        // accelerator on both platforms.
        e.preventDefault(); e.stopPropagation();
        setQuickOpenMode((prev) => (prev === "open" ? null : "open"));
      } else if (activePane && !activeBaseConfigRef.current && tabKeyTarget(e, activePane.getTabs().length, activePane.getTabs().indexOf(activePane.getActiveFile() ?? ""), isMac) !== null) {
        // ⌃Tab, ⇧⌘] / ⇧⌘[ (Ctrl+PgDn / PgUp off a Mac), ⌘1…⌘9 — the tabs of the active
        // pane (tabKeys.ts).
        e.preventDefault();
        e.stopPropagation();
        const tabs = activePane.getTabs();
        const to = tabKeyTarget(e, tabs.length, tabs.indexOf(activePane.getActiveFile() ?? ""), isMac);
        if (to !== null && tabs[to] !== activePane.getActiveFile()) void activePane.switchFile(tabs[to]);
      } else if (isModLetter(e, "n") && !e.shiftKey) {
        e.preventDefault(); e.stopPropagation();
        setQuickOpenMode((prev) => (prev === "new" ? null : "new"));
      } else if (isModLetter(e, "w") && !e.shiftKey) {
        // ⌘W over a window or a picker closes it, as the Descartes window's does: it closed the
        // tab of the note under Quick open, which stayed up. Through the window's own Esc —
        // each closes itself its own way.
        if (windowOnTop()) {
          e.preventDefault();
          e.stopPropagation();
          // To the field in the window, else to the page: a popover that leaves the focus in
          // the note (a block's backlinks) sent it into the note, whose Esc dropped its extra
          // carets. The windows' own listeners on window hear it either way.
          const a = document.activeElement;
          const to = a && windowsOnTop().some((w) => w.contains(a)) ? a : document.body;
          to.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
          return;
        }
        // In the PDF beside the notes, ⌘W closes it; in a note beside it, the note's tab (a
        // reader hidden under a picture never has the keys: pdfHasKeys).
        if (dockedPdfRef.current && pdfHasKeys()) {
          e.preventDefault();
          e.stopPropagation();
          closeDock();
          return;
        }
        // ⌘W on a picture or a PDF closes it, not the note's tab hidden under it (which went
        // unseen).
        if (activeImagePathRef.current) {
          e.preventDefault();
          e.stopPropagation();
          closePreview();
          return;
        }
        // Cmd+W closes the active tab, not the whole window. preventDefault stops
        // the webview/native "Close Window" accelerator. If no tab is open we let
        // the default through so an empty window can still be closed. By the letter, as
        // the native menu reads it (letterKey.ts): AZERTY's ⌘Z is on the W key.
        const closed = activePane?.closeActiveTab();
        if (closed) recordClosedTab(keysPaneId, closed);
        else if (!activePane?.getActiveFile() && dockedPdfRef.current && !document.querySelector(`.${PDF_AWAY}`)) {
          // No note left, a PDF still beside the notes: it closes, not the window (macOS's
          // "Close Window" quit the app with it on screen). Not one hidden under a board.
          e.preventDefault();
          e.stopPropagation();
          closeDock();
          return;
        }
        // A pinned tab refuses to close — and must not fall through to closing the window.
        if (closed || activePane?.getActiveFile()) {
          e.preventDefault();
          e.stopPropagation();
        }
      } else if (isModLetter(e, "t") && e.shiftKey) {
        // Shift+Cmd+T reopens the most recently closed tab (restoring a split if the
        // tab's pane was collapsed when it closed).
        if (closedTabsRef.current.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          reopenClosedTab();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        // Cmd/Ctrl+Alt+←/→ — back/forward over file history (Obsidian-style)
        e.preventDefault();
        e.stopPropagation();
        void navigateHistory(e.key === "ArrowLeft" ? -1 : 1);
      } else if (isModLetter(e, "x")) {
        // In the sidebar, the item selected there, as in Finder and Explorer — ⌘X on a
        // selected folder marked the note open in the editor. Several selected: nothing, the
        // clipboard holds one item (as the menu's Cut).
        const sel = selectedPathsRef.current;
        if (!isEditing && sel.size > 0 && document.activeElement?.closest(".file-list")) {
          e.preventDefault();
          const [path] = sel;
          if (sel.size === 1) setClipboard({ path, isDirectory: isFolderPath(path) });
        } else if (activeFileRef.current && !isEditing && !canvasHasKeys() && !pdfHasKeys() && !windowOnTop()) {
          // Not while an automation canvas has the keys: ⌘X there marked the .node file
          // itself for a move. Nor in the PDF reader, where it's a cut out of habit. Nor over
          // a window (What's New, the AI review hold the keys on their text): the note under
          // it got the cut mark unseen, and a later Paste here moved it.
          e.preventDefault();
          setClipboard({ path: activeFileRef.current, isDirectory: false });
        }
      } else if (isModLetter(e, "v") && clipboard && vaultPath && !isEditing && document.activeElement?.closest(".file-list")) {
        // ⌘V in the sidebar puts the cut item where the menu's Paste here would: into the
        // selected folder, a selected file's folder, or the vault root with nothing selected.
        e.preventDefault();
        // Not where the menu has no Paste here (sidebarPasteDir): on the cut item itself it
        // "pasted" it beside itself and dropped the cut without a word.
        const dir = sidebarPasteDir([...selectedPathsRef.current], clipboard.path, vaultPath, isFolderPath);
        if (dir !== null) void handlePaste(dir);
      } else if (isLetterKey(e, "i") && (e.metaKey || e.ctrlKey) && e.altKey) {
        // Cmd/Ctrl+Alt+I — open devtools console (works in release too; see Rust open_devtools)
        e.preventDefault();
        void invoke("open_devtools").catch(() => {});
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey &&
        (e.code === "Equal" || e.code === "Minus" || e.code === "NumpadAdd" || e.code === "NumpadSubtract"
          || e.code === "Digit0" || e.code === "Numpad0"
          || e.key === "+" || e.key === "=" || e.key === "_" || e.key === "-" || e.key === "0" || e.key === ")")) {
        // Cmd/Ctrl+Shift +/- — interface zoom (Cmd/Ctrl+Shift+0 resets it to 100%).
        // Separate from the editor font below so text and chrome scale on their own.
        e.preventDefault();
        e.stopPropagation();
        const zero = e.code === "Digit0" || e.code === "Numpad0" || e.key === "0" || e.key === ")";
        const minus = e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-" || e.key === "_";
        adjustUiZoom(minus ? -0.1 : 0.1, zero);
      } else if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey &&
        (e.code === "Equal" || e.code === "Minus" || e.code === "NumpadAdd" || e.code === "NumpadSubtract" || e.key === "+" || e.key === "=" || e.key === "-")) {
        // Cmd/Ctrl +/- — editor font zoom. preventDefault stops the webview's own
        // page zoom (WebView2 on Windows) from kicking in alongside. Not from an automation
        // canvas: the notes' font changed (and was saved) unseen behind it.
        e.preventDefault();
        if (canvasHasKeys()) return;
        e.stopPropagation();
        const minus = e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-";
        adjustEditorFontSize(minus ? -1 : 1);
      } else if (e.key === "F5" || (isModLetter(e, "r") && !e.shiftKey)) {
        // F5 or Cmd/Ctrl+R — reload the window (the "Re" button was replaced by "Report")
        e.preventDefault();
        void handleReload();
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleGlobalKeyDown, { capture: true });
  }, [vaultPath, clipboard, selectedPaths, activePaneId, templateShortcut, isTemplatePickerOpen]);

  // ─── Templates ───
  const handleTemplateInsert = (content: string) => {
    const view = insertPane()?.getEditorView();
    if (!view) return;
    // Its YAML to the top of the note (or the keys the note lacks into its own), its body
    // on lines of its own.
    const sel = view.state.selection.main;
    const plan = planTemplateInsert(view.state.doc.toString(), sel.from, sel.to, content);
    // Keys the note's YAML lacks go into it: past the guard that keeps typing out of it.
    const annotations = plan.intoYaml ? skipFmGuard.of(true) : undefined;
    view.dispatch({ changes: plan.changes, selection: { anchor: plan.cursor }, userEvent: "input", scrollIntoView: true, annotations });
    view.focus();
  };

  // ─── Commands ───
  // Each insert goes into the note on screen, never one hidden under a board (insertPane).
  const insertCodeBlock = () => { insertPane()?.insertCodeBlock(); };
  const insertCheckbox = () => { insertPane()?.insertCheckbox(); };
  const insertCallout = () => { insertPane()?.insertCallout(); };
  const insertList = () => { insertPane()?.insertList(); };
  const insertNumberedList = () => { insertPane()?.insertNumberedList(); };
  const toggleBold = () => { insertPane()?.toggleBold(); };
  const toggleItalic = () => { insertPane()?.toggleItalic(); };
  const toggleStrikethrough = () => { insertPane()?.toggleStrikethrough(); };
  // Date as day/month/year, locale-independent (e.g. 31/05/2026).
  const formatDate = () => formatDateText(new Date());
  const insertTable = () => {
    const view = insertPane()?.getEditorView();
    if (!view) return;
    const col = (n: number) => t("Column {n}", { n });
    const tpl = `| ${col(1)} | ${col(2)} | ${col(3)} |\n| --- | --- | --- |\n|  |  |  |`;
    const { from, to } = view.state.selection.main;
    // On lines of its own, a blank line from the text around it (blockInsert.ts): the rest
    // of the line ran on under it, a row of it to GitHub and Obsidian.
    const plan = planBlockInsert(view.state.doc.toString(), from, to, tpl);
    view.dispatch({ changes: { from: plan.from, to: plan.to, insert: plan.insert }, selection: { anchor: plan.after }, userEvent: "input" });
    view.focus();
    // The first body cell opens for typing right away.
    openTableCell(view, plan.blockFrom, 2, 0);
  };

  /** A Descartes square at the caret, its window opened (descartesBlock.ts). */
  const insertDescartesSquare = () => {
    // Not into a note hidden under a canvas, a board, habits or a picture (its window would
    // hold the keys there), nor into the empty editor with no note open (nothing is saved)
    // — the pane's own note on screen, a kanban card's editor too (insertPaneId).
    const id = insertPaneId(false);
    const view = id ? paneHandlesRef.current.get(id)?.getEditorView() : null;
    if (!view) {
      showToast(t("Open a note to put a Descartes square in"), "info");
      return;
    }
    insertDescartes(view);
  };

  useEffect(() => {
    setCommands([
      { id: "insert-checkbox", name: t("Insert Checkbox"), callback: insertCheckbox },
      { id: "insert-list", name: t("Insert Bullet List"), callback: insertList },
      { id: "insert-numbered-list", name: t("Insert Numbered List"), callback: insertNumberedList },
      {
        id: "insert-table",
        name: t("Insert Table"),
        callback: insertTable,
      },
      { id: "insert-descartes-square", name: t("Descartes square"), callback: insertDescartesSquare },
      { id: "insert-code-block", name: t("Insert Code Block"), callback: insertCodeBlock },
      { id: "insert-callout", name: t("Insert Callout"), callback: insertCallout },
      // The F1 picker (its key may be changed in Settings — shown as it is now).
      { id: "insert-template", name: t("Insert Template"), callback: () => { if (insertPane()) setIsTemplatePickerOpen(true); }, hotkeys: [formatCombo(templateShortcut, isMac ? "mac" : "win")] },
      // On a selection they wrap or unwrap it. Keys and ⌘P only: in "/" the typed "/" has
      // already taken the selection away, so all they could do there was leave an empty pair.
      { id: "toggle-bold", name: t("Toggle Bold"), paletteOnly: true, callback: toggleBold, hotkeys: [isMac ? "⌘B" : "Ctrl+B"] },
      { id: "toggle-italic", name: t("Toggle Italic"), paletteOnly: true, callback: toggleItalic, hotkeys: [isMac ? "⌘I" : "Ctrl+I"] },
      { id: "toggle-strikethrough", name: t("Toggle Strikethrough"), paletteOnly: true, callback: toggleStrikethrough, hotkeys: [isMac ? "⇧⌘X" : "Ctrl+Shift+X"] },
      { id: "insert-date", name: t("Insert Date"), callback: () => insertPane()?.insertAtCursor(formatDate()) },
      { id: "insert-time", name: t("Insert Time"), callback: () => insertPane()?.insertAtCursor(formatTimeText(new Date())) },
      {
        id: "insert-alarm",
        name: t("Insert Alarm (⏰)"),
        callback: () => { if (insertPane()) alarms.newAlarm(); },
      },
      {
        id: "insert-page-link",
        name: t("Link to page"),
        callback: () => {
          // A table cell being typed in takes the link at its caret — the picker is about
          // to take the focus, so the spot is fixed now.
          const paneId = insertPaneId();
          const pane = paneId ? paneHandlesRef.current.get(paneId) : null;
          if (!paneId || !pane) return;
          const inCell = pane.pageLinkPointInCell();
          pageLinkTargetRef.current = inCell === null ? null : { paneId, from: inCell, to: inCell, raw: "" };
          setQuickOpenMode("link");
        },
      },
      { id: "insert-block-link", name: t("Link to block"), callback: () => openBlockPicker() },
      // Was a "Report" button in the breadcrumb; it read as alarming for everyday
      // users, so it lives in the command palette now.
      { id: "whats-new", name: t("What's inside right now"), paletteOnly: true, callback: () => openWhatsNew() },
      // What's on screen: the note, or the board, picture, PDF over it.
      {
        id: "move-file",
        name: t("Move file to folder"),
        paletteOnly: true,
        callback: () => {
          const file = activeFileRef.current;
          if (file) openMovePicker([file]);
          else showToast(t("Open a note first"), "info");
        },
      },
      // The automations with a "Command" block, on the note in front of you.
      {
        id: "run-automations",
        name: t("Run automations on this note"),
        paletteOnly: true,
        callback: () => {
          // On the note on screen (insertPane) — not one hidden under a board or a canvas.
          const file = insertPane()?.getActiveFile();
          if (file) void automationsRef.current?.runCommand(file);
        },
      },
      // One entry for all of it: what to do is said in the window.
      { id: "ai", name: t("AI: ask, write or make"), hotkeys: [isMac ? "⌘J" : "Ctrl+J"], callback: () => openAi(), fromText: () => openAiOnText(insertPaneId(false)) },
      // Anki opens its own workspace, not something inside the current file —
      // it stays on the sidebar and out of the command lists.
      ...pluginCommands,
    ]);
  }, [files, pluginCommands, templateShortcut]);

  // ⌘P names each automation with a "Command" block — "Run “Inbox” on this note" — read
  // as the palette opens (a block added a moment ago counts). The one generic entry
  // stays only while there's none: it says how to make one.
  const paletteCommands = React.useMemo(() => {
    // The PDF on screen beside the notes or over the whole area, moved across or closed —
    // read as the palette opens, offered only for the way it is now.
    const pdf: Command[] = [];
    const full = activeImagePathRef.current;
    if (isCommandPaletteOpen && dockedPdfRef.current) {
      pdf.push(
        { id: "pdf-undock", name: t("Show PDF in the whole area"), paletteOnly: true, callback: () => dockActionsRef.current.toggle() },
        { id: "pdf-dock-close", name: t("Close the PDF on the side"), paletteOnly: true, callback: () => dockActionsRef.current.close() },
      );
    } else if (isCommandPaletteOpen && full && isPdfFile(full)) {
      pdf.push({ id: "pdf-dock", name: t("Open PDF to the side"), paletteOnly: true, callback: () => dockActionsRef.current.toggle() });
    }
    const graphs = isCommandPaletteOpen ? automationsRef.current?.commandGraphs() ?? [] : [];
    if (!graphs.length) return pdf.length ? [...pdf, ...commands] : commands;
    const own = graphs.map((g): Command => ({
      id: `run-automation:${g.path}`,
      name: t("Run “{name}” on this note", { name: g.name }),
      paletteOnly: true,
      callback: () => {
        const file = insertPane()?.getActiveFile();
        if (file) void automationsRef.current?.runCommand(file, g.path);
      },
    }));
    const at = commands.findIndex((c) => c.id === "run-automations");
    return [...pdf, ...(at < 0 ? [...own, ...commands] : [...commands.slice(0, at), ...own, ...commands.slice(at + 1)])];
  }, [commands, isCommandPaletteOpen]);

  // ─── Vault restore ───
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    const restoreVault = async () => {
      try {
        const store = await load(STORE_FILE);
        // A settings.json the backend couldn't use was set aside, not written over
        // (settings.rs): the app starts with the defaults, so say where the old one is.
        const setAside = await store.get<string>("settingsSetAside");
        if (typeof setAside === "string") {
          void store.delete("settingsSetAside");
          showToast(t("Settings couldn't be read, so the app started with the defaults. The old file is kept as {path}", { path: setAside }), "error", 30000);
        }
        // Nor set aside (another program holds it): nothing is written this session.
        const held = await store.get<string>("settingsHeld");
        if (typeof held === "string") {
          void store.delete("settingsHeld");
          showToast(t("Settings couldn't be read from {path}, so the app started with the defaults and won't save changes to them until it's restarted", { path: held }), "error", 30000);
        }
        const savedPath = await store.get<string>("vaultPath");
        const savedColors = await store.get<Record<string, string>>("itemColors");
        const savedIcons = await store.get<Record<string, string>>("itemIcons");
        const savedFontSize = await store.get<number>("editorFontSize");
        const savedZoom = await store.get<number>("uiZoom");
        if (savedColors) setItemColors(savedColors);
        if (savedIcons) setItemIcons(savedIcons);
        // Pre-multi-template vaults kept one template under fileTemplate + templateFolders.
        setFileTemplates(loadTemplates(
          await store.get("fileTemplates"), await store.get("fileTemplate"), await store.get("templateFolders"),
        ));
        if (typeof savedFontSize === "number") setEditorFontSize(savedFontSize);
        if (typeof savedZoom === "number") setUiZoom(savedZoom);
        const savedShowLineNumbers = await store.get<boolean>("showLineNumbers");
        if (typeof savedShowLineNumbers === "boolean") setShowLineNumbers(savedShowLineNumbers);
        const savedSpellcheck = await store.get<boolean>("spellcheck");
        if (typeof savedSpellcheck === "boolean") setSpellcheck(savedSpellcheck);
        const savedTemplateShortcut = parseCombo(await store.get("templateShortcut"));
        if (savedTemplateShortcut) setTemplateShortcut(savedTemplateShortcut);
        const savedHideTabLabels = await store.get<boolean>("hideTabLabels");
        if (typeof savedHideTabLabels === "boolean") setHideTabLabels(savedHideTabLabels);
        const savedReadableWidth = await store.get<boolean>("readableWidth");
        if (typeof savedReadableWidth === "boolean") setReadableWidth(savedReadableWidth);
        const savedReadableChars = await store.get<number>("readableChars");
        if (typeof savedReadableChars === "number") setReadableChars(Math.min(READABLE_MAX, Math.max(READABLE_MIN, savedReadableChars)));
        setDockWidth(storedDockWidth(await store.get(DOCK_WIDTH_KEY)));
        setCardShare(storedCardShare(await store.get(CARD_SHARE_KEY)));
        const savedClaudeKey = await store.get<string>("claudeApiKey");
        const savedOpenaiKey = await store.get<string>("openaiApiKey");
        setClaudeModel(offeredModel(await store.get("claudeModel"), DEFAULT_CLAUDE_MODEL));
        setAiModel(offeredModel(await store.get("aiModel"), ""));
        const savedFrontLang = await store.get<string>("ankiFrontLang");
        const savedBackLang = await store.get<string>("ankiBackLang");
        if (typeof savedClaudeKey === "string") setClaudeKey(savedClaudeKey);
        if (typeof savedOpenaiKey === "string") setOpenaiKey(savedOpenaiKey);
        if (typeof savedFrontLang === "string") setAnkiFrontLang(savedFrontLang);
        if (typeof savedBackLang === "string") setAnkiBackLang(savedBackLang);
        const savedAnkiDeck = await store.get<string>("ankiDefaultDeck");
        if (typeof savedAnkiDeck === "string") setAnkiDefaultDeck(savedAnkiDeck);
        const savedTemplatesFolder = await store.get<string>("templatesFolder");
        if (typeof savedTemplatesFolder === "string") {
          // Older builds kept an absolute path: inside the vault it becomes relative to it.
          const setting = templatesSettingFor(savedTemplatesFolder, savedPath ?? null);
          setTemplatesFolder(setting);
          if (setting !== savedTemplatesFolder) { await store.set("templatesFolder", setting); await store.save(); }
        }
        const savedFolderTemplateMap = await store.get<Record<string, string>>("folderTemplateMap");
        if (savedFolderTemplateMap && typeof savedFolderTemplateMap === "object") setFolderTemplateMap(savedFolderTemplateMap);
        const savedFileSort = await store.get<string>("fileSort");
        if (savedFileSort === "name" || savedFileSort === "created") {
          setFileSort(savedFileSort);
          fileSortRef.current = savedFileSort; // set before loadFiles below
        }
        // The backend reopens only a folder that was picked in its dialog before; a
        // vault path it refuses (edited in settings.json, or by page code) is dropped
        // and the user picks the vault again.
        const vaultTrusted = !!savedPath && await invoke("set_vault_root", { path: savedPath }).then(
          () => true,
          // Refused ("forbidden: …") is lost trust; anything else, a folder that isn't there
          // now — its drive unplugged, iCloud not up yet: the next start finds it again.
          (e) => {
            // A vault picked while this one was being reached (an asleep share) is open now.
            if (String(e).startsWith("superseded:")) return false;
            console.error("set_vault_root refused", e);
            showToast(String(e).startsWith("forbidden:") ? t("Please open your vault folder again")
              : t("Couldn't reach the vault folder “{path}” — connect its drive, or open it again", { path: savedPath }), "error");
            return false;
          },
        );
        if (savedPath && vaultTrusted) {
          setVaultPath(savedPath);
          await loadFiles(savedPath);
          await takeVaultMeta(savedPath);
          const savedSession = await store.get<{
            panes?: { tabs: string[]; activeTab: string | null }[];
            treeLayout?: SerializedLayoutNode;
            files?: (string | null)[]; // legacy schema
            splitDirection?: "vertical" | "horizontal" | null;
            base?: string | null;
            pdfDock?: string | null;
          }>("lastSession");
          // Normalize to panes list
          const panesData: { tabs: string[]; activeTab: string | null }[] =
            savedSession?.panes
              ?? savedSession?.files?.map((f) => (f ? { tabs: [f], activeTab: f } : { tabs: [], activeTab: null }))
              ?? [];
          // The board, then the tabs once their panes have mounted; resolves when the tabs
          // have loaded. Run at start, or by the toast's button after a start that froze.
          const reopen = async (): Promise<void> => {
            if (typeof savedSession?.base === "string") setPendingBaseRestore(savedSession.base);
            // Filter out tabs whose files no longer exist on disk
            const fileExists = async (p: string) => { try { await stat(p); return true; } catch { return false; } };
            // The PDF beside the notes, while it's still there and its place is free (a PDF
            // opened meanwhile — the reopen can come from the toast's button — stays). Not
            // saved back for that (dockSavedRef): the tabs aren't reopened yet.
            const dock = savedSession?.pdfDock;
            if (typeof dock === "string" && isPdfFile(dock) && isAtOrUnder(dock, savedPath) && await fileExists(dock)
              && dockRestorable(dockedPdfRef.current, activeImagePathRef.current, isPdfFile)) {
              dockSavedRef.current = dock;
              dockedPdfRef.current = dock;
              setDockedPdf(dock);
            }
            const panesWithExistence = await Promise.all(
              panesData.map(async (pd, origIdx) => {
                const checks = await Promise.all(pd.tabs.map(p => fileExists(p)));
                const tabs = pd.tabs.filter((_, i) => checks[i]);
                const activeTab = pd.activeTab && tabs.includes(pd.activeTab) ? pd.activeTab : (tabs[tabs.length - 1] ?? null);
                return { tabs, activeTab, origIdx };
              })
            );
            const validPanes = panesWithExistence.filter((pd) => pd.tabs.length > 0);
            if (!validPanes.length) return;
            let tree: LayoutNode;
            if (savedSession?.treeLayout) {
              // New tree format
              const deserialize = (data: SerializedLayoutNode): LayoutNode => {
                if (data.type === "leaf") {
                  const id = data.id ?? "pane-0";
                  const num = parseInt(id.replace("pane-", "") || "0") || 0;
                  paneIdCounter.current = Math.max(paneIdCounter.current, num + 1);
                  return { type: "leaf", id, paneId: id, size: data.size ?? 1 };
                }
                const id = data.id ?? "split-0";
                const num = parseInt(id.replace("split-", "") || "0") || 0;
                splitIdCounter.current = Math.max(splitIdCounter.current, num + 1);
                return { type: "split", id, dir: data.dir ?? "vertical", size: data.size ?? 1, children: (data.children ?? []).map(deserialize) };
              };
              tree = deserialize(savedSession.treeLayout);
              // Prune tree leaves that have no valid panes (files missing on disk).
              // Without this, empty leaf nodes remain in the layout (visible as blank panes).
              const validOrigIdxSet = new Set(validPanes.map(pd => pd.origIdx));
              const allLeafIds = getLeafIds(tree);
              allLeafIds.forEach((leafId, idx) => {
                if (!validOrigIdxSet.has(idx)) {
                  tree = removeNodeByIdFromTree(tree, leafId)
                    ?? { type: "leaf", id: "pane-0", paneId: "pane-0", size: 1 };
                }
              });
            } else {
              // Legacy: build flat tree from splitDirection
              const dir = validPanes.length > 1 ? (savedSession?.splitDirection ?? "vertical") : null;
              if (dir && validPanes.length > 1) {
                const leaves: LayoutLeaf[] = validPanes.map((_, i) => {
                  const id = i === 0 ? "pane-0" : `pane-${paneIdCounter.current++}`;
                  return { type: "leaf", id, paneId: id, size: 1 };
                });
                tree = { type: "split", id: `split-${splitIdCounter.current++}`, dir, children: leaves, size: 1 };
              } else {
                tree = { type: "leaf", id: "pane-0", paneId: "pane-0", size: 1 };
              }
            }
            // Apply tree to state without triggering pendingPaneFile
            layoutTreeRef.current = tree;
            setLayoutTree(tree);
            // Open all tabs after panes have mounted.
            // Use pruned leafIds so the index matches validPanes order (origIdx-sorted).
            const leafIds = getLeafIds(tree);
            restoringTabsRef.current = true;
            await new Promise<void>((resolve) => setTimeout(() => {
              const restores = validPanes.map((pd, enumIdx) => {
                const paneId = leafIds[enumIdx];
                if (!paneId) return;
                const handle = paneHandlesRef.current.get(paneId);
                if (!handle) return;
                return handle.restoreTabs(pd.tabs, pd.activeTab, enumIdx === 0);
              });
              void Promise.allSettled(restores).then(() => { restoringTabsRef.current = false; resolve(); });
            }, 300));
          };
          // A note that froze the app as it was drawn froze every start once it was among
          // the tabs: a start whose reopen never finished (the app was killed) doesn't
          // reopen on its own — nor do the starts after it until a new session is saved —
          // and the toast offers to (sessionRestoreGuard.ts).
          const guardedReopen = () => void restoreGuard.end(store, reopen().catch((e) => console.error("Failed to restore the session:", e)));
          const hasSession = typeof savedSession?.base === "string" || typeof savedSession?.pdfDock === "string" || panesData.some((pd) => pd.tabs.length > 0);
          if (!hasSession) void restoreGuard.forget(store);
          else if (await restoreGuard.begin(store)) guardedReopen();
          else {
            showToast(t("The app froze the last time it reopened your notes, so they weren't reopened"), "info", 15000, {
              label: t("Reopen them"),
              run: () => void restoreGuard.beginByHand(store).then(guardedReopen),
            });
          }
        }
      } catch (e) { console.error("Failed to restore vault:", e); }
    };
    restoreVault();
  }, []);

  /** Open notes renamed or moved outside the app (Finder, the other computer): a tab whose
   *  file the scan no longer found follows the new file holding its text (movedOutside).
   *  Kept on the dead path, its next keystroke brought the old note back beside the new. */
  const followRenamedTabs = (root: string, before: ReadonlySet<string>, seen: ReadonlySet<string>) => {
    const open = [...paneHandlesRef.current.values()].flatMap((h) => h.getTabs());
    for (const move of movedOutside(open, before, seen, root, (p) => vaultFileContents.get(p))) {
      followMove(move);
      for (const h of paneHandlesRef.current.values()) h.retargetTab(move.from, move.to);
      retargetNavHistory(move.from, move.to);
    }
  };

  const SCAN_RETRY_DELAYS = [5000, 20000, 60000];
  /** A folder the scan couldn't list may be a passing failure (iCloud fetching or moving
   *  it at login): the vault is scanned again a few times, further apart, so the tree,
   *  the alarms and the dates heal by themselves — our own saves' echoes no longer
   *  rescan. One that stays (no permission) isn't retried for good but left out
   *  (settleScanFailures); a whole scan or another vault starts the count over. */
  const retryPartialScan = (root: string) => {
    const r = scanRetryRef.current;
    if (r.timer || r.tries >= SCAN_RETRY_DELAYS.length) return;
    r.timer = setTimeout(() => {
      r.timer = null;
      if (vaultPathRef.current === root) void loadFiles(root);
    }, SCAN_RETRY_DELAYS[r.tries++]);
  };

  /** The current scan of `root` couldn't list `failed`: null while that makes it partial
   *  (tried again soon), else the folders it leaves out because they never list (most
   *  often none) — a folder that still fails once the retries are over (no permission,
   *  a locked OneDrive Personal Vault, "Misc." on Windows) kept the vault "not whole" for
   *  the session: no calendar push, no scheduled automations, no pruning, no dates. Only
   *  the current scan of the current vault comes here: a stale one cancelled the live
   *  vault's retry. */
  const settleScanFailures = (root: string, failed: ReadonlySet<string>): string[] | null => {
    if (scanRetryRef.current.root !== root) {
      const old = scanRetryRef.current.timer;
      if (old) clearTimeout(old);
      scanRetryRef.current = { root, timer: null, tries: 0, unreadable: new Set(), told: false };
    }
    const r = scanRetryRef.current;
    const step = settleUnlisted(r.unreadable, failed, r.timer !== null || r.tries < SCAN_RETRY_DELAYS.length);
    r.unreadable = step.unreadable;
    if (!step.whole) { retryPartialScan(root); return null; }
    // Whole: a folder failing later gets its retries again.
    if (r.timer) { clearTimeout(r.timer); r.timer = null; }
    r.tries = 0;
    if (step.newly.length > 0 && !r.told) {
      r.told = true;
      showToast(t("Couldn't read the folder “{folder}”, so its notes are left out", { folder: step.newly[0].slice(root.length + 1) }), "error");
    }
    return [...r.unreadable];
  };

  // ─── File operations ───
  const loadFiles = async (path: string) => {
    const gen = ++loadFilesGenRef.current;
    const before = new Set(filePathsIn(filesRef.current));
    beginVaultScan(path);
    // The contents map is filled by the reads below, which run alongside the walk.
    // Both are reported to vaultFiles once they land: the paths this scan saw (so
    // the ones it didn't can be forgotten) and the fact that the map is whole again.
    const seen = new Set<string>();
    const reads: Promise<unknown>[] = [];
    // Notes iCloud has swapped for a ".<name>.icloud" stub: still there, not downloaded.
    const evicted = new Set<string>();
    // A folder below the root that can't be read (no permission; on Windows a name like
    // "Misc." another tool made) is shown empty: its readDir failing ended the whole scan,
    // and the tree never refreshed again. The scan isn't whole then, so nothing it missed
    // is forgotten — the calendar mirror and the dates journal read gaps as deletions.
    // Settled once the scan lands (settleScanFailures).
    const failed = new Set<string>();
    try {
      const scanDir = async (dirPath: string): Promise<VaultFile[]> => {
        // A folder inside that can't be listed (no permission; "System Volume Information"
        // in a vault at a Windows drive's root) is skipped: it threw the whole scan away —
        // an empty tree at start, and no new note ever showed. The vault itself throws.
        let entries: Awaited<ReturnType<typeof readDir>>;
        try { entries = await readDir(dirPath); }
        catch (e) {
          if (dirPath === path) throw e;
          console.warn("Can't list a folder:", dirPath, e);
          // The scan isn't whole (`failed`): nothing in the folder is forgotten — on a
          // first scan the map has none of its notes, and a whole scan read their alarms
          // and dates as deleted. It keeps what the tree showed in it (it doesn't look
          // empty, to be trashed as such), and the scan is tried again (retryPartialScan).
          failed.add(dirPath);
          const shownIn = (list: VaultFile[]): VaultFile[] => {
            for (const f of list) {
              if (!f.isDirectory) continue;
              if (f.path === dirPath) return f.children ?? [];
              if (dirPath.startsWith(f.path + "/")) return shownIn(f.children ?? []);
            }
            return [];
          };
          return shownIn(filesRef.current);
        }
        // "Date created" goes by the dates journal for notes: loaded first (once per vault),
        // once the vault itself has listed.
        if (dirPath === path && fileSortRef.current === "created") await openDatesJournal(path);
        const fileList: VaultFile[] = [];
        for (const entry of entries) {
          const stub = /^\.(.+\.md)\.icloud$/i.exec(entry.name);
          if (stub && !entry.isDirectory) evicted.add(`${dirPath}/${stub[1]}`);
          if (entry.name.startsWith(".")) continue;
          if (entry.name === "node_modules" || entry.name === "target") continue;
          // A drive's own folders, in a vault at its root (watchPaths): never notes.
          if (dirPath === path && isDriveSystemFolder(entry.name)) continue;
          const fullPath = `${dirPath}/${entry.name}`;

          // Creation time is only needed when sorting by date — fetch it lazily
          // (stat needs fs:allow-stat; if missing it throws → fall back to name order).
          let created: number | undefined;
          if (fileSortRef.current === "created") {
            try {
              const info = await stat(fullPath);
              created = (info.birthtime ?? info.mtime)?.getTime();
            } catch { /* stat unavailable → leave undefined */ }
            // A note's birth time is its last save (atomic writes): the dates journal bounds it.
            if (!entry.isDirectory && entry.name.endsWith(".md")) created = noteCreatedTime(created, noteDatesFor(fullPath));
          }

          if (entry.isDirectory) {
            const children = await scanDir(fullPath).catch((e) => { console.error("Failed to read dir:", fullPath, e); failed.add(fullPath); return []; });
            fileList.push({ name: entry.name, path: fullPath, isDirectory: true, created, children });
          } else if (entry.name.endsWith(".md") || entry.name.endsWith(".base") || entry.name.endsWith(".habits") || entry.name.endsWith(".node")) {
            fileList.push({ name: entry.name, path: fullPath, isDirectory: false, created });
            seen.add(fullPath);
            reads.push(readTextFile(fullPath).then(c => vaultFileContents.set(fullPath, c)).catch(() => {}));
          } else if (isPreviewFile(entry.name)) {
            fileList.push({ name: entry.name, path: fullPath, isDirectory: false, created });
          }
        }
        return fileList.sort((a, b) => compareFileEntries(a, b, fileSortRef.current));
      };
      const allFiles = await scanDir(path);
      // If a newer loadFiles started while we were scanning, discard this stale result.
      // This prevents a race where readDir(root) runs before rename and readDir(subfolder)
      // runs after rename, making the file appear in both places simultaneously.
      if (gen !== loadFilesGenRef.current) return;
      // null: partial, tried again; else the folders left out as never listing.
      const unread = settleScanFailures(path, failed);
      // Not awaited: the sidebar shouldn't wait on the file reads. A newer scan
      // owns the map by the time these land — let it publish its own result.
      void Promise.allSettled(reads).then(() => {
        // Not after a partial scan: what it missed would look moved away.
        if (gen !== loadFilesGenRef.current || !unread) return;
        // In a folder left out, what the tree and the map held isn't gone: it's unknown.
        if (unread.length > 0) for (const p of [...before, ...vaultFileContents.keys()]) if (unread.some((dir) => p.startsWith(`${dir}/`))) seen.add(p);
        followRenamedTabs(path, before, seen);
        endVaultScan(seen, unread);
        void reconcileDates(path, vaultFileContents, evicted, unread);
      });
      filesRef.current = allFiles;
      setFiles(allFiles);
      setConflictMap(findConflicts(allFiles));
      if (activeBaseConfigRef.current) void loadBoardRecords(activeBaseConfigRef.current.folder);
      const flattenNames = (items: VaultFile[]): string[] =>
        items.reduce((acc, item) =>
          item.isDirectory ? [...acc, ...flattenNames(item.children || [])] : [...acc, item.name],
          [] as string[]
        );
      pluginManagerRef.current?.notifyVaultChange(flattenNames(allFiles));

      // Index every image in the vault so `![[name.png]]` embeds resolve by filename
      // (kept in a ref: the editor reads it during decoration, not during render).
      const flattenImages = (items: VaultFile[]): string[] =>
        items.reduce((acc, item) =>
          item.isDirectory ? [...acc, ...flattenImages(item.children || [])]
          : isImageFile(item.name) ? [...acc, item.path]
          : acc,
          [] as string[]
        );
      vaultImagesRef.current = flattenImages(allFiles);
      vaultPdfsRef.current = filePathsIn(allFiles).filter(isPdfFile);
      notifyVaultImages();
    } catch (e) { console.error("Failed to read dir:", e); }
  };

  const openFile = async (file: VaultFile, shouldFocus = true) => {
    holdViewRef.current = null;
    setActiveImagePath(null);
    leaveBase();
    setActiveHabits(null);
    setActiveNode(null);
    const pane = getActivePane();
    if (shouldFocus) {
      await pane?.switchFile(file.path);
    } else {
      await pane?.openFile(file.path, false);
    }
  };

  const openHabits = async (file: VaultFile) => {
    setActiveImagePath(null);
    leaveBase();
    setActiveNode(null);
    try {
      const content = await readTextFile(file.path);
      setActiveFile(file.path);
      holdViewOverLoad(file.path);
      setActiveHabits({ path: file.path, content });
    } catch (e) { console.error("Failed to open habits:", e); }
  };

  const saveHabits = (content: string) => {
    const path = activeHabits?.path;
    if (!path) return;
    // Kept as what the file holds: the view remounts on a rename or move of the tracker
    // (keyed by path), and from the text it was opened with it showed no ticks made since —
    // the next tick wrote that old state over them.
    setActiveHabits((h) => (h && h.path === path ? { ...h, content } : h));
    const w = habitsWritesRef.current;
    w.last = content;
    w.pending++;
    w.chain = w.chain.then(async () => {
      try {
        await writeTextFile(path, content);
      } catch (e) {
        console.error("Failed to save habits:", e);
        showToast(t("Couldn't save the tracker"), "error");
      } finally { w.pending--; }
    });
  };

  const openNodeFile = async (file: VaultFile) => {
    setActiveImagePath(null);
    leaveBase();
    setActiveHabits(null);
    // Moves recorded for an earlier canvas don't concern this one (a new file may sit
    // where a renamed one was).
    nodeMovesRef.current = [];
    try {
      const content = await readTextFile(file.path);
      setActiveFile(file.path);
      holdViewOverLoad(file.path);
      setActiveNode({ path: file.path, content });
    } catch (e) { console.error("Failed to open automation:", e); }
  };

  /** True once the file holds `content` — the canvas moves its approval only then (nodeTrust). */
  const saveNodeFile = async (openedAs: string, content: string): Promise<boolean> => {
    const path = nodeMovesRef.current.reduce((p, m) => pathAfterMove(p, m), openedAs);
    try {
      await writeTextFile(path, content);
      // The runner reads the graphs from the vault map — the new one counts at once.
      vaultFileContents.set(path, content);
      setActiveNode((n) => (n && n.path === path ? { ...n, content } : n));
      return true;
    } catch (e) {
      console.error("Failed to save automation:", e);
      showToast(t("Couldn't save the automation"), "error");
      return false;
    }
  };

  /** `reread`: the open board's file was changed by a card of the AI window — its settings
   *  are taken in anew; the note open beside it and the filter stay. */
  const openBase = async (file: VaultFile, reread = false) => {
    setActiveImagePath(null);
    setActiveHabits(null);
    setActiveNode(null);
    if (!vaultPath) return;
    try {
      const content = await readTextFile(file.path);
      const config = parseBase(content);
      const isNewBase = lastBaseFileRef.current !== file.path;
      if (isNewBase) closeCard();
      lastBaseFileRef.current = file.path;
      setActiveFile(cardPathRef.current ?? file.path);
      // The ref now, not after the render: the card load below checks it.
      activeBaseConfigRef.current = config;
      setActiveBaseConfig(config);
      if (isNewBase || reread) {
        setBaseGroupBy(config.groupBy ?? "");
        setBaseView(config.defaultView ?? "table");
        setBaseCardSort(typeof config.sortBy === "string" ? config.sortBy : "");
        setBaseCardSortDir(config.sortDir === "desc" ? "desc" : "asc");
        setBaseCardOrder((Array.isArray(config.cardOrder) ? config.cardOrder : []).map((rel) => resolveVaultPath(vaultPath, rel)));
      }
      if (isNewBase) {
        setBaseFilter("");
        setBaseSortKey("_name");
        setBaseSortDir("asc");
      }
      triggerSaveSession();
      // Another board's cards must not linger while this one loads; the same board
      // (clicked again, reloaded) keeps its cards instead of blinking empty.
      if (isNewBase) { setBaseRecords([]); setBaseFolders([]); }
      await loadBoardRecords(config.folder);
    } catch (e) { console.error("Failed to open base:", e); }
  };

  // Cards for the open board. Loads can overlap (a quick switch between boards, the
  // watcher, a move) and finish out of order: only the latest one lands.
  const boardLoadSeqRef = useRef(0);
  const loadBoardRecords = async (folder: string) => {
    const vault = vaultPathRef.current;
    if (!vault) return;
    const seq = ++boardLoadSeqRef.current;
    const { records, folders } = await aggregateBoard(vault, folder);
    if (seq === boardLoadSeqRef.current && activeBaseConfigRef.current) {
      setBaseRecords(records);
      setBaseFolders(folders);
    }
  };

  // Board settings live in the .base file itself (the board's source of truth, synced
  // with it): grouping, view, card sort and manual order survive a restart. Writes are
  // chained so two quick changes can't read-modify-write over each other.
  const baseWriteChainRef = useRef<Promise<void>>(Promise.resolve());
  const persistBase = (edit: (content: string) => string) => {
    const path = lastBaseFileRef.current;
    if (!path) return;
    baseWriteChainRef.current = baseWriteChainRef.current.then(async () => {
      try {
        const content = await readTextFile(path);
        const updated = edit(content);
        if (updated !== content) await writeTextFile(path, updated);
      } catch (e) { console.error("Failed to persist board settings:", e); }
    });
  };
  const persistBaseKeys = (patch: Record<string, string | string[] | null>) =>
    persistBase((content) => updateBaseKeys(content, patch));
  const handleBaseGroupByChange = (v: string) => { setBaseGroupBy(v); persistBaseKeys({ groupBy: v || null }); };
  const handleBaseViewChange = (v: "table" | "cards") => { setBaseView(v); persistBaseKeys({ defaultView: v }); };
  const handleBaseCardSortChange = (v: string) => { setBaseCardSort(v); persistBaseKeys({ sortBy: v || null }); };
  const handleBaseCardSortDirChange = (d: "asc" | "desc") => { setBaseCardSortDir(d); persistBaseKeys({ sortDir: d === "desc" ? d : null }); };
  const handleBaseCardOrderChange = (order: string[]) => {
    setBaseCardOrder(order);
    const rels = order.filter((p) => vaultPath && p.startsWith(vaultPath + "/")).map((p) => relFolder(p));
    persistBaseKeys({ cardOrder: rels.length ? rels : null });
  };

  // Card dropped into another column: its grouping field takes that column's value
  // (the no-value column clears it). Open panes get the new text so an editor holding
  // the card doesn't save the old value back over it.
  const handleBaseMoveCard = async (path: string, field: string, value: string) => {
    const next = value === EMPTY_GROUP ? "" : value;
    const was = baseRecords.find((r) => r._path === path)?.[field];
    setBaseRecords((prev) => prev.map((r) => (r._path === path ? { ...r, [field]: next } : r)));
    try {
      for (const h of paneHandlesRef.current.values()) await h.flushSave();
      const content = await readTextFile(path);
      const updated = setFmField(content, field, next);
      if (updated === content) return;
      await writeTextFile(path, updated);
      vaultFileContents.set(path, updated);
      for (const h of paneHandlesRef.current.values()) h.handleExternalChange(path, updated);
      // A card dropped into "done" is a change like a save: automations judge it too.
      automations.noteChanged(path);
      noteDatesEdited(path, updated);
    } catch (e) {
      console.error("Failed to move card:", e);
      showToast(t("Couldn't move the card"), "error");
      // Back to the column the file still says.
      setBaseRecords((prev) => prev.map((r) => (r._path === path ? { ...r, [field]: was } : r)));
    }
  };

  // "+ New card" in a column: a note in the board's folder, built like any new note
  // there (the folder's note template, else its template fields), with the grouping
  // field set to the column. Returns the new path, null if nothing was made.
  const handleCreateCard = async (title: string, field: string, value: string): Promise<string | null> => {
    const vault = vaultPathRef.current, cfg = activeBaseConfigRef.current;
    const name = sanitizeFileName(title);
    if (!vault || !cfg || !name) return null;
    // An "include" folder filter that leaves the board's own folder out would hide
    // the card: it goes into the first folder the filter shows.
    const root = resolveVaultPath(vault, cfg.folder);
    const shown = cfg.folderFilterMode === "exclude" ? [] : (cfg.folderFilter ?? []);
    const dir = shown.length && !shown.includes("") ? resolveVaultPath(root, shown[0]) : root;
    // The folder is the board file's text: a card goes only into a folder of the vault.
    if (!insideVault(vault, dir)) { showToast(t("Couldn't create the card"), "error"); return null; }
    try {
      const path = await uniquePath(`${dir}/${ensureNoteExtension(name)}`);
      let { content } = await newNoteBody(relFolder(dir));
      const v = value === EMPTY_GROUP ? "" : value;
      // The no-value column clears a template default, but adds no empty field.
      if (field && (v || getFmFieldRaw(content, field) !== undefined)) content = setFmField(content, field, v);
      await writeTextFile(path, content);
      await loadBoardRecords(cfg.folder);
      void loadFiles(vault);
      return path;
    } catch (e) {
      console.error("Failed to create a card:", e);
      showToast(t("Couldn't create the card"), "error");
      return null;
    }
  };

  // A card's right-click menu.
  const handleCardAction = (action: CardAction, path: string) => {
    if (action === "tab") {
      setActiveImagePath(null);
      setActiveHabits(null);
      setActiveNode(null);
      leaveBase();
      openNoteInActivePane(path);
    } else if (action === "reveal" || action === "rename") {
      // The row has to be on screen: sidebar shown, search cleared, folders open.
      setSidebarVisible(true);
      if (searchQuery) handleSearch("");
      flashSidebarItem(path);
      if (action === "rename") {
        const name = path.split("/").pop() ?? "";
        const initial = name.replace(/\.md$/, "");
        setRenameTarget({ path, oldName: name, initial });
        setRenameValue(initial);
      }
    } else {
      void deleteFile(path);
    }
  };

  useEffect(() => {
    const path = pendingBaseRestore;
    if (!vaultPath || !path) return;
    setPendingBaseRestore(null);
    void stat(path).then(
      () => openBase({ name: path.split("/").pop() ?? path, path, isDirectory: false }),
      () => { /* board deleted since — nothing to reopen */ },
    );
  }, [vaultPath, pendingBaseRestore]);

  // Opening a card in the card pane. `toggle`: the same card again → back to the full
  // board (a click, Space). `focus`: its editor takes the keyboard (a click, Enter) —
  // not while arrows walk the board and the open card follows them.
  const cardFocusRef = useRef(true);
  const openBaseFile = (mdPath: string, how: { toggle?: boolean; focus?: boolean } = {}) => {
    const { toggle = true, focus = true } = how;
    if (cardPathRef.current === mdPath) {
      if (toggle) closeCard();
      else if (focus) paneHandlesRef.current.get(CARD_PANE)?.focus();
      return;
    }
    cardFocusRef.current = focus;
    cardPathRef.current = mdPath;
    setCardPath(mdPath);
    setActiveFile(mdPath);
  };

  // The card's editor is the active pane on a press in it — not on the focus alone (a click
  // on the board's card): inserts find it anyway (insertPaneId), and notes opened from it go
  // to the pane under the board, the board closed (notePaneId).
  const activateCardPane = () => {
    keysPaneRef.current = CARD_PANE;
    if (activePaneIdRef.current === CARD_PANE) return;
    preCardPaneRef.current = activePaneIdRef.current;
    activePaneIdRef.current = CARD_PANE;
    setActivePaneId(CARD_PANE);
    setActiveFile(cardPathRef.current);
    setCharCount(paneHandlesRef.current.get(CARD_PANE)?.getCharCount() ?? 0);
  };

  const closeCard = () => {
    if (!cardPathRef.current) return;
    cardPathRef.current = null;
    setCardPath(null);
    if (activePaneIdRef.current === CARD_PANE) {
      const back = activeLayoutPaneId();
      activePaneIdRef.current = back;
      setActivePaneId(back);
    }
    if (activeBaseConfigRef.current) setActiveFile(lastBaseFileRef.current);
    // The pane unmounts right away; refresh the open markers once it's gone.
    setTimeout(refreshOpenPaths, 0);
  };

  // Leave board mode. The ref is updated now, not by the effect: callers go on to
  // getActivePane() in the same tick and must not land in the closing card pane.
  const leaveBase = () => {
    closeCard();
    const wasOpen = activeBaseConfigRef.current !== null;
    activeBaseConfigRef.current = null;
    setActiveBaseConfig(null);
    if (wasOpen) triggerSaveSession();
  };

  /** The layout pane for the active one: a kanban card's pane stands for the pane under its
   *  board (insertTarget.ts). */
  const activeLayoutPaneId = () => layoutPaneFor(activePaneIdRef.current, CARD_PANE, preCardPaneRef.current, getLeafIds(layoutTreeRef.current));
  /** The pane a note opens in — ⌘O, ⌘N, ⇧⌘T, a sidebar ⌘-click, an alarm's Open…: the
   *  active one. A kanban card's pane (made active by a press in it) is outside the layout:
   *  a note opened there sat beside the board and went with it, a split had no leaf to go
   *  beside. So the board closes first, as openFile does, and the pane under it takes it —
   *  whatever pane is active: a note already open under the board fired no file change
   *  (that's what leaves it otherwise), and ⌘O to it left the board up. */
  const notePaneId = (): string => {
    if (activeBaseConfigRef.current || activePaneIdRef.current === CARD_PANE) leaveBase();
    return activePaneIdRef.current;
  };

  // Mounted card pane: load the card (the effect runs after the pane's ref is set).
  useEffect(() => {
    if (!cardPath) return;
    const h = paneHandlesRef.current.get(CARD_PANE);
    if (h && h.getActiveFile() !== cardPath) void h.switchFile(cardPath, undefined, cardFocusRef.current);
  }, [cardPath]);

  // Folder filter changed in the BaseView popover: reflect in memory immediately
  // and persist back to the .base file (the source of truth for this base).
  const handleFolderFilterChange = (mode: "include" | "exclude", folders: string[]) => {
    setActiveBaseConfig((prev) =>
      prev ? { ...prev, folderFilterMode: mode, folderFilter: folders } : prev
    );
    persistBase((content) => updateBaseFolderFilter(content, mode, folders));
  };

  /** Puts items in the system Trash, asking first unless `confirmed`; what brings them
   *  back (null when too much to keep). `quiet`: no notice — the caller says it (and a
   *  Trash that refused throws a TrashRefused, with what went and what brings it back). */
  const deleteMultiple = async (picked: string[], opts: { confirmed?: boolean; quiet?: boolean } = {}): Promise<(() => Promise<void>) | null> => {
    // A folder with rows inside it picked too (a ⇧-click range): the folder takes them.
    const paths = outermostPaths(picked);
    if (paths.length === 0) return null;
    // Said the way the system says it: where it goes, that it comes back, and buttons
    // that name the action — not "Yes" / "No".
    const trash = isMac ? t("Trash") : t("Recycle Bin");
    const name = paths[0].split("/").pop()?.replace(/\.(md|base|habits|node)$/, "") ?? "";
    const isFolder = paths.length === 1 && files.some(function walk(f): boolean { return f.path === paths[0] ? f.isDirectory : (f.children ?? []).some(walk); });
    const confirmed = opts.confirmed || await ask(
      isMac ? t("You can put it back from the Trash.") : t("You can put it back from the Recycle Bin."),
      {
        title: paths.length > 1
          ? tp("Move {n} item to the {trash}?|Move {n} items to the {trash}?", paths.length, { trash })
          : isFolder ? t("Move the folder “{name}” and everything in it to the {trash}?", { name, trash })
          : t("Move “{name}” to the {trash}?", { name, trash }),
        kind: "warning",
        okLabel: isMac ? t("Move to Trash") : t("Move to Recycle Bin"),
        cancelLabel: t("Cancel"),
      },
    );
    if (!confirmed) return null;
    // Typing still waiting for its autosave goes in first: it belongs to what's kept in
    // the Trash and to what Undo writes back.
    for (const h of paneHandlesRef.current.values()) await h.flushSave();
    // Read before it goes, for the toast's Undo (deleteUndo.ts) — null when too much.
    const backup = await collectForUndo(paths, {
      stat: async (p) => { const s = await stat(p); return { isDirectory: s.isDirectory, size: Number(s.size) }; },
      readDir: async (p) => (await readDir(p)).map((e) => ({ name: e.name, isDirectory: e.isDirectory })),
      readFile,
    });
    const activeBefore = paneHandlesRef.current.get(activePaneIdRef.current)?.getActiveFile() ?? null;
    // Item by item: a Trash that refuses some of them gives back only what went.
    const marksOf = new Map(paths.map((p) => [p, vaultPathRef.current ? pdfMarksRestoreOps(vaultPathRef.current, [p]) : []]));
    // The notes' dates too: the scan after the delete drops them from the journal.
    const datesBack = noteDatesBackup(paths);
    // An automation canvas, a tracker or a picture/PDF on screen (not pane tabs) stays when
    // something else goes — an automation's Trash, run from that canvas, closed it. Taken
    // first: dropping the deleted tabs below, the panes re-fire their notes as active.
    const view = [activeNode?.path, activeHabits?.path, activeImagePathRef.current].find((v) => v && v === activeFileRef.current);

    // Folds and caret spots of what goes, for the toast's Undo (forgetFolds/forgetCarets).
    let statesBack = () => {};
    // One batch trash call: N parallel invokes of a sync command serialize on the
    // main thread and freeze the UI (files vanish one by one).
    // Refused (a locked file, Finder automation denied, a volume without a Trash), it
    // can stop halfway: only what really went is closed below — not "moved", with Undo.
    let gone = paths;
    let failed: { error: unknown } | null = null;
    try {
      try { await invoke("trash_paths", { paths }); }
      catch (e) {
        failed = { error: e };
        const left = await Promise.all(paths.map(pathExists));
        gone = paths.filter((_, i) => !left[i]);
      }
      dropFromNavHistory(gone);
      const closedBefore = closedTabsRef.current;
      const closedGone = closedBefore.filter((e) => gone.some((d) => isAtOrUnder(e.path, d)));
      closedTabsRef.current = closedBefore.filter((e) => !closedGone.includes(e));
      // A note made or renamed at a deleted note's path later took its folds and caret.
      const foldsBack = forgetFolds(gone), caretsBack = forgetCarets(gone);
      // ⇧⌘T offers the deleted notes closed before it again, in the order they were
      // closed; what was closed or reopened since stays as it is.
      const closedBack = () => {
        const now = closedTabsRef.current;
        const back = closedBefore.filter((e) => now.includes(e) || (closedGone.includes(e) && !now.some((n) => n.path === e.path)));
        closedTabsRef.current = [...back, ...now.filter((e) => !back.includes(e))].slice(-20);
      };
      statesBack = () => { foldsBack(); caretsBack(); closedBack(); };
      automationsRef.current?.notePathsDeleted(gone);
      pdfMarksDeleted(gone);
      // Suppress auto-collapse inside handlePaneActiveFileChange during deletion;
      // we explicitly collapse only panes that lost ALL their tabs.
      isDeletingFileRef.current = true;
      try {
        for (const path of gone) {
          for (const handle of Array.from(paneHandlesRef.current.values())) handle.clearIfActive(path);
        }
        for (const [paneId, handle] of Array.from(paneHandlesRef.current.entries())) {
          if (handle.getTabs().length === 0 && getLeafIds(layoutTreeRef.current).length > 1) {
            removePaneFromLayout(paneId);
          }
        }
      } finally {
        isDeletingFileRef.current = false;
      }
    } catch (e) {
      console.error("Trash failed:", e);
    }
    const keptView = view && !gone.some((p) => isAtOrUnder(view, p)) ? view : null;
    // A picture or PDF on screen that goes with them: the toast's Undo shows it again.
    const previewGone = view && view === activeImagePathRef.current && !keptView ? view : null;
    // So does the PDF beside the notes (it, or a folder above it).
    const dockBefore = dockedPdfRef.current;
    const dockGone = dockAfterDelete(dockBefore, gone) === null ? dockBefore : null;
    if (dockGone) { dockedPdfRef.current = null; setDockedPdf(null); }

    // Re-sync the global active file from whichever pane is active now. The collapse
    // above may have switched the active pane to a survivor; read its current file
    // (a synchronously-updated ref inside EditorPane) instead of the App-level
    // activeFileRef, which is updated via useEffect and is still stale here — using
    // it would blank the editor to the empty state even though a surviving pane
    // still has a file open.
    const base = lastBaseFileRef.current;
    const baseGone = !!base && gone.some((p) => base === p || base.startsWith(p + "/"));
    if (keptView) {
      if (baseGone) leaveBase();
      // Batched with the panes' re-fires above, this one wins. The active pane's tab after
      // a deleted active one loads later: that re-fire is held off (handlePaneActiveFileChange).
      // Read from the pane active now (a collapse above may have switched to a survivor,
      // which loads nothing): until its load lands, it still has the deleted note.
      setActiveFile(keptView);
      const activeHandle = paneHandlesRef.current.get(activePaneIdRef.current);
      const shown = activeHandle?.getActiveFile() ?? null;
      const loading = !!shown && gone.some((p) => isAtOrUnder(shown, p)) && !!activeHandle?.getTabs().length;
      holdViewRef.current = loading ? { view: keptView, until: Date.now() + 2000 } : null;
    } else if (activeBaseConfigRef.current && !baseGone) {
      setActiveFile(cardPathRef.current ?? base);
    } else {
      if (baseGone) leaveBase();
      const activeHandle = paneHandlesRef.current.get(activePaneIdRef.current);
      const survivingActiveFile = activeHandle?.getActiveFile() ?? null;
      setActiveFile(survivingActiveFile);
      if (!survivingActiveFile) leaveBase();
    }

    setSelectedPaths(new Set());
    setLastSelectedPath(null);
    // A cut item that went isn't offered for "Paste here" any more (it raised "Move failed").
    setClipboard((c) => (c && gone.some((p) => isAtOrUnder(c.path, p)) ? null : c));
    const metaBack = await dropItemMeta(gone);
    if (vaultPathRef.current) await loadFiles(vaultPathRef.current);

    // What did go has its Undo even when the rest was refused: its colours and marks are
    // off already, and only this Undo puts them back with it.
    const undoable = backup && gone.length ? backupUnder(backup, gone) : null;
    const marksBack = gone.flatMap((p) => marksOf.get(p) ?? []);
    const restore = undoable ? () => undoDelete(gone, undoable, activeBefore, marksBack, metaBack, previewGone, statesBack, datesBack, dockGone) : null;
    const undo = restore ? { label: t("Undo"), run: () => void restore() } : undefined;
    if (failed && gone.length < paths.length) {
      const error = String(failed.error);
      if (opts.quiet) throw new TrashRefused(error, gone, restore);
      showToast(paths.length === 1
        ? t("Couldn't move “{name}” to the {trash}: {error}", { name, trash, error })
        : tp("Couldn't move {n} item to the {trash}: {error}|Couldn't move {n} items to the {trash}: {error}", paths.length - gone.length, { trash, error }), "error", undo ? 8000 : undefined, undo);
      return restore;
    }
    const said = paths.length === 1
      ? t("“{name}” moved to the {trash}", { name, trash })
      : tp("{n} item moved to the {trash}|{n} items moved to the {trash}", paths.length, { trash });
    if (!opts.quiet) showToast(said, "info", backup ? 8000 : undefined, undo);
    return restore;
  };

  /** The toast's Undo: the deleted items written back from what was read before, their
   *  PDFs' marks, colours and icons and their notes' dates too. */
  const undoDelete = async (paths: string[], backup: UndoBackup, activeBefore: string | null, pdfMarks: PdfMarksOp[], meta: ItemMeta, preview: string | null = null, statesBack: () => void = () => {}, dates: NoteDatesBackup | null = null, dock: string | null = null) => {
    // What it does write back: a note made at a path meanwhile is left alone, its dates too.
    const written = new Set<string>();
    try {
      await restoreBackup(backup, {
        exists: pathExists,
        mkdir: (p) => mkdir(p, { recursive: true }),
        writeTextFile: (p, d) => writeTextFile(p, d).then(() => { written.add(p); }),
        writeFile: (p, d) => writeFile(p, d).then(() => { written.add(p); }),
      });
    } catch (e) {
      // A folder made on a Mac ("Work ", "aux") is made anew here: on Windows that's refused.
      showToast(t("Couldn't bring it back: {error} — it's in the Trash", { error: vaultErrorText(e) }), "error");
      return;
    }
    for (const op of pdfMarks) pdfMarksDo(op);
    statesBack();
    noteDatesRestore(dates, written);
    await putItemMeta(meta);
    if (vaultPathRef.current) await loadFiles(vaultPathRef.current);
    // The note that was open goes back on screen.
    if (activeBefore && paths.some((p) => activeBefore === p || activeBefore.startsWith(p + "/"))) {
      // Awaited when a preview comes back too: the note's load makes it the active file,
      // which would close the preview opened over it. Not focused then, as a click on the
      // preview's row doesn't focus the note: its focus raced the render hiding the panes,
      // and WebKit kept it on the hidden editor — the reader didn't take the keys, and
      // typing went into the note.
      const loading = getActivePane()?.switchFile(activeBefore, undefined, !preview);
      if (preview) await loading;
    }
    // The PDF that was beside the notes, unless another took its place meanwhile — docked,
    // or over the whole area (dockRestorable).
    if (dock && dockRestorable(dockedPdfRef.current, activeImagePathRef.current, isPdfFile)) {
      dockedPdfRef.current = dock;
      setDockedPdf(dock);
    }
    // ...and the picture or PDF that was over it, as a click on its row opens it (its
    // marks are back already, so the reader opens where it was).
    if (preview) openPreview(preview);
  };

  // ── Sidebar menu: copy a link, show in Finder, duplicate ──
  const revealLabel = isMac ? t("Show in Finder") : t("Show in Explorer");
  const revealInFolder = async (path: string) => {
    // Rust checks the path is in the vault (or a templates folder picked with Browse):
    // the opener plugin's own reveal took any path.
    try { await invoke("vault_reveal", { path }); }
    catch (e) { showToast(t("Couldn't show it: {error}", { error: String(e) }), "error"); }
  };
  /** What `[[…]]` calls a note: its name — its vault path when another note has the same name. */
  const noteLinkTarget = (path: string) => {
    const name = (path.split("/").pop() ?? "").replace(/\.md$/i, "");
    const twins = allNotePaths.filter((p) => (p.split("/").pop() ?? "").replace(/\.md$/i, "") === name).length;
    const rel = vaultPathRef.current && path.startsWith(vaultPathRef.current + "/") ? path.slice(vaultPathRef.current.length + 1) : path;
    return twins > 1 ? rel.replace(/\.md$/i, "") : name;
  };
  const copyNoteLink = async (path: string) => {
    const name = noteLinkTarget(path);
    if (unlinkableName(name)) { showToast(t("A link to “{name}” can't work — take # ^ [ ] out of its name", { name }), "error"); return; }
    const link = `[[${name}]]`;
    try { await navigator.clipboard.writeText(link); showToast(t("Copied {link}", { link }), "info"); }
    catch { showToast(t("Couldn't copy the link"), "error"); }
  };
  /** A copy beside the file — "Name copy", or "Name copy 1"… when that's taken; a note
   *  copy opens, as Obsidian's "Make a copy" does. */
  const duplicateFile = async (path: string) => {
    const dir = path.slice(0, path.lastIndexOf("/"));
    const file = path.slice(dir.length + 1);
    const dot = file.lastIndexOf(".");
    const base = dot > 0 ? file.slice(0, dot) : file;
    const ext = dot > 0 ? file.slice(dot) : "";
    try {
      // Typing still waiting for its autosave goes into the copy too (rename, move and
      // delete land it first as well): the copy is of the note as it's on screen.
      for (const h of paneHandlesRef.current.values()) await h.flushSave();
      const target = await uniquePath(`${dir}/${t("{name} copy", { name: base })}${ext}`);
      await writeFile(target, await readFile(path));
      // A PDF's copy gets the original's marks as its own: with none, it took the original's
      // by their shared fingerprint once the original was renamed outside the app.
      if (isPdfFile(target)) pdfMarksCopied(path, target);
      if (vaultPathRef.current) await loadFiles(vaultPathRef.current);
      flashSidebarItem(target);
      if (/\.md$/i.test(target)) void paneHandlesRef.current.get(notePaneId())?.switchFile(target);
    } catch (e) {
      showToast(t("Couldn't duplicate: {error}", { error: vaultErrorText(e) }), "error");
    }
  };

  const deleteFile = (path: string) => { void deleteMultiple([path]); };

  /** Another vault opened: what pointed into the one left goes — its tabs (the backend
   *  refuses their saves now, so an edit in one was lost), back/forward, ⇧⌘T, a cut item,
   *  the selection, the open folders. The layout starts over as one fresh pane, as at a
   *  first start; the session saved next is the new vault's. */
  const leaveVaultState = () => {
    for (const old of getLeafIds(layoutTreeRef.current)) paneHandlesRef.current.delete(old);
    const id = `pane-${paneIdCounter.current++}`;
    const leaf: LayoutNode = { type: "leaf", id, paneId: id, size: 1 };
    layoutTreeRef.current = leaf;
    setLayoutTree(leaf);
    activePaneIdRef.current = id;
    setActivePaneId(id);
    pendingPaneFileRef.current.clear();
    navHistoryRef.current.clear();
    closedTabsRef.current = [];
    lastPanePathRef.current.clear();
    holdViewRef.current = null;
    setClipboard(null);
    setSelectedPaths(new Set());
    setLastSelectedPath(null);
    setExpandedFolders({});
    preSearchFoldersRef.current = null;
    setActiveImagePath(null);
    dockedPdfRef.current = null;
    setDockedPdf(null);
    setActiveHabits(null);
    setActiveNode(null);
    triggerSaveSession();
  };

  const openVault = async () => {
    // Picked in the backend's own dialog: that is what makes the folder trusted as a
    // vault — page code can't point the write confinement anywhere else.
    // It also switches the backend to the folder picked: the PDF marks still pending go
    // into this vault's file first, while it takes writes — the reader's newest spot too,
    // and the dates journal's pending write.
    window.dispatchEvent(new Event("voidless:flush"));
    // ...and so does typing still inside the autosave delay, as on quit.
    for (const h of paneHandlesRef.current.values()) await h.flushSave().catch(() => {});
    // A read that hangs (flushBeforeLeaving) doesn't keep the folder picker from opening.
    await settleWithin(Promise.all([flushPdfMarks(), flushNoteDates()]), 2000);
    let path: string | null;
    try { path = await invoke<string | null>("pick_vault"); }
    catch (e) { showToast(t("Could not open the folder: {error}", { error: String(e) }), "error"); return; }
    if (!path) return;
    if (path !== vaultPath) leaveVaultState();
    setVaultPath(path);
    setActiveFile(null);
    leaveBase();
    setSearchQuery("");
    setSearchResults(null);
    await saveVaultPath(path);
    await loadFiles(path);
    await takeVaultMeta(path);
  };

  const saveVaultPath = async (path: string) => {
    try {
      const store = await load(STORE_FILE);
      await store.set("vaultPath", path);
      await store.save();
    } catch (e) { console.error("Failed to save vault path:", e); }
  };

  const saveFileTemplates = async (next: FileTemplate[]) => {
    setFileTemplates(next);
    folderYamlCfgRef.current = { ...folderYamlCfgRef.current, templates: next };
    try {
      const store = await load(STORE_FILE);
      await store.set("fileTemplates", next);
      await store.save();
    } catch (e) { console.error("Failed to save templates:", e); }
  };

  const relFolder = (absPath: string) =>
    !vaultPath || absPath === vaultPath ? "" : absPath.slice(vaultPath.length + 1);

  // The open board's folder (vault-relative) and the fields its template defines: worked
  // out when the board, the vault or the templates change, not on every render of App.
  const boardFolderRel = React.useMemo(
    () => (activeBaseConfig && vaultPath ? relFolder(resolveVaultPath(vaultPath, activeBaseConfig.folder)) : ""),
    [activeBaseConfig, vaultPath], // relFolder reads only vaultPath
  );
  const boardTemplateFields = React.useMemo(() => fieldsForFolder(boardFolderRel, fileTemplates), [boardFolderRel, fileTemplates]);

  // Folder YAML config (File Template scope + folder→note-template map) is keyed by
  // vault-relative folder too. Mirrored in a ref so a batch of moves sees each
  // other's remaps instead of the render's stale state.
  type FolderYamlCfg = { templates: FileTemplate[]; map: Record<string, string> };
  const folderYamlCfgRef = useRef<FolderYamlCfg>({ templates: fileTemplates, map: folderTemplateMap });
  folderYamlCfgRef.current = { templates: fileTemplates, map: folderTemplateMap };

  const remapFolderYamlCfg = (oldPath: string, newPath: string): FolderYamlCfg => {
    const cfg = folderYamlCfgRef.current;
    const oldRel = relFolder(oldPath), newRel = relFolder(newPath);
    if (!oldRel || oldRel === newRel) return cfg;
    const templates = remapTemplateFolders(cfg.templates, oldRel, newRel);
    // Rows in any spelling the lookup (mappedTemplateFor) takes: "projects" left behind
    // took the template's keys out of every moved note.
    const map = remapFolderTemplateMap(cfg.map, oldRel, newRel);
    const mapChanged = map !== cfg.map;
    if (templates === cfg.templates && !mapChanged) return cfg;
    const next = { templates, map: mapChanged ? map : cfg.map };
    folderYamlCfgRef.current = next;
    if (templates !== cfg.templates) void saveFileTemplates(templates);
    if (mapChanged) void handleFolderTemplateMapChange(map);
    return next;
  };

  // A moved note takes on the destination folder's YAML (see folderYaml.ts); for a
  // moved folder, every note inside. `before`/`after` = the folder config either side
  // of the move, so a folder whose marks moved with it doesn't change its notes.
  const conformMovedYaml = async (oldRoot: string, newRoot: string, before: FolderYamlCfg, after: FolderYamlCfg) => {
    const mappedCache = new Map<string, TemplateField[] | null>();
    const mappedFields = async (name: string | undefined): Promise<TemplateField[] | null> => {
      if (!name || !templatesDir) return null;
      if (!mappedCache.has(name)) {
        let fields: TemplateField[] | null = null;
        try {
          const { content } = extractFileName(await readTextFile(`${templatesDir}/${name}.md`));
          fields = parseFmFields(content).fields;
        } catch { /* template file gone — the folder has no mapped YAML */ }
        mappedCache.set(name, fields);
      }
      return mappedCache.get(name)!;
    };
    const fieldsFor = async (absDir: string, cfg: FolderYamlCfg) => {
      const rel = relFolder(absDir);
      return folderYamlFields(rel, cfg.templates, await mappedFields(mappedTemplateFor(cfg.map, rel)));
    };

    const mdFiles: { oldPath: string; newPath: string }[] = [];
    const collect = async (dir: string) => {
      let entries;
      try { entries = await readDir(dir); } catch { return; }
      for (const e of entries) {
        const full = `${dir}/${e.name}`;
        if (e.isDirectory) {
          if (e.name === "node_modules" || e.name.startsWith(".")) continue;
          await collect(full);
        } else if (e.name.toLowerCase().endsWith(".md")) {
          mdFiles.push({ oldPath: oldRoot + full.slice(newRoot.length), newPath: full });
        }
      }
    };
    if (newRoot.toLowerCase().endsWith(".md")) mdFiles.push({ oldPath: oldRoot, newPath: newRoot });
    else await collect(newRoot);

    const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
    for (const { oldPath, newPath } of mdFiles) {
      try {
        const from = await fieldsFor(dirOf(oldPath), before);
        const to = await fieldsFor(dirOf(newPath), after);
        if (sameYamlFields(from, to)) continue;
        const content = await readTextFile(newPath);
        const next = conformFrontmatter(content, from, to);
        if (next === content) continue;
        await writeTextFile(newPath, next);
        for (const h of paneHandlesRef.current.values()) h.handleExternalChange(newPath, next);
      } catch (e) {
        console.error("conformMovedYaml failed for", newPath, e);
      }
    }
  };

  // Colours/icons are keyed by path, so a move or rename orphans them — the item and
  // (for a folder) everything inside it would silently lose its colour. Re-key both maps.
  const remapItemMeta = async (oldPath: string, newPath: string) => {
    if (oldPath === newPath) return;
    remapFolderYamlCfg(oldPath, newPath);
    // Saved folds and caret spots too — an open tab moves its own (retargetTab), a closed
    // note's and everything inside a moved folder were left under the old path (it
    // reopened at its end and left ⌘O's Recent).
    retargetFolds(oldPath, newPath);
    retargetCaret(oldPath, newPath);
    try {
      const store = await load(STORE_FILE);
      const colors = await store.get<Record<string, string>>("itemColors") ?? {};
      const icons = await store.get<Record<string, string>>("itemIcons") ?? {};
      const nextColors = remapPathKeys(colors, oldPath, newPath);
      const nextIcons = remapPathKeys(icons, oldPath, newPath);
      if (!nextColors.changed && !nextIcons.changed) return;
      if (nextColors.changed) { await store.set("itemColors", nextColors.next); setItemColors(nextColors.next); }
      if (nextIcons.changed) { await store.set("itemIcons", nextIcons.next); setItemIcons(nextIcons.next); }
      await store.save();
      if (vaultPath) await writeVaultMeta(vaultPath, nextColors.next, nextIcons.next);
    } catch (e) { console.error("Failed to remap item meta:", e); }
  };

  // Deleted items' colours and icons leave with them (a new item at the same path took
  // them over); what went comes back with the toast's Undo.
  type ItemMeta = { colors: PathMap; icons: PathMap };
  const dropItemMeta = async (paths: string[]): Promise<ItemMeta> => {
    try {
      const store = await load(STORE_FILE);
      const colors = dropPathKeys(await store.get<PathMap>("itemColors") ?? {}, paths);
      const icons = dropPathKeys(await store.get<PathMap>("itemIcons") ?? {}, paths);
      const back = { colors: colors.dropped, icons: icons.dropped };
      if (!Object.keys(back.colors).length && !Object.keys(back.icons).length) return back;
      await store.set("itemColors", colors.next); setItemColors(colors.next);
      await store.set("itemIcons", icons.next); setItemIcons(icons.next);
      await store.save();
      if (vaultPathRef.current) await writeVaultMeta(vaultPathRef.current, colors.next, icons.next);
      return back;
    } catch (e) { console.error("Failed to drop item meta:", e); return { colors: {}, icons: {} }; }
  };
  const putItemMeta = async (meta: ItemMeta) => {
    if (!Object.keys(meta.colors).length && !Object.keys(meta.icons).length) return;
    try {
      const store = await load(STORE_FILE);
      const colors = { ...(await store.get<PathMap>("itemColors") ?? {}), ...meta.colors };
      const icons = { ...(await store.get<PathMap>("itemIcons") ?? {}), ...meta.icons };
      await store.set("itemColors", colors); setItemColors(colors);
      await store.set("itemIcons", icons); setItemIcons(icons);
      await store.save();
      if (vaultPathRef.current) await writeVaultMeta(vaultPathRef.current, colors, icons);
    } catch (e) { console.error("Failed to restore item meta:", e); }
  };

  const saveItemColor = async (path: string, color: string | null) => {
    setItemColors((prev) => {
      const next = { ...prev };
      if (color) next[path] = color; else delete next[path];
      return next;
    });
    try {
      const store = await load(STORE_FILE);
      const current = await store.get<Record<string, string>>("itemColors") || {};
      const updated = { ...current };
      if (color) updated[path] = color; else delete updated[path];
      await store.set("itemColors", updated);
      await store.save();
      if (vaultPath) {
        const icons = await store.get<Record<string, string>>("itemIcons") ?? {};
        await writeVaultMeta(vaultPath, updated, icons);
      }
    } catch (e) { console.error("Failed to save color:", e); }
  };

  const saveItemIcon = async (path: string, icon: string | null) => {
    setItemIcons((prev) => {
      const next = { ...prev };
      if (icon) next[path] = icon; else delete next[path];
      return next;
    });
    try {
      const store = await load(STORE_FILE);
      const current = await store.get<Record<string, string>>("itemIcons") || {};
      const updated = { ...current };
      if (icon) updated[path] = icon; else delete updated[path];
      await store.set("itemIcons", updated);
      await store.save();
      if (vaultPath) {
        const colors = await store.get<Record<string, string>>("itemColors") ?? {};
        await writeVaultMeta(vaultPath, colors, updated);
      }
    } catch (e) { console.error("Failed to save icon:", e); }
  };

  // Every .base file in the (loaded) tree.
  const boardFilesIn = (items: VaultFile[]): string[] =>
    items.flatMap((f) => (f.isDirectory ? boardFilesIn(f.children ?? []) : f.name.endsWith(".base") ? [f.path] : []));

  // Boards point at a folder and at notes by path (.base `folder`, `cardOrder`): after a
  // rename or move every board is re-pointed, and the open one follows its own file too.
  // `boards` = where the .base files are now.
  const remapBoardsAfterMove = async (from: string, to: string, boards: string[]) => {
    if (!vaultPath) return;
    for (const path of boards) {
      try {
        const content = await readTextFile(path);
        const next = remapBaseAfterMove(content, vaultPath, from, to);
        if (next !== content) await writeTextFile(path, next);
      } catch (e) { console.error(`Board update after a move failed for ${path}:`, e); }
    }
    const open = lastBaseFileRef.current;
    if (!open || !activeBaseConfigRef.current) return;
    const openNow = movedPath(open, from, to);
    lastBaseFileRef.current = openNow;
    setBaseCardOrder((prev) => prev.map((p) => movedPath(p, from, to)));
    if (openNow !== open && !cardPathRef.current) setActiveFile(openNow);
    try {
      const cfg = parseBase(await readTextFile(openNow));
      activeBaseConfigRef.current = cfg;
      setActiveBaseConfig(cfg);
      await loadBoardRecords(cfg.folder);
    } catch (e) { console.error("Failed to reload the board after a move:", e); }
    if (openNow !== open) triggerSaveSession();
  };

  /** Every file in the tree, folders opened up. */
  const filePathsIn = (items: VaultFile[]): string[] =>
    items.flatMap((f) => (f.isDirectory ? filePathsIn(f.children ?? []) : [f.path]));
  /** Whether the tree holds `path` as a folder. */
  const isFolderIn = (items: VaultFile[], path: string): boolean =>
    items.some((f) => f.isDirectory && (f.path === path || (path.startsWith(`${f.path}/`) && isFolderIn(f.children ?? [], path))));

  /** After `from` became `to`: every note whose links pointed at what moved (or that
   *  moved itself and so lost a namesake by folder) is rewritten to point at it again —
   *  on disk, and in a pane that shows it. `pathsBefore`: every file before the move.
   *  Returns how many notes changed. */
  const rewriteLinksAfterMove = async (from: string, to: string, pathsBefore: string[]): Promise<number> => {
    if (!vaultPath) return 0;
    const move = { from, to };
    const rewrite = linkRewriter(move, pathsBefore, vaultPath);
    let changed = 0;
    for (const notePath of pathsBefore) {
      if (!/\.md$/i.test(notePath)) continue;
      // The vault scan's copy (saves keep it current; followMove has put what moved under
      // its new path) rules out notes whose links the move doesn't touch — the same
      // rewrite, in memory. Read from disk, every note with a [[link]] was read once per
      // moved file: 10 notes moved in an 800-note vault were 9,657 reads, half a minute
      // with nothing on screen. The trade-off: a link to what moved that a sync brought
      // into a note in the second or so before the watcher's rescan read it isn't seen,
      // and stays pointing at the old name.
      const nowAt = pathAfterMove(notePath, move);
      const cached = vaultFileContents.get(nowAt);
      if (cached !== undefined && rewrite(cached, notePath) === cached) continue;
      try {
        const content = await readTextFile(nowAt);
        const next = rewrite(content, notePath);
        if (next === content) continue;
        await writeTextFile(nowAt, next);
        vaultFileContents.set(nowAt, next);
        for (const h of paneHandlesRef.current.values()) h.handleExternalChange(nowAt, next);
        changed++;
      } catch (e) {
        console.error("rewriteLinksAfterMove failed for", nowAt, e);
      }
    }
    return changed;
  };

  // The field commits on Enter and when a click elsewhere takes the focus, as in Finder,
  // Explorer and VS Code (it stayed open, the name typed but not applied) — one at a
  // time: a click during the rename isn't a second one. Esc unmounts the field, and React
  // sends no onBlur for that.
  const renameBusyRef = useRef(false);
  const handleRename = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!renameTarget || !renameValue.trim() || !vaultPath || renameBusyRef.current) return;
    // Left as it was: nothing is renamed, as in Finder and Explorer. renamePath writes a
    // name its own way (sanitizeFileName), so "C# notes" or "What?.pdf" got renamed, its
    // links rewritten across the vault, by opening Rename and clicking away.
    if (renameValue === renameTarget.initial) { setRenameTarget(null); return; }
    renameBusyRef.current = true;
    const target = renameTarget.path;
    try {
      const done = await renamePath(target, renameValue);
      // Not a rename started meanwhile on another row (the click that blurred this one).
      if (done !== false) setRenameTarget((cur) => (cur?.path === target ? null : cur));
    } finally { renameBusyRef.current = false; }
  };

  /** Rename a file or folder in place; links, tabs and boards follow. The new path, null
   *  when nothing changed, false when it failed (the user was told). `quiet`: an
   *  automation's rename — a name that's taken is skipped, not asked about. */
  const renamePath = async (oldPath: string, typed: string, quiet = false): Promise<string | null | false> => {
    if (!vaultPath) return false;
    const lastSlash = oldPath.lastIndexOf("/");
    if (lastSlash === -1) return false;
    const parentDir = oldPath.substring(0, lastSlash);
    let newName = sanitizeFileName(typed);
    if (!newName) return null;
    // Kinds are for files: a folder named "Scans.pdf" or "Notes.md" takes the name typed
    // (it got the suffix back, and its bare name was a silent no-op).
    const isDir = filesRef.current.some(function walk(f): boolean { return f.path === oldPath ? f.isDirectory : (f.children ?? []).some(walk); });
    // The name as it is, left as it was: no rename — though the rules here would change a
    // name made outside the app ("C# tips", "Con", a folder "Books etc."), and Enter or a
    // click away renamed it.
    const oldName = oldPath.slice(lastSlash + 1);
    if (typed === oldName || (!isDir && typed === oldName.replace(/\.(md|base|habits|node)$/, ""))) return null;
    if (!isDir) {
      if (oldPath.endsWith(".md") && !newName.endsWith(".md")) newName += ".md";
      if (oldPath.endsWith(".base") && !newName.endsWith(".base")) newName += ".base";
      if (oldPath.endsWith(".habits") && !newName.endsWith(".habits")) newName += ".habits";
      if (oldPath.endsWith(".node") && !newName.endsWith(".node")) newName += ".node";
      // A PDF or a picture keeps its kind too: without it the file left the tree, which lists
      // only the kinds it opens. Another picture extension (.jpeg → .jpg) is taken as typed.
      const oldExt = oldPath.slice(oldPath.lastIndexOf("."));
      if ((isPdfFile(oldPath) && !isPdfFile(newName)) || (isImageFile(oldPath) && !isImageFile(newName))) newName += oldExt;
    }
    newName = nameOnDisk(newName);
    const newPath = `${parentDir}/${newName}`;
    if (oldPath === newPath) return null;
    // Refuse to rename onto an existing file — rename() overwrites it silently (data loss).
    // Case-only rename (Notes → notes): macOS/Windows FS is case-insensitive, so
    // pathExists(newPath) finds the file being renamed itself — not a conflict. Nor are
    // letters composed differently (an NFD "Café" from an old disk, typed NFC). On a
    // case-sensitive volume both names can be there, though: then the folder's own
    // listing has the other one under exactly the new name.
    const caseOnly = oldPath.normalize("NFC").toLowerCase() === newPath.normalize("NFC").toLowerCase();
    const taken = caseOnly
      ? (await readDir(parentDir).catch(() => [])).some((e) => e.name === newName)
      : await pathExists(newPath);
    if (taken) {
      if (!quiet) await ask(t("\"{name}\" already exists in this folder.", { name: newName }), { title: t("Rename"), kind: "error" });
      return false;
    }
    try {
      // Land pending autosaves under the old name first, as moveItems does — a save
      // still queued for oldPath would otherwise write a ghost copy after the rename.
      for (const h of paneHandlesRef.current.values()) await h.flushSave();
      // The tree as the last scan left it, not as this render saw it: an automation
      // renames several notes in a row through one callback, and a stale list skipped
      // the ones renamed before (their links to this note stayed dead).
      const pathsBefore = filePathsIn(filesRef.current);
      await rename(oldPath, newPath);
      followMove({ from: oldPath, to: newPath });
      for (const h of paneHandlesRef.current.values()) h.retargetTab(oldPath, newPath);
      retargetNavHistory(oldPath, newPath);
      // Links to it, [[Old name]] and block links alike, follow it — as Obsidian does.
      const relinked = await rewriteLinksAfterMove(oldPath, newPath, pathsBefore);
      if (relinked > 0) showToast(tp("Links updated in {n} note|Links updated in {n} notes", relinked), "info");
      await remapItemMeta(oldPath, newPath);
      await remapBoardsAfterMove(oldPath, newPath, boardFilesIn(filesRef.current).map((p) => movedPath(p, oldPath, newPath)));
      await loadFiles(vaultPath);
      return newPath;
    } catch (err) {
      if (quiet) console.error("Rename failed:", err);
      else await ask(t("Rename failed: {error}", { error: vaultErrorText(err) }), { title: t("Error"), kind: "error" });
      return false;
    }
  };

  const handleRenameKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); setRenameTarget(null); }
  };

  // A rename starts with the old name selected, not just sitting there behind the
  // caret: typing replaces it outright, and the name survives for Escape or for a
  // small edit. Keyed on the path, so re-renders while typing don't re-select.
  useEffect(() => {
    if (!renameTarget) return;
    const el = renameInputRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, [renameTarget?.path]);

  const handlePaste = async (targetDirPath: string) => {
    moveItem(clipboard?.path || "", targetDirPath);
    setClipboard(null);
  };

  /** The open file — or the open automation/tracker/picture/PDF, which aren't pane tabs —
   *  follows a rename or move of itself or of a folder holding it; PDF marks go along. */
  const followMove = (move: { from: string; to: string }) => {
    // ⇧⌘T reopens a closed tab by its new path: by the old one it said "File not found".
    closedTabsRef.current = closedTabsRef.current.map((e) => ({ ...e, path: pathAfterMove(e.path, move) }));
    const active = activeFileRef.current;
    if (active && pathAfterMove(active, move) !== active) setActiveFile(pathAfterMove(active, move));
    setActiveNode((n) => (n && pathAfterMove(n.path, move) !== n.path ? { ...n, path: pathAfterMove(n.path, move) } : n));
    nodeMovesRef.current = [...nodeMovesRef.current.slice(-49), move];
    automationsRef.current?.notePathMoved(move.from, move.to);
    setActiveHabits((h) => (h && pathAfterMove(h.path, move) !== h.path ? { ...h, path: pathAfterMove(h.path, move) } : h));
    // The notes the AI window's answers are about: renamed while one was open, Insert below
    // and Replace said "The note changed" and did nothing.
    aiMovesRef.current?.(move);
    // Before the reader hears of its new path: its marks are there, and it keeps the file
    // open rather than opening it anew (pdfMovedInApp). The preview takes the new path in
    // the same render as activeFile — it isn't closed as another file.
    pdfMarksMoved(move.from, move.to);
    setActiveImagePath((p) => (p && pathAfterMove(p, move) !== p ? pathAfterMove(p, move) : p));
    // The PDF beside the notes too — itself or a folder above it renamed or moved.
    const dock = dockedPdfRef.current;
    if (dock && pathAfterMove(dock, move) !== dock) {
      dockedPdfRef.current = pathAfterMove(dock, move);
      setDockedPdf(dockedPdfRef.current);
    }
    // An open folder stays open, its open subfolders too (they're keyed by path); a cut
    // item renamed or moved meanwhile is still the one "Paste here" moves.
    setExpandedFolders((prev) => remapPathKeys(prev, move.from, move.to).next);
    const pre = preSearchFoldersRef.current;
    if (pre) preSearchFoldersRef.current = { folders: remapPathKeys(pre.folders, move.from, move.to).next, active: pre.active && pathAfterMove(pre.active, move) };
    setClipboard((c) => (c && pathAfterMove(c.path, move) !== c.path ? { ...c, path: pathAfterMove(c.path, move) } : c));
    // Its text too, before the tree reloads: the sidebar filter runs on the new tree.
    moveVaultContents(move.from, move.to);
  };

  const moveItem = (sourcePath: string, targetDirPath: string) => moveItems([sourcePath], targetDirPath);

  const moveItems = async (sourcePaths: string[], targetDirPath: string): Promise<MovedNote[]> => {
    // A folder with rows inside it picked too (a ⇧-click range) carries them itself; one
    // can't go into itself or a folder inside it (rename(2): "Invalid argument") — left
    // where it is, as Finder and Explorer refuse that drop.
    const sources = outermostPaths(sourcePaths.filter(Boolean)).filter((p) => !isAtOrUnder(targetDirPath, p));
    const landed: MovedNote[] = [];
    if (sources.length === 0 || !vaultPath) return landed;
    // Land every pending autosave first: the link rewrite below reads and rewrites
    // the moved notes on disk, and an in-flight save would overwrite it right after.
    // Done once for the whole batch, not per file.
    for (const h of paneHandlesRef.current.values()) await h.flushSave();
    let moved = false;
    // The tree is only reloaded after the batch: follow the boards and the vault's
    // paths through each move.
    let boards = boardFilesIn(filesRef.current);
    let paths = filePathsIn(filesRef.current);
    let relinked = 0;
    const renamed: { from: string; to: string }[] = [];
    for (const sourcePath of sources) {
      const name = sourcePath.split("/").pop() || "";
      const dest = `${targetDirPath}/${name}`;
      // Same location → no-op. Case and letter composition don't make another place
      // on macOS/Windows: "Archive/x.md" into "archive" would become "x 1.md".
      if (sourcePath.normalize("NFC").toLowerCase() === dest.normalize("NFC").toLowerCase()) continue;
      try {
        // Never clobber a different file already at the destination: rename() overwrites
        // silently on macOS/Windows. uniquePath appends " 1"/" 2" Finder-style instead.
        const newPath = await uniquePath(dest, isFolderIn(filesRef.current, sourcePath));
        await rename(sourcePath, newPath);
        moved = true;
        if (newPath !== dest) renamed.push({ from: sourcePath, to: newPath });
        landed.push({ from: sourcePath, to: newPath });
        followMove({ from: sourcePath, to: newPath });
        // Re-point any open tabs (in every pane) so they follow the moved file/folder
        // instead of becoming dead tabs that error on click.
        for (const h of paneHandlesRef.current.values()) h.retargetTab(sourcePath, newPath);
        retargetNavHistory(sourcePath, newPath);
        const yamlBefore = folderYamlCfgRef.current;
        await remapItemMeta(sourcePath, newPath);
        boards = boards.map((p) => movedPath(p, sourcePath, newPath));
        await remapBoardsAfterMove(sourcePath, newPath, boards);
        await repointLinksAfterMove(sourcePath, newPath);
        relinked += await rewriteLinksAfterMove(sourcePath, newPath, paths);
        paths = paths.map((p) => pathAfterMove(p, { from: sourcePath, to: newPath }));
        await conformMovedYaml(sourcePath, newPath, yamlBefore, folderYamlCfgRef.current);
      } catch (err) {
        await ask(t("Move failed: {error}", { error: vaultErrorText(err) }), { title: t("Error"), kind: "error" });
      }
    }
    if (relinked > 0) showToast(tp("Links updated in {n} note|Links updated in {n} notes", relinked), "info");
    // A namesake there already: the item got " 1" — said, or it looked lost.
    if (renamed.length) {
      const label = (p: string) => (p.split(/[\\/]/).pop() ?? p).replace(/\.(md|base|habits|node)$/, "");
      const folder = label(targetDirPath);
      showToast(renamed.length === 1
        ? t("“{folder}” already has “{name}” — moved as “{newName}”", { folder, name: label(renamed[0].from), newName: label(renamed[0].to) })
        : tp("{n} item renamed: “{folder}” already has that name|{n} items renamed: “{folder}” already has those names", renamed.length, { folder }), "info");
    }
    if (moved) await loadFiles(vaultPath);
    return landed;
  };

  /** ⌘P and the sidebar's right-click: the list of folders to move `paths` into. */
  const openMovePicker = (paths: string[]) => {
    setMovePicked(paths);
    setQuickOpenMode("move");
  };
  const movePickedTo = async (dir: string) => {
    const landed = await moveItems(movePicked, dir);
    // Where it went: nothing was dragged there, so the row is shown.
    if (landed.length) flashSidebarItem(landed[0].to);
  };

  // Pasted screenshots are linked relative to the note that owns them, so a move
  // silently breaks every one of them. Rewrite the moved notes' bodies to keep the
  // links resolving (both the moved file itself and every .md inside a moved folder).
  const repointLinksAfterMove = async (oldRoot: string, newRoot: string) => {
    const mdFiles: { oldPath: string; newPath: string }[] = [];
    const collect = async (dir: string) => {
      let entries;
      try { entries = await readDir(dir); } catch { return; }
      for (const e of entries) {
        const full = `${dir}/${e.name}`;
        if (e.isDirectory) {
          if (e.name === "node_modules" || e.name.startsWith(".")) continue;
          await collect(full);
        } else if (e.name.toLowerCase().endsWith(".md")) {
          mdFiles.push({ oldPath: oldRoot + full.slice(newRoot.length), newPath: full });
        }
      }
    };
    if (newRoot.toLowerCase().endsWith(".md")) mdFiles.push({ oldPath: oldRoot, newPath: newRoot });
    else await collect(newRoot);

    for (const { oldPath, newPath } of mdFiles) {
      try {
        const content = await readTextFile(newPath);
        const dirOf = (p: string) => p.slice(0, p.lastIndexOf("/"));
        const next = rewriteRelativeLinks(content, {
          oldDir: dirOf(oldPath), newDir: dirOf(newPath), oldRoot, newRoot,
        });
        if (next === content) continue;
        await writeTextFile(newPath, next);
        vaultFileContents.set(newPath, next);
        // Push into any pane that has the file open, so the buffer matches disk
        // instead of saving the stale (now broken) links back over it.
        for (const h of paneHandlesRef.current.values()) h.handleExternalChange(newPath, next);
      } catch (e) {
        console.error("repointLinksAfterMove failed for", newPath, e);
      }
    }
  };

  const openMerge = async (conflictPath: string) => {
    const originalPath = conflictMap.get(conflictPath);
    if (!originalPath) return;
    // Typing still waiting for its autosave is part of the original the window shows:
    // flushed only when a side was kept, it was overwritten by a diff that never had it.
    for (const h of paneHandlesRef.current.values()) await h.flushSave().catch(() => {});
    try {
      const [originalContent, conflictContent] = await Promise.all([
        readTextFile(originalPath),
        readTextFile(conflictPath),
      ]);
      setMergeTarget({ originalPath, conflictPath, originalContent, conflictContent });
    } catch (e) { console.error("openMerge failed:", e); }
  };

  // A refused write or Trash is said, not swallowed: the merge view stayed up without a
  // word, and a refused Trash of the copy also kept the panes on the old text.
  const trashConflictCopy = async (path: string, ...more: string[]): Promise<boolean> => {
    try { await invoke("trash_paths", { paths: [path, ...more] }); return true; }
    catch (e) {
      const name = path.slice(path.lastIndexOf("/") + 1);
      showToast(t("Couldn't move “{name}” to the {trash}: {error}", { name, trash: isMac ? t("Trash") : t("Recycle Bin"), error: String(e) }), "error");
      return false;
    }
  };

  const handleKeepOriginal = async () => {
    if (!mergeTarget || !vaultPath) return;
    if (!(await trashConflictCopy(mergeTarget.conflictPath))) return;
    setMergeTarget(null);
    await loadFiles(vaultPath);
  };

  const handleKeepConflict = async () => {
    if (!mergeTarget || !vaultPath) return;
    for (const h of paneHandlesRef.current.values()) await h.flushSave();
    // The text it replaces goes to the Trash, as the copy's does with Keep original: it's
    // written into a file of its own beside the copy, trashed with it. Overwritten in place,
    // it was nowhere — not in the Trash, not under ⌘Z (an external change isn't an undo step).
    const replaced = await readTextFile(mergeTarget.originalPath).catch(() => null);
    const saveFailed = (path: string, e: unknown) =>
      showToast(t("Could not save \"{name}\": {error}", { name: path.split("/").pop() ?? "", error: String(e) }), "error");
    // That file first: refused (a full disk), nothing has changed yet and the window stays.
    // Not into the copy's own file: with the note's write refused next and the copy's text
    // refused back into it too, that version was left only in this window.
    let aside: string | null = null;
    if (replaced !== null && replaced !== mergeTarget.conflictContent) {
      const name = mergeTarget.originalPath.slice(mergeTarget.originalPath.lastIndexOf("/") + 1);
      const dot = name.lastIndexOf(".");
      const dir = mergeTarget.conflictPath.slice(0, mergeTarget.conflictPath.lastIndexOf("/"));
      try {
        aside = await uniquePath(`${dir}/${t("{name} (old version)", { name: dot > 0 ? name.slice(0, dot) : name })}${dot > 0 ? name.slice(dot) : ""}`);
        await writeTextFile(aside, replaced);
      } catch (e) { saveFailed(aside ?? mergeTarget.originalPath, e); return; }
    }
    try { await writeTextFile(mergeTarget.originalPath, mergeTarget.conflictContent); }
    catch (e) {
      // Both versions are where they were; the window stays. The extra copy of the note goes.
      if (aside) await trashConflictCopy(aside);
      saveFailed(mergeTarget.originalPath, e);
      return;
    }
    // Every pane showing the note takes the kept version — not only the active one: the
    // other kept showing the old text, and typing there made one more conflict copy.
    // Before the copy goes: the note holds the kept text now, even if the Trash refuses
    // (then the copy stays in the tree, to be dealt with again).
    for (const h of paneHandlesRef.current.values()) h.handleExternalChange(mergeTarget.originalPath, mergeTarget.conflictContent);
    await trashConflictCopy(mergeTarget.conflictPath, ...(aside ? [aside] : []));
    setMergeTarget(null);
    await loadFiles(vaultPath);
  };

  // Never overwrite an existing file/folder: if the path is taken, append " 1", " 2", …
  // before the extension (Finder-style). createFile/Base/Folder all route through this.
  const pathExists = async (p: string): Promise<boolean> => {
    try { await stat(p); return true; } catch { return false; }
  };
  const uniquePath = (full: string, folder = false): Promise<string> => uniquePathWith(full, pathExists, folder);

  const createFile = async (targetPath?: string, open = true) => {
    if (!vaultPath || !newFileName.trim()) return;
    const parentDir = targetPath || vaultPath;
    const raw = sanitizeFileName(newFileName);
    if (!raw) return;
    const name = ensureNoteExtension(raw);
    const path = await uniquePath(`${parentDir}/${name}`);
    let initialContent = "";
    if (name.endsWith(".md")) {
      const body = await newNoteBody(relFolder(parentDir));
      initialContent = body.content;
      const finalName = body.fileName && templateNotePath(body.fileName);
      // The template's `_fileName` is vault text: one climbing out of the vault
      // ("../../x") is left out, and the note gets the name typed.
      if (finalName && insideVault(vaultPath, `${parentDir}/${finalName}`)) {
        try {
          const finalPath = await uniquePath(`${parentDir}/${finalName}`);
          const folder = finalPath.slice(0, finalPath.lastIndexOf("/"));
          if (folder !== parentDir) await mkdir(folder, { recursive: true });
          await writeTextFile(finalPath, initialContent);
          closeNewInput();
          await loadFiles(vaultPath);
          flashSidebarItem(finalPath);
          if (open) openNoteInActivePane(finalPath);
          return;
        } catch (e) {
          // Not made under the template's name: it gets the name typed, the template's
          // text kept, and says why — the catch used to drop the body and say nothing.
          showToast(t("Couldn't create “{name}”: {error}", { name: finalName, error: vaultErrorText(e) }), "error");
        }
      }
    }
    await writeTextFile(path, initialContent);
    closeNewInput();
    await loadFiles(vaultPath);
    flashSidebarItem(path);
    // Open it, ready to type, as ⌘N does — the name field was gone and the focus with
    // it, so what was typed next went nowhere until the note was clicked. Not when the
    // field was left for something else (`open` false): that click wins.
    if (open) openNoteInActivePane(path);
  };

  /** A new note's text in the vault-relative folder `rel`: the folder's note template
   *  (Settings → Folder templates), the folder's YAML fields added — none → those fields
   *  alone, or nothing — and the template's `_fileName`. One that can't be read (renamed,
   *  an iCloud placeholder) says so: the notes came out without it, and nothing said why. */
  const newNoteBody = async (rel: string): Promise<{ content: string; fileName: string | null }> => {
    const yamlHere = fieldsForFolder(rel, fileTemplates);
    const mapped = mappedTemplateFor(folderTemplateMap, rel);
    if (mapped && templatesDir) {
      try {
        const { fileName, content } = extractFileName(await readTextFile(`${templatesDir}/${mapped}.md`));
        // The folder's YAML fields too: the note template alone left them out.
        return { content: addMissingFields(applyTemplateVars(content), yamlHere), fileName };
      } catch {
        showToast(t("Couldn't read the template “{name}”", { name: mapped }), "error");
      }
    }
    return { content: buildFrontmatter(yamlHere), fileName: null };
  };

  // Every note in the vault, flattened — the Cmd+O picker searches this, not just the
  // folders currently expanded in the sidebar.
  const allNotePaths = React.useMemo(() => {
    const out: string[] = [];
    const walk = (items: VaultFile[]) => {
      for (const f of items) {
        if (f.isDirectory) { if (f.children) walk(f.children); }
        else if (f.path.toLowerCase().endsWith(".md")) out.push(f.path);
      }
    };
    walk(files);
    return out;
  }, [files]);

  // Vault-relative folder paths for the template-scope picker.
  const allFolderPaths = React.useMemo(() => {
    if (!vaultPath) return [];
    const out: string[] = [];
    const walk = (items: VaultFile[]) => {
      for (const f of items) {
        if (!f.isDirectory) continue;
        out.push(f.path.slice(vaultPath.length + 1));
        if (f.children) walk(f.children);
      }
    };
    walk(files);
    return out.sort((a, b) => a.localeCompare(b));
  }, [files, vaultPath]);

  // The folders the "Move to" picker offers, the vault root among them.
  const moveFolders = React.useMemo(
    () => (vaultPath ? moveTargets([vaultPath, ...allFolderPaths.map((p) => `${vaultPath}/${p}`)], movePicked) : []),
    [allFolderPaths, vaultPath, movePicked],
  );

  // Vault-relative note names (no ".md") for the automation canvas's note fields.
  const automationNotes = React.useMemo(
    () => (vaultPath ? allNotePaths.map((p) => p.slice(vaultPath.length + 1).replace(/\.md$/i, "")).sort((a, b) => a.localeCompare(b)) : []),
    [allNotePaths, vaultPath],
  );
  // The note templates (F1) by name inside their folder — the "Template fields" node's choice.
  const automationTemplates = React.useMemo(
    () => templateNames(allNotePaths, templatesDir),
    [allNotePaths, templatesDir],
  );

  // ─── Automations (.node): on save, once a day, on "Run now" ───
  // Moves go through the sidebar's own move (links, tabs, boards follow); list notes
  // are written like any app write — disk, the vault map, an open pane, the tree.
  const automations = useAutomations({
    vaultPath,
    templatesDir,
    flushSaves: async () => { for (const h of paneHandlesRef.current.values()) await h.flushSave(); },
    settleNote: async (path) => { await Promise.all([...paneHandlesRef.current.values()].map((h) => h.settleSave(path))); },
    moveNotes: (paths, toDir) => moveItems(paths, toDir),
    renameNote: async (path, name) => {
      const to = await renamePath(path, name, true);
      return typeof to === "string" ? to : null;
    },
    trashNotes: (paths) => deleteMultiple(paths, { confirmed: true, quiet: true }),
    aiNow: () => {
      const model = aiModelRef.current;
      return {
        service: serviceOf(model).name,
        ask: async (instruction, text) => {
          const reply = await aiProviderRef.current.send({
            model,
            system: EDIT_SYSTEM,
            messages: [{ role: "user", text: editPrompt(instruction, text) }],
            maxTokens: editTokenBudget(text),
            effort: "low",
          });
          if (isPartialReply(reply.stopReason)) throw new AiError(t("The answer was cut off"));
          return reply.text;
        },
      };
    },
    writeNote: async (path, content) => {
      const isNew = !vaultFileContents.has(path);
      await writeTextFile(path, content);
      vaultFileContents.set(path, content);
      for (const h of paneHandlesRef.current.values()) h.handleExternalChange(path, content);
      if (isNew && vaultPathRef.current) await loadFiles(vaultPathRef.current);
    },
  });

  automationsRef.current = automations;

  const openNoteInActivePane = (path: string) => {
    holdViewRef.current = null;
    void paneHandlesRef.current.get(notePaneId())?.openFile(path, true);
    setActiveFile(path);
  };

  /** A picture or a PDF clicked as a [[link]]: in the preview, as its row in the tree opens it. */
  const openPreviewFile = (path: string) => openPreview(path);

  // Page link to `path`: [[name]], or [[folder/name]] when another note shares the name
  // (the resolver would otherwise pick by folder proximity). Replaces the range whose ✎
  // was pressed, else goes in at the caret.
  const insertPageLink = (path: string) => {
    const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    const clash = allNotePaths.some((p) => p !== path && p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "") === name);
    const spelled = clash ? relFolder(path).replace(/\.md$/i, "") : name;
    const target = pageLinkTargetRef.current;
    pageLinkTargetRef.current = null;
    // [[C# tips]] would be the heading "tips" of a note "C" — a click made an empty one.
    if (unlinkableName(spelled)) { showToast(t("A link to “{name}” can't work — take # ^ [ ] out of its name", { name: spelled }), "error"); return; }
    // ✎ on [[Old|my words]]: the words stay.
    const link = relinkedPage(target?.raw ?? "", spelled);
    if (target) {
      const pane = paneHandlesRef.current.get(target.paneId);
      const ok = pane?.replaceRange(target.from, target.to, link, target.raw);
      if (!ok) showToast(t("The note changed while the picker was open — link not updated"), "error");
      // A point insert (from the right-click menu) leaves the caret after the link.
      else if (target.from === target.to) pane?.getEditorView()?.dispatch({ selection: { anchor: target.from + link.length } });
    } else {
      // At the caret of the note it was asked for in (insertPane) — a kanban card's too.
      insertPane()?.insertAtCursor(link);
    }
  };
  // Cut / Copy / Paste from the editor's right-click menu. Copy and cut take the exact
  // range; paste reads the system clipboard, which WebKit may gate behind its own small
  // "Paste" bubble (its guard, not ours) — ⌘V always works.
  const editorClipboard = async (op: "cut" | "copy" | "paste", paneId: string, sel: AiSelection | null) => {
    const pane = paneHandlesRef.current.get(paneId);
    const view = pane?.getEditorView();
    if (!pane || !view) return;
    try {
      if (op === "paste") {
        // Its HTML too, when there is some: a page's links and lists come in as ⌘V brings
        // them, not as flat text.
        let plain = "", html = "";
        try {
          for (const item of await navigator.clipboard.read()) {
            if (!plain && item.types.includes("text/plain")) plain = await (await item.getType("text/plain")).text();
            if (!html && item.types.includes("text/html")) html = await (await item.getType("text/html")).text();
          }
        } catch {
          plain = await navigator.clipboard.readText();
        }
        if (plain || html) pane.pasteFromMenu(plain, html);
        return;
      }
      if (!sel) return;
      const raw = view.state.sliceDoc(sel.from, sel.to);
      await navigator.clipboard.writeText(raw);
      // Just the selection: replaceRange also takes a space before it (for blocks it
      // deletes), and the menu's Cut ate one that ⌘X keeps.
      if (op === "cut" && view.state.sliceDoc(sel.from, sel.to) === raw) {
        view.dispatch({ changes: { from: sel.from, to: sel.to, insert: "" }, userEvent: "delete.cut" });
      }
      view.focus();
    } catch {
      const keys = `${isMac ? "⌘" : "Ctrl+"}${op === "paste" ? "V" : op === "cut" ? "X" : "C"}`;
      showToast(
        op === "paste" ? t("Couldn't paste from the menu — use {keys}", { keys })
          : op === "cut" ? t("Couldn't cut from the menu — use {keys}", { keys })
          : t("Couldn't copy from the menu — use {keys}", { keys }),
        "error",
      );
    }
  };

  // The link window's result: an existing link gets the new address, a selected word
  // becomes [word](url). Both check the text is still what was right-clicked.
  const applyWebLink = (url: string) => {
    const edit = linkEdit;
    setLinkEdit(null);
    if (!edit) return;
    const pane = paneHandlesRef.current.get(edit.paneId);
    const link = makeMdLink(edit.text, url);
    const ok = pane?.replaceRange(edit.from, edit.to, link, edit.raw);
    if (!ok) { showToast(t("The note changed while the link window was open — link not applied"), "error"); return; }
    caretTo(edit.paneId, edit.from + link.length);
  };
  /** ⌘K: the link window for the web link the caret is in, the selected words, or the
   *  word at the caret. Nothing to link (an empty line) — nothing happens. */
  const openLinkWindow = (paneId: string) => {
    const view = paneHandlesRef.current.get(paneId)?.getEditorView();
    if (!view) return;
    const sel = view.state.selection.main;
    const line = view.state.doc.lineAt(sel.head);
    for (const m of line.text.matchAll(MD_LINK_RE)) {
      const from = line.from + (m.index ?? 0);
      const to = from + m[0].length;
      if (sel.from < from || sel.to > to || line.text[(m.index ?? 0) - 1] === "!") continue;
      const web = parseWebLink(m[0]);
      if (web) { setLinkEdit({ paneId, from, to, raw: m[0], text: web.text, url: web.url }); return; }
    }
    let { from, to } = sel;
    if (from === to) {
      const word = view.state.wordAt(from);
      if (!word) return;
      ({ from, to } = word);
    }
    const raw = view.state.sliceDoc(from, to);
    if (!raw.trim() || raw.includes("\n")) return;
    setLinkEdit({ paneId, from, to, raw, text: raw, url: "" });
  };
  // After a rewrite the old selection stretches over the new text, so the next key
  // would replace it — drop the caret right after the result instead.
  const caretTo = (paneId: string, pos: number) => {
    const view = paneHandlesRef.current.get(paneId)?.getEditorView();
    if (!view) return;
    view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) } });
    view.focus();
  };
  const linkMenuAction = (op: "edit" | "unlink" | "copy" | "delete", info: LinkBlockInfo, paneId: string) => {
    const pane = paneHandlesRef.current.get(paneId);
    if (!pane) return;
    const web = info.kind === "web" ? parseWebLink(info.raw) : null;
    if (op === "copy") { void navigator.clipboard.writeText(web ? web.url : info.raw).catch(() => {}); return; }
    if (op === "delete") { pane.replaceRange(info.from, info.to, "", info.raw); return; }
    if (op === "unlink" && web) {
      if (pane.replaceRange(info.from, info.to, web.text, info.raw)) caretTo(paneId, info.from + web.text.length);
      return;
    }
    if (info.kind === "block") {
      const label = findPageLinks(info.raw)[0]?.label ?? "";
      if (op === "unlink") { if (pane.replaceRange(info.from, info.to, label, info.raw)) caretTo(paneId, info.from + label.length); }
      else if (op === "edit") {
        blockLinkTargetRef.current = { paneId, from: info.from, to: info.to, raw: info.raw, label, inCell: false };
        setBlockPickerOpen(true);
      }
      return;
    }
    if (op === "edit") {
      if (web) setLinkEdit({ paneId, from: info.from, to: info.to, raw: info.raw, text: web.text, url: web.url });
      else editPageLink(paneId, info.from, info.to);
    }
  };

  const editPageLink = (paneId: string, from: number, to: number) => {
    const raw = paneHandlesRef.current.get(paneId)?.getEditorView()?.state.sliceDoc(from, to) ?? "";
    pageLinkTargetRef.current = { paneId, from, to, raw };
    setQuickOpenMode("link");
  };

  // ─── Block links (blockLinks.ts) ───
  // A note's text as it is right now: an editor holding it beats the copy read from disk.
  const liveNoteText = (path: string): string | undefined => {
    for (const h of paneHandlesRef.current.values()) {
      const view = h.getActiveFile() === path ? h.getEditorView() : null;
      if (view) return view.state.doc.toString();
    }
    return vaultFileContents.get(path);
  };
  const noteNameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  // The note part of a link: "" inside the same note, else the name — or folder/name
  // when another note shares it (as page links do).
  const linkNoteRef = (path: string, fromPath: string | null) => {
    if (path === fromPath) return "";
    const name = noteNameOf(path);
    const clash = allNotePaths.some((p) => p !== path && noteNameOf(p) === name);
    return clash ? relFolder(path).replace(/\.md$/i, "") : name;
  };

  /** Give `block` of `path` its " ^id" mark (or reuse the one it has). Found again by its
   *  text (the same copy of it as in `source`, the text it was read from), since the note
   *  may have changed since it was read. Open notes are edited in their editor; the rest
   *  on disk. Resolves to the mark's id. */
  const markBlock = async (path: string, block: Block, source?: string): Promise<string | null> => {
    const refind = (doc: string) => refindBlock(doc, block, source);
    for (const h of paneHandlesRef.current.values()) {
      const view = h.getActiveFile() === path ? h.getEditorView() : null;
      if (!view) continue;
      const doc = view.state.doc.toString();
      const fresh = refind(doc);
      if (!fresh) return null;
      if (fresh.id) return fresh.id;
      const id = newBlockId(doc);
      view.dispatch({ changes: anchorInsert(doc, fresh, id) });
      return id;
    }
    try {
      for (const h of paneHandlesRef.current.values()) await h.flushSave();
      const doc = await readTextFile(path);
      const fresh = refind(doc);
      if (!fresh) return null;
      if (fresh.id) return fresh.id;
      const id = newBlockId(doc);
      const ins = anchorInsert(doc, fresh, id);
      const next = doc.slice(0, ins.from) + ins.insert + doc.slice(ins.to);
      await writeTextFile(path, next);
      vaultFileContents.set(path, next);
      for (const h of paneHandlesRef.current.values()) h.handleExternalChange(path, next);
      return id;
    } catch (e) {
      console.error("markBlock failed:", e);
      return null;
    }
  };

  /** A heading is linked by its text — unless an earlier heading reads the same (the text
   *  names that one): then by a mark, as a block is. */
  const linkedByText = (doc: string | undefined, block: Block, source?: string) => {
    if (block.kind !== "heading") return false;
    const heading = doc === undefined ? null : refindBlock(doc, block, source);
    return !heading || headingLinkReaches(doc!, heading);
  };

  /** The `[[…#…]]` that points at `block` of `path`: a heading by its text, a block by its mark. */
  const linkToBlock = async (path: string, block: Block, fromPath: string | null, label: string, phrase?: string, source?: string) => {
    let sub: string;
    if (linkedByText(liveNoteText(path), block, source)) sub = cleanLabel(block.text);
    else {
      const id = await markBlock(path, block, source);
      if (!id) return null;
      sub = `^${id}`;
    }
    return makeBlockLink(linkNoteRef(path, fromPath), sub, label || shortLabel(block.text), phrase);
  };

  // "Link to block" from "/", ⌘P or the right-click menu: a selected word becomes the
  // link's text; otherwise the link goes in at the caret, named after its target.
  const openBlockPicker = (at?: { paneId: string; from: number; to: number }) => {
    // From "/" or ⌘P: the note an insert goes into (a kanban card's too).
    const paneId = at?.paneId ?? insertPaneId();
    const pane = paneId ? paneHandlesRef.current.get(paneId) : null;
    const view = pane?.getEditorView();
    if (!paneId || !pane || !view) return;
    const inCell = at ? null : pane.pageLinkPointInCell();
    const sel = view.state.selection.main;
    const from = at?.from ?? (inCell ?? sel.from);
    const to = at?.to ?? (inCell ?? sel.to);
    const raw = view.state.sliceDoc(from, to);
    // The selected words stay the link's words — as they read, without their markup.
    blockLinkTargetRef.current = { paneId, from, to, raw, label: raw.includes("\n") ? "" : shortLabel(raw, 200), inCell: inCell !== null };
    setBlockPickerOpen(true);
  };
  const insertBlockLink = async ({ path, block, source }: BlockPick) => {
    const target = blockLinkTargetRef.current;
    blockLinkTargetRef.current = null;
    if (!target) return;
    const pane = paneHandlesRef.current.get(target.paneId);
    if (!pane) return;
    const fromPath = pane.getActiveFile();
    // A block of this very note: its mark and the link go in as one edit, so a single ⌘Z
    // takes both back.
    const view = pane.getEditorView();
    if (path === fromPath && view && !linkedByText(view.state.doc.toString(), block, source)) {
      const doc = view.state.doc.toString();
      if (doc.slice(target.from, target.to) !== target.raw) { showToast(t("The note changed while the picker was open — link not updated"), "error"); return; }
      const fresh = refindBlock(doc, block, source);
      if (!fresh) { showToast(t("Couldn't mark that block — the note changed meanwhile"), "error"); return; }
      const id = fresh.id ?? newBlockId(doc);
      let link = makeBlockLink("", `^${id}`, target.label || shortLabel(fresh.text));
      if (target.inCell) link = link.replace("|", "\\|");
      let { from, to } = target;
      const changes: { from: number; to: number; insert: string }[] = [];
      if (fresh.id) changes.push({ from, to, insert: link });
      else {
        const ins = anchorInsert(doc, fresh, id);
        // The caret at the end of the paragraph being linked (" /block" leaves a blank
        // there, which the mark takes over): the link goes in front of the mark, so the
        // mark stays last on its line.
        if (from >= ins.from && from <= ins.to) { from = to = ins.from; link = ` ${link}`; }
        changes.push({ from, to, insert: link }, ins);
      }
      const cs = view.state.changes(changes);
      view.dispatch({ changes: cs, selection: { anchor: cs.mapPos(from, -1) + link.length }, userEvent: "input" });
      view.focus();
      return;
    }
    const made = await linkToBlock(path, block, fromPath, target.label, undefined, source);
    if (!made) { showToast(t("Couldn't mark that block — the note changed meanwhile"), "error"); return; }
    const link = target.inCell ? made.replace("|", "\\|") : made;
    const ok = pane.replaceRange(target.from, target.to, link, target.raw);
    if (!ok) showToast(t("The note changed while the picker was open — link not updated"), "error");
    else caretTo(target.paneId, target.from + link.length);
  };

  // "Copy link to this block / place": mark the block at the caret, copy a link to it —
  // with the selected words as its phrase. Pasted anywhere, it jumps back here.
  const copyBlockLink = async (paneId: string, pos: number, phrase?: string) => {
    const pane = paneHandlesRef.current.get(paneId);
    const view = pane?.getEditorView();
    const path = pane?.getActiveFile();
    if (!view || !path) return;
    const block = blockAt(view.state.doc.toString(), pos);
    if (!block || !block.text) { showToast(t("Put the caret in a paragraph, list item or heading first"), "error"); return; }
    const made = await linkToBlock(path, block, null, phrase ? shortLabel(phrase, 200) : "", phrase);
    if (!made) { showToast(t("Couldn't mark that block — the note changed meanwhile"), "error"); return; }
    try {
      await navigator.clipboard.writeText(made);
      showToast(t("Link copied — paste it anywhere"), "success");
    } catch {
      showToast(t("Couldn't copy the link"), "error");
    }
  };

  // The 🔗 at a block's mark: every link in the vault that points at it.
  const showBacklinks = (paneId: string, id: string, x: number, y: number) => {
    const here = paneHandlesRef.current.get(paneId)?.getActiveFile();
    if (!here) return;
    const paths = [...vaultFileContents.keys()];
    const items: { path: string; raw: string; label: string }[] = [];
    for (const path of allNotePaths) {
      const text = liveNoteText(path);
      if (!text || !text.includes(`^${id}`)) continue;
      for (const tok of findPageLinks(text)) {
        const spot = splitLinkTarget(tok.target);
        if (spot.block?.toLowerCase() !== id.toLowerCase()) continue;
        const dest = spot.note ? resolveWikiLink(paths, spot.note, path) : path;
        if (dest === here) items.push({ path, raw: tok.raw, label: tok.label });
      }
    }
    setContextMenu(null);
    setAnkiCtxMenu(null);
    setBacklinks({ x, y, paneId, id, items });
  };
  // A mark nothing points at any more (its link was deleted, or copied and never pasted).
  const removeBlockMark = (paneId: string, id: string) => {
    setBacklinks(null);
    const view = paneHandlesRef.current.get(paneId)?.getEditorView();
    if (!view) return;
    const at = findAnchor(view.state.doc.toString(), id);
    if (at) view.dispatch({ changes: { from: at.from, to: at.to, insert: "" } });
    view.focus();
  };

  // ─── A mark goes with its last link (blockMarkCleanup.ts) ───
  /** Marks deleted this session, by note and id — written back when a link to one comes back. */
  const removedMarksRef = useRef(new Map<string, { path: string; mark: RemovedMark }>());
  const markTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const markKey = (path: string, id: string) => `${path}\n${id.toLowerCase()}`;

  /** One edit of a note's text — in its editor when it's open, else on disk. Kept out of
   *  the editor's undo: ⌘Z there must not bring a mark back on its own, the mark follows
   *  its link both ways. */
  const editNoteQuietly = async (path: string, edit: (doc: string) => { from: number; to: number; insert: string } | null): Promise<boolean> => {
    for (const h of paneHandlesRef.current.values()) {
      const view = h.getActiveFile() === path ? h.getEditorView() : null;
      if (!view) continue;
      const change = edit(view.state.doc.toString());
      if (!change) return false;
      view.dispatch({ changes: change, annotations: Transaction.addToHistory.of(false) });
      return true;
    }
    try {
      for (const h of paneHandlesRef.current.values()) await h.flushSave();
      const doc = await readTextFile(path);
      const change = edit(doc);
      if (!change) return false;
      const next = doc.slice(0, change.from) + change.insert + doc.slice(change.to);
      await writeTextFile(path, next);
      vaultFileContents.set(path, next);
      for (const h of paneHandlesRef.current.values()) h.handleExternalChange(path, next);
      return true;
    } catch (e) {
      console.error("editNoteQuietly failed:", e);
      return false;
    }
  };

  /** Delete mark `id` of `path` when nothing in the vault points at it any more. */
  const dropMarkIfUnlinked = async (path: string, id: string) => {
    const k = markKey(path, id);
    // Half a vault read can't tell — ask again once it's all in.
    if (!vaultContentsReady()) { markTimersRef.current.set(k, setTimeout(() => void dropMarkIfUnlinked(path, id), 2000)); return; }
    // A note in a folder the scan left out (it never lists) may point at it: it stays.
    if (unreadVaultFolders().length > 0) return;
    const open = [...paneHandlesRef.current.values()].map((h) => h.getActiveFile()).filter((p): p is string => !!p);
    for (const p of new Set([...vaultFileContents.keys(), ...open])) {
      const text = liveNoteText(p);
      if (text && mentionsMark(text, id)) return;
    }
    const out: { removed?: RemovedMark } = {};
    const done = await editNoteQuietly(path, (doc) => {
      const r = markRemoval(doc, id);
      out.removed = r?.removed;
      return r?.change ?? null;
    });
    if (done && out.removed) removedMarksRef.current.set(k, { path, mark: out.removed });
  };

  // An edit took links to blocks away, or put them back (undo, paste).
  const handleBlockLinksEdited = (fromPath: string, removed: BlockRef[], added: BlockRef[]) => {
    const paths = [...vaultFileContents.keys()];
    const target = (r: BlockRef) => (r.note ? resolveWikiLink(paths, r.note, fromPath) : fromPath);
    for (const r of added) {
      const path = target(r);
      if (!path) continue;
      const k = markKey(path, r.id);
      clearTimeout(markTimersRef.current.get(k));
      markTimersRef.current.delete(k);
      const gone = removedMarksRef.current.get(k);
      if (!gone) continue;
      removedMarksRef.current.delete(k);
      // Not inside the editor's update that brought the link: a dispatch there throws.
      setTimeout(() => void editNoteQuietly(gone.path, (doc) => markRestore(doc, gone.mark)), 0);
    }
    for (const r of removed) {
      const path = target(r);
      if (!path) continue;
      const k = markKey(path, r.id);
      clearTimeout(markTimersRef.current.get(k));
      // A moment's grace: a link half-retyped, or cut to be pasted elsewhere, is no
      // reason to touch the other note yet.
      markTimersRef.current.set(k, setTimeout(() => {
        markTimersRef.current.delete(k);
        void dropMarkIfUnlinked(path, r.id);
      }, 1500));
    }
  };

  useEffect(() => {
    if (!backlinks) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setBacklinks(null); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [backlinks]);
  const openBacklink = (paneId: string, item: { path: string; raw: string }) => {
    setBacklinks(null);
    const pane = paneHandlesRef.current.get(paneId);
    if (!pane) return;
    if (pane.getActiveFile() === item.path) {
      const view = pane.getEditorView();
      if (view) revealSpot(view, { text: item.raw });
      return;
    }
    void pane.openFile(item.path, true, { text: item.raw });
  };

  // Cmd/Ctrl+N lands in the vault root (a "Folder/Name" typed, in that folder), then opens
  // the note straight away.
  const createNoteInRoot = async (rawName: string) => {
    if (!vaultPath) return;
    // "Projects/Idea" typed (the hint says it makes “Projects/Idea”) is that note in
    // Projects, as a link spelling it makes — not "Projects-Idea" in the root.
    if (/[\\/]/.test(rawName.trim())) {
      // Each part made a file name as one without a folder is ("Call 10:30" → "Call 10-30"):
      // refused, nothing was made and the typed text went with the closed box. And a new
      // note, as ⌘N and ⇧Enter make one — "Idea 1" next to an "Idea", which was opened.
      const rel = templateNotePath(rawName);
      if (!rel) return;
      const made = await createLinkedNote((await uniquePath(`${vaultPath}/${folderSpelledAsTree(rel, filesRef.current)}`)).slice(vaultPath.length + 1));
      if (made) openNoteInActivePane(made);
      return;
    }
    const raw = sanitizeFileName(rawName);
    if (!raw) return;
    const path = await uniquePath(`${vaultPath}/${ensureNoteExtension(raw)}`);
    try {
      // The root's note template too, as the sidebar's New file there makes one.
      await writeTextFile(path, path.endsWith(".md") ? (await newNoteBody("")).content : "");
      await loadFiles(vaultPath);
      flashSidebarItem(path);
      openNoteInActivePane(path);
    } catch (err) {
      await ask(t("Create failed: {error}", { error: vaultErrorText(err) }), { title: t("Error"), kind: "error" });
    }
  };

  /** A click on a link to a note that isn't there makes it, as Obsidian does: in the
   *  vault's root (where ⌘N puts notes), or along the path the link spells
   *  ([[Folder/Name]]), with its folder's fields. The note's path, or null. */
  const createLinkedNote = async (target: string): Promise<string | null> => {
    const root = vaultPathRef.current;
    if (!root) return null;
    const parts = target.replace(/\\/g, "/").split("/").map((s) => s.trim()).filter(Boolean);
    // A character a file name can't hold would make a note the link doesn't name.
    if (parts.length === 0 || parts.some((s) => sanitizeFileName(s) !== s)) {
      showToast(t("A note can't be called “{name}” — those characters can't be in a file name", { name: target }), "error");
      return null;
    }
    // "projects/Idea" with Projects in the tree is a note in Projects, spelled as the tree
    // spells it: the disk takes either, the tab and the vault map only the tree's.
    const path = `${root}/${folderSpelledAsTree(ensureNoteExtension(parts.join("/")), filesRef.current)}`;
    try {
      if (!(await pathExists(path))) {
        const folder = path.slice(0, path.lastIndexOf("/"));
        if (folder !== root) await mkdir(folder, { recursive: true });
        // Built as the sidebar's New file builds one there: the folder's note template
        // too, not only its fields. The link names the note, not the template's `_fileName`.
        const { content: body } = await newNoteBody(relFolder(folder));
        await writeTextFile(path, body);
        vaultFileContents.set(path, body);
      }
      await loadFiles(root);
      flashSidebarItem(path);
      return path;
    } catch (err) {
      showToast(t("Create failed: {error}", { error: vaultErrorText(err) }), "error");
      return null;
    }
  };

  const createBase = async (targetPath?: string, open = true) => {
    if (!vaultPath || !newFileName.trim()) return;
    const parentDir = targetPath || vaultPath;
    const raw = sanitizeFileName(newFileName);
    if (!raw) return;
    const wantName = raw.endsWith(".base") ? raw : `${raw}.base`;
    const path = await uniquePath(`${parentDir}/${wantName}`);
    const name = path.slice(path.lastIndexOf("/") + 1);
    // The board covers the folder it's created in (`.` = vault root — it used to be
    // written for every folder, so a board made inside one showed the whole vault).
    // A choice field in that folder's template makes it a kanban grouped by it.
    const rel = relFolder(parentDir);
    const fields = fieldsForFolder(rel, fileTemplates);
    const groupField = fields.find((f) => parseFieldOptions(f.value));
    // The columns are the folder's own fields, in the template's order — it wrote a
    // "priority" no template had. No template: none, the notes' YAML shows what there is.
    await writeTextFile(path, [
      `folder: ${rel ? `"${rel.replace(/"/g, "")}"` : "."}`,
      ...(fields.length ? ["columns:", ...fields.map((f) => `  - "${f.key.replace(/"/g, "")}"`)] : []),
      ...(groupField ? [`groupBy: ${groupField.key}`, "defaultView: cards"] : ["defaultView: table"]),
      "",
    ].join("\n"));
    closeNewInput();
    await loadFiles(vaultPath);
    flashSidebarItem(path);
    if (open) await openBase({ name, path, isDirectory: false });
  };

  const createHabits = async (targetPath?: string, open = true) => {
    if (!vaultPath || !newFileName.trim()) return;
    const parentDir = targetPath || vaultPath;
    const raw = sanitizeFileName(newFileName);
    if (!raw) return;
    const wantName = raw.endsWith(".habits") ? raw : `${raw}.habits`;
    const path = await uniquePath(`${parentDir}/${wantName}`);
    const name = path.slice(path.lastIndexOf("/") + 1);
    // Valid JSON from the start — a 0-byte file risks being dropped by iCloud.
    await writeTextFile(path, '{\n  "habits": [],\n  "nextId": 1,\n  "checks": {}\n}');
    closeNewInput();
    await loadFiles(vaultPath);
    flashSidebarItem(path);
    if (open) await openHabits({ name, path, isDirectory: false });
  };

  const createNodeFile = async (targetPath?: string, open = true) => {
    if (!vaultPath || !newFileName.trim()) return;
    const parentDir = targetPath || vaultPath;
    const raw = sanitizeFileName(newFileName);
    if (!raw) return;
    const wantName = raw.endsWith(".node") ? raw : `${raw}.node`;
    const path = await uniquePath(`${parentDir}/${wantName}`);
    const name = path.slice(path.lastIndexOf("/") + 1);
    // Valid JSON from the start, as with .habits (iCloud drops 0-byte files).
    const content = '{\n  "version": 1,\n  "enabled": false,\n  "nodes": [],\n  "links": []\n}';
    await writeTextFile(path, content);
    vaultFileContents.set(path, content);
    closeNewInput();
    await loadFiles(vaultPath);
    flashSidebarItem(path);
    if (open) await openNodeFile({ name, path, isDirectory: false });
  };

  const createFolder = async (targetPath?: string) => {
    if (!vaultPath || !newFileName.trim()) return;
    const name = nameOnDisk(sanitizeFileName(newFileName));
    if (!name) return;
    const folderPath = await uniquePath(`${targetPath || vaultPath}/${name}`, true);
    await mkdir(folderPath);
    closeNewInput();
    await loadFiles(vaultPath);
    flashSidebarItem(folderPath);
  };

  // The field open now (startNewInput). An item made closes the field it was made from,
  // not one opened since: the click that blurred the field — and so made its item — can
  // be "New file" or "New folder", whose field the create, finishing later, closed.
  // Called by the create functions, of the render whose field committed.
  const newInputRef = useRef<typeof showNewInput>(null);
  const closeNewInput = () => {
    if (newInputRef.current !== showNewInput) return;
    setNewFileName(""); setShowNewInput(null);
  };

  // The name field opens as a row inside the target folder (expanded for it), or at
  // the top of the tree for the vault root — where the item will actually appear.
  const startNewInput = (type: "file" | "folder" | "base" | "habits" | "node", path: string) => {
    // The search first: clearing it puts back the folders open before it.
    if (searchQuery) handleSearch(""); // a filtered tree may not hold the target folder
    if (path !== vaultPath) setExpandedFolders((prev) => (prev[path] ? prev : { ...prev, [path]: true }));
    const field = { type, path };
    newInputRef.current = field;
    setNewFileName("");
    setShowNewInput(field);
  };

  // 16px a level, as the guide lines (.file-children::before).
  const rowIndent = (depth: number) => `${depth * 16 + 14}px`;

  // Row with the name field for a new item, at the depth it'll be created at.
  const renderNewInputRow = (depth: number) => {
    if (!showNewInput) return null;
    const { type } = showNewInput;
    const icon = type === "folder" ? <IconFolder /> : type === "base" ? <IconKanban /> : type === "habits" ? <IconHabits /> : type === "node" ? <IconNodes /> : <IconFile />;
    return (
      <div className="file-item renaming new-item-row" style={{ paddingLeft: rowIndent(depth) }}>
        <span className="file-twisty" aria-hidden="true" />
        <span className="file-icon">{icon}</span>
        <div className="file-rename-form">
          <input
            autoFocus
            placeholder={type === "folder" ? t("folder name") : type === "base" ? t("kanban name") : type === "habits" ? t("tracker name") : type === "node" ? t("automation name") : t("file name")}
            value={newFileName}
            onChange={(e) => setNewFileName(e.target.value)}
            onKeyDown={handleNewKeyDown}
            onBlur={() => {
              if (!newFileName.trim()) setShowNewInput(null);
              // Left for another row or the note: made, as Enter makes it (not when the
              // window went to the back — the field stays for when it's back).
              else if (document.hasFocus()) void commitNewItem(false);
            }}
          />
        </div>
      </div>
    );
  };

  // Made on Enter and when a click elsewhere takes the focus with a name in it (as the
  // rename field) — one at a time: a second Enter or that click would make it twice. A
  // refused create is said, as ⌘N says it (a reserved name like "Con" on Windows, a name
  // too long, a read-only folder): it failed without a word. The field stays for the
  // name to be fixed.
  const creatingRef = useRef(false);
  const commitNewItem = async (open = true) => {
    if (!showNewInput || creatingRef.current) return;
    creatingRef.current = true;
    try {
      if (showNewInput.type === "folder") await createFolder(showNewInput.path);
      else if (showNewInput.type === "base") await createBase(showNewInput.path, open);
      else if (showNewInput.type === "habits") await createHabits(showNewInput.path, open);
      else if (showNewInput.type === "node") await createNodeFile(showNewInput.path, open);
      else await createFile(showNewInput.path, open);
    } catch (err) {
      showToast(t("Create failed: {error}", { error: vaultErrorText(err) }), "error");
    } finally {
      creatingRef.current = false;
    }
  };

  const handleNewKeyDown = (e: React.KeyboardEvent) => {
    // The Enter that picks an IME candidate is the IME's, not the name (QuickOpen.tsx).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") void commitNewItem();
    if (e.key === "Escape") { setShowNewInput(null); setNewFileName(""); }
  };

  const handleSearch = (q: string, expand = true) => {
    setSearchQuery(q);
    if (!q.trim()) {
      setSearchResults(null);
      // Back to the folders open before the search, a note opened from its hits in sight.
      const before = preSearchFoldersRef.current;
      preSearchFoldersRef.current = null;
      if (before && vaultPath) setExpandedFolders(foldersAfterSearch(before.folders, activeFile !== before.active ? activeFile : null, vaultPath));
      return;
    }
    preSearchFoldersRef.current ??= { folders: expandedFolders, active: activeFile };
    const lower = foldPath(q);
    const filterTree = (items: VaultFile[]): VaultFile[] => {
      const results: VaultFile[] = [];
      for (const item of items) {
        const nameMatch = foldPath(item.name).includes(lower);
        let matchSnippet: string | undefined;
        if (!item.isDirectory) {
          const content = vaultFileContents.get(item.path) ?? "";
          const idx = content.toLowerCase().indexOf(lower);
          if (idx !== -1) {
            matchSnippet = t("text: {snippet}", { snippet: content.slice(idx, idx + lower.length).replace(/\n/g, " ").trim() });
          }
        }
        const filteredChildren = item.children ? filterTree(item.children) : [];
        if (nameMatch || matchSnippet || filteredChildren.length > 0) {
          results.push({ ...item, matchSnippet, children: item.isDirectory ? filteredChildren : undefined });
          if (filteredChildren.length > 0 && expand) {
            setExpandedFolders(prev => ({ ...prev, [item.path]: true }));
          }
        }
      }
      return results;
    };
    setSearchResults(filterTree(files));
  };
  // The filtered tree follows the vault: a rename, delete, move or a change on disk shows
  // in it at once — it kept the old scan's rows, and a click on a gone one said "File not
  // found". Folders the user closed meanwhile stay closed.
  useEffect(() => {
    if (searchQuery.trim()) handleSearch(searchQuery, false);
  }, [files]);

  const scanMdFiles = async (dirPath: string, into: string[]) => {
    let entries;
    try { entries = await readDir(dirPath); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      if (entry.name === "node_modules" || entry.name === "target" || entry.name === LOG_DIR_NAME) continue;
      const fullPath = `${dirPath}/${entry.name}`;
      if (entry.isDirectory) await scanMdFiles(fullPath, into);
      else if (entry.name.endsWith(".md")) into.push(fullPath);
    }
  };
  const dirOfPath = (p: string) => p.slice(0, p.lastIndexOf("/"));

  const reloadActiveAfterBulkEdit = async () => {
    const currentActiveFile = activeFileRef.current;
    if (currentActiveFile) await getActivePane()?.openFile(currentActiveFile, false);
  };

  // "Update Metadata": bring every note the template owns up to its fields — valid
  // values kept, missing ones added. Notes in a nested folder owned by another
  // template are that template's business and are skipped.
  const syncTemplateToVault = async (templateId: string) => {
    if (!vaultPath) return;
    const tpl = fileTemplates.find((t) => t.id === templateId);
    if (!tpl) return;
    const fields = tpl.fields.map((f) => ({ ...f, key: f.key.trim() })).filter((f) => f.key);
    if (fields.length === 0) return;
    if (tpl.folders.length === 0) {
      await ask(t("\"{name}\" has no folders yet.\n\nAdd folders to it first — \"/\" applies to the whole vault.", { name: tpl.name }), { title: t("Update Metadata"), kind: "info" });
      return;
    }
    const scopeLabel = tpl.folders.map((f) => (f === "" ? t("the whole vault") : f)).join(", ");
    const confirmed = await ask(
      t("Update metadata of \"{name}\" notes in {scope}?\n\nFields: {fields}\n\nExisting valid values are kept, missing ones are added. Other metadata and note content will NOT be affected. Subfolders are included, unless another template owns them.", {
        name: tpl.name, scope: scopeLabel, fields: fields.map((f) => f.key).join(", "),
      }),
      { title: t("Update Metadata"), kind: "warning" },
    );
    if (!confirmed) return;

    const files: string[] = [];
    for (const rel of new Set(tpl.folders)) await scanMdFiles(rel ? `${vaultPath}/${rel}` : vaultPath, files);
    const owned = [...new Set(files)].filter((p) => templateForFolder(relFolder(dirOfPath(p)), fileTemplates)?.id === tpl.id);

    let updated = 0;
    for (const path of owned) {
      try {
        const content = await readTextFile(path);
        // Targeted, non-destructive edits: all other frontmatter lines — including
        // list/multiline values of unmanaged keys — are left untouched. The fields are
        // reconciled as for a moved note (nothing removed): only what changes is written,
        // and a list on lines of its own stays, not flattened into the first option.
        const nc = conformFrontmatter(content, [], fields);
        if (nc !== content) { await writeTextFile(path, nc); updated++; }
      } catch (e) { console.error(`Update metadata failed for ${path}:`, e); }
    }
    await ask(t("Done. Updated {updated} of {total} files.", { updated, total: owned.length }), { title: t("Sync complete"), kind: "info" });
    await reloadActiveAfterBulkEdit();
  };

  // Fields dropped from a template (or a deleted template's fields) are cleaned out of
  // the notes in its folders — then or now: folders may have changed in the window —
  // and nowhere else (planDroppedKeys). A note whose own template still defines the key keeps it.
  const cleanupRemovedTemplateKeys = async (before: FileTemplate[]) => {
    const plan = planDroppedKeys(before, fileTemplates);
    if (!vaultPath || !plan) return;
    const scope = plan.folders.map((f) => (f === "" ? t("the whole vault") : f)).join(", ");
    const confirmed = await ask(
      t("Remove the fields taken out of the template ({keys}) from the notes in {scope}?\n\nNotes whose template still has the field keep it. Other metadata and note content will NOT be affected.", { keys: plan.keys.join(", "), scope }),
      { title: t("Update Metadata"), kind: "warning" },
    );
    if (!confirmed) return;
    const found: string[] = [];
    for (const rel of plan.folders) await scanMdFiles(rel ? `${vaultPath}/${rel}` : vaultPath, found);
    const files = [...new Set(found)];
    let updated = 0;
    for (const path of files) {
      try {
        const keys = plan.keysFor(relFolder(dirOfPath(path)));
        if (!keys.length) continue;
        const content = await readTextFile(path);
        let nc = content;
        for (const key of keys) nc = removeFmField(nc, key);
        if (nc !== content) { await writeTextFile(path, nc); updated++; }
      } catch (e) { console.error(`Field cleanup failed for ${path}:`, e); }
    }
    await ask(t("Done. Updated {updated} of {total} files.", { updated, total: files.length }), { title: t("Sync complete"), kind: "info" });
    await reloadActiveAfterBulkEdit();
  };

  const handleTemplateEditorClose = async () => {
    setShowTemplateEditor(false);
    if (!vaultPath) return;
    await cleanupRemovedTemplateKeys(fileTemplatesSnapshotRef.current);
  };

  const handleBulkFill = async (col: string, value: string, paths: string[]) => {
    const confirmed = await ask(
      value === ""
        ? tp("Clear \"{col}\" for {n} visible record?|Clear \"{col}\" for {n} visible records?", paths.length, { col })
        : tp("Set \"{col}\" → \"{value}\" for {n} visible record?|Set \"{col}\" → \"{value}\" for {n} visible records?", paths.length, { col, value }),
      { title: t("Bulk fill"), kind: "warning" }
    );
    if (!confirmed) return;
    // As with a card move: pending saves land first, and open editors get the new
    // text — or the open card's next save would write the old value back.
    for (const h of paneHandlesRef.current.values()) await h.flushSave();
    const written: string[] = [];
    const failed = new Set<string>();
    for (const path of paths) {
      try {
        const content = await readTextFile(path);
        // Non-destructive: only the `col` key is touched; list/multiline values of
        // other frontmatter keys (e.g. tags) are preserved verbatim.
        const newContent = setFmField(content, col, value);
        if (newContent === content) continue;
        await writeTextFile(path, newContent);
        vaultFileContents.set(path, newContent);
        for (const h of paneHandlesRef.current.values()) h.handleExternalChange(path, newContent);
        noteDatesEdited(path, newContent);
        written.push(path);
      } catch (e) { console.error(`Bulk fill failed for ${path}:`, e); failed.add(path); }
    }
    // A change like a card dropped into a column: automations judge the filled notes too
    // (together — a fill that would move many asks first).
    if (written.length) automations.notesChanged(written);
    if (failed.size) showToast(tp("Couldn't change {n} note|Couldn't change {n} notes", failed.size), "error");
    // The board shows what the files say: a note that couldn't be written keeps its value.
    const filled = new Set(paths.filter((p) => !failed.has(p)));
    setBaseRecords((prev) =>
      prev.map((r) => (filled.has(r._path) ? { ...r, [col]: value } : r))
    );
  };

  const getVisibleFiles = (items: VaultFile[]): string[] => {
    const result: string[] = [];
    items.forEach(f => {
      result.push(f.path);
      if (f.isDirectory && expandedFolders[f.path] && f.children) {
        result.push(...getVisibleFiles(f.children));
      }
    });
    return result;
  };

  const toggleFolder = (path: string) => {
    setExpandedFolders((prev) => ({ ...prev, [path]: !prev[path] }));
  };

  // Collapse-all if anything is open, otherwise expand every folder in the tree.
  const anyFolderExpanded = Object.values(expandedFolders).some(Boolean);
  const toggleAllFolders = () => {
    if (anyFolderExpanded) {
      setExpandedFolders({});
      return;
    }
    const all: Record<string, boolean> = {};
    const walk = (items: VaultFile[]) => {
      for (const it of items) {
        if (it.isDirectory) {
          all[it.path] = true;
          if (it.children) walk(it.children);
        }
      }
    };
    walk(files);
    setExpandedFolders(all);
  };

  // Toggle sidebar sort between name (A→Z) and creation date (newest first).
  // Re-scans so creation times are fetched on demand (only needed for "created").
  const cycleFileSort = () => {
    const next: FileSortMode = fileSort === "name" ? "created" : "name";
    fileSortRef.current = next; // set before loadFiles so the new scan uses it immediately
    setFileSort(next);
    void persistSetting("fileSort", next);
    if (vaultPath) void loadFiles(vaultPath);
  };

  // File counts for the folder badge. Always taken from the full tree, so a
  // filtered search view still shows what the folder really holds.
  const folderCounts = React.useMemo(() => countFilesByFolder(files), [files]);

  const renderFileList = (items: VaultFile[], depth = 0) => {
    return items.map((f) => {
      const isExpanded = expandedFolders[f.path];
      const isActive = activeFile === f.path;
      const isCut = clipboard?.path === f.path;
      const isDragOver = dragOverTarget === f.path;
      const customColor = itemColors[f.path];
      const tag = !f.isDirectory ? getFileTag(f.name) : null;
      const isSelected = selectedPaths.has(f.path);
      // A folder named "🔴 logs" renders the leading emoji AS the
      // folder icon and hides it from the label (explicit itemIcons still win).
      const emojiMatch = f.isDirectory
        ? /^(\p{Extended_Pictographic}\uFE0F?(?:\u200D\p{Extended_Pictographic}\uFE0F?)*)\s+(.+)$/u.exec(f.name)
        : null;
      const displayName = emojiMatch ? emojiMatch[2] : f.name;
      const ownIcon = itemIcons[f.path] && parseLineIcon(itemIcons[f.path]) !== "unknown" ? itemIcons[f.path] : undefined;
      const customIcon = ownIcon || emojiMatch?.[1];
      const icon: React.ReactNode = customIcon ? <ItemIcon value={customIcon} /> : (
        f.isDirectory
          ? (isExpanded ? <IconFolderOpen /> : <IconFolder />)
          : f.name.endsWith(".base") ? <IconKanban />
          : f.name.endsWith(".habits") ? <IconHabits />
          : f.name.endsWith(".node") ? <IconNodes />
          : isImageFile(f.name) ? <IconImage />
          : isPdfFile(f.name) ? <IconPdf />
          : <IconFile />
      );

      const iconClass = `file-icon${customIcon && !parseLineIcon(customIcon) ? " file-icon--emoji" : ""}`;

      // Renaming happens on the row itself — the name becomes a field in place, so the
      // item never jumps to the top of the sidebar and its position in the tree stays
      // readable. The row carries no click/drag handlers while it is a text field.
      if (renameTarget?.path === f.path) {
        return (
          <div key={f.path}>
            <div
              className={`file-item renaming ${f.isDirectory ? "directory" : ""} ${isSelected ? "selected" : ""} ${isActive ? "active" : ""}`}
              style={{ paddingLeft: rowIndent(depth) }}
            >
              <span className="file-twisty" aria-hidden="true">
                {f.isDirectory && <IconChevronRight />}
              </span>
              <span className={iconClass} style={customColor ? { color: customColor } : undefined}>{icon}</span>
              <form className="file-rename-form" onSubmit={handleRename}>
                <input
                  ref={renameInputRef}
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={handleRenameKeyDown}
                  onBlur={() => {
                    // The window going to the back (another app, the "already exists"
                    // dialog) isn't a click elsewhere: the field stays as it is.
                    if (!document.hasFocus()) return;
                    if (!renameValue.trim()) setRenameTarget(null); else void handleRename();
                  }}
                />
              </form>
            </div>
            {f.isDirectory && isExpanded && (f.children || showNewInput?.path === f.path) && (
              <div className="file-children" style={{ "--indent": depth } as React.CSSProperties}>
                {showNewInput?.path === f.path && renderNewInputRow(depth + 1)}
                {renderFileList(f.children ?? [], depth + 1)}
              </div>
            )}
          </div>
        );
      }

      return (
        <div key={f.path}>
          <div
            className={`file-item ${isActive ? "active" : ""} ${openPaths.has(f.path) || f.path === dockedPdf ? "open" : ""} ${f.isDirectory ? "directory" : ""} ${f.isDirectory && isExpanded ? "expanded" : ""} ${isCut ? "is-cut" : ""} ${isDragOver || fileDrop?.target === f.path ? "drag-over" : ""} ${isSelected ? "selected" : ""} ${f.path === flashedPath ? "flash" : ""}`}
            data-path={f.path}
            style={{ paddingLeft: rowIndent(depth) }}
            onMouseDown={(e) => {
              // Middle button opens on release; no autoscroll cursor (Windows).
              if (e.button === 1) { e.preventDefault(); return; }
              handleCustomDragStart(e, f.path, f.isDirectory);
            }}
            onAuxClick={(e) => {
              // Middle click → open in a new tab, like ⌘/Ctrl-click.
              if (e.button !== 1 || f.isDirectory || isPreviewFile(f.name) || f.name.endsWith(".base") || f.name.endsWith(".habits") || f.name.endsWith(".node")) return;
              e.preventDefault();
              paneHandlesRef.current.get(notePaneId())?.openFile(f.path, true);
              setLastSelectedPath(f.path);
              setSelectedPaths(new Set([f.path]));
            }}
            onMouseEnter={(e) => handleCustomMouseEnter(e, f.path)}
            onMouseUp={(e) => handleCustomDrop(e, f.path, f.isDirectory)}
            onClick={(e) => {
              fileListRef.current?.focus();
              const isOpenableFile = !f.isDirectory && !isPreviewFile(f.name) && !f.name.endsWith(".base") && !f.name.endsWith(".habits") && !f.name.endsWith(".node");
              // New-tab modifier: ⌘ on macOS (Ctrl+click is a native right-click there), Ctrl elsewhere
              const newTabKey = isMac ? e.metaKey : e.ctrlKey;
              // ⇧⌘/⇧Ctrl-click → open in a split pane to the right: the new-tab chord plus
              // Shift, the same as on page links (plain ⇧ stays range-select)
              if (newTabKey && e.shiftKey && isOpenableFile) {
                const paneId = notePaneId();
                if (paneHandlesRef.current.get(paneId)?.getActiveFile()) {
                  addPaneToLayout(paneId, f.path, "vertical");
                } else {
                  openFile(f);
                }
                setLastSelectedPath(f.path);
                setSelectedPaths(new Set([f.path]));
                return;
              }
              // ⌘/Ctrl-click → open in a new tab (browser-style)
              if (newTabKey && isOpenableFile) {
                paneHandlesRef.current.get(notePaneId())?.openFile(f.path, true);
                setLastSelectedPath(f.path);
                setSelectedPaths(new Set([f.path]));
                return;
              }
              // ⌘/Ctrl-click on folders/images/bases → multi-select toggle
              if (e.metaKey || e.ctrlKey) {
                setSelectedPaths((prev) => {
                  const next = new Set(prev);
                  if (next.has(f.path)) next.delete(f.path);
                  else { next.add(f.path); setLastSelectedPath(f.path); }
                  return next;
                });
                return;
              }
              // ⇧-click → range multi-select
              if (e.shiftKey && lastSelectedPath) {
                const visible = getVisibleFiles(searchResults ?? files);
                const start = visible.indexOf(lastSelectedPath);
                const end = visible.indexOf(f.path);
                // Select only — opening the clicked file here dragged multi-selected
                // files into the editor (and bypassed type routing: .habits/.base
                // landed in CM6 as raw text). ⌘-click toggle doesn't open either.
                if (start !== -1 && end !== -1) {
                  setSelectedPaths(new Set(visible.slice(Math.min(start, end), Math.max(start, end) + 1)));
                  return;
                }
              }
              setLastSelectedPath(f.path);
              setSelectedPaths(new Set([f.path]));
              if (f.isDirectory) toggleFolder(f.path);
              else if (conflictMap.has(f.path)) openMerge(f.path);
              else if (f.name.endsWith(".base")) openBase(f);
              else if (f.name.endsWith(".habits")) openHabits(f);
              else if (f.name.endsWith(".node")) openNodeFile(f);
              // The PDF already open isn't mounted again, so it doesn't take the keys itself
              // (PdfReader): its row gives them to it, as a note's row does to the note.
              else if (isPreviewFile(f.name)) openPreview(f.path, true);
              else openFile(f);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (selectedPaths.size > 1 && selectedPaths.has(f.path)) {
                setContextMenu({ x: e.clientX, y: e.clientY, path: f.path, isMulti: true });
              } else {
                setSelectedPaths(new Set([f.path]));
                setLastSelectedPath(f.path);
                setContextMenu({ x: e.clientX, y: e.clientY, path: f.path, isDirectory: f.isDirectory });
              }
            }}
          >
            {/* Twisty for folders; files get the same slot as a spacer so every
                name at one depth stays on the same vertical line. */}
            <span className="file-twisty" aria-hidden="true">
              {f.isDirectory && <IconChevronRight />}
            </span>
            <span className={iconClass} style={customColor ? { color: customColor } : undefined}>{icon}</span>
            <div className="file-name" style={customColor ? { color: customColor } : undefined}>
              <span className={(searchQuery && foldPath(f.name).includes(foldPath(searchQuery))) ? "search-match-name" : ""}>
                {displayName.replace(/\.(md|base|habits|node)$/, "")}
              </span>
              {f.matchSnippet && <span className="file-match-snippet">{f.matchSnippet}</span>}
            </div>
            {f.isDirectory && !!folderCounts.get(f.path) && (
              <span className="folder-count">{folderCounts.get(f.path)}</span>
            )}
            {tag && <span className="file-tag">{tag}</span>}
            {conflictMap.has(f.path) && <span className="file-tag file-tag--conflict">⚠ {t("conflict")}</span>}
            {originsWithConflict.has(f.path) && <span className="file-tag file-tag--has-conflict">⚠</span>}
          </div>
          {f.isDirectory && isExpanded && (f.children || showNewInput?.path === f.path) && (
            <div className="file-children" style={{ "--indent": depth } as React.CSSProperties}>
              {showNewInput?.path === f.path && renderNewInputRow(depth + 1)}
              {renderFileList(f.children ?? [], depth + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  // ─── Flat layout render (absolute positioning — prevents EditorPane remount on tree changes) ───
  // Props every editor pane shares — the layout panes and the kanban card pane.
  const paneSharedProps = (paneId: string) => ({
    vaultPath,
    pluginManagerRef,
    templateFieldsFor: (path: string) => fieldsForFolder(relFolder(dirOfPath(path)), fileTemplates),
    fileContentsMap: vaultFileContents,
    getVaultImages: () => vaultImagesRef.current,
    previewFiles: () => [...vaultImagesRef.current, ...vaultPdfsRef.current],
    onOpenPreview: openPreviewFile,
    onVaultFileAdded: (p) => {
      if (vaultImagesRef.current.includes(p)) return;
      vaultImagesRef.current = [...vaultImagesRef.current, p];
      notifyVaultImages();
    },
    onActiveFileChange: handlePaneActiveFileChange,
    onSwitchFile: (pId, path, spot) => {
      // A note already on screen in another pane: the link goes there. Opened here
      // instead, it showed twice — and beside a pinned tab it took a new tab of its own,
      // the clicked note left behind it. A spot in it is revealed in that pane.
      const there = otherPaneShowing(layoutTreeRef.current, pId, path, (id) => paneHandlesRef.current.get(id)?.getActiveFile());
      if (there) {
        // As a press in that pane would (its onFocus): the keys, inserts, path and counts.
        const shown = paneHandlesRef.current.get(there);
        keysPaneRef.current = there;
        activePaneIdRef.current = there;
        setActivePaneId(there);
        setActiveFile(path);
        setCharCount(shown?.getCharCount() ?? 0);
        if (spot) void shown?.switchFile(path, undefined, true, spot);
        else shown?.focus();
        return;
      }
      const handle = paneHandlesRef.current.get(pId);
      handle?.switchFile(path, undefined, true, spot);
    },
    onFmChange: handlePaneFmChange,
    spellcheck,
    onLinkShortcut: openLinkWindow,
    onStatsChange: (pId, st) => { statsByPaneRef.current.set(pId, st); setStatsTick((n) => n + 1); },
    onStatusChange: handlePaneStatusChange,
    // The same note in two panes is one text: an edit in one shows in the other at once,
    // and a save from one is the other's too (else its next save looked like a conflict).
    onLocalEdit: (pId, path, changes, content) => {
      for (const [id, h] of paneHandlesRef.current) if (id !== pId) h.mirrorEdit(path, changes, content);
    },
    onBlockLinksEdited: handleBlockLinksEdited,
    onSaved: (pId, path, content) => {
      for (const [id, h] of paneHandlesRef.current) if (id !== pId) h.adoptSaved(path, content);
      automations.noteChanged(path);
      noteDatesEdited(path, content);
    },
    // A pane opening a note reads it once the others wrote what they had of it: typed a
    // moment ago in one pane, the split opened next showed the note without it. (A text
    // one of them still couldn't write is the note's newest: it opens with that.)
    onBeforeRead: async (pId, path) => {
      const unwritten = await Promise.all([...paneHandlesRef.current].filter(([id]) => id !== pId).map(([, h]) => h.settleSave(path)));
      return unwritten.find((text) => text !== undefined);
    },
    onTabClosed: recordClosedTab,
    onEditAlarm: alarms.openEditor,
    onEditPageLink: editPageLink,
    onLinkContextMenu: (pId, info, x, y) => {
      setContextMenu(null);
      setAnkiCtxMenu({ text: "", sourceFile: null, x, y, paneId: pId, caret: info.to, selection: null, link: info });
    },
    onOpenInNewTab: (pId, path, spot) => void paneHandlesRef.current.get(pId)?.openFile(path, true, spot),
    onBlockBacklinks: showBacklinks,
    onEditTableCol: (pId, target) => setTableColEditor({ paneId: pId, target }),
    onCreateLinkedNote: createLinkedNote,
    // "/" puts its inserts into this pane's editor, where it was typed — a template, a page
    // link or an alarm too, inserted once their picker is done (insertTarget.ts).
    slashCommands: pinCommands(slashMenuCommands, () => { keysPaneRef.current = paneId; }),
    onSelectionContextMenu: (text, x, y) => {
      const pane = paneHandlesRef.current.get(paneId);
      const src = pane?.getActiveFile() ?? null;
      // The offsets are read here, while the selection is still the one
      // that was right-clicked — a later read would see wherever the
      // caret has gone since.
      const sel = pane?.getEditorView()?.state.selection.main;
      setAnkiCtxMenu({
        text, sourceFile: src, x, y, paneId, caret: sel?.head ?? 0,
        selection: sel && !sel.empty && text ? { paneId, from: sel.from, to: sel.to, text } : null,
      });
    },
  }) satisfies Partial<React.ComponentProps<typeof EditorPane>>;

  const renderLayoutFlat = () => {
    const paneRects = new Map<string, PaneRect>();
    computePaneRects(layoutTree, { left: 0, top: 0, width: 100, height: 100 }, paneRects);
    const dividerSpecs: DividerSpec[] = [];
    computeDividerSpecs(layoutTree, { left: 0, top: 0, width: 100, height: 100 }, dividerSpecs);
    const leafIds = getLeafIds(layoutTree);
    // Stable sort by pane number so React never sees DOM order changes when the
    // layout tree reorders leaves. React 19 StrictMode re-runs effects on fibers
    // it marks as "moved" (lastPlacedIndex algorithm), which destroys CM6 views.
    // CSS absolute positioning determines visual position — DOM order is irrelevant.
    const sortedLeafIds = [...leafIds].sort((a, b) =>
      parseInt(a.slice(5), 10) - parseInt(b.slice(5), 10)
    );
    // `isDragging` here is the sidebar-drag state; a sidebar *file* (not folder) dragged
    // over the editor should also surface the pane drop zones.
    const draggingSidebarFile = isDragging && !!draggedItemRef.current && !draggedItemIsDirRef.current;
    const dropZonesActive = draggedTab !== null || draggingSidebarFile;
    const showCenterZone = draggedTab !== null || draggingSidebarFile;
    // Split edges only for a note: a PDF, picture, board… can't be a pane. Without a note
    // the whole pane is the center — the item opens in its own view (a picture links).
    const carried = draggingSidebarFile ? draggedFilesRef.current : [];
    const splitEdges = draggedTab !== null || carried.some((p) => /\.md$/i.test(p));
    const linksHere = carried.some((p) => /\.md$/i.test(p) || isImageFile(p));
    return (
      <>
        {sortedLeafIds.map(paneId => {
          const rect = paneRects.get(paneId) ?? { left: 0, top: 0, width: 100, height: 100 };
          return (
            <div
              key={paneId}
              className="pane-slot"
              data-node-id={paneId}
              data-pane-id={paneId}
              style={{
                position: "absolute",
                left: `${rect.left}%`, top: `${rect.top}%`,
                right: `${100 - rect.left - rect.width}%`, bottom: `${100 - rect.top - rect.height}%`,
                opacity: 1,
              }}
            >
              <EditorPane
                ref={(handle) => {
                  if (handle) paneHandlesRef.current.set(paneId, handle);
                  else paneHandlesRef.current.delete(paneId);
                }}
                paneId={paneId}
                {...paneSharedProps(paneId)}
                isActive={activePaneId === paneId}
                onFocus={() => {
                  // A press here: inserts go here too, though the keys stayed elsewhere.
                  keysPaneRef.current = paneId;
                  if (activePaneIdRef.current !== paneId) {
                    const handle = paneHandlesRef.current.get(paneId);
                    const file = handle?.getActiveFile() ?? null;
                    dlog(`[focus] pane ${paneId} focused (was ${activePaneIdRef.current}) → activeFile=${file}`);
                    console.trace(`[focus] call stack`);
                    activePaneIdRef.current = paneId;
                    setActivePaneId(paneId);
                    setActiveFile(file);
                    setCharCount(handle?.getCharCount() ?? 0);
                  }
                }}
                onAddPane={(path, dir) => addPaneToLayout(paneId, path, dir)}
                onTabDragStart={(path) => startTabDrag(paneId, path)}
                tabDropGap={dropTarget?.zone === "tabbar" && dropTarget.paneId === paneId ? dropTarget.gap : null}
              />
            </div>
          );
        })}
        {/* Drop zones — visible only while dragging */}
        {dropZonesActive && leafIds
          .flatMap(paneId => {
            const r = paneRects.get(paneId)!;
            const inset = (l: number, t: number, w: number, h: number) => ({
              left: `${l}%`, top: `${t}%`,
              right: `${100 - l - w}%`, bottom: `${100 - t - h}%`,
            });
            // A note dragged from the sidebar is mostly dropped into the text (a link), so
            // its split edges are thin; a tab's are a quarter of the pane.
            const e = !splitEdges ? 0 : draggingSidebarFile ? 0.12 : 0.25;
            const zones = [
              { zone: "left"   as const, style: inset(r.left,                       r.top,                        r.width * e, r.height)     },
              { zone: "right"  as const, style: inset(r.left + r.width * (1 - e),   r.top,                        r.width * e, r.height)     },
              { zone: "top"    as const, style: inset(r.left,                       r.top,                        r.width,     r.height * e) },
              { zone: "bottom" as const, style: inset(r.left,                       r.top + r.height * (1 - e),   r.width,     r.height * e) },
              // Center: a tab moves into this pane; a sidebar note is linked into its text
              // (opened, when the pane has no note).
              ...(showCenterZone ? [{ zone: "center" as const, style: inset(r.left + r.width * e, r.top + r.height * e, r.width * (1 - 2 * e), r.height * (1 - 2 * e)) }] : []),
            ].filter((z) => splitEdges || z.zone === "center");
            return zones.map(z => (
              <div
                key={`drop-${paneId}-${z.zone}`}
                className={`pane-drop-zone pane-drop-zone--${z.zone}${dropTarget?.paneId === paneId && dropTarget.zone === z.zone ? " pane-drop-zone--active" : ""}`}
                style={{ position: "absolute", zIndex: 200, ...z.style }}
                data-drop-pane={paneId}
                data-drop-zone={z.zone}
                onMouseUp={(e) => handleSidebarFileZoneDrop(paneId, z.zone, { x: e.clientX, y: e.clientY })}
                data-hint={z.zone === "center" && draggingSidebarFile ? (linksHere && paneHandlesRef.current.get(paneId)?.getActiveFile() ? t("Drop to link it here") : t("Drop to open it here")) : undefined}
              />
            ));
          })
        }
        {dividerSpecs.map(spec => (
          <div
            key={spec.id}
            className={`pane-resize-handle pane-resize-handle--${spec.dir === "horizontal" ? "horizontal" : "vertical"}`}
            style={spec.style}
            onMouseDown={(e) => handleDividerResizeStart(e, spec.splitId, spec.index, spec.dir)}
          />
        ))}
      </>
    );
  };

  // A kanban card's pane steps through the history of the pane under its board (navigateHistory).
  const activeNavHistory = navHistoryRef.current.get(layoutPaneFor(activePaneId, CARD_PANE, preCardPaneRef.current, getLeafIds(layoutTree))) ?? emptyNavHistory();
  const navButtons = (
    <>
      <button
        className={`icon-btn ${sidebarVisible ? "is-open" : ""}`}
        title={sidebarVisible ? t("Hide sidebar") : t("Show sidebar")}
        onClick={() => setSidebarVisible((v) => !v)}
      >
        <LucidePanelLeft open={sidebarVisible} />
      </button>
      <button className="icon-btn" title={t("Back (⌘⌥←)")} disabled={!canNav(activeNavHistory, -1)} onClick={() => navigateHistory(-1)}><LucideArrowLeft /></button>
      <button className="icon-btn" title={t("Forward (⌘⌥→)")} disabled={!canNav(activeNavHistory, 1)} onClick={() => navigateHistory(1)}><LucideArrowRight /></button>
    </>
  );

  // Foot of the sidebar: new kanban, habit-tracker and node files, file templates,
  // Focus, asking the notes (AI). Inserting a table, alarm, page link, drawing or sheet is in "/" and ⌘P.
  // Icons alone; the name and what it does are the tooltip.
  const vaultTool = (name: string, hint: string, icon: React.ReactNode, onClick: () => void, extra?: { active?: boolean; count?: number | null }) => (
    <button className={`sidebar-tool${extra?.active ? " active" : ""}`} title={`${name}\n${hint}`} aria-label={name} onClick={onClick}>
      {icon}
      {extra?.count != null && <span className="sidebar-tool-count">{extra.count}</span>}
    </button>
  );
  const vaultTools = (
    <div className="sidebar-tools">
      {vaultPath && (
        <>
          {vaultTool(t("Kanban"), t("New .base file — a folder of notes as a kanban board or a table"), <IconKanban />, () => startNewInput("base", vaultPath))}
          {vaultTool(t("Habits"), t("New .habits file — a daily streak tracker"), <IconHabits />, () => startNewInput("habits", vaultPath))}
          {vaultTool(t("Node"), t("New .node file — rules that move, tag, rename and list notes for you"), <IconNodes />, () => startNewInput("node", vaultPath))}
        </>
      )}
      {vaultTool("YAML", t("YAML fields new notes start with, per folder"), <Lucide name="braces" />,
        () => { fileTemplatesSnapshotRef.current = fileTemplates; setShowTemplateEditor(true); },
        { count: fileTemplates.length || null })}
      {vaultTool(focus.left !== null ? `${t("Focus")} — ${t("{m} min", { m: focus.left })}` : t("Focus"),
        focus.session ? t("Leave Focus (or press Esc twice)") : t("Full screen, the sound and alarms quiet, with a timer"),
        focus.left !== null ? <span className="sidebar-tool-minutes">{focus.left}</span> : <Lucide name="timer" />,
        () => (focus.session ? void focus.leave() : openFocusModal()),
        { active: !!focus.session })}
      {vaultPath && vaultTool(t("AI"), t("Ask about your notes, improve a text, make a board, an automation or a reminder ({keys})", { keys: isMac ? "⌘J" : "Ctrl+J" }), <Lucide name="sparkles" />,
        () => (ai.open ? closeAi() : openAi()), { active: ai.open })}
      {ANKI_ENABLED && (
        <button
          className="sidebar-tool"
          title="Flashcards (Anki trainer)"
          onClick={() => setShowAnki(true)}
        >
          <Lucide name="graduation-cap" />
        </button>
      )}
    </div>
  );

  const vaultDisplayName = vaultPath ? (vaultPath.split(/[\\/]/).filter(Boolean).pop() ?? "vault") : null;
  const displayedFiles = searchResults ?? files;
  const habitsFileActive = activeHabits !== null && activeFile === activeHabits.path;
  const nodeFileActive = activeNode !== null && activeFile === activeNode.path;
  const showEmptyState = !activeFile && !activeBaseConfig;
  // The PDF reader on screen, docked or over the area; a docked one under a picture, a
  // board, a tracker or a canvas is hidden in place (`dockAway`).
  const pdfShown = pdfOnScreen(dockedPdf, activeImagePath, isPdfFile);
  const dockAway = !!dockedPdf && !!(activeImagePath || activeBaseConfig || habitsFileActive || nodeFileActive);
  const dockCss = dockWidthCss(dockWidth);

  // ─── Render ───
  // A click anywhere closes a menu, only one that is open: a same-value set right after an
  // App update can't bail out early, so every click (the release of a PDF text drag too)
  // re-ran the whole App.
  return (
    <div className={`app ${isDragging ? "is-dragging" : ""}`} onClick={() => { if (contextMenu) setContextMenu(null); if (ankiCtxMenu) setAnkiCtxMenu(null); }}>
      {/* SIDEBAR */}
      <aside
        className={`sidebar ${sidebarVisible ? "" : "sidebar--hidden"}`}
        style={sidebarVisible ? { width: sidebarWidth, minWidth: sidebarWidth } : undefined}
      >
        <div className="sidebar-header">
          <button onClick={openVault} title={t("Open vault")}><LucideFolderOpen /></button>
          {vaultPath && (
            <>
              <span className="toolbar-sep" />
              <button onClick={() => startNewInput("file", vaultPath)} title={t("New file")}><LucideFilePlus /></button>
              <button onClick={() => startNewInput("folder", vaultPath)} title={t("New folder")}><LucideFolderPlus /></button>
              <span className="toolbar-sep" />
              <button
                onClick={toggleAllFolders}
                title={anyFolderExpanded ? t("Collapse all folders") : t("Expand all folders")}
              >
                {anyFolderExpanded ? <LucideChevronsDownUp /> : <LucideChevronsUpDown />}
              </button>
              <button
                onClick={cycleFileSort}
                title={fileSort === "name" ? t("Sort: name (A→Z) — click to switch") : t("Sort: date created (newest first) — click to switch")}
              >
                {fileSort === "name" ? <LucideArrowDownAZ /> : <LucideClock />}
              </button>
            </>
          )}
          <button
            className="sidebar-header-end"
            onClick={() => setShowSettings("editor")}
            title={t("Settings")}
          >
            <LucideSettings />
          </button>
        </div>

        {vaultPath && (
          <div className="search-bar">
            <span className="search-bar-icon"><LucideSearch /></span>
            <input
              ref={searchInputRef}
              placeholder={t("Search...")}
              value={searchQuery}
              onChange={(e) => handleSearch(e.target.value)}
              // Esc drops the search: clears the query (full tree back) and leaves the box.
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                handleSearch("");
                e.currentTarget.blur();
              }}
            />
          </div>
        )}

        <div
          ref={fileListRef}
          className="file-list"
          tabIndex={0}
          onContextMenu={(e) => {
            // Rows handle their own menu; the empty area below them is the vault root.
            if (e.target !== e.currentTarget || !vaultPath) return;
            e.preventDefault();
            setContextMenu({ x: e.clientX, y: e.clientY, path: vaultPath, isDirectory: true, isRoot: true });
          }}
          onMouseEnter={(e) => vaultPath && handleCustomMouseEnter(e, vaultPath)}
          onMouseUp={(e) => vaultPath && handleCustomDrop(e, vaultPath, true)}
          // Clicking the empty area below the list drops the selection (file-manager
          // behaviour); a click on a row bubbles up here, hence the target check.
          onClick={(e) => {
            if (e.target !== e.currentTarget) return;
            if (droppedJustNowRef.current) { droppedJustNowRef.current = false; return; }
            setSelectedPaths((prev) => (prev.size > 0 ? new Set() : prev));
            setLastSelectedPath(null);
          }}
        >
          {showNewInput && showNewInput.path === vaultPath && renderNewInputRow(0)}
          {displayedFiles.length > 0
            ? renderFileList(displayedFiles)
            : <div className="empty-sidebar-msg">{vaultPath ? t("No files") : t("Open a vault to start")}</div>
          }
        </div>

        {vaultTools}
      </aside>

      {/* Sidebar divider */}
      <div
        className={`sidebar-divider ${sidebarVisible ? "" : "sidebar-divider--collapsed"}`}
        onMouseDown={sidebarVisible ? handleSidebarResizeStart : undefined}
      />

      {/* MAIN */}
      <main className="editor-wrapper">
        {/* Alarm banners: fired @⏰ alarms, on top of everything in the editor area */}
        {!focus.session?.prefs.silenceAlarms && alarms.due.map((a) => (
          <div key={a.key} className="alarm-banner" role="alert">
            <span className="alarm-banner-text" title={a.text || a.path}>
              @⏰ {formatAlarmTime(a.time)}{a.text ? ` — ${a.text}` : ""}
            </span>
            <div className="alarm-banner-actions">
              <button className="alarm-banner-btn" onClick={() => alarms.open(a)}>{t("Open")}</button>
              <button className="alarm-banner-btn" onClick={() => alarms.snooze(a)}>{t("Snooze 10 min")}</button>
              <button className="alarm-banner-btn alarm-banner-close" title={t("Dismiss")} onClick={() => alarms.dismiss(a.key)}>✕</button>
            </div>
          </div>
        ))}

        {/* Breadcrumb */}
        {activeFile && vaultPath ? (
          <div className="breadcrumb">
            {navButtons}
            <span className="breadcrumb-path">
              {getBreadcrumb(vaultPath, activeFile).join("/")}
            </span>
          </div>
        ) : (
          <div className="breadcrumb">
            {navButtons}
          </div>
        )}

        <div className="main-content-split">
          {activeBaseConfig && vaultPath && (
            <div className="base-panel">
              <BaseView
                config={activeBaseConfig}
                records={baseRecords}
                folders={baseFolders}
                onOpenFile={openBaseFile}
                groupBy={baseGroupBy}
                onGroupByChange={handleBaseGroupByChange}
                view={baseView}
                onViewChange={handleBaseViewChange}
                filter={baseFilter}
                onFilterChange={setBaseFilter}
                sortKey={baseSortKey}
                sortDir={baseSortDir}
                onSortChange={(key, dir) => { setBaseSortKey(key); setBaseSortDir(dir); }}
                folderFilterMode={activeBaseConfig.folderFilterMode ?? "include"}
                folderFilter={activeBaseConfig.folderFilter ?? []}
                onFolderFilterChange={handleFolderFilterChange}
                activeFilePath={activeFile}
                folderLabel={boardFolderRel || vaultDisplayName || undefined}
                templateFields={boardTemplateFields}
                templateFieldsFor={(p) => fieldsForFolder(relFolder(dirOfPath(p)), fileTemplates)}
                onBulkFill={handleBulkFill}
                sortBy={baseCardSort}
                onSortByChange={handleBaseCardSortChange}
                sortByDir={baseCardSortDir}
                onSortByDirChange={handleBaseCardSortDirChange}
                cardOrder={baseCardOrder}
                onCardOrderChange={handleBaseCardOrderChange}
                onMoveCard={(path, field, value) => void handleBaseMoveCard(path, field, value)}
                onCreateCard={handleCreateCard}
                onCardAction={handleCardAction}
                lookOf={(p) => ({ color: itemColors[p], icon: itemIcons[p] })}
              />
            </div>
          )}

          {activeBaseConfig && vaultPath && cardPath && (
            <div className="pane-resize-handle pane-resize-handle--vertical base-card-divider" onMouseDown={handleCardResizeStart} onDoubleClick={resetCardShare} />
          )}

          {activeBaseConfig && cardPath && (
            <div className="base-card-pane" ref={cardPaneRef} style={{ width: cardWidthCss(cardShare) }}>
              <EditorPane
                ref={(handle) => {
                  if (handle) paneHandlesRef.current.set(CARD_PANE, handle);
                  else paneHandlesRef.current.delete(CARD_PANE);
                }}
                paneId={CARD_PANE}
                {...paneSharedProps(CARD_PANE)}
                isActive={activePaneId === CARD_PANE}
                onFocus={activateCardPane}
              />
            </div>
          )}

          {habitsFileActive && activeHabits && (
            <HabitsView
              key={activeHabits.path}
              path={activeHabits.path}
              content={activeHabits.content}
              onSave={saveHabits}
            />
          )}

          {nodeFileActive && activeNode && vaultPath && (
            <NodeView
              key={activeNode.path}
              path={activeNode.path}
              content={activeNode.content}
              vaultPath={vaultPath}
              folders={allFolderPaths}
              notes={automationNotes}
              templates={fileTemplates}
              noteTemplates={automationTemplates}
              onSave={(text) => {
                const saving = saveNodeFile(activeNode.path, text);
                nodeWriteRef.current = saving;
                return saving;
              }}
              preview={(graph) => automations.preview(graph, activeNode.path)}
              onUndoRun={(at) => void automations.undoRun(activeNode.path, at)}
              onRedo={(node, paths) => automations.redoNotes(activeNode.path, node, paths)}
              runNow={(graph) => automations.runNow(activeNode.path, graph)}
              log={automations.logs[activeNode.path] ?? []}
              onOpenNote={(p) => { setActiveNode(null); openNoteInActivePane(p); }}
            />
          )}

          {/* The PDF reader's one place (pdfOnScreen): over the whole area, or docked left of
              the panes, beside the notes — the same reader either way, so moving it across
              keeps its document, zoom and place. Hidden in place while a picture, a board, a
              tracker or a canvas takes the area: as wide as it was (the negative margin gives
              its room back), so it keeps its size and place then too. */}
          {pdfShown && (
            <div
              ref={dockRef}
              className={`pdf-dock${pdfShown.docked ? "" : " pdf-dock--full"}${dockAway ? ` ${PDF_AWAY}` : ""}`}
              style={pdfShown.docked ? { width: dockCss, marginRight: dockAway ? `calc(-1 * ${dockCss})` : undefined } : undefined}
            >
              {/* A reader that throws (a crafted file, a bug) or a chunk that can't load shows
                  "couldn't open" here: uncaught, React unmounted the whole app for it. */}
              <PdfErrorBoundary path={pdfShown.path} reloadKey={pdfReloadKey} onClose={pdfShown.docked ? onDockClose : undefined}>
                <React.Suspense fallback={<PdfLoading />}>
                  <PdfViewer
                    path={pdfShown.path}
                    vaultRoot={vaultPath ?? ""}
                    reloadKey={pdfReloadKey}
                    docked={pdfShown.docked}
                    onToggleDock={onDockToggle}
                    onClose={onDockClose}
                  />
                </React.Suspense>
              </PdfErrorBoundary>
            </div>
          )}
          {pdfShown?.docked && !dockAway && (
            <div className="pane-resize-handle pane-resize-handle--vertical pdf-dock-divider" onMouseDown={handleDockResizeStart} />
          )}

          {activeImagePath && !isPdfFile(activeImagePath) && <ImagePreview path={activeImagePath} />}

          {/* Panes container */}
          <div
            className={`panes-container${activeBaseConfig || habitsFileActive || nodeFileActive || activeImagePath ? " panes-hidden" : ""}`}
            ref={panesRootRef}
          >
            {renderLayoutFlat()}
          </div>
        </div>

        {showEmptyState && (
          // Beside a docked PDF it covers the panes' side only.
          <div className="empty-state-container" style={pdfShown?.docked && !dockAway ? { left: `calc(${dockCss} + ${DOCK_DIVIDER}px)` } : undefined}>
            <div className="empty-state-logo" />
            <div className="empty-state-phrase">EDIT YOUR LIFE</div>
            {/* No note open: the ways on, not just the logo — a new note, a note by
                name, the ones opened last. */}
            {vaultPath && (() => {
              const recent = recentlyVisited(20).filter((p) => allNotePaths.includes(p)).slice(0, 5);
              return (
                <div className="empty-state-actions">
                  <button className="empty-state-btn" onClick={() => setQuickOpenMode("new")}>
                    {t("New note")}<kbd>{isMac ? "⌘N" : "Ctrl+N"}</kbd>
                  </button>
                  <button className="empty-state-btn" onClick={() => setQuickOpenMode("open")}>
                    {t("Open a note")}<kbd>{isMac ? "⌘O" : "Ctrl+O"}</kbd>
                  </button>
                  {recent.length > 0 && (
                    <div className="empty-state-recent">
                      <div className="empty-state-recent-title">{t("Recent")}</div>
                      {recent.map((p) => (
                        <button key={p} className="empty-state-note" onClick={() => openNoteInActivePane(p)} title={p}>
                          {(p.split("/").pop() ?? p).replace(/\.md$/i, "")}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* Status bar */}
        <div className="statusbar">
          {activeFile && (!activeBaseConfig || activeFile !== lastBaseFileRef.current) && !habitsFileActive && !nodeFileActive && !activeImagePath && (() => {
            const st = statsByPaneRef.current.get(activePaneId);
            if (!st) return <span className="status-item">{tp("{n} char|{n} chars", charCount)}</span>;
            return (
              <span className="status-item">
                {st.selChars > 0
                  ? `${tp("{n} word selected|{n} words selected", st.selWords)} · ${tp("{n} char|{n} chars", st.selChars)}`
                  : `${tp("{n} word|{n} words", st.words)} · ${tp("{n} char|{n} chars", st.chars)}`}
              </span>
            );
          })()}
          {activeFile && (() => {
            const dates = noteDatesFor(activeFile);
            if (!dates) return null;
            const fmt = new Intl.DateTimeFormat(getLang(), { day: "2-digit", month: "2-digit", year: "numeric" });
            const day = (d: string) => fmt.format(dayStart(d));
            return (
              <span className="status-item">
                {[
                  dates.c ? t("created {date}", { date: day(dates.c) }) : dates.s ? t("known since {date}", { date: day(dates.s) }) : null,
                  dates.e ? t("edited {date}", { date: day(dates.e) }) : null,
                ].filter(Boolean).join(" · ")}
              </span>
            );
          })()}
          <span className="status-spacer" />
          {vaultPath && <span className="status-item">◈ {vaultDisplayName}</span>}
        </div>
      </main>

      {ai.called > 0 && (
        // Another vault — another conversation: its cards and links are of this one.
        <AiPanel
          key={vaultPath ?? ""}
          open={ai.open}
          called={ai.called}
          look={lookForAi}
          shown={[activeFile, activePaneId, cardPath, activeImagePath, activeBaseConfig ? "board" : ""].join("\n")}
          movesRef={aiMovesRef}
          provider={aiProviderRef.current}
          ready={aiReady}
          model={aiModelNow}
          onModelChange={handleAiModelChange}
          onOpenSettings={() => setShowSettings("plugins")}
          vaultPath={vaultPath}
          skipFolders={[LOG_DIR_NAME]}
          readVault={readVaultForAi}
          onApply={handleAiApply}
          onInsert={handleAiInsert}
          onReplace={handleAiReplace}
          onSaveNote={(title, body) => { void handleAiSaveNote(title, body); }}
          onOpenNote={handleAiOpenNote}
          onOpenPath={openByPath}
          onClose={closeAi}
        />
      )}

      {/* Command palette — Cmd/Ctrl+P. Insert Checkbox converts a multi-line selection to a checklist. */}
      <CommandPalette
        isOpen={isCommandPaletteOpen}
        commands={paletteCommands}
        onClose={() => setIsCommandPaletteOpen(false)}
      />

      {/* Template picker */}
      <TemplatePicker
        isOpen={isTemplatePickerOpen}
        templatesFolder={templatesDir}
        onInsert={handleTemplateInsert}
        onClose={() => setIsTemplatePickerOpen(false)}
      />

      <QuickOpen
        mode={quickOpenMode}
        paths={quickOpenMode === "move" ? moveFolders : allNotePaths}
        vaultPath={vaultPath ?? ""}
        title={movePicked.length === 1
          ? t("Move “{name}” to", { name: movePicked[0].slice(movePicked[0].lastIndexOf("/") + 1).replace(/\.(md|base|habits|node)$/, "") })
          : tp("Move {n} item to|Move {n} items to", movePicked.length)}
        onOpen={(path) => (quickOpenMode === "move" ? void movePickedTo(path) : quickOpenMode === "link" ? insertPageLink(path) : openNoteInActivePane(path))}
        onCreate={(name) => void createNoteInRoot(name)}
        recent={quickOpenMode ? recentlyVisited() : undefined}
        onClose={() => setQuickOpenMode(null)}
      />

      <BlockPicker
        open={blockPickerOpen}
        currentPath={blockLinkTargetRef.current ? paneHandlesRef.current.get(blockLinkTargetRef.current.paneId)?.getActiveFile() ?? null : null}
        notes={() => allNotePaths.map((path) => ({ path, content: liveNoteText(path) ?? "" }))}
        onPick={(pick) => void insertBlockLink(pick)}
        onClose={() => setBlockPickerOpen(false)}
      />

      {backlinks && (
        <>
          <div className="backlinks-backdrop" onMouseDown={() => setBacklinks(null)} />
          <div
            className="context-menu backlinks-menu"
            ref={clampPopupToViewport}
            style={{ top: toCssPx(backlinks.y), left: toCssPx(backlinks.x) }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="backlinks-title">{t("Links to this block")}</div>
            {backlinks.items.length === 0 && (
              <>
                <div className="backlinks-empty">{t("No link points here — the mark was left by a copied link")}</div>
                <div className="context-menu-sep" />
                <div className="context-menu-item" onClick={() => removeBlockMark(backlinks.paneId, backlinks.id)}>
                  {t("Remove the mark")}
                </div>
              </>
            )}
            {backlinks.items.map((it, i) => (
              <div key={i} className="context-menu-item" onClick={() => openBacklink(backlinks.paneId, it)}>
                <span className="backlinks-note">{noteNameOf(it.path)}</span>
                <span className="backlinks-label">{it.label}</span>
              </div>
            ))}
          </div>
        </>
      )}

      {/* Context menu */}
      {contextMenu && (
        <div
          className="context-menu"
          ref={clampPopupToViewport}
          style={{ top: toCssPx(contextMenu.y), left: toCssPx(contextMenu.x) }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.isMulti ? (<>
            <div className="context-menu-item" onClick={() => { openMovePicker(Array.from(selectedPaths)); setContextMenu(null); }}><Lucide name="folder-input" />{t("Move to…")}</div>
            <div className="context-menu-item delete" onClick={() => { void deleteMultiple(Array.from(selectedPaths)); setContextMenu(null); }}>
              <Lucide name="trash-2" />{tp("Delete {n} item|Delete {n} items", selectedPaths.size)}
            </div>
          </>) : (
            <>
              {contextMenu.isDirectory && (
                <>
                  <div className="context-menu-item" onClick={() => { startNewInput("file", contextMenu.path); setContextMenu(null); }}><Lucide name="file-plus" />{t("New file")}</div>
                  <div className="context-menu-item" onClick={() => { startNewInput("folder", contextMenu.path); setContextMenu(null); }}><Lucide name="folder-plus" />{t("New folder")}</div>
                  <div className="context-menu-item" onClick={() => { startNewInput("base", contextMenu.path); setContextMenu(null); }}><Lucide name="square-kanban" />{t("New kanban")}</div>
                  {/* Not into the cut folder itself or a folder inside it. */}
                  {clipboard && !isAtOrUnder(contextMenu.path, clipboard.path) && (
                    <div className="context-menu-item" onClick={() => { handlePaste(contextMenu.path); setContextMenu(null); }}><Lucide name="clipboard-paste" />{t("Paste here")}</div>
                  )}
                  <div className="context-menu-sep" />
                  <div className="context-menu-item" onClick={() => { void revealInFolder(contextMenu.path); setContextMenu(null); }}><Lucide name="folder-search" />{revealLabel}</div>
                  {!contextMenu.isRoot && <div className="context-menu-sep" />}
                </>
              )}
              {!contextMenu.isRoot && (<>
              {!contextMenu.isDirectory && (
                <>
                  {clipboard && !isAtOrUnder(contextMenu.path, clipboard.path) && (
                    <div className="context-menu-item" onClick={() => {
                      handlePaste(contextMenu.path.substring(0, contextMenu.path.lastIndexOf("/")));
                      setContextMenu(null);
                    }}><Lucide name="clipboard-paste" />{t("Paste here")}</div>
                  )}
                  {/* Panes hold notes: a board, tracker or automation opened in one was its
                      raw YAML/JSON, autosaved as typed — as a click, ⌘-click or middle click
                      already knew. */}
                  {!isPreviewFile(contextMenu.path) && !/\.(base|habits|node)$/.test(contextMenu.path) && (
                    <>
                      <div className="context-menu-item" onClick={() => { void paneHandlesRef.current.get(notePaneId())?.openFile(contextMenu.path, true); setContextMenu(null); }}>
                        <Lucide name="square-plus" />{t("Open in new tab")}
                      </div>
                      <div className="context-menu-item" onClick={() => { addPaneToLayout(notePaneId(), contextMenu.path, "vertical"); setContextMenu(null); }}>
                        <Lucide name="panel-right" />{t("Open in right pane")}
                      </div>
                      <div className="context-menu-item" onClick={() => { addPaneToLayout(notePaneId(), contextMenu.path, "horizontal"); setContextMenu(null); }}>
                        <Lucide name="panel-bottom" />{t("Open below")}
                      </div>
                      <div className="context-menu-sep" />
                    </>
                  )}
                  {/* A PDF beside the notes: the reader on the left, the panes on the right. */}
                  {isPdfFile(contextMenu.path) && (
                    <>
                      <div className="context-menu-item" onClick={() => { dockPdf(contextMenu.path); setContextMenu(null); }}><Lucide name="panel-right" />{t("Open to the side")}</div>
                      <div className="context-menu-sep" />
                    </>
                  )}
                  {/\.md$/i.test(contextMenu.path) && (
                    <div className="context-menu-item" onClick={() => { void copyNoteLink(contextMenu.path); setContextMenu(null); }}><Lucide name="link" />{t("Copy link")}</div>
                  )}
                  {/* The automations with a "From ⌘P" block run on the note picked here too —
                      where a file is acted on, as Finder's quick actions. Many fold away. */}
                  {/\.md$/i.test(contextMenu.path) && (() => {
                    const graphs = automationsRef.current?.commandGraphs() ?? [];
                    if (!graphs.length) return null;
                    const items = graphs.map((g) => (
                      <div key={g.path} className={`context-menu-item${graphs.length > 3 ? " context-menu-item--sub" : ""}`} onClick={() => {
                        void automationsRef.current?.runCommand(contextMenu.path, g.path);
                        setContextMenu(null);
                      }}><Lucide name="play" />{t("Run “{name}”", { name: g.name })}</div>
                    ));
                    return (
                      <>
                        <div className="context-menu-sep" />
                        {graphs.length <= 3 ? items : (
                          <>
                            <div className="context-menu-item" onClick={(e) => {
                              setContextMenu({ ...contextMenu, runOpen: !contextMenu.runOpen });
                              // Grown by the rows folded out: back inside the window.
                              const menu = e.currentTarget.closest<HTMLDivElement>(".context-menu");
                              requestAnimationFrame(() => clampPopupToViewport(menu));
                            }}>
                              <Lucide name="workflow" />{t("Automations")} <span className="context-menu-kbd">{contextMenu.runOpen ? "▾" : "▸"}</span>
                            </div>
                            {contextMenu.runOpen && items}
                          </>
                        )}
                        <div className="context-menu-sep" />
                      </>
                    );
                  })()}
                  <div className="context-menu-item" onClick={() => { void revealInFolder(contextMenu.path); setContextMenu(null); }}><Lucide name="folder-search" />{revealLabel}</div>
                  <div className="context-menu-sep" />
                </>
              )}
              <div className="context-menu-item" onClick={() => {
                setClipboard({ path: contextMenu.path, isDirectory: !!contextMenu.isDirectory });
                setContextMenu(null);
              }}><Lucide name="scissors" />{t("Cut")}</div>
              <div className="context-menu-item" onClick={() => { openMovePicker([contextMenu.path]); setContextMenu(null); }}><Lucide name="folder-input" />{t("Move to…")}</div>
              {!contextMenu.isDirectory && (
                <div className="context-menu-item" onClick={() => { void duplicateFile(contextMenu.path); setContextMenu(null); }}><Lucide name="copy-plus" />{t("Duplicate")}</div>
              )}
              <div className="context-menu-item" onClick={() => {
                const name = contextMenu.path.split("/").pop() || "";
                // A folder's name is all name ("Notes.md" stays whole: Enter changes nothing).
                const initial = contextMenu.isDirectory ? name : name.replace(/\.(md|base|habits|node)$/, "");
                setRenameTarget({ path: contextMenu.path, oldName: name, initial });
                setRenameValue(initial);
                setContextMenu(null);
              }}><Lucide name="pencil" />{t("Rename")}</div>
              <div className="context-menu-sep" />
              <div className="context-menu-item" onClick={() => { colorTargetRef.current = contextMenu.path; setTimeout(() => colorInputRef.current?.click(), 10); setContextMenu(null); }}><Lucide name="palette" />{t("Set color")}</div>
              {itemColors[contextMenu.path] && (
                <div className="context-menu-item" onClick={() => { saveItemColor(contextMenu.path, null); setContextMenu(null); }}><Lucide name="rotate-ccw" />{t("Reset color")}</div>
              )}
              <div className="context-menu-item" onClick={() => {
                setIconInputTarget(contextMenu.path);
                setContextMenu(null);
              }}><Lucide name="smile-plus" />{t("Set icon")}</div>
              {itemIcons[contextMenu.path] && (
                <div className="context-menu-item" onClick={() => { saveItemIcon(contextMenu.path, null); setContextMenu(null); }}><Lucide name="rotate-ccw" />{t("Reset icon")}</div>
              )}
              <div className="context-menu-sep" />
              <div className="context-menu-item delete" onClick={() => { deleteFile(contextMenu.path); setContextMenu(null); }}><Lucide name="trash-2" />{t("Delete")}</div>
              </>)}
            </>
          )}
        </div>
      )}

      <input
        ref={colorInputRef}
        type="color"
        style={{ position: "fixed", bottom: 0, right: 0, opacity: 0, pointerEvents: "none" }}
        // macOS NSColorPanel fires `change` early/interleaved with `input`; nulling the
        // target on change raced ahead of the save → color never applied. Save on both,
        // and let the next "Set color" overwrite the target instead of clearing it here.
        onInput={(e) => { const val = (e.target as HTMLInputElement).value; if (colorTargetRef.current) saveItemColor(colorTargetRef.current, val); }}
        onChange={(e) => { const val = (e.target as HTMLInputElement).value; if (colorTargetRef.current) saveItemColor(colorTargetRef.current, val); }}
      />

      {iconInputTarget && (
        <IconPicker
          name={(iconInputTarget.split("/").pop() ?? "").replace(/\.(md|base|habits|node)$/, "")}
          value={itemIcons[iconInputTarget] ?? ""}
          onSave={(icon) => { void saveItemIcon(iconInputTarget, icon); }}
          onClose={() => setIconInputTarget(null)}
        />
      )}

      {isReloading && (
        <div className="reload-overlay">
          <div className="reload-spinner">◈</div>
        </div>
      )}

      {isDragging && draggedItemRef.current && (
        <div className="drag-ghost" style={{ left: mousePos.x + 10, top: mousePos.y + 10 }}>
          {!draggedItemIsDirRef.current && draggedFilesRef.current.length > 1
            ? tp("{n} file|{n} files", draggedFilesRef.current.length)
            : draggedItemRef.current.split("/").pop()?.replace(/\.(md|base|habits|node)$/, "")}
        </div>
      )}

      {mergeTarget && (
        <MergeView
          originalPath={mergeTarget.originalPath}
          conflictPath={mergeTarget.conflictPath}
          originalContent={mergeTarget.originalContent}
          conflictContent={mergeTarget.conflictContent}
          onKeepOriginal={handleKeepOriginal}
          onKeepConflict={handleKeepConflict}
          onClose={() => setMergeTarget(null)}
        />
      )}

      {showTemplateEditor && (
        <TemplateEditor
          templates={fileTemplates}
          onChange={(next) => void saveFileTemplates(next)}
          onClose={handleTemplateEditorClose}
          onSync={vaultPath ? (id) => void syncTemplateToVault(id) : undefined}
          folders={allFolderPaths}
        />
      )}

      {tableColEditor && (
        <TableColModal
          target={tableColEditor.target}
          onApply={(block) => {
            const target = tableColEditor.target;
            const ok = paneHandlesRef.current.get(tableColEditor.paneId)?.replaceRange(target.from, target.to, block, target.raw) ?? false;
            if (!ok) showToast(t("The note changed while the column window was open — table not updated"), "error");
          }}
          onClose={() => setTableColEditor(null)}
        />
      )}

      {focusModal && (
        <FocusModal
          initial={focus.prefs}
          shortcutsReady={focusModal.shortcutsReady}
          onStart={(prefs) => { setFocusModal(null); void focus.enter(prefs); }}
          onClose={() => setFocusModal(null)}
        />
      )}

      {alarms.editor.open && (
        <AlarmModal
          initial={alarms.editor.spec}
          onSave={alarms.save}
          onDelete={alarms.editor.target ? alarms.remove : undefined}
          onClose={alarms.closeEditor}
        />
      )}

      {showSettings && (
        <SettingsPanel
          pluginManager={pluginManagerRef.current}
          editorFontSize={editorFontSize}
          uiZoom={uiZoom}
          showLineNumbers={showLineNumbers}
          spellcheck={spellcheck}
          templateShortcut={templateShortcut}
          onTemplateShortcutChange={handleTemplateShortcutChange}
          hideTabLabels={hideTabLabels}
          readableWidth={readableWidth}
          readableChars={readableChars}
          onReadableCharsChange={handleReadableCharsChange}
          calendarPush={calendar.push}
          calendarNeutral={calendar.neutral}
          calendarEmail={calendar.email}
          vaultPath={vaultPath}
          claudeKey={claudeKey}
          openaiKey={openaiKey}
          aiReady={aiReady}
          claudeModel={claudeModel}
          aiModel={aiModelNow}
          ankiFrontLang={ankiFrontLang}
          ankiBackLang={ankiBackLang}
          ankiDefaultDeck={ankiDefaultDeck}
          onEditorFontSizeChange={handleEditorFontSizeChange}
          onUiZoomChange={handleUiZoomChange}
          onShowLineNumbersChange={handleShowLineNumbersChange}
          onSpellcheckChange={handleSpellcheckChange}
          onHideTabLabelsChange={handleHideTabLabelsChange}
          onReadableWidthChange={handleReadableWidthChange}
          onCalendarPushChange={calendar.setPushEnabled}
          onCalendarNeutralChange={calendar.setNeutralTitles}
          onCalendarDisconnect={calendar.disconnect}
          onClaudeKeyChange={handleClaudeKeyChange}
          onOpenaiKeyChange={handleOpenaiKeyChange}
          onClaudeModelChange={handleClaudeModelChange}
          onAiModelChange={handleAiModelChange}
          onAnkiFrontLangChange={handleAnkiFrontLangChange}
          onAnkiBackLangChange={handleAnkiBackLangChange}
          onAnkiDefaultDeckChange={handleAnkiDefaultDeckChange}
          templatesFolder={templatesFolder}
          templatesDir={templatesDir}
          onTemplatesFolderChange={handleTemplatesFolderChange}
          onUiLanguageChange={handleUiLanguageChange}
          folderTemplateMap={folderTemplateMap}
          onFolderTemplateMapChange={handleFolderTemplateMapChange}
          vaultFolders={vaultFolders}
          page={showSettings}
          onClose={() => setShowSettings(null)}
        />
      )}

      {showAnki && (
        <AnkiTrainer
          decksFolder={ankiDefaultDeck.trim() ? folderOf(ankiDefaultDeck) : null}
          onClose={() => setShowAnki(false)}
        />
      )}


      {ankiCtxMenu && (
        <div
          className="context-menu"
          ref={clampPopupToViewport}
          // The click's coordinates are client pixels; the style is a CSS length
          // inside the zoomed page — see uiZoom.ts.
          style={{ top: toCssPx(ankiCtxMenu.y), left: toCssPx(ankiCtxMenu.x) }}
          onClick={(e) => e.stopPropagation()}
        >
          {ankiCtxMenu.link ? (
            <>
              <div className="context-menu-item" onClick={() => { linkMenuAction("edit", ankiCtxMenu.link!, ankiCtxMenu.paneId); setAnkiCtxMenu(null); }}>
                {ankiCtxMenu.link.kind === "web" ? t("Edit link…") : ankiCtxMenu.link.kind === "block" ? t("Link to another block…") : t("Link to another page…")}
              </div>
              {ankiCtxMenu.link.kind !== "page" && (
                <div className="context-menu-item" onClick={() => { linkMenuAction("unlink", ankiCtxMenu.link!, ankiCtxMenu.paneId); setAnkiCtxMenu(null); }}>
                  {t("Remove link (keep the text)")}
                </div>
              )}
              <div className="context-menu-item" onClick={() => { linkMenuAction("copy", ankiCtxMenu.link!, ankiCtxMenu.paneId); setAnkiCtxMenu(null); }}>
                {ankiCtxMenu.link.kind === "web" ? t("Copy link") : t("Copy")}
              </div>
              <div className="context-menu-sep" />
              <div className="context-menu-item delete" onClick={() => { linkMenuAction("delete", ankiCtxMenu.link!, ankiCtxMenu.paneId); setAnkiCtxMenu(null); }}>
                {t("Delete")}
              </div>
            </>
          ) : (<>
          {ankiCtxMenu.selection && (
            <>
              <div className="context-menu-item" onClick={() => { void editorClipboard("cut", ankiCtxMenu.paneId, ankiCtxMenu.selection); setAnkiCtxMenu(null); }}>
                {t("Cut")}<span className="context-menu-kbd">{isMac ? "⌘X" : "Ctrl+X"}</span>
              </div>
              <div className="context-menu-item" onClick={() => { void editorClipboard("copy", ankiCtxMenu.paneId, ankiCtxMenu.selection); setAnkiCtxMenu(null); }}>
                {t("Copy")}<span className="context-menu-kbd">{isMac ? "⌘C" : "Ctrl+C"}</span>
              </div>
            </>
          )}
          <div className="context-menu-item" onClick={() => { void editorClipboard("paste", ankiCtxMenu.paneId, null); setAnkiCtxMenu(null); }}>
            {t("Paste")}<span className="context-menu-kbd">{isMac ? "⌘V" : "Ctrl+V"}</span>
          </div>
          {ankiCtxMenu.selection && !ankiCtxMenu.selection.text.includes("\n") && (() => {
            const sel = ankiCtxMenu.selection;
            return (
              <div
                className="context-menu-item"
                onClick={() => {
                  const raw = paneHandlesRef.current.get(sel.paneId)?.getEditorView()?.state.sliceDoc(sel.from, sel.to) ?? sel.text;
                  setLinkEdit({ paneId: sel.paneId, from: sel.from, to: sel.to, raw, text: raw, url: "" });
                  setAnkiCtxMenu(null);
                }}
              >
                {t("Add link…")}
              </div>
            );
          })()}
          {/* A link to a spot in a note: the selected words become the link (or it goes in
              at the click), and the copy points back here — at the selected words. */}
          {(!ankiCtxMenu.selection || !ankiCtxMenu.selection.text.includes("\n")) && (() => {
            const m = ankiCtxMenu;
            const sel = m.selection;
            return (
              <>
                <div
                  className="context-menu-item"
                  onClick={() => { openBlockPicker({ paneId: m.paneId, from: sel?.from ?? m.caret, to: sel?.to ?? m.caret }); setAnkiCtxMenu(null); }}
                >
                  {t("Link to block…")}
                </div>
                <div
                  className="context-menu-item"
                  onClick={() => { void copyBlockLink(m.paneId, sel?.from ?? m.caret, sel?.text.trim() || undefined); setAnkiCtxMenu(null); }}
                >
                  {sel ? t("Copy link to these words") : t("Copy link to this block")}
                </div>
              </>
            );
          })()}
          <div className="context-menu-sep" />
          {/* No selection: a link to another note, put where the click landed. */}
          {!ankiCtxMenu.selection && (
            <div
              className="context-menu-item"
              title={t("A button that opens another note — pick it in a search window")}
              onClick={() => {
                // Exactly where the click landed — an insert, never a replace of whatever
                // selection may have appeared since.
                pageLinkTargetRef.current = { paneId: ankiCtxMenu.paneId, from: ankiCtxMenu.caret, to: ankiCtxMenu.caret, raw: "" };
                setAnkiCtxMenu(null);
                setQuickOpenMode("link");
              }}
            >
              {t("Link to page…")}
            </div>
          )}
          {ANKI_ENABLED && ankiCtxMenu.selection && (
            <div
              className="context-menu-item"
              onClick={() => { void addWordToAnki(ankiCtxMenu.text, ankiCtxMenu.sourceFile); setAnkiCtxMenu(null); }}
            >
              🎴 Add to Anki
            </div>
          )}
          <div
            className="context-menu-item"
            onClick={() => { openAiOnText(ankiCtxMenu.paneId, ankiCtxMenu.caret); setAnkiCtxMenu(null); }}
          >
            ✨ {t("AI…")}
          </div>
          </>)}
        </div>
      )}

      {linkEdit && (
        <LinkModal
          title={linkEdit.url ? t("Edit link") : t("Add link")}
          text={linkEdit.text}
          initialUrl={linkEdit.url}
          onSubmit={applyWebLink}
          onClose={() => setLinkEdit(null)}
        />
      )}

      {whatsNew !== null && (
        <WhatsNewModal
          markdown={whatsNew}
          update={update}
          installing={updating}
          failed={updateFailed}
          onInstall={runUpdate}
          onClose={() => { setWhatsNew(null); setWhatsNewByHand(false); }}
          escCloses={whatsNewByHand}
        />
      )}

      {aiSuggestion && (
        <AiDiffView
          original={aiSuggestion.original}
          suggested={aiSuggestion.suggested}
          onApply={(text) => {
            const s = aiSuggestion;
            setAiSuggestion(null);
            // The person's pick replaces the text, and the AI blocks go — the note
            // changed meanwhile: nothing is replaced.
            // Only the slice that differs: the YAML stays untouched (its guard refuses
            // edits across it) and so do the folds.
            const pane = paneHandlesRef.current.get(s.paneId);
            const c = changedSlice(s.doc, takeAiSuggestion(s.doc, text));
            const ok = pane?.getEditorView()?.state.doc.toString() === s.doc && pane.replaceRange(c.from, c.to, c.insert, s.doc.slice(c.from, c.to));
            if (!ok) showToast(t("The note changed while the answer was open — nothing was replaced"), "error");
          }}
          onClose={() => setAiSuggestion(null)}
        />
      )}

      {fileDrop && (
        <div className="file-drop-overlay" aria-hidden="true">
          <div className="file-drop-hint">
            {fileDrop.target
              ? t("Drop to copy into “{folder}”", { folder: fileDrop.target.slice(fileDrop.target.lastIndexOf("/") + 1) })
              : t("Drop to copy into the vault")}
          </div>
        </div>
      )}

      <ToastHost />
    </div>
  );
}

export default App;
