// ── What the model may read of the vault ──
// Read-only, all of it. What it may propose — never do — is proposals.ts: between the
// two there is no tool that writes and none that deletes, so "the AI cannot delete
// anything" is a property of the tool list rather than a sentence in a prompt someone
// might talk it out of.
//
// Everything works off the in-memory contents map, so it needs no disk access
// and can be tested against a plain Map.

import type { AiToolDef } from "./provider";
import { fieldsForFolder, type FileTemplate } from "../fileTemplates";
import { foldPath } from "../vaultPath";

export interface VaultToolLimits {
  /** Hits returned by one search. */
  maxResults: number;
  /** Characters of context shown per hit. */
  maxSnippet: number;
  /** Characters of a note handed over in one read — the rest is reported, not hidden. */
  maxNoteChars: number;
  /** Paths listed by list_notes in one go; past it, a folder's own ones and counts of the rest. */
  maxList: number;
}

export const DEFAULT_LIMITS: VaultToolLimits = {
  maxResults: 12,
  maxSnippet: 240,
  maxNoteChars: 20_000,
  maxList: 200,
};

export interface VaultToolContext {
  files: Map<string, string>;
  vaultPath: string | null;
  /** Folder names kept out of the answers (the log folder, mostly). */
  skipFolders: string[];
  limits: VaultToolLimits;
  /** The folder fields (the YAML window), told with a folder's list. */
  templates?: FileTemplate[];
  /** Every folder of the vault, relative — empty ones too. */
  folders?: readonly string[];
}

