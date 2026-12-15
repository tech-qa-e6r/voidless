// Shortens a raw URL into a compact label for inline display in the editor.
// General form: "domain: last-path-segment" (query string and hash are dropped).
// Special-cased hosts: Jira issues → "Jira: KEY-123", Habr → "Habr: slug".
// Returns the input unchanged if it isn't a parseable URL.
//
// The label reads as the note spells the address: the URL API hands the host back in
// punycode and the path percent-encoded, so `ru.wikipedia.org/wiki/Москва` showed as
// "%D0%9C%D0%BE…" and `президент.рф` as "xn--d1abbgf6aiiy.xn--p1ai". A Unicode host is
// shown only when the note's own text has it (no homograph the text doesn't already show).

// Invisible and direction-changing characters: a decoded segment holding one stays encoded,
// so a crafted address can't reorder or hide what its label says. Line and paragraph
// separators, interlinear annotations, tag characters and the Hangul fillers too.
// eslint-disable-next-line no-control-regex -- control characters are what it looks for
const HIDDEN_CHARS_RE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/u;

/** A label mixing Latin, Cyrillic or Greek letters with another of them ("\u0430pple" with a
 *  Cyrillic "\u0430"), or Latin with a letter of any script but the CJK ones (an Armenian
 *  "\u0585" in "g\u0585ogle"): shown in punycode, as browsers do, since it can pass for
 *  another host. Latin among Han, kana, Hangul or Bopomofo is how Japanese, Chinese and
 *  Korean names are written; Common letters (the kana length mark) belong to any. */
const LATIN_RE = /\p{Script=Latin}/u;
const NOT_WITH_LATIN_RE = /(?![\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Common}\p{Script=Inherited}])\p{L}/u;
const mixedScript = (label: string) =>
  [LATIN_RE, /\p{Script=Cyrillic}/u, /\p{Script=Greek}/u].filter((re) => re.test(label)).length > 1
  || (LATIN_RE.test(label) && NOT_WITH_LATIN_RE.test(label));

/** A path segment as it reads, or as it is when it doesn't decode cleanly. */
function readable(segment: string): string {
  try {
    const out = decodeURIComponent(segment);
    return HIDDEN_CHARS_RE.test(out) ? segment : out;
  } catch {
    return segment;
  }
}

/** The host as the raw text spells it, when that holds non-ASCII letters; else the URL's own.
 *  Only when that spelling is the host the URL opens: the parser reads "\" as "/", so in
 *  "https://evil.com\@пример.рф/" the regex took "пример.рф" for the host, and the label
 *  named a site the link doesn't go to. The host stops at a "\" too: "пример.рф\.google.com"
 *  opens пример.рф, and the label named the rest along with it. */
function displayHost(rawUrl: string, url: URL): string {
  const m = /^[a-z][\w+.-]*:\/\/(?:[^@/?#\\]*@)?([^/?#:\\]+)/i.exec(rawUrl);
  const raw = m?.[1];
  if (!raw || !/[^\u0020-\u007e]/.test(raw) || HIDDEN_CHARS_RE.test(raw) || raw.split(".").some(mixedScript)) return url.hostname;
  try {
    if (new URL(`https://${raw}`).hostname !== url.hostname) return url.hostname;
  } catch {
    return url.hostname;
  }
  return raw.toLowerCase();
}

export function shortenUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);

    if (url.hostname.includes("jira") && url.pathname.includes("/browse/")) {
      const parts = url.pathname.split("/");
      return "Jira: " + readable(parts[parts.length - 1]);
    }
    if (url.hostname.includes("habr.com")) {
      const parts = url.pathname.split("/").filter(Boolean);
      return "Habr: " + (parts.length ? readable(parts[parts.length - 1]) : "article");
    }

    const domain = displayHost(rawUrl, url).replace(/^www\./, "");
    const pathParts = url.pathname.split("/").filter(Boolean);
    if (pathParts.length > 0) {
      return domain + ": " + readable(pathParts[pathParts.length - 1]);
    }
    return domain;
  } catch {
    return rawUrl;
  }
}
