// ── What the model may do with the vault: read it ──
// Three tools, all read-only. There is deliberately no create, no write, no
// rename and no delete here: the model's whole reach into the vault is this
// file, so "the AI cannot delete anything" is a property of the tool list rather
// than a sentence in a prompt someone might talk it out of.
//
// Everything works off the in-memory contents map, so it needs no disk access
// and can be tested against a plain Map.

import type { AiToolDef } from "./provider";

export interface VaultToolLimits {
  /** Hits returned by one search. */
  maxResults: number;
  /** Characters of context shown per hit. */
  maxSnippet: number;
  /** Characters of a note handed over in one read — the rest is reported, not hidden. */
  maxNoteChars: number;
  /** Paths listed by list_notes in one go. */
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
}

export const VAULT_TOOL_DEFS: AiToolDef[] = [
  {
    name: "search_vault",
    description:
      "Search every note in the vault for a word or phrase. Returns matching note paths with a " +
      "line of context each. Use this first — the vault is the only source you have.",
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
    description: "Read one note in full, by the path search_vault or list_notes reported.",
    schema: {
      type: "object",
      properties: { path: { type: "string", description: "Vault-relative path, e.g. Work/plan.md" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "list_notes",
    description: "List note paths, optionally only those inside one folder.",
    schema: {
      type: "object",
      properties: { folder: { type: "string", description: "Vault-relative folder. Omit for the whole vault." } },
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
  const wanted = asked.trim().replace(/^\/+/, "");
  if (!wanted) return { error: "No path given." };
  const paths = visiblePaths(ctx);
  const exact = paths.find((p) => p === wanted || toRelative(ctx.vaultPath, p) === wanted);
  if (exact) return exact;
  const byName = paths.filter((p) => p.endsWith(`/${wanted}`) || p.split("/").pop() === wanted);
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) {
    return { error: `"${wanted}" matches ${byName.length} notes: ${byName.map((p) => toRelative(ctx.vaultPath, p)).join(", ")}` };
  }
  return { error: `No note at "${wanted}". Use list_notes or search_vault to find the right path.` };
}

function searchVault(ctx: VaultToolContext, query: string): ToolOutcome {
  const needle = query.trim().toLowerCase();
  if (!needle) return { content: "Empty query.", isError: true };

  const hits: { path: string; count: number; line: string }[] = [];
  for (const path of visiblePaths(ctx)) {
    const content = ctx.files.get(path) ?? "";
    const haystack = content.toLowerCase();
    let count = 0;
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) count++;
    const nameHit = (path.split("/").pop() ?? "").toLowerCase().includes(needle);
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

function listNotes(ctx: VaultToolContext, folder?: string): ToolOutcome {
  const prefix = (folder ?? "").trim().replace(/^\/+|\/+$/g, "");
  const paths = visiblePaths(ctx)
    .map((p) => toRelative(ctx.vaultPath, p))
    .filter((p) => (prefix ? p === prefix || p.startsWith(`${prefix}/`) : true));
  if (paths.length === 0) return { content: prefix ? `No notes under "${prefix}".` : "The vault is empty." };
  const shown = paths.slice(0, ctx.limits.maxList);
  const note = paths.length > shown.length ? `\n[${paths.length - shown.length} more not listed]` : "";
  return { content: `${paths.length} note(s):\n${shown.join("\n")}${note}` };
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
      return listNotes(ctx, str("folder"));
    default:
      return { content: `There is no tool called "${name}".`, isError: true };
  }
}
