// A window closed while its field had the focus — the command palette, quick open, the
// templates, settings, the alarm, link and "What's inside" windows — left the focus on
// nothing: what was typed next went nowhere until a click in the note. When the focused
// element leaves the page and the focus is left on the page itself, it goes back to the
// latest element that had it and is still there (the note, mostly) — as when a dialog
// closes anywhere else. Inside an editor its own widgets (a table cell) see to it.

/** The element to give the focus back to: the latest one still in the page. Pure — see tests. */
export function returnTarget<T extends { isConnected: boolean }>(recent: T[]): T | null {
  for (let i = recent.length - 1; i >= 0; i--) if (recent[i].isConnected) return recent[i];
  return null;
}

export function installFocusReturn(doc: Document = document): () => void {
  const recent: HTMLElement[] = [];
  let lostInEditor = false;
  const onFocusIn = (e: FocusEvent) => {
    const el = e.target as HTMLElement;
    if (!(el instanceof HTMLElement)) return;
    lostInEditor = !!el.closest(".cm-content") && !el.classList.contains("cm-content");
    const i = recent.indexOf(el);
    if (i >= 0) recent.splice(i, 1);
    recent.push(el);
    if (recent.length > 12) recent.shift();
  };
  doc.addEventListener("focusin", onFocusIn, true);
  const observer = new MutationObserver(() => {
    const last = recent[recent.length - 1];
    if (!last || last.isConnected || lostInEditor) return;
    const active = doc.activeElement;
    if (active && active !== doc.body) return;
    recent.pop();
    returnTarget(recent)?.focus({ preventScroll: true });
  });
  observer.observe(doc.body, { childList: true, subtree: true });
  return () => { doc.removeEventListener("focusin", onFocusIn, true); observer.disconnect(); };
}
