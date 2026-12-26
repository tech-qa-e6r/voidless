// ── An answer of the assistant, drawn ──
// The little Markdown a short answer uses — bold, code, lists, a fenced block — and
// [[wiki links]] as things to click. Not the editor's renderer: this is chat, not a note.

import { openUrl } from "@tauri-apps/plugin-opener";
import type { ReactNode } from "react";
import { parseInline } from "./whatsNewMarkdown";

export type AnswerBlock =
  | { kind: "p" | "head"; text: string }
  | { kind: "item"; marker: string; depth: number; text: string }
  | { kind: "code"; text: string };

/** The answer's lines as blocks; one still being written may end inside a fence. Pure — see tests. */
export function answerBlocks(source: string): AnswerBlock[] {
  const out: AnswerBlock[] = [];
  let code: string[] | null = null;
  let open = false; // the paragraph above goes on
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      if (code) { out.push({ kind: "code", text: code.join("\n") }); code = null; } else code = [];
      open = false;
      continue;
    }
    if (code) { code.push(line); continue; }
    if (!line.trim()) { open = false; continue; }
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    const item = /^(\s*)([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    const last = out[out.length - 1];
    if (head) out.push({ kind: "head", text: head[1] });
    else if (item) out.push({ kind: "item", marker: /\d/.test(item[2]) ? item[2] : "•", depth: Math.min(3, Math.floor(item[1].replace(/\t/g, "  ").length / 2)), text: item[3] });
    else if (open && last && (last.kind === "p" || last.kind === "item")) last.text += `\n${line.trim()}`;
    else out.push({ kind: "p", text: line.trim() });
    open = !head;
  }
  if (code) out.push({ kind: "code", text: code.join("\n") });
  return out;
}

/** [[Note]], [[Note#Heading]], [[Note|words]] → where it goes and what it's called. */
export function wikiLink(raw: string): { target: string; label: string } {
  const [target, label] = raw.split("|");
  return { target: target.trim(), label: (label ?? target.split("#")[0] ?? target).trim() || target.trim() };
}

/** A piece of text to click. Not a button: one is a box, and a long name at a line's end left
 *  its bracket behind on the line above. */
export function AiLink({ title, onClick, children }: { title?: string; onClick: () => void; children: ReactNode }) {
  return (
    <span
      className="ai-link"
      role="link"
      tabIndex={0}
      title={title}
      onClick={onClick}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(); } }}
    >
      {children}
    </span>
  );
}

/** A web link in an answer, with the site it goes to when the words don't say it: a note's
 *  text could have talked the model into one that carries something out. Null: not a web
 *  link. Pure — see tests. */
export function webLink(text: string, href = ""): string | null {
  try {
    const url = new URL(href);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    const bare = (s: string) => s.replace(/^https?:\/\//, "").replace(/\/$/, "");
    return bare(text) === bare(href) ? text : `${text} (${url.host})`;
  } catch { return null; }
}

function inline(text: string, onOpenNote: (target: string) => void): ReactNode[] {
  const links = (piece: string, key: string): ReactNode[] =>
    piece.split(/(\[\[[^\]\n]+\]\])/g).map((part, i) => {
      const m = /^\[\[([^\]]+)\]\]$/.exec(part);
      if (!m) return part;
      const { target, label } = wikiLink(m[1]);
      return <AiLink key={`${key}:${i}`} title={target} onClick={() => onOpenNote(target)}>{label}</AiLink>;
    });
  return parseInline(text).map((s, i) => {
    if (s.kind === "code") return <code key={i} className="ai-code">{s.text}</code>;
    if (s.kind === "link") {
      const shown = webLink(s.text, s.href);
      return shown === null ? <span key={i}>{s.text}</span> : <AiLink key={i} title={s.href} onClick={() => void openUrl(s.href!)}>{shown}</AiLink>;
    }
    const inner = links(s.text, String(i));
    if (s.kind === "bold") return <strong key={i}>{inner}</strong>;
    if (s.kind === "italic") return <em key={i}>{inner}</em>;
    return <span key={i}>{inner}</span>;
  });
}

export function AiAnswer({ text, onOpenNote, caret = false }: { text: string; onOpenNote: (target: string) => void; caret?: boolean }) {
  const blocks = answerBlocks(text);
  const tail = caret ? <span className="ai-caret">▍</span> : null;
  return (
    <div className="ai-answer">
      {blocks.map((b, i) => {
        const end = i === blocks.length - 1 ? tail : null;
        if (b.kind === "code") return <pre key={i} className="ai-pre">{b.text}{end}</pre>;
        if (b.kind === "item") {
          return (
            <div key={i} className="ai-item" style={{ marginLeft: b.depth * 14 }}>
              <span className="ai-item-mark">{b.marker}</span>
              <span>{inline(b.text, onOpenNote)}{end}</span>
            </div>
          );
        }
        return <p key={i} className={b.kind === "head" ? "ai-head" : undefined}>{inline(b.text, onOpenNote)}{end}</p>;
      })}
      {!blocks.length && tail}
    </div>
  );
}