export const VAULT_TOOL_DEFS: AiToolDef[] = [
  {
    name: "search_vault",
    description:
      "Search every file in the vault for a word or phrase. Returns matching paths with a " +
      "line of context each. For questions about the notes use this first — the vault is the only source you have.",
    schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Word or phrase to look for. Case-insensitive." },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "read_note",
    description: "Read one file in full — a note, a board, an automation, a habit tracker — by the path search_vault or list_notes reported.",
    schema: {
      type: "object",
      properties: { path: { type: "string", description: "Vault-relative path, e.g. Work/plan.md" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "list_notes",
    description:
      "List file paths, all or only those inside one folder, with the YAML fields new notes get there. " +
      "When there are too many, it names the ones right in that folder and counts the rest by folder. " +
      "Use it before making a board or setting fields.",
    schema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Vault-relative folder. Omit for the whole vault." },
        after: { type: "string", description: "Only to go on with a list that was cut: the last path it gave." },
      },
      additionalProperties: false,
    },
  },
];

export interface ToolOutcome {
  content: string;
  isError?: boolean;
}

/** Vault-relative path — what the model sees and what it sends back. */
export function toRelative(vaultPath: string | null, path: string): string {
  if (!vaultPath) return path;
  const prefix = `${vaultPath}/`;
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** The parts of a path the model typed: "\\" or "/" between them, "." and doubled slashes
 *  left out. */
export const pathParts = (path: string) => path.trim().replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");

function visiblePaths(ctx: VaultToolContext): string[] {
  return [...ctx.files.keys()]
    .filter((p) => !ctx.skipFolders.some((folder) => p.includes(`/${folder}/`)))
    .sort();
}

/**
 * Accepts what the model actually sends: the relative path, the absolute one, or
 * just the note's name. Anything ambiguous is reported rather than guessed at.
 */
export function resolveNotePath(ctx: VaultToolContext, asked: string): string | { error: string } {
  const wanted = pathParts(asked).join("/");
  if (!wanted) return { error: "No path given." };
  const paths = visiblePaths(ctx);
  const exact = paths.find((p) => toRelative(ctx.vaultPath, p) === wanted);
  if (exact) return exact;
  // The one at that path in another spelling, else the one the path or the name ends.
  const want = foldPath(wanted);
  const plain = (p: string) => foldPath(p.replace(/\\/g, "/"));
  const there = paths.filter((p) => foldPath(toRelative(ctx.vaultPath, p)) === want);
  const found = there.length ? there : paths.filter((p) => `/${plain(p)}`.endsWith(`/${want}`));
  if (found.length === 1) return found[0];
  if (found.length > 1) {
    return { error: `"${wanted}" matches ${found.length} notes: ${found.map((p) => toRelative(ctx.vaultPath, p)).join(", ")}` };
  }
  return { error: `No note at "${wanted}". Use list_notes or search_vault to find the right path.` };
}

function searchVault(ctx: VaultToolContext, query: string): ToolOutcome {
  const needle = foldPath(query.trim());
  if (!needle) return { content: "Empty query.", isError: true };

  const hits: { path: string; count: number; line: string }[] = [];
  for (const path of visiblePaths(ctx)) {
    const content = (ctx.files.get(path) ?? "").normalize("NFC");
    const haystack = content.toLowerCase();
    let count = 0;
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count++;
    const nameHit = foldPath(path.split("/").pop() ?? "").includes(needle);
    if (count === 0 && !nameHit) continue;
    const at = haystack.indexOf(needle);
    const line = at === -1 ? "(match in the note's name)" : lineAround(content, at, ctx.limits.maxSnippet);
    hits.push({ path, count: count + (nameHit ? 1 : 0), line });
  }
  if (hits.length === 0) return { content: `No note contains "${query}".` };

  hits.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  const shown = hits.slice(0, ctx.limits.maxResults);
  const head = `${hits.length} note(s) match "${query}"${hits.length > shown.length ? `, showing the ${shown.length} with the most hits` : ""}:`;
  const body = shown
    .map((h) => `- ${toRelative(ctx.vaultPath, h.path)} (${h.count}): ${h.line}`)
    .join("\n");
  return { content: `${head}\n${body}` };
}

function lineAround(content: string, at: number, maxSnippet: number): string {
  const start = content.lastIndexOf("\n", at) + 1;
  const end = content.indexOf("\n", at);
  const line = content.slice(start, end === -1 ? content.length : end).trim();
  return line.length > maxSnippet ? `${line.slice(0, maxSnippet)}…` : line;
}

function readNote(ctx: VaultToolContext, asked: string): ToolOutcome {
  const resolved = resolveNotePath(ctx, asked);
  if (typeof resolved !== "string") return { content: resolved.error, isError: true };
  const content = ctx.files.get(resolved) ?? "";
  const rel = toRelative(ctx.vaultPath, resolved);
  if (content.length <= ctx.limits.maxNoteChars) return { content: `# ${rel}\n${content}` };
  // Said out loud rather than trimmed quietly — an answer built on half a note
  // should be able to say so.
  return {
    content:
      `# ${rel}\n[This note is ${content.length} characters; the first ${ctx.limits.maxNoteChars} follow.]\n` +
      content.slice(0, ctx.limits.maxNoteChars),
  };
}

function listNotes(ctx: VaultToolContext, folder?: string, after?: string): ToolOutcome {
  const all = visiblePaths(ctx).map((p) => toRelative(ctx.vaultPath, p));
  const asked = pathParts(folder ?? "");
  // "tasks" is Tasks, when there's no folder spelled so.
  const under = (dir: string, p: string) => p === dir || p.startsWith(`${dir}/`);
  const typed = asked.join("/");
  const near = all.some((p) => under(typed, p)) ? undefined : all.find((p) => under(foldPath(typed), foldPath(p)));
  const prefix = near?.split("/").slice(0, asked.length).join("/") ?? typed;
  const paths = prefix ? all.filter((p) => under(prefix, p)) : all;
  const fields = folderFieldsText(ctx, prefix);
  // The paths say nothing of these.
  const bare = prefix ? [] : (ctx.folders ?? []).filter((f) => !all.some((p) => under(f, p)) && !ctx.skipFolders.some((s) => `/${f}/`.includes(`/${s}/`)));
  const empty = bare.length ? `\nFolders with no notes: ${bare.slice(0, ctx.limits.maxList).join(", ")}` : "";
  if (paths.length === 0) return { content: `${prefix ? `No notes under "${prefix}".` : "There are no notes."}${empty}${fields}` };
  const max = ctx.limits.maxList;
  if (paths.length <= max) return { content: `${paths.length} note(s):\n${paths.join("\n")}${empty}${fields}` };

  // Too many to name: the ones right there, a page at a time, and how many each folder holds.
  // Cut at the 200th path instead, the list never got to the root's last notes.
  const from = prefix ? prefix.length + 1 : 0;
  const here = paths.filter((p) => !p.includes("/", from));
  const last = pathParts(after ?? "").join("/");
  const at = here.findIndex((p) => foldPath(p) === foldPath(last));
  const left = at < 0 ? here.filter((p) => p > last) : here.slice(at + 1);
  const page = left.slice(0, max);
  const more = left.length > page.length ? `\n[${left.length - page.length} more right there: ask again with after = "${page[page.length - 1]}"]` : "";
  const list = `Right in ${prefix ? `"${prefix}"` : "the root"} (${here.length})${last ? `, after "${last}"` : ""}:\n${page.join("\n") || "(none)"}${more}`;
  if (last) return { content: list };
  const held = new Map<string, number>();
  for (const p of paths) {
    const end = p.indexOf("/", from);
    if (end > 0) held.set(p.slice(0, end), (held.get(p.slice(0, end)) ?? 0) + 1);
  }
  const folders = [...held].slice(0, max).map(([f, n]) => `${f}/ (${n})`);
  if (held.size > max) folders.push(`[${held.size - max} more folders]`);
  const deeper = folders.length ? `\nIn its folders (list one to see them):\n${folders.join("\n")}` : "";
  return { content: `${paths.length} note(s), too many to list at once.\n${list}${deeper}${empty}${fields}` };
}

/** The fields new notes start with: a folder's own, or every folder's for the whole vault. */
function folderFieldsText({ templates = [], folders }: VaultToolContext, folder: string): string {
  const line = (fields: { key: string; value: string }[]) => fields.map((f) => `${f.key} = ${f.value || "(empty)"}`).join("; ");
  if (folder) {
    const fields = fieldsForFolder(foldPath(folder), templates.map((t) => ({ ...t, folders: t.folders.map(foldPath) })));
    return fields.length ? `\nFields of new notes here: ${line(fields)}` : "\nNew notes here get no YAML fields.";
  }
  // They're kept for the app, not for the vault: a folder of another vault isn't here.
  const here = (f: string) => !f || !folders || folders.some((x) => foldPath(x) === foldPath(f));
  const known = templates.map((t) => ({ ...t, folders: t.folders.filter(here) })).filter((t) => t.folders.length && t.fields.length);
  return known.length ? `\nFolder fields:\n${known.map((t) => `- ${t.folders.map((f) => f || "(whole vault)").join(", ")}: ${line(t.fields)}`).join("\n")}` : "";
}

/** Runs one tool call. Unknown names come back as an error the model can recover from. */
export function runVaultTool(ctx: VaultToolContext, name: string, input: Record<string, unknown>): ToolOutcome {
  const str = (key: string) => (typeof input[key] === "string" ? (input[key] as string) : "");
  switch (name) {
    case "search_vault":
      return searchVault(ctx, str("query"));
    case "read_note":
      return readNote(ctx, str("path"));
    case "list_notes":
      return listNotes(ctx, str("folder"), str("after"));
    default:
      return { content: `There is no tool called "${name}".`, isError: true };
  }
}
