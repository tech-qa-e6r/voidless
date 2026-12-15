// pdf.js, vendored in public/pdfjs (the official legacy build, see scripts/pdfjs-files.sha256)
// and served from the app's own origin. Loaded at runtime the first time a PDF opens: a
// static import would put 1 MB into every start, and Vite mustn't rewrite the URL — hence
// variables, not literals, in import(). public/pdfjs-shim adds the Web APIs WebKit lacks,
// before the library and inside the worker.
//
// One worker for the app's whole life, handed to every getDocument: pdf.js then doesn't own
// it, so closing a document doesn't kill it, and the next PDF opens without a cold start.
// Given a port, pdf.js trusts it blindly — a worker this webview can't run (no module
// workers) would leave every document loading forever, and without a port pdf.js falls
// back to parsing on the main thread for good. So the worker must say "ready" first; if it
// can't, the reader shows the webview's own viewer instead (PdfNativeView).

import type { PdfDocumentInit, PdfjsLib, PdfLoadingTask, PdfWorker } from "./pdfjs-types";

const POLYFILLS_URL = "/pdfjs-shim/polyfills.mjs";
const PDFJS_URL = "/pdfjs/build/pdf.mjs";
const WORKER_URL = "/pdfjs-shim/worker.mjs";
/** A worker that hasn't said "ready" by then never will. */
const WORKER_START_MS = 15_000;

let libPromise: Promise<PdfjsLib> | null = null;
let workerPromise: Promise<PdfWorker> | null = null;

/** A file of the app's own origin by its full URL: in `tauri dev` Vite still rewrites a
 *  dynamic import of a path ("/x.mjs" → "/x.mjs?import"), and refuses that for a file of
 *  public/; a full URL it leaves alone. The same file either way. */
const own = (path: string) => new URL(path, window.location.href).href;

/** The library, loaded once; a failed load is tried again next time. */
function loadLib(): Promise<PdfjsLib> {
  libPromise ??= (async () => {
    await import(/* @vite-ignore */ own(POLYFILLS_URL));
    return (await import(/* @vite-ignore */ own(PDFJS_URL))) as PdfjsLib;
  })();
  libPromise.catch(() => { libPromise = null; });
  return libPromise;
}

/** A module worker that has loaded pdf.js's worker code and answered. */
function startWorker(lib: PdfjsLib): Promise<PdfWorker> {
  return new Promise((resolve, reject) => {
    let raw: Worker;
    try {
      raw = new Worker(WORKER_URL, { type: "module", name: "pdf.js" });
    } catch (e) {
      reject(e);
      return;
    }
    const done = () => {
      clearTimeout(timer);
      raw.removeEventListener("message", onMessage);
      raw.removeEventListener("error", onError);
    };
    const fail = (e: Error) => {
      done();
      raw.terminate();
      reject(e);
    };
    // The worker's MessageHandler announces itself (core/worker.js initializeFromPort).
    const onMessage = (e: MessageEvent) => {
      const msg = e.data as { action?: unknown } | null;
      if (msg?.action !== "ready") return;
      done();
      // Dead later on (out of memory, a crash): the next document starts a new one.
      raw.addEventListener("error", () => { workerPromise = null; });
      resolve(new lib.PDFWorker({ port: raw, name: "voidless" }));
    };
    const onError = (e: ErrorEvent) => fail(new Error(e.message || "The PDF worker couldn't start"));
    const timer = setTimeout(() => fail(new Error("The PDF worker didn't start")), WORKER_START_MS);
    raw.addEventListener("message", onMessage);
    raw.addEventListener("error", onError);
  });
}

/** pdf.js and its worker, ready to open documents. Rejects when this webview can't run
 *  them — show the native viewer then. */
export async function pdfjsReady(): Promise<{ lib: PdfjsLib; worker: PdfWorker }> {
  const lib = await loadLib();
  workerPromise ??= startWorker(lib);
  workerPromise.catch(() => { workerPromise = null; });
  const worker = await workerPromise;
  if (worker.destroyed) {
    workerPromise = null;
    return pdfjsReady();
  }
  return { lib, worker };
}

/**
 * Opens a PDF from its bytes, with the app's worker and its own data files. `data` is
 * handed to the worker (transferred: the array is empty afterwards). Nothing is fetched
 * from the file's side — no url, no base URL for relative links — and no PDF scripting or
 * XFA runs (the sandbox isn't even shipped). `maxImageSize`: a bomb image of a few KB that
 * unpacks to gigabytes is skipped instead of taking the memory.
 */
export function getPdfDocument(lib: PdfjsLib, worker: PdfWorker, data: Uint8Array): PdfLoadingTask {
  const init: PdfDocumentInit = {
    data,
    worker,
    cMapUrl: "/pdfjs/cmaps/",
    cMapPacked: true,
    standardFontDataUrl: "/pdfjs/standard_fonts/",
    wasmUrl: "/pdfjs/wasm/",
    iccUrl: "/pdfjs/iccs/",
    enableXfa: false,
    maxImageSize: 100_000_000,
    verbosity: 0,
  };
  return lib.getDocument(init);
}

/** pdf.js's own name for a render cut short on purpose (a newer one replaced it). */
export const isRenderCancelled = (e: unknown): boolean =>
  !!e && typeof e === "object" && (e as { name?: unknown }).name === "RenderingCancelledException";

/** A text layer stopped before it finished (the page went away). */
export const isAbort = (e: unknown): boolean =>
  !!e && typeof e === "object" && (e as { name?: unknown }).name === "AbortException";
