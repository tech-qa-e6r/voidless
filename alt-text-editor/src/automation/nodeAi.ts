// The "AI" node's text: what it sends the AI, where the answer goes, and how a person
// takes it in. The AI never changes a note's own text — its answer is added below as a
// callout (or written to a copy of the note), and the note changes only when someone
// opens the comparison ("Compare…" on that callout) and applies what they picked.
// Pure — see tests.

/** The callout an answer goes in; its title is the mark that finds it again. Not
 *  translated: it's the note's text, read on any computer in any language. */
export const AI_BLOCK_HEAD = "<!-- callout #9d7bea --> ✨ AI";
const HEAD_RE = /^<!-- callout #[0-9a-fA-F]{6} --> ✨ AI\b.*$/;
const FOOT_RE = /^<!-- \/callout -->\s*$/;
/** A callout's head line that is an AI block's. */
export const isAiHead = (line: string) => HEAD_RE.test(line);
const FENCE_RE = /^\s*(?:```|~~~)/;
const YAML_RE = /^(\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$))/;

/** An AI block in a note: its lines (0-based, head and foot included) and what's in it. */
export interface AiBlock { head: number; foot: number; suggestion: string }

/** Every AI block of a note, top to bottom. Marks inside a code block are code. */
export function findAiBlocks(content: string): AiBlock[] {
  const lines = content.split(/\r?\n/);
  const out: AiBlock[] = [];
  let open = -1;
  let fenced = false;
  lines.forEach((line, i) => {
    if (open < 0 && FENCE_RE.test(line)) { fenced = !fenced; return; }
    if (fenced) return;
    if (open < 0 && HEAD_RE.test(line)) open = i;
    else if (open >= 0 && FOOT_RE.test(line)) {
      out.push({ head: open, foot: i, suggestion: lines.slice(open + 1, i).join("\n") });
      open = -1;
    }
  });
  return out;
}

/** A note split for the AI: its YAML (kept out of the request) and its text without
 *  the AI blocks already in it. */
export function splitForAi(content: string): { yaml: string; body: string } {
  const yaml = YAML_RE.exec(content)?.[1] ?? "";
  const rest = content.slice(yaml.length);
  const blocks = findAiBlocks(rest);
  if (!blocks.length) return { yaml, body: rest.replace(/\s+$/, "") };
  const lines = rest.split(/\r?\n/);
  const skip = new Set(blocks.flatMap((b) => Array.from({ length: b.foot - b.head + 1 }, (_, k) => b.head + k)));
  return { yaml, body: lines.filter((_, i) => !skip.has(i)).join("\n").replace(/\s+$/, "") };
}

/** The note with the answer added below as an AI block (a blank line before it). */
export function withAiBlock(content: string, suggestion: string): string {
  const base = content.replace(/\s+$/, "");
  return `${base}${base ? "\n\n" : ""}${AI_BLOCK_HEAD}\n${suggestion.replace(/\s+$/, "")}\n<!-- /callout -->\n`;
}

/** The note once the person took what they wanted: its YAML, the new text, and the AI
 *  blocks gone (what wasn't taken goes with them — it was only a suggestion). */
export function takeAiSuggestion(content: string, newBody: string): string {
  const { yaml } = splitForAi(content);
  return `${yaml}${newBody.replace(/\s+$/, "")}\n`;
}

/** A copy's name: "Note (AI)". */
export const aiCopyName = (name: string) => `${name} (AI)`;
