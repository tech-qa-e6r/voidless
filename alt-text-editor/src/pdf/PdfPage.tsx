// One page box of the reader's strip, placed and sized by the layout. Its canvas and text
// layer belong to the renderer (pdfRenderer.ts), which moves them in while the box is in
// the DOM; the highlights, find matches and links drawn over the page are React's, as
// fractions of the page, so they follow a zoom without being redrawn.
//
// Layers, bottom up: the canvas (and the part in view drawn sharp over it, when the page
// is too big for one sharp canvas), highlights (multiplied into the page), find matches,
// the text layer (transparent text to select), links, a popover.

import React from "react";
import type { PdfHighlight, PdfRect } from "./pdfMarks";
import type { PdfLink, PdfRenderer } from "./pdfRenderer";

interface PdfPageProps {
  renderer: PdfRenderer;
  page: number;
  top: number;
  left: number;
  width: number;
  height: number;
  /** CSS px per PDF point: the text layer sizes itself by it (--scale-factor). */
  cssScale: number;
  highlights: PdfHighlight[] | undefined;
  /** The highlight a popover is open for. */
  activeHighlight: string | null;
  /** Find matches on this page (each a list of boxes), and which one is the current. */
  found: PdfRect[][] | undefined;
  foundCurrent: number;
  links: PdfLink[] | undefined;
  onLink: (link: PdfLink) => void;
  ariaLabel: string;
  children?: React.ReactNode;
}

const pct = (v: number) => `${(v * 100).toFixed(4)}%`;
const place = (r: PdfRect): React.CSSProperties => ({ left: pct(r.x), top: pct(r.y), width: pct(r.w), height: pct(r.h) });

function PdfPage(props: PdfPageProps) {
  const { renderer, page } = props;
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const textRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    renderer.attach(page, canvasRef.current!, textRef.current!);
    return () => renderer.detach(page);
  }, [renderer, page]);

  const style = {
    top: props.top,
    left: props.left,
    width: props.width,
    height: props.height,
    "--scale-factor": props.cssScale,
  } as React.CSSProperties;

  return (
    <div className="pdfv-page" data-page={page} style={style} role="group" aria-label={props.ariaLabel}>
      <div className="pdfv-canvas" ref={canvasRef} />
      {!!props.highlights?.length && (
        <div className="pdfv-marks">
          {props.highlights.map((h) => h.rects.map((r, i) => (
            <div
              key={`${h.id}:${i}`}
              className={`pdfv-hl pdfv-hl--${h.color}${props.activeHighlight === h.id ? " pdfv-hl--active" : ""}`}
              style={place(r)}
            />
          )))}
        </div>
      )}
      {!!props.found?.length && (
        <div className="pdfv-found">
          {props.found.map((rects, i) => rects.map((r, j) => (
            <div key={`${i}:${j}`} className={`pdfv-match${i === props.foundCurrent ? " pdfv-match--current" : ""}`} style={place(r)} />
          )))}
        </div>
      )}
      <div className="pdfv-text" ref={textRef} />
      {!!props.links?.length && (
        <div className="pdfv-links">
          {props.links.map((link, i) => (
            <a
              key={i}
              className="pdfv-link"
              style={place(link.rect)}
              title={link.url ?? undefined}
              onClick={(e) => { e.preventDefault(); props.onLink(link); }}
            />
          ))}
        </div>
      )}
      {props.children}
    </div>
  );
}

export default React.memo(PdfPage);
