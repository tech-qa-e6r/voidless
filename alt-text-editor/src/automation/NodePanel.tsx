// The settings of the block selected on a .node canvas, on its right: one to a row, and
// under them what the block needs or would do. The card itself only sums them up.

import { t } from "../i18n";
import type { GraphNode } from "./nodeGraph";
import { kindHint, kindTitle } from "./nodeLabels";
import { KindIcon } from "./KindIcon";
import { NodeFields, NodeFooter, type FieldsContext } from "./NodeFields";

interface NodePanelProps {
  node: GraphNode;
  c: FieldsContext;
  /** Takes notes in and nothing is linked into it. */
  unlinked: boolean;
  onClose: () => void;
}

export function NodePanel({ node, c, unlinked, onClose }: NodePanelProps) {
  return (
    <aside className="nv-props" aria-label={kindTitle(node.kind)}
      // A text field keeps the system's own menu (cut, copy, paste).
      onContextMenu={(e) => { if (!(e.target instanceof Element && e.target.closest("input, textarea"))) e.preventDefault(); }}>
      <div className="nv-props-head" title={kindHint(node.kind)}>
        <KindIcon kind={node.kind} />
        <span className="nv-props-title">{kindTitle(node.kind)}</span>
        <button className="nv-props-close" title={t("Close")} aria-label={t("Close")} onClick={onClose}>×</button>
      </div>
      <div className="nv-props-body">
        <NodeFields node={node} c={c} />
        <div className="nv-props-foot"><NodeFooter node={node} c={c} unlinked={unlinked} /></div>
      </div>
    </aside>
  );
}
