// pdf.js's worker with our polyfills first: static imports run in order, and nothing
// awaits at the top level, so the worker listens before the page's first message lands.
import "./polyfills.mjs";
import "../pdfjs/build/pdf.worker.mjs";
