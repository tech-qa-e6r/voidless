import { BaseConfig } from "./types";

export function parseBase(content: string): BaseConfig {
  let text = content.trim();

  // strip --- frontmatter delimiters if present
  if (text.startsWith("---")) {
    text = text.slice(3);
    const closing = text.search(/^-{2,3}\s*$/m);
    if (closing !== -1) text = text.slice(0, closing);
  }

  const lines = text.split("\n");
  const result: Record<string, unknown> = { folder: "" };
  let currentListKey: string | null = null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    if (trimmed.startsWith("- ") && currentListKey) {
      const val = trimmed.slice(2).trim().replace(/^["']|["']$/g, "");
      const existing = result[currentListKey];
      // Pushed, not copied per item: a long cardOrder made opening the board quadratic.
      if (Array.isArray(existing)) existing.push(val);
      else result[currentListKey] = [val];
      continue;
    }

    const colon = trimmed.indexOf(":");
    if (colon === -1) continue;

    const key = trimmed.slice(0, colon).trim();
    const val = trimmed.slice(colon + 1).trim();

    if (!val) {
      currentListKey = key;
      result[key] = [];
    } else {
      currentListKey = null;
      result[key] = val.replace(/^["']|["']$/g, "");
    }
  }

  return result as unknown as BaseConfig;
}

// Rewrites the folder-filter keys in a .base file's text, preserving everything
// else (comments, other keys, optional --- fences). An empty folder list removes
// the keys entirely. Used to persist the UI folder picker back to the file.
export function updateBaseFolderFilter(
  content: string,
  mode: "include" | "exclude",
  folders: string[],
): string {
  const lines = content.split("\n");

  // Locate the YAML region: inside leading --- … --- fences if present, else all.
  let start = 0;
  let end = lines.length;
  if (lines[0]?.trim() === "---") {
    for (let i = 1; i < lines.length; i++) {
      if (/^-{2,3}\s*$/.test(lines[i].trim())) { start = 1; end = i; break; }
    }
  }

  const head = lines.slice(0, start);
  const body = lines.slice(start, end);
  const tail = lines.slice(end);

  // Drop any existing folderFilterMode line and folderFilter list block.
  const cleaned: string[] = [];
  for (let i = 0; i < body.length; i++) {
    const t = body[i].trim();
    if (/^folderFilterMode\s*:/.test(t)) continue;
    if (/^folderFilter\s*:/.test(t)) {
      let j = i + 1;
      while (j < body.length && /^\s*-\s+/.test(body[j])) j++;
      i = j - 1;
      continue;
    }
    cleaned.push(body[i]);
  }
  while (cleaned.length && cleaned[cleaned.length - 1].trim() === "") cleaned.pop();

  if (folders.length > 0) {
    cleaned.push(`folderFilterMode: ${mode}`);
    cleaned.push(`folderFilter:`);
    for (const f of folders) cleaned.push(`  - "${f.replace(/"/g, "")}"`);
  }

  return [...head, ...cleaned, ...tail].join("\n");
}
