import React from "react";
import { getLang, t, tp } from "../i18n";
import { clampPopupToViewport, cssZoomFactor, toCssPx } from "../uiZoom";
import { menuKeydown } from "../menuKeys";
import "./nodeView.css";
import {
  KIND_ORDER,
  NODE_KINDS,
  addGraph,
  addNode,
  changedBetween,
  connect,
  copyNodes,
  disconnect,
  foldNodes,
  isConflictCopy,
  moveNode,
  pasteNodes,
  removeNode,
  serializeGraph,
  setParam,
  upgradeNodes,
  routingExample,
  reviewExample,
  inboxExample,
  doneLogExample,
  dailyExample,
  type GraphLink,
  type GraphNode,
  type NodeClip,
  type NodeGraph,
  type NodeKind,
  type ParamValue,
  type PortName,
} from "./nodeGraph";
import {
  BAR_H, GRID, HEAD_H, HOME_VIEW, NODE_W, ROW_H,
  curve, estimatedHeight, fitView as fitNodes, freeSpot as freeSpotFor, midpoint, nodesInBox, portPoint, revealView, snap, zoomAround,
} from "./nodeGeometry";
import { kindHint, kindTitle, onThisOs, portLabel } from "./nodeLabels";
import { CanvasFocus, CanvasZoom } from "./PathPicker";
import { NodeFields, NodeFooter, names, nodeSummary, type FieldsContext } from "./NodeFields";
import { NodeReport } from "./NodeReport";
import { NodeCheatSheet } from "./NodeCheatSheet";
import { runSummary } from "./useAutomations";
import { BlockSearch, NodePalette } from "./NodePalette";
import { useGraphHistory } from "./useGraphHistory";
import { allCardWarnings, linkMarks, refusalReason, saveFedNodes } from "./nodeWarnings";
import { showToast } from "../toast";
import { approveText, graphEditedHere, isTextApproved, startsOnItsOwn } from "./nodeTrust";
import { collectFields, hasPattern, isNote, selfFeeding, withFolderFields, type FieldStat, type RunPlan } from "./nodeRun";
import { inlineTags, yamlTags } from "./nodeEdits";
import { fieldsForFolder, type FileTemplate } from "../fileTemplates";
import { vaultFileContents } from "../vaultFiles";
import type { AutomationLogEntry } from "./useAutomations";

// Canvas of a .node file: nodes are cards on a pannable, zoomable grid; links are
// curves from an output port (right edge) to a node's input (left edge). Where things
// sit is nodeGeometry.ts; the palette, the fields and the undo history have files of
// their own.

// The links' SVG reaches this far round the origin: hit-testing a curve drawn outside
// an SVG's own box (overflow: visible) isn't something every engine does.
const SVG_REACH = 5000;

const sameLink = (a: GraphLink, b: GraphLink) => a.from === b.from && a.port === b.port && a.to === b.to;
/** A field has the keys — a dropdown, a time or a count with its list (pickers.tsx) too:
 *  the canvas's keys (Delete, the arrows) are theirs while one is used. */
const isTyping = (el: EventTarget | null) =>
  el instanceof HTMLElement && !!el.closest("input:not([type=checkbox]), textarea, select, .nv-choice, .nv-pop-anchor");
/** A field with its own ⌘Z (a select has none — the canvas's undo goes through it). */
const isTextField = (el: EventTarget | null) =>
  el instanceof HTMLElement && !!el.closest("input:not([type=checkbox]), textarea");
/** Something in a card a press is for (a field, a button, a port) — elsewhere in the card
 *  a press picks it up to drag, as anywhere on a card in Figma. */
const isControl = (el: EventTarget | null) =>
  el instanceof Element && !!el.closest("input, textarea, select, button, label, a, .nv-choice, .nv-picker, .nv-pop-anchor, .nv-chip, .nv-port, .nv-days, .nv-suggest, .nv-param-label--click");
/** One notch of a mouse wheel with ⌘/Ctrl, and one press of ⌘+ / ⌘−. */
const ZOOM_STEP = 1.2;
const IS_MAC = typeof navigator !== "undefined" && navigator.platform.toUpperCase().includes("MAC");
const modKey = IS_MAC ? "⌘" : "Ctrl+";
/** How far ⌘D and a paste into the same file set the copy off the original. */
const COPY_STEP = 30;

/** Cards ⌘C / ⌘X took: kept while the app runs, so they paste into another .node file
 *  too. The system clipboard is left alone — pasted into a note, it would bring JSON.
 *  `pastes`: each paste into the file they came from lands a step further (-1 after a
 *  cut: the first one goes back where they were). `cut`: until the first paste — cards
 *  put back into their own file keep their ids (and what they did, see pasteNodes). */
let cardClip: { clip: NodeClip; from: string; pastes: number; cut?: boolean } | null = null;


// ── The canvas ──

interface NodeViewProps {
  path: string;
  content: string;
  vaultPath: string;
  /** Every folder, vault-relative. */
  folders: string[];
  /** Every note, vault-relative, without ".md". */
  notes: string[];
  /** The folders' YAML fields (sidebar "YAML") — offered by the "YAML field" node. */
  templates: FileTemplate[];
  /** The note templates (F1), by name inside the templates folder. */
  noteTemplates: string[];
  /** Writes the file; true once it holds `content` (false: the write failed). */
  onSave: (content: string) => Promise<boolean>;
  /** What "Run now" would do — the counts on the ports. */
  preview: (graph: NodeGraph) => Promise<RunPlan>;
  runNow: (graph: NodeGraph) => Promise<unknown>;
  log: AutomationLogEntry[];
  onUndoRun: (at: number) => void;
  onOpenNote: (path: string) => void;
  /** "Again" on a once-per-note block: it may do these notes once more. */
  onRedo: (node: string, paths: string[]) => Promise<void>;
}

