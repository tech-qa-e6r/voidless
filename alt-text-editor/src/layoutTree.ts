import type { CSSProperties } from "react";

// Pane layout is a tree: each leaf hosts one EditorPane, splits arrange children
// vertically/horizontally. Rendered flat (absolute positioning) — see CLAUDE.md.
export interface LayoutLeaf {
  type: "leaf";
  id: string;
  paneId: string;
  size: number;
}

export interface LayoutSplit {
  type: "split";
  id: string;
  dir: "vertical" | "horizontal";
  children: LayoutNode[];
  size: number;
}

export type LayoutNode = LayoutLeaf | LayoutSplit;

// Loose shape of a LayoutNode as read back from the persisted session JSON
// (every field optional — the store may hold a partial/legacy tree).
export interface SerializedLayoutNode {
  type?: "leaf" | "split";
  id?: string;
  dir?: "vertical" | "horizontal";
  size?: number;
  children?: SerializedLayoutNode[];
}

// ─── Layout tree helpers (pure) ───

export function getLeafIds(node: LayoutNode): string[] {
  if (node.type === "leaf") return [node.paneId];
  return node.children.flatMap(getLeafIds);
}

/** The pane other than `from` whose note on screen is `path`, or null — where a link to
 *  that note in `from` goes instead of opening it a second time. `activeOf` gives a
 *  pane's active note. */
export function otherPaneShowing(root: LayoutNode, from: string, path: string, activeOf: (paneId: string) => string | null | undefined): string | null {
  return getLeafIds(root).find((id) => id !== from && activeOf(id) === path) ?? null;
}

export function findNodeById(root: LayoutNode, id: string): LayoutNode | null {
  if (root.id === id) return root;
  if (root.type === "split") {
    for (const child of root.children) {
      const found = findNodeById(child, id);
      if (found) return found;
    }
  }
  return null;
}

export function addLeafToTree(
  root: LayoutNode,
  targetPaneId: string,
  newLeaf: LayoutLeaf,
  direction: "vertical" | "horizontal",
  newSplitId: string,
  position: "before" | "after" = "after",
): LayoutNode {
  if (root.type === "leaf") {
    if (root.paneId !== targetPaneId) return root;
    const children = position === "after"
      ? [{ ...root, size: 1 }, { ...newLeaf, size: 1 }]
      : [{ ...newLeaf, size: 1 }, { ...root, size: 1 }];
    return { type: "split", id: newSplitId, dir: direction, children, size: root.size };
  }
  const targetChildIdx = root.children.findIndex(
    (c): c is LayoutLeaf => c.type === "leaf" && c.paneId === targetPaneId,
  );
  if (targetChildIdx !== -1 && root.dir === direction) {
    // Give the newcomer the average of its siblings' sizes so it gets a fair share
    // regardless of the current size scale (divider drags leave sizes in pixel units).
    const avg = root.children.reduce((s, c) => s + c.size, 0) / root.children.length;
    const newChildren = [...root.children];
    newChildren.splice(position === "after" ? targetChildIdx + 1 : targetChildIdx, 0, { ...newLeaf, size: avg });
    return { ...root, children: newChildren };
  }
  return { ...root, children: root.children.map(c => addLeafToTree(c, targetPaneId, newLeaf, direction, newSplitId, position)) };
}

export function treeToString(node: LayoutNode): string {
  if (node.type === "leaf") return `${node.paneId}(sz=${node.size})`;
  return `${node.dir}[${node.children.map(treeToString).join(",")}](sz=${node.size})`;
}

export function removeNodeByIdFromTree(root: LayoutNode, nodeId: string): LayoutNode | null {
  if (root.id === nodeId) return null;
  if (root.type === "leaf") return root;
  const newChildren = root.children
    .map(c => removeNodeByIdFromTree(c, nodeId))
    .filter((c): c is LayoutNode => c !== null);
  if (newChildren.length === 0) return null;
  if (newChildren.length === 1) return { ...newChildren[0], size: root.size };
  return { ...root, children: newChildren };
}

export function resizeSiblings(
  root: LayoutNode,
  aId: string,
  bId: string,
  aSize: number,
  bSize: number,
): LayoutNode {
  if (root.type === "leaf") return root;
  const aIdx = root.children.findIndex(c => c.id === aId);
  const bIdx = root.children.findIndex(c => c.id === bId);
  if (aIdx !== -1 && bIdx !== -1) {
    return {
      ...root,
      children: root.children.map((c, i) =>
        i === aIdx ? { ...c, size: aSize } :
        i === bIdx ? { ...c, size: bSize } :
        c,
      ),
    };
  }
  return { ...root, children: root.children.map(c => resizeSiblings(c, aId, bId, aSize, bSize)) };
}

