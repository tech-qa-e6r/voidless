// ── What the assistant knows about Voidless ──
// The file formats it writes, and the feature tour for "how do I…". English on purpose:
// it's read by the model, not by people — but the tour and the blocks' names come in the
// interface's language, or it sends the person to buttons that aren't called so. The blocks
// of an automation come from the code that runs them (NODE_KINDS), so a new block or
// setting is known here the day it's made. The model copies the examples: each one is run
// through the app's own readers (tests).

import { KIND_ORDER, NODE_KINDS, PARAM_CHOICES } from "../automation/nodeGraph";
import { kindHint, kindTitle } from "../automation/nodeLabels";
import { CALLOUT_COLORS } from "../callouts";
import { TAG_PALETTE } from "../tableOps";
import { buildWhatsNewContent } from "../whatsNew";

/** Formats short enough to travel with every request. Automations are long and rarely
 *  asked for: the model reads them with a tool first (`helpText`). */
export const FILE_FORMATS = `Files. A vault is a folder of plain files; paths are relative to it, with "/". .md is a note, .base a kanban board or table, .node an automation, .habits a habit tracker.

Notes (.md), Markdown plus:
- YAML fields between --- lines at the very top: "status: todo", lists as [a, b].
- Tasks: "- [ ] text", done "- [x] text"; sub-tasks are indented with a tab and drive the progress bar of the task above them.
- Links: [[Note]], [[Note|words]], [[Note#Heading]]; pictures ![[name.png]].
- A reminder is @⏰[YYYY-MM-DD HH:MM] at the end of a line; the rest of the line is what it says. Repeats and length go inside: @⏰[2026-01-05 09:00 weekly:mo,we 90m], or daily, or monthly. Days: mo tu we th fr sa su.
- A coloured block (callout): a line "<!-- callout #4c8dff --> Title", its lines, a line "<!-- /callout -->". Colours: ${CALLOUT_COLORS.join(" ")}.
- Coloured tags in a table column: the column's options on a line of their own right above the table, never in it:
<!-- table-columns: {"Status":[{"value":"Done","color":"${TAG_PALETTE[2]}"},{"value":"Planned","color":"${TAG_PALETTE[1]}"}]} -->
| Task | Status |
| --- | --- |
| Tickets | Done |
  Cells with those values become tags. Colours: ${TAG_PALETTE.join(" ")}.
- A Descartes square (a decision weighed by four questions, answers rated 1-10):
<!-- descartes -->
**Decision:** move to Berlin
### What will happen if I do it?
- a higher salary — 8
### What will happen if I don't?
### What won't happen if I do it?
### What won't happen if I don't?
<!-- /descartes -->
  The app adds up the sums. Headings in the note's language.
- Diagrams are \`\`\`mermaid blocks. \`\`\`excalidraw (drawings) and \`\`\`univer (spreadsheets) blocks hold the app's own data: never write or change them.

Folder fields: YAML fields every new note of a folder starts with, set with set_folder_fields. A value [todo, doing, done] is a list of choices: a new note gets the first one, and a board grouped by the field has a column for each. list_notes says which fields a folder has.

Boards (.base), a board or table over the notes of a folder — each note is a card:
folder: "Tasks"
groupBy: status
defaultView: cards
columns:
  - "status"
  - "priority"
Here folder "." is the whole vault; defaultView is cards (kanban) or table; columns are the fields a card shows; optional: sortBy: <field>, sortDir: asc | desc, title: <text>. The columns of the kanban are the groupBy field's choices. A card moves when its note's field changes (set_fields). For a new board: set_folder_fields with the choices, then create_file for the .base, then the notes.

Automations (.node): read voidless_help "automations" before writing or changing one.

Habit trackers (.habits), JSON: {"habits":[{"id":1,"name":"Walk"}],"checks":{"2026-01":{"1":[3,5]}}} — checks are month, habit id, days done.`;

const list = (values: readonly string[]) => values.map((v) => `"${v}"`).join(" | ");

/** The blocks of an automation, as the model needs them to write a .node file. */
export function automationGuide(): string {
  const blocks = KIND_ORDER.map((kind) => {
    const spec = NODE_KINDS[kind];
    const choices = PARAM_CHOICES[kind] ?? {};
    const params = Object.entries(spec.defaults()).map(([key, def]) => {
      const values = choices[key];
      if (values && Array.isArray(def)) return `${key}: list of ${values.join(" ")}`;
      if (values) return `${key}: ${list(values)}`;
      return `${key}: ${Array.isArray(def) ? "list of strings" : typeof def}`;
    });
    return `- ${kind} — ${spec.category}, "${kindTitle(kind)}". ${kindHint(kind)}${spec.oncePerNote ? " Once per note." : ""}\n  params: ${params.join("; ") || "none"}`;
  });
  return `An automation is a JSON file: notes flow from a source, through filters, to actions.
{"version":1,"nodes":[{"id":"n1","kind":"saved","params":{"folder":"Tasks"}},{"id":"n2","kind":"field","params":{"field":"status","op":"is","value":"done"}},{"id":"n3","kind":"move","params":{"folder":"Archive"}}],"links":[{"from":"n1","port":"out","to":"n2"},{"from":"n2","port":"yes","to":"n3"}]}
- Leave out x and y (the app places the blocks) and settings that stay at their default.
- A source has the output "out", a filter "yes" and "no", an action none — but newNote, which passes the note it made on through "out".
- Filters in a row mean "and"; several links into one block mean "or".
- folder is a vault-relative folder, "" the whole vault; except is a list of folders left out; file is a note's path such as "Lists/To review.md" — for list, a new note the block makes itself; for template, and in newNote's template, the name of a template (F1).
- time is HH:MM; "" means as soon as the app is open, for alarm 09:00. No days means every day. Numbers are whole, 1 or more. Dates and "old notes" only make sense after "notes" (On schedule).
- Texts take {{name}} {{folder}} {{created}} {{date}} {{time}} and any YAML field such as {{status}}; append also {{link}}; file only {{date}} and {{time}}.
- setField writes into the YAML (what filters and boards read) only with "where": "yaml".
- An action with an empty setting does nothing. The automation starts off: the person looks at it and turns it on. Run now tries it at once.
Blocks:
${blocks.join("\n")}`;
}

/** What `voidless_help` answers. */
export function helpText(topic: string): string {
  if (topic === "automations") return automationGuide();
  // The tour as people read it, without its title, its pictures and the links on top.
  return buildWhatsNewContent("").split(/\r?\n/).filter((l) => l.trim() && !/^(?:# |!\[\[|[^:]+: \[[^\]]*\]\([^)]*\)$)/.test(l)).join("\n");
}
