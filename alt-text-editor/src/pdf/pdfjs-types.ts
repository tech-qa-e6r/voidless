// The part of pdf.js 6.2 (public/pdfjs/build/pdf.mjs) the reader uses, typed by hand from
// the tag's sources (src/display/api.js, page_viewport.js, text_layer.js): the library is
// loaded at runtime from the app's own origin (pdfjs.ts), so there's no package to take
// types from. Only what's called — a name missing here is a name the reader doesn't use.

/** A PDF matrix [a, b, c, d, e, f]. */
export type PdfMatrix = number[];

/** page_viewport.js PageViewport: a page at a scale, its own /Rotate applied. */
export interface PdfPageViewport {
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly rotation: number;
  readonly userUnit: number;
  /** PDF user space → viewport (CSS px at `scale`, origin top-left). */
  readonly transform: PdfMatrix;
  readonly rawDims: { pageWidth: number; pageHeight: number; pageX: number; pageY: number };
}

export interface PdfRenderTask {
  readonly promise: Promise<void>;
  cancel(extraDelay?: number): void;
}

export interface PdfRenderParams {
  canvas: HTMLCanvasElement;
  viewport: PdfPageViewport;
  /** Extra transform before the viewport's (the canvas's pixels per CSS px). */
  transform?: PdfMatrix | null;
}

/** A run of text (api.js TextItem). */
export interface PdfTextItem {
  str: string;
  dir: string;
  transform: PdfMatrix;
  width: number;
  height: number;
  fontName: string;
  hasEOL: boolean;
}

/** A marked-content bracket between text runs (api.js TextMarkedContent): no `str`. */
export interface PdfTextMarkedContent {
  type: "beginMarkedContent" | "beginMarkedContentProps" | "endMarkedContent";
  id?: string;
  tag?: string;
}

/** One chunk of api.js TextContent as streamTextContent sends it. */
export interface PdfTextContent {
  items: (PdfTextItem | PdfTextMarkedContent)[];
  styles: Record<string, unknown>;
  lang: string | null;
}

export interface PdfTextContentParams {
  includeMarkedContent?: boolean;
  disableNormalization?: boolean;
}

/** api.js RefProxy: an object reference inside the file. */
export interface PdfRef {
  num: number;
  gen: number;
}

/** An explicit destination: [page ref | page index, { name: "XYZ" | "Fit" | … }, …args]. */
export type PdfExplicitDest = unknown[];

/** The fields of an annotation's data the reader reads (core/annotation.js). */
export interface PdfAnnotationData {
  subtype?: string;
  /** [x1, y1, x2, y2] in PDF user space. */
  rect: number[];
  /** Already validated by pdf.js (createValidAbsoluteUrl). Never `unsafeUrl`. */
  url?: string | null;
  dest?: string | PdfExplicitDest | null;
}

export interface PdfPageProxy {
  /** 1-based. */
  readonly pageNumber: number;
  readonly rotate: number;
  readonly view: number[];
  readonly userUnit: number;
  getViewport(params: { scale: number; rotation?: number; dontFlip?: boolean }): PdfPageViewport;
  render(params: PdfRenderParams): PdfRenderTask;
  streamTextContent(params?: PdfTextContentParams): ReadableStream<PdfTextContent>;
  getAnnotations(params?: { intent?: "display" }): Promise<PdfAnnotationData[]>;
  cleanup(resetStats?: boolean): boolean;
}

/** api.js OutlineNode. */
export interface PdfOutlineNode {
  title: string;
  bold: boolean;
  italic: boolean;
  dest: string | PdfExplicitDest | null;
  url: string | null;
  count?: number;
  items: PdfOutlineNode[];
}

export interface PdfDocumentProxy {
  readonly numPages: number;
  /** The first is always there; the second only for a modified file. */
  readonly fingerprints: (string | null)[];
  getPage(pageNumber: number): Promise<PdfPageProxy>;
  /** 0-based. */
  getPageIndex(ref: PdfRef): Promise<number>;
  getDestination(id: string): Promise<PdfExplicitDest | null>;
  getPageLabels(): Promise<string[] | null>;
  getOutline(): Promise<PdfOutlineNode[] | null>;
  cleanup(keepLoadedFonts?: boolean): Promise<void>;
}

/** api.js PasswordResponses: why onPassword was called. */
export type PdfPasswordReason = 1 | 2;

export interface PdfLoadingTask {
  readonly promise: Promise<PdfDocumentProxy>;
  readonly destroyed: boolean;
  onPassword: ((update: (password: string) => void, reason: PdfPasswordReason) => void) | null;
  destroy(): Promise<void>;
}

export interface PdfWorker {
  readonly destroyed: boolean;
  destroy(): void;
}

/** api.js DocumentInitParameters, as far as the reader sets them (pdfjs.ts). */
export interface PdfDocumentInit {
  data: Uint8Array;
  worker: PdfWorker;
  cMapUrl: string;
  cMapPacked: boolean;
  standardFontDataUrl: string;
  wasmUrl: string;
  iccUrl: string;
  enableXfa: boolean;
  maxImageSize: number;
  verbosity: number;
}

/** text_layer.js TextLayer. */
export interface PdfTextLayer {
  render(): Promise<void>;
  update(params: { viewport: PdfPageViewport; onBefore?: (() => void) | null }): void;
  cancel(): void;
  /** One element per text item, in the order of textContentItemsStr. */
  readonly textDivs: HTMLElement[];
  readonly textContentItemsStr: string[];
}

export interface PdfTextLayerParams {
  textContentSource: ReadableStream<PdfTextContent> | PdfTextContent;
  container: HTMLElement;
  viewport: PdfPageViewport;
}

/** The module's exports the reader uses. */
export interface PdfjsLib {
  readonly version: string;
  getDocument(src: PdfDocumentInit): PdfLoadingTask;
  PDFWorker: new (params: { port: Worker; name?: string; verbosity?: number }) => PdfWorker;
  TextLayer: { new (params: PdfTextLayerParams): PdfTextLayer; cleanup(): void };
  normalizeUnicode(str: string): string;
}