// Drag the boundary that sits before child `b` (between b-1 and b) by `deltaPx`.
// Cascading splitter behaviour: rightward (delta>0) grows the immediate-left child
// and shrinks children b, b+1, … in turn down to `minPx`; leftward mirrors it. The
// total is preserved, so a pane bumping its neighbour's min keeps pushing the next
// one instead of getting stuck. `sizesPx` are the children's current pixel sizes.
export function cascadeResize(sizesPx: number[], b: number, deltaPx: number, minPx: number): number[] {
  const out = [...sizesPx];
  if (b <= 0 || b >= out.length) return out;
  let remaining = Math.abs(deltaPx);
  if (deltaPx > 0) {
    let grown = 0;
    for (let j = b; j < out.length && remaining > 0; j++) {
      const give = Math.min(remaining, out[j] - minPx);
      if (give > 0) { out[j] -= give; remaining -= give; grown += give; }
    }
    out[b - 1] += grown;
  } else if (deltaPx < 0) {
    let grown = 0;
    for (let j = b - 1; j >= 0 && remaining > 0; j--) {
      const give = Math.min(remaining, out[j] - minPx);
      if (give > 0) { out[j] -= give; remaining -= give; grown += give; }
    }
    out[b] += grown;
  }
  return out;
}

// Replace the sizes of a split's direct children (matched by split id). Used by the
// divider drag to commit a cascaded resize in one shot.
export function setSplitChildSizes(root: LayoutNode, splitId: string, sizes: number[]): LayoutNode {
  if (root.type === "leaf") return root;
  if (root.id === splitId) {
    return { ...root, children: root.children.map((c, i) => ({ ...c, size: sizes[i] ?? c.size })) };
  }
  return { ...root, children: root.children.map(c => setSplitChildSizes(c, splitId, sizes)) };
}

// ─── Absolute-position layout calculations (pure) ───

export interface PaneRect { left: number; top: number; width: number; height: number; } // percentages 0-100

export function computePaneRects(node: LayoutNode, rect: PaneRect, acc: Map<string, PaneRect>): void {
  if (node.type === "leaf") { acc.set(node.paneId, rect); return; }
  const total = node.children.reduce((s, c) => s + c.size, 0) || 1;
  let offset = 0;
  for (const child of node.children) {
    const frac = child.size / total;
    const cr: PaneRect = node.dir === "vertical"
      ? { left: rect.left + offset * rect.width, top: rect.top, width: frac * rect.width, height: rect.height }
      : { left: rect.left, top: rect.top + offset * rect.height, width: rect.width, height: frac * rect.height };
    computePaneRects(child, cr, acc);
    offset += frac;
  }
}

export interface DividerSpec { id: string; leftId: string; rightId: string; splitId: string; index: number; dir: "vertical" | "horizontal"; style: CSSProperties; }

export function computeDividerSpecs(node: LayoutNode, rect: PaneRect, specs: DividerSpec[]): void {
  if (node.type === "leaf") return;
  const total = node.children.reduce((s, c) => s + c.size, 0) || 1;
  let offset = 0;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    const frac = child.size / total;
    if (i > 0) {
      const prev = node.children[i - 1];
      const isVert = node.dir === "vertical";
      const boundPct = isVert ? rect.left + offset * rect.width : rect.top + offset * rect.height;
      const style: CSSProperties = isVert
        ? { position: "absolute", left: `calc(${boundPct}% - 3px)`, top: `${rect.top}%`, bottom: `${100 - rect.top - rect.height}%`, width: "6px", cursor: "col-resize", zIndex: 10 }
        : { position: "absolute", left: `${rect.left}%`, right: `${100 - rect.left - rect.width}%`, top: `calc(${boundPct}% - 3px)`, height: "6px", cursor: "row-resize", zIndex: 10 };
      specs.push({ id: `div-${node.id}-${i}`, leftId: prev.id, rightId: child.id, splitId: node.id, index: i, dir: node.dir, style });
    }
    const cr: PaneRect = node.dir === "vertical"
      ? { left: rect.left + offset * rect.width, top: rect.top, width: frac * rect.width, height: rect.height }
      : { left: rect.left, top: rect.top + offset * rect.height, width: rect.width, height: frac * rect.height };
    computeDividerSpecs(child, cr, specs);
    offset += frac;
  }
}
