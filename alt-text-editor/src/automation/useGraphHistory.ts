// The graph a .node canvas edits, its ⌘Z / ⇧⌘Z history, and the write to the file.
// A snapshot per change; a run of edits to one field is one step (typing a name isn't
// undone letter by letter). Moves made by a drag are shown as drafts and kept as one
// step at the release.

import React from "react";
import { parseGraph, serializeGraph, type NodeGraph } from "./nodeGraph";

/** A change is written this long after the last one. */
const SAVE_DELAY_MS = 300;
/** Edits with the same key this close together are one undo step. */
const MERGE_MS = 1500;
const MAX_STEPS = 100;

type LastEdit = { key: string; at: number } | null;

/** The undo stack after a change from `prev` to `next`. A change with the key of the
 *  edit just before (within MERGE_MS) joins that step; one that ends where the step
 *  began (a letter typed and taken back) leaves no step at all, and the edit after it starts one of its own —
 *  merged into a step already gone, it had nothing to undo to. Pure — see tests. */
export function historyStep(
  undo: NodeGraph[], last: LastEdit, prev: NodeGraph, next: NodeGraph, mergeKey: string | undefined, now: number,
): { undo: NodeGraph[]; last: LastEdit } {
  const merge = !!mergeKey && last?.key === mergeKey && now - last.at < MERGE_MS;
  const own = mergeKey ? { key: mergeKey, at: now } : null;
  if (!merge) return { undo: [...undo.slice(-(MAX_STEPS - 1)), prev], last: own };
  const top = undo[undo.length - 1];
  if (top && serializeGraph(top) === serializeGraph(next)) return { undo: undo.slice(0, -1), last: null };
  return { undo, last: own };
}

/** `onSave(text, base)`: `base` is the file's text this write stands on — as opened, as
 *  it came in from elsewhere, or this canvas's own last write (nodeTrust: an approval
 *  follows an edit made here, never one that came from elsewhere). */
export function useGraphHistory(content: string, onSave: (content: string, base: string) => void) {
  // null: the file isn't a graph (broken JSON) — the canvas shows the text and never writes.
  const [graph, setGraph] = React.useState<NodeGraph | null>(() => {
    try { return parseGraph(content); } catch { return null; }
  });
  const graphRef = React.useRef(graph);
  graphRef.current = graph;
  const onSaveRef = React.useRef(onSave);
  onSaveRef.current = onSave;
  const saveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const committedRef = React.useRef(graph);
  const undoRef = React.useRef<NodeGraph[]>([]);
  const redoRef = React.useRef<NodeGraph[]>([]);
  const lastEditRef = React.useRef<LastEdit>(null);

  /** What this canvas wrote lately — the file coming back as that isn't a change. */
  const writtenRef = React.useRef<string[]>([]);
  /** The file's text the graph on the canvas stands on (see onSave's `base`). */
  const baseRef = React.useRef(content);
  const write = React.useCallback((text: string) => {
    writtenRef.current = [...writtenRef.current.slice(-4), text];
    const base = baseRef.current;
    baseRef.current = text;
    onSaveRef.current(text, base);
  }, []);

  const show = React.useCallback((next: NodeGraph) => {
    setGraph(next);
    graphRef.current = next;
    committedRef.current = next;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      write(serializeGraph(next));
    }, SAVE_DELAY_MS);
  }, [write]);

  // The file changed under the open canvas (the other computer, a sync): shown, as one
  // more step — ⌘Z brings back what was here. Kept as it was, the canvas wrote its old
  // graph over the change at the next touch. A write of ours still waiting wins.
  const seenRef = React.useRef(content);
  React.useEffect(() => {
    if (content === seenRef.current) return;
    seenRef.current = content;
    if (saveTimerRef.current || writtenRef.current.includes(content)) return;
    let next: NodeGraph;
    try { next = parseGraph(content); } catch { return; }
    const cur = committedRef.current;
    if (!cur || serializeGraph(cur) === serializeGraph(next)) return;
    undoRef.current = [...undoRef.current.slice(-(MAX_STEPS - 1)), cur];
    redoRef.current = [];
    lastEditRef.current = null;
    writtenRef.current = [];
    baseRef.current = content;
    setGraph(next);
    graphRef.current = next;
    committedRef.current = next;
  }, [content]);

  /** A change the file keeps: shown now, written a moment later (typing in a field).
   *  `mergeKey`: changes with the same key in quick succession are one undo step. */
  const commit = React.useCallback((next: NodeGraph, mergeKey?: string) => {
    const prev = committedRef.current;
    // The same graph again (a click that snapped back to its spot): no step.
    if (prev && prev !== next && serializeGraph(prev) !== serializeGraph(next)) {
      const step = historyStep(undoRef.current, lastEditRef.current, prev, next, mergeKey, Date.now());
      undoRef.current = step.undo;
      lastEditRef.current = step.last;
      redoRef.current = [];
    }
    show(next);
  }, [show]);

  /** One step back (or forward); false when there's none. */
  const step = (from: React.MutableRefObject<NodeGraph[]>, to: React.MutableRefObject<NodeGraph[]>): boolean => {
    const target = from.current.pop();
    if (!target || !committedRef.current) return false;
    to.current.push(committedRef.current);
    lastEditRef.current = null;
    show(target);
    return true;
  };
  const undo = () => step(undoRef, redoRef);
  const redo = () => step(redoRef, undoRef);
  /** Is there a step to take back (or forward)? Read as a menu opens. */
  const canUndo = () => undoRef.current.length > 0;
  const canRedo = () => redoRef.current.length > 0;

  /** Shown, not kept: a card following the pointer. commit() at the release keeps it —
   *  graphRef follows at once, the release may come before React draws the last move. */
  const draw = (update: (g: NodeGraph) => NodeGraph) => {
    // From the ref, now: an updater runs only at React's next render, and a release
    // before it committed a position a few moves old.
    if (!graphRef.current) return;
    const next = update(graphRef.current);
    graphRef.current = next;
    setGraph(next);
  };
  /** A draft dropped (Escape mid-drag): back to what's kept. */
  const discard = () => { setGraph(committedRef.current); graphRef.current = committedRef.current; };

  // Leaving the file — or the app quitting ("voidless:flush", App) — lands a write
  // still waiting.
  React.useEffect(() => {
    const land = () => {
      if (!saveTimerRef.current || !committedRef.current) return;
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      write(serializeGraph(committedRef.current));
    };
    window.addEventListener("voidless:flush", land);
    return () => { window.removeEventListener("voidless:flush", land); land(); };
  }, [write]);

  return { graph, graphRef, commit, undo, redo, canUndo, canRedo, draw, discard };
}