export function NodeView({ path, content, vaultPath, folders, notes, templates, noteTemplates, onSave, preview, runNow, log, onUndoRun, onOpenNote, onRedo }: NodeViewProps) {
  // An edit made here: a graph this computer approved stays approved (nodeTrust.ts) —
  // queued as the write starts, so the runner and the On button read the new graph as on;
  // the old one stays approved unless the write lands (a failed one left it in the file).
  const save = (text: string, base: string) => { void graphEditedHere(path, base, text, onSave(text)); };
  const { graph, graphRef, commit, undo: undoStep, redo: redoStep, canUndo, canRedo, draw, discard } = useGraphHistory(content, save);
  const [view, setView] = React.useState(HOME_VIEW);
  // Fit every node into the canvas after the next render — on open and after an
  // example is dropped in (a card's height is only known once it's drawn).
  const fitPendingRef = React.useRef(true);
  // Selected nodes (⇧/⌘-click, ⇧-drag a box, ⌘A) — or one link.
  const [selNodes, setSelNodes] = React.useState<string[]>([]);
  const [selLink, setSelLink] = React.useState<GraphLink | null>(null);
  const selectNodes = (ids: string[]) => { setSelNodes(ids); setSelLink(null); };
  const selectLink = (link: GraphLink) => { setSelNodes([]); setSelLink(link); };
  const clearSelection = () => { setSelNodes([]); setSelLink(null); };
  /** A selection box being drawn on the background, canvas units; `base` is what stays
   *  selected besides (⇧/⌘ held), `hit` the cards it touches so far — lit while it's drawn. */
  const [box, setBox] = React.useState<{ x0: number; y0: number; x1: number; y1: number; base: string[]; hit: string[] } | null>(null);
  // `pickedUp`: the link was lifted off an input — shown off, kept so only at the drop.
  // `snap`: the card under the pointer that takes it — the curve ends at its input.
  const [linkDrag, setLinkDrag] = React.useState<{ from: string; port: PortName; x: number; y: number; pickedUp?: boolean; snap?: string } | null>(null);
  /** The link under the pointer: drawn thicker, its × at hand without selecting it first. */
  const [hoverLink, setHoverLink] = React.useState<GraphLink | null>(null);
  const hoverLeaveRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverOn = (l: GraphLink) => { if (hoverLeaveRef.current) clearTimeout(hoverLeaveRef.current); setHoverLink(l); };
  // A moment's grace: the pointer crosses from the curve to its × button.
  const hoverOff = () => { hoverLeaveRef.current = setTimeout(() => setHoverLink(null), 150); };
  /** Space held: the canvas pans under a drag (as in Figma), the cursor says so. */
  const [spaceHeld, setSpaceHeld] = React.useState(false);
  const spaceRef = React.useRef(false);
  const [panning, setPanning] = React.useState(false);
  const [showZoomMenu, setShowZoomMenu] = React.useState(false);
  /** Card heights while a selection box is drawn. */
  const boxHeightsRef = React.useRef<ReadonlyMap<string, number>>(new Map());
  // The blocks an example just put in: the first one still missing a field gets the caret.
  const exampleNodesRef = React.useRef<Set<string> | null>(null);
  /** Cards to bring on screen once drawn (an undo, a paste, Tab into a card). */
  const [reveal, setReveal] = React.useState<{ ids: string[] } | null>(null);
  const showCards = (ids: string[]) => { if (ids.length) setReveal({ ids }); };
  /** When Tab was last pressed: a field it reaches brings its card on screen. Not a time
   *  since the last click — focus coming back to the window (or after ⌘P) re-sends focus,
   *  and the view jumped back to the card being typed in. */
  const tabAtRef = React.useRef(0);
  /** What Tab last brought the focus to: Space presses it (a day, a tick box). A button
   *  clicked keeps Space for panning — Blink calls it :focus-visible once a key is down. */
  const tabFocusRef = React.useRef<EventTarget | null>(null);
  /** The last press on the canvas was on its background (not a card, a port, a link): a
   *  double click only then opens the block search — under pointer capture the dblclick
   *  of a card reaches the canvas itself. */
  const bgDownRef = React.useRef(false);
  /** The last press in the view was in the Report: its text is copied and its lists
   *  scroll with the arrows — the canvas's keys stay out (WebKit leaves focus on body). */
  const reportDownRef = React.useRef(false);
  /** When the Menu key / ⇧F10 opened a menu: the browser's own contextmenu that follows
   *  (on keyup, Windows) doesn't replace it with the canvas's. */
  const keyMenuAtRef = React.useRef(0);
  /** The pointer's last spot over the canvas (client px): "/" opens the block search there. */
  const lastPointerRef = React.useRef<{ x: number; y: number } | null>(null);
  /** The block search: where it shows (CSS px in the canvas), where the block goes (canvas
   *  units), and the port of the link let go there, if that's what opened it. */
  const [search, setSearch] = React.useState<{ x: number; y: number; wx: number; wy: number; from?: { from: string; port: PortName } } | null>(null);
  /** A right-click menu at (x, y), client px: for the selected cards, a link or the canvas. */
  const [menu, setMenu] = React.useState<{ x: number; y: number; on: "cards" | "link" | "canvas"; link?: GraphLink } | null>(null);
  const menuRef = React.useRef<HTMLDivElement | null>(null);
  // The menu closes on a click elsewhere, or when the window loses focus — like any menu.
  React.useEffect(() => {
    if (!menu) return;
    // Its keys go to the canvas, not to what the right-click focused (a dropdown took ↓
    // as its next value, a note in the other pane Enter as a new line).
    canvasRef.current?.focus({ preventScroll: true });
    const close = (e: PointerEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(null); };
    const blur = () => setMenu(null);
    document.addEventListener("pointerdown", close, true);
    window.addEventListener("blur", blur);
    return () => { document.removeEventListener("pointerdown", close, true); window.removeEventListener("blur", blur); };
  }, [menu]);
  const [plan, setPlan] = React.useState<RunPlan | null>(null);
  const [running, setRunning] = React.useState(false);
  // Approved to run on its own on this computer (nodeTrust.ts) — looked up again when the
  // file changes: after an edit here (still approved) or from elsewhere (not until it's
  // turned on here). null while it's looked up.
  const [approved, setApproved] = React.useState<boolean | null>(null);
  React.useEffect(() => {
    let live = true;
    void isTextApproved(content).then((ok) => { if (live) setApproved(ok); });
    return () => { live = false; };
  }, [content]);
  /** On and running on its own here — On in a file made or changed elsewhere isn't. One
   *  started only from ⌘P never runs on its own: its On is the file's, nothing to approve
   *  — unless it has a pattern, which runs only once approved here (nodeRun's approved). */
  const on = !!graph?.enabled && (approved !== false || (!startsOnItsOwn(graph) && !hasPattern(graph)));
  const [showReport, setShowReport] = React.useState(false);
  // The tab the Report opens on: "History" from a failed run's line in the toolbar.
  const [reportTab, setReportTab] = React.useState<"plan" | "history">("plan");
  // Bumped by each "Last run failed": the report opens on the history even if it was
  // switched to the preview since.
  const [reportOpened, setReportOpened] = React.useState(0);
  const [showExamples, setShowExamples] = React.useState(false);
  // "?": how an automation is built, over a canvas that has blocks (an empty one shows it).
  const [showHelp, setShowHelp] = React.useState(false);
  const helpId = React.useId();
  // Emptied while it was up, it doesn't come back with the next block.
  const noBlocks = graph?.nodes.length === 0;
  React.useEffect(() => { if (noBlocks) setShowHelp(false); }, [noBlocks]);
  // The toolbar's menus close on a click anywhere else, like any menu.
  React.useEffect(() => {
    if (!showExamples && !showZoomMenu && !showHelp) return;
    // Each menu by its own wrapper: a click on the other one's button closes this one.
    const close = (e: PointerEvent) => {
      const at = e.target instanceof Element ? e.target : null;
      if (!at?.closest(".nv-menu-wrap--examples")) setShowExamples(false);
      if (!at?.closest(".nv-menu-wrap--zoom")) setShowZoomMenu(false);
      if (!at?.closest(".nv-help-popover, .nv-help-btn")) setShowHelp(false);
    };
    document.addEventListener("pointerdown", close, true);
    return () => document.removeEventListener("pointerdown", close, true);
  }, [showExamples, showZoomMenu, showHelp]);
  // Space let go anywhere (or the window left) ends the pan mode.
  React.useEffect(() => {
    const up = (e: KeyboardEvent) => { if (e.code === "Space") { spaceRef.current = false; setSpaceHeld(false); } };
    const blur = () => { spaceRef.current = false; setSpaceHeld(false); };
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keyup", up); window.removeEventListener("blur", blur); };
  }, []);

  const canvasRef = React.useRef<HTMLDivElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  /** The canvas takes the keyboard (⌘Z, Delete, ⌘A are heard there). */
  const focusCanvas = () => canvasRef.current?.focus({ preventScroll: true });
  // Opened from the sidebar, the canvas takes the keyboard at once (⌘A, ⌘Z), as a note does.
  React.useEffect(() => { focusCanvas(); }, []);
  // Keys pressed while nothing has focus (a button that was clicked went away, a
  // checkbox WebKit doesn't focus) still reach the canvas — as long as the last click
  // or focus was in this view. A window opened since (palette, settings, a dialog)
  // took one or the other, so its keys stay its own.
  const keyHandlerRef = React.useRef<((e: KeyboardEvent) => void) | null>(null);
  React.useEffect(() => {
    // data-keys on the root says so to App's global keys too: a toolbar button WebKit
    // doesn't focus leaves the focus on <body>, and ⌘X / ⌘± there went to the app — the
    // .node file marked for a move, the notes' font changed.
    let ours = true;
    const mark = () => { if (rootRef.current) rootRef.current.toggleAttribute("data-keys", ours); };
    mark();
    const claim = (e: Event) => {
      ours = e.target instanceof Node && !!rootRef.current?.contains(e.target);
      if (e.type === "pointerdown") reportDownRef.current = e.target instanceof Element && !!e.target.closest(".nv-report");
      mark();
    };
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) return;
      if (ours) keyHandlerRef.current?.(e);
    };
    document.addEventListener("pointerdown", claim, true);
    document.addEventListener("focusin", claim, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", claim, true);
      document.removeEventListener("focusin", claim, true);
      document.removeEventListener("keydown", onKey);
    };
  }, []);
  const viewRef = React.useRef(view);
  viewRef.current = view;
  const panRef = React.useRef<{ sx: number; sy: number; vx: number; vy: number } | null>(null);
  /** Cards being dragged by a head: where each started, where the pointer started.
   *  `only`: a click (no move) on one of several selected cards selects just it. */
  const nodeDragRef = React.useRef<{
    from: Map<string, { x: number; y: number }>; sx: number; sy: number; cx: number; cy: number; moved: boolean; only: string | null;
  } | null>(null);

  // What a step brought back or changed is selected and on screen — as in Figma, Keynote.
  // Nothing was selected after ⌘Z, and an undo off screen looked as if it did nothing.
  const showStep = (before: NodeGraph | null) => {
    const after = graphRef.current;
    if (!before || !after) { clearSelection(); return; }
    const { nodes, links } = changedBetween(before, after);
    const link = links[links.length - 1];
    if (nodes.length) { selectNodes(nodes); showCards(nodes); }
    else if (link) { selectLink(link); showCards([link.from, link.to]); }
    else clearSelection();
  };
  const undo = () => { const before = graphRef.current; if (undoStep()) showStep(before); };
  const redo = () => { const before = graphRef.current; if (redoStep()) showStep(before); };

  // The counts: what each node would get if the graph ran now. Recomputed when what the
  // graph does changes (not when a card is dragged) and after every run.
  const logic = React.useMemo(
    () => (graph ? JSON.stringify([graph.nodes.map((n) => [n.id, n.kind, n.params]), graph.links]) : ""),
    [graph],
  );
  // Cards a save source feeds: their counts are Run now's — on a save only the note saved
  // goes through ("412" on an On save card read as "per save").
  const saveFed = React.useMemo(() => (graphRef.current ? saveFedNodes(graphRef.current) : new Map<string, "saved" | "ticks">()), [logic]);
  // A link let go on the canvas: in the block search, what it can't go into is off, and a
  // block whose card would warn once linked is dimmed with the reason.
  const searchFrom = search?.from;
  const searchMarks = React.useMemo(() => (graphRef.current && searchFrom
    ? linkMarks(graphRef.current, searchFrom.from, searchFrom.port, KIND_ORDER.filter((k) => NODE_KINDS[k].input))
    : undefined), [searchFrom, logic]);
  const lastRun = log[0]?.at ?? 0;
  /** How much larger the world is laid out than it's shown (see .nv-world-in). */
  const sharp = view.zoom > 1 ? 2 : 1;
  // Bumped by "again" on a block: the journal changed, the counts follow.
  const [redone, setRedone] = React.useState(0);

  // What a "YAML field" node can pick from: the fields of the notes that reach it and
  // of their folders, or of every note and folder while nothing is wired in yet.
  // Recounted when the counts are (not on a drag).
  const fieldStats = React.useMemo(() => {
    const out = new Map<string, FieldStat[]>();
    const g = graphRef.current;
    if (!g) return out;
    let all: FieldStat[] | null = null;
    for (const n of g.nodes) {
      // The blocks that name a field, and those whose texts take {{field}} variables.
      if (!["field", "setField", "list", "tagEdit", "rename", "append", "appendText", "newNote"].includes(n.kind)) continue;
      const reaching = plan?.inputs[n.id];
      if (reaching) {
        const dirs = new Set(reaching.map((p) => p.slice(vaultPath.length + 1, Math.max(vaultPath.length + 1, p.lastIndexOf("/")))));
        const fields = [...dirs].flatMap((d) => fieldsForFolder(d, templates));
        out.set(n.id, withFolderFields(collectFields(reaching, vaultFileContents), fields));
      } else {
        out.set(n.id, all ??= withFolderFields(
          collectFields([...vaultFileContents.keys()].filter(isNote), vaultFileContents),
          templates.flatMap((t) => t.fields),
        ));
      }
    }
    return out;
  }, [plan, notes, templates, vaultPath]);

  // Every field of the vault and its folders — what a {{variable}} may be named after —
  // read only while a block takes variables.
  const hasVarNode = !!graph?.nodes.some((n) => ["setField", "tagEdit", "rename", "append", "appendText", "newNote"].includes(n.kind));
  const vaultFields = React.useMemo(() => {
    if (!hasVarNode) return [];
    const keys = new Set<string>();
    for (const f of collectFields([...vaultFileContents.keys()].filter(isNote), vaultFileContents)) keys.add(f.key);
    for (const tpl of templates) for (const f of tpl.fields) keys.add(f.key);
    return [...keys];
  }, [hasVarNode, notes, templates]);
  // Set field blocks that would feed on what they write (they do nothing; the card says so).
  const feeding = React.useMemo(() => selfFeeding(graph?.nodes ?? []), [graph?.nodes]);
  // What each card warns about from how the graph is built (a link that can't do what it looks like).
  const warnings = React.useMemo(() => (graphRef.current ? allCardWarnings(graphRef.current) : new Map<string, string[]>()), [logic]);

  // The vault's tags, for the tag nodes — read only while there is one.
  const hasTagNode = !!graph?.nodes.some((n) => n.kind === "tag" || n.kind === "tagEdit");
  const tags = React.useMemo(() => {
    if (!hasTagNode) return [];
    const seen = new Map<string, string>();
    for (const [p, text] of vaultFileContents) {
      if (!isNote(p)) continue;
      for (const tag of [...yamlTags(text), ...inlineTags(text)]) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  }, [hasTagNode, notes]);
  React.useEffect(() => {
    const g = graphRef.current;
    if (!g) return;
    let alive = true;
    const timer = setTimeout(() => {
      preview(g).then((p) => { if (alive) setPlan(p); }).catch((e) => console.error("Automation preview failed:", e));
    }, plan ? 400 : 0); // the first counts (and a field's suggestions) at once
    return () => { alive = false; clearTimeout(timer); };
  }, [logic, lastRun, log[0]?.undone, redone, notes, preview]); // an undone run, notes changed: the counts too

  // Wheel pans, ⌘/Ctrl + wheel (and a trackpad pinch) zooms round the pointer. A native
  // listener: React's is passive and can't keep the webview from zooming the whole page.
  React.useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // A text box being typed in scrolls itself; a field the pointer merely passes over
      // doesn't stop the canvas panning under it.
      if (!(e.ctrlKey || e.metaKey) && e.target instanceof HTMLTextAreaElement && e.target === document.activeElement) return;
      // A field's suggestions scroll themselves (React's stopPropagation can't help:
      // this native listener runs first).
      if (!(e.ctrlKey || e.metaKey) && e.target instanceof Element && e.target.closest(".nv-suggest, .nv-search-list")) return;
      // So does the how-to sheet on a canvas too small for it.
      const sheet = e.target instanceof Element ? e.target.closest(".nv-sheet") : null;
      if (!(e.ctrlKey || e.metaKey) && sheet && sheet.scrollHeight > sheet.clientHeight) return;
      e.preventDefault();
      setMenu(null);
      // The block search stays where it opened while the canvas moved: it goes, as a menu.
      if (el.querySelector(".nv-search")) { setSearch(null); el.focus({ preventScroll: true }); }
      const v = viewRef.current;
      if (e.ctrlKey || e.metaKey) {
        const r = el.getBoundingClientRect();
        // A mouse wheel's notch (big steps, or counted in lines) is one even step — on
        // Windows one notch went 100% → 40% → 160%; a pinch's small deltas zoom smoothly.
        const notch = e.deltaMode !== 0 || Math.abs(e.deltaY) >= 50;
        const factor = notch ? (e.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP) : Math.exp(-e.deltaY * 0.01);
        setView(zoomAround(v, v.zoom * factor, toCssPx(e.clientX - r.left), toCssPx(e.clientY - r.top)));
      } else {
        setView({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY });
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [graph === null]);


  /** Card heights as drawn — a card is as tall as its fields. */
  const cardHeights = () => {
    const heights = new Map<string, number>();
    canvasRef.current?.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => heights.set(el.dataset.nodeId ?? "", el.offsetHeight));
    return heights;
  };

  /** Every node on screen — or only `ids` (⇧2: the selection). */
  const fitView = (ids?: string[]) => {
    const canvas = canvasRef.current;
    const g = graphRef.current;
    if (!canvas || !g) return;
    const nodes = ids?.length ? g.nodes.filter((n) => ids.includes(n.id)) : g.nodes;
    setView(fitNodes(nodes, cardHeights(), canvas.clientWidth, canvas.clientHeight));
  };
  /** ⌘+ / ⌘− / ⌘0: round the middle of what's on screen. */
  const zoomStep = (to: number | "in" | "out") => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const v = viewRef.current;
    const zoom = to === "in" ? v.zoom * ZOOM_STEP : to === "out" ? v.zoom / ZOOM_STEP : to;
    setView(zoomAround(v, zoom, canvas.clientWidth / 2, canvas.clientHeight / 2));
  };

  React.useLayoutEffect(() => {
    if (!fitPendingRef.current || !graph) return;
    fitPendingRef.current = false;
    fitView();
    // An example just went in: its first block still waiting for a field is selected and
    // that field gets the caret — as Shortcuts asks for what a template is missing.
    const fresh = exampleNodesRef.current;
    exampleNodesRef.current = null;
    if (!fresh) return;
    const card = graph.nodes.filter((n) => fresh.has(n.id))
      .map((n) => canvasRef.current?.querySelector<HTMLElement>(`[data-node-id="${n.id}"]`))
      .find((el) => el?.querySelector(".nv-node-foot .nv-warn, .nv-input--bad"));
    if (!card) return;
    selectNodes([card.dataset.nodeId!]);
    const fields = [...card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input.nv-input, textarea.nv-input")];
    (fields.find((f) => !f.value) ?? fields[0])?.focus({ preventScroll: true });
  });

  React.useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const g = graphRef.current;
    if (!reveal || !canvas || !g) return;
    const next = revealView(viewRef.current, g.nodes.filter((n) => reveal.ids.includes(n.id)), cardHeights(), canvas.clientWidth, canvas.clientHeight);
    if (next) setView(next);
  }, [reveal]);

  if (graph === null) {
    return (
      <div className="nv-view">
        <div className="nv-error">
          ⚠ {t("Couldn't parse the automation file (broken JSON). Editing disabled to avoid losing data.")}
          <pre>{content}</pre>
        </div>
      </div>
    );
  }
  // The "?" sheet is up only over blocks: an emptied canvas shows it in its middle.
  const helpOpen = showHelp && graph.nodes.length > 0;

  /** Canvas units under a pointer. */
  const toWorld = (clientX: number, clientY: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return { x: (toCssPx(clientX - r.left) - v.x) / v.zoom, y: (toCssPx(clientY - r.top) - v.y) / v.zoom };
  };

  /** A new node of `kind` with its head at (wx, wy) — linked from `after`'s port when
   *  given, in the same undo step. */
  const placeNode = (kind: NodeKind, wx: number, wy: number, after?: { from: string; port: PortName }) => {
    const made = addNode(graphRef.current ?? graph, kind, snap(wx), snap(wy));
    const linked = after ? connect(made.graph, after.from, after.port, made.id) : null;
    // Not linked where it was asked to be (Move after Create note): said, not left looking linked.
    const why = after && !linked ? refusalReason(made.graph, after.from, after.port, made.id) : null;
    if (why) showToast(why, "info");
    commit(linked ?? made.graph);
    selectNodes([made.id]);
    focusCanvas();
  };

  /** A free spot near (x, y) for a new card of `kind`. */
  const freeSpot = (kind: NodeKind, x: number, y: number) =>
    freeSpotFor((graphRef.current ?? graph).nodes, cardHeights(), x, y, estimatedHeight(kind));

  /** A block let go from the palette: under the pointer, or (a click) in the middle of
   *  what's on screen, a step aside for each node already there. */
  const dropBlock = (kind: NodeKind, at: { clientX: number; clientY: number } | null) => {
    if (!canvasRef.current) return;
    const c = canvasRef.current.getBoundingClientRect();
    if (!at) {
      // Clicked with one card selected: the next step after it, linked from its first
      // output ("yes" on a filter) — clicks in a row build a chain, as in Shortcuts. Three
      // clicks used to make a row that looked linked and wasn't. Nothing selected: beside
      // the card added last; the first one in the middle of what's on screen.
      const sel = selNodes.length === 1 ? graph.nodes.find((n) => n.id === selNodes[0]) : undefined;
      const port = sel ? NODE_KINDS[sel.kind].outputs[0] : undefined;
      const after = sel && port && NODE_KINDS[kind].input ? { from: sel.id, port } : undefined;
      // One it can't link to (Move after Create note) isn't put in the chain's next place,
      // looking linked: beside the last card, and placeNode says why.
      const trial = addNode(graph, kind, 0, 0);
      const fits = !!after && !!connect(trial.graph, after.from, after.port, trial.id);
      const prev = after && fits ? sel : graph.nodes[graph.nodes.length - 1];
      const w = toWorld(c.left + c.width / 2, c.top + c.height / 2);
      const spot = prev ? freeSpot(kind, prev.x + NODE_W + 60, prev.y) : { x: w.x - NODE_W / 2, y: w.y - HEAD_H };
      const { x, y } = spot;
      placeNode(kind, x, y, after);
      // Off screen: the view moves to it.
      const v = viewRef.current;
      const sx = x * v.zoom + v.x, sy = y * v.zoom + v.y;
      const cw = canvasRef.current.clientWidth, ch = canvasRef.current.clientHeight;
      if (sx < 0 || sy < 0 || sx + NODE_W * v.zoom > cw || sy + HEAD_H * 4 * v.zoom > ch) {
        setView({ ...v, x: v.x + (cw - NODE_W * v.zoom) / 2 - sx, y: v.y + ch / 3 - sy });
      }
      return;
    }
    if (at.clientX < c.left || at.clientX > c.right || at.clientY < c.top || at.clientY > c.bottom) return;
    // Centred on the pointer, but never past the canvas's top-left edge — dropped just
    // inside it, the card's left side (its input) was cut off.
    const w = toWorld(at.clientX, at.clientY);
    const min = toWorld(c.left + 12, c.top + 8);
    placeNode(kind, Math.max(min.x, w.x - NODE_W / 2), Math.max(min.y, w.y - HEAD_H / 2));
  };

  /** The block search at a client point — for a link let go there, `from` is its port. */
  const openSearch = (clientX: number, clientY: number, from?: { from: string; port: PortName }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    const w = toWorld(clientX, clientY);
    setSearch({ x: toCssPx(clientX - r.left), y: toCssPx(clientY - r.top), wx: w.x, wy: w.y, from });
  };
  const closeSearch = () => { setSearch(null); focusCanvas(); };
  /** The block picked there: for a let-go link, its input lands where the link ended and
   *  the link goes into it (one ⌘Z for both); else the card is centred on the spot. */
  const pickBlock = (kind: NodeKind) => {
    if (!search) return;
    const { wx, wy, from } = search;
    setSearch(null);
    const spec = NODE_KINDS[kind];
    if (from && spec.input) placeNode(kind, wx, wy - (HEAD_H + ROW_H * spec.outputs.length + ROW_H / 2), from);
    else placeNode(kind, wx - NODE_W / 2, wy - HEAD_H / 2);
  };

  /** Fold `ids` into bars, or unfold them all when they're all folded already. */
  const toggleFold = (ids: readonly string[]) => {
    const g = graphRef.current ?? graph;
    const fold = g.nodes.some((n) => ids.includes(n.id) && !n.collapsed);
    commit(foldNodes(g, ids, fold));
  };

  const deleteSelected = () => {
    if (selNodes.length) commit(selNodes.reduce((g, id) => removeNode(g, id), graph));
    else if (selLink) commit(disconnect(graph, selLink));
    clearSelection();
  };

  // ── Cards copied, pasted, duplicated (⌘C ⌘X ⌘V ⌘D) — with the links between them ──

  const copySelected = (): boolean => {
    const clip = copyNodes(graph, selNodes);
    if (clip) cardClip = { clip, from: path, pastes: 0 };
    return !!clip;
  };
  const cutSelected = () => {
    if (!copySelected()) return false;
    cardClip!.pastes = -1;
    cardClip!.cut = true;
    deleteSelected();
    return true;
  };
  /** Every link in or out of the selected cards goes. */
  const unlinkSelected = () =>
    commit(graph.links.filter((l) => selNodes.includes(l.from) || selNodes.includes(l.to)).reduce((g, l) => disconnect(g, l), graphRef.current ?? graph));
  const putCards = (clip: NodeClip, dx: number, dy: number, keep = false) => {
    const made = pasteNodes(graphRef.current ?? graph, clip, snap(dx), snap(dy), keep);
    commit(made.graph);
    selectNodes(made.ids);
    showCards(made.ids);
    focusCanvas();
  };
  /** `at`: a client point to centre them on (the menu's Paste, where it was opened). */
  const pasteCards = (at?: { x: number; y: number }) => {
    const canvas = canvasRef.current;
    if (!cardClip || !canvas) return;
    const { clip } = cardClip;
    const keep = !!cardClip.cut && cardClip.from === path;
    cardClip.cut = false;
    if (cardClip.from === path && !at) {
      // A step further each time — and never right on top of cards there (⌘X, ⌘Z, ⌘V
      // put an invisible second chain under the first, doing everything twice).
      const taken = new Set((graphRef.current ?? graph).nodes.map((n) => `${n.x},${n.y}`));
      let k = COPY_STEP * (cardClip.pastes + 1);
      while (clip.nodes.some((n) => taken.has(`${snap(n.x + k)},${snap(n.y + k)}`))) k += COPY_STEP;
      cardClip.pastes = Math.round(k / COPY_STEP);
      putCards(clip, k, k, keep);
      return;
    }
    // From another automation: in the middle of what's on screen.
    const c = canvas.getBoundingClientRect();
    const mid = at ? toWorld(at.x, at.y) : toWorld(c.left + c.width / 2, c.top + c.height / 2);
    const xs = clip.nodes.map((n) => n.x), ys = clip.nodes.map((n) => n.y);
    putCards(clip, mid.x - (Math.min(...xs) + Math.max(...xs) + NODE_W) / 2, mid.y - (Math.min(...ys) + Math.max(...ys)) / 2 - HEAD_H, keep);
  };
  const duplicateSelected = () => {
    const clip = copyNodes(graph, selNodes);
    if (!clip) return;
    const taken = new Set(graph.nodes.map((n) => `${n.x},${n.y}`));
    let k = COPY_STEP;
    while (clip.nodes.some((n) => taken.has(`${snap(n.x + k)},${snap(n.y + k)}`))) k += COPY_STEP;
    putCards(clip, k, k);
  };

  // ── Pointer: pan the background, drag a card by its head, draw a link from a port ──

  const capture = (e: React.PointerEvent) => {
    try { canvasRef.current?.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  };

  /** The middle button, or Space with the left one: the canvas follows the pointer —
   *  from anywhere, a card included (Figma, Blender; the Windows mouse's way to pan). */
  const startPan = (e: React.PointerEvent): boolean => {
    if (!(e.button === 1 || (e.button === 0 && spaceRef.current))) return false;
    e.preventDefault(); // no autoscroll on Windows' middle click
    e.stopPropagation();
    focusCanvas();
    panRef.current = { sx: e.clientX, sy: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
    setPanning(true);
    capture(e);
    return true;
  };

  const onBackgroundDown = (e: React.PointerEvent) => {
    bgDownRef.current = e.button === 0;
    if (startPan(e) || e.button !== 0) return;
    focusCanvas();
    // ⌃-click on a Mac is a right click: the menu comes, no box.
    if (IS_MAC && e.ctrlKey) return;
    // A drag on the background draws a selection box, as in Finder and Figma; with ⇧ or
    // ⌘/Ctrl it adds to what's selected. A click on it clears the selection. (Panning
    // is the wheel or trackpad, the middle button, Space + drag.)
    // A finger (touch screen) has no other way to move around: it pans, as it did.
    if (e.pointerType === "touch") {
      clearSelection();
      panRef.current = { sx: e.clientX, sy: e.clientY, vx: viewRef.current.x, vy: viewRef.current.y };
      capture(e);
      return;
    }
    const add = e.shiftKey || e.metaKey || e.ctrlKey;
    const w = toWorld(e.clientX, e.clientY);
    setSelLink(null);
    if (!add) setSelNodes([]);
    boxHeightsRef.current = cardHeights(); // measured once, not on every move of the box
    setBox({ x0: w.x, y0: w.y, x1: w.x, y1: w.y, base: add ? selNodes : [], hit: [] });
    capture(e);
  };

  const onHeadDown = (e: React.PointerEvent, node: GraphNode) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    e.stopPropagation();
    focusCanvas();
    // ⇧/⌘/Ctrl-click: in or out of the selection, no drag.
    if (e.shiftKey || e.metaKey || e.ctrlKey) {
      selectNodes(selNodes.includes(node.id) ? selNodes.filter((id) => id !== node.id) : [...selNodes, node.id]);
      return;
    }
    // A selected card drags the whole selection; another one is selected alone.
    const group = selNodes.includes(node.id) ? selNodes : [node.id];
    selectNodes(group);
    const w = toWorld(e.clientX, e.clientY);
    const from = new Map(graph.nodes.filter((n) => group.includes(n.id)).map((n) => [n.id, { x: n.x, y: n.y }]));
    nodeDragRef.current = { from, sx: w.x, sy: w.y, cx: e.clientX, cy: e.clientY, moved: false, only: group.length > 1 ? node.id : null };
    capture(e);
  };

  const onOutPortDown = (e: React.PointerEvent, node: GraphNode, port: PortName) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const w = toWorld(e.clientX, e.clientY);
    setLinkDrag({ from: node.id, port, x: w.x, y: w.y });
    capture(e);
  };

  // Grabbing a connected input picks its last link up again — drop it elsewhere or let go.
  const onInPortDown = (e: React.PointerEvent, node: GraphNode) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const link = [...graph.links].reverse().find((l) => l.to === node.id);
    if (!link) return;
    // Shown off, kept only at the drop: Escape puts it back with no step to redo.
    draw((g) => disconnect(g, link));
    setSelLink(null);
    const w = toWorld(e.clientX, e.clientY);
    setLinkDrag({ from: link.from, port: link.port, x: w.x, y: w.y, pickedUp: true });
    capture(e);
  };

  /** The card under the pointer that would take the link being drawn. */
  const snapTarget = (clientX: number, clientY: number, from: string, port: PortName) => {
    const hit = document.elementFromPoint(clientX, clientY);
    const id = hit instanceof HTMLElement ? hit.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId : undefined;
    return id && connect(graphRef.current ?? graph, from, port, id) ? id : undefined;
  };

  const onPointerMove = (e: React.PointerEvent) => {
    lastPointerRef.current = { x: e.clientX, y: e.clientY };
    if (panRef.current) {
      const p = panRef.current;
      setView((v) => ({ ...v, x: p.vx + toCssPx(e.clientX - p.sx), y: p.vy + toCssPx(e.clientY - p.sy) }));
    } else if (nodeDragRef.current) {
      const d = nodeDragRef.current;
      if (!d.moved && Math.hypot(e.clientX - d.cx, e.clientY - d.cy) < 4) return;
      const w = toWorld(e.clientX, e.clientY);
      d.moved = true;
      draw((g) => {
        let next = g;
        for (const [id, at] of d.from) next = moveNode(next, id, snap(at.x + w.x - d.sx), snap(at.y + w.y - d.sy));
        return next;
      });
    } else if (box) {
      const w = toWorld(e.clientX, e.clientY);
      const hit = nodesInBox(graph.nodes, boxHeightsRef.current, { x: box.x0, y: box.y0 }, w);
      setBox({ ...box, x1: w.x, y1: w.y, hit });
    } else if (linkDrag) {
      const w = toWorld(e.clientX, e.clientY);
      setLinkDrag({ ...linkDrag, x: w.x, y: w.y, snap: snapTarget(e.clientX, e.clientY, linkDrag.from, linkDrag.port) });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    panRef.current = null;
    setPanning(false);
    const drag = nodeDragRef.current;
    nodeDragRef.current = null;
    if (drag?.moved && graphRef.current) commit(graphRef.current);
    else if (drag?.only) selectNodes([drag.only]);
    if (box) {
      // Every card the box touches joins the selection (a click without a drag: none).
      const hit = nodesInBox(graph.nodes, boxHeightsRef.current, { x: box.x0, y: box.y0 }, { x: box.x1, y: box.y1 });
      const moved = Math.abs(box.x1 - box.x0) > 2 || Math.abs(box.y1 - box.y0) > 2;
      selectNodes([...new Set([...box.base, ...(moved ? hit : [])])]);
      setBox(null);
    }
    if (!linkDrag) return;
    const pending = linkDrag;
    setLinkDrag(null);
    // Dropped on a card that takes it: into its input. Anywhere else: let go.
    const target = snapTarget(e.clientX, e.clientY, pending.from, pending.port);
    const draft = graphRef.current ?? graph;
    const next = target ? connect(draft, pending.from, pending.port, target) : null;
    const over = document.elementFromPoint(e.clientX, e.clientY);
    // Let go on a card that won't take it: why, when there's something to say (the card only dimmed).
    const card = !next && over instanceof Element ? over.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId : undefined;
    const why = card ? refusalReason(draft, pending.from, pending.port, card) : null;
    if (why) showToast(why, "info");
    // Picked up and dropped again is one undo step with the pick-up; let go, it's gone.
    if (next) commit(next);
    else if (pending.pickedUp) commit(draft);
    else if (over instanceof Element && over.closest(".nv-canvas") && !over.closest(".nv-node")) {
      // Let go on the empty canvas: the blocks that would take it, right there.
      openSearch(e.clientX, e.clientY, { from: pending.from, port: pending.port });
    }
  };

  // The system took the pointer (a gesture, another app): whatever was under way is
  // dropped, as Escape drops it — not finished where the pointer happened to be.
  const onPointerCancel = () => {
    panRef.current = null;
    setPanning(false);
    if (nodeDragRef.current) { nodeDragRef.current = null; discard(); }
    if (box) { selectNodes(box.base); setBox(null); }
    if (linkDrag) { setLinkDrag(null); if (linkDrag.pickedUp) discard(); }
  };

  const onKeyDown = (e: React.KeyboardEvent | KeyboardEvent) => {
    const mod = (e.metaKey || e.ctrlKey) && !e.altKey;
    if (e.key === "Tab") tabAtRef.current = Date.now();
    // An open menu takes the keys: ↑ ↓ Enter as a system menu, Esc closes it.
    if (menu) {
      if (e.key === "Escape") { e.preventDefault(); setMenu(null); focusCanvas(); return; }
      if (menuRef.current && menuKeydown("nativeEvent" in e ? e.nativeEvent : e, menuRef.current, () => setMenu(null))) return;
    }
    if (e.key === "Escape") {
      // What's under way goes first: a drag, a menu — then a field hands the keys back
      // to the canvas, then the selection goes.
      if (linkDrag) { setLinkDrag(null); if (linkDrag.pickedUp) discard(); return; }
      if (box) { selectNodes(box.base); setBox(null); return; }
      if (nodeDragRef.current) { nodeDragRef.current = null; discard(); return; }
      if (showExamples || showZoomMenu || helpOpen) { setShowExamples(false); setShowZoomMenu(false); setShowHelp(false); return; }
      if (search) { closeSearch(); return; }
      if (isTyping(e.target)) { e.preventDefault(); focusCanvas(); return; }
    }
    // ⌘+ / ⌘− / ⌘0 zoom the canvas, as in Figma and a browser (App leaves them to it here).
    if (mod && !e.shiftKey && !isTyping(e.target)) {
      const zoomIn = e.code === "Equal" || e.code === "NumpadAdd" || e.key === "+" || e.key === "=";
      const zoomOut = e.code === "Minus" || e.code === "NumpadSubtract" || e.key === "-";
      const actual = e.code === "Digit0" || e.code === "Numpad0" || e.key === "0";
      if (zoomIn || zoomOut || actual) { e.preventDefault(); zoomStep(zoomIn ? "in" : zoomOut ? "out" : 1); return; }
    }
    // In a text field its own ⌘Z undoes the typing; anywhere else it's the graph's.
    if (mod && (e.code === "KeyZ" || e.code === "KeyY") && !isTextField(e.target)) {
      e.preventDefault();
      if (e.code === "KeyY" || e.shiftKey) redo(); else undo();
      return;
    }
    // In the Report the keys are the page's: arrows scroll it, ⌘C copies its text — the
    // selected cards moved and were copied instead. ⌘A takes its text, not the window's.
    const atBody = !(e.target instanceof Element) || e.target === document.body || e.target === document.documentElement;
    if ((e.target instanceof Element && e.target.closest(".nv-report")) || (atBody && reportDownRef.current)) {
      const report = rootRef.current?.querySelector(".nv-report-body");
      if (mod && e.code === "KeyA" && report) { e.preventDefault(); window.getSelection()?.selectAllChildren(report); }
      return;
    }
    if (isTyping(e.target)) return;
    // Space held: a drag pans (the cursor turns to a hand). A button or tick box reached
    // with Tab is pressed by Space, as everywhere; one merely clicked leaves it to panning.
    if (e.code === "Space" && !mod) {
      if (e.target === tabFocusRef.current && e.target instanceof Element && e.target.matches("button, input[type=checkbox]")) return;
      e.preventDefault();
      if (!spaceRef.current) { spaceRef.current = true; setSpaceHeld(true); }
      return;
    }
    // "/" (as in notes) and a double click: a block by name, where the pointer is.
    if ((e.key === "/" || (e.code === "Slash" && !e.shiftKey)) && !mod) {
      e.preventDefault();
      const c = canvasRef.current!.getBoundingClientRect();
      const p = lastPointerRef.current;
      const inside = p && p.x > c.left && p.x < c.right && p.y > c.top && p.y < c.bottom;
      openSearch(inside ? p.x : c.left + c.width / 2, inside ? p.y : c.top + c.height / 3);
      return;
    }
    // The Menu key and ⇧F10 (Windows): the right-click menu of what's selected.
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      keyMenuAtRef.current = Date.now();
      const c = canvasRef.current!.getBoundingClientRect();
      const v = viewRef.current, k = cssZoomFactor();
      // On the canvas even when what's selected is scrolled out of it.
      const at = (wx: number, wy: number) => ({
        x: Math.min(c.right - 8, Math.max(c.left + 8, c.left + (wx * v.zoom + v.x) * k)),
        y: Math.min(c.bottom - 8, Math.max(c.top + 8, c.top + (wy * v.zoom + v.y) * k)),
      });
      const first = graph.nodes.find((n) => selNodes.includes(n.id));
      const la = selLink && nodeIds.get(selLink.from), lb = selLink && nodeIds.get(selLink.to);
      if (first) setMenu({ ...at(first.x + 24, first.y + HEAD_H), on: "cards" });
      else if (selLink && la && lb) { const m = midpoint(portPoint(la, selLink.port), portPoint(lb, "in")); setMenu({ ...at(m.x, m.y), on: "link", link: selLink }); }
      else setMenu({ x: c.left + c.width / 2, y: c.top + c.height / 3, on: "canvas" });
      return;
    }
    // ⇧1 every block on screen, ⇧2 the selected ones (Figma's keys).
    if (e.shiftKey && !mod && !e.altKey && (e.code === "Digit1" || e.code === "Digit2")) {
      e.preventDefault();
      if (e.code === "Digit1") fitView();
      else if (selNodes.length) fitView(selNodes); // nothing selected: nothing to fit (the menu item is off too)
      return;
    }
    if (mod && !e.shiftKey) {
      // Text selected in the Report is copied by the system (it returned above); a
      // selection left elsewhere doesn't stop the cards being copied.
      if (e.code === "KeyC") { if (copySelected()) e.preventDefault(); return; }
      if (e.code === "KeyX") { if (cutSelected()) e.preventDefault(); return; }
      if (e.code === "KeyV") { if (cardClip) { e.preventDefault(); pasteCards(); } return; }
      if (e.code === "KeyD") { e.preventDefault(); duplicateSelected(); return; }
    }
    // The arrows nudge the selected cards a grid step (⇧: five) — one ⌘Z for a run of them.
    const nudge = ({ ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (nudge && !mod && !e.altKey && selNodes.length) {
      e.preventDefault();
      const k = GRID * (e.shiftKey ? 5 : 1);
      const moved = selNodes.reduce((g, id) => {
        const n = g.nodes.find((x) => x.id === id);
        return n ? moveNode(g, id, snap(n.x) + nudge[0] * k, snap(n.y) + nudge[1] * k) : g;
      }, graphRef.current ?? graph);
      commit(moved, `nudge:${selNodes.join(",")}`);
      return;
    }
    const hasSel = selNodes.length > 0 || !!selLink;
    if (mod && e.code === "KeyA") { e.preventDefault(); selectNodes(graph.nodes.map((n) => n.id)); }
    else if ((e.key === "Delete" || e.key === "Backspace") && hasSel) { e.preventDefault(); deleteSelected(); }
    else if (e.key === "Escape" && hasSel) clearSelection();
  };
  keyHandlerRef.current = onKeyDown;

  // ── What the cards say ──

  // On what's kept by now, not this render's graph: a field left by a click elsewhere
  // (a block dropped, an option picked) sets its value after that click committed, in
  // the same tick — on the old graph it undid the click.
  const set = (node: GraphNode, key: string, value: ParamValue) =>
    commit(setParam(graphRef.current ?? graph, node.id, key, value), `${node.id}:${key}`);
  const count = (node: GraphNode, port: PortName) => plan?.flows[node.id]?.[port];
  const fields: FieldsContext = {
    name: path.slice(path.lastIndexOf("/") + 1).replace(/\.node$/i, ""),
    plan, fieldStats, vaultFields, feeding, warnings, hasSchedule: graph.nodes.some((n) => n.kind === "notes"), tags, folders, notes, templates: noteTemplates, vaultPath, set, onOpenNote, focusCanvas,
    redo: (node, paths) => { void onRedo(node.id, paths).then(() => setRedone((n) => n + 1)); },
    // The button went with the old card: the keys go back to the canvas (⌘Z undoes it).
    upgrade: (node) => { commit(upgradeNodes(graphRef.current ?? graph, [node.id])); focusCanvas(); },
  };

  /** An example graph, beside what's there (on an empty canvas, where the example put it).
   *  Its nodes get this graph's next ids — an emptied canvas mustn't hand out old ones. */
  const addExample = (example: NodeGraph) => {
    fitPendingRef.current = true;
    const before = new Set(graph.nodes.map((n) => n.id));
    const next = addGraph(graph, example);
    exampleNodesRef.current = new Set(next.nodes.filter((n) => !before.has(n.id)).map((n) => n.id));
    commit(next);
    setShowExamples(false);
  };
  const examples: [string, () => NodeGraph][] = [
    [t("Example: done notes to a folder"), routingExample],
    [t("Example: review untouched notes"), () => reviewExample(`${t("To review")}.md`, t("To review"))],
    [t("Example: new notes get a field"), inboxExample],
    [t("Example: log done notes"), doneLogExample],
    [t("Example: a daily note"), dailyExample],
  ];

  const nodeIds = new Map(graph.nodes.map((n) => [n.id, n]));

  type MenuItem = { label: string; keys?: string; act: () => void; off?: boolean; danger?: boolean } | "sep";
  const delKey = IS_MAC ? "⌫" : "Del";
  /** The right-click menu's commands, with their keys — where ⌘D, ⌫, ⌘A are learnt. */
  const menuItems = (): MenuItem[] => {
    if (!menu) return [];
    if (menu.on === "link") {
      const link = menu.link;
      return [{ label: t("Remove link"), keys: delKey, danger: true, act: () => { if (link) commit(disconnect(graphRef.current ?? graph, link)); clearSelection(); } }];
    }
    if (menu.on === "cards") {
      const linked = graph.links.some((l) => selNodes.includes(l.from) || selNodes.includes(l.to));
      const folding = graph.nodes.some((n) => selNodes.includes(n.id) && !n.collapsed);
      return [
        { label: folding ? t("Collapse") : t("Expand"), act: () => toggleFold(selNodes) },
        "sep",
        { label: t("Duplicate"), keys: `${modKey}D`, act: duplicateSelected },
        { label: t("Copy"), keys: `${modKey}C`, act: () => { copySelected(); } },
        { label: t("Cut"), keys: `${modKey}X`, act: () => { cutSelected(); } },
        { label: t("Disconnect all links"), act: unlinkSelected, off: !linked },
        "sep",
        { label: t("Delete"), keys: delKey, danger: true, act: deleteSelected },
      ];
    }
    const at = { x: menu.x, y: menu.y };
    return [
      { label: t("Add block…"), keys: "/", act: () => openSearch(at.x, at.y) },
      { label: t("Paste"), keys: `${modKey}V`, act: () => pasteCards(at), off: !cardClip },
      "sep",
      { label: t("Select all"), keys: `${modKey}A`, act: () => selectNodes(graph.nodes.map((n) => n.id)), off: !graph.nodes.length },
      { label: t("Fit all blocks"), keys: "⇧1", act: () => fitView(), off: !graph.nodes.length },
      "sep",
      { label: t("Undo"), keys: `${modKey}Z`, act: undo, off: !canUndo() },
      { label: t("Redo"), keys: IS_MAC ? "⇧⌘Z" : "Ctrl+Y", act: redo, off: !canRedo() },
    ];
  };
  // The hovered link while it's still there: deleted under the pointer (Delete, ⌘Z) its
  // curve went with no pointerleave, and its × stayed on the canvas.
  const hovered = hoverLink && graph.links.some((l) => sameLink(l, hoverLink)) ? hoverLink : null;
  const last = log[0];
  // Started only on a note ("From ⌘P" its only source): Run now has nothing to hand on —
  // it answered "nothing to do", which looked broken.
  const sources = graph.nodes.filter((n) => NODE_KINDS[n.kind].category === "source");
  const onNoteOnly = sources.length > 0 && sources.every((n) => n.kind === "command");
  const onNoteHint = onThisOs(t("Runs on a note from ⌘P or its right-click menu"));
  const timeFmt = new Intl.DateTimeFormat(getLang(), { hour: "2-digit", minute: "2-digit" });
  // On in the file, but not approved here (made or changed elsewhere): off here until
  // it's turned on here. One started only on a note isn't run by Run now (it's off for
  // it), and ⌘P runs it on or off: what it's for is said instead.
  const offNote = (tail = "") => (onNoteOnly
    ? <span className="nv-dim">{onNoteHint}{tail}</span>
    : graph.enabled
    ? <span className="nv-warn">{t("Not on for this computer yet — runs only on Run now")}{tail}</span>
    : <span className="nv-dim">{t("Off — runs only on Run now")}{tail}</span>);

  return (
    <CanvasFocus.Provider value={focusCanvas}>
    <CanvasZoom.Provider value={view.zoom}>
    {/* data-esc: the canvas has something an Esc cancels — Focus mode (App) leaves it be. */}
    <div className="nv-view" data-path={path} ref={rootRef} onKeyDown={onKeyDown}
      onFocus={(e) => { tabFocusRef.current = Date.now() - tabAtRef.current < 500 ? e.target : null; }}
      data-esc={linkDrag || box || showExamples || showZoomMenu || helpOpen || search || menu || selNodes.length > 0 || selLink ? "" : undefined}>
      <div className="nv-toolbar">
        <span className="nv-title">{path.slice(path.lastIndexOf("/") + 1).replace(/\.node$/i, "")}</span>
        {/* A button that says the state: grey "Off", amber "On". A checkbox labelled "On"
            read as on even unticked — and a new automation starts off. */}
        <button
          className={`nv-btn nv-onoff${on ? " on" : ""}`}
          aria-pressed={on}
          title={on ? t("On: the automation runs on its own")
            : graph.enabled ? t("On in the file, but not for this computer: one made or changed elsewhere runs on its own here only once you turn it on here")
            : t("Off: the automation never runs on its own")}
          onClick={() => {
            if (on) commit({ ...graph, enabled: false });
            else {
              // Turned on here: approved on this computer — the graph on the canvas, as
              // it's written (the commit writes it even when it was on in the file). One
              // not approved yet is asked about in the system's own dialog first, so no
              // page code turns it on by itself; Cancel leaves it as it was.
              const next = { ...graph, enabled: true };
              void approveText(serializeGraph(next), path).then((ok) => {
                if (!ok) return;
                // As it is now: a sync while the dialog was open isn't written over (one
                // that changed what it does reads as not approved — the lookup on `content`).
                commit({ ...(graphRef.current ?? next), enabled: true });
                setApproved(true);
              });
            }
            focusCanvas();
          }}
        >
          {on ? t("On") : t("Off")}
        </button>
        {/* The hint on a wrapper: a disabled button shows no tooltip in every engine. */}
        <span className="nv-btn-wrap" title={onNoteOnly ? onNoteHint : undefined}>
          <button
            className="nv-btn nv-btn--accent"
            disabled={running || graph.nodes.length === 0 || onNoteOnly}
            onClick={async () => {
              setRunning(true);
              try { await runNow(graph); } finally { setRunning(false); }
            }}
          >
            {running ? t("Running…") : t("Run now")}
          </button>
        </span>
        <span className="nv-status">
          {/* Off is said for as long as it's off — it went away after the first Run now,
              and "it worked" read as "it's on". */}
          {!isConflictCopy(path) && !on && graph.nodes.length > 0 && last && offNote(" · ")}
          {isConflictCopy(path) ? <span className="nv-warn">{t("Sync conflict copy — doesn't run")}</span> : last ? (last.error
            // What went wrong is a hover away; a click opens the run in the history.
            ? <button className="nv-link-btn nv-warn" title={last.error} onClick={() => { setReportTab("history"); setReportOpened((n) => n + 1); setShowReport(true); }}>
                {t("Last run {time} failed", { time: timeFmt.format(last.at) })}
              </button>
            : t("Last run {time}: {what}", { time: timeFmt.format(last.at), what: runSummary(last) }))
            : !on && graph.nodes.length > 0 && offNote()}
        </span>
        {/* An empty canvas offers the examples in its middle; this one is for adding to a graph. */}
        <div className="nv-menu-wrap nv-menu-wrap--examples" hidden={graph.nodes.length === 0}>
          <button className="nv-btn" onClick={() => setShowExamples((v) => !v)}>{t("Examples")} ▾</button>
          {showExamples && (
            <div className="nv-menu" onMouseLeave={() => setShowExamples(false)}>
              {examples.map(([label, make]) => (
                <button key={label} className="nv-menu-item" onClick={() => addExample(make())}>{label.replace(/^[^:]+:\s*/, "")}</button>
              ))}
            </div>
          )}
        </div>
        <button className={`nv-btn${showReport ? " on" : ""}`} title={t("What Run now would do, and the past runs")} onClick={() => { setReportTab("plan"); setShowReport((v) => !v); }}>
          {t("Report")}
        </button>
        <div className="nv-menu-wrap nv-menu-wrap--zoom">
          <button className={`nv-btn nv-zoom${showZoomMenu ? " on" : ""}`} title={t("Zoom")} onClick={() => setShowZoomMenu((v) => !v)}>
            {Math.round(view.zoom * 100)}% ▾
          </button>
          {showZoomMenu && (
            <div className="nv-menu nv-menu--keys">
              {([
                [t("Zoom in"), `${modKey}+`, () => zoomStep("in")],
                [t("Zoom out"), `${modKey}−`, () => zoomStep("out")],
                [t("Actual size"), `${modKey}0`, () => zoomStep(1)],
                [t("Fit all blocks"), "⇧1", () => fitView()],
                [t("Fit the selected blocks"), "⇧2", () => fitView(selNodes)],
              ] as [string, string, () => void][]).map(([label, keys, act]) => (
                <button key={label} className="nv-menu-item" disabled={label === t("Fit the selected blocks") && selNodes.length === 0}
                  onClick={() => { act(); setShowZoomMenu(false); focusCanvas(); }}>
                  <span>{label}</span><span className="nv-menu-keys">{keys}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {/* The empty canvas shows the sheet in its middle; this one is for a graph being built. */}
        <button className={`nv-btn nv-help-btn${helpOpen ? " on" : ""}`} hidden={graph.nodes.length === 0}
          title={t("How to build an automation")} aria-label={t("How to build an automation")}
          aria-expanded={helpOpen} aria-controls={helpOpen ? helpId : undefined} onClick={() => setShowHelp((v) => !v)}>
          ?
        </button>
      </div>

      <div className="nv-main">
        <div
          ref={canvasRef}
          className={`nv-canvas${linkDrag ? " nv-canvas--linking" : ""}${panning ? " nv-canvas--panning" : spaceHeld ? " nv-canvas--space" : ""}`}
          tabIndex={0}
          style={{
            backgroundPosition: `${view.x}px ${view.y}px`,
            backgroundSize: `${20 * view.zoom}px ${20 * view.zoom}px`,
          }}
          onPointerDownCapture={() => { bgDownRef.current = false; }}
          onPointerDown={onBackgroundDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          // Right click on the canvas (cards and links have their own): what's done to it all.
          onContextMenu={(e) => {
            e.preventDefault();
            if (box || linkDrag || Date.now() - keyMenuAtRef.current < 1000) return;
            setSearch(null);
            setMenu({ x: e.clientX, y: e.clientY, on: "canvas" });
          }}
          onDoubleClick={(e) => {
            // Pressed on the background, and still over it: a card's own double click comes
            // here too (the canvas holds the pointer while a card is pressed).
            const over = document.elementFromPoint(e.clientX, e.clientY);
            // On a block's head (not its buttons): the block folds into a bar, or opens again.
            const head = over instanceof Element && !isControl(over) ? over.closest(".nv-node-head") : null;
            const folded = head?.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
            if (folded) { toggleFold([folded]); return; }
            if (!bgDownRef.current || !(over instanceof Element) || over.closest(".nv-node, .nv-link-hit, .nv-link-del, .nv-sheet, .nv-search")) return;
            openSearch(e.clientX, e.clientY);
          }}
          // Focus going to a field out of sight scrolls the clipped canvas by itself, and
          // every click missed from then on: the scroll is turned into a pan of the view.
          onScroll={(e) => {
            const el = e.currentTarget;
            const dx = el.scrollLeft, dy = el.scrollTop;
            if (!dx && !dy) return;
            el.scrollLeft = 0;
            el.scrollTop = 0;
            setView((v) => ({ ...v, x: v.x - dx, y: v.y - dy }));
          }}
        >
          {/* Above 100% the world is laid out at twice its size (CSS zoom) and the transform
              scales it down: text is drawn at that size — a scaled-up layer was soft. */}
          <div className="nv-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom / sharp})` }}>
          <div className="nv-world-in" style={{ zoom: sharp }}>
            {/* Mounted anew whenever a line goes (a link, the selection's glow, the draft
                of a drag): WebKit doesn't repaint where a removed SVG child was, and bits
                of a deleted link stayed on the canvas. A whole element going is repainted. */}
            <svg
              key={`${graph.links.map((l) => `${l.from}:${l.port}:${l.to}`).join("|")}#${selLink ? `${selLink.from}:${selLink.port}:${selLink.to}` : ""}#${linkDrag || search?.from ? 1 : 0}`}
              className="nv-links"
              width={SVG_REACH * 2}
              height={SVG_REACH * 2}
              style={{ left: -SVG_REACH, top: -SVG_REACH }}
            >
              <g transform={`translate(${SVG_REACH} ${SVG_REACH})`}>
              {graph.links.map((l) => {
                const a = nodeIds.get(l.from), b = nodeIds.get(l.to);
                if (!a || !b) return null;
                const d = curve(portPoint(a, l.port), portPoint(b, "in"));
                const isSel = !!selLink && sameLink(selLink, l);
                const isHover = !linkDrag && !!hovered && sameLink(hovered, l);
                return (
                  <g key={`${l.from}:${l.port}:${l.to}`}>
                    <path
                      d={d}
                      className="nv-link-hit"
                      onPointerDown={(e) => { if (startPan(e)) return; e.stopPropagation(); focusCanvas(); selectLink(l); }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (Date.now() - keyMenuAtRef.current < 1000) return;
                        selectLink(l);
                        setMenu({ x: e.clientX, y: e.clientY, on: "link", link: l });
                      }}
                      onPointerEnter={() => hoverOn(l)}
                      onPointerLeave={hoverOff}
                    />
                    {isSel && <path d={d} className="nv-link-glow" />}
                    <path d={d} className={`nv-link nv-link--${l.port}${isSel ? " nv-link--selected" : ""}${isHover ? " nv-link--hover" : ""}`} />
                  </g>
                );
              })}
              {linkDrag && nodeIds.get(linkDrag.from) && (() => {
                // Over a card that takes it, the curve ends at that card's input already.
                const snapTo = linkDrag.snap ? nodeIds.get(linkDrag.snap) : undefined;
                const end = snapTo ? portPoint(snapTo, "in") : linkDrag;
                return <path d={curve(portPoint(nodeIds.get(linkDrag.from)!, linkDrag.port), end)} className={`nv-link nv-link--${linkDrag.port} nv-link--draft${snapTo ? " nv-link--snapped" : ""}`} />;
              })()}
              {/* The link let go stays drawn while its block is being picked. */}
              {search?.from && nodeIds.get(search.from.from) && (
                <path d={curve(portPoint(nodeIds.get(search.from.from)!, search.from.port), { x: search.wx, y: search.wy })} className={`nv-link nv-link--${search.from.port} nv-link--draft`} />
              )}
              </g>
            </svg>

            {/* The × of the selected link, and of the one under the pointer — removing a link
                took selecting it first. */}
            {[selLink, linkDrag ? null : hovered]
              .filter((l, i, all): l is GraphLink => !!l && (i === 0 || !all[0] || !sameLink(all[0], l)))
              .map((l) => {
                const a = nodeIds.get(l.from), b = nodeIds.get(l.to);
                if (!a || !b) return null;
                const m = midpoint(portPoint(a, l.port), portPoint(b, "in"));
                return (
                  <button
                    key={`${l.from}:${l.port}:${l.to}`}
                    className="nv-link-del"
                    tabIndex={-1}
                    style={{ left: m.x, top: m.y }}
                    title={t("Remove link")}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerEnter={() => hoverOn(l)}
                    onPointerLeave={hoverOff}
                    onClick={() => {
                      commit(disconnect(graphRef.current ?? graph, l));
                      if (selLink && sameLink(selLink, l)) setSelLink(null);
                      setHoverLink(null);
                      focusCanvas();
                    }}
                  >×</button>
                );
              })}

            {graph.nodes.map((node) => {
              const spec = NODE_KINDS[node.kind];
              const isSel = selNodes.includes(node.id) || !!box?.hit.includes(node.id);
              const linkedIn = graph.links.some((l) => l.to === node.id);
              const foot = <NodeFooter node={node} c={fields} unlinked={spec.input && !linkedIn} />;
              const summary = node.collapsed ? nodeSummary(node) : "";
              // While a link is drawn: the cards it can't go into dim; the one under the
              // pointer that takes it has its input lit — not the card, which read as selected.
              const linking = linkDrag && linkDrag.from !== node.id
                ? (connect(graph, linkDrag.from, linkDrag.port, node.id) ? (linkDrag.snap === node.id ? " nv-node--snap" : "") : " nv-node--blocked") : "";
              return (
                <div
                  key={node.id}
                  data-node-id={node.id}
                  className={`nv-node nv-node--${spec.category}${node.collapsed ? " nv-node--bar" : ""}${isSel ? " nv-node--selected" : ""}${linking}`}
                  style={{ left: node.x, top: node.y, width: NODE_W, ...(node.collapsed ? { height: BAR_H } : {}) }}
                  onContextMenu={(e) => {
                    e.stopPropagation();
                    // A text field keeps the system's own menu (cut, copy, paste).
                    if (isTextField(e.target)) return;
                    e.preventDefault();
                    if (Date.now() - keyMenuAtRef.current < 1000) return;
                    if (!selNodes.includes(node.id)) selectNodes([node.id]);
                    setMenu({ x: e.clientX, y: e.clientY, on: "cards" });
                  }}
                  // Tab into one of its fields: this card is the one ⌫ and ⌘Z act on, and
                  // it comes on screen (a click into a field leaves the view be).
                  onFocus={() => {
                    if (!selNodes.includes(node.id)) selectNodes([node.id]);
                    if (Date.now() - tabAtRef.current < 500) showCards([node.id]);
                  }}
                  onPointerDown={(e) => {
                    if (startPan(e)) return;
                    // ⌃-click on a Mac is a right click: its menu, not a toggle.
                    if (IS_MAC && e.ctrlKey && e.button === 0) { e.stopPropagation(); return; }
                    // Anywhere in the card but a field, a button or a port it's picked up —
                    // as by its head (⇧/⌘ toggles it in the selection); a 30px head was the
                    // only handle.
                    if (e.button === 0 && !isControl(e.target)) { onHeadDown(e, node); return; }
                    e.stopPropagation();
                    if (!selNodes.includes(node.id)) selectNodes([node.id]);
                    // A click in the card (not in a field) keeps the canvas's keys: ⌘Z, Delete.
                    if (!isTyping(e.target) && !(e.target as HTMLElement).closest("button, .nv-picker, .nv-suggest")) focusCanvas();
                  }}
                >
                  <div
                    className="nv-node-head"
                    style={{ height: node.collapsed ? BAR_H : HEAD_H }}
                    title={node.collapsed && summary ? `${kindHint(node.kind)}\n\n${summary}` : kindHint(node.kind)}
                  >
                    {/* Out of the Tab order, as the ×: Space there pressed the button. */}
                    <button className="nv-node-fold" tabIndex={-1} title={node.collapsed ? t("Expand") : t("Collapse")} aria-expanded={!node.collapsed}
                      onPointerDown={(e) => e.stopPropagation()} onClick={() => toggleFold([node.id])}>{node.collapsed ? "▸" : "▾"}</button>
                    {node.collapsed ? (
                      <span className="nv-node-titles">
                        <span className="nv-node-title">{kindTitle(node.kind)}</span>
                        {summary && <span className="nv-node-sum">{summary}</span>}
                      </span>
                    ) : (
                      <span className="nv-node-title">{kindTitle(node.kind)}</span>
                    )}
                    {/* Out of the Tab order: the first stop was this ×, and Space deleted the block. */}
                    <button className="nv-node-del" tabIndex={-1} title={t("Delete block")} onPointerDown={(e) => e.stopPropagation()} onClick={() => {
                      commit(removeNode(graph, node.id));
                      setSelNodes((ids) => ids.filter((id) => id !== node.id));
                      setSelLink((l) => (l && (l.from === node.id || l.to === node.id) ? null : l));
                    }}>×</button>
                  </div>
                  {node.collapsed ? (
                    // Folded: the dots on the bar's edges, where portPoint puts the links' ends.
                    <>
                      {spec.input && (
                        <div className="nv-row nv-row--in nv-bar-port" style={{ top: portPoint(node, "in").y - node.y }}>
                          <span
                            className={`nv-port nv-port--in${linkedIn ? "" : " nv-port--free"}`}
                            title={linkedIn ? t("Drag to unhook the link") : t("Notes come in here")}
                            onPointerDown={(e) => onInPortDown(e, node)}
                          />
                        </div>
                      )}
                      {spec.outputs.map((port) => (
                        <div key={port} className="nv-row nv-row--out nv-bar-port" style={{ top: portPoint(node, port).y - node.y }}>
                          <span
                            className={`nv-port nv-port--${port}${graph.links.some((l) => l.from === node.id && l.port === port) ? "" : " nv-port--free"}`}
                            title={`${portLabel(port)} — ${t("Drag to another block")}`}
                            onPointerDown={(e) => onOutPortDown(e, node, port)}
                          />
                        </div>
                      ))}
                    </>
                  ) : <>
                  {spec.outputs.map((port) => {
                    const n = count(node, port);
                    const free = !graph.links.some((l) => l.from === node.id && l.port === port);
                    return (
                      <div key={port} className="nv-row nv-row--out" style={{ height: ROW_H }}>
                        {n && (
                          <span className="nv-count" title={[
                            tp("Run now: {n} note here|Run now: {n} notes here", n.length),
                            saveFed.get(node.id) === "saved" ? t("On a save only the note saved goes through")
                              : saveFed.get(node.id) === "ticks" ? t("On a save only the notes ticked in the note saved go through") : "",
                            n.length ? names(n) : "",
                          ].filter(Boolean).join("\n")}>{n.length}</span>
                        )}
                        <span className="nv-row-label">{portLabel(port)}</span>
                        {/* A dot with no link is a ring (Unreal, n8n): what's linked is filled. */}
                        <span
                          className={`nv-port nv-port--${port}${free ? " nv-port--free" : ""}`}
                          title={t("Drag to another block")}
                          onPointerDown={(e) => onOutPortDown(e, node, port)}
                        />
                      </div>
                    );
                  })}
                  {spec.input && (
                    <div className="nv-row nv-row--in" style={{ height: ROW_H }}>
                      <span
                        className={`nv-port nv-port--in${linkedIn ? "" : " nv-port--free"}`}
                        title={linkedIn ? t("Drag to unhook the link") : t("Notes come in here")}
                        onPointerDown={(e) => onInPortDown(e, node)}
                      />
                      <span className="nv-row-label">{portLabel("in")}</span>
                    </div>
                  )}
                  <div className="nv-node-body"><NodeFields node={node} c={fields} /></div>
                  {foot && <div className="nv-node-foot">{foot}</div>}
                  </>}
                </div>
              );
            })}
          </div>
          </div>

          {box && (
            <div
              className="nv-box"
              style={{
                left: Math.min(box.x0, box.x1) * view.zoom + view.x,
                top: Math.min(box.y0, box.y1) * view.zoom + view.y,
                width: Math.abs(box.x1 - box.x0) * view.zoom,
                height: Math.abs(box.y1 - box.y0) * view.zoom,
              }}
            />
          )}

          {search && (
            <BlockSearch
              x={search.x}
              y={search.y}
              kinds={search.from ? KIND_ORDER.filter((k) => NODE_KINDS[k].input) : KIND_ORDER}
              marks={searchMarks}
              onPick={pickBlock}
              onClose={closeSearch}
            />
          )}

          {graph.nodes.length === 0 && (
            <div className="nv-empty nv-sheet" onPointerDown={(e) => e.stopPropagation()}>
              <NodeCheatSheet />
              <div className="nv-empty-examples">
                <div className="nv-sheet-line">{t("Start from an example and change the folders:")}</div>
                <div className="nv-empty-actions">
                  {/* "Example:" is said once, above them (as the toolbar's menu leaves it out). */}
                  {examples.map(([label, make]) => <button key={label} className="nv-btn" onClick={() => addExample(make())}>{label.replace(/^[^:]+:\s*/, "")}</button>)}
                </div>
              </div>
            </div>
          )}
          {helpOpen && (
            <div id={helpId} className="nv-help-popover nv-sheet" role="dialog" aria-label={t("How to build an automation")}
              onPointerDown={(e) => e.stopPropagation()}>
              <NodeCheatSheet />
            </div>
          )}
        </div>
        {showReport && <NodeReport key={`${reportTab}:${reportOpened}`} initialTab={reportTab} plan={plan} log={log} vaultPath={vaultPath} onUndo={onUndoRun} onOpenNote={onOpenNote} emptyText={onNoteOnly ? onNoteHint : undefined} />}
        {/* On the right: the canvas, where the graph is, takes the middle of the window. */}
        <NodePalette viewRef={rootRef} onDrop={dropBlock} />
      </div>

      {menu && (
        <div
          className="context-menu nv-ctx"
          ref={(el) => { menuRef.current = el; clampPopupToViewport(el); }}
          style={{ top: toCssPx(menu.y), left: toCssPx(menu.x) }}
          onPointerDown={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {menuItems().map((item, i) => item === "sep" ? <div key={i} className="context-menu-sep" /> : (
            <div
              key={item.label}
              className={`context-menu-item${item.danger ? " delete" : ""}${item.off ? " disabled" : ""}`}
              onClick={() => { if (item.off) return; setMenu(null); focusCanvas(); item.act(); }}
            >
              {item.label}{item.keys && <span className="context-menu-kbd">{item.keys}</span>}
            </div>
          ))}
        </div>
      )}

    </div>
    </CanvasZoom.Provider>
    </CanvasFocus.Provider>
  );
}
