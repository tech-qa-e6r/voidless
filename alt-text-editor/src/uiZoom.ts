// ── Client pixels vs. CSS pixels under the interface zoom ──
// The interface scales through `zoom` on <html> (App.tsx). That splits the two
// coordinate systems a floating element is placed with: anything *measured* —
// getBoundingClientRect, a mouse event's clientX/Y, window.innerWidth — comes back
// in client pixels, already multiplied by the zoom, while a `top`/`left` we *write*
// is a CSS length inside the zoomed page and gets multiplied again. A popup pinned
// to a measurement therefore drifts down and to the right in proportion to the
// zoom, and past a certain point it lands off the window entirely — which is what
// "the / menu stopped appearing when I enlarged the interface" was.
//
// Measured rather than read from --ui-zoom so it also holds in the browser stand
// and under any other zoom in play (the ratio is 1 when there is none).

export function cssZoomFactor(): number {
  const body = document.body;
  if (!body) return 1;
  const measured = body.getBoundingClientRect().width;
  const css = body.offsetWidth;
  return measured > 0 && css > 0 ? measured / css : 1;
}

/** A client-space coordinate as the CSS length that renders at that spot. */
export function toCssPx(clientPx: number): number {
  return clientPx / cssZoomFactor();
}

/** Ref callback for popups placed at a point (a right-click menu, the icon input): moved
 *  back inside the window where they'd run off one of its edges (right-click near the
 *  bottom of the file tree). Measured in client px, written in CSS px. */
export const clampPopupToViewport = (el: HTMLDivElement | null) => {
  if (!el) return;
  const r = el.getBoundingClientRect();
  if (r.bottom > window.innerHeight - 8) el.style.top = `${toCssPx(Math.max(8, window.innerHeight - r.height - 8))}px`;
  if (r.right > window.innerWidth - 8) el.style.left = `${toCssPx(Math.max(8, window.innerWidth - r.width - 8))}px`;
  // Placed at a spot off the window's top or left (a menu for something scrolled away).
  if (r.top < 8) el.style.top = `${toCssPx(8)}px`;
  if (r.left < 8) el.style.left = `${toCssPx(8)}px`;
};
