// Find in the open PDF (⌘F): every page's text read once in the background (kept for the
// next query), matches counted as it comes in, Enter / ⌘G going from match to match across
// pages. Typing jumps to the first match from the page in view, as browsers do. The
// matching itself is pdfFind.ts.

import React from "react";
import { findOffsets, foldQuery, pageFindText, type FindRun } from "./pdfFind";
import { readTextRuns, type PdfRenderer } from "./pdfRenderer";

interface PageText { text: string; runs: FindRun[] }
export interface FindSpot { page: number; index: number }

export interface PdfFind {
  open: boolean;
  query: string;
  /** The query as compared (empty: nothing to find). */
  folded: string;
  current: FindSpot | null;
  /** Matches per page (index = page; undefined until the page's text is read). */
  counts: (number | undefined)[];
  total: number;
  /** All pages read: the total is final. */
  done: boolean;
  /** The current match's number among all (null until the pages before it are read). */
  ordinal: number | null;
  setOpen(open: boolean): void;
  setQuery(query: string): void;
  step(dir: 1 | -1): void;
  runs(page: number): FindRun[] | undefined;
}

/** Typing settles this long before the view jumps to the first match. */
const TYPE_MS = 200;

export function usePdfFind(renderer: PdfRenderer | null, numPages: number, fromPage: () => number, reveal: (spot: FindSpot) => void): PdfFind {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [current, setCurrent] = React.useState<FindSpot | null>(null);
  const [read, setRead] = React.useState(0);
  const textsRef = React.useRef(new Map<number, PageText>());
  const pendingRef = React.useRef(new Map<number, Promise<PageText>>());
  /** Bumped by each new query or step: an older step still waiting for text gives up. */
  const tokenRef = React.useRef(0);
  const folded = React.useMemo(() => foldQuery(query), [query]);
  const revealRef = React.useRef(reveal);
  revealRef.current = reveal;
  const fromRef = React.useRef(fromPage);
  fromRef.current = fromPage;

  // A new document: nothing read yet.
  React.useEffect(() => {
    textsRef.current = new Map();
    pendingRef.current = new Map();
    setRead(0);
    setCurrent(null);
  }, [renderer]);

  const readPage = React.useCallback((n: number): Promise<PageText> => {
    const had = textsRef.current.get(n);
    if (had) return Promise.resolve(had);
    let p = pendingRef.current.get(n);
    if (!p) {
      const texts = textsRef.current;
      p = (renderer ? renderer.page(n).then(readTextRuns) : Promise.resolve([]))
        .catch(() => [] as FindRun[]) // a page whose text can't be read has no matches
        .then((runs) => {
          const t = { text: pageFindText(runs), runs };
          texts.set(n, t);
          return t;
        });
      pendingRef.current.set(n, p);
    }
    return p;
  }, [renderer]);

  // Every page's text, read in the background while the find bar is open with a query.
  React.useEffect(() => {
    if (!open || !folded || !renderer) return;
    let live = true;
    (async () => {
      let since = performance.now();
      for (let n = 1; n <= numPages && live; n++) {
        if (textsRef.current.has(n)) continue;
        await readPage(n);
        // The count shown grows a few times a second, not once per page.
        if (performance.now() - since > 150) {
          since = performance.now();
          if (live) setRead(textsRef.current.size);
        }
      }
      if (live) setRead(textsRef.current.size);
    })();
    return () => { live = false; };
  }, [open, folded, renderer, numPages, readPage]);

  // Counted only while finding: opening a book doesn't pay a loop over all its pages.
  const counts = React.useMemo(() => {
    const out: (number | undefined)[] = [];
    if (!open || !folded) return out;
    for (let n = 1; n <= numPages; n++) {
      const t = textsRef.current.get(n);
      out[n] = t ? findOffsets(t.text, folded).length : undefined;
    }
    return out;
    // `read` stands for the texts read so far.
  }, [open, folded, read, numPages]);

  const total = counts.reduce<number>((sum, c) => sum + (c ?? 0), 0);
  const done = read >= numPages;
  let ordinal: number | null = null;
  if (current) {
    let before = 0;
    for (let n = 1; n < current.page && before >= 0; n++) before = counts[n] === undefined ? -1 : before + (counts[n] as number);
    ordinal = before < 0 ? null : before + current.index + 1;
  }

  /** From `start` (a page and a match index on it, -1 = its last), the first match there
   *  or further on in `dir`, round the document's end. */
  const seek = React.useCallback(async (q: string, page: number, index: number, dir: 1 | -1) => {
    const token = ++tokenRef.current;
    for (let k = 0; k <= numPages; k++) {
      const { text } = await readPage(page);
      if (token !== tokenRef.current) return;
      const n = findOffsets(text, q).length;
      const at = index < 0 ? n - 1 : index;
      if (at >= 0 && at < n) {
        const spot = { page, index: at };
        setCurrent(spot);
        setRead(textsRef.current.size);
        revealRef.current(spot);
        return;
      }
      page = dir > 0 ? (page % numPages) + 1 : ((page - 2 + numPages) % numPages) + 1;
      index = dir > 0 ? 0 : -1;
    }
    setCurrent(null);
  }, [numPages, readPage]);

  // A new query: no current match; once typing settles, the first one from the page in view.
  React.useEffect(() => {
    tokenRef.current++;
    setCurrent(null);
    if (!open || !folded) return;
    const timer = setTimeout(() => void seek(folded, fromRef.current(), 0, 1), TYPE_MS);
    return () => clearTimeout(timer);
  }, [folded, open, seek]);

  const step = React.useCallback((dir: 1 | -1) => {
    if (!folded) return;
    if (!current) void seek(folded, fromRef.current(), dir > 0 ? 0 : -1, dir);
    else if (dir > 0 || current.index > 0) void seek(folded, current.page, current.index + dir, dir);
    else void seek(folded, current.page > 1 ? current.page - 1 : numPages, -1, -1); // before the page's first: the last of the page before
  }, [folded, current, seek, numPages]);

  const runs = React.useCallback((page: number) => textsRef.current.get(page)?.runs, []);

  return { open, query, folded, current, counts, total, done, ordinal, setOpen, setQuery, step, runs };
}
