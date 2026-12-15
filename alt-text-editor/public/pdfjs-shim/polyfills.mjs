// Web APIs pdf.js 6 uses that its legacy build doesn't polyfill (core-js covers only the
// language). WebKit — WKWebView up to at least Safari 26.6 — has no async iterator on
// ReadableStream, so page.getTextContent() (`for await … of stream`) threw and no page
// text could be searched or highlighted. Loaded before pdf.mjs and inside the worker.
if (typeof ReadableStream !== "undefined" && !ReadableStream.prototype[Symbol.asyncIterator]) {
  // As the Streams spec's values(): read to the end; stopping early cancels the stream.
  ReadableStream.prototype[Symbol.asyncIterator] = async function* () {
    const reader = this.getReader();
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { finished = true; return; }
        yield value;
      }
    } finally {
      if (!finished) await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  };
}
