// Web links written over a word: `[word](https://…)`. The editor shows the word as one
// atomic link (↗) instead of revealing the markup when the caret comes near. Links to
// notes are the PAGE buttons ([[…]]); a bare URL typed or pasted on its own stays a
// plain (shortened) URL. Pure helpers — see autotests/unit/webLinks.test.ts.

/** A single web address with nothing around it — what a paste over a word links to. */
export function isWebUrl(text: string): boolean {
  return /^(https?:\/\/|mailto:)\S+$/i.test(text.trim());
}

/** What the user typed into the link field → an openable URL (`example.com` → https://).
 *  A host with a port (`localhost:3000`, `example.com:8080`) is no scheme: kept as typed, it
 *  made a link that never opened. This computer's own address gets http://, as a browser's
 *  address bar gives it — a dev server there speaks no https. Spaces, and brackets that
 *  don't pair up, are encoded — the Markdown link stopped being one at them. */
export function normalizeUrl(input: string): string {
  const t = input.trim();
  if (!t) return "";
  let url: string;
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^(?:localhost|[\w-]+(?:\.[\w-]+)+):\d+(?:[/?#]|$)/i.test(t)) url = t;
  else if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t)) url = `mailto:${t}`;
  else if (/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(t)) url = `http://${t}`;
  else url = `https://${t}`;
  url = url.replace(/\s/g, (c) => encodeURIComponent(c));
  let depth = 0;
  for (const c of url) if ((depth += c === "(" ? 1 : c === ")" ? -1 : 0) < 0) break;
  return depth === 0 ? url : url.replace(/\(/g, "%28").replace(/\)/g, "%29");
}

/** Every `[text](url)` in a line of Markdown. A pair of brackets in the address is part of
 *  it, as Markdown reads it (Wikipedia's `Foo_(bar)`): ⌘K took the address to the first `)`. */
export const MD_LINK_RE = /\[((?:\\.|[^\]\\])*)\]\(((?:\\[()]|[^()\s]|\([^()\s]*\))+)\)/g;

/** `[text](url)`; brackets in the text are escaped so the link still parses. */
export function makeMdLink(text: string, url: string): string {
  return `[${text.replace(/([[\]])/g, "\\$1")}](${url})`;
}

/** Text shown for a link: the escapes makeMdLink added are taken back out. */
export function unescapeLinkText(text: string): string {
  return text.replace(/\\([[\]])/g, "$1");
}

/** `[text](url)` → its parts when it's a web link (http/https/mailto), else null. */
export function parseWebLink(raw: string): { text: string; url: string } | null {
  const m = raw.match(/^\[((?:\\.|[^\]\\])*)\]\((\S+?)\)$/);
  if (!m || !/^(https?:\/\/|mailto:)/i.test(m[2])) return null;
  return { text: unescapeLinkText(m[1]), url: m[2] };
}
