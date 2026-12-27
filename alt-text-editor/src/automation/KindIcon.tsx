// Each block's icon — on its card, in its settings, on the palette and in the block
// search. The colour says what sort of block it is (nv-cat--source / filter / action).

import { Lucide } from "../icons";
import type { LucideName } from "../lucideIcons";
import { NODE_KINDS, type NodeKind } from "./nodeGraph";

const ICONS: Record<NodeKind, LucideName> = {
  saved: "save",
  notes: "calendar-clock",
  created: "file-plus",
  command: "terminal",
  checked: "list-checks",
  field: "braces",
  tag: "tag",
  text: "text-search",
  folder: "folder",
  date: "calendar",
  stale: "timer",
  tasks: "circle-check",
  orphan: "unlink",
  words: "whole-word",
  limit: "list-ordered",
  newNote: "notebook-pen",
  move: "folder-input",
  setField: "pencil",
  tagEdit: "tag",
  template: "layout-template",
  rename: "text-cursor-input",
  append: "list-plus",
  appendText: "text-initial",
  alarm: "bell",
  ai: "sparkles",
  list: "list-checks",
  trash: "trash-2",
};

export const KindIcon = ({ kind }: { kind: NodeKind }) => (
  <span className={`nv-kind-icon nv-cat--${NODE_KINDS[kind].category}`}><Lucide name={ICONS[kind]} /></span>
);
